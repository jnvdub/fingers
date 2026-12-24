/* Fingers online. One Room per table code. The Room holds the only copy of the cards and tells each phone just what it may see. */
import { DurableObject } from 'cloudflare:workers';
import * as G from './game.js';

const STALE_MS = 6 * 60 * 60 * 1000;      // an empty table older than this starts fresh for the next people who use its code

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.R = null;
    const s = Number(env.SPEED);
    if (s > 0) G.setSpeed(s);
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  async load(code) {
    if (this.R) return this.R;
    this.R = (await this.ctx.storage.get('room')) || (code ? G.newRoom(code) : null);
    if (this.R) this.syncHere(null);
    return this.R;
  }

  /* After a restart the saved "is connected" flags can be stale. The open sockets are the truth. */
  syncHere(skip) {
    const live = new Set();
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === skip) continue;
      const a = ws.deserializeAttachment();
      if (a && a.pid) live.add(a.pid);
    }
    for (const p of this.R.people) p.connected = live.has(p.pid);
    return live;
  }

  async fetch(req) {
    if (req.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket', { status: 426 });
    const code = new URL(req.url).pathname.split('/').pop();
    await this.load(code);
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    pair[1].serializeAttachment({ code });
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  async webSocketMessage(ws, raw) {
    if (typeof raw !== 'string' || raw.length > 2000) return;
    let m;
    try { m = JSON.parse(raw); } catch (e) { return; }
    if (!m || typeof m !== 'object') return;
    const att = ws.deserializeAttachment() || {};
    const now = Date.now();
    let R = await this.load(att.code);
    if (!R) return;
    if (m.t === 'hello') {
      const pid = String(m.pid || '');
      if (!/^[A-Za-z0-9_-]{8,64}$/.test(pid)) return;
      if (!R.people.some(p => p.connected) && now - R.touched > STALE_MS) R = this.R = G.newRoom(att.code);
      for (const other of this.ctx.getWebSockets()) {        // the same person opening a second tab replaces the first
        if (other === ws) continue;
        const a = other.deserializeAttachment();
        if (a && a.pid === pid) { other.serializeAttachment({ code: att.code }); try { other.close(4000, 'Opened somewhere else'); } catch (e) {} }
      }
      ws.serializeAttachment({ code: att.code, pid });
      G.join(R, pid, m.name, now);
    } else {
      if (!att.pid) return;
      const err = G.action(R, att.pid, m, now);
      if (err) { try { ws.send(JSON.stringify({ t: 'err', msg: err })); } catch (e) {} return; }
    }
    await this.commit(now);
  }

  async webSocketClose(ws, code, reason) { await this.gone(ws); try { ws.close(code, reason); } catch (e) {} }
  async webSocketError(ws) { await this.gone(ws); }

  async gone(ws) {
    const att = ws.deserializeAttachment() || {};
    const R = await this.load(att.code);
    if (!R || !att.pid) return;
    const live = this.syncHere(ws);
    if (live.has(att.pid)) return;
    const now = Date.now();
    const p = R.people.find(x => x.pid === att.pid);
    if (p) p.connected = true;               // let drop() see the change
    G.drop(R, att.pid, now);
    await this.commit(now, ws);
  }

  async alarm() {
    const R = await this.load(null);
    if (!R) return;
    const now = Date.now();
    for (let i = 0; i < 6 && R.timer && now >= R.timer.at - 5; i++) G.tick(R, now);
    await this.commit(now);
  }

  async commit(now, skip) {
    const R = this.R;
    R.touched = now;
    await this.ctx.storage.put('room', R);
    if (R.timer) await this.ctx.storage.setAlarm(R.timer.at); else await this.ctx.storage.deleteAlarm();
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === skip) continue;
      const a = ws.deserializeAttachment();
      if (!a || !a.pid) continue;
      try { ws.send(JSON.stringify({ t: 'state', s: G.view(R, a.pid) })); } catch (e) {}
    }
  }
}

export default {
  async fetch(req, env) {
    const m = new URL(req.url).pathname.match(/^\/ws\/([A-Z]{4})$/);
    if (m) return env.ROOMS.get(env.ROOMS.idFromName(m[1])).fetch(req);
    return new Response('Not found', { status: 404 });
  }
};
