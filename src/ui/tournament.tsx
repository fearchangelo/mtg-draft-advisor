import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { SetData } from '../advisor/data';
import { isBasic, type PodPlayer } from '../advisor/pod';
import { loadPod, type BoardCard, type PlayedGame, type PodResult, type StoredPod } from '../advisor/transcript';
import { CardName, CardText } from './cards';
import { ColorDots, ManaCost } from './components';
import { deckText, storage, type SavedTournament } from './storage';

interface PodSummary {
  seed: number;
  champion: string;
  strategy: string;
  archetype: string;
  pair: string;
}


/** The "AI pods" tab: precomputed all-AI pods, or a shared result with ?t=<id>. */
export function Tournament({ set }: { set: SetData }) {
  const shared = new URLSearchParams(location.search).get('t');
  const [index, setIndex] = useState<PodSummary[] | null>(null);
  const [seed, setSeed] = useState<number | null>(null);
  const [pod, setPod] = useState<PodResult | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (shared) {
      if (!/^[0-9a-f]{32}$/.test(shared)) return setFailed(true);
      fetch(`results/${shared}.json`)
        .then((r) => (r.ok ? r.json() : Promise.reject()))
        .then((s: StoredPod) => setPod(loadPod(s)))
        .catch(() => setFailed(true));
      return;
    }
    fetch('data/pods/index.json')
      .then((r) => r.json())
      .then((list: PodSummary[]) => {
        setIndex(list);
        if (list.length) setSeed(list[list.length - 1].seed);
      })
      .catch(() => setIndex([]));
  }, []);

  useEffect(() => {
    if (seed === null) return;
    setPod(null);
    fetch(`data/pods/pod-${seed}.json`)
      .then((r) => r.json())
      .then((s: StoredPod) => setPod(loadPod(s)));
  }, [seed]);

  if (shared) {
    if (failed) return <p class="empty">That tournament isn't here. Results are kept for 90 days.</p>;
    return pod ? <div class="tourney"><PodView set={set} pod={pod} /></div> : <p class="empty">Loading tournament…</p>;
  }
  if (index === null) return <p class="empty">Loading tournaments…</p>;
  if (index.length === 0) return <p class="empty">No simulated pods yet.</p>;
  return (
    <div class="tourney">
      <YourDecks />
      <div class="pick-header">
        <div>
          <h2>AI pods</h2>
          <p class="muted">Eight AI drafters draft the same packs and play a bracket in Forge.</p>
        </div>
        <label class="pod-select">
          <span class="muted">Pod</span>
          <select value={seed ?? ''} onChange={(e) => setSeed(Number((e.target as HTMLSelectElement).value))}>
            {index.map((p) => (
              <option key={p.seed} value={p.seed}>
                #{p.seed}: {p.champion} won with {p.archetype}
              </option>
            ))}
          </select>
        </label>
      </div>
      {pod ? <PodView set={set} pod={pod} /> : <p class="empty">Loading pod…</p>}
    </div>
  );
}

/** Decks you played, saved in this browser. */
function YourDecks() {
  const [decks, setDecks] = useState<SavedTournament[]>(() => storage.decks());
  const [copied, setCopied] = useState<string | null>(null);
  if (!decks.length) return null;
  const copy = async (d: SavedTournament) => {
    try {
      await navigator.clipboard.writeText(deckText(d.cards));
      setCopied(d.id);
      setTimeout(() => setCopied(null), 1500);
    } catch {
      setCopied(null);
    }
  };
  return (
    <section class="panel your-decks">
      <h3>Your decks</h3>
      <p class="hint">Decks you took into a tournament, saved in this browser. Results stay viewable for 90 days.</p>
      <ul class="saved-decks">
        {decks.map((d) => (
          <li key={d.id}>
            <span class="muted">{new Date(d.date).toLocaleDateString()}</span>
            <span>
              <ColorDots colors={d.pair} /> <strong>{d.archetype}</strong> <span class="muted">as {d.name}</span>
            </span>
            <span class={d.finish === 'Champion' ? 'good' : 'muted'}>
              {d.finish === 'Champion' ? '🏆 ' : ''}
              {d.finish} · {d.record}
            </span>
            <span class="saved-actions">
              <a class="ghost small button-link" href={`?mode=tournament&t=${d.id}`}>
                View
              </a>
              <button type="button" class="ghost small" onClick={() => copy(d)}>
                {copied === d.id ? 'Copied' : 'Copy list'}
              </button>
              <button
                type="button"
                class="ghost small"
                title="Remove from this list"
                onClick={() => {
                  storage.removeDeck(d.id);
                  setDecks(storage.decks());
                }}
              >
                ✕
              </button>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

const ROUND_SHORT: Record<string, string> = { Quarterfinals: 'Quarterfinal', Semifinals: 'Semifinal', Final: 'Final' };

/** Where a seat ended up. */
export function finish(pod: PodResult, seat: number): string {
  if (pod.champion === seat) return 'Champion';
  for (let r = pod.rounds.length - 1; r >= 0; r--) {
    if (pod.rounds[r].games.some((g) => (g.a === seat || g.b === seat) && g.winner !== seat)) {
      return r === 2 ? 'Finalist' : `Out in the ${pod.rounds[r].name.toLowerCase()}`;
    }
  }
  return '';
}

const lifeOf = (g: PlayedGame, seat: number) => Math.max(0, seat === g.a ? g.finalLife.a : g.finalLife.b);

/** A whole pod: your result, the bracket, every match (expandable to play-by-play) and every deck. */
export function PodView({ set, pod }: { set: SetData; pod: PodResult }) {
  const [open, setOpen] = useState<string | null>(null);
  const games = pod.rounds.flatMap((r) => r.games.map((g) => ({ round: r.name, game: g })));
  const show = (id: string) => {
    setOpen(id);
    requestAnimationFrame(() => document.getElementById(`game-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };
  return (
    <>
      {pod.human !== undefined && <HumanSummary pod={pod} seat={pod.human} onShow={show} />}
      <Bracket pod={pod} selected={open} onSelect={show} />

      <section class="panel results">
        <h3>All results</h3>
        {games.map(({ round, game }) => {
          const w = pod.players[game.winner];
          const l = pod.players[game.winner === game.a ? game.b : game.a];
          const isOpen = open === game.id;
          return (
            <div key={game.id} id={`game-${game.id}`} class={`result-row ${isOpen ? 'open' : ''}`}>
              <button type="button" class="result-head" onClick={() => setOpen(isOpen ? null : game.id)} aria-expanded={isOpen}>
                <span class="round-tag">{ROUND_SHORT[round] ?? round}</span>
                <span class="result-text">
                  <ColorDots colors={w.pair} /> <strong class={w.human ? 'you' : ''}>{w.name}</strong> beat{' '}
                  <ColorDots colors={l.pair} /> <span class={l.human ? 'you' : ''}>{l.name}</span>
                </span>
                <span class="muted result-meta">
                  {game.decided ? `${lifeOf(game, game.winner)} life left` : 'no result after 3 tries, awarded'} · {game.turns.length} turns ·{' '}
                  {game.onPlay} on the play
                </span>
                <span class="chev">{isOpen ? '▾' : '▸'}</span>
              </button>
              {isOpen && <GameView set={set} pod={pod} game={game} round={round} />}
            </div>
          );
        })}
      </section>

      <section class="panel">
        <h3>Players and decklists</h3>
        <div class="decks-grid">
          {pod.seeds.map((s, rank) => (
            <PlayerDeck key={s} set={set} pod={pod} player={pod.players[s]} rank={rank + 1} />
          ))}
        </div>
      </section>
      <p class="muted small-print">Games played by {pod.engine}.</p>
    </>
  );
}

function HumanSummary({ pod, seat, onShow }: { pod: PodResult; seat: number; onShow: (id: string) => void }) {
  const me = pod.players[seat];
  const mine = pod.rounds.flatMap((r) => r.games.filter((g) => g.a === seat || g.b === seat).map((g) => ({ round: r.name, g })));
  const wins = mine.filter(({ g }) => g.winner === seat).length;
  const result = finish(pod, seat);
  const headline =
    result === 'Champion'
      ? 'You won the pod!'
      : result === 'Finalist'
        ? 'You reached the final.'
        : result.includes('semifinals')
          ? 'You reached the semifinals.'
          : 'You went out in the quarterfinals.';
  return (
    <section class={`panel you-summary ${result === 'Champion' ? 'champion' : ''}`}>
      <div class="you-head">
        <div>
          <h3>{headline}</h3>
          <p class="hint">
            <ColorDots colors={me.pair} /> {me.archetype} · seeded {pod.seeds.indexOf(seat) + 1} of 8 · record {wins}–{mine.length - wins}
          </p>
        </div>
        <span class="you-badge">{result === 'Champion' ? '🏆' : `${wins}–${mine.length - wins}`}</span>
      </div>
      <ul class="you-games">
        {mine.map(({ round, g }) => {
          const opp = pod.players[g.a === seat ? g.b : g.a];
          const won = g.winner === seat;
          return (
            <li key={g.id}>
              <span class={`wl ${won ? 'w' : 'l'}`}>{won ? 'W' : 'L'}</span>
              <span>
                {ROUND_SHORT[round]} vs <strong>{opp.name}</strong> <ColorDots colors={opp.pair} />
              </span>
              <span class="muted">
                {lifeOf(g, seat)}–{lifeOf(g, opp.seat)} life, {g.turns.length} turns
              </span>
              <button type="button" class="ghost small" onClick={() => onShow(g.id)}>
                Watch
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Bracket({ pod, selected, onSelect }: { pod: PodResult; selected: string | null; onSelect: (id: string) => void }) {
  const champ = pod.players[pod.champion];
  return (
    <div class="bracket">
      {pod.rounds.map((round) => (
        <div class="bracket-round" key={round.name}>
          <h4>{round.name}</h4>
          <div class="bracket-games">
            {round.games.map((g) => (
              <button type="button" key={g.id} class={`match ${selected === g.id ? 'active' : ''}`} onClick={() => onSelect(g.id)}>
                {(pod.human === g.b ? [g.b, g.a] : [g.a, g.b]).map((s) => {
                  const p = pod.players[s];
                  return (
                    <span key={s} class={`match-row ${g.winner === s ? 'won' : 'lost'} ${p.human ? 'you' : ''}`}>
                      <ColorDots colors={p.pair} />
                      <span class="player-name">{p.name}</span>
                      <span class="life">{lifeOf(g, s)}</span>
                    </span>
                  );
                })}
              </button>
            ))}
          </div>
        </div>
      ))}
      <div class="bracket-round champion">
        <h4>Champion</h4>
        <div class="bracket-games">
          <div class={`champ ${champ.human ? 'you' : ''}`}>
            <span class="trophy">🏆</span>
            <ColorDots colors={champ.pair} />
            <strong>{champ.name}</strong>
          </div>
        </div>
      </div>
    </div>
  );
}

function PlayerDeck({ set, pod, player, rank }: { set: SetData; pod: PodResult; player: PodPlayer; rank: number }) {
  const rows = Object.entries(player.cards)
    .map(([name, n]) => ({ name, n, card: set.byName.get(name) }))
    .sort((a, b) => {
      const la = isBasic(a.name) ? 2 : a.card?.role === 'land' ? 1 : 0;
      const lb = isBasic(b.name) ? 2 : b.card?.role === 'land' ? 1 : 0;
      return la - lb || (a.card?.cmc ?? 0) - (b.card?.cmc ?? 0) || a.name.localeCompare(b.name);
    });
  const total = rows.reduce((s, r) => s + r.n, 0);
  return (
    <div class={`deck-card ${player.human ? 'you' : ''}`}>
      <div class="deck-head">
        <span class="seed">{rank}</span>
        <div>
          <strong>{player.name}</strong>
          <small class="muted">
            <ColorDots colors={player.pair} /> {player.archetype}
          </small>
        </div>
        <span class="result">{finish(pod, player.seat)}</span>
      </div>
      <ul class="decklist compact">
        {rows.map((r) => (
          <li key={r.name}>
            <span class="count">{r.n}</span>
            <CardName name={r.name}>
              <span class="pool-name">{r.name}</span>
            </CardName>
            {r.card && !isBasic(r.name) && <ManaCost cost={r.card.cost} />}
          </li>
        ))}
      </ul>
      <p class="muted deck-foot">{total} cards</p>
    </div>
  );
}

const KIND_LABEL: Record<string, string> = {
  land: 'Land',
  'add-to-stack': 'Cast',
  'resolve-stack': 'Effect',
  combat: 'Combat',
  damage: 'Damage',
  'zone-change': 'Dies',
  'game-outcome': 'Result',
  mulligan: 'Mulligan',
};

type Side = 'a' | 'b';

function GameView({ set, pod, game, round }: { set: SetData; pod: PodResult; game: PlayedGame; round: string }) {
  // In your matches you are always on the left, whichever side Forge had you on.
  const [L, R]: [Side, Side] = pod.human !== undefined && game.b === pod.human ? ['b', 'a'] : ['a', 'b'];
  const left = pod.players[game[L]];
  const right = pod.players[game[R]];
  const [showHands, setShowHands] = useState(true);
  const [showBoards, setShowBoards] = useState(true);
  const [upTo, setUpTo] = useState(game.turns.length);
  const finished = upTo >= game.turns.length;
  const shown = game.turns.slice(0, upTo);
  const life = finished ? game.finalLife : shown.length ? shown[shown.length - 1].life : { a: 20, b: 20 };
  const chart = useMemo(() => lifeChart(game), [game]);
  const list = useRef<HTMLOListElement>(null);
  // Follow the latest turn while stepping through the game.
  useEffect(() => {
    if (list.current && !finished) list.current.scrollTop = list.current.scrollHeight;
  }, [upTo]);
  return (
    <div class="game">
      <div class="game-head">
        <p class="hint">
          {ROUND_SHORT[round] ?? round} · {game.onPlay} on the play · {game.turns.length} turns · {pod.players[game.winner].name} wins
        </p>
        <div class="scoreboard">
          <span class={game.winner === left.seat && finished ? 'won' : ''}>
            <ColorDots colors={left.pair} /> {left.name} {Math.max(life[L], 0)}
          </span>
          <span class="muted">life</span>
          <span class={game.winner === right.seat && finished ? 'won' : ''}>
            {Math.max(life[R], 0)} {right.name} <ColorDots colors={right.pair} />
          </span>
        </div>
      </div>
      <svg class="life-chart" viewBox={`0 0 ${chart.w} ${chart.h}`} preserveAspectRatio="none" aria-label="Life totals by turn">
        <path d={chart[L]} class="line-a" />
        <path d={chart[R]} class="line-b" />
        <line x1={chart.x(upTo)} x2={chart.x(upTo)} y1="0" y2={chart.h} class="cursor" />
      </svg>
      <div class="legend">
        <span class="key-a">{left.name}</span>
        <span class="key-b">{right.name}</span>
        {game.turns.some((t) => t.boards) && (
          <label class="hands-toggle">
            <input type="checkbox" checked={showBoards} onChange={() => setShowBoards((v) => !v)} /> Boards
          </label>
        )}
        {game.turns.some((t) => t.hands) && (
          <label class="hands-toggle toggle-2">
            <input type="checkbox" checked={showHands} onChange={() => setShowHands((v) => !v)} /> Hands
          </label>
        )}
      </div>
      <div class="stepper">
        <button type="button" class="ghost small" onClick={() => setUpTo(1)}>
          ⏮<span class="hide-phone"> Start</span>
        </button>
        <button type="button" class="ghost small" onClick={() => setUpTo((t) => Math.max(1, t - 1))}>
          ◀<span class="hide-phone"> Turn</span>
        </button>
        <input
          type="range"
          min={1}
          max={game.turns.length}
          value={upTo}
          onInput={(e) => setUpTo(Number((e.target as HTMLInputElement).value))}
        />
        <button type="button" class="ghost small" onClick={() => setUpTo((t) => Math.min(game.turns.length, t + 1))}>
          <span class="hide-phone">Turn </span>▶
        </button>
        <button type="button" class="ghost small" onClick={() => setUpTo(game.turns.length)}>
          <span class="hide-phone">End </span>⏭
        </button>
      </div>
      <ol class="transcript" ref={list}>
        {game.pregame.map((e, i) => (
          <li key={`p${i}`} class="event pre">
            {e.text}
          </li>
        ))}
        {shown.map((t) => (
          <li key={t.turn} class={`turn ${t.player === left.name ? 'side-a' : 'side-b'}`}>
            <div class="turn-head">
              <strong>Turn {t.round}</strong> <span>{t.player}</span>
              <span class="muted turn-life" title={`${left.name} – ${right.name}`}>
                {Math.max(t.life[L], 0)} – {Math.max(t.life[R], 0)}
              </span>
            </div>
            {showBoards && t.boards?.start && <BoardView label="Start of turn" board={t.boards.start} sides={[L, R]} pod={pod} game={game} />}
            {showHands && t.hands && (
              <div class="hands">
                <span class="board-label">Hands after the draw</span>
                {([L, R] as Side[]).map((side) => (
                  <div key={side} class={`hand ${side === L ? 'hand-a' : 'hand-b'}`}>
                    <span class="hand-who">
                      {pod.players[game[side]].name} <span class="muted">({t.hands![side].length})</span>
                    </span>
                    <span class="hand-cards">
                      {t.hands![side].length === 0 ? (
                        <span class="muted">empty</span>
                      ) : (
                        t.hands![side].map((c, i) => (
                          <CardName key={i} name={c}>
                            <span class="hand-card">{c}</span>
                          </CardName>
                        ))
                      )}
                    </span>
                  </div>
                ))}
              </div>
            )}
            {t.events.length === 0 ? (
              <p class="muted event">No plays.</p>
            ) : (
              <ul>
                {t.events.map((e, i) => (
                  <li key={i} class={`event ev-${e.kind}`}>
                    <span class="ev-kind">{KIND_LABEL[e.kind] ?? e.kind}</span>
                    <span class="ev-text">
                      <CardText set={set} text={e.text} />
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {showBoards && t.boards?.end && <BoardView label="End of turn" board={t.boards.end} sides={[L, R]} pod={pod} game={game} />}
          </li>
        ))}
      </ol>
    </div>
  );
}

function BoardView({
  label,
  board,
  sides,
  pod,
  game,
}: {
  label: string;
  board: { a: BoardCard[]; b: BoardCard[] };
  sides: Side[];
  pod: PodResult;
  game: PlayedGame;
}) {
  return (
    <div class="hands board">
      <span class="board-label">{label}</span>
      {sides.map((side) => (
        <div key={side} class={`hand ${side === sides[0] ? 'hand-a' : 'hand-b'}`}>
          <span class="hand-who">{pod.players[game[side]].name}</span>
          <span class="hand-cards">
            {(board[side] ?? []).length === 0 ? (
              <span class="muted">nothing</span>
            ) : (
              board[side].map((c, i) => (
                <CardName key={i} name={c.n}>
                  <span class={`hand-card perm ${c.t ? 'tapped' : ''} ${c.tok ? 'token' : ''}`} title={c.t ? 'tapped' : undefined}>
                    {c.x > 1 && <b>{c.x}× </b>}
                    {c.n}
                    {c.pt && <span class="pt"> {c.pt}</span>}
                    {c.c && <span class="ctr"> ({c.c})</span>}
                    {c.t && <span class="tap-mark"> ↷</span>}
                  </span>
                </CardName>
              ))
            )}
          </span>
        </div>
      ))}
    </div>
  );
}

function lifeChart(game: PlayedGame) {
  const w = 600;
  const h = 90;
  const points = [{ a: 20, b: 20 }, ...game.turns.map((t) => t.life)];
  points[points.length - 1] = game.finalLife;
  const top = Math.max(20, ...points.map((p) => Math.max(p.a, p.b)));
  const x = (i: number) => (i / Math.max(1, points.length - 1)) * w;
  const y = (v: number) => h - (Math.max(0, v) / top) * (h - 6) - 3;
  const path = (k: 'a' | 'b') => points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p[k]).toFixed(1)}`).join(' ');
  return { w, h, a: path('a'), b: path('b'), x };
}
