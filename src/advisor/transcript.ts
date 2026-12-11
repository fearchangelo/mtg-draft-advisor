/**
 * Turns Forge's game log into a play-by-play: turns of readable events with life totals. Forge calls the two players
 * "a" and "b"; they get their real names here.
 */

import type { PodSetup } from './pod';

export interface GameEvent {
  kind: string;
  text: string;
}

export interface Turn {
  turn: number;
  /** The game's turn number for that player ("Turn 3" is each player's third turn). */
  round: number;
  player: string;
  events: GameEvent[];
  /** Life after the turn, a is the first player of the pairing. */
  life: { a: number; b: number };
  /** Both hands at the start of the turn's first main phase, after the draw. Missing in pods played before hands were recorded. */
  hands?: { a: string[]; b: string[] };
  /** Both battlefields at the turn's upkeep (after untapping) and at its cleanup, or when the game ended. */
  boards?: { start?: { a: BoardCard[]; b: BoardCard[] }; end?: { a: BoardCard[]; b: BoardCard[] } };
}

/** A group of identical permanents: name, count, tapped, power/toughness, token, counters. */
export interface BoardCard {
  n: string;
  x: number;
  t?: boolean;
  pt?: string;
  tok?: boolean;
  c?: string;
}

export interface BoardRecord {
  turn: number;
  when: 'start' | 'end';
  a: BoardCard[];
  b: BoardCard[];
}

export interface HandRecord {
  turn: number;
  a: string[];
  b: string[];
}

export interface Transcript {
  pregame: GameEvent[];
  turns: Turn[];
  onPlay: string;
  finalLife: { a: number; b: number };
}

export interface PlayedGame extends Transcript {
  id: string;
  a: number;
  b: number;
  winner: number;
  /** False when three games in a row had no winner and the player on the play was given the match. */
  decided: boolean;
}

export interface PodResult extends PodSetup {
  rounds: { name: string; games: PlayedGame[] }[];
  champion: number;
  engine: string;
  /** Seat of the human, when a person drafted in this pod. */
  human?: number;
}

/** What the Forge runner returns. */
export interface RawBracket {
  rounds: { name: string; games: { a: number; b: number; winner: number; decided: boolean; log: string[]; hands?: HandRecord[]; boards?: BoardRecord[] }[] }[];
  champion: number;
}

export const ENGINE = 'Forge (mimimagic fork), its Monte Carlo AI piloting every deck';

const ID = / \(\d+\)/g;
// Forge appends debugging context to some lines: "[Zone Changer: ...]", "[Card: ..., Activator: ...]".
const SUFFIX = /\s*\[(?:Zone Changer|Card|Activator|Number Attackers|Attackers|Attacker|Defender|Source|SpellAbility)\b[\s\S]*\]\s*$/;
const LIFE = /Life: (\w) (-?\d+) > (-?\d+)/;
const TURN = /Turn (\d+) \((\w)\)/;
const VERBS =
  "(?:played|plays|cast|casts|triggered|assigned|didn't|did|has|have|activated|kept|is|chose|chooses|put|puts|" +
  'sacrificed|sacrifices|discarded|discards|drew|draws|revealed|reveals|blocked|blocks|won|lost|loses|gains|' +
  'gained|mulliganed|attacks|attacked|controls|exiled|exiles|returned|returns|searched|looks|scry|scries|surveil|' +
  'surveils|shuffled|shuffles|paid|pays|created|creates|targets|targeted|declared|declares|skipped|skips|took)';
// "a" is also the article, so a seat is only replaced where it must be a player: before a verb, a possessive,
// punctuation or the end of the text.
const SEAT = (seat: string) => new RegExp(`(?<![\\w'-])${seat}(?=(?:'s\\b| ${VERBS}\\b|[.,;:)]|$))`, 'g');
const SEATS = { a: SEAT('a'), b: SEAT('b') };
// Forge capitalises a seat at the start of an effect ("B creates ..."), and brackets it in targets ("[b]").
const CAPS = (seat: string) => new RegExp(`(?<![\\w'-])${seat}(?= ${VERBS}\\b)`, 'g');
const SEATS_CAPS = { a: CAPS('A'), b: CAPS('B') };
// "You" is a player name too: "You plays first" reads better as "You play first".
const SECOND_PERSON: [RegExp, string][] = [
  [/\bYou plays\b/g, 'You play'],
  [/\bYou has\b/g, 'You have'],
  [/\bYou is\b/g, 'You are'],
  [/\bYou loses\b/g, 'You lose'],
  [/\bYou gains\b/g, 'You gain'],
  [/\bYou controls\b/g, 'You control'],
  [/\bYou draws\b/g, 'You draw'],
  [/\bYou casts\b/g, 'You cast'],
  [/\bYou chooses\b/g, 'You choose'],
  [/\bYou creates\b/g, 'You create'],
  [/\bYou puts\b/g, 'You put'],
  [/\bYou sacrifices\b/g, 'You sacrifice'],
  [/\bYou discards\b/g, 'You discard'],
  [/\bYou reveals\b/g, 'You reveal'],
  [/\bYou returns\b/g, 'You return'],
  [/\bYou exiles\b/g, 'You exile'],
  [/\bYou looks\b/g, 'You look'],
  [/\bYou scries\b/g, 'You scry'],
  [/\bYou surveils\b/g, 'You surveil'],
  [/\bYou shuffles\b/g, 'You shuffle'],
  [/\bYou pays\b/g, 'You pay'],
  [/\bYou targets\b/g, 'You target'],
  [/\bYou declares\b/g, 'You declare'],
  [/\bYou skips\b/g, 'You skip'],
  [/\bYou attacks\b/g, 'You attack'],
  [/\bYou blocks\b/g, 'You block'],
  [/\bYou mulligans\b/g, 'You mulligan'],
];

function clean(text: string, names: { a: string; b: string }): string {
  let t = text.replace(ID, '').replace(SUFFIX, '');
  t = t.replace(/\(Targeting: \[\[(.*?)\]\]\)/g, '(targeting $1)');
  t = t.replace(/\[a\]/g, names.a).replace(/\[b\]/g, names.b);
  t = t.replace(SEATS.a, names.a).replace(SEATS.b, names.b);
  t = t.replace(SEATS_CAPS.a, names.a).replace(SEATS_CAPS.b, names.b);
  for (const [re, to] of SECOND_PERSON) t = t.replace(re, to);
  return t.trim();
}

export function transcript(
  log: string[],
  names: { a: string; b: string },
  hands: HandRecord[] = [],
  boardRecords: BoardRecord[] = [],
): Transcript {
  const handAt = new Map(hands.map((h) => [h.turn, { a: h.a, b: h.b }]));
  const boardAt = new Map<number, NonNullable<Turn['boards']>>();
  for (const r of boardRecords) boardAt.set(r.turn, { ...boardAt.get(r.turn), [r.when]: { a: r.a, b: r.b } });
  const turns: Turn[] = [];
  const pregame: GameEvent[] = [];
  const life = { a: 20, b: 20 };
  let onPlay = '';
  for (const line of log) {
    const sep = line.indexOf(': ');
    const kind = sep < 0 ? line : line.slice(0, sep);
    const text = sep < 0 ? '' : line.slice(sep + 2);
    const events = turns.length ? turns[turns.length - 1].events : pregame;
    if (kind === 'Turn') {
      const m = TURN.exec(text);
      if (m) {
        const who = m[2] as 'a' | 'b';
        const turn = turns.length + 1;
        const hand = handAt.get(turn);
        const boards = boardAt.get(turn);
        turns.push({
          turn,
          round: Number(m[1]),
          player: names[who] ?? who,
          events: [],
          life: { ...life },
          ...(hand ? { hands: hand } : {}),
          ...(boards ? { boards } : {}),
        });
      }
      continue;
    }
    if (kind === 'Mana' || kind === 'Player Control' || kind === 'Match Result') continue;
    if (kind === 'Mulligan' && text.includes('plays first')) {
      const who = text.split(' plays first')[0] as 'a' | 'b';
      onPlay = names[who] ?? who;
    }
    if (kind === 'Resolve Stack') {
      // "X - Creature 2 / 2" and a bare name repeat the cast; keep only effects.
      if (!text.includes(' - ') && !/^(When|Whenever|At )/.test(text)) continue;
      if (/ - (?:Legendary )?(?:Artifact )?(?:Enchantment )?Creature [\d*X+]+ \/ [\d*X+]+$/.test(text.replace(ID, ''))) continue;
    }
    if (kind === 'Life') {
      const m = LIFE.exec(text);
      if (m) {
        life[m[1] as 'a' | 'b'] = Number(m[3]);
        if (turns.length) turns[turns.length - 1].life = { ...life };
      }
      continue;
    }
    if (kind === 'Zone Change' && !text.includes('from Battlefield')) continue;
    if (kind === 'Game Outcome' && (text.includes('Duration') || text.startsWith('Turn'))) continue;
    events.push({ kind: kind.toLowerCase().replace(/ /g, '-'), text: clean(text, names) });
  }
  return { pregame, turns, onPlay, finalLife: { ...life } };
}

/** The runner's raw bracket plus the pod's setup, as the site shows it. */
export function podResult(setup: PodSetup, raw: RawBracket, human?: number): PodResult {
  return {
    ...setup,
    rounds: raw.rounds.map((r, ri) => ({
      name: r.name,
      games: r.games.map((g, gi) => ({
        id: `${ri}-${gi}`,
        a: g.a,
        b: g.b,
        winner: g.winner,
        decided: g.decided,
        ...transcript(g.log, { a: setup.players[g.a].name, b: setup.players[g.b].name }, g.hands, g.boards),
      })),
    })),
    champion: raw.champion,
    engine: ENGINE,
    ...(human === undefined ? {} : { human }),
  };
}

/** What is stored: the setup and Forge's raw logs, formatted when shown, so formatting fixes reach old results. */
export interface StoredPod {
  setup: PodSetup;
  raw: RawBracket;
  human?: number;
}

export function loadPod(stored: StoredPod): PodResult {
  return podResult(stored.setup, stored.raw, stored.human);
}

/** The input the Forge runner takes. */
export function runnerInput(setup: PodSetup) {
  return {
    seed: setup.seed,
    set: setup.set,
    players: setup.players.map((p) => ({ name: p.name, cards: p.cards })),
    quarterfinals: setup.quarterfinals,
  };
}
