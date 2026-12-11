import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { advise, TOTAL_PICKS } from './advisor';
import { loadSet, roleOf, type RawSet } from './data';
import { buildDeck, isOver, newDraft, step } from './draft';

const set = loadSet(JSON.parse(readFileSync('public/data/TRK.json', 'utf8')) as RawSet);
const byName = (n: string) => {
  const c = set.byName.get(n);
  if (!c) throw new Error(`missing ${n}`);
  return c;
};

describe('data', () => {
  it('shrinks thin samples toward average', () => {
    const thin = set.cards.filter((c) => c.gih[0] < 100);
    for (const c of thin) expect(Math.abs(c.power)).toBeLessThan(5);
  });

  it('classifies removal from rules text', () => {
    expect(roleOf({ type: 'Instant', text: 'Destroy target creature.' })).toBe('removal');
    expect(roleOf({ type: 'Sorcery', text: 'It deals 3 damage to any target.' })).toBe('removal');
    expect(roleOf({ type: 'Creature — Elf', text: 'Flying' })).toBe('creature');
    expect(roleOf({ type: 'Basic Land — Forest', text: '' })).toBe('land');
  });
});

describe('advise', () => {
  const pack = set.packs[0];

  it('ranks every distinct card in the pack', () => {
    const a = advise(set, { history: [], pack });
    expect(a.candidates.length).toBe(new Set(pack).size);
    expect(a.pickNumber).toBe(0);
    const weights = a.pairs.reduce((s, p) => s + p.weight, 0);
    expect(weights).toBeCloseTo(1, 6);
  });

  it('prefers on-color cards once a pool is committed', () => {
    // Twelve green and red picks, then a pack with an equal-power green card and blue card.
    const rg = set.cards.filter((c) => c.colors === 'R' || c.colors === 'G').sort((a, b) => b.power - a.power).slice(0, 12);
    const history = rg.map((c) => ({ pack: [c.id], pick: c.id }));
    const green = set.cards.filter((c) => c.colors === 'G' && !rg.includes(c));
    const blue = set.cards.filter((c) => c.colors === 'U');
    // Pick a pair whose raw power is close, with the blue card slightly stronger.
    let pair: [number, number] | null = null;
    for (const g of green) {
      const u = blue.find((b) => b.power > g.power && b.power - g.power < 1.5);
      if (u && g.power > 1) {
        pair = [g.id, u.id];
        break;
      }
    }
    expect(pair).not.toBeNull();
    const a = advise(set, { history, pack: pair! });
    expect(a.candidates[0].card.id).toBe(pair![0]);
    expect(a.pairs[0].pair).toBe('RG');
  });

  it('still takes an off-color bomb in the middle of the draft', () => {
    const ur = set.cards.filter((c) => ['U', 'R', 'UR'].includes(c.colors) && c.role !== 'land').sort((a, b) => b.power - a.power);
    const pool = ur.filter((_, i) => i % 3 === 1).slice(0, 20);
    const bomb = set.byName.get('Excalbian Gamemaster')!;
    const filler = ur.find((c) => !pool.includes(c) && c.power > 0.5 && c.power < 2)!;
    const history = pool.map((c) => ({ pack: [c.id], pick: c.id }));
    const a = advise(set, { history, pack: [filler.id, bomb.id] });
    expect(a.pairs[0].pair).toBe('UR');
    expect(a.candidates[0].card.id).toBe(bomb.id);
  });

  it('does not let a single early pick decide the colors', () => {
    const bomb = set.byName.get('Excalbian Gamemaster')!; // white
    const kirk = set.byName.get('Kirk, Commanding Officer')!; // white-red, weaker
    const spock = set.byName.get('Spock, Always Your Friend')!; // blue-red, stronger
    const a = advise(set, { history: [{ pack: [bomb.id], pick: bomb.id }], pack: [kirk.id, spock.id] });
    expect(a.candidates[0].card.id).toBe(spock.id);
  });

  it('reads a color as open when its best cards come late', () => {
    const goodBlack = set.cards.filter((c) => c.colors === 'B' && c.power > 3 && c.takenAt < 4).slice(0, 3);
    expect(goodBlack.length).toBeGreaterThan(0);
    // Picks 2-6 each show a strong black card that's normally gone by pick 3.
    const filler = set.cards.filter((c) => c.colors === 'W').slice(0, 5);
    const history = filler.map((f, i) => ({ pack: [f.id, goodBlack[i % goodBlack.length].id], pick: f.id }));
    const a = advise(set, { history, pack: [filler[0].id] });
    const black = a.colors.find((c) => c.color === 'B')!;
    expect(black.open).toBeGreaterThan(0);
    expect(black.evidence[0].kind).toBe('late');
  });

  it('never takes a basic land over a real card', () => {
    const plains = set.cards.find((c) => /Basic Land/.test(c.type))!;
    const filler = [...set.cards].filter((c) => c.role !== 'land' && c.power > -3).sort((a, b) => a.power - b.power)[0];
    const a = advise(set, { history: [], pack: [plains.id, filler.id] });
    expect(a.candidates[0].card.id).toBe(filler.id);
    expect(a.candidates.find((c) => c.card.id === plains.id)!.score).toBe(0);
  });

  it('explains its top pick', () => {
    const a = advise(set, { history: [], pack });
    expect(a.candidates[0].reasons.length).toBeGreaterThan(0);
  });

  it('knows a named card', () => {
    expect(byName('Holo-Engineer').colors).toBe('G');
  });
});

describe('practice draft', () => {
  it('runs 42 picks with 8 seats and builds a 40-card deck', () => {
    let d = newDraft(set, 42);
    const packSizes: number[] = [];
    while (!isOver(d)) {
      packSizes.push(d.packs[0].length);
      const best = advise(set, { history: d.seats[0].history, pack: d.packs[0] }).candidates[0].card.id;
      d = step(set, d, best);
    }
    expect(d.seats.every((s) => s.history.length === TOTAL_PICKS)).toBe(true);
    expect(packSizes.slice(0, 14)).toEqual([14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
    const deck = buildDeck(set, d.seats[0].history);
    const basics = Object.values(deck.basics).reduce((s, n) => s + (n ?? 0), 0);
    expect(deck.spells.length + deck.lands.length + basics).toBe(40);
  });

  it('is deterministic for a seed', () => {
    const run = () => {
      let d = newDraft(set, 7);
      for (let i = 0; i < 10; i++) d = step(set, d, d.packs[0][0]);
      return d.seats.map((s) => s.history.map((h) => h.pick));
    };
    expect(run()).toEqual(run());
  });

  it('bots settle into two main colors', () => {
    let d = newDraft(set, 3);
    while (!isOver(d)) d = step(set, d, d.packs[0][0]);
    for (let seat = 1; seat < 8; seat++) {
      const counts: Record<string, number> = {};
      for (const h of d.seats[seat].history) {
        const card = set.cards[h.pick];
        for (const c of card.colorList) counts[c] = (counts[c] ?? 0) + 1 / card.colorList.length;
      }
      const sorted = Object.values(counts).sort((a, b) => b - a);
      const all = sorted.reduce((s, n) => s + n, 0);
      // Early speculative picks leave a tail, as they do for people.
      expect((sorted[0] + sorted[1]) / all).toBeGreaterThan(0.65);
    }
  });
});
