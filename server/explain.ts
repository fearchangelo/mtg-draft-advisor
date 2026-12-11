/**
 * Turns a draft position into a prompt. The browser sends only card ids; the server recomputes
 * the advice from its own copy of the set data, so nothing a visitor types reaches the model.
 */

import { advise, TOTAL_PICKS, type Advice, type PickRecord } from '../src/advisor/advisor';
import { PAIR_NAMES, type SetData } from '../src/advisor/data';

export const PROMPT_VERSION = 1;

export interface ExplainRequest {
  set: string;
  history: PickRecord[];
  pack: number[];
}

export class BadRequest extends Error {}

const isId = (set: SetData, x: unknown): x is number =>
  typeof x === 'number' && Number.isInteger(x) && x >= 0 && x < set.cards.length;

export function parseRequest(sets: Record<string, SetData>, body: unknown): { set: SetData; req: ExplainRequest } {
  if (typeof body !== 'object' || body === null) throw new BadRequest('Expected a JSON object');
  const { set: code, history, pack } = body as Record<string, unknown>;
  if (typeof code !== 'string' || !(code in sets)) throw new BadRequest('Unknown set');
  const set = sets[code];
  if (!Array.isArray(history) || history.length >= TOTAL_PICKS) throw new BadRequest('Bad history');
  for (const h of history) {
    if (typeof h !== 'object' || h === null) throw new BadRequest('Bad history entry');
    const { pack: p, pick } = h as Record<string, unknown>;
    if (!Array.isArray(p) || p.length < 1 || p.length > 15 || !p.every((x) => isId(set, x))) throw new BadRequest('Bad history pack');
    if (!isId(set, pick) || !p.includes(pick)) throw new BadRequest('Bad history pick');
  }
  if (!Array.isArray(pack) || pack.length < 2 || pack.length > 15 || !pack.every((x) => isId(set, x))) {
    throw new BadRequest('Bad pack');
  }
  return {
    set,
    req: {
      set: code,
      history: (history as PickRecord[]).map((h) => ({ pack: [...h.pack].sort((a, b) => a - b), pick: h.pick })),
      pack: [...(pack as number[])].sort((a, b) => a - b),
    },
  };
}

export const SYSTEM = `You are a Magic: The Gathering Limited coach explaining a draft pick to a player mid-draft.
You get the advisor's numbers for this exact position: the player's pool, which two-color decks they are heading for, which colors look open from the cards passed to them, what their deck still needs, and the top candidates with a score breakdown.
Write at most 90 words, in two short paragraphs, plain text with no headings or lists:
1. Why the top candidate is the pick here, in terms of this pool and these signals, not the card in a vacuum.
2. When the runner-up is close, what would make it right instead (for example, if a color turns out not to be open).
Use only the facts given. "Points" are percentage points of win rate when the card is in hand, compared with an average card. Do not invent card abilities beyond the rules text given.`;

const pts = (x: number) => `${x >= 0 ? '+' : ''}${x.toFixed(1)}`;

export function describe(set: SetData, req: ExplainRequest, advice: Advice): string {
  const pool = req.history.map((h) => set.cards[h.pick]);
  const lines: string[] = [];
  lines.push(`Set: ${set.name}. Pack ${advice.packNumber + 1}, pick ${advice.pickNumber + 1} (pick ${req.history.length + 1} of ${TOTAL_PICKS}).`);
  if (pool.length === 0) {
    lines.push('Pool: empty, this is the first pick.');
  } else {
    const best = [...pool].sort((a, b) => b.power - a.power).slice(0, 8);
    lines.push(`Pool (${pool.length} cards), strongest: ${best.map((c) => `${c.name} [${c.colors || 'colorless'}] ${pts(c.power)}`).join('; ')}.`);
  }
  lines.push(
    'Likely decks: ' +
      advice.pairs
        .slice(0, 3)
        .map((p) => `${p.pair} ${PAIR_NAMES[p.pair]} ${Math.round(p.weight * 100)}% (${p.playables} playables, deck win rate ${pts(p.strength)} vs average)`)
        .join('; ') +
      '.',
  );
  lines.push(
    'Colors (commitment from your pool; openness from what was passed, positive means open): ' +
      advice.colors
        .map((c) => {
          const ev = c.evidence[0];
          const why = !ev
            ? ''
            : ev.kind === 'late'
              ? `, e.g. ${ev.card.name} seen at pick ${ev.pick + 1} of pack ${ev.pack + 1}, usually taken by pick ${ev.card.takenAt.toFixed(1)}`
              : ev.kind === 'wheel'
                ? `, e.g. ${ev.card.name} wheeled in pack ${ev.pack + 1}`
                : `, e.g. ${ev.card.name} was taken before the pack came back`;
          return `${c.color} commitment ${c.commit.toFixed(1)}, openness ${pts(c.open)}${why}`;
        })
        .join('; ') +
      '.',
  );
  const n = advice.needs;
  lines.push(`Needs (how far behind a finished deck): creatures ${n.creatures.toFixed(1)}, removal ${n.removal.toFixed(1)}, two-drops ${n.twoDrops.toFixed(1)}.`);
  lines.push('Top candidates:');
  advice.candidates.slice(0, 3).forEach((c, i) => {
    const card = c.card;
    lines.push(
      `${i + 1}. ${card.name} (${card.cost || 'no cost'}, ${card.type}${card.pt ? `, ${card.pt}` : ''}). Score ${c.score.toFixed(2)} = deck ${c.parts.deck.toFixed(2)} + early power ${c.parts.power.toFixed(2)} + needs ${c.parts.needs.toFixed(2)} + wheel ${c.parts.wheel.toFixed(2)}. ` +
        `Overall ${pts(card.power)}; best deck ${c.bestPair ?? 'none'}${c.bestPair ? ` ${pts(card.pairPower[c.bestPair])}` : ''}; usually taken at pick ${card.takenAt.toFixed(1)}; chance to wheel ${Math.round(c.wheelChance * 100)}%. ` +
        `Rules text: ${card.text.replace(/\s+/g, ' ').slice(0, 400)}`,
    );
  });
  return lines.join('\n');
}

export function adviceFor(set: SetData, req: ExplainRequest): Advice {
  return advise(set, { history: req.history, pack: req.pack });
}
