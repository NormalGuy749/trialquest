"""Turns pasted notes, a PDF, a Word file or a PowerPoint file into a clean list of sentences."""
import html
import io
import re
import subprocess
import sys
import textwrap
import zipfile

import pysbd
from pypdf import PdfReader

MAX_CHARS = 5_000
MAX_LONG_CHARS = 20_000  # what an account can send
MIN_SENTENCES = 8
MAX_SENTENCE_CHARS = 240
MAX_FILE_BYTES = 2 * 1024 * 1024
MAX_PDF_PAGES = 10
PDF_SECONDS = 20  # notes are read in a second or two; a crafted file can keep the CPU busy for minutes
PDF_MEMORY = 512 * 1024 * 1024
MAX_PDF_CONTENT = 1_000_000  # drawing instructions of all the pages, unpacked: pages of notes need far less
MAX_XML_BYTES = 3_000_000  # the text of a Word or PowerPoint file, unpacked: a few pages need far less
TOO_MANY_PAGES = 3  # exit code of the process that reads the file

BULLET = re.compile(r"^\s*(?:[•●▪◦*–-]|\d{1,2}[.)])\s+")
WORD = re.compile(r"[^\W\d_]+")
# The words that give a language away. Every list is short on purpose: the notes only have to look like one of them.
STOPWORDS = {
    "en": "the of and is to in that for it with are by from this which when can an not",
    "es": "el la los las de que en y es un una por con para se su al como más pero sus lo entre cuando también sobre",
    "fr": "le la les des du de et est un une pour dans que qui par sur avec au aux ce ses cette sont plus ne pas",
    "it": "il lo la gli le di che e è un una per con in del della dei delle nel sono come più anche non si",
    "pt": "o a os as de que e é um uma para com em do da dos das no na são como mais não se ao pelo",
    "de": "der die das und ist ein eine zu in den mit von für auf nicht sich dem des auch als wird sind",
}
STOPWORDS = {language: frozenset(words.split()) for language, words in STOPWORDS.items()}
# pysbd has no Portuguese: the English rules cut it at the same full stops.
SEGMENTERS = {"en": "en", "es": "es", "fr": "fr", "it": "it", "pt": "en", "de": "de"}
MIN_LANGUAGE_RATIO = 0.08
NOT_SUPPORTED = "TrialQuest reads notes in English, Spanish, French, Italian, Portuguese and German."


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


def detect_language(text: str) -> str:
    words = [w.lower() for w in WORD.findall(text)]
    if not words:
        raise NotesError(NOT_SUPPORTED)
    ratio, language = max((sum(w in known for w in words) / len(words), name) for name, known in STOPWORDS.items())
    if ratio < MIN_LANGUAGE_RATIO:
        raise NotesError(NOT_SUPPORTED)
    return language


def split_sentences(text: str, language: str = "en") -> list[str]:
    segmenter = pysbd.Segmenter(language=SEGMENTERS[language], clean=False)
    sentences: list[str] = []
    for block in _join_wrapped_lines(text):
        for sentence in segmenter.segment(block):
            sentences += textwrap.wrap(sentence.strip(), MAX_SENTENCE_CHARS)
    # Headings and stray fragments are useless as evidence.
    return [s for s in sentences if len(s.split()) >= 4]


def load_notes(text: str, limit: int = MAX_CHARS) -> list[str]:
    text = text.replace("\x00", "").strip()
    if not text:
        raise NotesError("That's a bit short. Add at least 8 full sentences.")
    if len(text) > limit:
        raise NotesError(f"That's too long. Keep it under {limit:,} characters.")
    language = detect_language(text)
    sentences = split_sentences(text, language)
    if len(sentences) < MIN_SENTENCES:
        raise NotesError("That's a bit short. Add at least 8 full sentences.")
    return sentences


KINDS = {".pdf": "pdf", ".docx": "docx", ".pptx": "pptx"}
FILES = "PDF, Word (.docx) or PowerPoint (.pptx)"


def load_file(data: bytes, name: str, limit: int = MAX_CHARS) -> list[str]:
    """Reads the file in another process, because only a process can be stopped halfway."""
    too_big = "This file is too big. Use one up to 2 MB and 10 pages."
    unreadable = "We can't read any text in this file. Paste your notes instead."
    kind = KINDS.get(name.lower()[name.rfind("."):] if "." in name else "")
    if kind is None:
        raise NotesError(f"Use a {FILES} file, or paste your notes.")
    if len(data) > MAX_FILE_BYTES:
        raise NotesError(too_big)
    try:
        done = subprocess.run([sys.executable, __file__, kind], input=data, capture_output=True, timeout=PDF_SECONDS)
    except subprocess.TimeoutExpired as error:
        raise NotesError(unreadable) from error
    if done.returncode == TOO_MANY_PAGES:
        raise NotesError(too_big)
    text = done.stdout.decode("utf-8", "replace")
    if done.returncode != 0 or not text.strip():
        raise NotesError(unreadable)
    return load_notes(text, limit)


def load_pdf(data: bytes, limit: int = MAX_CHARS) -> list[str]:
    return load_file(data, "notes.pdf", limit)


def _pdf_text(data: bytes) -> str:
    reader = PdfReader(io.BytesIO(data))
    if len(reader.pages) > MAX_PDF_PAGES:
        sys.exit(TOO_MANY_PAGES)
    contents = [page.get_contents() for page in reader.pages]
    if sum(len(c.get_data()) for c in contents if c is not None) > MAX_PDF_CONTENT:
        sys.exit(1)  # a few KB can unpack into minutes of work
    text = ""
    for page in reader.pages:
        text += page.extract_text() + "\n"
        if len(text) > MAX_LONG_CHARS:  # already too long for load_notes: no need to read the rest
            break
    return text


def _xml_paragraphs(xml: str, paragraph: str, piece: str) -> list[str]:
    """The text of every paragraph. Read with patterns, so that nothing in the file is ever parsed as XML."""
    lines = []
    for block in re.findall(rf"<{paragraph}[ >].*?</{paragraph}>", xml, re.DOTALL):
        block = re.sub(r"<(?:w:tab|w:br|a:br)\b[^>]*/>", f"<{piece}> </{piece}>", block)
        lines.append("".join(html.unescape(t) for t in re.findall(rf"<{piece}(?:\s[^>]*)?>(.*?)</{piece}>", block, re.DOTALL)))
    return lines


def _unzipped(archive: zipfile.ZipFile, name: str) -> str:
    with archive.open(name) as part:
        data = part.read(MAX_XML_BYTES + 1)  # reading a limited amount is what stops a zip bomb
    if len(data) > MAX_XML_BYTES:
        sys.exit(1)
    return data.decode("utf-8", "replace")


def _docx_text(data: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        return "\n".join(_xml_paragraphs(_unzipped(archive, "word/document.xml"), "w:p", "w:t"))


def _pptx_text(data: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        slides = sorted((n for n in archive.namelist() if re.fullmatch(r"ppt/slides/slide\d+\.xml", n)), key=lambda n: int(re.findall(r"\d+", n)[0]))
        if len(slides) > MAX_PDF_PAGES * 3:
            sys.exit(TOO_MANY_PAGES)
        return "\n\n".join("\n".join(_xml_paragraphs(_unzipped(archive, name), "a:p", "a:t")) for name in slides)


def _read_file(kind: str) -> None:
    """The other process: a file comes in through stdin and its text goes out through stdout."""
    try:
        import resource  # not on Windows

        resource.setrlimit(resource.RLIMIT_AS, (PDF_MEMORY, PDF_MEMORY))
    except ImportError:
        pass
    text = {"pdf": _pdf_text, "docx": _docx_text, "pptx": _pptx_text}[kind](sys.stdin.buffer.read())
    sys.stdout.buffer.write(text[:MAX_LONG_CHARS].encode("utf-8", "replace"))


if __name__ == "__main__":
    _read_file(sys.argv[1])
