# Evaluation

`npm run eval` answers one question: **how often does each method pick the card that a strong
drafter picked?**

## Data

- Source: 17lands public draft and game logs for TRK, Premier and Contender drafts combined.
- Held out: every draft whose id hashes into bucket 0 of 10 (`hash(draft_id) % 10 = 0` in
  `pipeline/build.py`). These drafts are excluded from **every** statistic the advisor uses: win rates,
  taken-at and last-seen-at averages, and the sample packs.
- Graded: held-out drafts by players whose game win rate bucket is 60% or more, with all 42 picks
  logged. That leaves 936 drafts. Odd-numbered ones are the test half; even-numbered ones were used to
  tune the weights.
- A pick counts when the method's top card is the card the player took. The last pick of each pack
  (no choice) is skipped.

## Results (test half, 468 drafts)

| method | overall | picks 1-5 | picks 6-14 | pack 2 | pack 3 |
|---|---|---|---|---|---|
| win rate only | 39.2% | 39.9% | 46.0% | 38.2% | 35.7% |
| consensus pick order (ATA) | 41.0% | 44.4% | 45.1% | 39.8% | 38.4% |
| contextual | 47.5% | 44.4% | 50.7% | 47.2% | 47.0% |

- **Win rate only** ranks by games-in-hand win rate (basic lands last). It ignores colors, so it gets
  worse as the draft goes on.
- **Consensus pick order** ranks by average pick when taken (ATA): what the whole player base does.
  It is a strong baseline for this metric because it *is* a summary of human picks.
- **Contextual** is the advisor with `DEFAULT_PARAMS`.

## What tuning showed

- Accuracy is flat (±0.4 points) across a wide range of commitment and temperature settings, so the
  defaults were chosen among equally accurate settings for sensible behaviour in edge cases. For
  example, a model that is 98% sure you are Izzet at pick 21 ignores an off-color bomb that a strong
  player would take. Commitment now grows with the square root of pool value, and a test pins that
  case (`still takes an off-color bomb`). The opposite mistake, one early pick deciding your colors,
  is handled by ramping commitment in over the first 16 picks (`does not let a single early pick
  decide the colors`).
- Reading signals adds no measurable agreement (best weight 0 to 0.1). Strong players' picks are
  explained mostly by their pool and card quality. The signal read is kept, at a low weight, because
  it explains *why* a color looks open. Whether following signals wins more games is a different
  question that this metric can't answer.

- An early version let basic lands through: they sit in their own pack slot and win slightly more than
  average (decks that run more basics are healthier), so both the advisor and the win-rate baseline
  sometimes "picked" a Plains. Scoring basics at zero lifted the advisor from 46.2% to 47.5% and the
  baseline from 33.2% to 39.2%.

## Caveats

- Agreement with good players is not the same as optimal play. A method could beat them and score lower.
- Players in the 60%+ bucket were also using tools (including 17lands' own ratings), which favours
  the ATA baseline.
- One set, one snapshot (data built 2026-12-11, three to four weeks after release).
