/**
 * How often does each method pick what strong drafters picked?
 * Held-out drafts only (pipeline/build.py keeps them out of every statistic).
 *
 *   npm run eval              report on the test half with DEFAULT_PARAMS
 *   npm run eval -- --tune    grid-search params on the tuning half, then report on the test half
 */

import { readFileSync } from 'node:fs';
import { advise, byPower, DEFAULT_PARAMS, PICKS_PER_PACK, type Params, type PickRecord } from '../src/advisor/advisor';
import { loadSet, type RawSet, type SetData } from '../src/advisor/data';

const code = process.argv.find((a) => /^[A-Z0-9]{3}$/.test(a)) ?? 'TRK';
const set = loadSet(JSON.parse(readFileSync(`public/data/${code}.json`, 'utf8')) as RawSet);
const drafts = JSON.parse(readFileSync(`data/derived/eval.${code}.json`, 'utf8')) as PickRecord[][];
const tuning = drafts.filter((_, i) => i % 2 === 0);
const test = drafts.filter((_, i) => i % 2 === 1);

type Method = (set: SetData, history: PickRecord[], pack: number[]) => number;

const methods: Record<string, Method> = {
  'win rate only': (s, _h, pack) => byPower(s, pack)[0].id,
  'pick order (ATA)': (s, _h, pack) => [...new Set(pack)].map((id) => s.cards[id]).sort((a, b) => a.takenAt - b.takenAt)[0].id,
};

function withParams(params: Params): Method {
  return (s, history, pack) => advise(s, { history, pack }, params).candidates[0].card.id;
}
methods.contextual = withParams(DEFAULT_PARAMS);

const PHASES = [
  ['picks 1-5', (i: number) => i % PICKS_PER_PACK < 5 && i < PICKS_PER_PACK],
  ['picks 6-14', (i: number) => i % PICKS_PER_PACK >= 5 && i < PICKS_PER_PACK],
  ['pack 2', (i: number) => i >= PICKS_PER_PACK && i < 2 * PICKS_PER_PACK],
  ['pack 3', (i: number) => i >= 2 * PICKS_PER_PACK],
] as const;

function score(method: Method, sample: PickRecord[][]) {
  const hits = PHASES.map(() => [0, 0]);
  let all = 0;
  let n = 0;
  for (const draft of sample) {
    draft.forEach((rec, i) => {
      if (new Set(rec.pack).size < 2) return; // last pick: no choice
      const ok = method(set, draft.slice(0, i), rec.pack) === rec.pick;
      PHASES.forEach(([, inPhase], k) => {
        if (inPhase(i)) {
          hits[k][0] += ok ? 1 : 0;
          hits[k][1] += 1;
        }
      });
      all += ok ? 1 : 0;
      n += 1;
    });
  }
  return { overall: all / n, phases: hits.map(([h, t]) => h / t), n };
}

function report(label: string, sample: PickRecord[][], extra: Record<string, Method> = {}) {
  console.log(`\n${label}: ${sample.length} drafts by players with a 60%+ game win rate`);
  console.log(['method'.padEnd(22), 'overall', ...PHASES.map(([p]) => p.padStart(10))].join('  '));
  for (const [name, m] of Object.entries({ ...methods, ...extra })) {
    const r = score(m, sample);
    const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
    console.log([name.padEnd(22), pct(r.overall).padStart(7), ...r.phases.map((x) => pct(x).padStart(10))].join('  '));
  }
}

if (process.argv.includes('--tune')) {
  const grid: Partial<Params>[] = [];
  for (const commit of [0.2, 0.5, 0.8])
    for (const signal of [0, 0.1, 0.3])
      for (const temperature of [1, 1.5])
        for (const powerFade of [18, 36])
          for (const earlyPower of [0.5, 0.8]) grid.push({ commit, signal, temperature, powerFade, earlyPower });
  let best = { params: DEFAULT_PARAMS, acc: 0 };
  const sample = tuning.slice(0, 250);
  for (const g of grid) {
    const params = { ...DEFAULT_PARAMS, ...g };
    const acc = score(withParams(params), sample).overall;
    if (acc > best.acc) best = { params, acc };
  }
  console.log('best on tuning half:', JSON.stringify(best.params), `${(best.acc * 100).toFixed(1)}%`);
  report('Test half', test, { 'contextual (tuned)': withParams(best.params) });
} else {
  report('Test half', test);
}
