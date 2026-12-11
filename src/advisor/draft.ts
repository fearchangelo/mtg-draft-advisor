/**
 * An 8-seat practice draft. Packs are real pick-one packs from the data, so collation is right.
 * Bots draft with the same advisor (they commit to colors as they go) plus noise and a hidden
 * color preference, which is what makes the signals you read in a practice draft real.
 */

import { advise, byPower, DEFAULT_PARAMS, PACKS, PICKS_PER_PACK, type Params, type PickRecord } from './advisor';
import { COLORS, PAIRS, fits, type Card, type Color, type Pair, type SetData } from './data';

export const SEATS = 8;

export type Rng = () => number;

export function seededRng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Bot {
  /** Bonus points for cards of these colors: some bots like some colors. */
  likes: Partial<Record<Color, number>>;
  noise: number;
}

export interface Seat {
  history: PickRecord[];
}

/**
 * How a seat drafts. 'human' waits for a click; the others pick on their own:
 * - advisor: this project's contextual advice, top suggestion every time;
 * - pick-order: the card the player base takes earliest on average (ATA), ignoring the pool;
 * - win-rate: the highest games-in-hand win rate, ignoring the pool;
 * - bot: the practice-draft bots (commit to colors, hidden color preference, some noise).
 */
export type Strategy = 'human' | 'advisor' | 'pick-order' | 'win-rate' | 'bot';

export const STRATEGY_LABELS: Record<Strategy, string> = {
  human: 'You',
  advisor: 'Contextual advisor',
  'pick-order': 'Pick order (ATA)',
  'win-rate': 'Win rate only',
  bot: 'Bot',
};

export interface Draft {
  seed: number;
  seats: Seat[];
  bots: Bot[];
  strategies: Strategy[];
  /** packs[seat] is the pack currently in front of that seat. */
  packs: number[][];
  /** 0..41 for the next pick, 42 when the draft is over. */
  pickIndex: number;
}

const BOT_PARAMS: Params = { ...DEFAULT_PARAMS, commit: 1.2, commitRamp: 6, temperature: 0.6, earlyPower: 0.4, powerFade: 14, signal: 0, wheel: 0, needs: 0.5 };

function openPacks(set: SetData, rng: Rng): number[][] {
  return Array.from({ length: SEATS }, () => [...set.packs[Math.floor(rng() * set.packs.length)]]);
}

export function newDraft(
  set: SetData,
  seed: number,
  strategies: Strategy[] = ['human', ...Array<Strategy>(SEATS - 1).fill('bot')],
): Draft {
  if (strategies.length !== SEATS) throw new Error(`A pod needs ${SEATS} strategies`);
  const rng = seededRng(seed);
  const bots: Bot[] = Array.from({ length: SEATS }, () => {
    const likes: Partial<Record<Color, number>> = {};
    const first = COLORS[Math.floor(rng() * COLORS.length)];
    likes[first] = 1 + rng() * 2;
    if (rng() < 0.5) likes[COLORS[Math.floor(rng() * COLORS.length)]] = 0.5 + rng();
    return { likes, noise: 0.3 + rng() * 0.4 };
  });
  return {
    seed,
    seats: Array.from({ length: SEATS }, () => ({ history: [] })),
    bots,
    strategies,
    packs: openPacks(set, rng),
    pickIndex: 0,
  };
}

/** Pack 1 and 3 go to the seat on your left (seat + 1), pack 2 to the right. */
export function passDirection(packNumber: number): 1 | -1 {
  return packNumber % 2 === 0 ? 1 : -1;
}

function gumbel(rng: Rng): number {
  return -Math.log(-Math.log(rng() * 0.999998 + 0.000001));
}

export function botPick(set: SetData, draft: Draft, seat: number, rng: Rng): number {
  const bot = draft.bots[seat];
  const advice = advise(set, { history: draft.seats[seat].history, pack: draft.packs[seat] }, BOT_PARAMS);
  let best = advice.candidates[0].card.id;
  let bestScore = -Infinity;
  for (const c of advice.candidates) {
    const like = c.card.colorList.reduce((s, col) => s + (bot.likes[col] ?? 0), 0);
    const s = c.score + like * (1 - draft.pickIndex / 42) + bot.noise * gumbel(rng);
    if (s > bestScore) {
      bestScore = s;
      best = c.card.id;
    }
  }
  return best;
}

/** The pick a non-human seat makes now. */
export function autoPick(set: SetData, draft: Draft, seat: number, rng: Rng): number {
  const pack = draft.packs[seat];
  switch (draft.strategies[seat]) {
    case 'advisor':
      return advise(set, { history: draft.seats[seat].history, pack }).candidates[0].card.id;
    case 'pick-order':
      return [...new Set(pack)].map((id) => set.cards[id]).sort((a, b) => a.takenAt - b.takenAt)[0].id;
    case 'win-rate':
      return byPower(set, pack)[0].id;
    default:
      return botPick(set, draft, seat, rng);
  }
}

/** Everyone picks, packs move one seat, and new packs open after pick 14. Human seats pick `yourPick`. */
export function step(set: SetData, draft: Draft, yourPick?: number): Draft {
  if (draft.pickIndex >= PACKS * PICKS_PER_PACK) return draft;
  const rng = seededRng(draft.seed * 1000 + draft.pickIndex + 1);
  const seats = draft.seats.map((s) => ({ history: [...s.history] }));
  const remaining = draft.packs.map((pack, seat) => {
    let pick: number;
    if (draft.strategies[seat] === 'human') {
      if (yourPick === undefined || !pack.includes(yourPick)) throw new Error('That card is not in your pack');
      pick = yourPick;
    } else {
      pick = autoPick(set, draft, seat, rng);
    }
    seats[seat].history.push({ pack: [...pack], pick });
    const rest = [...pack];
    rest.splice(rest.indexOf(pick), 1);
    return rest;
  });
  const pickIndex = draft.pickIndex + 1;
  const packNumber = Math.floor(draft.pickIndex / PICKS_PER_PACK);
  let packs: number[][];
  if (pickIndex % PICKS_PER_PACK === 0) {
    packs = pickIndex < PACKS * PICKS_PER_PACK ? openPacks(set, seededRng(draft.seed * 7 + pickIndex)) : remaining.map(() => []);
  } else {
    const dir = passDirection(packNumber);
    packs = remaining.map((_, seat) => remaining[(seat - dir + SEATS) % SEATS]);
  }
  return { ...draft, seats, packs, pickIndex };
}

export function isOver(draft: Draft): boolean {
  return draft.pickIndex >= PACKS * PICKS_PER_PACK;
}

/** The two colors a pool is mostly in, by total value. */
export function mainPair(set: SetData, history: PickRecord[]): Pair {
  let best: Pair = 'WU';
  let bestValue = -Infinity;
  for (const p of PAIRS) {
    const value = history
      .map((h) => set.cards[h.pick])
      .filter((c) => c.role !== 'land' && fits(c, p))
      .map((c) => c.pairPower[p] + 4)
      .sort((a, b) => b - a)
      .slice(0, 23)
      .reduce((s, v) => s + Math.max(0, v), 0);
    if (value > bestValue) {
      bestValue = value;
      best = p;
    }
  }
  return best;
}

export interface DeckSuggestion {
  pair: Pair;
  spells: Card[];
  lands: Card[];
  basics: Partial<Record<Color, number>>;
  sideboard: Card[];
}

/** A 40-card build: the best 23 spells in the strongest pair, nonbasic lands that fit, basics by color weight. */
export const DECK_LANDS = 17;

/**
 * A 40-card deck: the 23 best spells in the main pair, 17 lands (on-color nonbasics first), basics split the way
 * Limited players do it: by mana symbols, but the second color keeps at least 7 sources and the first at most 10,
 * unless the second color is only a light splash (3 cards or fewer), which gets 4.
 */
export function buildDeck(set: SetData, history: PickRecord[]): DeckSuggestion {
  const pair = mainPair(set, history);
  const pool = history.map((h) => set.cards[h.pick]);
  const playable = pool.filter((c) => c.role !== 'land' && fits(c, pair)).sort((a, b) => b.pairPower[pair] - a.pairPower[pair]);
  const spells = playable.slice(0, 40 - DECK_LANDS);
  // Short on playables: an 18th land, then the strongest of the rest.
  const nonbasics = pool.filter((c) => c.role === 'land' && fits(c, pair) && c.colorList.length > 0).slice(0, 3);
  const landTotal = spells.length < 40 - DECK_LANDS ? DECK_LANDS + 1 : DECK_LANDS;
  if (spells.length + landTotal < 40) {
    const rest = pool.filter((c) => c.role !== 'land' && !spells.includes(c)).sort((x, y) => y.power - x.power);
    spells.push(...rest.slice(0, 40 - landTotal - spells.length));
  }
  const basicsCount = Math.max(0, landTotal - nonbasics.length);
  const [a, b] = [pair[0] as Color, pair[1] as Color];
  const pips: Record<Color, number> = { W: 0, U: 0, B: 0, R: 0, G: 0 };
  const cardsOf: Record<Color, number> = { W: 0, U: 0, B: 0, R: 0, G: 0 };
  for (const c of spells) {
    for (const sym of c.cost.matchAll(/\{([WUBRG])\}/g)) pips[sym[1] as Color] += 1;
    for (const col of new Set(c.cost.match(/[WUBRG]/g) ?? [])) cardsOf[col as Color] += 1;
  }
  const [major, minor] = pips[a] >= pips[b] ? [a, b] : [b, a];
  const share = pips[a] + pips[b] > 0 ? pips[minor] / (pips[a] + pips[b]) : 0.5;
  let nMinor = Math.round(basicsCount * share);
  if (cardsOf[minor] === 0) nMinor = 0;
  else if (cardsOf[minor] <= 3) nMinor = Math.max(nMinor, Math.min(4, basicsCount));
  else nMinor = Math.min(Math.max(nMinor, basicsCount - 10, 7), Math.floor(basicsCount / 2));
  const used = new Set([...spells, ...nonbasics]);
  return {
    pair,
    spells,
    lands: nonbasics,
    basics: { [major]: basicsCount - nMinor, [minor]: nMinor },
    sideboard: pool.filter((c) => !used.has(c)),
  };
}
