"""The translations of a ready-made deck must play like the English one.

test_quest.py already checks that every line of the notes is one quote, and app.py refuses
to start when a question points outside them.
"""

import json
from pathlib import Path

import pytest

SAMPLES = Path(__file__).parent.parent / "src" / "samples"
DECKS = ["first-steps", "photosynthesis", "dns-tcp", "phishing", "seasons"]


def shape(name: str):
    pack = json.loads((SAMPLES / f"{name}.json").read_text(encoding="utf-8"))
    lines = (SAMPLES / f"{name}.txt").read_text(encoding="utf-8").strip().splitlines()
    fields = ("kind", "source_sentence_id", "right_option", "right_reason", "error_type")
    # German word order can cut a "find the mistake" sentence into fewer parts, so those are not counted.
    return len(lines), [(*(q[f] for f in fields), q["kind"] == "FIND_MISTAKE" or len(q["options"]), len(q["reasons"])) for q in pack["questions"]]


@pytest.mark.parametrize("deck", DECKS)
@pytest.mark.parametrize("language", ["es", "fr", "it", "pt", "de"])
def test_translation_matches_english(deck, language):
    assert shape(f"{deck}-{language}") == shape(deck)
