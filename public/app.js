/* Fingers, the page. It draws whatever the table server says and sends back what you tap. The server owns the cards. */
import { Fingers as F } from './engine.js';

const $ = id => document.getElementById(id);
const SEAT_R = 48, CARD_R = 25;                 // % of the table, measured from its centre
const CODE_LETTERS = 'BCDFGHJKLMNPQRSTVWXZ';

let S = null;                                   // latest state from the server
let ws = null, code = null, retry = 0, pingT = null, leaving = false;
const L = { stageKey: null, timers: [], bid: 0, revealDone: false, revealAnim: false, pending: false, sheet: null, sheetKey: null,
  note: '', noteUntil: 0, lastTrickLen: 0, newCard: false, motionAsked: false, motionSeen: false, shakeOff: null, wake: null };

/* ---------- small helpers ---------- */

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
const colorOf = s => (s === 'H' || s === 'D' ? 'red' : 'black');
const sym = s => F.SUIT_SYM[s] + '︎';
const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
const signed = n => (n > 0 ? '+' + n : String(n));
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
const ordinal = k => ['1st', '2nd', '3rd', '4th', '5th', '6th', '7th'][k - 1];
const list = a => (a.length <= 1 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1]);
function store(key, val) {
  try { if (val === undefined) return localStorage.getItem(key); localStorage.setItem(key, val); } catch (e) {}
  return null;
}
function randomId(n, letters) {
  const a = new Uint32Array(n);
  crypto.getRandomValues(a);
  return Array.from(a, x => letters[x % letters.length]).join('');
}
let pid = store('fingers.pid');
if (!pid || !/^[A-Za-z0-9_-]{8,64}$/.test(pid)) { pid = randomId(22, 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'); store('fingers.pid', pid); }

const me = () => S.you.seat;
const seated = () => S.you.seat != null;
const vp = seat => (seat - (seated() ? me() : 0) + S.g.n) % S.g.n;      // you always sit at the bottom of your own screen
const who = seat => (seat === me() ? 'You' : S.g.players[seat].name);
function spot(seat, radius) {
  const a = (90 + (vp(seat) * 360) / S.g.n) * Math.PI / 180;
  return { left: (50 + radius * Math.cos(a)).toFixed(2) + '%', top: (50 + radius * Math.sin(a)).toFixed(2) + '%' };
}
function place(node, pos) { node.style.left = pos.left; node.style.top = pos.top; }
function later(fn, ms) { L.timers.push(setTimeout(fn, ms)); }
function flash(text) { L.note = text; L.noteUntil = Date.now() + 2600; setTimeout(() => { if (S) drawMsg(); }, 2700); }
function send(m) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); }

/* ---------- connection ---------- */

function connect() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  ws = new WebSocket(proto + '//' + location.host + '/ws/' + code);
  ws.onopen = () => {
    retry = 0;
    $('conn').hidden = true;
    send({ t: 'hello', pid, name: store('fingers.name') || '' });
    clearInterval(pingT);
    pingT = setInterval(() => { try { ws.send('ping'); } catch (e) {} }, 25000);
  };
  ws.onmessage = e => {
    if (e.data === 'pong') return;
    let m;
    try { m = JSON.parse(e.data); } catch (err) { return; }
    if (m.t === 'state') onState(m.s);
    else if (m.t === 'err') { L.pending = false; flash(m.msg); if (S) render(); }
  };
  ws.onclose = e => {
    clearInterval(pingT);
    if (leaving) return;
    const c = $('conn');
    c.hidden = false;
    if (e.code === 4000) { c.textContent = 'This table is open in another tab.'; return; }
    c.textContent = 'Reconnecting';
    setTimeout(connect, Math.min(5000, 400 * Math.pow(2, retry++)));
  };
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && code && !leaving && ws && ws.readyState > 1) { retry = 0; connect(); }
});

function onState(s) {
  const prev = S;
  S = s;
  L.pending = false;
  const h = S.g && S.g.h;
  const len = h ? h.trick.length : 0;
  L.newCard = !!prev && len > L.lastTrickLen;
  L.lastTrickLen = len;
  render();
}

/* ---------- screens ---------- */

function show(id) { for (const s of ['home', 'lobby', 'game']) $(s).hidden = s !== id; }

function render() {
  if (S.phase === 'lobby') { closeSheet(); setStage(null); drawLobby(); show('lobby'); return; }
  show('game');
  drawGame();
}

function drawLobby() {
  $('lobbyCode').textContent = S.code;
  const people = $('people');
  people.textContent = '';
  for (const p of S.lobby) people.append(el('span', p.you ? 'you' : null, p.you ? p.name + ' (you)' : p.name));
  const humans = S.lobby.length, host = S.you.isHost;
  const seats = $('seats'), length = $('length');
  for (const o of seats.options) o.disabled = +o.value < humans;
  const shownSeats = Math.max(S.opts.seats, humans, 3);
  if (document.activeElement !== seats) seats.value = String(shownSeats);
  if (document.activeElement !== length) length.value = S.opts.mode;
  seats.disabled = length.disabled = !host;
  const bots = shownSeats - humans;
  const sizes = F.handSizes(shownSeats, S.opts.mode);
  $('lobbyNote').textContent = plural(sizes.length, 'hand') + ', starting with ' + plural(sizes[0], 'card') + ' each. ' +
    (bots > 0 ? (bots === 1 ? 'The computer plays the empty seat.' : 'The computer plays the ' + bots + ' empty seats.') : 'Every seat is taken.');
  $('startBtn').hidden = !host;
  $('lobbyWait').hidden = host;
  $('lobbyWait').textContent = 'Waiting for ' + S.hostName + ' to deal.';
}

/* ---------- the table ---------- */

function cardEl(c, tag) {
  const e = el(tag || 'div', 'card ' + colorOf(c.s));
  if (tag === 'button') e.type = 'button';
  e.dataset.id = c.id;
  e.setAttribute('aria-label', F.rankLabel(c.r) + ' of ' + F.SUIT_NAME[c.s]);
  e.append(el('span', 'r', F.rankLabel(c.r)), el('span', 's', sym(c.s)));
  return e;
}

/* One pill per finger. Blue = a trick taken, outline = still needed, red = one too many. A ring is a fist (zero). */
function fingersEl(bid, took) {
  const f = el('span', 'fingers');
  const n = Math.max(bid, took);
  if (n === 0) { f.append(el('i', 'fist')); return f; }
  for (let i = 0; i < n; i++) {
    const pill = el('i', i >= bid ? 'over' : i < took ? 'got' : 'want');
    pill.style.setProperty('--i', i);
    f.append(pill);
  }
  return f;
}

const bidsVisible = () => !!S.g.h.bids && (S.phase !== 'reveal' || L.revealDone);

function seatEl(seat) {
  const g = S.g, h = g.h, pl = g.players[seat], shown = bidsVisible();
  const box = el('div', 'seat' + (h.turn === seat ? ' turn' : '') + (h.winnerSeat === seat ? ' winner' : '') + (L.revealAnim ? ' reveal' : '') +
    (shown ? ' bid' : '') + (seat === me() ? ' me' : '') + (pl.bot ? ' cpu' : '') + (pl.here ? '' : ' off'));
  place(box, spot(seat, SEAT_R));
  const info = el('div', 'info');
  info.append(el('div', 'nm', who(seat)));
  const st = el('div', 'st');
  if (shown) {
    const bid = h.bids[seat], took = h.took[seat];
    if (Math.max(bid, took) > 5) st.textContent = 'took ' + took; else st.append(fingersEl(bid, took));
    box.setAttribute('aria-label', who(seat) + ': bid ' + bid + ', took ' + took);
    info.append(st);
    box.append(info, el('div', 'bidTile' + (took > bid ? ' bust' : ''), String(bid)));
  } else {
    if (!pl.here) st.textContent = 'away';
    else if (S.phase === 'bid' || S.phase === 'reveal') st.textContent = h.bidIn[seat] ? 'bid is in' : 'choosing';
    else st.textContent = g.totals[seat] + ' pts';
    info.append(st);
    box.append(info);
  }
  // the Dealer tab and the order number both hang off the outside edge of the seat, clear of the table
  const down = Math.sin((90 + (vp(seat) * 360) / g.n) * Math.PI / 180) > 0.5;
  if (g.dealer === seat) { const tabs = el('div', 'tabs ' + (down ? 'down' : 'up')); tabs.append(el('span', 'tab', 'Dealer')); box.append(tabs); }
  const k = (seat - h.leader + g.n) % g.n;
  const ord = el('span', 'ord ' + (down ? 'bottom' : 'top') + (h.trick.some(x => x.seat === seat) ? ' done' : ''), String(k + 1));
  ord.title = 'Plays ' + ordinal(k + 1) + ' this trick';
  box.append(ord);
  return box;
}

/* Two pucks sit on the table: the dealer button and the lead marker. They slide to their new seat and ping when they land. */
function moveToken(node, seat, side) {
  const n = S.g.n, off = Math.min(24, (360 / n) * 0.3) * side;
  const a = (90 + (vp(seat) * 360) / n + off) * Math.PI / 180;
  place(node, { left: (50 + 38.5 * Math.cos(a)).toFixed(2) + '%', top: (50 + 38.5 * Math.sin(a)).toFixed(2) + '%' });
  const key = seat + ':' + S.g.handIdx;
  if (node.dataset.seat !== String(seat)) {
    node.dataset.seat = String(seat);
    node.hidden = false;
    node.classList.remove('ping');
    void node.offsetWidth;
    node.classList.add('ping');
  }
  node.dataset.key = key;
}

/* Small arrows on the table ring, one between each pair of seats, pointing the way play moves. */
function drawArrows() {
  const g = $('arrows'), n = S.g.n;
  if (g.dataset.n === String(n)) return;
  g.dataset.n = String(n);
  g.textContent = '';
  for (let p = 0; p < n; p++) {
    const deg = 90 + ((p + 0.5) * 360) / n, a = deg * Math.PI / 180;
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M-1.7,-2.1 L1.7,0 L-1.7,2.1');
    path.setAttribute('transform', 'translate(' + (50 + 45.5 * Math.cos(a)).toFixed(2) + ',' + (50 + 45.5 * Math.sin(a)).toFixed(2) + ') rotate(' + (deg + 90).toFixed(1) + ')');
    g.append(path);
  }
}

function drawTrick() {
  const h = S.g.h, wrap = $('trick');
  wrap.textContent = '';
  if (!h.trick.length) return;
  const winIdx = F.currentWinner(h.trick, h.trump);
  h.trick.forEach((t, i) => {
    const c = cardEl(t.card);
    c.classList.add('tcard');
    if (i === 0) {                                        // the lead card sits in the middle of the table, bigger
      c.classList.add('lead');
      place(c, { left: '50%', top: '50%' });
      c.append(el('span', 'who', who(t.seat) + ' led'));
    } else place(c, spot(t.seat, CARD_R));
    if (i === winIdx) c.classList.add('winning');
    if (i === h.trick.length - 1 && L.newCard) c.classList.add('new');
    wrap.append(c);
  });
}

function drawHand() {
  const h = S.g.h, hand = $('hand');
  hand.textContent = '';
  if (!seated()) { hand.append(el('div', 'watch', "You're watching this game. You'll get a seat in the next one.")); return; }
  const cards = h.hand;
  const myTurn = S.phase === 'play' && h.turn === me() && !L.pending;
  const legal = myTurn ? new Set(F.legalMoves(cards, h.trick, h.trump, h.trumpBroken).map(c => c.id)) : null;
  for (const c of cards) {
    const b = cardEl(c, 'button');
    if (legal) b.classList.add(legal.has(c.id) ? 'legal' : 'dim');
    b.addEventListener('click', () => {
      if (!legal || L.pending) return;
      if (legal.has(c.id)) { L.pending = true; send({ t: 'play', id: c.id }); drawHand(); }
      else flash(F.whyIllegal(c, cards, h.trick, h.trump));
      drawMsg();
    });
    hand.append(b);
  }
}

/* Where you sit in the order for the trick `leader` starts. */
function myPlace(leader) {
  const n = S.g.n;
  if (!seated()) return who(leader) + ' leads.';
  const k = (me() - leader + n) % n;
  if (k === 0) return 'You lead.';
  return who(leader) + ' leads, you play ' + (k === n - 1 ? 'last' : ordinal(k + 1)) + '.';
}

function statusLine() {
  const g = S.g, h = g.h, d = g.dealer;
  const dealt = (d === me() ? 'You dealt' : who(d) + ' dealt');
  const waitNames = () => list(h.wait.map(who));
  const gone = h.wait.filter(s => !g.players[s].here);
  if (gone.length && ['trump', 'bid', 'play'].includes(S.phase)) {
    return list(gone.map(who)) + (gone.length === 1 ? ' has' : ' have') + ' dropped out. The computer steps in shortly.';
  }
  switch (S.phase) {
    case 'trump': return d === me() ? 'Your deal. Call trump before you look.' : who(d) + ' is calling trump.';
    case 'bid':
      if (seated() && !h.bidIn[me()]) return dealt + ', ' + F.SUIT_NAME[h.trump] + ' are trump. ' + myPlace(h.leader);
      return 'Waiting on ' + waitNames() + '.';
    case 'reveal': {
      if (!L.revealDone) return '';
      const total = h.bids.reduce((a, b) => a + b, 0);
      return 'The table bid ' + total + ' for ' + plural(h.size, 'trick') + '. ' + (total === h.size ? 'Everyone can make it.' : 'Somebody misses.');
    }
    case 'play':
      if (h.turn === me()) return h.trick.length ? 'Your turn. ' + cap(F.SUIT_NAME[h.trick[0].card.s]) + ' led.' : 'Your lead.';
      if (!seated() || h.trick.some(x => x.seat === me())) return 'Waiting on ' + who(h.turn) + '.';
      return myPlace(h.leader);
    case 'trickEnd': return h.winnerSeat === me() ? 'You take the trick.' : who(h.winnerSeat) + ' takes the trick.';
  }
  return '';
}
function drawMsg() { $('msg').textContent = Date.now() < L.noteUntil ? L.note : statusLine(); }

function drawGame() {
  const g = S.g, h = g.h;
  const hi = $('handInfo');
  hi.textContent = '';
  hi.append(el('b', null, 'Hand ' + (g.handIdx + 1) + ' of ' + g.sizes.length), plural(h.size, 'card') + ' each');
  const ti = $('trumpInfo');
  ti.textContent = '';
  if (h.trump) {
    const pill = el('span', 'trump ' + colorOf(h.trump));
    const words = el('span');
    words.append(el('b', null, cap(F.SUIT_NAME[h.trump])), el('small', null, 'trump'));
    pill.append(el('span', 'g', sym(h.trump)), words);
    ti.append(pill);
  }
  $('mark').textContent = h.trump ? sym(h.trump) : '';

  setStage(stageFor());                                   // may flip L.revealDone / L.revealAnim before the seats are drawn
  drawArrows();
  moveToken($('dealerTok'), g.dealer, -1);
  moveToken($('leadTok'), h.leader, 1);
  $('leadTok').classList.toggle('waiting', (S.phase === 'play' || S.phase === 'reveal' || S.phase === 'bid') && !h.trick.length);
  const seats = $('seats2');
  seats.textContent = '';
  for (let s = 0; s < g.n; s++) seats.append(seatEl(s));
  L.revealAnim = false;
  drawTrick();
  drawHand();
  drawMsg();
  drawSheet();
}

/* ---------- the middle of the table: announcements, trump call, bidding ---------- */

function setStage(spec) {
  const key = spec ? spec.key : '';
  if (key === L.stageKey) { if (spec && spec.update) spec.update(); return; }
  L.stageKey = key;
  L.timers.forEach(clearTimeout);
  L.timers = [];
  if (L.shakeOff) { L.shakeOff(); L.shakeOff = null; }
  $('stage').textContent = '';
  $('count').hidden = true;
  if (spec) spec.build($('stage'));
}

function annBox(big, small, suit, pointSeat) {
  const box = el('div', 'ann');
  if (suit) box.append(el('div', 'disc ' + colorOf(suit), sym(suit)));
  box.append(el('div', 'big', big));
  if (small) box.append(el('div', 'small', small));
  if (pointSeat != null) {                                // an arrow that points from the middle of the table at that seat
    const deg = 90 + (vp(pointSeat) * 360) / S.g.n, ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 60 28');
    svg.setAttribute('class', 'point');
    svg.style.transform = 'rotate(' + deg.toFixed(1) + 'deg)';
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', 'M5,14 H50 M38,4 L52,14 L38,24');
    svg.append(path);
    if (Math.sin(deg * Math.PI / 180) > 0) box.append(svg); else box.prepend(svg);
  }
  return box;
}

function stageFor() {
  const g = S.g, h = g.h, d = g.dealer, hand = g.handIdx;
  if (S.phase !== 'reveal') L.revealDone = S.phase !== 'bid';
  switch (S.phase) {
    case 'deal':
      return { key: 'deal:' + hand, build: st => st.append(annBox(d === me() ? 'You deal' : who(d) + ' deals',
        'Hand ' + (hand + 1) + ' of ' + g.sizes.length + ', ' + plural(h.size, 'card') + ' each', null, d)) };
    case 'trump':
      if (d === me()) return { key: 'pick:' + hand, build: buildTrumpPicker };
      return { key: 'calling:' + hand, build: st => st.append(annBox(who(d), 'is calling trump', null, d)) };
    case 'trumpShown':
      return { key: 'trump:' + hand, build: st => st.append(annBox(cap(F.SUIT_NAME[h.trump]), (d === me() ? 'You' : who(d)) + ' called trump', h.trump)) };
    case 'bid':
      if (seated() && !h.bidIn[me()]) return { key: 'bid:' + hand, build: buildBid };
      return { key: 'bidin:' + hand, build: st => st.append(annBox(seated() ? "You're in" : 'Bidding', '')), update: null };
    case 'reveal':
      return { key: 'count:' + hand, build: () => {
        L.revealDone = false;
        const c = $('count');
        c.hidden = false;
        ['1', '2', '3'].forEach((t, i) => later(() => { c.textContent = t; }, i * 520));
        c.textContent = '1';
        later(() => { c.hidden = true; L.revealDone = true; L.revealAnim = true; if (S && S.phase !== 'lobby') drawGame(); }, 1560);
      } };
    case 'trickEnd':
      return { key: 'sweep:' + hand + ':' + h.took.reduce((a, b) => a + b, 0), build: () => {
        later(() => {
          const pos = spot(h.winnerSeat, SEAT_R);
          document.querySelectorAll('#trick .tcard').forEach(c => { c.classList.remove('new'); place(c, pos); c.classList.add('swept'); });
        }, 1350);
      } };
  }
  return null;
}

function buildTrumpPicker(stage) {
  const grid = el('div', 'suits');
  for (const s of F.SUITS) {
    const b = el('button', 'suitBtn ' + colorOf(s), sym(s));
    b.type = 'button';
    b.setAttribute('aria-label', F.SUIT_NAME[s]);
    b.addEventListener('click', () => send({ t: 'trump', suit: s }));
    grid.append(b);
  }
  stage.append(grid);
}

function buildBid(stage) {
  const size = S.g.h.size;
  L.bid = 0;
  const minus = el('button', 'step', '−'), plus = el('button', 'step', '+');
  minus.type = plus.type = 'button';
  minus.id = 'bidDown'; plus.id = 'bidUp';
  minus.setAttribute('aria-label', 'One fewer'); plus.setAttribute('aria-label', 'One more');
  const num = el('div', null, '0'); num.id = 'bidNum';
  const row = el('div', 'stepper'); row.append(minus, num, plus);
  const fingers = el('div'); fingers.id = 'bidFingers';
  const show = el('button', 'btn primary', '1, 2, 3, show');
  show.type = 'button'; show.id = 'showBtn';
  const hint = el('div', 'hint', 'or shake your phone');
  hint.hidden = !L.motionSeen;
  const paint = () => {
    num.textContent = L.bid;
    minus.disabled = L.bid === 0; plus.disabled = L.bid === size;
    fingers.textContent = '';
    if (L.bid === 0) fingers.append(el('i', 'fist'));
    else for (let i = 0; i < Math.min(L.bid, 17); i++) fingers.append(el('i'));
  };
  const lock = () => { if (L.stageKey && L.stageKey.startsWith('bid:')) { show.disabled = true; send({ t: 'bid', n: L.bid }); } };
  minus.addEventListener('click', () => { askMotion(); if (L.bid > 0) { L.bid--; paint(); } });
  plus.addEventListener('click', () => { askMotion(); if (L.bid < size) { L.bid++; paint(); } });
  show.addEventListener('click', lock);
  stage.append(el('div', 'q', 'Your bid'), row, fingers, show, hint);
  paint();
  L.shakeOff = onShake(lock, () => { hint.hidden = false; });
}

/* ---------- shake to show ---------- */

/* iPhones only hand over motion data after a tap asks for it. Other phones just send it. */
function askMotion() {
  if (L.motionAsked) return;
  L.motionAsked = true;
  try {
    if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') DeviceMotionEvent.requestPermission().catch(() => {});
  } catch (e) {}
  keepAwake();
}
function onShake(fire, seen) {
  let last = null, hits = 0, firstHit = 0;
  const handler = e => {
    const a = e.accelerationIncludingGravity;
    if (!a || a.x == null) return;
    if (!L.motionSeen) { L.motionSeen = true; seen(); }
    const mag = Math.hypot(a.x, a.y, a.z);
    if (last != null && Math.abs(mag - last) > 13) {
      const now = Date.now();
      if (now - firstHit > 900) { hits = 0; firstHit = now; }
      if (++hits >= 3) { hits = 0; fire(); }
    }
    last = mag;
  };
  window.addEventListener('devicemotion', handler);
  return () => window.removeEventListener('devicemotion', handler);
}
function keepAwake() {
  try { if (navigator.wakeLock && !L.wake) navigator.wakeLock.request('screen').then(w => { L.wake = w; w.addEventListener('release', () => { L.wake = null; }); }).catch(() => {}); } catch (e) {}
}

/* ---------- sheets: hand scores, final scores, scorecard ---------- */

function closeSheet() { $('overlay').hidden = true; L.sheetKey = null; L.sheet = null; }

function table(head, rows, totalRow) {
  const t = el('table');
  const hr = el('tr');
  head.forEach(h => hr.append(el('th', null, h)));
  t.append(hr);
  const add = (r, cls) => {
    const tr = el('tr', cls);
    r.forEach(cell => {
      if (cell && typeof cell === 'object') tr.append(el('td', cell.cls, cell.t));
      else tr.append(el('td', null, String(cell)));
    });
    t.append(tr);
  };
  rows.forEach(r => add(r));
  if (totalRow) add(totalRow, 'total');
  const wrap = el('div', 'scroll');
  wrap.append(t);
  return wrap;
}

function drawSheet() {
  const g = S.g, h = g.h;
  let key = null;
  if (S.phase === 'score') key = 'score:' + g.handIdx + ':' + h.ready.join('') + ':' + h.wait.join(',');
  else if (S.phase === 'over') key = 'over:' + S.you.isHost;
  else if (L.sheet === 'card') key = 'card:' + g.history.length;
  if (key === L.sheetKey) return;
  L.sheetKey = key;
  if (!key) { $('overlay').hidden = true; return; }
  if (S.phase === 'score' || S.phase === 'over') L.sheet = null;
  const sheet = $('sheet');
  sheet.textContent = '';
  if (S.phase === 'score') {
    const e = g.history[g.history.length - 1];
    let title = 'Hand ' + g.history.length + ' scores';
    if (seated()) title = e.bids[me()] === e.took[me()] ? 'You hit your bid' : 'You missed by ' + Math.abs(e.bids[me()] - e.took[me()]);
    sheet.append(el('h2', null, title), el('p', null, 'Hand ' + g.history.length + ', ' + plural(e.size, 'card') + ', ' + F.SUIT_NAME[e.trump] + ' trump.'));
    const rows = [];
    for (let s = 0; s < g.n; s++) rows.push([who(s), e.bids[s], e.took[s], { t: signed(e.pts[s]), cls: e.bids[s] === e.took[s] ? 'good' : 'bad' }, e.totals[s]]);
    sheet.append(table(['Player', 'Bid', 'Took', 'This hand', 'Total'], rows));
    const last = g.handIdx === g.sizes.length - 1;
    const b = el('button', 'btn primary', last ? 'See final scores' : 'Next hand');
    b.type = 'button';
    b.id = 'readyBtn';
    if (!seated()) { b.disabled = true; b.textContent = 'Waiting on the players'; }
    else if (h.ready[me()]) { b.disabled = true; b.textContent = 'Waiting on ' + list(h.wait.map(who)); }
    b.addEventListener('click', () => { b.disabled = true; send({ t: 'ready' }); });
    sheet.append(b);
  } else if (S.phase === 'over') {
    const top = Math.max(...g.totals);
    const winners = g.totals.map((t, s) => (t === top ? s : -1)).filter(s => s >= 0);
    const line = winners.length > 1 ? list(winners.map(who)) + ' tie at ' + top : (winners[0] === me() ? 'You win' : who(winners[0]) + ' wins') + ' with ' + top;
    const hd = el('h2', null, line);
    hd.id = 'finalLine';
    sheet.append(hd);
    const order = g.totals.map((t, i) => i).sort((a, b) => g.totals[b] - g.totals[a]);
    sheet.append(table(['Player', 'Bids hit', 'Total'], order.map(i => [who(i), g.history.filter(e => e.bids[i] === e.took[i]).length + ' of ' + g.history.length, g.totals[i]])));
    if (S.you.isHost) {
      const b = el('button', 'btn primary', 'Play again');
      b.type = 'button';
      b.id = 'againBtn';
      b.addEventListener('click', () => send({ t: 'again' }));
      sheet.append(b);
    } else sheet.append(el('p', null, 'Waiting for ' + S.hostName + ' to set up the next game.'));
  } else {
    sheet.append(el('h2', null, 'Scorecard'));
    if (!g.history.length) sheet.append(el('p', null, 'No hands scored yet.'));
    else {
      sheet.append(el('p', null, 'Each box shows bid, then tricks taken, then points.'));
      const head = ['Hand'].concat(g.players.map((p, s) => who(s)));
      const rows = g.history.map((e, i) => [(i + 1) + '. ' + e.size + sym(e.trump)].concat(
        e.bids.map((b, s) => ({ t: b + ', ' + e.took[s] + ', ' + signed(e.pts[s]), cls: b === e.took[s] ? 'good' : 'bad' }))));
      sheet.append(table(head, rows, ['Total'].concat(g.totals.map(String))));
    }
    sheet.append(el('p', null, 'Table code ' + S.code + '.'));
    const b = el('button', 'btn primary', 'Back to the game');
    b.type = 'button';
    b.addEventListener('click', () => { closeSheet(); });
    const q = el('button', 'btn', 'Leave the table');
    q.type = 'button';
    q.style.marginLeft = '10px';
    q.addEventListener('click', () => { leaving = true; try { ws.close(); } catch (e) {} location.href = location.pathname; });
    sheet.append(b, q);
  }
  $('overlay').hidden = false;
  sheet.scrollTop = 0;
}

/* ---------- start-up ---------- */

function enter(tableCode) {
  const nameIn = $('nameIn');
  const name = nameIn.value.replace(/[<>]/g, '').trim().slice(0, 10);
  if (!name) { nameIn.focus(); nameIn.placeholder = 'Type your name first'; return; }
  store('fingers.name', name);
  code = tableCode;
  try { history.replaceState(null, '', '?t=' + code); } catch (e) {}
  keepAwake();
  connect();
}
const tableLink = () => location.origin + location.pathname + '?t=' + S.code;

function boot() {
  const nameIn = $('nameIn');
  nameIn.value = store('fingers.name') || '';
  const linkCode = (new URLSearchParams(location.search).get('t') || '').toUpperCase();
  const fromLink = /^[A-Z]{4}$/.test(linkCode) ? linkCode : null;
  if (fromLink) {
    $('joinBox').hidden = false;
    $('newBox').hidden = true;
    $('joinLinkBtn').textContent = 'Join table ' + fromLink;
    $('joinLinkBtn').addEventListener('click', () => enter(fromLink));
  }
  nameIn.addEventListener('keydown', e => { if (e.key === 'Enter') (fromLink ? $('joinLinkBtn') : $('newBtn')).click(); });
  $('newBtn').addEventListener('click', () => enter(randomId(4, CODE_LETTERS)));
  $('joinBtn').addEventListener('click', () => {
    const c = $('codeIn').value.toUpperCase().replace(/[^A-Z]/g, '');
    if (c.length !== 4) { $('codeIn').focus(); return; }
    enter(c);
  });
  $('codeIn').addEventListener('keydown', e => { if (e.key === 'Enter') $('joinBtn').click(); });

  const sendOpts = () => send({ t: 'opts', seats: +$('seats').value, mode: $('length').value });
  $('seats').addEventListener('change', sendOpts);
  $('length').addEventListener('change', sendOpts);
  $('startBtn').addEventListener('click', () => send({ t: 'start' }));
  $('shareBtn').addEventListener('click', () => {
    const data = { title: 'Fingers', text: 'Join my Fingers table', url: tableLink() };
    if (navigator.share) navigator.share(data).catch(() => {}); else $('copyBtn').click();
  });
  $('copyBtn').addEventListener('click', () => {
    const done = () => { $('copyBtn').textContent = 'Link copied'; setTimeout(() => { $('copyBtn').textContent = 'Copy the link'; }, 1800); };
    const oldWay = () => {                               // for browsers that block the clipboard API
      const t = el('textarea');
      t.value = tableLink();
      t.setAttribute('readonly', '');
      t.style.position = 'fixed';
      t.style.opacity = '0';
      document.body.append(t);
      t.select();
      try { document.execCommand('copy'); done(); } catch (e) {}
      t.remove();
    };
    if (navigator.clipboard) navigator.clipboard.writeText(tableLink()).then(done).catch(oldWay); else oldWay();
  });
  $('scoreBtn').addEventListener('click', () => { if (S && S.g && S.phase !== 'score' && S.phase !== 'over') { L.sheet = 'card'; drawSheet(); } });
}
boot();
