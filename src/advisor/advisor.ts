/**
 * Contextual pick advice. A card's value depends on three things besides its raw power:
 *   1. what you already have: your pool commits you toward some two-color decks;
 *   2. what has been passed to you: strong cards arriving later than usual, and what wheels,
 *      say which colors your neighbours aren't taking;
 *   3. what your deck still needs: creatures, removal, and depth above replacement level.
 * Everything is in "points": percentage points of games-in-hand win rate above average.
 */

import {
  COLORS,
  PAIRS,
  PAIR_NAMES,
  fits,
  pairColors,
  type Card,
  type Color,
  type Pair,
  type SetData,
} from './data';

export const PICKS_PER_PACK = 14;
export const PACKS = 3;
export const TOTAL_PICKS = PICKS_PER_PACK * PACKS;
/** Non-land cards in a 40-card Limited deck. */
export const DECK_SPELLS = 23;

export interface PickRecord {
  /** The cards in the pack when you picked, your pick included. */
  pack: number[];
  /** The card you took. */
  pick: number;
}

export interface DraftView {
  history: PickRecord[];
  /** The pack in front of you now. */
  pack: number[];
}

export interface Params {
  /** Weight of your pool's commitment to a deck's colors. */
  commit: number;
  /** Picks over which commitment ramps up to full weight. */
  commitRamp: number;
  /** Weight of the colors that look open from what was passed. */
  signal: number;
  /** Weight of how well each deck performs in the format. */
  strength: number;
  /** Softmax temperature over decks; lower commits harder. */
  temperature: number;
  /** Extra weight on raw power while you can still change colors. */
  earlyPower: number;
  /** Pick by which that extra weight has faded to zero. */
  powerFade: number;
  /** Scale of the creature/removal/curve needs. */
  needs: number;
  /** How much a card's chance to come back on the wheel discounts it. */
  wheel: number;
}

/** Tuned on half of the held-out drafts with `npm run eval -- --tune` (see docs/EVAL.md). */
export const DEFAULT_PARAMS: Params = {
  commit: 0.8,
  commitRamp: 16,
  signal: 0.1,
  strength: 0.1,
  temperature: 1,
  earlyPower: 0.8,
  powerFade: 36,
  needs: 1,
  wheel: 0.35,
};

export interface Evidence {
  card: Card;
  pack: number;
  pick: number;
  /** 'late': seen later than it's usually taken. 'wheel': came back after a full lap. 'taken': gone when the pack came back. */
  kind: 'late' | 'wheel' | 'taken';
  points: number;
}

export interface ColorRead {
  color: Color;
  /** Your pool's investment in the color, in points. */
  commit: number;
  /** How open the color looks from what was passed, in points (can be negative). */
  open: number;
  evidence: Evidence[];
}

export interface PairRead {
  pair: Pair;
  /** Probability-like weight that you end up in this deck. */
  weight: number;
  /** Win rate of the deck in the format, minus the average, in points. */
  strength: number;
  /** Playables in your pool for this deck. */
  playables: number;
  /** Value a new card must beat to make this deck's 23. */
  replacement: number;
}

export interface Needs {
  creatures: number;
  removal: number;
  twoDrops: number;
}

export interface Candidate {
  card: Card;
  score: number;
  parts: {
    /** Expected improvement to the decks you are likely to play. */
    deck: number;
    /** Early-draft bonus for raw power, which keeps options open. */
    power: number;
    /** Creature, removal and curve needs. */
    needs: number;
    /** Discount when the card will probably come back to you. */
    wheel: number;
  };
  /** The deck where the card is best for you. */
  bestPair: Pair | null;
  /** Chance the card comes back to you 8 picks later, 0 when the pack won't wheel. */
  wheelChance: number;
  reasons: string[];
}

export interface Advice {
  packNumber: number;
  pickNumber: number;
  candidates: Candidate[];
  pairs: PairRead[];
  colors: ColorRead[];
  needs: Needs;
}

const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

/** Pack 1 and 3 pass left, pack 2 passes right: signals from the other direction count for less. */
function directionWeight(fromPack: number, nowPack: number): number {
  return fromPack % 2 === nowPack % 2 ? 1 : 0.4;
}

function readColors(set: SetData, view: DraftView, nowPack: number): ColorRead[] {
  const commit: Record<Color, number> = { W: 0, U: 0, B: 0, R: 0, G: 0 };
  const open: Record<Color, number> = { W: 0, U: 0, B: 0, R: 0, G: 0 };
  const evidence: Record<Color, Evidence[]> = { W: [], U: [], B: [], R: [], G: [] };

  for (const h of view.history) {
    const card = set.cards[h.pick];
    const value = Math.max(0, card.power + 2);
    for (const c of card.colorList) commit[c] += value / card.colorList.length;
  }

  const add = (card: Card, ev: Omit<Evidence, 'card'>) => {
    if (card.colorList.length === 0) return;
    for (const c of card.colorList) {
      open[c] += ev.points / card.colorList.length;
      evidence[c].push({ card, ...ev });
    }
  };

  const records = [...view.history, { pack: view.pack, pick: -1 }];
  records.forEach((h, i) => {
    const pack = Math.floor(i / PICKS_PER_PACK);
    const pick = i % PICKS_PER_PACK;
    const dir = directionWeight(pack, nowPack);
    if (pick >= 1) {
      // Good cards still here later than they're usually taken: upstream isn't in their colors.
      for (const id of new Set(h.pack)) {
        const card = set.cards[id];
        const lateness = pick + 1 - card.takenAt;
        if (card.power <= 1 || lateness < 1) continue;
        const points = (card.power * clamp(lateness, 0, 6) * dir) / 6;
        add(card, { pack, pick, kind: 'late', points });
      }
    }
    if (pick >= 8) {
      // This pack has done a full lap since we saw it 8 picks ago.
      const before = records[i - 8];
      const now = new Map<number, number>();
      for (const id of h.pack) now.set(id, (now.get(id) ?? 0) + 1);
      const gone = new Map<number, number>();
      for (const id of before.pack) gone.set(id, (gone.get(id) ?? 0) + 1);
      gone.set(before.pick, (gone.get(before.pick) ?? 0) - 1);
      for (const [id, n] of now) gone.set(id, (gone.get(id) ?? 0) - n);
      for (const [id] of now) {
        const card = set.cards[id];
        if (card.power > 0) add(card, { pack, pick, kind: 'wheel', points: (card.power * dir) / 2 });
      }
      for (const [id, n] of gone) {
        const card = set.cards[id];
        if (n > 0 && card.power > 2) add(card, { pack, pick, kind: 'taken', points: (-card.power * dir) / 7 });
      }
    }
  });

  // Normalise against the average color so "everything is open" reads as no signal.
  const mean = COLORS.reduce((s, c) => s + open[c], 0) / COLORS.length;
  return COLORS.map((color) => ({
    color,
    commit: commit[color],
    open: open[color] - mean,
    evidence: evidence[color].sort((a, b) => Math.abs(b.points) - Math.abs(a.points)).slice(0, 4),
  }));
}

/** Power of the card that a new one would push out of this deck's 23, given the picks left. */
function replacementLevel(pool: Card[], pair: Pair, picksLeft: number): { playables: number; level: number } {
  const values = pool
    .filter((c) => c.role !== 'land' && fits(c, pair))
    .map((c) => c.pairPower[pair])
    .sort((a, b) => b - a);
  // Roughly a third of the remaining picks will be playable in any given deck.
  const expected = values.length + picksLeft / 3;
  let level = -4;
  if (values.length >= DECK_SPELLS) level = Math.max(-4, values[DECK_SPELLS - 1]);
  else if (expected >= DECK_SPELLS) level = -4 + 3 * (values.length / DECK_SPELLS);
  return { playables: values.length, level };
}

function needsOf(pool: Card[], weights: Record<Pair, number>, pickIndex: number): Needs {
  let creatures = 0;
  let removal = 0;
  let twoDrops = 0;
  for (const p of PAIRS) {
    const w = weights[p];
    if (w < 0.01) continue;
    const mine = pool.filter((c) => fits(c, p));
    creatures += w * mine.filter((c) => /Creature/.test(c.type) || c.role === 'creature').length;
    removal += w * mine.filter((c) => c.role === 'removal').length;
    twoDrops += w * mine.filter((c) => c.cmc === 2 && /Creature/.test(c.type)).length;
  }
  const progress = (pickIndex + 1) / TOTAL_PICKS;
  return {
    // Positive numbers mean "behind where a finished deck needs to be at this point".
    creatures: clamp(15 * progress - creatures, 0, 6),
    removal: clamp(4 * progress - removal, 0, 3),
    twoDrops: clamp(4 * progress - twoDrops, 0, 3),
  };
}

export function advise(set: SetData, view: DraftView, params: Params = DEFAULT_PARAMS): Advice {
  const pickIndex = view.history.length;
  const packNumber = Math.floor(pickIndex / PICKS_PER_PACK);
  const pickNumber = pickIndex % PICKS_PER_PACK;
  const pool = view.history.map((h) => set.cards[h.pick]);
  const picksLeft = TOTAL_PICKS - pickIndex;

  const colors = readColors(set, view, packNumber);
  const byColor = Object.fromEntries(colors.map((c) => [c.color, c])) as Record<Color, ColorRead>;

  // Which deck are you heading for? A softmax over the ten two-color pairs. Commitment counts with
  // diminishing returns, so a strong pool leans hard without ruling a pivot out.
  // One or two picks shouldn't commit you either, so commitment also ramps in over the first pack.
  const ramp = clamp((pickIndex + 2) / params.commitRamp, 0, 1);
  const logits = PAIRS.map((p) => {
    const [a, b] = pairColors(p);
    return (
      params.commit * 4 * ramp * Math.sqrt(byColor[a].commit + byColor[b].commit) +
      params.signal * (byColor[a].open + byColor[b].open) +
      params.strength * set.pairStrength[p]
    );
  });
  const max = Math.max(...logits);
  const exps = logits.map((l) => Math.exp((l - max) / params.temperature));
  const total = exps.reduce((s, e) => s + e, 0);
  const weights = Object.fromEntries(PAIRS.map((p, i) => [p, exps[i] / total])) as Record<Pair, number>;

  const pairs: PairRead[] = PAIRS.map((p) => {
    const { playables, level } = replacementLevel(pool, p, picksLeft);
    return { pair: p, weight: weights[p], strength: set.pairStrength[p], playables, replacement: level };
  }).sort((a, b) => b.weight - a.weight);
  const replacement = Object.fromEntries(pairs.map((p) => [p.pair, p.replacement])) as Record<Pair, number>;

  const needs = needsOf(pool, weights, pickIndex);
  const earlyPower = params.earlyPower * clamp(1 - pickIndex / params.powerFade, 0, 1);
  const wheels = pickNumber + 8 < PICKS_PER_PACK;

  const candidates: Candidate[] = [...new Set(view.pack)].map((id) => {
    const card = set.cards[id];
    let deck = 0;
    let bestPair: Pair | null = null;
    let bestGain = 0;
    for (const p of PAIRS) {
      if (!fits(card, p) || card.role === 'land') continue;
      const gain = Math.max(0, card.pairPower[p] - replacement[p]);
      deck += weights[p] * gain;
      if (weights[p] * gain > bestGain) {
        bestGain = weights[p] * gain;
        bestPair = p;
      }
    }
    if (/Basic Land/.test(card.type)) {
      // Basics are free at deck building; their "win rate" is noise.
      deck = 0;
    } else if (card.role === 'land') {
      // Dual lands and utility lands: worth what their win rate says, scaled by how likely you play them.
      const share = PAIRS.reduce((s, p) => s + (fits(card, p) ? weights[p] : 0), 0);
      deck = share * Math.max(0, card.power);
    }
    const power = /Basic Land/.test(card.type) ? 0 : earlyPower * Math.max(0, card.power);

    const playableShare = PAIRS.reduce((s, p) => s + (fits(card, p) ? weights[p] : 0), 0);
    let need = 0;
    const isCreature = /Creature/.test(card.type);
    if (isCreature) need += 0.25 * needs.creatures;
    if (card.role === 'removal') need += 0.5 * needs.removal;
    if (isCreature && card.cmc === 2) need += 0.25 * needs.twoDrops;
    need *= params.needs * playableShare;

    const wheelChance = wheels && card.alsa != null ? sigmoid((card.alsa - (pickNumber + 9)) / 1.2) : 0;
    const before = deck + power + need;
    const wheel = -params.wheel * wheelChance * before;
    return {
      card,
      score: before + wheel,
      parts: { deck, power, needs: need, wheel },
      bestPair,
      wheelChance,
      reasons: [],
    };
  });
  candidates.sort((a, b) => b.score - a.score || b.card.power - a.card.power);

  const advice: Advice = { packNumber, pickNumber, candidates, pairs, colors, needs };
  for (const c of candidates) c.reasons = reasonsFor(c, advice);
  return advice;
}

const COLOR_NAMES: Record<Color, string> = { W: 'White', U: 'Blue', B: 'Black', R: 'Red', G: 'Green' };

export function colorName(c: Color): string {
  return COLOR_NAMES[c];
}

const isBasicLand = (card: Card) => /\bBasic\b/.test(card.type);

/** Short, factual reasons in the order a drafter cares about them. */
export function reasonsFor(c: Candidate, advice: Advice): string[] {
  const out: string[] = [];
  const top = advice.pairs[0];
  // pairPower is the card's 17lands win rate when drawn, minus that deck's average, in percentage points.
  if (c.bestPair) {
    const pts = c.card.pairPower[c.bestPair];
    out.push(`${PAIR_NAMES[c.bestPair]} decks win ${Math.abs(pts).toFixed(1)}% ${pts >= 0 ? 'more' : 'less'} often when they draw it`);
  } else if (c.card.role !== 'land') {
    out.push(`Not in the colors you're likely to play`);
  }
  if (c.bestPair && top && c.bestPair === top.pair && top.weight > 0.3) {
    out.push(`On plan: ${top.pair} is your most likely deck (${Math.round(top.weight * 100)}%)`);
  }
  for (const col of c.card.colorList) {
    const read = advice.colors.find((r) => r.color === col);
    const ev = read?.evidence.find((e) => e.kind !== 'taken');
    if (read && read.open > 1.5 && ev) {
      out.push(
        ev.kind === 'wheel'
          ? `${colorName(col)} looks open: ${ev.card.name} wheeled`
          : `${colorName(col)} looks open: ${ev.card.name} came pick ${ev.pick + 1} (usually taken by ${ev.card.takenAt.toFixed(1)})`,
      );
      break;
    }
    if (read && read.open < -1.5) {
      out.push(`${colorName(col)} looks cut by your neighbours`);
      break;
    }
  }
  if (c.parts.needs > 0.4) {
    if (c.card.role === 'removal') out.push('You are short on removal');
    else if (/Creature/.test(c.card.type)) out.push('You need more creatures');
  }
  if (c.wheelChance > 0.5 && !isBasicLand(c.card)) {
    out.push(`Likely to wheel (usually last seen around pick ${c.card.alsa?.toFixed(0)})`);
  }
  if (c.parts.power > 0.5 && advice.pickNumber + advice.packNumber * PICKS_PER_PACK < 6) {
    out.push('Raw power keeps your options open this early');
  }
  return out;
}

/** Plain win-rate ranking, for comparison. Basic lands go last: nobody drafts them. */
export function byPower(set: SetData, pack: number[]): Card[] {
  const basic = (c: Card) => (/Basic Land/.test(c.type) ? 1 : 0);
  return [...new Set(pack)].map((id) => set.cards[id]).sort((a, b) => basic(a) - basic(b) || b.power - a.power);
}
