import { useEffect, useMemo, useState } from 'preact/hooks';
import { advise, TOTAL_PICKS } from '../advisor/advisor';
import { COLORS, PAIR_NAMES, type Card, type SetData } from '../advisor/data';
import { isOver, mainPair, newDraft, step, type Draft } from '../advisor/draft';
import {
  BASIC_NAMES,
  deckProblem,
  deckSize,
  HUMAN_POD,
  isBasic,
  MAX_DECK,
  MAX_NAME,
  MIN_DECK,
  nameProblem,
  poolCounts,
  rateDeck,
  seatNames,
  suggestedList,
  type DeckList,
} from '../advisor/pod';
import { loadPod, type PodResult, type StoredPod } from '../advisor/transcript';
import { explain, startTournament, tournamentStatus, type Explanation } from './api';
import { CardName } from './cards';
import { storage } from './storage';
import { ColorDots, ExplainBox, ManaCost, PackGrid, PoolPanel, pts, ReadPanel } from './components';
import { finish, PodView } from './tournament';

interface Tally {
  agreed: number;
  total: number;
  last: { took: string; suggested: string } | null;
}

/** The saved draft in progress, replayed from its seed and picks; a fresh draft if there is none or it no longer replays. */
function resume(set: SetData): { draft: Draft; tally: Tally } {
  const saved = storage.practice();
  if (saved) {
    try {
      let d = newDraft(set, saved.seed, HUMAN_POD);
      for (const p of saved.picks) d = step(set, d, p);
      return { draft: d, tally: { ...saved.tally, last: null } };
    } catch {
      storage.setPractice(null);
    }
  }
  return { draft: newDraft(set, Math.floor(Math.random() * 1e9), HUMAN_POD), tally: { agreed: 0, total: 0, last: null } };
}

export function Practice({ set }: { set: SetData }) {
  const [initial] = useState(() => resume(set));
  const [draft, setDraft] = useState<Draft>(initial.draft);
  const [tally, setTally] = useState<Tally>(initial.tally);
  // Keep the draft across reloads.
  useEffect(() => {
    storage.setPractice({ seed: draft.seed, picks: draft.seats[0].history.map((h) => h.pick), tally: { agreed: tally.agreed, total: tally.total } });
  }, [draft, tally]);
  const [explanation, setExplanation] = useState<Explanation | null>(null);
  const history = draft.seats[0].history;
  const advice = useMemo(
    () => (isOver(draft) ? null : advise(set, { history, pack: draft.packs[0] })),
    [set, draft],
  );

  const pick = (id: number) => {
    if (!advice) return;
    const suggested = advice.candidates[0].card;
    setTally((t) => ({
      agreed: t.agreed + (id === suggested.id ? 1 : 0),
      total: t.total + 1,
      last: id === suggested.id ? null : { took: set.cards[id].name, suggested: suggested.name },
    }));
    setExplanation(null);
    setDraft((d) => step(set, d, id));
  };

  const restart = () => {
    storage.setDeck(null);
    setDraft(newDraft(set, Math.floor(Math.random() * 1e9), HUMAN_POD));
    setTally({ agreed: 0, total: 0, last: null });
    setExplanation(null);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && !e.repeat && advice && !(e.target instanceof HTMLInputElement)) pick(advice.candidates[0].card.id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const ask = async () => {
    setExplanation({ state: 'loading' });
    setExplanation(await explain(set.code, history, draft.packs[0]));
  };

  if (!advice) return <DraftOver set={set} draft={draft} tally={tally} onRestart={restart} />;

  return (
    <div class="layout">
      <main>
        <div class="pick-header">
          <div>
            <h2>
              Pack {advice.packNumber + 1}, pick {advice.pickNumber + 1}
            </h2>
          </div>
          <div class="tally">
            {tally.total > 0 && (
              <span class="muted" title="Picks where you took the suggestion">
                ★ {tally.agreed}/{tally.total}
              </span>
            )}
            <button type="button" class="ghost small" onClick={restart}>
              New draft
            </button>
          </div>
        </div>
        {tally.last && (
          <p class="note">
            You took <strong>{tally.last.took}</strong> over <strong>{tally.last.suggested}</strong>.
          </p>
        )}
        <ExplainBox explanation={explanation} onAsk={ask} />
        <PackGrid advice={advice} onPick={pick} />
      </main>
      <aside>
        <ReadPanel advice={advice} />
        <PoolPanel set={set} history={history} />
      </aside>
    </div>
  );
}

type Stage =
  | { kind: 'build' }
  | { kind: 'running'; id: string | null; started: number; playing?: string; done?: number }
  | { kind: 'done'; id: string; pod: PodResult }
  | { kind: 'error'; message: string };

function DraftOver({ set, draft, tally, onRestart }: { set: SetData; draft: Draft; tally: Tally; onRestart: () => void }) {
  const picks = draft.seats[0].history.map((h) => h.pick);
  const [saved] = useState(() => {
    const d = storage.deck();
    return d && d.seed === draft.seed ? d : null;
  });
  const [cards, setCards] = useState<DeckList>(() => saved?.cards ?? suggestedList(set, picks));
  const [name, setName] = useState(() => storage.name());
  const [stage, setStage] = useState<Stage>({ kind: 'build' });
  const [lastTournament, setLastTournament] = useState(saved?.lastTournament);
  useEffect(() => storage.setDeck({ seed: draft.seed, cards, lastTournament }), [cards, lastTournament]);
  useEffect(() => storage.setName(name), [name]);

  const play = async () => {
    setStage({ kind: 'running', id: null, started: Date.now() });
    const started = await startTournament({ set: set.code, seed: draft.seed, picks, deck: cards, name: name.trim() || 'You' });
    if (started.status === 'failed') return setStage({ kind: 'error', message: started.error });
    const id = started.id;
    setStage({ kind: 'running', id, started: Date.now() });
    for (let i = 0; i < 400; i++) {
      if (i > 0 || started.status !== 'done') await new Promise((r) => setTimeout(r, 2500));
      const s = await tournamentStatus(id);
      if (s.status === 'failed') return setStage({ kind: 'error', message: s.error });
      if (s.status === 'running') setStage((st) => (st.kind === 'running' ? { ...st, playing: s.playing, done: s.gamesDone ?? 0 } : st));
      if (s.status === 'done') {
        const pod = loadPod((await fetch(s.result).then((r) => r.json())) as StoredPod);
        const me = pod.players[pod.human ?? 0];
        const mine = pod.rounds.flatMap((r) => r.games).filter((g) => g.a === me.seat || g.b === me.seat);
        const wins = mine.filter((g) => g.winner === me.seat).length;
        storage.addDeck({
          id,
          date: new Date().toISOString(),
          seed: draft.seed,
          name: me.name,
          pair: me.pair,
          archetype: me.archetype,
          cards,
          finish: finish(pod, me.seat),
          record: `${wins}–${mine.length - wins}`,
        });
        setLastTournament(id);
        return setStage({ kind: 'done', id, pod });
      }
    }
    setStage({ kind: 'error', message: 'The simulation is taking too long. Try again later.' });
  };

  return (
    <div class="over">
      <div class="pick-header">
        {stage.kind === 'build' ? (
          <div>
            <h2>Draft complete: build your deck</h2>
            <p class="muted">
              You took the suggestion {tally.agreed} of {TOTAL_PICKS} times. Here is a 40-card build from your picks. Adjust it, then play
              an 8-player bracket against your table.
            </p>
          </div>
        ) : (
          <div />
        )}
        <div class="tally">
          {stage.kind === 'done' && (
            <>
              <a class="ghost small button-link" href={`?mode=tournament&t=${stage.id}`}>
                Permalink
              </a>
              <button type="button" class="ghost small" onClick={() => setStage({ kind: 'build' })}>
                Edit deck and replay
              </button>
            </>
          )}
          <button type="button" class="primary" onClick={onRestart}>
            Draft again
          </button>
        </div>
      </div>
      {stage.kind === 'build' && lastTournament && (
        <p class="note">
          You've played this draft before: <a href={`?mode=tournament&t=${lastTournament}`}>see that tournament</a>. Your decks are saved under
          Tournaments.
        </p>
      )}
      {stage.kind === 'build' && (
        <DeckBuilder set={set} draft={draft} picks={picks} cards={cards} onChange={setCards} onPlay={play} name={name} onName={setName} />
      )}
      {stage.kind === 'running' && <Running started={stage.started} playing={stage.playing} done={stage.done ?? 0} />}
      {stage.kind === 'error' && (
        <div class="note error">
          {stage.message}{' '}
          <button type="button" class="ghost small" onClick={() => setStage({ kind: 'build' })}>
            Back to the deck
          </button>
        </div>
      )}
      {stage.kind === 'done' && <PodView set={set} pod={stage.pod} />}
    </div>
  );
}

function Running({ started, playing, done }: { started: number; playing?: string; done: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, []);
  const s = Math.floor((now - started) / 1000);
  return (
    <section class="panel running">
      <div class="spinner" aria-hidden="true" />
      <div>
        <h3>AI is playing out the draft…</h3>
        <p class="muted">
          This usually takes two to three minutes. {s}s
        </p>
        <p class="playing">
          Currently playing: <strong>{playing ?? 'Starting'}</strong>
        </p>
        <div class="progress" role="progressbar" aria-valuemin={0} aria-valuemax={7} aria-valuenow={done}>
          <span style={{ width: `${Math.max(3, (done / 7) * 100)}%` }} />
        </div>
        <small class="muted">{done} of 7 games played</small>
      </div>
    </section>
  );
}

const ROLE_ORDER = ['creature', 'removal', 'trick', 'other', 'land'];

function DeckBuilder({
  set,
  draft,
  picks,
  cards,
  onChange,
  onPlay,
  name,
  onName,
}: {
  set: SetData;
  draft: Draft;
  picks: number[];
  cards: DeckList;
  onChange: (c: DeckList) => void;
  onPlay: () => void;
  name: string;
  onName: (n: string) => void;
}) {
  const badName = name.trim() ? nameProblem(name) : null;
  const pool = poolCounts(set, picks);
  const problem = deckProblem(set, picks, cards);
  const size = deckSize(cards);
  const { pair } = rateDeck(set, cards);
  const add = (name: string, n: number) => {
    const next = { ...cards, [name]: Math.max(0, (cards[name] ?? 0) + n) };
    if (!next[name]) delete next[name];
    onChange(next);
  };
  const byRole = (names: [string, number][]) =>
    names
      .map(([name, n]) => ({ name, n, card: set.byName.get(name)! }))
      .sort(
        (a, b) => ROLE_ORDER.indexOf(a.card.role) - ROLE_ORDER.indexOf(b.card.role) || a.card.cmc - b.card.cmc || a.name.localeCompare(b.name),
      );
  const main = byRole(Object.entries(cards).filter(([n]) => !isBasic(n)));
  const side = byRole(
    Object.entries(pool)
      .filter(([n]) => !isBasic(n))
      .map(([n, c]) => [n, c - (cards[n] ?? 0)] as [string, number])
      .filter(([, c]) => c > 0),
  );
  const names = seatNames(draft.seed, draft.strategies, name.trim() || 'You');
  const row = (r: { name: string; n: number; card: Card }, action: '+' | '−') => (
    <li key={r.name}>
      <span class="count">{r.n}</span>
      <CardName name={r.name}>
        <span class="pool-name">{r.name}</span>
      </CardName>
      <span class="muted">{pts(r.card.pairPower[pair])}</span>
      <ManaCost cost={r.card.cost} />
      <button type="button" class="ghost tiny" onClick={() => add(r.name, action === '+' ? 1 : -1)} title={action === '+' ? 'Add to deck' : 'Move to sideboard'}>
        {action}
      </button>
    </li>
  );
  return (
    <div class="builder">
      <section class="panel">
        <div class="builder-head">
          <h3>
            Deck <span class={size < MIN_DECK || size > MAX_DECK ? 'bad-count' : 'muted'}>{size} cards</span>
          </h3>
          <span class="muted">
            <ColorDots colors={pair} /> {PAIR_NAMES[pair]}
          </span>
        </div>
        <ul class="decklist builder-list">{main.map((r) => row(r, '−'))}</ul>
        <h4>Basic lands</h4>
        <ul class="basics">
          {COLORS.map((c) => {
            const name = BASIC_NAMES[c];
            return (
              <li key={c}>
                <ColorDots colors={[c]} />
                <span>{name}</span>
                <button type="button" class="ghost tiny" onClick={() => add(name, -1)} disabled={!cards[name]}>
                  −
                </button>
                <span class="count">{cards[name] ?? 0}</span>
                <button type="button" class="ghost tiny" onClick={() => add(name, 1)}>
                  +
                </button>
              </li>
            );
          })}
        </ul>
        {problem && <p class="note error">{problem}</p>}
        <label class="nickname">
          <span>Your name in the tournament</span>
          <input
            type="text"
            value={name}
            maxLength={MAX_NAME}
            placeholder="You"
            onInput={(e) => onName((e.target as HTMLInputElement).value)}
            aria-invalid={!!badName}
          />
        </label>
        {badName && <p class="note error">{badName}</p>}
        <div class="builder-actions">
          <button type="button" class="ghost" onClick={() => onChange(suggestedList(set, picks))}>
            Reset to the suggestion
          </button>
          <button type="button" class="primary" disabled={!!problem || !!badName} onClick={onPlay}>
            Play the tournament
          </button>
        </div>
      </section>
      <section class="panel">
        <h3>
          Sideboard <span class="muted">{side.reduce((s, r) => s + r.n, 0)} cards</span>
        </h3>
        <ul class="decklist builder-list">{side.map((r) => row(r, '+'))}</ul>
      </section>
      <section class="panel">
        <h3>Your table</h3>
        <ul class="rows">
          {draft.seats.map((s, seat) => {
            const p = mainPair(set, s.history);
            return (
              <li key={seat} class="table-row">
                <span class="seed">{seat + 1}</span>
                <span class="row-label">{names[seat]}</span>
                <ColorDots colors={p} />
                <span class="muted">{PAIR_NAMES[p]}</span>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}
