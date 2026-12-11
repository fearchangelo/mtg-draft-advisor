import { useEffect, useMemo, useState } from 'preact/hooks';
import { advise, PICKS_PER_PACK, TOTAL_PICKS } from '../advisor/advisor';
import { COLORS, PAIR_NAMES, type Card, type SetData } from '../advisor/data';
import { isOver, mainPair, newDraft, passDirection, step, STRATEGY_LABELS, type Draft } from '../advisor/draft';
import {
  BASIC_NAMES,
  deckProblem,
  deckSize,
  HUMAN_POD,
  isBasic,
  MAX_DECK,
  MIN_DECK,
  poolCounts,
  rateDeck,
  seatNames,
  suggestedList,
  type DeckList,
} from '../advisor/pod';
import { loadPod, type PodResult, type StoredPod } from '../advisor/transcript';
import { explain, startTournament, tournamentStatus, type Explanation } from './api';
import { CardName } from './cards';
import { ColorDots, ExplainBox, ManaCost, PackGrid, PoolPanel, pts, ReadPanel } from './components';
import { PodView } from './tournament';

interface Tally {
  agreed: number;
  total: number;
  last: { took: string; suggested: string } | null;
}

export function Practice({ set }: { set: SetData }) {
  const [draft, setDraft] = useState<Draft>(() => newDraft(set, Math.floor(Math.random() * 1e9), HUMAN_POD));
  const [tally, setTally] = useState<Tally>({ agreed: 0, total: 0, last: null });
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

  const packNumber = Math.floor(draft.pickIndex / PICKS_PER_PACK);
  const dir = passDirection(packNumber) === 1 ? 'left' : 'right';
  return (
    <div class="layout">
      <main>
        <div class="pick-header">
          <div>
            <h2>
              Pack {advice.packNumber + 1}, pick {advice.pickNumber + 1}
            </h2>
            <p class="muted">
              Cards are in pack order: mythic, rare, uncommon, common. Click the card you take, or press Enter for the suggested one (★). This pack passes {dir}.
            </p>
          </div>
          <div class="tally">
            {tally.total > 0 && (
              <span>
                You agreed with the advisor on {tally.agreed} of {tally.total}
              </span>
            )}
            <button type="button" class="ghost small" onClick={restart}>
              New draft
            </button>
          </div>
        </div>
        {tally.last && (
          <p class="note">
            You took <strong>{tally.last.took}</strong> over the suggested <strong>{tally.last.suggested}</strong>. That's fine: the read
            below now includes your choice.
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
  | { kind: 'running'; id: string | null; started: number }
  | { kind: 'done'; id: string; pod: PodResult }
  | { kind: 'error'; message: string };

function DraftOver({ set, draft, tally, onRestart }: { set: SetData; draft: Draft; tally: Tally; onRestart: () => void }) {
  const picks = draft.seats[0].history.map((h) => h.pick);
  const [cards, setCards] = useState<DeckList>(() => suggestedList(set, picks));
  const [stage, setStage] = useState<Stage>({ kind: 'build' });

  const play = async () => {
    setStage({ kind: 'running', id: null, started: Date.now() });
    const started = await startTournament({ set: set.code, seed: draft.seed, picks, deck: cards });
    if (started.status === 'failed') return setStage({ kind: 'error', message: started.error });
    const id = started.id;
    setStage({ kind: 'running', id, started: Date.now() });
    for (let i = 0; i < 400; i++) {
      if (i > 0 || started.status !== 'done') await new Promise((r) => setTimeout(r, 2500));
      const s = await tournamentStatus(id);
      if (s.status === 'failed') return setStage({ kind: 'error', message: s.error });
      if (s.status === 'done') {
        const pod = loadPod((await fetch(s.result).then((r) => r.json())) as StoredPod);
        return setStage({ kind: 'done', id, pod });
      }
    }
    setStage({ kind: 'error', message: 'The simulation is taking too long. Try again later.' });
  };

  return (
    <div class="over">
      <div class="pick-header">
        <div>
          <h2>{stage.kind === 'done' ? 'Your pod tournament' : 'Draft complete: build your deck'}</h2>
          <p class="muted">
            You agreed with the advisor on {tally.agreed} of {tally.total} picks ({TOTAL_PICKS} total).{' '}
            {stage.kind === 'build' &&
              'The advisor built a 40-card deck from your picks. Swap cards and basics as you like, then send it into an 8-player bracket against the AI drafters at your table.'}
          </p>
        </div>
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
      {stage.kind === 'build' && <DeckBuilder set={set} draft={draft} picks={picks} cards={cards} onChange={setCards} onPlay={play} />}
      {stage.kind === 'running' && <Running started={stage.started} />}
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

function Running({ started }: { started: number }) {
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
        <h3>Forge is playing your bracket…</h3>
        <p class="muted">
          Seven real games of Magic: four quarterfinals, two semifinals and the final, with Forge's AI piloting every deck. This usually takes
          under a minute. {s}s
        </p>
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
}: {
  set: SetData;
  draft: Draft;
  picks: number[];
  cards: DeckList;
  onChange: (c: DeckList) => void;
  onPlay: () => void;
}) {
  const pool = poolCounts(set, picks);
  const problem = deckProblem(set, picks, cards);
  const size = deckSize(cards);
  const { pair, rating } = rateDeck(set, cards);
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
  const names = seatNames(draft.seed, draft.strategies);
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
            <ColorDots colors={pair} /> {PAIR_NAMES[pair]} · rating {rating >= 0 ? '+' : ''}
            {rating}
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
        <div class="builder-actions">
          <button type="button" class="ghost" onClick={() => onChange(suggestedList(set, picks))}>
            Reset to the suggestion
          </button>
          <button type="button" class="primary" disabled={!!problem} onClick={onPlay}>
            Play the tournament
          </button>
        </div>
      </section>
      <section class="panel">
        <h3>
          Sideboard <span class="muted">{side.reduce((s, r) => s + r.n, 0)} cards</span>
        </h3>
        <p class="hint">Points are each card's value in the deck's colors. Hover a name to see the card.</p>
        <ul class="decklist builder-list">{side.map((r) => row(r, '+'))}</ul>
      </section>
      <section class="panel">
        <h3>Your table</h3>
        <p class="hint">Who you'll face. Seat 8 passed to you in packs 1 and 3, seat 2 in pack 2.</p>
        <ul class="rows">
          {draft.seats.map((s, seat) => {
            const p = mainPair(set, s.history);
            return (
              <li key={seat} class="table-row">
                <span class="seed">{seat + 1}</span>
                <span class="row-label">{names[seat]}</span>
                <span class="muted">{STRATEGY_LABELS[draft.strategies[seat]]}</span>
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
