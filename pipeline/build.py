"""Build the advisor's set file from 17lands public data (CC BY 4.0) and Scryfall.

Writes:
  public/data/<SET>.json        what the web app loads: cards, stats, archetypes, real packs
  data/derived/eval.<SET>.json  held-out drafts by strong players, for scripts/eval.ts

Drafts whose id hashes into the held-out bucket are excluded from every statistic,
so the evaluation never grades the advisor on games it learned from.
"""

from __future__ import annotations

import json
import random
import re
import sys
import time
from datetime import date
from pathlib import Path

import duckdb
import httpx

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw"
DERIVED = ROOT / "data" / "derived"
PUBLIC = ROOT / "public" / "data"

PAIRS = ["WU", "WB", "WR", "WG", "UB", "UR", "UG", "BR", "BG", "RG"]
COLOR_ORDER = "WUBRG"
HOLDOUT = "hash(draft_id) % 10 = 0"
EVAL_MIN_WIN_RATE = 0.6  # user_game_win_rate_bucket of the drafters we grade against
EVAL_DRAFTS = 2000
PACKS_KEPT = 3000
SEED = 7


def q(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


def pair_of(main_colors: str | None) -> str | None:
    """'GR' or 'RG' -> 'RG'; anything that isn't exactly two colors -> None."""
    if not main_colors or len(main_colors) != 2:
        return None
    key = "".join(sorted(main_colors, key=COLOR_ORDER.index))
    return key if key in PAIRS else None


def scryfall_name(name: str) -> str:
    """17lands spaces out every ellipsis; Scryfall spaces out only some ("All Good Things...")."""
    return re.sub(r"\s*\.\s\.\s\.", "...", name)


def scryfall_lookup(names: list[str], set_code: str) -> dict[str, dict]:
    """Set cards from the cached search, plus any bonus-sheet cards by exact name."""
    cached = json.loads((RAW / f"scryfall.{set_code}.json").read_text())
    by_name: dict[str, dict] = {}
    for card in cached:
        by_name[card["name"]] = card
        for face in card.get("card_faces", []):
            by_name.setdefault(face["name"], card)
    missing = [scryfall_name(n) for n in names if n not in by_name and scryfall_name(n) not in by_name]
    extra_path = RAW / f"scryfall.{set_code}.extra.json"
    extra = json.loads(extra_path.read_text()) if extra_path.exists() else []
    known_extra = {c["name"] for c in extra}
    todo = [n for n in missing if n not in known_extra]
    if todo:
        headers = {"User-Agent": "mtg-draft-advisor/0.1", "Accept": "application/json"}
        with httpx.Client(headers=headers, timeout=30) as client:
            for i in range(0, len(todo), 75):
                body = {"identifiers": [{"name": n} for n in todo[i : i + 75]]}
                res = client.post("https://api.scryfall.com/cards/collection", json=body)
                res.raise_for_status()
                extra.extend(res.json()["data"])
                time.sleep(0.15)
        extra_path.write_text(json.dumps(extra))
    for card in extra:
        by_name.setdefault(card["name"], card)
        for face in card.get("card_faces", []):
            by_name.setdefault(face["name"], card)
    return by_name


def card_record(name: str, sf: dict | None) -> dict:
    if sf is None:
        return {"name": name, "colors": "", "cmc": 0, "type": "", "rarity": "common", "cost": "", "text": "", "img": ""}
    faces = sf.get("card_faces") or [sf]
    front = faces[0]
    type_line = sf.get("type_line") or front.get("type_line", "")
    is_land = "Land" in type_line.split("—")[0]
    colors = sf.get("color_identity" if is_land else "colors") or front.get("colors") or []
    images = sf.get("image_uris") or front.get("image_uris") or {}
    text = "\n//\n".join(f.get("oracle_text", "") for f in faces)
    return {
        "name": name,
        "colors": "".join(c for c in COLOR_ORDER if c in colors),
        "cmc": int(sf.get("cmc", 0)),
        "type": type_line,
        "rarity": sf.get("rarity", "common"),
        "cost": sf.get("mana_cost") or front.get("mana_cost", ""),
        "text": text,
        "img": images.get("normal", ""),
        "pt": f"{front['power']}/{front['toughness']}" if "power" in front else "",
        "set": sf.get("set", "").upper(),
    }


def main(set_code: str) -> None:
    random.seed(SEED)
    draft_csv = next(RAW.glob(f"draft_data_public.{set_code}.*.csv.gz"))
    game_csv = next(RAW.glob(f"game_data_public.{set_code}.*.csv.gz"))
    con = duckdb.connect()
    con.execute("SET enable_progress_bar = false")

    con.execute(f"CREATE TABLE draft AS SELECT * FROM read_csv('{draft_csv}', sample_size=-1) WHERE event_type NOT ILIKE '%PickTwo%'")
    columns = [r[0] for r in con.execute("DESCRIBE draft").fetchall()]
    names = [c.removeprefix("pack_card_") for c in columns if c.startswith("pack_card_")]
    index = {n: i for i, n in enumerate(names)}
    print(f"{len(names)} cards in the draft data")

    # ---- draft behaviour: ATA (average taken at) and ALSA (average last seen at)
    pack_cols = ", ".join(q("pack_card_" + n) for n in names)
    con.execute(
        f"""
        CREATE TABLE seen AS
        SELECT draft_id, pack_number, pick_number, substr(col, 11) AS card, n
        FROM (UNPIVOT (SELECT draft_id, pack_number, pick_number, {pack_cols} FROM draft WHERE NOT ({HOLDOUT}))
              ON COLUMNS('^pack_card_') INTO NAME col VALUE n)
        WHERE n > 0
        """
    )
    alsa = dict(
        con.execute(
            """SELECT card, avg(last) FROM (
                 SELECT draft_id, pack_number, card, max(pick_number) + 1 AS last FROM seen GROUP BY ALL)
               GROUP BY card"""
        ).fetchall()
    )
    ata = {
        card: (avg, n)
        for card, avg, n in con.execute(
            f"SELECT pick, avg(pick_number + 1), count(*) FROM draft WHERE NOT ({HOLDOUT}) GROUP BY pick"
        ).fetchall()
    }

    # ---- game results: games-in-hand win rate overall and per two-color archetype
    con.execute(f"CREATE TABLE games AS SELECT * FROM read_csv('{game_csv}', sample_size=-1) WHERE NOT ({HOLDOUT})")
    game_cols = {r[0] for r in con.execute("DESCRIBE games").fetchall()}
    aggs = []
    for n in names:
        oh, dr, dk = q("opening_hand_" + n), q("drawn_" + n), q("deck_" + n)
        if oh[1:-1] not in game_cols:
            aggs.append("0, 0, 0, 0")
            continue
        in_hand = f"({oh} + {dr} > 0)"
        aggs.append(
            f"sum({in_hand}::int), sum(({in_hand} AND won)::int), sum(({dk} > 0)::int), sum(({dk} = 0 AND won)::int)"
        )
    rows = con.execute(
        f"SELECT main_colors, count(*), sum(won::int), {', '.join(aggs)} FROM games GROUP BY main_colors"
    ).fetchall()
    total_games = sum(r[1] for r in rows)
    total_wins = sum(r[2] for r in rows)
    overall = {n: [0, 0, 0, 0] for n in names}
    arch = {p: {"games": 0, "wins": 0, "cards": {n: [0, 0] for n in names}} for p in PAIRS}
    for row in rows:
        pair = pair_of(row[0])
        if pair:
            arch[pair]["games"] += row[1]
            arch[pair]["wins"] += row[2]
        for i, n in enumerate(names):
            gih, gih_w, deck, not_deck_w = row[3 + 4 * i : 7 + 4 * i]
            o = overall[n]
            o[0] += gih
            o[1] += gih_w
            o[2] += deck
            o[3] += not_deck_w
            if pair:
                arch[pair]["cards"][n][0] += gih
                arch[pair]["cards"][n][1] += gih_w

    sf = scryfall_lookup(names, set_code)
    cards = []
    for n in names:
        rec = card_record(n, sf.get(n) or sf.get(scryfall_name(n)))
        gih, gih_w, deck, _ = overall[n]
        rec["gih"] = [gih, gih_w]
        rec["ata"] = round(ata[n][0], 2) if n in ata else None
        rec["picks"] = ata[n][1] if n in ata else 0
        rec["alsa"] = round(alsa[n], 2) if n in alsa else None
        rec["arch"] = {p: arch[p]["cards"][n] for p in PAIRS if arch[p]["cards"][n][0] > 0}
        cards.append(rec)

    # ---- real pick-one packs, so the simulator's collation matches the set's
    p1 = con.execute(
        f"""SELECT * FROM (SELECT {pack_cols} FROM draft WHERE pick_number = 0 AND NOT ({HOLDOUT}))
            USING SAMPLE {PACKS_KEPT} ROWS (reservoir, {SEED})"""
    ).fetchall()
    packs = [[i for i, c in enumerate(row) for _ in range(int(c or 0))] for row in p1]

    archetypes = {
        p: {"games": arch[p]["games"], "wins": arch[p]["wins"]} for p in PAIRS
    }
    out = {
        "set": set_code,
        "setName": next((c.get("set_name") for c in sf.values() if c.get("set", "").upper() == set_code), set_code),
        "built": date.today().isoformat(),
        "source": draft_csv.name.replace("draft_data_public.", "").replace(".csv.gz", ""),
        "games": total_games,
        "wins": total_wins,
        "drafts": con.execute(f"SELECT count(DISTINCT draft_id) FROM draft WHERE NOT ({HOLDOUT})").fetchone()[0],
        "archetypes": archetypes,
        "cards": cards,
        "packs": packs,
    }
    PUBLIC.mkdir(parents=True, exist_ok=True)
    (PUBLIC / f"{set_code}.json").write_text(json.dumps(out, separators=(",", ":")))
    print(f"{total_games} games, {out['drafts']} drafts -> public/data/{set_code}.json")

    # ---- held-out drafts by strong players, full pick sequences
    eval_ids = [
        r[0]
        for r in con.execute(
            f"""SELECT draft_id FROM draft
                WHERE {HOLDOUT} AND user_game_win_rate_bucket >= {EVAL_MIN_WIN_RATE}
                GROUP BY draft_id HAVING count(*) = 42"""
        ).fetchall()
    ]
    random.shuffle(eval_ids)
    eval_ids = sorted(eval_ids[:EVAL_DRAFTS])
    con.execute("CREATE TABLE eval_ids (draft_id VARCHAR)")
    con.executemany("INSERT INTO eval_ids VALUES (?)", [(i,) for i in eval_ids])
    picks = con.execute(
        f"""SELECT d.draft_id, pack_number, pick_number, pick, {pack_cols}
            FROM draft d JOIN eval_ids USING (draft_id) ORDER BY d.draft_id, pack_number, pick_number"""
    ).fetchall()
    drafts: dict[str, list] = {}
    for row in picks:
        pack = [i for i, c in enumerate(row[4:]) for _ in range(int(c or 0))]
        drafts.setdefault(row[0], []).append({"pack": pack, "pick": index[row[3]]})
    DERIVED.mkdir(parents=True, exist_ok=True)
    (DERIVED / f"eval.{set_code}.json").write_text(json.dumps(list(drafts.values()), separators=(",", ":")))
    print(f"{len(drafts)} held-out drafts -> data/derived/eval.{set_code}.json")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "TRK")
