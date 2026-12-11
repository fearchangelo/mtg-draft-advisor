/**
 * The set file written by pipeline/build.py, plus the numbers every other module derives from it.
 * Win rates are shrunk toward a prior so a card seen in 40 games can't top the list on luck.
 */

export const COLORS = ['W', 'U', 'B', 'R', 'G'] as const;
export type Color = (typeof COLORS)[number];
export const PAIRS = ['WU', 'WB', 'WR', 'WG', 'UB', 'UR', 'UG', 'BR', 'BG', 'RG'] as const;
export type Pair = (typeof PAIRS)[number];

export const PAIR_NAMES: Record<Pair, string> = {
  WU: 'Azorius', WB: 'Orzhov', WR: 'Boros', WG: 'Selesnya', UB: 'Dimir',
  UR: 'Izzet', UG: 'Simic', BR: 'Rakdos', BG: 'Golgari', RG: 'Gruul',
};

export interface RawCard {
  name: string;
  colors: string;
  cmc: number;
  type: string;
  rarity: string;
  cost: string;
  text: string;
  img: string;
  pt?: string;
  set?: string;
  /** [games in hand, wins] */
  gih: [number, number];
  ata: number | null;
  alsa: number | null;
  picks: number;
  arch: Partial<Record<Pair, [number, number]>>;
}

export interface RawSet {
  set: string;
  setName: string;
  built: string;
  source: string;
  games: number;
  wins: number;
  drafts: number;
  archetypes: Record<Pair, { games: number; wins: number }>;
  cards: RawCard[];
  packs: number[][];
}

export type Role = 'creature' | 'removal' | 'trick' | 'land' | 'other';

export interface Card extends RawCard {
  id: number;
  /** Colors as a list; lands use their color identity. */
  colorList: Color[];
  /** Shrunk games-in-hand win rate. */
  wr: number;
  /** wr minus the format's average, in percentage points: the card's raw power. */
  power: number;
  /** Power inside each two-color deck, in points above that deck's average. */
  pairPower: Record<Pair, number>;
  role: Role;
  /** Taken-at average, or a late default for cards nobody takes. */
  takenAt: number;
}

export interface SetData {
  code: string;
  name: string;
  built: string;
  source: string;
  games: number;
  drafts: number;
  baseWr: number;
  /** Each deck's win rate minus the format's, in points. */
  pairStrength: Record<Pair, number>;
  pairWr: Record<Pair, number>;
  cards: Card[];
  byName: Map<string, Card>;
  packs: number[][];
}

/** Prior weight, in games, for a card's overall win rate. */
const CARD_PRIOR = 250;
/** Prior weight, in games, for a card's win rate inside one deck. */
const PAIR_PRIOR = 150;

const REMOVAL = [
  /destroy target (?:[^.]*?)?(?:creature|permanent|artifact)/i,
  /exile target (?:[^.]*?)?(?:creature|permanent)/i,
  /deals? (?:\d+|X|damage equal to [^.]*?) damage to (?:target|any target|each creature)/i,
  /target creature (?:[^.]*?)gets -\d+\/-\d+/i,
  /fights? (?:target|another target|up to one target)/i,
  /(?:tap|put) target creature[^.]*?(?:doesn't untap|on (?:top|the bottom) of its owner's library)/i,
  /return target (?:nonland )?(?:creature|permanent)[^.]*? to its owner's hand/i,
];

export function roleOf(card: Pick<RawCard, 'type' | 'text'>): Role {
  const front = card.type.split('//')[0];
  if (/\bLand\b/.test(front) && !/Creature/.test(front)) return 'land';
  if (REMOVAL.some((re) => re.test(card.text))) return 'removal';
  if (/Creature/.test(front)) return 'creature';
  if (/Instant/.test(front)) return 'trick';
  return 'other';
}

export function pairColors(pair: Pair): [Color, Color] {
  return [pair[0] as Color, pair[1] as Color];
}

export function loadSet(raw: RawSet): SetData {
  const baseWr = raw.wins / raw.games;
  const pairWr = {} as Record<Pair, number>;
  const pairStrength = {} as Record<Pair, number>;
  for (const p of PAIRS) {
    const a = raw.archetypes[p];
    pairWr[p] = a && a.games > 0 ? a.wins / a.games : baseWr;
    pairStrength[p] = (pairWr[p] - baseWr) * 100;
  }
  // Average games-in-hand win rate inside each deck, used as that deck's zero point.
  const pairGih = {} as Record<Pair, number>;
  for (const p of PAIRS) {
    let games = 0;
    let wins = 0;
    for (const c of raw.cards) {
      const s = c.arch[p];
      if (s) {
        games += s[0];
        wins += s[1];
      }
    }
    pairGih[p] = games > 0 ? wins / games : pairWr[p];
  }
  let allGames = 0;
  let allWins = 0;
  for (const c of raw.cards) {
    allGames += c.gih[0];
    allWins += c.gih[1];
  }
  const gihBase = allGames > 0 ? allWins / allGames : baseWr;

  const cards: Card[] = raw.cards.map((c, id) => {
    const [games, wins] = c.gih;
    const wr = (wins + CARD_PRIOR * gihBase) / (games + CARD_PRIOR);
    const power = (wr - gihBase) * 100;
    const pairPower = {} as Record<Pair, number>;
    for (const p of PAIRS) {
      const [g, w] = c.arch[p] ?? [0, 0];
      const prior = pairGih[p] + power / 100;
      pairPower[p] = ((w + PAIR_PRIOR * prior) / (g + PAIR_PRIOR) - pairGih[p]) * 100;
    }
    const colorList = COLORS.filter((k) => c.colors.includes(k));
    return {
      ...c,
      id,
      colorList,
      wr,
      power,
      pairPower,
      role: roleOf(c),
      takenAt: c.ata ?? 14,
    };
  });
  return {
    code: raw.set,
    name: raw.setName,
    built: raw.built,
    source: raw.source,
    games: raw.games,
    drafts: raw.drafts,
    baseWr,
    pairStrength,
    pairWr,
    cards,
    byName: new Map(cards.map((c) => [c.name, c])),
    packs: raw.packs,
  };
}

/** True when every colored symbol of the card is in the pair (colorless cards fit everything). */
export function fits(card: Card, pair: Pair): boolean {
  return card.colorList.every((c) => pair.includes(c));
}

/** How many of the card's colors fall outside the pair. */
export function offColors(card: Card, pair: Pair): number {
  return card.colorList.filter((c) => !pair.includes(c)).length;
}
