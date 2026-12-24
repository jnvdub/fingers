/* Fingers rules engine. Pure functions, no screen code. Used by both the server and the page.
   Follows the rulebook: 2026-11-29_fingers_rules-v1.md */
export const Fingers = (() => {
  const SUITS = ['S', 'H', 'C', 'D'];
  const SUIT_NAME = { S: 'spades', H: 'hearts', C: 'clubs', D: 'diamonds' };
  const SUIT_ONE = { S: 'spade', H: 'heart', C: 'club', D: 'diamond' };
  const SUIT_SYM = { S: '\u2660', H: '\u2665', C: '\u2663', D: '\u2666' };
  const rankLabel = r => ({ 11: 'J', 12: 'Q', 13: 'K', 14: 'A' }[r] || String(r));

  function makeDeck() {
    const d = [];
    for (const s of SUITS) for (let r = 2; r <= 14; r++) d.push({ s, r, id: s + r });
    return d;
  }
  function shuffle(a, rnd = Math.random) {
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }
  const maxHand = n => Math.floor(52 / n);

  /* Deal sizes for a whole game. Down to the bottom, then back up. The bottom hand is played once. */
  function handSizes(n, mode) {
    const max = maxHand(n);
    const down = [];
    if (mode === 'quick') {
      for (let i = Math.min(5, max); i >= 1; i--) down.push(i);
      return down;
    }
    for (let i = max; i >= 1; i--) {
      if (mode === 'odd' && i % 2 === 0) continue;
      if (mode === 'even' && i % 2 === 1) continue;
      down.push(i);
    }
    return down.concat(down.slice(0, -1).reverse());
  }

  function sortHand(hand, trump) {
    const order = [trump].concat(SUITS.filter(s => s !== trump));
    return hand.slice().sort((a, b) => order.indexOf(a.s) - order.indexOf(b.s) || b.r - a.r);
  }

  /* Does card c beat the card that is winning right now? */
  function beats(c, win, trump) {
    if (c.s === win.s) return c.r > win.r;
    return c.s === trump;
  }
  /* trick = [{seat, card}, ...] in play order. Returns the index of the winning play. */
  function currentWinner(trick, trump) {
    let best = 0;
    for (let i = 1; i < trick.length; i++) if (beats(trick[i].card, trick[best].card, trump)) best = i;
    return best;
  }

  function legalMoves(hand, trick, trump, trumpBroken) {
    if (!trick.length) {
      if (trumpBroken) return hand.slice();
      const non = hand.filter(c => c.s !== trump);
      return non.length ? non : hand.slice();
    }
    const led = trick[0].card.s;
    const inSuit = hand.filter(c => c.s === led);
    if (!inSuit.length) return hand.slice();            // out of the led suit: anything goes
    const win = trick[currentWinner(trick, trump)].card;
    if (win.s !== led) return inSuit;                   // a trump is winning: must-beat is off
    const higher = inSuit.filter(c => c.r > win.r);
    return higher.length ? higher : inSuit;             // must-beat
  }

  function whyIllegal(card, hand, trick, trump) {
    if (!trick.length) return "You can't lead " + SUIT_NAME[trump] + ' until a trump card has been played.';
    const led = trick[0].card.s;
    if (card.s !== led) return 'You have ' + SUIT_NAME[led] + ', so you have to play one.';
    const win = trick[currentWinner(trick, trump)].card;
    return 'You can beat the ' + rankLabel(win.r) + ', so you have to. Play a higher ' + SUIT_ONE[led] + '.';
  }

  const scoreHand = (bid, took) => (bid === took ? 30 + 10 * took : -10 * Math.abs(bid - took));

  /* ---------- computer players ---------- */

  /* Rough strength of one hand, before it is scaled to the table. */
  function rawStrength(hand, trump, n, leadsFirst) {
    const h = hand.length;
    const fo = Math.min(1, ((n - 1) * h) / Math.max(1, 52 - h));   // chance any one unseen card sits in an opponent's hand
    const dealt = Math.min(1, (n * h) / 52);
    const suitLed = leadsFirst ? 1 : 1 - Math.pow(0.75, h);        // chance a side-suit card ever gets to follow its own suit
    const len = {};
    for (const c of hand) len[c.s] = (len[c.s] || 0) + 1;
    const shortSuits = SUITS.filter(s => s !== trump && (len[s] || 0) <= 1).length;
    let exp = 0;
    for (const c of hand) {
      const x = (c.r - 2) / 12;
      const mineHigher = hand.filter(y => y.s === c.s && y.r > c.r).length;
      const pTop = Math.pow(1 - fo, 14 - c.r - mineHigher);
      let sharp, soft;
      if (c.s === trump) {
        sharp = pTop + (1 - pTop) * (shortSuits > 0 ? 0.3 : 0.1);
        soft = 0.3 + 0.7 * Math.pow(x, 1.5);
      } else {
        const pNotRuffed = Math.pow(1 - 0.12 * Math.min(1, h / 6), Math.max(0, len[c.s] - 1));
        sharp = pTop * pNotRuffed * 0.85 * suitLed;
        soft = 0.9 * Math.pow(x, 3) * suitLed;
      }
      exp += sharp * (1 - 0.5 * dealt) + soft * 0.5 * dealt;
    }
    return exp;
  }

  /* Scale factor so that a table of average hands bids about as many tricks as there are to win. */
  const calib = new Map();
  function calibration(n, h) {
    const key = n + ':' + h;
    if (!calib.has(key)) {
      let sum = 0;
      const N = 300;
      for (let i = 0; i < N; i++) {
        const deck = shuffle(makeDeck());
        const trump = SUITS[i % 4];
        sum += rawStrength(deck.slice(0, h), trump, n, i % n === 0);
      }
      calib.set(key, sum > 0 ? (h / n) / (sum / N) : 1);
    }
    return calib.get(key);
  }

  function estimateBid(hand, trump, n, leadsFirst = false, rnd = Math.random) {
    const h = hand.length;
    const exp = rawStrength(hand, trump, n, leadsFirst) * calibration(n, h);
    const bid = Math.round(exp + (rnd() - 0.5) * 0.4);
    return Math.max(0, Math.min(h, bid));
  }

  function chooseCard({ hand, trick, trump, trumpBroken, need, n }) {
    const legal = legalMoves(hand, trick, trump, trumpBroken);
    const power = c => c.r + (c.s === trump ? 20 : 0);
    const lowest = a => a.reduce((m, c) => (power(c) < power(m) ? c : m));
    const highest = a => a.reduce((m, c) => (power(c) > power(m) ? c : m));
    if (!trick.length) return need > 0 ? highest(legal) : lowest(legal);
    const win = trick[currentWinner(trick, trump)].card;
    const winners = legal.filter(c => beats(c, win, trump));
    const losers = legal.filter(c => !beats(c, win, trump));
    const last = trick.length === n - 1;
    if (need > 0) {
      if (winners.length) return last ? lowest(winners) : highest(winners);
      return lowest(losers);
    }
    if (losers.length) return highest(losers);
    return last ? highest(winners) : lowest(winners);
  }

  return { SUITS, SUIT_NAME, SUIT_ONE, SUIT_SYM, rankLabel, makeDeck, shuffle, maxHand, handSizes, sortHand,
    beats, currentWinner, legalMoves, whyIllegal, scoreHand, estimateBid, chooseCard };
})();
