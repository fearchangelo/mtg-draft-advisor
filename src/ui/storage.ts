/** What the site keeps in this browser's localStorage. Nothing here is sent anywhere except the nickname and deck you submit. */

import type { DeckList } from '../advisor/pod';

const KEYS = {
  name: 'draft-advisor:name',
  practice: 'draft-advisor:practice',
  deck: 'draft-advisor:deck',
  decks: 'draft-advisor:decks',
} as const;

function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function save(key: string, value: unknown) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Private mode or a full quota: the site still works, it just won't remember.
  }
}

export interface SavedPractice {
  seed: number;
  picks: number[];
  tally: { agreed: number; total: number };
}

/** The deck being built for a finished draft, and its last tournament. */
export interface SavedDeck {
  seed: number;
  cards: DeckList;
  lastTournament?: string;
}

/** A deck you played in a tournament. */
export interface SavedTournament {
  id: string;
  date: string;
  seed: number;
  name: string;
  pair: string;
  archetype: string;
  cards: DeckList;
  finish: string;
  record: string;
}

const MAX_SAVED = 50;

export const storage = {
  name: () => load<string>(KEYS.name, ''),
  setName: (n: string) => save(KEYS.name, n),
  practice: () => load<SavedPractice | null>(KEYS.practice, null),
  setPractice: (p: SavedPractice | null) => save(KEYS.practice, p),
  deck: () => load<SavedDeck | null>(KEYS.deck, null),
  setDeck: (d: SavedDeck | null) => save(KEYS.deck, d),
  decks: () => load<SavedTournament[]>(KEYS.decks, []),
  addDeck: (t: SavedTournament) => save(KEYS.decks, [t, ...load<SavedTournament[]>(KEYS.decks, []).filter((x) => x.id !== t.id)].slice(0, MAX_SAVED)),
  removeDeck: (id: string) => save(KEYS.decks, load<SavedTournament[]>(KEYS.decks, []).filter((x) => x.id !== id)),
};

/** A decklist as text, the usual "count name" lines, for pasting into a deck builder. */
export function deckText(cards: DeckList): string {
  return Object.entries(cards)
    .map(([name, n]) => `${n} ${name}`)
    .join('\n');
}
