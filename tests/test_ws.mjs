import assert from 'node:assert';
import { Fingers as F } from '../public/engine.js';
const URL_BASE = process.argv[2] || 'ws://127.0.0.1:8787';
const rnd = n => Math.floor(Math.random() * n);
const pick = a => a[rnd(a.length)];
const code = Array.from({ length: 4 }, () => pick('BCDFGHJKLMNPQRSTVWXZ'.split(''))).join('');
const sleep = ms => new Promise(r => setTimeout(r, ms));

class Client {
  constructor(name) { this.name = name; this.pid = 'test' + name + rnd(1e12).toString(36).padStart(8, '0'); this.S = null; this.errs = []; this.states = 0; this.acted = ''; this.closed = null; }
  connect() {
    return new Promise((res, rej) => {
      const ws = this.ws = new WebSocket(URL_BASE + '/ws/' + code);
      ws.onopen = () => { ws.send(JSON.stringify({ t: 'hello', pid: this.pid, name: this.name })); };
      ws.onmessage = e => {
        if (e.data === 'pong') { this.pong = true; return; }
        const m = JSON.parse(e.data);
        if (m.t === 'err') { this.errs.push(m.msg); return; }
        this.S = m.s; this.states++; this.check(); if (!this.passive) this.act(); res();
      };
      ws.onclose = e => { this.closed = e.code; };
      ws.onerror = () => rej(new Error('ws error'));
    });
  }
  send(m) { this.ws.send(JSON.stringify(m)); }
  check() {
    const S = this.S, txt = JSON.stringify(S);
    assert(!txt.includes('"hands"') && !txt.includes('"pid"'), 'server fields leaked');
    if (!S.g || !S.g.h) return;
    const h = S.g.h, mine = new Set(h.hand.map(c => c.id).concat(h.trick.map(t => t.card.id)));
    for (const id of txt.match(/"id":"[SHCD]\d+"/g) || []) assert(mine.has(id.slice(6, -1)), this.name + ' saw a card that is not theirs');
    if (S.phase === 'bid') assert.strictEqual(h.bids, null);
    if (S.you.seat != null && h.counts) assert.strictEqual(h.hand.length, h.counts[S.you.seat]);
  }
  act() {
    const S = this.S, seat = S.you.seat;
    if (!S.g || seat == null) return;
    const h = S.g.h, key = S.phase + ':' + S.g.handIdx + ':' + h.trick.length + ':' + h.took.join('');
    if (this.acted === key) return;
    if (S.phase === 'trump' && S.g.dealer === seat) { this.acted = key; this.send({ t: 'trump', suit: pick(F.SUITS) }); }
    else if (S.phase === 'bid' && !h.bidIn[seat]) { this.acted = key; this.send({ t: 'bid', n: Math.min(h.size, rnd(3)) }); }
    else if (S.phase === 'play' && h.turn === seat) { this.acted = key; this.send({ t: 'play', id: pick(F.legalMoves(h.hand, h.trick, h.trump, h.trumpBroken)).id }); }
    else if (S.phase === 'score' && !h.ready[seat]) { this.acted = key; this.send({ t: 'ready' }); }
  }
}

const t0 = Date.now();
const A = new Client('Joe'), B = new Client('Mom'), C = new Client('Dad');
await A.connect(); await B.connect(); await C.connect();
await sleep(300);
assert.strictEqual(A.S.phase, 'lobby'); assert.strictEqual(A.S.lobby.length, 3); assert(A.S.you.isHost && !B.S.you.isHost);
B.send({ t: 'start' }); await sleep(200); assert.strictEqual(B.S.phase, 'lobby', 'a non-host started the game'); assert(B.errs.length === 1);
A.ws.send('ping'); await sleep(200); assert(A.pong, 'no pong');
A.send({ t: 'opts', seats: 4, mode: 'quick' }); A.send({ t: 'start' });
await sleep(400);
assert.strictEqual(A.S.g.n, 4); assert.strictEqual(A.S.g.players.filter(p => p.bot).length, 1);
console.log('table', code, 'started: seats', A.S.g.players.map(p => p.name + (p.bot ? '*' : '')).join(', '));

// while hand 2 is being played: Dad's phone drops, then comes back; a 4th person joins late and takes the computer's seat
let dropped = false, late = null, twoTabs = false;
while (A.S.phase !== 'over') {
  await sleep(100);
  assert(Date.now() - t0 < 150000, 'game did not finish, phase ' + A.S.phase + ' hand ' + A.S.g.handIdx);
  if (!dropped && A.S.g.handIdx === 1 && A.S.phase === 'play') {
    dropped = true; C.ws.close(); await sleep(500);
    assert.strictEqual(A.S.g.players[C.S.you.seat].here, false, 'drop not noticed');
    await sleep(700); await C.connect(); await sleep(300);
    assert.strictEqual(A.S.g.players[C.S.you.seat].here, true, 'return not noticed');
    assert(C.S.g.h.hand.length === C.S.g.h.counts[C.S.you.seat], 'hand not restored after reconnect');
    console.log('  drop and reconnect ok');
  }
  if (!late && A.S.g.handIdx === 2) {
    late = new Client('Sis'); await late.connect(); await sleep(300);
    assert(late.S.you.seat != null && A.S.g.players[late.S.you.seat].name === 'Sis' && !A.S.g.players[late.S.you.seat].bot, 'late joiner not seated');
    console.log('  late joiner took the computer seat ok');
  }
  if (!twoTabs && A.S.g.handIdx === 3) {
    twoTabs = true; const old = B.ws; B.passive = false; await B.connect(); await sleep(400);
    assert.strictEqual(old.readyState, 3, 'old tab still open');
    console.log('  second tab replaced the first ok');
  }
}
await sleep(300);
for (const c of [A, B, C, late]) { assert.strictEqual(c.S.phase, 'over'); assert.strictEqual(c.S.g.history.length, 5); assert.deepStrictEqual(c.S.g.totals, A.S.g.totals); }
const g = A.S.g;
g.totals.forEach((t, s) => assert.strictEqual(t, g.history.reduce((a, e) => a + F.scoreHand(e.bids[s], e.took[s]), 0)));
console.log('final:', g.players.map((p, s) => p.name + ' ' + g.totals[s]).join(', '), '| states received by Joe:', A.states, '| secs', ((Date.now() - t0) / 1000).toFixed(0));
A.send({ t: 'again' }); await sleep(300); assert.strictEqual(B.S.phase, 'lobby');
// everyone leaves: the table must go quiet
for (const c of [A, B, C, late]) c.ws.close();
console.log('OK');
process.exit(0);
