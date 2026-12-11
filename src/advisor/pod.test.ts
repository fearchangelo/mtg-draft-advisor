import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { advise } from './advisor';
import { loadSet, type RawSet } from './data';
import { buildDeck, isOver, newDraft, step } from './draft';
import { deckProblem, deckSize, HUMAN_POD, nameProblem, replayDraft, seatNames, setupPod, suggestedList } from './pod';
import { transcript } from './transcript';

const set = loadSet(JSON.parse(readFileSync('public/data/TRK.json', 'utf8')) as RawSet);

function humanDraft(seed: number) {
  let d = newDraft(set, seed, HUMAN_POD);
  while (!isOver(d)) d = step(set, d, advise(set, { history: d.seats[0].history, pack: d.packs[0] }).candidates[0].card.id);
  return d;
}

describe('pod', () => {
  const draft = humanDraft(4242);
  const picks = draft.seats[0].history.map((h) => h.pick);

  it('replays a draft from its seed and picks', () => {
    const again = replayDraft(set, 4242, picks);
    expect(again.seats.map((s) => s.history.map((h) => h.pick))).toEqual(draft.seats.map((s) => s.history.map((h) => h.pick)));
  });

  it('rejects a pick that was not in the pack', () => {
    const bad = [...picks];
    bad[5] = bad[0] === bad[5] ? bad[1] : bad[0];
    const inPack = draft.seats[0].history[5].pack.includes(bad[5]);
    if (!inPack) expect(() => replayDraft(set, 4242, bad)).toThrow();
  });

  it('suggests a legal 40', () => {
    const deck = suggestedList(set, picks);
    expect(deckSize(deck)).toBe(40);
    expect(deckProblem(set, picks, deck)).toBeNull();
  });

  it('refuses cards you did not draft, and short decks', () => {
    const deck = suggestedList(set, picks);
    const notMine = set.cards.find((c) => c.role !== 'land' && !picks.includes(c.id))!;
    expect(deckProblem(set, picks, { ...deck, [notMine.name]: 1 })).toMatch(/drafted 0/);
    const [first] = Object.keys(deck).filter((n) => n !== 'Plains' && n !== 'Island');
    expect(deckProblem(set, picks, { ...deck, [first]: deck[first] - 1 })).toMatch(/at least 40/);
    expect(deckProblem(set, picks, { ...deck, Plains: (deck.Plains ?? 0) + 5 })).toBeNull();
  });

  it('seeds a bracket with every seat once and names the AI after MTGO players', () => {
    const pod = setupPod(set, draft);
    expect(pod.quarterfinals.flat().sort()).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    const names = seatNames(4242, HUMAN_POD);
    expect(names[0]).toBe('You');
    expect(new Set(names).size).toBe(8);
  });
});

describe('nickname', () => {
  it('accepts ordinary names and rejects odd or taken ones', () => {
    expect(nameProblem('Felipe A.')).toBeNull();
    expect(nameProblem("O'Brien-2")).toBeNull();
    expect(nameProblem('')).toMatch(/Enter/);
    expect(nameProblem('x'.repeat(21))).toMatch(/20/);
    expect(nameProblem('<script>')).toMatch(/only/);
    expect(nameProblem('lucasg1ggs')).toMatch(/AI drafters/);
  });

  it('takes the human seat', () => {
    expect(seatNames(4242, HUMAN_POD, 'Picard')[0]).toBe('Picard');
  });
});

describe('transcript', () => {
  it('attaches each turn its hands', () => {
    const t = transcript(['Turn: Turn 1 (a)', 'Turn: Turn 1 (b)'], { a: 'A1', b: 'B1' }, [
      { turn: 1, a: ['Plains'], b: ['Island', 'Spock'] },
      { turn: 2, a: [], b: ['Island'] },
    ]);
    expect(t.turns.map((x) => x.hands)).toEqual([
      { a: ['Plains'], b: ['Island', 'Spock'] },
      { a: [], b: ['Island'] },
    ]);
  });

  it('attaches each turn its start and end boards', () => {
    const forest = { n: 'Forest', x: 1 };
    const t = transcript(['Turn: Turn 1 (a)', 'Turn: Turn 1 (b)'], { a: 'A1', b: 'B1' }, [], [
      { turn: 1, when: 'start', a: [], b: [] },
      { turn: 1, when: 'end', a: [forest], b: [] },
      { turn: 2, when: 'end', a: [forest], b: [{ n: 'Moopsy', x: 1, pt: '1/1', t: true }] },
    ]);
    expect(t.turns[0].boards).toEqual({ start: { a: [], b: [] }, end: { a: [forest], b: [] } });
    expect(t.turns[1].boards?.start).toBeUndefined();
    expect(t.turns[1].boards?.end?.b[0].pt).toBe('1/1');
  });

  it('names players but leaves the article "a" alone', () => {
    const t = transcript(
      [
        'Mulligan: a plays first. b is on the draw.',
        'Turn: Turn 1 (a)',
        'Land: a played Plains (22)',
        'Resolve Stack: When this creature enters, create a 1/1 colorless Borg artifact creature token. [Zone Changer: X (2)]',
        'Turn: Turn 1 (b)',
        'Combat: b assigned Spock (4) to attack a.',
        'Life: Life: a 20 > 17',
        'Resolve Stack: Saurian Explorer - B creates a tapped Planet land token.',
        'Add To Stack: b triggered Zero targeting [a]',
        'Resolve Stack: Captain Pike, Fullness of Time - Creature * / *',
      ],
      { a: 'You', b: 'LucasG1ggs' },
    );
    expect(t.onPlay).toBe('You');
    expect(t.turns[0].events.map((e) => e.text)).toEqual(['You played Plains', 'When this creature enters, create a 1/1 colorless Borg artifact creature token.']);
    expect(t.turns[1].events.map((e) => e.text)).toEqual([
      'LucasG1ggs assigned Spock to attack You.',
      'Saurian Explorer - LucasG1ggs creates a tapped Planet land token.',
      'LucasG1ggs triggered Zero targeting You',
    ]);
    expect(t.pregame[0].text).toBe('You play first. LucasG1ggs is on the draw.');
    expect(t.finalLife).toEqual({ a: 17, b: 20 });
  });
});

describe('suggested mana base', () => {
  it('plays 17 lands and gives a real second color at least 7 basics', () => {
    const counts: Record<string, number> = { 'Cold-Blooded Crew': 3, 'Common Goal': 3 };
    const names = ['Moopsy', 'Jake Sisko, War Correspondent', 'Captain Pike, Fullness of Time', 'Lieutenant Commander Data',
      'Sylvia Tilly, Joy of Discovery', 'Captain Kathryn Janeway', 'Ensign Pavel Chekov', 'Hoshi Sato, Exolinguist',
      'Photosynthetic Physician', 'Cold-Blooded Crew', 'Amok Time', 'Interstellar Effigy', 'First Contact', 'Marooned',
      'Common Goal', 'Warp Speed', 'Make It So', 'Sickbay', 'Cloak and Phaser'];
    const history = names.flatMap((n) => Array<number>(counts[n] ?? 1).fill(set.byName.get(n)!.id)).map((pick) => ({ pack: [pick], pick }));
    const deck = buildDeck(set, history);
    expect(deck.spells).toHaveLength(23);
    expect(deck.basics).toEqual({ G: 10, U: 7 });
  });
});
