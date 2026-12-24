/* Fingers table logic. No network code in here: the Room (worker.js) feeds it joins, actions and timer ticks,
   and asks it what each person is allowed to see. */
import { Fingers as F } from '../public/engine.js';

/* How long each timed step lasts, in ms. `cover` is how long a dropped player gets before the computer plays for them. */
export const BASE = { deal: 2400, trumpShown: 2000, reveal: 3900, bot: 950, trickEnd: 2100, cover: 20000, score: 120000 };
let speed = 1;
export function setSpeed(s) { speed = s; }
const ms = k => Math.max(1, Math.round(BASE[k] * speed));

const BOT_NAMES = ['Ace', 'Deuce', 'Trey', 'Jack', 'Queenie', 'Duke'];
const MODES = ['quick', 'odd', 'even', 'full'];
const MAX_SEATS = 7;
const SHOWN = ['reveal', 'play', 'trickEnd', 'score'];      // phases where everyone's bid is public

export function newRoom(code) {
  return { v: 1, code, phase: 'lobby', opts: { seats: 4, mode: 'quick' }, people: [], host: null, g: null, timer: null, frozen: null, touched: Date.now() };
}

const cleanName = s => String(s == null ? '' : s).replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 10) || 'Player';
const person = (R, pid) => R.people.find(p => p.pid === pid) || null;
const anyoneHere = R => R.people.some(p => p.connected);
const hostOk = (R, pid) => R.host === pid || !(person(R, R.host) || {}).connected;
const seatOf = (R, pid) => { const p = person(R, pid); return p && p.seat != null ? p.seat : null; };
const isBot = (R, s) => R.g.players[s].bot;
const isHere = (R, s) => { const pl = R.g.players[s]; return !pl.bot && !!(person(R, pl.pid) || {}).connected; };
function setTimer(R, now, key, kind) { R.timer = { at: now + ms(key), kind }; }

/* ---------- people coming and going ---------- */

export function join(R, pid, name, now) {
  let p = person(R, pid);
  if (p) {
    p.connected = true;
    if (name) rename(R, p, name);
  } else {
    p = { pid, name: uniqueName(R, cleanName(name)), connected: true, seat: null };
    R.people.push(p);
    if (!R.host || !person(R, R.host)) R.host = pid;
    if (R.g) takeBotSeat(R, p);                           // table already playing: drop in for a computer player if there is one
  }
  if (p.seat != null && R.g) R.g.players[p.seat].away = false;
  if (R.frozen) {                                        // the table was paused while empty
    if (R.frozen === 'autoNext') setTimer(R, now, 'score', 'autoNext'); else R.timer = { at: now + 600, kind: R.frozen };
    R.frozen = null;
  }
  else rewait(R, now);
  return p;
}

export function drop(R, pid, now) {
  const p = person(R, pid);
  if (!p) return;
  p.connected = false;
  rewait(R, now);
}

function uniqueName(R, name) {
  const taken = new Set(R.people.map(p => p.name.toLowerCase()).concat(BOT_NAMES.map(b => b.toLowerCase())));
  if (!taken.has(name.toLowerCase())) return name;
  for (let i = 2; i < 30; i++) { const n = name.slice(0, 8) + ' ' + i; if (!taken.has(n.toLowerCase())) return n; }
  return name;
}
function rename(R, p, name) {
  const n = cleanName(name);
  if (n === p.name) return;
  p.name = '';
  p.name = uniqueName(R, n);
  if (p.seat != null && R.g) R.g.players[p.seat].name = p.name;
}
function takeBotSeat(R, p) {
  const s = R.g.players.findIndex(pl => pl.bot);
  if (s < 0) return;
  R.g.players[s] = { name: p.name, bot: false, pid: p.pid, away: false };
  p.seat = s;
  if (R.g.h && R.phase === 'score') R.g.h.ready[s] = false;
}

/* ---------- actions from a player ---------- */

export function action(R, pid, m, now) {
  const p = person(R, pid);
  if (!p || !m || typeof m.t !== 'string') return 'unknown';
  const seat = seatOf(R, pid), g = R.g, h = g && g.h;
  switch (m.t) {
    case 'name': rename(R, p, m.name); return null;
    case 'opts': {
      if (R.phase !== 'lobby' || !hostOk(R, pid)) return 'not allowed';
      const seats = Math.round(Number(m.seats));
      if (seats >= 3 && seats <= MAX_SEATS) R.opts.seats = seats;
      if (MODES.includes(m.mode)) R.opts.mode = m.mode;
      return null;
    }
    case 'start': {
      if (R.phase !== 'lobby' || !hostOk(R, pid)) return 'not allowed';
      startGame(R, now);
      return null;
    }
    case 'trump': {
      if (R.phase !== 'trump' || seat !== g.dealer || !F.SUITS.includes(m.suit)) return 'not allowed';
      setTrump(R, m.suit, now);
      return null;
    }
    case 'bid': {
      const n = Number(m.n);
      if (R.phase !== 'bid' || seat == null || h.bidIn[seat] || !Number.isInteger(n) || n < 0 || n > h.size) return 'not allowed';
      h.bids[seat] = n;
      h.bidIn[seat] = true;
      if (!maybeReveal(R, now)) rewait(R, now);
      return null;
    }
    case 'play': {
      if (R.phase !== 'play' || seat == null || seat !== h.turn) return 'not your turn';
      const card = h.hands[seat].find(c => c.id === m.id);
      if (!card) return 'no such card';
      if (!F.legalMoves(h.hands[seat], h.trick, h.trump, h.trumpBroken).includes(card)) return F.whyIllegal(card, h.hands[seat], h.trick, h.trump);
      playCard(R, seat, card, now);
      return null;
    }
    case 'ready': {
      if (R.phase !== 'score' || seat == null) return 'not allowed';
      h.ready[seat] = true;
      rewait(R, now);
      return null;
    }
    case 'again': {
      if (R.phase !== 'over' || !hostOk(R, pid)) return 'not allowed';
      R.phase = 'lobby';
      R.g = null;
      R.timer = null;
      R.people = R.people.filter(x => x.connected);
      R.people.forEach(x => { x.seat = null; });
      if (!person(R, R.host)) R.host = R.people.length ? R.people[0].pid : null;
      return null;
    }
  }
  return 'unknown';
}

/* ---------- game flow ---------- */

function startGame(R, now) {
  R.people = R.people.filter(p => p.connected);
  const humans = R.people.slice(0, MAX_SEATS);
  const n = Math.max(3, R.opts.seats, humans.length);
  R.people.forEach(p => { p.seat = null; });
  const players = humans.map((p, i) => { p.seat = i; return { name: p.name, bot: false, pid: p.pid, away: false }; });
  for (let i = 0; players.length < n; i++) players.push({ name: BOT_NAMES[i], bot: true, pid: null, away: false });
  R.g = { n, players, sizes: F.handSizes(n, R.opts.mode), handIdx: 0, dealer: Math.floor(Math.random() * n), totals: Array(n).fill(0), history: [], h: null };
  startHand(R, now);
}

function startHand(R, now) {
  const g = R.g, n = g.n;
  g.h = { size: g.sizes[g.handIdx], trump: null, hands: null, bids: Array(n).fill(null), bidIn: Array(n).fill(false), took: Array(n).fill(0),
    trick: [], trumpBroken: false, leader: (g.dealer + 1) % n, turn: null, winnerSeat: null, ready: Array(n).fill(false) };
  R.phase = 'deal';
  setTimer(R, now, 'deal', 'afterDeal');
}

function setTrump(R, suit, now) {
  R.g.h.trump = suit;
  R.phase = 'trumpShown';
  setTimer(R, now, 'trumpShown', 'dealCards');
}

function maybeReveal(R, now) {
  const g = R.g, h = g.h;
  if (!h.bidIn.every(Boolean)) return false;
  for (let s = 0; s < g.n; s++) if (h.bids[s] == null) h.bids[s] = F.estimateBid(h.hands[s], h.trump, g.n, s === h.leader);
  R.phase = 'reveal';
  setTimer(R, now, 'reveal', 'startPlay');
  return true;
}

function playCard(R, seat, card, now) {
  const g = R.g, h = g.h;
  h.hands[seat].splice(h.hands[seat].indexOf(card), 1);
  h.trick.push({ seat, card });
  if (card.s === h.trump) h.trumpBroken = true;
  if (h.trick.length === g.n) {
    const w = h.trick[F.currentWinner(h.trick, h.trump)].seat;
    h.took[w]++;
    h.winnerSeat = w;
    h.turn = null;
    R.phase = 'trickEnd';
    setTimer(R, now, 'trickEnd', 'afterTrick');
  } else {
    h.turn = (seat + 1) % g.n;
    rewait(R, now);
  }
}

function nextHand(R, now) {
  const g = R.g;
  g.handIdx++;
  g.dealer = (g.dealer + 1) % g.n;
  if (g.handIdx >= g.sizes.length) { g.handIdx = g.sizes.length - 1; R.phase = 'over'; R.timer = null; }
  else startHand(R, now);
}

/* Decide what the table is waiting for, and set the clock for it. Called whenever the wait might have changed. */
function rewait(R, now) {
  const g = R.g, h = g && g.h;
  if (!h) return;
  const coverFor = s => { const pl = g.players[s]; return pl.away ? 'bot' : 'cover'; };
  if (R.phase === 'trump') {
    const d = g.dealer;
    if (isHere(R, d)) R.timer = null; else setTimer(R, now, coverFor(d), 'autoTrump');
  } else if (R.phase === 'bid') {
    const gone = [];
    for (let s = 0; s < g.n; s++) if (!h.bidIn[s] && !isHere(R, s)) gone.push(s);
    if (!gone.length) R.timer = null;
    else setTimer(R, now, gone.every(s => g.players[s].away) ? 'bot' : 'cover', 'autoBid');
  } else if (R.phase === 'play') {
    const s = h.turn;
    if (isBot(R, s)) setTimer(R, now, 'bot', 'botPlay');
    else if (isHere(R, s)) R.timer = null;
    else setTimer(R, now, coverFor(s), 'botPlay');
  } else if (R.phase === 'score') {
    let here = 0, waiting = 0;
    for (let s = 0; s < g.n; s++) if (isHere(R, s)) { here++; if (!h.ready[s]) waiting++; }
    if (here && !waiting) nextHand(R, now);
  }
}

/* The clock went off. Returns true if something happened. */
export function tick(R, now) {
  if (!R.timer || now < R.timer.at - 5) return false;
  const kind = R.timer.kind;
  R.timer = null;
  if (!anyoneHere(R)) { R.frozen = kind; return true; }    // nobody is watching: pause until someone comes back
  const g = R.g, h = g.h;
  switch (kind) {
    case 'afterDeal':
      R.phase = 'trump';
      if (isBot(R, g.dealer)) setTrump(R, F.SUITS[Math.floor(Math.random() * 4)], now);
      else rewait(R, now);
      break;
    case 'autoTrump':
      if (R.phase !== 'trump') break;
      if (isHere(R, g.dealer)) { rewait(R, now); break; }
      g.players[g.dealer].away = true;
      setTrump(R, F.SUITS[Math.floor(Math.random() * 4)], now);
      break;
    case 'dealCards': {
      const deck = F.shuffle(F.makeDeck());
      h.hands = [];
      for (let s = 0; s < g.n; s++) h.hands.push(deck.splice(0, h.size));
      for (let s = 0; s < g.n; s++) h.bidIn[s] = isBot(R, s);
      R.phase = 'bid';
      if (!maybeReveal(R, now)) rewait(R, now);
      break;
    }
    case 'autoBid':
      if (R.phase !== 'bid') break;
      for (let s = 0; s < g.n; s++) if (!h.bidIn[s] && !isHere(R, s)) { h.bidIn[s] = true; g.players[s].away = true; }
      if (!maybeReveal(R, now)) rewait(R, now);
      break;
    case 'startPlay':
      R.phase = 'play';
      h.turn = h.leader;
      rewait(R, now);
      break;
    case 'botPlay': {
      if (R.phase !== 'play') break;
      const s = h.turn;
      if (!isBot(R, s)) { if (isHere(R, s)) { rewait(R, now); break; } g.players[s].away = true; }
      const card = F.chooseCard({ hand: h.hands[s], trick: h.trick, trump: h.trump, trumpBroken: h.trumpBroken, need: h.bids[s] - h.took[s], n: g.n });
      playCard(R, s, card, now);
      break;
    }
    case 'afterTrick': {
      const w = h.winnerSeat;
      if (!h.hands[0].length) {
        const pts = h.bids.map((b, s) => F.scoreHand(b, h.took[s]));
        pts.forEach((v, s) => { g.totals[s] += v; });
        g.history.push({ size: h.size, trump: h.trump, dealer: g.dealer, bids: h.bids.slice(), took: h.took.slice(), pts, totals: g.totals.slice() });
        h.trick = [];
        h.winnerSeat = null;
        R.phase = 'score';
        for (let s = 0; s < g.n; s++) h.ready[s] = isBot(R, s);
        setTimer(R, now, 'score', 'autoNext');
      } else {
        h.trick = [];
        h.winnerSeat = null;
        h.leader = w;
        h.turn = w;
        R.phase = 'play';
        rewait(R, now);
      }
      break;
    }
    case 'autoNext':
      if (R.phase === 'score') nextHand(R, now);
      break;
  }
  return true;
}

/* ---------- what one person is allowed to see ---------- */

export function view(R, pid) {
  const p = person(R, pid), g = R.g, h = g && g.h;
  const host = person(R, R.host);
  const out = {
    code: R.code, phase: R.phase, opts: R.opts,
    you: { seat: p ? p.seat : null, name: p ? p.name : '', isHost: !!p && hostOk(R, pid) },
    hostName: host ? host.name : '',
    lobby: R.people.filter(x => x.connected || x.seat != null).map(x => ({ name: x.name, here: x.connected, you: x.pid === pid })),
    g: null
  };
  if (!g) return out;
  const seat = out.you.seat;
  out.g = {
    n: g.n, sizes: g.sizes, handIdx: g.handIdx, dealer: g.dealer, totals: g.totals, history: g.history,
    players: g.players.map((pl, s) => ({ name: pl.name, bot: pl.bot, here: pl.bot || isHere(R, s), away: !!pl.away })),
    h: null
  };
  if (!h) return out;
  const shown = SHOWN.includes(R.phase) || R.phase === 'over';
  const wait = [];
  if (R.phase === 'trump') wait.push(g.dealer);
  if (R.phase === 'bid') h.bidIn.forEach((b, s) => { if (!b) wait.push(s); });
  if (R.phase === 'play') wait.push(h.turn);
  if (R.phase === 'score') h.ready.forEach((r, s) => { if (!r && isHere(R, s)) wait.push(s); });
  out.g.h = {
    size: h.size, trump: h.trump, leader: h.leader, turn: h.turn, winnerSeat: h.winnerSeat, trumpBroken: h.trumpBroken,
    trick: h.trick, took: h.took, bidIn: h.bidIn, bids: shown ? h.bids : null, ready: h.ready, wait,
    counts: h.hands ? h.hands.map(x => x.length) : null,
    hand: h.hands && seat != null ? F.sortHand(h.hands[seat], h.trump) : [],
    myBid: seat != null ? h.bids[seat] : null
  };
  if (!shown && seat != null && !h.bidIn[seat]) out.g.h.myBid = null;
  return out;
}
