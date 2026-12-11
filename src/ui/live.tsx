import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { advise, PICKS_PER_PACK, TOTAL_PICKS, type PickRecord } from '../advisor/advisor';
import type { Card, SetData } from '../advisor/data';
import { explain, type Explanation } from './api';
import { ExplainBox, ManaCost, PackGrid, PoolPanel, ReadPanel } from './components';

const KEY = (set: string) => `draft-advisor.live.${set}`;

interface Saved {
  history: PickRecord[];
  pack: number[];
}

function load(set: string): Saved {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY(set)) ?? '') as Saved;
    if (Array.isArray(raw.history) && Array.isArray(raw.pack)) return raw;
  } catch {
    // nothing saved yet
  }
  return { history: [], pack: [] };
}

/** Normalise for matching: lower case, no punctuation, so "jean luc" finds "Captain Jean-Luc Picard". */
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export function Live({ set }: { set: SetData }) {
  const [state, setState] = useState<Saved>(() => load(set.code));
  const [query, setQuery] = useState('');
  const [explanation, setExplanation] = useState<Explanation | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const { history, pack } = state;
  const pickIndex = history.length;
  const expected = PICKS_PER_PACK - (pickIndex % PICKS_PER_PACK);

  useEffect(() => localStorage.setItem(KEY(set.code), JSON.stringify(state)), [state, set.code]);

  const index = useMemo(() => set.cards.map((c) => ({ card: c, key: norm(c.name) })), [set]);
  const matches: Card[] = useMemo(() => {
    const q = norm(query);
    if (!q) return [];
    const words = q.split(' ');
    return index
      .filter((x) => words.every((w) => x.key.includes(w)))
      .sort((a, b) => Number(!a.key.startsWith(q)) - Number(!b.key.startsWith(q)) || a.key.length - b.key.length)
      .slice(0, 8)
      .map((x) => x.card);
  }, [query, index]);

  const advice = useMemo(() => (pack.length >= 1 ? advise(set, { history, pack }) : null), [set, history, pack]);

  const add = (card: Card) => {
    if (pack.length >= 15) return;
    setState((s) => ({ ...s, pack: [...s.pack, card.id] }));
    setQuery('');
    setExplanation(null);
    input.current?.focus();
  };
  const remove = (i: number) => {
    setState((s) => ({ ...s, pack: s.pack.filter((_, j) => j !== i) }));
    setExplanation(null);
  };
  const take = (id: number) => {
    if (pickIndex >= TOTAL_PICKS) return;
    setState((s) => ({ history: [...s.history, { pack: s.pack, pick: id }], pack: [] }));
    setExplanation(null);
    input.current?.focus();
  };
  const undo = () => {
    setState((s) => (s.history.length === 0 ? s : { history: s.history.slice(0, -1), pack: s.history[s.history.length - 1].pack }));
    setExplanation(null);
  };
  const reset = () => {
    setState({ history: [], pack: [] });
    setExplanation(null);
  };
  const ask = async () => {
    setExplanation({ state: 'loading' });
    setExplanation(await explain(set.code, history, pack));
  };

  const done = pickIndex >= TOTAL_PICKS;
  return (
    <div class="layout">
      <main>
        <div class="pick-header">
          <div>
            <h2>
              {done
                ? 'Draft complete'
                : `Pack ${Math.floor(pickIndex / PICKS_PER_PACK) + 1}, pick ${(pickIndex % PICKS_PER_PACK) + 1}`}
            </h2>
            <p class="muted">
              Drafting on Arena or at a table? Type the cards in your pack ({expected} expected), then click the one you take. Your picks are
              saved in this browser.
            </p>
          </div>
          <div class="tally">
            <button type="button" class="ghost small" onClick={undo} disabled={history.length === 0}>
              Undo pick
            </button>
            <button type="button" class="ghost small" onClick={reset}>
              Start over
            </button>
          </div>
        </div>
        {!done && (
          <div class="search">
            <input
              ref={input}
              type="search"
              placeholder={`Add a card from ${set.name}…`}
              value={query}
              onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && matches[0]) {
                  e.preventDefault();
                  add(matches[0]);
                }
              }}
              autoFocus
            />
            {matches.length > 0 && (
              <ul class="suggestions">
                {matches.map((c) => (
                  <li key={c.id}>
                    <button type="button" onClick={() => add(c)}>
                      <span>{c.name}</span>
                      <ManaCost cost={c.cost} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div class="chips">
              {pack.map((id, i) => (
                <button type="button" key={`${id}-${i}`} class="chip" onClick={() => remove(i)} title="Remove">
                  {set.cards[id].name} ×
                </button>
              ))}
              {pack.length > 0 && (
                <span class="muted">
                  {pack.length} of {expected}
                </span>
              )}
            </div>
          </div>
        )}
        {advice && pack.length >= 2 && <ExplainBox explanation={explanation} onAsk={ask} />}
        {advice ? (
          <PackGrid advice={advice} onPick={take} />
        ) : (
          !done && <p class="empty">Add the cards you see. The ranking updates as you type them in.</p>
        )}
      </main>
      <aside>
        {advice ? <ReadPanel advice={advice} /> : <ReadPanel advice={advise(set, { history, pack: [] })} />}
        <PoolPanel set={set} history={history} />
      </aside>
    </div>
  );
}
