import type { PickRecord } from '../advisor/advisor';

export type Explanation = { state: 'loading' } | { state: 'ready'; text: string } | { state: 'error'; message: string };

export async function explain(set: string, history: PickRecord[], pack: number[]): Promise<Explanation> {
  try {
    const res = await fetch('api/explain', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ set, history, pack }),
    });
    const body = (await res.json().catch(() => ({}))) as { text?: string; error?: string };
    if (res.ok && body.text) return { state: 'ready', text: body.text };
    return { state: 'error', message: body.error ?? `The explanation service answered ${res.status}.` };
  } catch {
    return { state: 'error', message: 'The explanation service is unreachable. The ranking above still works offline.' };
  }
}
