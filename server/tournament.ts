/**
 * Validates a tournament request. The client sends only the draft's seed, its 42 picks and the deck it wants to
 * play; the server replays the draft to check every pick and rebuilds the seven AI decks itself.
 */

import { createHash } from 'node:crypto';
import { TOTAL_PICKS } from '../src/advisor/advisor';
import type { SetData } from '../src/advisor/data';
import { deckProblem, nameProblem, replayDraft, setupPod, type DeckList, type PodSetup } from '../src/advisor/pod';
import { BadRequest } from './explain';

/** Bump when anything that changes results (decks, seeding, the runner) changes, so old cached results aren't reused. */
export const TOURNAMENT_VERSION = 6;

export interface TournamentJob {
  id: string;
  setup: PodSetup;
  human: number;
}

export function parseTournament(sets: Record<string, SetData>, body: unknown): TournamentJob {
  if (typeof body !== 'object' || body === null) throw new BadRequest('Expected a JSON object');
  const { set: code, seed, picks, deck, name: rawName } = body as Record<string, unknown>;
  if (typeof code !== 'string' || !sets[code]) throw new BadRequest('Unknown set');
  const set = sets[code];
  if (!Number.isInteger(seed) || (seed as number) < 0 || (seed as number) > 2 ** 31) throw new BadRequest('Bad seed');
  if (!Array.isArray(picks) || picks.length !== TOTAL_PICKS || !picks.every((p) => Number.isInteger(p) && p >= 0 && p < set.cards.length)) {
    throw new BadRequest(`Expected ${TOTAL_PICKS} picks`);
  }
  if (typeof deck !== 'object' || deck === null || Array.isArray(deck) || Object.keys(deck).length > 80) throw new BadRequest('Bad deck');
  const cards: DeckList = {};
  for (const [name, n] of Object.entries(deck as Record<string, unknown>)) {
    if (typeof n !== 'number') throw new BadRequest('Bad deck');
    if (n > 0) cards[name] = n;
  }

  let draft;
  try {
    draft = replayDraft(set, seed as number, picks as number[]);
  } catch {
    throw new BadRequest('That draft does not replay: a pick was not in its pack');
  }
  const problem = deckProblem(set, picks as number[], cards);
  if (problem) throw new BadRequest(problem);
  if (rawName !== undefined && typeof rawName !== 'string') throw new BadRequest('Bad name');
  const name = (rawName ?? 'You').trim() || 'You';
  const badName = name === 'You' ? null : nameProblem(name);
  if (badName) throw new BadRequest(badName);

  const sorted = Object.fromEntries(Object.entries(cards).sort(([a], [b]) => a.localeCompare(b)));
  const id = createHash('sha256')
    .update(JSON.stringify({ v: TOURNAMENT_VERSION, set: code, seed, picks, deck: sorted, name }))
    .digest('hex')
    .slice(0, 32);
  return { id, setup: setupPod(set, draft, cards, name), human: 0 };
}
