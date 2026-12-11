/**
 * A pod: eight drafters, their 40-card decks and a seeded single-elimination bracket. Shared by the site (the human's
 * draft), the tournament Lambda (which rebuilds the AI decks itself) and scripts/pod.ts (all-AI pods).
 */

import { PICKS_PER_PACK, TOTAL_PICKS } from './advisor';
import { COLORS, fits, PAIR_NAMES, PAIRS, type Card, type Color, type Pair, type SetData } from './data';
import { buildDeck, isOver, newDraft, SEATS, seededRng, step, STRATEGY_LABELS, type Draft, type Strategy } from './draft';

/**
 * The AI drafters are named after the top 16 of an MTGO Standard Challenge (Standard Challenge 32, 11 December 2026,
 * mtgo.com/decklists). The names are a nod to real players; the drafting is this project's AI.
 */
export const MTGO_PLAYERS = [
  'LucasG1ggs',
  'moreno13',
  'SpockVidaLoka',
  'Venom01',
  'NathanOfTheGiltLeaf',
  'fanahova',
  'tchuco',
  'ChuChuMTFKR',
  'cs2376jr',
  'Skeptic2304',
  'lvdaslvdas',
  'TheTaxCollector',
  'sidisi',
  'manohito',
  'MrTreeCat',
  'Keeney',
];
export const MTGO_SOURCE = 'MTGO Standard Challenge 32 (11 December 2026) top 16';

/** You and seven AI drafters: two contextual advisors, two pick-order drafters, one win-rate drafter, two bots. */
export const HUMAN_POD: Strategy[] = ['human', 'advisor', 'bot', 'pick-order', 'bot', 'win-rate', 'advisor', 'bot'];
/** Eight AI drafters, two of each kind, alternating around the table. */
export const AI_POD: Strategy[] = ['advisor', 'pick-order', 'win-rate', 'bot', 'advisor', 'pick-order', 'win-rate', 'bot'];

export const BASIC_NAMES: Record<Color, string> = { W: 'Plains', U: 'Island', B: 'Swamp', R: 'Mountain', G: 'Forest' };
const BASICS = new Set(Object.values(BASIC_NAMES));
export const isBasic = (name: string) => BASICS.has(name);

/** Card name to copies. */
export type DeckList = Record<string, number>;

export interface PodPlayer {
  seat: number;
  name: string;
  strategy: Strategy;
  /** How this seat drafted, for display. */
  style: string;
  human: boolean;
  pair: Pair;
  archetype: string;
  /** The advisor's estimate of deck strength: the spells' points in the deck's colors, summed. */
  rating: number;
  picks: string[];
  cards: DeckList;
  sideboard: string[];
}

export interface PodSetup {
  seed: number;
  set: string;
  players: PodPlayer[];
  /** Seats from strongest to weakest estimate. */
  seeds: number[];
  /** Standard seeding: 1v8, 4v5, 2v7, 3v6. */
  quarterfinals: [number, number][];
}

/** Seat names for a pod: "You" for the human, MTGO players for the rest, picked by the seed. */
export function seatNames(seed: number, strategies: Strategy[]): string[] {
  const rng = seededRng(seed * 31 + 17);
  const names = [...MTGO_PLAYERS];
  for (let i = names.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [names[i], names[j]] = [names[j], names[i]];
  }
  let next = 0;
  return strategies.map((s) => (s === 'human' ? 'You' : names[next++]));
}

export function poolCounts(set: SetData, picks: number[]): DeckList {
  const out: DeckList = {};
  for (const id of picks) out[set.cards[id].name] = (out[set.cards[id].name] ?? 0) + 1;
  return out;
}

/** The suggested 40 as a decklist. */
export function suggestedList(set: SetData, picks: number[], history = picksToHistory(picks)): DeckList {
  const deck = buildDeck(set, history);
  const cards: DeckList = {};
  for (const c of [...deck.spells, ...deck.lands]) cards[c.name] = (cards[c.name] ?? 0) + 1;
  // A drafted basic can already be in deck.lands, so add to it.
  for (const [color, n] of Object.entries(deck.basics) as [Color, number][]) if (n) cards[BASIC_NAMES[color]] = (cards[BASIC_NAMES[color]] ?? 0) + n;
  return cards;
}

// buildDeck only reads the picks.
function picksToHistory(picks: number[]) {
  return picks.map((pick) => ({ pack: [pick], pick }));
}

export const deckSize = (cards: DeckList) => Object.values(cards).reduce((a, b) => a + b, 0);

/** What's left of the pool once the deck is taken out. */
export function sideboardOf(set: SetData, picks: number[], cards: DeckList): string[] {
  const left = { ...poolCounts(set, picks) };
  for (const [name, n] of Object.entries(cards)) if (left[name]) left[name] = Math.max(0, left[name] - n);
  return Object.entries(left).flatMap(([name, n]) => Array<string>(n).fill(name));
}

export const MIN_DECK = 40;
export const MAX_DECK = 60;

/** Null when the deck is legal: 40 to 60 cards, any number of basics, other cards only as many as you drafted. */
export function deckProblem(set: SetData, picks: number[], cards: DeckList): string | null {
  const pool = poolCounts(set, picks);
  for (const [name, n] of Object.entries(cards)) {
    if (!Number.isInteger(n) || n < 0) return `Bad count for ${name}`;
    if (isBasic(name)) continue;
    if (!set.byName.has(name)) return `Unknown card ${name}`;
    if (n > (pool[name] ?? 0)) return `You drafted ${pool[name] ?? 0} ${name}, not ${n}`;
  }
  const size = deckSize(cards);
  if (size < MIN_DECK) return `The deck has ${size} cards; it needs at least ${MIN_DECK}.`;
  if (size > MAX_DECK) return `The deck has ${size} cards; the limit here is ${MAX_DECK}.`;
  return null;
}

/** The deck's two main colors and its estimated strength. */
export function rateDeck(set: SetData, cards: DeckList): { pair: Pair; rating: number } {
  const spells: Card[] = Object.entries(cards).flatMap(([name, n]) => {
    const c = set.byName.get(name);
    return c && c.role !== 'land' ? Array<Card>(n).fill(c) : [];
  });
  let pair: Pair = 'WU';
  let best = -Infinity;
  for (const p of PAIRS) {
    const v = spells.filter((c) => fits(c, p)).reduce((s, c) => s + c.pairPower[p] + 4, 0);
    if (v > best) {
      best = v;
      pair = p;
    }
  }
  // Off-color spells are dead cards: count them at the replacement level of a bad card.
  const rating = spells.reduce((s, c) => s + (fits(c, pair) ? c.pairPower[pair] : -4), 0);
  return { pair, rating: Math.round(rating * 10) / 10 };
}

/** Replays a draft from its seed and the human's picks. Throws if a pick wasn't in the pack. */
export function replayDraft(set: SetData, seed: number, picks: number[], strategies = HUMAN_POD): Draft {
  if (picks.length !== TOTAL_PICKS) throw new Error(`A draft has ${TOTAL_PICKS} picks`);
  let draft = newDraft(set, seed, strategies);
  for (const p of picks) draft = step(set, draft, p);
  return draft;
}

/** Decks, ratings and bracket for a finished draft. `humanDeck` replaces the suggested build for the human seat. */
export function setupPod(set: SetData, draft: Draft, humanDeck?: DeckList): PodSetup {
  if (!isOver(draft)) throw new Error('The draft is not over');
  const names = seatNames(draft.seed, draft.strategies);
  const players: PodPlayer[] = draft.seats.map((seat, i) => {
    const picks = seat.history.map((h) => h.pick);
    const human = draft.strategies[i] === 'human';
    const cards = human && humanDeck ? humanDeck : suggestedList(set, picks, seat.history);
    const { pair, rating } = rateDeck(set, cards);
    return {
      seat: i,
      name: names[i],
      strategy: draft.strategies[i],
      style: STRATEGY_LABELS[draft.strategies[i]],
      human,
      pair,
      archetype: PAIR_NAMES[pair],
      rating,
      picks: picks.map((id) => set.cards[id].name),
      cards,
      sideboard: sideboardOf(set, picks, cards),
    };
  });
  const seeds = [...players].sort((a, b) => b.rating - a.rating || a.seat - b.seat).map((p) => p.seat);
  return {
    seed: draft.seed,
    set: set.code,
    players,
    seeds,
    quarterfinals: [
      [seeds[0], seeds[7]],
      [seeds[3], seeds[4]],
      [seeds[1], seeds[6]],
      [seeds[2], seeds[5]],
    ],
  };
}

if (SEATS !== 8 || PICKS_PER_PACK !== 14 || COLORS.length !== 5) throw new Error('pod.ts assumes 8 seats, 14-card packs');
