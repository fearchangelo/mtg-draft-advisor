import { useEffect, useState } from 'preact/hooks';
import { loadSet, type RawSet, type SetData } from '../advisor/data';
import { Live } from './live';
import { Practice } from './practice';
import { CardPreview } from './cards';
import { Tournament } from './tournament';

type Mode = 'practice' | 'live' | 'tournament' | 'about';

const initialMode = (): Mode => {
  const m = new URLSearchParams(location.search).get('mode');
  return m === 'live' || m === 'about' || m === 'tournament' ? m : 'practice';
};

export function App() {
  const [set, setSet] = useState<SetData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>(initialMode);

  useEffect(() => {
    fetch('data/TRK.json')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((raw: RawSet) => setSet(loadSet(raw)))
      .catch((e: Error) => setError(e.message));
  }, []);

  const go = (m: Mode) => {
    setMode(m);
    const url = new URL(location.href);
    if (m === 'practice') url.searchParams.delete('mode');
    else url.searchParams.set('mode', m);
    history.replaceState(null, '', url);
  };

  return (
    <>
      <header class="top">
        <div class="brand">
          <span class="logo" aria-hidden="true">
            ◆
          </span>
          <div>
            <h1>Draft Advisor</h1>
            <p class="muted">Contextual pick advice for Magic: The Gathering drafts</p>
          </div>
        </div>
        <nav>
          <button type="button" class={mode === 'practice' ? 'active' : ''} onClick={() => go('practice')}>
            <span class="hide-phone">Practice </span>
            <span class="cap-phone">draft</span>
          </button>
          <button type="button" class={mode === 'live' ? 'active' : ''} onClick={() => go('live')}>
            Live<span class="hide-phone"> helper</span>
          </button>
          <button type="button" class={mode === 'tournament' ? 'active' : ''} onClick={() => go('tournament')}>
            Tournaments
          </button>
          <button type="button" class={mode === 'about' ? 'active' : ''} onClick={() => go('about')}>
            <span class="hide-phone">How it works</span>
            <span class="show-phone">About</span>
          </button>
        </nav>
      </header>
      {error && <p class="empty">Couldn't load the card data ({error}).</p>}
      {!set && !error && <p class="empty">Loading {`card data`}…</p>}
      {set && mode === 'practice' && <Practice set={set} />}
      {set && mode === 'live' && <Live set={set} />}
      {set && mode === 'tournament' && <Tournament set={set} />}
      {set && mode === 'about' && <About set={set} />}
      {set && <CardPreview set={set} />}
      <footer>
        {set && (
          <p>
            {set.name} ({set.code}) · stats from {set.drafts.toLocaleString()} drafts and {set.games.toLocaleString()} games in{' '}
            <a href="https://www.17lands.com/public_datasets">17lands public data</a> (CC BY 4.0), built {set.built} · card images from{' '}
            <a href="https://scryfall.com">Scryfall</a>
          </p>
        )}
        <p>
          Unofficial Fan Content permitted under the Wizards of the Coast Fan Content Policy. Not approved or endorsed by Wizards. Portions of the
          materials used are property of Wizards of the Coast. ©Wizards of the Coast LLC.
        </p>
      </footer>
    </>
  );
}

function About({ set }: { set: SetData }) {
  return (
    <article class="about">
      <h2>How the advice works</h2>
      <p>
        A pick order tells you which card is best in a vacuum. Drafting is not done in a vacuum: the right pick depends on what you already have
        and on what your neighbours are letting through. The advisor scores every card in the pack against your draft so far.
      </p>
      <h3>1. Card quality inside each deck</h3>
      <p>
        From {set.games.toLocaleString()} games, each card gets a win rate when it was in hand, overall and separately inside each of the ten
        two-color decks. A card that is great in Golgari can be mediocre in Simic. Small samples are pulled toward average so a card seen in 40
        games can't top the list on luck.
      </p>
      <h3>2. Where your draft is heading</h3>
      <p>
        Your pool commits you to colors, and the cards passed to you show which colors are open: a strong card that is usually gone by pick 2
        arriving at pick 6 means the drafters upstream aren't taking that color. Cards that wheel (come back after a full lap) and cards that
        disappear say the same thing. Pack 2 passes the other way, so its signals come from a different neighbour. These combine into a
        probability for each of the ten decks.
      </p>
      <h3>3. What the pick adds to that deck</h3>
      <p>
        A card is worth what it adds over the weakest card that would otherwise make your 23. Early on, anything playable adds value; late, a
        card has to beat what you already have. Small bonuses cover creature count, removal and two-drops, and a card likely to come back on the
        wheel is discounted.
      </p>
      <h3>Does it help?</h3>
      <p>
        On drafts that were held out of every statistic, by players with a 60%+ game win rate, the contextual model picks the same card as the
        player 47.5% of the time, against 41% for the consensus pick order and 39% for raw win rate. The gap is widest in packs 2 and 3, once
        context matters. Matching strong players isn't the same as being right, but it shows the context is doing real work.
      </p>
      <h3>"Why this pick?"</h3>
      <p>
        The explanation button sends the card ids of your position to a small AWS Lambda, which recomputes the same numbers and asks Claude to
        explain them in plain words. Answers are cached, and there is a daily limit.
      </p>
    </article>
  );
}
