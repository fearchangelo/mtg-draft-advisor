import { useState } from 'preact/hooks';
import { colorName, type Advice, type Candidate, type PickRecord } from '../advisor/advisor';
import { COLORS, PAIR_NAMES, type Card, type Color, type SetData } from '../advisor/data';
import type { Explanation } from './api';

export const pts = (x: number) => `${x >= 0 ? '+' : '−'}${Math.abs(x).toFixed(1)}`;

export function Pip({ symbol }: { symbol: string }) {
  const color = /^[WUBRG]$/.test(symbol) ? symbol : 'C';
  return <span class={`pip pip-${color}`}>{color === 'C' ? symbol : ''}</span>;
}

export function ManaCost({ cost }: { cost: string }) {
  const symbols = [...cost.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);
  return (
    <span class="mana">
      {symbols.map((s, i) => (
        <Pip key={i} symbol={s} />
      ))}
    </span>
  );
}

export function ColorDots({ colors }: { colors: Color[] | string }) {
  const list = typeof colors === 'string' ? [...colors] : colors;
  return (
    <span class="mana">
      {list.map((c) => (
        <Pip key={c} symbol={c} />
      ))}
    </span>
  );
}

function CardImage({ card }: { card: Card }) {
  return card.img ? (
    <img src={card.img} alt={card.name} loading="lazy" decoding="async" />
  ) : (
    <div class="card-text-fallback">
      <strong>{card.name}</strong>
      <ManaCost cost={card.cost} />
      <em>{card.type}</em>
    </div>
  );
}

export function CandidateTile({
  c,
  rank,
  onPick,
  picked,
}: {
  c: Candidate;
  rank: number;
  onPick?: (id: number) => void;
  picked?: boolean;
}) {
  const card = c.card;
  return (
    <button
      type="button"
      class={`tile ${rank === 0 ? 'tile-top' : ''} ${picked ? 'tile-picked' : ''}`}
      onClick={() => onPick?.(card.id)}
      title={card.name}
    >
      <div class="tile-img">
        <CardImage card={card} />
        <span class="rank" title={`Advisor's rank ${rank + 1} of this pack`}>{rank === 0 ? '★ Suggested' : rank + 1}</span>
        {c.wheelChance > 0.5 && <span class="badge badge-wheel">likely wheels</span>}
      </div>
      <div class="tile-meta">
        <div class="score-bar">
          <span style={{ width: `${Math.min(100, Math.max(4, c.score * 14))}%` }} />
        </div>
        <div class="tile-line">
          <span class="score">{c.score.toFixed(1)}</span>
          <span class="muted">{pts(card.power)} raw</span>
          {c.bestPair && <span class="pair-tag">{c.bestPair}</span>}
        </div>
        <ul class="reasons">
          {c.reasons.slice(0, rank === 0 ? 4 : 2).map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
      </div>
    </button>
  );
}

const RARITY_ORDER: Record<string, number> = { mythic: 0, rare: 1, uncommon: 2, common: 3 };
const COLOR_ORDER = 'WUBRG';

/** Pack order as a draft client shows it: rarity, then color (mono WUBRG, multicolor, colorless, lands), then cost. */
function packOrder(card: Candidate['card']): [number, number, number] {
  const basic = /Basic Land/.test(card.type);
  const rarity = basic ? 4 : (RARITY_ORDER[card.rarity] ?? 3);
  const color =
    card.role === 'land' ? 7 : card.colorList.length === 1 ? COLOR_ORDER.indexOf(card.colorList[0]) : card.colorList.length > 1 ? 5 : 6;
  return [rarity, color, card.cmc];
}

/** The pack in its usual order, with the advisor's top pick highlighted where it sits. */
export function PackGrid({
  advice,
  onPick,
}: {
  advice: Advice;
  onPick?: (id: number) => void;
}) {
  const ranked = advice.candidates.map((c, rank) => ({ c, rank, key: packOrder(c.card) }));
  ranked.sort((a, b) => a.key[0] - b.key[0] || a.key[1] - b.key[1] || a.key[2] - b.key[2] || a.c.card.name.localeCompare(b.c.card.name));
  return (
    <div class="grid">
      {ranked.map(({ c, rank }) => (
        <CandidateTile key={c.card.id} c={c} rank={rank} onPick={onPick} />
      ))}
    </div>
  );
}

function Bar({ value, max, tone }: { value: number; max: number; tone: string }) {
  const w = Math.max(0, Math.min(100, (Math.abs(value) / max) * 100));
  return (
    <span class={`bar bar-${tone}`}>
      <span style={{ width: `${w}%` }} />
    </span>
  );
}

export function ReadPanel({ advice }: { advice: Advice }) {
  const maxCommit = Math.max(8, ...advice.colors.map((c) => c.commit));
  return (
    <section class="panel">
      <h3>Your read</h3>
      <p class="hint">Where this draft is heading, from your pool and from what has been passed to you.</p>
      <h4>Likely decks</h4>
      <ul class="rows">
        {advice.pairs.slice(0, 4).map((p) => (
          <li key={p.pair} class="row">
            <ColorDots colors={p.pair} />
            <span class="row-label">{PAIR_NAMES[p.pair]}</span>
            <Bar value={p.weight} max={1} tone="deck" />
            <span class="num">{Math.round(p.weight * 100)}%</span>
          </li>
        ))}
      </ul>
      <h4>Colors</h4>
      <ul class="rows">
        {advice.colors.map((c) => (
          <li key={c.color} class="row row-color" title={c.evidence.map((e) => evidenceText(e)).join('\n')}>
            <Pip symbol={c.color} />
            <span class="row-label">{colorName(c.color)}</span>
            <Bar value={c.commit} max={maxCommit} tone="commit" />
            <span class={`signal ${c.open > 1 ? 'open' : c.open < -1 ? 'cut' : ''}`}>
              {c.open > 1 ? 'open' : c.open < -1 ? 'cut' : '—'}
            </span>
          </li>
        ))}
      </ul>
      <Evidence advice={advice} />
      <h4>Deck needs</h4>
      <ul class="needs">
        <Need label="Creatures" value={advice.needs.creatures} max={6} />
        <Need label="Removal" value={advice.needs.removal} max={3} />
        <Need label="Two-drops" value={advice.needs.twoDrops} max={3} />
      </ul>
    </section>
  );
}

function Need({ label, value, max }: { label: string; value: number; max: number }) {
  const state = value < 0.5 ? 'on track' : value < max / 2 ? 'a little short' : 'short';
  return (
    <li class={`need need-${state.replace(/ /g, '-')}`}>
      <span>{label}</span>
      <span>{state}</span>
    </li>
  );
}

function evidenceText(e: Advice['colors'][number]['evidence'][number]): string {
  if (e.kind === 'late') return `${e.card.name}: pick ${e.pick + 1} of pack ${e.pack + 1}, usually gone by ${e.card.takenAt.toFixed(1)}`;
  if (e.kind === 'wheel') return `${e.card.name} wheeled in pack ${e.pack + 1}`;
  return `${e.card.name} was taken before pack ${e.pack + 1} came back`;
}

function Evidence({ advice }: { advice: Advice }) {
  const items = advice.colors
    .flatMap((c) => c.evidence.filter((e) => e.kind !== 'taken').map((e) => ({ ...e, color: c.color })))
    .sort((a, b) => b.points - a.points)
    .filter((e, i, all) => all.findIndex((x) => x.card.id === e.card.id) === i)
    .slice(0, 4);
  if (items.length === 0) return <p class="hint">No signals yet. They come from strong cards reaching you later than usual, and from what wheels.</p>;
  return (
    <ul class="evidence">
      {items.map((e) => (
        <li key={`${e.card.id}-${e.pack}-${e.pick}`}>
          <ColorDots colors={e.card.colorList} /> {evidenceText(e)}
        </li>
      ))}
    </ul>
  );
}

export function PoolPanel({ set, history }: { set: SetData; history: PickRecord[] }) {
  const pool = history.map((h) => set.cards[h.pick]);
  const curve = [0, 0, 0, 0, 0, 0, 0];
  for (const c of pool) if (c.role !== 'land') curve[Math.min(6, Math.max(0, c.cmc))] += 1;
  const peak = Math.max(1, ...curve);
  const groups: [string, Card[]][] = [
    ...COLORS.map((col) => [colorName(col), pool.filter((c) => c.colorList.length === 1 && c.colorList[0] === col)] as [string, Card[]]),
    ['Multicolor', pool.filter((c) => c.colorList.length > 1)],
    ['Colorless', pool.filter((c) => c.colorList.length === 0)],
  ];
  return (
    <section class="panel">
      <h3>
        Your pool <span class="muted">{pool.length}</span>
      </h3>
      <div class="curve" aria-label="Mana curve">
        {curve.map((n, i) => (
          <div key={i} class="curve-col">
            <span style={{ height: `${(n / peak) * 48}px` }} />
            <small>{i === 6 ? '6+' : i}</small>
          </div>
        ))}
      </div>
      {groups
        .filter(([, cards]) => cards.length > 0)
        .map(([label, cards]) => (
          <div key={label} class="pool-group">
            <h4>
              {label} <span class="muted">{cards.length}</span>
            </h4>
            <ul class="pool-list">
              {[...cards]
                .sort((a, b) => a.cmc - b.cmc || b.power - a.power)
                .map((c, i) => (
                  <li key={`${c.id}-${i}`} title={`${c.type}\n${c.text}`}>
                    <span class="pool-name">{c.name}</span>
                    <ManaCost cost={c.cost} />
                  </li>
                ))}
            </ul>
          </div>
        ))}
    </section>
  );
}

export function ExplainBox({ explanation, onAsk }: { explanation: Explanation | null; onAsk: () => void }) {
  return (
    <div class="explain">
      {explanation === null && (
        <button type="button" class="ghost" onClick={onAsk}>
          Why this pick? <span class="muted">Ask Claude</span>
        </button>
      )}
      {explanation?.state === 'loading' && <p class="muted">Claude is reading the position…</p>}
      {explanation?.state === 'ready' && (
        <div class="explain-text">
          {explanation.text.split(/\n\s*\n/).map((p, i) => (
            <p key={i}>{p}</p>
          ))}
          <small class="muted">Written by Claude from the advisor's numbers for this exact position.</small>
        </div>
      )}
      {explanation?.state === 'error' && <p class="muted">{explanation.message}</p>}
    </div>
  );
}

export function useToggle(initial = false): [boolean, () => void] {
  const [v, set] = useState(initial);
  return [v, () => set((x) => !x)];
}
