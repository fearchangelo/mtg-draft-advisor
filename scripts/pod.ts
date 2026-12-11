/**
 * Drafts a full pod of 8 AI drafters from the same packs, builds their decks and seeds a bracket.
 *
 *   npx tsx scripts/pod.ts [seed]      -> data/pods/pod-<seed>.draft.json
 *
 * pipeline/pod_games.py then plays the bracket in Forge (via arc-mtg-ai's bridge).
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { loadSet, PAIR_NAMES, type RawSet } from '../src/advisor/data';
import { buildDeck, isOver, newDraft, SEATS, step, STRATEGY_LABELS, type Strategy } from '../src/advisor/draft';

const seed = Number(process.argv[2] ?? Math.floor(Math.random() * 1e6));
const set = loadSet(JSON.parse(readFileSync('public/data/TRK.json', 'utf8')) as RawSet);

// Two of each strategy, alternating around the table so no two of a kind sit side by side.
const strategies: Strategy[] = ['advisor', 'pick-order', 'win-rate', 'bot', 'advisor', 'pick-order', 'win-rate', 'bot'];

let draft = newDraft(set, seed, strategies);
while (!isOver(draft)) draft = step(set, draft);

const BASICS: Record<string, string> = { W: 'Plains', U: 'Island', B: 'Swamp', R: 'Mountain', G: 'Forest' };

const players = draft.seats.map((seat, i) => {
  const deck = buildDeck(set, seat.history);
  const cards: Record<string, number> = {};
  for (const c of [...deck.spells, ...deck.lands]) cards[c.name] = (cards[c.name] ?? 0) + 1;
  for (const [color, n] of Object.entries(deck.basics)) if (n) cards[BASICS[color]] = (cards[BASICS[color]] ?? 0) + n;
  // The advisor's estimate of deck strength: sum of the 23 spells' points inside the deck's pair.
  const rating = deck.spells.reduce((s, c) => s + c.pairPower[deck.pair], 0);
  return {
    seat: i,
    strategy: strategies[i],
    label: `${STRATEGY_LABELS[strategies[i]]} (seat ${i + 1})`,
    pair: deck.pair,
    archetype: PAIR_NAMES[deck.pair],
    rating: Math.round(rating * 10) / 10,
    picks: seat.history.map((h) => set.cards[h.pick].name),
    cards,
    sideboard: deck.sideboard.map((c) => c.name),
  };
});

// Standard bracket seeding by estimated strength: 1v8, 4v5, 2v7, 3v6.
const bySeed = [...players].sort((a, b) => b.rating - a.rating).map((p) => p.seat);
const quarterfinals = [
  [bySeed[0], bySeed[7]],
  [bySeed[3], bySeed[4]],
  [bySeed[1], bySeed[6]],
  [bySeed[2], bySeed[5]],
];

mkdirSync('data/pods', { recursive: true });
const out = `data/pods/pod-${seed}.draft.json`;
writeFileSync(out, JSON.stringify({ seed, set: set.code, built: set.built, players, seeds: bySeed, quarterfinals }, null, 1));
console.log(`${out}`);
for (const [rank, s] of bySeed.entries()) {
  const p = players[s];
  const total = Object.values(p.cards).reduce((a, b) => a + b, 0);
  console.log(`#${rank + 1} ${p.label.padEnd(30)} ${p.pair} ${p.archetype.padEnd(9)} rating ${p.rating}  (${total} cards)`);
}
if (players.length !== SEATS) throw new Error('bad pod');
