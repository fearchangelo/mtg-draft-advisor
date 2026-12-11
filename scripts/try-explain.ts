/** Prints the prompt for a practice-draft position and, with --call, Claude's answer via Bedrock. */
import { readFileSync } from 'node:fs';
import { AnthropicBedrock } from '@anthropic-ai/bedrock-sdk';
import { advise } from '../src/advisor/advisor';
import { loadSet, type RawSet } from '../src/advisor/data';
import { isOver, newDraft, step } from '../src/advisor/draft';
import { adviceFor, describe, SYSTEM } from '../server/explain';

const set = loadSet(JSON.parse(readFileSync('public/data/TRK.json', 'utf8')) as RawSet);
const at = Number(process.argv.find((a) => /^\d+$/.test(a)) ?? 20);
let d = newDraft(set, 11);
while (!isOver(d) && d.pickIndex < at) d = step(set, d, advise(set, { history: d.seats[0].history, pack: d.packs[0] }).candidates[0].card.id);
const req = { set: 'TRK', history: d.seats[0].history, pack: d.packs[0] };
const prompt = describe(set, req, adviceFor(set, req));
console.log(prompt);
if (process.argv.includes('--call')) {
  const claude = new AnthropicBedrock({ awsRegion: 'ca-central-1' });
  const t = Date.now();
  const m = await claude.messages.create({ model: 'global.anthropic.claude-haiku-4-5-20251001-v1:0', max_tokens: 400, system: SYSTEM, messages: [{ role: 'user', content: prompt }] });
  console.log('\n---', Date.now() - t, 'ms', JSON.stringify(m.usage));
  for (const b of m.content) if (b.type === 'text') console.log(b.text);
}
