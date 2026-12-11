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

export type TournamentStatus =
  | { status: 'running'; id: string; playing?: string; gamesDone?: number }
  | { status: 'done'; id: string; result: string }
  | { status: 'failed'; id?: string; error: string };

async function call(url: string, init?: RequestInit): Promise<TournamentStatus> {
  try {
    const res = await fetch(url, init);
    const body = (await res.json().catch(() => ({}))) as Partial<TournamentStatus> & { error?: string };
    if (!res.ok) return { status: 'failed', error: body.error ?? `The tournament service answered ${res.status}.` };
    return body as TournamentStatus;
  } catch {
    return { status: 'failed', error: 'The tournament service is unreachable.' };
  }
}

export function startTournament(req: { set: string; seed: number; picks: number[]; deck: Record<string, number>; name: string }) {
  return call('api/tournament', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(req) });
}

export function tournamentStatus(id: string) {
  return call(`api/tournament/${id}`);
}
