import assert from 'node:assert';
import * as G from '../src/game.js';
import { Fingers as F } from '../public/engine.js';

const rnd = n => Math.floor(Math.random() * n);
const pick = a => a[rnd(a.length)];
let played = 0, tricks = 0, games = 0, hands = 0, covers = 0, dropins = 0, freezes = 0, rejected = 0;

function checkViews(R, pids) {
  const g = R.g;
  for (const pid of pids) {
    const v = G.view(R, pid);
    const txt = JSON.stringify(v);
    assert(!txt.includes('"hands"') && !txt.includes('"pid"'), 'view leaks server fields');
    if (!v.g || !v.g.h) continue;
    const h = g.h, seat = v.you.seat;
    if (h.hands) {
      const mine = seat == null ? [] : h.hands[seat].map(c => c.id).sort();
      assert.deepStrictEqual(v.g.h.hand.map(c => c.id).sort(), mine, 'own hand wrong');
      // every card id in the view must be in my hand, on the table, or nowhere else
      const allowed = new Set(mine.concat(h.trick.map(t => t.card.id)));
      for (const id of txt.match(/"id":"[SHCD]\d+"/g) || []) assert(allowed.has(id.slice(6, -1)), 'saw a card that is not mine: ' + id);
    }
    if (R.phase === 'bid') { assert.strictEqual(v.g.h.bids, null, 'bids visible before the reveal'); }
    if (R.phase === 'trump' || R.phase === 'deal') assert(!h.hands, 'cards dealt before trump was called');
  }
}

function playGame(opt) {
  const R = G.newRoom('TEST');
  let now = 1e6;
  const pids = [];
  const addHuman = name => { const pid = 'pid_' + name + '_' + rnd(1e9); pids.push(pid); G.join(R, pid, name, now); return pid; };
  for (let i = 0; i < opt.humans; i++) addHuman('H' + i);
  const host = pids[0];
  assert.strictEqual(G.action(R, pids[pids.length - 1], { t: 'start' }, now), opt.humans > 1 ? 'not allowed' : null);
  if (opt.humans === 1) { /* started already by the line above */ } else {
    assert.strictEqual(G.action(R, host, { t: 'opts', seats: opt.seats, mode: opt.mode }, now), null);
    assert.strictEqual(G.action(R, host, { t: 'start' }, now), null);
  }
  if (opt.humans === 1) { R.phase = 'lobby'; R.g = null; R.timer = null; G.action(R, host, { t: 'opts', seats: opt.seats, mode: opt.mode }, now); G.action(R, host, { t: 'start' }, now); }
  const g = R.g;
  assert.strictEqual(g.n, Math.max(3, opt.seats, opt.humans));
  assert.strictEqual(g.sizes.length, F.handSizes(g.n, opt.mode).length);
  const gone = new Set();
  let steps = 0, lastHandIdx = -1, lateDone = false;
  while (R.phase !== 'over') {
    assert(++steps < 200000, 'stuck in phase ' + R.phase);
    checkViews(R, pids);
    if (g.handIdx !== lastHandIdx) { lastHandIdx = g.handIdx; hands++; }
    // random comings and goings
    if (opt.chaos && Math.random() < 0.02) {
      const pid = pick(pids);
      if (gone.has(pid)) { gone.delete(pid); G.join(R, pid, null, now); } else { gone.add(pid); G.drop(R, pid, now); covers++; }
    }
    if (opt.late && !lateDone && g.handIdx >= 1 && g.players.some(p => p.bot)) {
      lateDone = true; const pid = addHuman('Late'); const v = G.view(R, pid);
      assert(v.you.seat != null && !g.players[v.you.seat].bot, 'late joiner did not get a seat'); dropins++;
    }
    if (opt.empty && Math.random() < 0.004 && gone.size < pids.length) {            // everyone leaves, the table must pause
      for (const pid of pids) if (!gone.has(pid)) { gone.add(pid); G.drop(R, pid, now); }
      let guard = 0;
      while (R.timer && guard++ < 50) { now = R.timer.at; G.tick(R, now); }
      assert(!R.timer && guard < 50, 'table kept running with nobody there');
      freezes++;
      now += 3600e3;
      const back = pick(pids); gone.delete(back); G.join(R, back, null, now);
      continue;
    }
    // a waiting human acts
    const h = g.h;
    const here = pids.filter(pid => !gone.has(pid));
    let acted = false;
    for (const pid of here.sort(() => Math.random() - 0.5)) {
      const v = G.view(R, pid), seat = v.you.seat;
      if (seat == null) continue;
      if (R.phase === 'trump' && g.dealer === seat) {
        assert(G.action(R, pid, { t: 'trump', suit: 'X' }, now) !== null);
        assert.strictEqual(G.action(R, pid, { t: 'trump', suit: pick(F.SUITS) }, now), null); acted = true; break;
      }
      if (R.phase === 'bid' && !h.bidIn[seat]) {
        assert(G.action(R, pid, { t: 'bid', n: h.size + 1 }, now) !== null); assert(G.action(R, pid, { t: 'bid', n: 0.5 }, now) !== null);
        const n = Math.min(h.size, rnd(3));
        assert.strictEqual(G.action(R, pid, { t: 'bid', n }, now), null);
        assert(G.action(R, pid, { t: 'bid', n }, now) !== null, 'changed a locked bid'); acted = true; break;
      }
      if (R.phase === 'play') {
        if (h.turn !== seat) { if (v.g.h.hand.length) { assert(G.action(R, pid, { t: 'play', id: v.g.h.hand[0].id }, now) !== null, 'played out of turn'); rejected++; } continue; }
        const hand = v.g.h.hand, legal = F.legalMoves(hand, v.g.h.trick, v.g.h.trump, v.g.h.trumpBroken);
        const bad = hand.find(c => !legal.includes(c));
        if (bad) { const before = JSON.stringify(R); assert(G.action(R, pid, { t: 'play', id: bad.id }, now) !== null, 'illegal card accepted'); assert.strictEqual(JSON.stringify(R), before); rejected++; }
        assert(G.action(R, pid, { t: 'play', id: 'S99' }, now) !== null);
        assert.strictEqual(G.action(R, pid, { t: 'play', id: pick(legal).id }, now), null); acted = true; break;
      }
      if (R.phase === 'score' && !h.ready[seat] && Math.random() < 0.7) {
        const e = g.history[g.history.length - 1];
        assert.strictEqual(e.took.reduce((a, b) => a + b, 0), e.size);
        e.pts.forEach((p, s) => assert.strictEqual(p, F.scoreHand(e.bids[s], e.took[s])));
        assert.strictEqual(G.action(R, pid, { t: 'ready' }, now), null); acted = true; break;
      }
    }
    if (acted || R.phase === 'over') continue;
    if (R.timer) { now = Math.max(now, R.timer.at); G.tick(R, now); continue; }
    // nothing to do and no clock: someone we wait on must be away and uncovered, or everyone is gone
    if (!here.length) { const back = pick(pids); gone.delete(back); G.join(R, back, null, now); continue; }
    assert.fail('deadlock in phase ' + R.phase + ' wait=' + JSON.stringify(G.view(R, here[0]).g.h.wait));
  }
  assert.strictEqual(g.history.length, g.sizes.length);
  played += g.history.length; tricks += g.history.reduce((x, e) => x + e.size, 0);
  g.totals.forEach((t, s) => assert.strictEqual(t, g.history.reduce((a, e) => a + e.pts[s], 0)));
  const hostNow = pids.find(pid => !gone.has(pid) && G.view(R, pid).you.isHost);
  if (hostNow) { assert.strictEqual(G.action(R, hostNow, { t: 'again' }, now), null); assert.strictEqual(R.phase, 'lobby'); assert.strictEqual(R.g, null); }
  games++;
}

for (let i = 0; i < 400; i++) {
  playGame({ humans: 1 + rnd(7), seats: 3 + rnd(5), mode: pick(['quick', 'odd', 'even', 'full']), chaos: i % 2 === 1, late: i % 3 === 0, empty: i % 5 === 4 });
}
console.log(`OK: ${games} online games, ${played} hands, ${tricks} tricks, ${rejected} bad moves refused, ${covers} drop-outs, ${dropins} late joiners seated, ${freezes} empty-table pauses`);
