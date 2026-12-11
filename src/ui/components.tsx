import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { colorName, type Advice, type Candidate, type PickRecord } from '../advisor/advisor';
import { COLORS, PAIR_NAMES, type Card, type Color, type SetData } from '../advisor/data';
import type { Explanation } from './api';

export const pts = (x: number) => `${x >= 0 ? '+' : '−'}${Math.abs(x).toFixed(1)}`;

/** The official mana symbol, from Scryfall's symbol set ({W/U} is WU.svg, {2} is 2.svg). */
export function Pip({ symbol }: { symbol: string }) {
  const file = symbol.replace(/\//g, '').toUpperCase();
  return <img class="pip" src={`https://svgs.scryfall.io/card-symbols/${file}.svg`} alt={`{${symbol}}`} title={`{${symbol}}`} />;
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
        {rank === 0 && <span class="rank">★ Suggested</span>}
        {c.wheelChance > 0.5 && !/\bBasic\b/.test(card.type) && <span class="badge badge-wheel">likely wheels</span>}
      </div>
      <div class="tile-meta">
        <div class="score-bar">
          <span style={{ width: `${Math.min(100, Math.max(4, c.score * 14))}%` }} />
        </div>
        <ul class="reasons">
          {c.reasons.slice(0, rank === 0 ? 2 : 1).map((r) => (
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

const isPhone = () => typeof window !== 'undefined' && window.matchMedia('(max-width: 700px)').matches;

/** A panel that starts folded on phones, open elsewhere. */
export function Fold({ title, summary, children }: { title: string; summary?: ComponentChildren; children: ComponentChildren }) {
  const [open] = useState(() => !isPhone());
  return (
    <details class="panel fold" open={open}>
      <summary>
        <h3>{title}</h3>
        {summary && <span class="fold-summary muted">{summary}</span>}
      </summary>
      {children}
    </details>
  );
}

export function ReadPanel({ advice }: { advice: Advice }) {
  const top = advice.pairs.slice(0, 3);
  const signals = advice.colors.filter((c) => c.open > 1 || c.open < -1);
  const needs = [
    ['creatures', advice.needs.creatures, 6],
    ['removal', advice.needs.removal, 3],
    ['two-drops', advice.needs.twoDrops, 3],
  ].filter(([, v]) => (v as number) >= 0.5) as [string, number, number][];
  return (
    <Fold
      title="Where you're heading"
      summary={
        <>
          <ColorDots colors={top[0].pair} /> {PAIR_NAMES[top[0].pair]} {Math.round(top[0].weight * 100)}%
        </>
      }
    >
      <ul class="rows">
        {top.map((p) => (
          <li key={p.pair} class="row">
            <ColorDots colors={p.pair} />
            <span class="row-label">{PAIR_NAMES[p.pair]}</span>
            <Bar value={p.weight} max={1} tone="deck" />
            <span class="num">{Math.round(p.weight * 100)}%</span>
          </li>
        ))}
      </ul>
      {signals.length > 0 && (
        <p class="signals">
          {signals.map((c) => (
            <span key={c.color} class={`signal-chip ${c.open > 1 ? 'open' : 'cut'}`} title={c.evidence.map((e) => evidenceText(e)).join('\n')}>
              <Pip symbol={c.color} /> {colorName(c.color)} {c.open > 1 ? 'open' : 'cut'}
            </span>
          ))}
        </p>
      )}
      <Evidence advice={advice} />
      <p class="needs-line">
        {needs.length === 0 ? (
          <span class="need-on-track">Deck on track</span>
        ) : (
          <>
            Needs:{' '}
            {needs.map(([label, v, max], i) => (
              <span key={label} class={v < max / 2 ? 'need-a-little-short' : 'need-short'}>
                {i ? ', ' : ''}
                {label}
              </span>
            ))}
          </>
        )}
      </p>
    </Fold>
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
    .slice(0, 3);
  if (items.length === 0) return null;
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
    <Fold title="Your pool" summary={`${pool.length} cards`}>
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
                  <li key={`${c.id}-${i}`}>
                    <span class="pool-name card-ref" data-card={c.name}>
                      {c.name}
                    </span>
                    <ManaCost cost={c.cost} />
                  </li>
                ))}
            </ul>
          </div>
        ))}
    </Fold>
  );
}

export function ExplainBox({ explanation, onAsk }: { explanation: Explanation | null; onAsk: () => void }) {
  return (
    <div class="explain">
      {explanation === null && (
        <button type="button" class="ghost small" onClick={onAsk}>
          Why this suggestion?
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
