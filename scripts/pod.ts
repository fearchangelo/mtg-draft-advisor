/**
 * Simulates an all-AI pod locally: eight AI drafters draft the same packs, then Forge plays the bracket.
 *
 *   sim/build.sh                       (once: builds the Forge runner)
 *   npx tsx scripts/pod.ts <seed>...   -> public/data/pods/pod-<seed>.json and index.json
 *
 * Same code as the site's tournament Lambda, with Forge run by a local java.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadSet, type RawSet } from '../src/advisor/data';
import { isOver, newDraft, step } from '../src/advisor/draft';
import { AI_POD, setupPod } from '../src/advisor/pod';
import { runnerInput, type RawBracket, type StoredPod } from '../src/advisor/transcript';

const RUNNER = path.resolve('sim/build/lambda');
const OUT = 'public/data/pods';
if (!existsSync(path.join(RUNNER, 'lib/forge.jar'))) throw new Error('Build the Forge runner first: sim/build.sh');

const set = loadSet(JSON.parse(readFileSync('public/data/TRK.json', 'utf8')) as RawSet);
const seeds = process.argv.slice(2).map(Number);
if (!seeds.length) seeds.push(Math.floor(Math.random() * 1e6));

mkdirSync(OUT, { recursive: true });
const indexPath = path.join(OUT, 'index.json');
let index: { seed: number; champion: string; strategy: string; archetype: string; pair: string }[] = existsSync(indexPath)
  ? JSON.parse(readFileSync(indexPath, 'utf8'))
  : [];

for (const seed of seeds) {
  let draft = newDraft(set, seed, AI_POD);
  while (!isOver(draft)) draft = step(set, draft);
  const setup = setupPod(set, draft);

  const dir = mkdtempSync(path.join(tmpdir(), 'pod-'));
  writeFileSync(path.join(dir, 'in.json'), JSON.stringify(runnerInput(setup)));
  const t = Date.now();
  execFileSync(
    'java',
    [
      '-Xmx3g',
      '-Djava.awt.headless=true',
      `-Duser.home=${dir}`,
      '-cp',
      `${RUNNER}:${RUNNER}/lib/forge.jar`,
      'forge.arc.PodRunner',
      `${RUNNER}/`,
      path.join(dir, 'in.json'),
      path.join(dir, 'out.json'),
    ],
    { stdio: ['ignore', 'ignore', 'ignore'] },
  );
  const raw = JSON.parse(readFileSync(path.join(dir, 'out.json'), 'utf8')) as RawBracket;
  const stored: StoredPod = { setup, raw };
  writeFileSync(path.join(OUT, `pod-${seed}.json`), JSON.stringify(stored));

  const champ = setup.players[raw.champion];
  index = index.filter((p) => p.seed !== seed);
  index.push({ seed, champion: champ.name, strategy: champ.strategy, archetype: champ.archetype, pair: champ.pair });
  console.log(`pod ${seed}: ${champ.name} (${champ.style}, ${champ.archetype}) wins, ${((Date.now() - t) / 1000).toFixed(0)}s`);
}
writeFileSync(indexPath, JSON.stringify(index.sort((a, b) => a.seed - b.seed), null, 1));
