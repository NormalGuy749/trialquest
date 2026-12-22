"""Every text of the page has its translation, with the same gaps to fill in."""
import html
import json
import re
from pathlib import Path

import app as server
import text_loader

STATIC = Path(server.HERE) / "static"
TABLE = json.loads((STATIC / "languages.json").read_text(encoding="utf-8"))
# These need an account, and accounts are switched off: they stay in English.
ACCOUNTS_ONLY = {
    "Account", "Sign in", "Keep your cards", "Create an account", "Delete everything", "Shared decks", "What an account keeps",
    "Play a few more questions of this deck first.", "Link to this deck", "Share a link", "Create a free account to share it",
    "10 questions a day. I only answer with what is in your notes.", "Your question", "Go to TrialQuest", "Opening the deck…",
    "Shared decks are not available right now.", "We can't reach the decks right now. Try again in a moment.",
    "This link does not work. The deck may be older than 30 days, or its owner stopped sharing it.", "This deck is not here",
    "Play this deck", "We do not show who made it.", "Report a shared deck", "Report this deck", "Press Ctrl+C",
}
NOT_TEXTS = {"(prefers-reduced-motion: reduce)", "English", "Español", "Français", "Italiano", "Português", "Deutsch"}


def page_texts():
    script = (STATIC / "app.js").read_text(encoding="utf-8")
    script = script[: script.index("// --- Account ---")] + script[script.index("// --- Tutorial ---") :]
    script = re.sub(r"\],? true\]", "", re.sub(r'^.*", true\],$', "", script, flags=re.MULTILINE))
    for match in re.finditer(r'"((?:[^"\\\n]|\\.)*)"', script):
        text = json.loads(f'"{match[1]}"').strip()
        if re.match(r"[A-Z✓✗+{]", text) and re.search(r"[a-z] |[a-z][.?!…:]$|\{", text):
            yield text
    for one, many in re.findall(r'count\([^;]*?, "([a-z ]+)"(?:, "([a-z ]+)")?\)', script):
        yield f"{{n}} {one}"
        yield f"{{n}} {many or one + 's'}"
    page = (STATIC / "index.html").read_text(encoding="utf-8")
    dialog = page[page.index('<dialog id="look"') :]
    yield from (html.unescape(text.strip()) for text in re.findall(r">([^<>]+)<", dialog[: dialog.index("</dialog>")]) if text.strip())


def test_no_text_of_the_page_is_left_without_translation():
    assert set(page_texts()) - set(TABLE) - ACCOUNTS_ONLY - NOT_TEXTS == set()


def test_the_messages_of_the_server_are_translated():
    messages = [server.TOO_BIG, server.NO_QUOTA, server.NO_QUOTA_LEFT, server.NO_PDFS, server.AI_FAILED, server.EXPIRED]
    messages += [text_loader.TOO_SHORT, text_loader.TOO_LONG, text_loader.NOT_SUPPORTED]
    messages += [f"Use a {text_loader.FILES} file, or paste your notes.", "Write your reason first."]
    assert [m for m in messages if m not in TABLE] == []


def test_every_translation_is_complete():
    for text, row in TABLE.items():
        assert len(row) == 5 and all(said.strip() == said and said for said in row), text
        for said in row:
            assert sorted(re.findall(r"\{\w+\}", said)) == sorted(re.findall(r"\{\w+\}", text)), said
