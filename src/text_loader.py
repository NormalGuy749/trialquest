"""Turns pasted notes or a PDF into a clean list of sentences."""
import io
import re
import textwrap

import pysbd
from pypdf import PdfReader
from pypdf.errors import PyPdfError

MAX_CHARS = 5_000
MIN_SENTENCES = 8
MAX_SENTENCE_CHARS = 240
MAX_PDF_BYTES = 2 * 1024 * 1024
MAX_PDF_PAGES = 10

BULLET = re.compile(r"^\s*(?:[•●▪◦*–-]|\d{1,2}[.)])\s+")
WORD = re.compile(r"[^\W\d_]+")
ENGLISH = frozenset("the of and is to in that for it with are by from this which when can an not".split())
MIN_ENGLISH_RATIO = 0.08


class NotesError(ValueError):
    """The notes cannot be used. The message is shown to the student."""


def _join_wrapped_lines(text: str) -> list[str]:
    """PDFs break lines mid-sentence; bullets, headings and blank lines are real breaks."""
    blocks: list[str] = []
    previous = ""  # last raw line; empty after a blank line
    for raw in text.splitlines():
        line = " ".join(raw.split())
        if not line:
            previous = ""
            continue
        bullet = BULLET.match(line)
        wrapped = (
            previous
            and not bullet
            and previous[-1] not in ".!?:;"
            and (line[0].islower() or len(previous) > 60)
        )
        if wrapped:
            blocks[-1] += " " + line
        else:
            blocks.append(line[bullet.end():] if bullet else line)
        previous = line
    return blocks


def split_sentences(text: str) -> list[str]:
    segmenter = pysbd.Segmenter(language="en", clean=False)
    sentences: list[str] = []
    for block in _join_wrapped_lines(text):
        for sentence in segmenter.segment(block):
            sentences += textwrap.wrap(sentence.strip(), MAX_SENTENCE_CHARS)
    # Headings and stray fragments are useless as evidence.
    return [s for s in sentences if len(s.split()) >= 4]


def load_notes(text: str) -> list[str]:
    text = text.replace("\x00", "").strip()
    if len(text) > MAX_CHARS:
        raise NotesError("That's too long. Keep it under 5,000 characters.")
    sentences = split_sentences(text)
    if len(sentences) < MIN_SENTENCES:
        raise NotesError("That's a bit short. Add at least 8 full sentences.")
    words = [w.lower() for w in WORD.findall(text)]
    if not words or sum(w in ENGLISH for w in words) / len(words) < MIN_ENGLISH_RATIO:
        raise NotesError("TrialQuest only reads notes in English for now.")
    return sentences


def load_pdf(data: bytes) -> list[str]:
    if len(data) > MAX_PDF_BYTES:
        raise NotesError("This PDF is too big. Use one up to 2 MB and 10 pages.")
    unreadable = "We can't read any text in this PDF. Paste your notes instead."
    try:
        reader = PdfReader(io.BytesIO(data))
        if len(reader.pages) > MAX_PDF_PAGES:
            raise NotesError("This PDF is too big. Use one up to 2 MB and 10 pages.")
        text = "\n".join(page.extract_text() for page in reader.pages)
    except NotesError:
        raise
    except (PyPdfError, ValueError, KeyError, TypeError, AttributeError, RecursionError) as error:
        raise NotesError(unreadable) from error
    if not text.strip():
        raise NotesError(unreadable)
    return load_notes(text)
