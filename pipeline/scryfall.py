"""Fetch a set's card list from Scryfall and cache it under data/raw."""

from __future__ import annotations

import json
import sys
import time
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw"
HEADERS = {"User-Agent": "mtg-draft-advisor/0.1", "Accept": "application/json"}


def fetch(set_code: str) -> list[dict]:
    """Every card of a set, one print each (no extras), following pagination politely."""
    url = "https://api.scryfall.com/cards/search"
    params: dict | None = {"q": f"e:{set_code.lower()}", "unique": "cards", "order": "set"}
    cards: list[dict] = []
    with httpx.Client(headers=HEADERS, timeout=30) as client:
        while url:
            res = client.get(url, params=params)
            res.raise_for_status()
            page = res.json()
            cards.extend(page["data"])
            url = page.get("next_page")
            params = None
            time.sleep(0.15)  # Scryfall asks for 50-100 ms between requests
    return cards


def main(set_code: str) -> None:
    RAW.mkdir(parents=True, exist_ok=True)
    cards = fetch(set_code)
    out = RAW / f"scryfall.{set_code.upper()}.json"
    out.write_text(json.dumps(cards))
    print(f"{len(cards)} cards -> {out.relative_to(ROOT)}")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "TRK")
