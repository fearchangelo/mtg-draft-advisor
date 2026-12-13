# Draft Advisor

Contextual pick advice for Magic: The Gathering booster drafts. A pick order says which card is best in
a vacuum. This scores every card in your pack against **your draft so far**: the decks your pool is
heading for, the colors your neighbours are leaving open, and what your deck still needs.

**Live demo: https://d2aubwsgt42jh4.cloudfront.net**

![Practice draft, pack 2](docs/screenshots/practice.png)

- **Practice draft:** draft against seven bots that commit to colors as they go, so the signals you
  read are real. At the end you see a suggested 40-card deck and what your neighbours were drafting.
- **Why this suggestion?** Claude explains the top pick in plain words, from the advisor's numbers for that
  exact position.

Current set: *Star Trek* (TRK), built from 33,878 drafts and 180,708 games of 17lands public data.

## How the advice works

Everything is in **points**: percentage points of win rate when a card is in hand, above an average card.

1. **Card quality inside each deck.** Each card gets a games-in-hand win rate overall and inside each
   of the ten two-color decks, shrunk toward a prior so thin samples can't top the list on luck.
2. **Where the draft is heading.** Your pool commits you to colors, with diminishing returns so a
   bomb can still pull you over. The packs passed to you are read for signals: a strong card that is
   usually gone by pick 2 arriving at pick 6, what wheels, and what disappears before the pack comes
   back. Pack 2 passes the other way and is weighted accordingly. These combine into a probability
   for each of the ten decks.
3. **What the pick adds.** A card is worth what it adds over the weakest card that would otherwise
   make your 23 (early on, anything playable adds value). Small terms cover creature count, removal
   and two-drops, a raw-power bonus fades out as you commit, and cards likely to wheel are discounted.

Every candidate shows its score, its best deck and the reasons in plain words. The side panel shows
the read: deck probabilities, commitment and openness per color, the evidence behind it, and needs.

## Does it help?

Graded on drafts **held out of every statistic** (10% of draft ids), by players with a 60%+ game win
rate. How often does each method pick the card the player picked?

| method | overall | picks 1-5 | picks 6-14 | pack 2 | pack 3 |
|---|---|---|---|---|---|
| win rate only | 39.2% | 39.9% | 46.0% | 38.2% | 35.7% |
| consensus pick order (ATA) | 41.0% | 44.4% | 45.1% | 39.8% | 38.4% |
| **contextual** | **47.5%** | 44.4% | **50.7%** | **47.2%** | **47.0%** |

The gap opens once there is context to use, in packs 2 and 3. Matching strong players isn't the same as
being right, so this measures whether the context does real work, not whether the advice is optimal.
Weights were tuned on the other half of the held-out drafts. Details and caveats: [docs/EVAL.md](docs/EVAL.md).

## Play your deck: the pod tournament

When a practice draft ends, the advisor builds a 40-card deck from your picks. You can swap cards and basics, then submit it. Your
deck and the seven AI drafters' decks are seeded into an 8-player single-elimination bracket by estimated strength. Forge
(mimimagic, my fork of [Forge](https://github.com/Card-Forge/forge)) plays the seven games, with the fork's improved AI piloting every deck (its flat Monte Carlo search with arc-mtg-ai's block
search, at standard strength), so the
deck is the only difference. The page shows how you did, every result, a turn-by-turn replay of each game with life totals, hands and both boards at the start and end of every turn, and all
eight decklists. Hovering a card name shows the card.

- The client sends only the draft seed, its 42 picks and the deck. The server replays the draft to check every pick and rebuilds
  the AI decks itself, so nobody can submit cards they didn't draft.
- `forge.arc.PodRunner` (`sim/`) plays the games on a Java 21 Lambda (3 GB, two to three minutes per tournament, about $0.005).
  A Node worker invoked asynchronously calls it once per game, records which game is being played (the page shows a progress
  bar), and stores Forge's raw logs in S3. The page turns them into
  transcripts, so formatting fixes reach old results. The same inputs always give the same games, so results are cached by input
  and can be shared with a permalink.
- Caps: 8 tournaments per visitor per day, 20 for the whole site (at most about $3 a month).
- The "AI pods" tab shows all-AI pods, two drafters of each strategy, made with `sim/build.sh` and `npx tsx scripts/pod.ts <seed>...`.

### Is the AI fair to your deck?

A fair question when the AI that loses with your deck is the same one that beat it. Both seats in every game are set up
identically: the same `LobbyPlayerAi` with the default profile and the same search strength, and the runner never learns which
seat is the human's. Who plays first is a seeded coin flip.

The stored results agree. Across the first 14 human tournaments on the live site (24 games):

| | Human seat | An average seat |
|---|---|---|
| Games won | 12 of 24 (50%) | 50% |
| Tournaments won | 3 of 14 (21%) | 1 in 8 (12.5%) |
| Out in the quarterfinals | 7 of 14 | 50% |

Starting first barely mattered: across all 98 stored games, the player who started won 51.

It can still feel unfair, for two reasons. A single-elimination bracket ends half of all runs after one game, and you watch your
own losses far more closely than anyone else's. And Forge's AI plays simple creatures well and complicated cards (activated
abilities, tricks, cards that need a plan) less well, so a deck built around those loses more to its pilot. That is a limit of
the shared AI, not a handicap on your seat, and the per-turn boards in each replay make the misplays easy to spot.

## Architecture

![AWS architecture: the browser reaches Amazon CloudFront, which serves the app and card data from Amazon S3 and routes /api to an API Gateway HTTP API. A Lambda API handler uses DynamoDB for caches and caps, calls Amazon Bedrock (Claude Haiku 4.5) for explanations, and invokes a tournament worker Lambda asynchronously; the worker calls a Java 21 Forge runner Lambda once per game, records progress in DynamoDB and stores game logs in S3. An offline data pipeline builds the card data from 17lands and Scryfall.](docs/architecture.png)

The diagram is drawn in [`docs/architecture/diagram.html`](docs/architecture/diagram.html): update it when
`infra/` changes, then re-render it with `node docs/architecture/render.mjs`.

- **The advisor runs in the browser.** `src/advisor` is plain TypeScript with no dependencies; the
  page, the eval script, the bots and the Lambda all use the same code.
- **The Lambda doesn't trust the browser.** It receives only card ids, recomputes the advice from its
  own copy of the data, and builds the prompt from that, so nothing a visitor types reaches the model.
- **Spend is capped.** Answers are cached per position for 30 days; DynamoDB counters allow 30
  explanations per visitor per day and 300 for the whole site, and 8 tournaments per visitor and 20 for
  the site; API Gateway throttles at 5 req/s. Nothing runs while the site is idle.

## Decisions and tradeoffs

- **Computed from raw logs, not scraped.** 17lands' card-ratings API exposes only commons for the
  current set; their public datasets are CC BY 4.0. Computing the stats also allows per-deck win rates
  and an honest held-out evaluation.
- **Real packs for practice.** The simulator samples 3,000 real pick-one packs from the data, so
  collation (rarity, the bonus sheet, duplicates) matches the set without modelling print runs.
- **Bots use the advisor too**, with stronger commitment, no signal reading, noise and a hidden color
  preference. That makes colors flow or dry up the way they do at a real table.
- **Signal reading barely changes agreement with strong players** (the tuned weight is small). It is
  kept because it is the part that explains *why* a color looks open, and the eval can't measure
  whether following it wins more games.
- **Claude Haiku 4.5** writes the explanations: they are short, and the numbers come from the advisor.

## Development

```sh
npm install
npm run dev          # http://localhost:5173 (API_ORIGIN=https://<site> npm run dev to use the live API)
npm test             # advisor, simulator and deck builder
npm run eval         # agreement with strong players on held-out drafts (-- --tune to grid-search)
npm run data         # rebuild public/data from 17lands + Scryfall (needs uv; see below)
npm run deploy       # build and deploy the CDK stack (AWS credentials, region ca-central-1)
```

The data pipeline expects the 17lands files for the set in `data/raw/`
(`draft_data_public.TRK.PremierDraftCombined.csv.gz` and `game_data_public.TRK.PremierDraftCombined.csv.gz`
from [17lands public datasets](https://www.17lands.com/public_datasets)). It takes about 90 seconds.

| Path | What |
|---|---|
| `src/advisor/` | data loading, contextual scoring, practice draft and deck builder |
| `src/ui/` | Preact app: practice draft, tournaments, explanation |
| `server/` | the `/api/explain` Lambda and its prompt |
| `pipeline/` | Python + DuckDB: 17lands logs and Scryfall into `public/data/<SET>.json` |
| `scripts/eval.ts` | held-out evaluation |
| `infra/` | AWS CDK stack |

## License and credits

The code is [MIT](LICENSE). The data and card content below keep their own terms.


Card statistics: [17lands](https://www.17lands.com/public_datasets) public data, CC BY 4.0. Card
data and images: [Scryfall](https://scryfall.com).

Draft Advisor is unofficial Fan Content permitted under the Fan Content Policy. Not approved/endorsed
by Wizards. Portions of the materials used are property of Wizards of the Coast. ©Wizards of the Coast LLC.
