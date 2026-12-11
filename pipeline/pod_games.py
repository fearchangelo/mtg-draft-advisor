"""Play a drafted pod's bracket in Forge: 4 quarterfinals, 2 semifinals, 1 final, one game each.

Games run in Forge (the mimimagic fork) through arc-mtg-ai's bridge, with Forge's AI on both sides,
so the only difference between two players is their deck. Run it with arc-mtg-ai's environment:

    uv run --project ~/dev/arc-mtg-ai python pipeline/pod_games.py data/pods/pod-101.draft.json

Writes public/data/pods/pod-<seed>.json (decks, bracket, play-by-play transcripts) and updates
public/data/pods/index.json.
"""

from __future__ import annotations

import json
import re
import sys
import time
from pathlib import Path

from mtgai.forge import run_bridge  # arc-mtg-ai

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "public" / "data" / "pods"
RETRIES = 3  # a game with no winner (draw or Forge's 180 s limit) is replayed with a new shuffle

ID = re.compile(r" \(\d+\)")
# Forge appends debugging context to some log lines: "[Zone Changer: ...]", "[Card: ..., Activator: ...]".
SUFFIX = re.compile(r"\s*\[(?:Zone Changer|Card|Activator|Number Attackers|Attackers|Attacker|Defender|Source|SpellAbility)\b[\s\S]*\]\s*$")
LIFE = re.compile(r"Life: (\w) (-?\d+) > (-?\d+)")
TURN = re.compile(r"Turn (\d+) \((\w)\)")
VERBS = (
    "(?:played|plays|cast|casts|triggered|assigned|didn't|did|has|have|activated|kept|is|chose|chooses|put|puts|"
    "sacrificed|sacrifices|discarded|discards|drew|draws|revealed|reveals|blocked|blocks|won|lost|loses|gains|"
    "gained|mulliganed|attacks|attacked|controls|exiled|exiles|returned|returns|searched|looks|scry|scries|surveil|"
    "surveils|shuffled|shuffles|paid|pays|created|creates|targets|targeted|declared|declares|skipped|skips|took)"
)


def clean(text: str, names: dict[str, str]) -> str:
    text = SUFFIX.sub("", ID.sub("", text))
    text = re.sub(r"\(Targeting: \[\[(.*?)\]\]\)", r"(targeting \1)", text)
    # Seats are called "a" and "b" inside Forge. "a" is also the English article, so a seat is only
    # replaced where it must be a player: before a verb, a possessive, or punctuation/end of text.
    for seat, name in names.items():
        text = re.sub(rf"(?<![\w'-]){seat}(?=(?:'s\b| {VERBS}\b|[.,;:)]|$))", name, text)
    return text.strip()


def transcript(log: list[str], names: dict[str, str]) -> dict:
    """Group Forge's log into turns of readable events, and track life totals."""
    turns: list[dict] = []
    pregame: list[dict] = []
    life = {"a": 20, "b": 20}
    on_play = None
    for line in log:
        kind, _, text = line.partition(": ")
        events = turns[-1]["events"] if turns else pregame
        if kind == "Turn":
            m = TURN.search(text)
            if m:
                turns.append({"turn": len(turns) + 1, "round": int(m.group(1)), "player": m.group(2), "events": [], "life": dict(life)})
            continue
        if kind in ("Mana", "Player Control", "Match Result"):
            continue
        if kind == "Mulligan" and "plays first" in text:
            on_play = text.split(" plays first")[0]
        if kind == "Resolve Stack":
            # "X - Creature 2 / 2" and a bare name repeat the cast; keep only effects.
            if " - " not in text and not text.startswith(("When", "Whenever", "At ")):
                continue
            if re.search(r" - (?:Legendary )?(?:Artifact )?Creature \d+ / \d+$", ID.sub("", text)):
                continue
        if kind == "Life":
            m = LIFE.search(text)
            if m:
                life[m.group(1)] = int(m.group(3))
                if turns:
                    turns[-1]["life"] = dict(life)
            continue
        if kind == "Zone Change" and "from Battlefield" not in text:
            continue
        if kind == "Game Outcome" and ("Duration" in text or text.startswith("Turn")):
            continue
        events.append({"kind": kind.lower().replace(" ", "-"), "text": clean(text, names)})
    for t in turns:
        t["player"] = names.get(t["player"], t["player"])
    return {"pregame": pregame, "turns": turns, "onPlay": names.get(on_play or "", on_play), "finalLife": life}


def play_round(pod: dict, pairs: list[list[int]], round_name: str, seed: int) -> list[dict]:
    players = pod["players"]
    results: list[dict | None] = [None] * len(pairs)
    attempt = 0
    while any(r is None for r in results) and attempt < RETRIES:
        todo = [i for i, r in enumerate(results) if r is None]
        payload = {
            "games": [
                {
                    "id": f"{round_name}-{i}",
                    "seed": seed * 1000 + i * 10 + attempt,
                    "set": pod["set"],
                    "from_turn": 99,  # no position snapshots, just the game
                    "a": {"name": players[pairs[i][0]]["label"], "cards": players[pairs[i][0]]["cards"]},
                    "b": {"name": players[pairs[i][1]]["label"], "cards": players[pairs[i][1]]["cards"]},
                }
                for i in todo
            ]
        }
        started = time.time()
        out = run_bridge("selfplay", payload, timeout=1800)
        print(f"  {round_name}: {len(todo)} game(s) in {time.time() - started:.0f}s")
        for i, g in zip(todo, out["games"]):
            if g.get("winner") not in ("a", "b"):
                print(f"  {g['id']}: no winner ({g.get('error') or 'draw'}), replaying")
                continue
            a, b = pairs[i]
            names = {"a": players[a]["label"], "b": players[b]["label"]}
            results[i] = {
                "id": g["id"],
                "a": a,
                "b": b,
                "winner": a if g["winner"] == "a" else b,
                **transcript(g["log"], names),
            }
        attempt += 1
    if any(r is None for r in results):
        raise RuntimeError(f"{round_name}: some games never finished")
    return results  # type: ignore[return-value]


def check_cards(pod: dict) -> None:
    """Forge looks cards up in the set's edition; a name it can't find would silently shrink a deck."""
    from mtgai.forge import forge_home

    editions = forge_home() / "forge-gui" / "res" / "editions"
    text = next(f for f in editions.glob("*.txt") if f"\nCode={pod['set']}\n" in f.read_text(errors="ignore")).read_text()
    missing = sorted({n for p in pod["players"] for n in p["cards"] if f" {n} @" not in text and f" {n}\n" not in text})
    if missing:
        raise SystemExit(f"Not in Forge's {pod['set']} edition, decks would lose cards: {missing}")


def main(path: str) -> None:
    pod = json.loads(Path(path).read_text())
    check_cards(pod)
    seed = pod["seed"]
    rounds = []
    pairs = pod["quarterfinals"]
    for name in ("Quarterfinals", "Semifinals", "Final"):
        games = play_round(pod, pairs, name.lower(), seed)
        rounds.append({"name": name, "games": games})
        winners = [g["winner"] for g in games]
        for g in games:
            print(f"    {pod['players'][g['a']]['label']} vs {pod['players'][g['b']]['label']}: "
                  f"{pod['players'][g['winner']]['label']} wins in {len(g['turns'])} turns")
        pairs = [winners[i : i + 2] for i in range(0, len(winners), 2)]
    champion = rounds[-1]["games"][0]["winner"]

    OUT.mkdir(parents=True, exist_ok=True)
    result = {**pod, "rounds": rounds, "champion": champion, "engine": "Forge (mimimagic fork) via arc-mtg-ai, Forge AI on both sides"}
    (OUT / f"pod-{seed}.json").write_text(json.dumps(result, separators=(",", ":")))
    index_path = OUT / "index.json"
    index = json.loads(index_path.read_text()) if index_path.exists() else []
    index = [p for p in index if p["seed"] != seed]
    p = pod["players"][champion]
    index.append({"seed": seed, "set": pod["set"], "champion": p["label"], "strategy": p["strategy"], "archetype": p["archetype"], "pair": p["pair"]})
    index_path.write_text(json.dumps(sorted(index, key=lambda x: x["seed"]), indent=1))
    print(f"Champion: {p['label']}, {p['archetype']} -> public/data/pods/pod-{seed}.json")


if __name__ == "__main__":
    main(sys.argv[1])
