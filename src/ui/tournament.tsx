import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { SetData } from '../advisor/data';
import { ColorDots, ManaCost } from './components';

interface PodPlayer {
  seat: number;
  strategy: string;
  label: string;
  pair: string;
  archetype: string;
  rating: number;
  picks: string[];
  cards: Record<string, number>;
  sideboard: string[];
}

interface Turn {
  turn: number;
  round: number;
  player: string;
  events: { kind: string; text: string }[];
  life: { a: number; b: number };
}

interface Game {
  id: string;
  a: number;
  b: number;
  winner: number;
  onPlay: string;
  pregame: { kind: string; text: string }[];
  turns: Turn[];
  finalLife: { a: number; b: number };
}

interface Pod {
  seed: number;
  set: string;
  players: PodPlayer[];
  seeds: number[];
  rounds: { name: string; games: Game[] }[];
  champion: number;
  engine: string;
}

interface PodSummary {
  seed: number;
  champion: string;
  strategy: string;
  archetype: string;
  pair: string;
}

export function Tournament({ set }: { set: SetData }) {
  const [index, setIndex] = useState<PodSummary[] | null>(null);
  const [seed, setSeed] = useState<number | null>(null);
  const [pod, setPod] = useState<Pod | null>(null);
  const [game, setGame] = useState<string | null>(null);
  const [deck, setDeck] = useState<number | null>(null);

  useEffect(() => {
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
      .then((p: Pod) => {
        setPod(p);
        setGame(p.rounds[2].games[0].id);
        setDeck(p.champion);
      });
  }, [seed]);

  if (index === null) return <p class="empty">Loading tournaments…</p>;
  if (index.length === 0) return <p class="empty">No simulated pods yet.</p>;

  const selected = pod?.rounds.flatMap((r) => r.games).find((g) => g.id === game) ?? null;
  return (
    <div class="tourney">
      <div class="pick-header">
        <div>
          <h2>Pod tournament</h2>
          <p class="muted">
            Eight AI drafters draft the same packs, build decks, and play a single-elimination bracket. Every game is a real game of
            Magic, played in Forge with the same AI on both sides, so the deck is the only difference.
          </p>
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
      <StrategyTally index={index} />
      {!pod && <p class="empty">Loading pod…</p>}
      {pod && (
        <>
          <Bracket pod={pod} selected={game} onSelect={(id) => setGame(id)} />
          <div class="tourney-grid">
            <section class="panel">
              <h3>Players</h3>
              <p class="hint">Seeded by the advisor's estimate of deck strength. Click one to see the deck.</p>
              <ul class="players">
                {pod.seeds.map((s, rank) => {
                  const p = pod.players[s];
                  return (
                    <li key={s}>
                      <button type="button" class={`player ${deck === s ? 'active' : ''}`} onClick={() => setDeck(s)}>
                        <span class="seed">{rank + 1}</span>
                        <ColorDots colors={p.pair} />
                        <span class="player-name">
                          {p.label}
                          <small class="muted">
                            {p.archetype} · rating {p.rating >= 0 ? '+' : ''}
                            {p.rating}
                          </small>
                        </span>
                        <span class="result">{resultOf(pod, s)}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
              {deck !== null && <Decklist set={set} player={pod.players[deck]} />}
            </section>
            {selected && <GameView pod={pod} game={selected} />}
          </div>
        </>
      )}
    </div>
  );
}

function resultOf(pod: Pod, seat: number): string {
  if (pod.champion === seat) return '🏆 Champion';
  const names = ['Quarterfinals', 'Semifinals', 'Final'];
  for (let r = pod.rounds.length - 1; r >= 0; r--) {
    if (pod.rounds[r].games.some((g) => (g.a === seat || g.b === seat) && g.winner !== seat)) {
      return r === 2 ? 'Finalist' : `Out in ${names[r].toLowerCase()}`;
    }
  }
  return '';
}

function StrategyTally({ index }: { index: PodSummary[] }) {
  const counts = new Map<string, number>();
  for (const p of index) counts.set(p.strategy, (counts.get(p.strategy) ?? 0) + 1);
  const labels: Record<string, string> = {
    advisor: 'Contextual advisor',
    'pick-order': 'Pick order (ATA)',
    'win-rate': 'Win rate only',
    bot: 'Bot',
  };
  return (
    <p class="note">
      Titles across {index.length} simulated pod{index.length === 1 ? '' : 's'}:{' '}
      {[...counts.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([s, n]) => `${labels[s] ?? s} ${n}`)
        .join(' · ')}
      . Each pod seats two drafters of each strategy.
    </p>
  );
}

function Bracket({ pod, selected, onSelect }: { pod: Pod; selected: string | null; onSelect: (id: string) => void }) {
  return (
    <div class="bracket">
      {pod.rounds.map((round) => (
        <div class="bracket-round" key={round.name}>
          <h4>{round.name}</h4>
          <div class="bracket-games">
          {round.games.map((g) => (
            <button type="button" key={g.id} class={`match ${selected === g.id ? 'active' : ''}`} onClick={() => onSelect(g.id)}>
              {[g.a, g.b].map((s) => {
                const p = pod.players[s];
                return (
                  <span key={s} class={`match-row ${g.winner === s ? 'won' : 'lost'}`}>
                    <ColorDots colors={p.pair} />
                    <span class="player-name">{p.label}</span>
                    <span class="life">{Math.max(0, s === g.a ? g.finalLife.a : g.finalLife.b)}</span>
                  </span>
                );
              })}
              <small class="muted">{g.turns.length} turns · view game</small>
            </button>
          ))}
          </div>
        </div>
      ))}
      <div class="bracket-round champion">
        <h4>Champion</h4>
        <div class="bracket-games">
        <div class="champ">
          <span class="trophy">🏆</span>
          <ColorDots colors={pod.players[pod.champion].pair} />
          <strong>{pod.players[pod.champion].label}</strong>
          <span class="muted">{pod.players[pod.champion].archetype}</span>
        </div>
        </div>
      </div>
    </div>
  );
}

function Decklist({ set, player }: { set: SetData; player: PodPlayer }) {
  const rows = Object.entries(player.cards)
    .map(([name, n]) => ({ name, n, card: set.byName.get(name) }))
    .sort((a, b) => {
      const la = a.card?.role === 'land' || !a.card ? 1 : 0;
      const lb = b.card?.role === 'land' || !b.card ? 1 : 0;
      return la - lb || (a.card?.cmc ?? 0) - (b.card?.cmc ?? 0) || a.name.localeCompare(b.name);
    });
  return (
    <div class="decklist-box">
      <h4>
        {player.label}: {player.archetype}
      </h4>
      <ul class="decklist">
        {rows.map((r) => (
          <li key={r.name}>
            <span class="count">{r.n}</span>
            <span class="pool-name" title={r.card ? `${r.card.type}\n${r.card.text}` : ''}>
              {r.name}
            </span>
            {r.card && <ManaCost cost={r.card.cost} />}
          </li>
        ))}
      </ul>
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

function GameView({ pod, game }: { pod: Pod; game: Game }) {
  const a = pod.players[game.a];
  const b = pod.players[game.b];
  const [upTo, setUpTo] = useState(game.turns.length);
  useEffect(() => setUpTo(game.turns.length), [game.id]);
  const round = pod.rounds.find((r) => r.games.includes(game))!;
  const shown = game.turns.slice(0, upTo);
  const life = shown.length ? shown[shown.length - 1].life : { a: 20, b: 20 };
  const finished = upTo >= game.turns.length;
  const shownLife = finished ? game.finalLife : life;
  const chart = useMemo(() => lifeChart(game), [game]);
  const list = useRef<HTMLOListElement>(null);
  // Follow the latest turn while stepping through the game.
  useEffect(() => {
    if (list.current && upTo < game.turns.length) list.current.scrollTop = list.current.scrollHeight;
  }, [upTo, game.id]);
  return (
    <section class="panel game">
      <div class="game-head">
        <div>
          <h3>
            {round.name}: {a.label} vs {b.label}
          </h3>
          <p class="hint">
            {game.onPlay} on the play · {game.turns.length} turns · winner {pod.players[game.winner].label}
          </p>
        </div>
        <div class="scoreboard">
          <span class={game.winner === game.a && finished ? 'won' : ''}>
            <ColorDots colors={a.pair} /> {Math.max(shownLife.a, 0)}
          </span>
          <span class="muted">life</span>
          <span class={game.winner === game.b && finished ? 'won' : ''}>
            {Math.max(shownLife.b, 0)} <ColorDots colors={b.pair} />
          </span>
        </div>
      </div>
      <svg class="life-chart" viewBox={`0 0 ${chart.w} ${chart.h}`} preserveAspectRatio="none" aria-label="Life totals by turn">
        <path d={chart.a} class="line-a" />
        <path d={chart.b} class="line-b" />
        <line x1={chart.x(upTo)} x2={chart.x(upTo)} y1="0" y2={chart.h} class="cursor" />
      </svg>
      <div class="legend">
        <span class="key-a">{a.label}</span>
        <span class="key-b">{b.label}</span>
      </div>
      <div class="stepper">
        <button type="button" class="ghost small" onClick={() => setUpTo(1)}>
          ⏮ Start
        </button>
        <button type="button" class="ghost small" onClick={() => setUpTo((t) => Math.max(1, t - 1))}>
          ◀ Turn
        </button>
        <input
          type="range"
          min={1}
          max={game.turns.length}
          value={upTo}
          onInput={(e) => setUpTo(Number((e.target as HTMLInputElement).value))}
        />
        <button type="button" class="ghost small" onClick={() => setUpTo((t) => Math.min(game.turns.length, t + 1))}>
          Turn ▶
        </button>
        <button type="button" class="ghost small" onClick={() => setUpTo(game.turns.length)}>
          End ⏭
        </button>
      </div>
      <ol class="transcript" ref={list}>
        {game.pregame.map((e, i) => (
          <li key={`p${i}`} class="event pre">
            {e.text}
          </li>
        ))}
        {shown.map((t) => (
          <li key={t.turn} class={`turn ${t.player === a.label ? 'side-a' : 'side-b'}`}>
            <div class="turn-head">
              <strong>Turn {t.round}</strong> <span>{t.player}</span>
              <span class="muted turn-life">
                {Math.max(t.life.a, 0)} – {Math.max(t.life.b, 0)}
              </span>
            </div>
            {t.events.length === 0 ? (
              <p class="muted event">No plays.</p>
            ) : (
              <ul>
                {t.events.map((e, i) => (
                  <li key={i} class={`event ev-${e.kind}`}>
                    <span class="ev-kind">{KIND_LABEL[e.kind] ?? e.kind}</span>
                    <span class="ev-text">{e.text}</span>
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}

function lifeChart(game: Game) {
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
