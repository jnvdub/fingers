# Fingers online

The family card game Fingers, playable from a link. Rules follow `2026-11-29_fingers_rules-v1.md` (Classic style).

## How it works

- Someone starts a table and gets a 4-letter code and a link.
- Everyone else opens the link, types a name, and sits down. No accounts.
- A small server (a Cloudflare Durable Object, one per table) holds the cards and enforces the rules.
  Each phone is only ever sent its own hand.
- The computer plays any empty seat. If a player drops out, the computer covers for them after 20 seconds
  and hands the seat back when they return. A person who joins late takes over a computer seat.
- If everybody leaves, the table pauses instead of playing on by itself.

## Folder map

| Path | What it is |
|---|---|
| `public/index.html`, `public/style.css`, `public/app.js` | The page people see: home, lobby, table |
| `public/engine.js` | The rules (legal cards, who wins a trick, scoring, computer players). Shared by the page and the server |
| `public/bricolage.woff2` | The typeface (Bricolage Grotesque, SIL Open Font License) |
| `src/game.js` | Table logic: joining, dealing, trump call, bids, play, scoring, drop-outs |
| `src/worker.js` | The Cloudflare part: sockets, saving the table, timers |
| `wrangler.jsonc` | Cloudflare settings |
| `tests/test_game.mjs` | Plays hundreds of full games against the table logic and checks rules, scores and hidden hands |
| `tests/test_ws.mjs` | Joins a running server as several players over real sockets and plays a game |

## Commands (for whoever maintains this)

Run the logic tests:

```
npm test
```

Run it on this computer at http://127.0.0.1:8787 :

```
npm run dev
```

Deploying is automatic once the GitHub repo is connected to Cloudflare: every push to `main` goes live.
