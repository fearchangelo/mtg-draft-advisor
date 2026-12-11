import { useEffect, useMemo, useState } from 'preact/hooks';
import { advise, PICKS_PER_PACK, TOTAL_PICKS } from '../advisor/advisor';
import { PAIR_NAMES, type SetData } from '../advisor/data';
import { buildDeck, isOver, mainPair, newDraft, passDirection, SEATS, step, type Draft } from '../advisor/draft';
import { explain, type Explanation } from './api';
import { ColorDots, ExplainBox, ManaCost, PackGrid, PoolPanel, pts, ReadPanel } from './components';

interface Tally {
  agreed: number;
  total: number;
  last: { took: string; suggested: string } | null;
}

export function Practice({ set }: { set: SetData }) {
  const [draft, setDraft] = useState<Draft>(() => newDraft(set, Math.floor(Math.random() * 1e9)));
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
    setDraft(newDraft(set, Math.floor(Math.random() * 1e9)));
    setTally({ agreed: 0, total: 0, last: null });
    setExplanation(null);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && advice && !(e.target instanceof HTMLInputElement)) pick(advice.candidates[0].card.id);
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
              Click the card you take, or press Enter for the top suggestion. This pack passes {dir}.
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

function DraftOver({ set, draft, tally, onRestart }: { set: SetData; draft: Draft; tally: Tally; onRestart: () => void }) {
  const deck = buildDeck(set, draft.seats[0].history);
  const byCmc = [...deck.spells].sort((a, b) => a.cmc - b.cmc || a.name.localeCompare(b.name));
  // Seat 7 passes to you in packs 1 and 3; seat 1 in pack 2.
  const neighbours = [
    { seat: SEATS - 1, label: 'Passed to you in packs 1 and 3' },
    { seat: 1, label: 'Passed to you in pack 2' },
  ];
  return (
    <div class="over">
      <div class="pick-header">
        <div>
          <h2>Draft complete</h2>
          <p class="muted">
            You agreed with the advisor on {tally.agreed} of {tally.total} picks ({TOTAL_PICKS} total).
          </p>
        </div>
        <button type="button" class="primary" onClick={onRestart}>
          Draft again
        </button>
      </div>
      <div class="over-grid">
        <section class="panel">
          <h3>
            Suggested deck: <ColorDots colors={deck.pair} /> {PAIR_NAMES[deck.pair]}
          </h3>
          <p class="hint">
            The best 23 spells in your strongest pair, plus{' '}
            {Object.entries(deck.basics)
              .map(([c, n]) => `${n} ${{ W: 'Plains', U: 'Island', B: 'Swamp', R: 'Mountain', G: 'Forest' }[c]}`)
              .join(' and ')}
            {deck.lands.length > 0 ? ` and ${deck.lands.map((l) => l.name).join(', ')}` : ''}.
          </p>
          <ul class="decklist">
            {byCmc.map((c, i) => (
              <li key={`${c.id}-${i}`}>
                <span class="pool-name">{c.name}</span>
                <span class="muted">{pts(c.pairPower[deck.pair])}</span>
                <ManaCost cost={c.cost} />
              </li>
            ))}
          </ul>
        </section>
        <section class="panel">
          <h3>Who was next to you</h3>
          <p class="hint">The bots' final colors. Compare them with the signals you read during the draft.</p>
          <ul class="rows">
            {neighbours.map(({ seat, label }) => {
              const p = mainPair(set, draft.seats[seat].history);
              return (
                <li key={seat} class="row">
                  <ColorDots colors={p} />
                  <span class="row-label">{PAIR_NAMES[p]}</span>
                  <span class="muted">{label}</span>
                </li>
              );
            })}
          </ul>
          <h4>Whole table</h4>
          <ul class="rows">
            {draft.seats.map((s, seat) => {
              const p = mainPair(set, s.history);
              return (
                <li key={seat} class="row">
                  <span class="row-label">{seat === 0 ? 'You' : `Seat ${seat}`}</span>
                  <ColorDots colors={p} />
                  <span class="muted">{PAIR_NAMES[p]}</span>
                </li>
              );
            })}
          </ul>
        </section>
        <PoolPanel set={set} history={draft.seats[0].history} />
      </div>
    </div>
  );
}
