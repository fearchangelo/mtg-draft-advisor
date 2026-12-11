import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import type { SetData } from '../advisor/data';

/**
 * Hovering anything with a data-card attribute shows that card's image (Scryfall). One listener for the whole page,
 * so decklists and transcripts only need to mark names.
 */
export function CardPreview({ set }: { set: SetData }) {
  const [shown, setShown] = useState<{ img: string; name: string; x: number; y: number } | null>(null);
  const [tapped, setTapped] = useState<{ img: string; name: string } | null>(null);
  useEffect(() => {
    const touch = window.matchMedia('(hover: none)');
    const cardAt = (target: EventTarget | null) => {
      const name = (target as Element | null)?.closest?.('[data-card]')?.getAttribute('data-card');
      const card = name ? set.byName.get(name) : undefined;
      return card?.img ? card : undefined;
    };
    const move = (e: MouseEvent) => {
      if (touch.matches) return;
      const card = cardAt(e.target);
      setShown(card ? { img: card.img, name: card.name, x: e.clientX, y: e.clientY } : null);
    };
    // Phones can't hover: a tap on a card name shows the card until the next tap.
    const click = (e: MouseEvent) => {
      if (!touch.matches) return;
      const card = cardAt(e.target);
      setTapped(card ? { img: card.img, name: card.name } : null);
    };
    const leave = () => setShown(null);
    document.addEventListener('mousemove', move);
    document.addEventListener('click', click, true);
    document.addEventListener('scroll', leave, true);
    return () => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('click', click, true);
      document.removeEventListener('scroll', leave, true);
    };
  }, [set]);
  if (tapped) {
    return (
      <div class="card-overlay" onClick={() => setTapped(null)}>
        <img src={tapped.img} alt={tapped.name} />
      </div>
    );
  }
  if (!shown) return null;
  const w = 250;
  const h = 349;
  const left = shown.x + 18 + w > window.innerWidth ? shown.x - 18 - w : shown.x + 18;
  const top = Math.min(Math.max(8, shown.y - h / 2), window.innerHeight - h - 8);
  return <img class="card-preview" src={shown.img} alt={shown.name} style={{ left: `${left}px`, top: `${top}px`, width: `${w}px` }} />;
}

export function CardName({ name, children }: { name: string; children?: ComponentChildren }) {
  return (
    <span class="card-ref" data-card={name}>
      {children ?? name}
    </span>
  );
}

const patterns = new WeakMap<SetData, RegExp>();

/** Card names in a set, longest first so "Spock, Science Officer" wins over "Spock". */
function namePattern(set: SetData): RegExp {
  let re = patterns.get(set);
  if (!re) {
    const names = [...set.byName.keys()].filter((n) => n.length > 2).sort((a, b) => b.length - a.length);
    re = new RegExp(names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g');
    patterns.set(set, re);
  }
  return re;
}

/** Text with every card name in it hoverable. */
export function CardText({ set, text }: { set: SetData; text: string }) {
  const re = namePattern(set);
  const parts: ComponentChildren[] = [];
  let last = 0;
  re.lastIndex = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    parts.push(<CardName key={m.index} name={m[0]} />);
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts}</>;
}
