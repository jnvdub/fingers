# Fingers online: status

Last updated: 2026-12-24 (code pushed to GitHub; logic tests re-run, 400 games pass)

## Built and tested

- Table server: lobby, host options (seats 3 to 7, game length), deal announcement, dealer calls trump before
  any cards are dealt, simultaneous hidden bids, play with the must-beat and follow-suit rules enforced on the server,
  scoring, final scores, play again.
- Computer players fill empty seats, cover for dropped players, and give the seat back on return.
- Late joiners take over a computer seat. Extra people watch.
- Reconnect after a dropped connection. A second tab replaces the first.
- The page: home, join by link, lobby with share and copy link, the v6 table (dealer button, lead marker,
  order numbers, big bids, big trump badge) rotated so each person sits at the bottom of their own screen.
- Tests: 400 full games against the table logic (rules, scores, nobody sees another hand, drop-outs, late joiners,
  empty-table pause). One full game over real sockets in Cloudflare's local runtime. One full game in three real
  browser windows at two phone sizes and one laptop size.

## Not done yet

- Not deployed. The code is on GitHub (https://github.com/jnvdub/fingers, private, branch `main`) but not connected
  to Cloudflare yet. It has only run in Cloudflare's local runtime on the build machine.
- Shake to show your bid is written but has never run on a real phone.
- Only the Classic style. Highest-bidder trump, wild cards and jokers are not built.
- Phone layout with 6 or 7 players is crowded.
- No timer for a player who is connected but not playing. The table waits for them.

## Next steps

1. DONE 2026-12-24: J created the private repo https://github.com/jnvdub/fingers.
2. DONE 2026-12-24: Claude pushed this folder to it (branch `main`).
3. J makes a free Cloudflare account and connects the repo (Workers & Pages, import the repository, Save and Deploy).
4. Test on real phones with family: joining, shake, a full game.
5. Phone layout pass for 6 and 7 players.
