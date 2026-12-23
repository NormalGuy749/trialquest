"""The game's script must parse, and use only what store.js exports.

Before this test, a broken app.js passed every test, because no test ran it.
`node --check` alone is not enough: a misspelt store function still parses.
"""

import json
import re
import shutil
import subprocess
from pathlib import Path

import pytest

STATIC = Path(__file__).resolve().parents[1] / "src" / "static"
NODE = shutil.which("node")


@pytest.mark.skipif(NODE is None, reason="needs Node.js, as the JavaScript tests do")
def test_app_js_parses_and_uses_only_what_store_js_exports():
    source = (STATIC / "app.js").read_text(encoding="utf-8")
    check = subprocess.run([NODE, "--input-type=module", "--check"], input=source, capture_output=True, text=True, encoding="utf-8")
    assert check.returncode == 0, check.stderr

    store_url = (STATIC / "store.js").as_uri()
    listing = f"import * as store from {json.dumps(store_url)}; console.log(JSON.stringify(Object.keys(store)))"
    exported = subprocess.run([NODE, "--input-type=module", "-e", listing], capture_output=True, text=True, encoding="utf-8")
    assert exported.returncode == 0, exported.stderr
    names = set(json.loads(exported.stdout))

    used = set(re.findall(r"\bstore\.(?!js\b)(\w+)", source))
    assert used <= names, sorted(used - names)


def test_the_volume_rules_every_sound():
    source = (STATIC / "app.js").read_text(encoding="utf-8")
    assert source.count("audio.destination") == 1 and "master.connect(audio.destination)" in source


def test_a_reason_picked_on_purpose_does_not_say_that_the_ai_ran_out():
    source = (STATIC / "app.js").read_text(encoding="utf-8")
    assert re.search(r"const unread = reply\.reasons && .*writes\(game\.index\);", source)
