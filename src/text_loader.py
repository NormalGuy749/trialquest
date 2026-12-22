"""Turns pasted notes, a PDF, a Word file or a PowerPoint file into a clean list of sentences."""
import html
import io
import re
import subprocess
import sys
import textwrap
import zipfile
from collections import Counter

import pysbd
from pypdf import PdfReader
from pypdf.errors import DependencyError, FileNotDecryptedError

MAX_CHARS = 50_000  # what 10 full pages take
MIN_SENTENCES = 8
MIN_WORDS = 4  # a shorter line proves nothing by itself
MAX_SENTENCE_CHARS = 500  # a proof is shown whole; only a text without full stops is ever cut
MAX_FILE_BYTES = 2 * 1024 * 1024  # of a PDF, which is read whole
MAX_OFFICE_BYTES = 8 * 1024 * 1024  # of Word and PowerPoint: only their text is unpacked, and never the photos
MAX_PDF_PAGES = 10
MAX_SLIDES = 30
PDF_SECONDS = 20  # notes are read in a second or two; a crafted file can keep the CPU busy for minutes
PDF_MEMORY = 512 * 1024 * 1024
MAX_PDF_CONTENT = 1_000_000  # drawing instructions of all the pages, unpacked: pages of notes need far less
MAX_XML_BYTES = 3_000_000  # the text of a Word or PowerPoint file, unpacked: a few pages need far less
MAX_SLIDES_BYTES = 6_000_000  # and all the slides together: 3 MB in each of 30 would take 700 MB of memory
TOO_MANY_PAGES, TOO_COMPLEX, LOCKED = 3, 4, 5  # exit codes of the process that reads the file

# "o" and "§" are bullets of Word when they are copied. They are also a word and a sign of the law: "§ 5".
BULLET = re.compile(r"^\s*(?:[•●▪◦*–-]\s|\d{1,2}[.)]\s|[a-z]\)\s|o(?:\t|\s\s)|§\s(?!\s*\d))\s*")
BARE_DOT = re.compile(r"(?<![\w.])\.(?=[^\W\d_])")  # ".com", ".NET": the splitter loses the words around it
HIDDEN_DOT = "\ue000"
LIGATURES = str.maketrans({"ﬀ": "ff", "ﬁ": "fi", "ﬂ": "fl", "ﬃ": "ffi", "ﬄ": "ffl"})  # single letters in many PDFs
WORD = re.compile(r"[^\W\d_]+")
CLEAR_END = re.compile(r"\w{3,}[.!?]\s+(?=[A-ZÀ-Þ¿¡])")  # not an abbreviation
MAX_PIECE = 2_000
# The words that give a language away. Every list is short on purpose: the notes only have to look like one of them.
STOPWORDS = {
    "en": "the of and is to in that for it with are by from this which when can an not a as do no on",
    "es": "el la los las de que en y es un una por con para se su al como más pero sus lo entre cuando también sobre",
    "fr": "le la les des du de et est un une pour dans que qui par sur avec au aux ce ses cette sont plus ne pas",
    "it": "il lo la gli le di che e è un una per con in del della dei delle nel sono come più anche non si",
    "pt": "o a os as de que e é um uma para com em do da dos das no na são como mais não se ao pelo",
    "de": "der die das und ist ein eine zu in den mit von für auf nicht sich dem des auch als wird sind",
}
# Languages we cannot read, which without these words would pass for one of the six.
OTHER_STOPWORDS = {
    "gl": "o a os as de que e é un unha para con en do da dos das no na non se como máis ao polo pola son súa ten pero polas polos cando hai isto moi nos nas",
    "ca": "el la els les de del dels i que és un una per amb en al als com més no es són seva aquest però o seu",
    "nl": "de het een van en is in dat op te met voor zijn niet aan door die ook wordt worden als bij naar er uit",
    "eu": "eta da du ez bat dira ere baina izan dute edo dituzte den oso beste egiten duen dago",
}
LANGUAGE_NAMES = {"en": "English", "es": "Spanish", "fr": "French", "it": "Italian", "pt": "Portuguese", "de": "German"}
STOPWORDS = {language: frozenset(words.split()) for language, words in STOPWORDS.items()}
OTHER_STOPWORDS = {language: frozenset(words.split()) for language, words in OTHER_STOPWORDS.items()}
# pysbd has no Portuguese: the English rules cut it at the same full stops.
SEGMENTERS = {"en": "en", "es": "es", "fr": "fr", "it": "it", "pt": "en", "de": "de"}
MIN_LANGUAGE_RATIO = 0.08
OTHER_MARGIN = 1.1  # neighbours share many words: Spanish must never be refused as Galician
TOO_SHORT = "I need at least 8 full sentences of 4 words or more. Loose words and titles do not count."
TOO_LONG = "That's too long. Keep it under 50,000 characters, about 10 pages."
NOT_SUPPORTED = "I can't read this language yet. Use notes in English, Spanish, French, Italian, Portuguese or German."

PDF_TOO_BIG = "This PDF is too big: it is over 2 MB. Paste the part you need."
FILE_TOO_BIG = "This file is too big: it is over 8 MB. Paste the part you need."
PDF_TOO_LONG = "This PDF is too big: it has more than 10 pages. Paste the part you need."
SLIDES_TOO_LONG = "This PowerPoint is too big: it has more than 30 slides. Paste the part you need."
FILE_TOO_COMPLEX = "We can't read this file: it is too complex. Paste the part you need."
FILE_LOCKED = "This PDF is locked. Save a copy without a password, or paste your notes."
UNREADABLE = "We can't read any text in this file. Paste your notes instead."


class NotesError(ValueError):
    """The notes cannot be used. The message is shown to the student."""


def _join_wrapped_lines(text: str) -> list[str]:
    """PDFs break lines mid-sentence; bullets, headings and blank lines are real breaks.
    Short bullets go with their heading: "Parts of a cell" and "nucleus" say something only when they are together."""
    blocks: list[str] = []
    previous = ""  # last raw line; empty after a blank line
    full = [" ".join(raw.split()) for raw in text.splitlines() if raw.strip()]
    lowercase = sum(line[0].islower() for line in full) / max(1, len(full))
    # Many lines of wrapped prose start halfway through a sentence. Hardly any of a list does, or all of them when
    # the student never writes capitals nor full stops.
    prose = lowercase > 0.3
    plain_list = lowercase > 0.9 and not re.search(r"[.!?](?:\s|$)", text) and not any(map(BULLET.match, text.splitlines()))
    width = sorted(map(len, full))[int(0.9 * len(full))] if full else 0
    for raw in text.splitlines():
        line = " ".join(raw.split())
        if not line:
            previous = ""
            continue
        bullet = BULLET.match(raw)
        if bullet:
            line = " ".join(raw[bullet.end() :].split())
            if not line:  # the text of this bullet is in the next line
                previous = ""
                continue
        # A line is wrapped where its next word did not fit. The letters of a PDF have different widths, hence the 0.8.
        up_to_next_word = len(previous) + 1 + len(line.split()[0])
        wrapped = (
            previous
            and not bullet
            and not plain_list
            and previous[-1] not in ".!?:;"
            and (line[0].islower() or (len(previous) > 60 if len(full) < 8 else prose and up_to_next_word > 0.8 * width))
        )
        if wrapped:
            # "burgue-" and "ses" are one word, but "Haupt-" and "und Nebensatz" are not.
            if re.search(r"[^\W\d_]-$", previous) and line[0].islower() and not re.match(r"(und|oder|bzw|e|et|y|o|ou|and|or)\b", line):
                blocks[-1] = blocks[-1][:-1] + line
            else:
                blocks[-1] += " " + line
        elif bullet and blocks and len(line.split()) < MIN_WORDS and blocks[-1][-1] not in ".!?":
            blocks[-1] += (" " if blocks[-1][-1] == ":" else ", " if ": " in blocks[-1] else ": ") + line.rstrip(".;,")
        else:
            blocks.append(line)
        previous = line
    return blocks


def detect_language(text: str) -> str:
    words = [w.lower() for w in WORD.findall(text)]
    if not words:
        raise NotesError(NOT_SUPPORTED)

    def best(lists: dict[str, frozenset[str]]) -> tuple[float, str]:
        return max((sum(w in known for w in words) / len(words), name) for name, known in lists.items())

    ratio, language = best(STOPWORDS)
    if best(OTHER_STOPWORDS)[0] > max(MIN_LANGUAGE_RATIO, OTHER_MARGIN * ratio):
        raise NotesError(NOT_SUPPORTED)
    if ratio < MIN_LANGUAGE_RATIO:
        # Technical bullets have few common words. The other languages we could confuse them with have accents.
        if not "".join(words).isascii():
            raise NotesError(NOT_SUPPORTED)
        return language if ratio else "en"
    return language


def language_name(sentences: list[str]) -> str | None:
    """None for a part of the notes with hardly any common words."""
    try:
        return LANGUAGE_NAMES[detect_language(" ".join(sentences))]
    except NotesError:
        return None


def _in_pieces(block: str):
    """The splitter needs far longer for a longer text: 38 s for 50,000 characters chosen to be slow, and 2 s in pieces."""
    while len(block) > MAX_PIECE:
        ends = [match.end() for match in CLEAR_END.finditer(block, 0, MAX_PIECE)]
        cut = ends[-1] if ends else block.rfind(" ", 0, MAX_PIECE) + 1 or MAX_PIECE
        yield block[:cut]
        block = block[cut:]
    yield block


def split_sentences(text: str, language: str = "en") -> list[str]:
    segmenter = pysbd.Segmenter(language=SEGMENTERS[language], clean=False)
    sentences: list[str] = []
    for block in _join_wrapped_lines(text):
        block = BARE_DOT.sub(HIDDEN_DOT, block)
        for sentence in (s for piece in _in_pieces(block) for s in segmenter.segment(piece)):
            sentences += textwrap.wrap(sentence.strip().replace(HIDDEN_DOT, "."), MAX_SENTENCE_CHARS)
    # Headings and stray fragments are useless as evidence.
    return [s for s in sentences if len(s.split()) >= MIN_WORDS]


def load_notes(text: str) -> list[str]:
    text = text.replace("\x00", "").translate(LIGATURES).strip()
    if not text:
        raise NotesError(TOO_SHORT)
    if len(text) > MAX_CHARS:
        raise NotesError(TOO_LONG)
    sentences = split_sentences(text, detect_language(text))
    if len(sentences) < MIN_SENTENCES:
        raise NotesError(TOO_SHORT)
    return sentences


KINDS = {".pdf": "pdf", ".docx": "docx", ".pptx": "pptx"}
FILES = "PDF, Word (.docx) or PowerPoint (.pptx)"


def load_file(data: bytes, name: str) -> list[str]:
    """Reads the file in another process, because only a process can be stopped halfway."""
    kind = KINDS.get(name.lower()[name.rfind("."):] if "." in name else "")
    if kind is None:
        raise NotesError(f"Use a {FILES} file, or paste your notes.")
    if len(data) > (MAX_FILE_BYTES if kind == "pdf" else MAX_OFFICE_BYTES):
        raise NotesError(PDF_TOO_BIG if kind == "pdf" else FILE_TOO_BIG)
    try:
        done = subprocess.run([sys.executable, __file__, kind], input=data, capture_output=True, timeout=PDF_SECONDS)
    except subprocess.TimeoutExpired as error:
        raise NotesError(FILE_TOO_COMPLEX) from error
    known = {TOO_MANY_PAGES: PDF_TOO_LONG if kind == "pdf" else SLIDES_TOO_LONG, TOO_COMPLEX: FILE_TOO_COMPLEX, LOCKED: FILE_LOCKED}
    if done.returncode in known:
        raise NotesError(known[done.returncode])
    text = done.stdout.decode("utf-8", "replace")
    if done.returncode != 0 or not text.strip():
        raise NotesError(UNREADABLE)
    return load_notes(text)


def _without_headers(pages: list[str]) -> str:
    """Drops the first and last lines that come back page after page, such as a title or "Page 1 of 2"."""
    def key(line: str) -> str:
        return re.sub(r"\d+", "#", " ".join(line.split()))

    split = [page.splitlines() for page in pages]
    edges = []  # the places of the first and last two lines with text of each page
    for lines in split:
        solid = [i for i, line in enumerate(lines) if line.strip()]
        edges.append({*solid[:2], *solid[-2:]})
    times = Counter(k for lines, places in zip(split, edges) for k in {key(lines[i]) for i in places})
    again = {k for k, n in times.items() if n > 1 and n > len(pages) / 2}
    return "".join(
        line + "\n" for lines, places in zip(split, edges) for i, line in enumerate(lines) if i not in places or key(line) not in again
    )


def _pdf_text(data: bytes) -> str:
    try:
        reader = PdfReader(io.BytesIO(data))
        if len(reader.pages) > MAX_PDF_PAGES:
            sys.exit(TOO_MANY_PAGES)
        contents = [page.get_contents() for page in reader.pages]
        if sum(len(c.get_data()) for c in contents if c is not None) > MAX_PDF_CONTENT:
            sys.exit(TOO_COMPLEX)  # a few KB can unpack into minutes of work
        pages, size = [], 0
        for page in reader.pages:
            pages.append(page.extract_text())
            size += len(pages[-1])
            if size > MAX_CHARS:  # already too long for load_notes: no need to read the rest
                return "\n".join(pages)
        return _without_headers(pages)
    except (FileNotDecryptedError, DependencyError):  # the second one: a kind of lock that needs one more library
        sys.exit(LOCKED)


def _xml_paragraphs(xml: str) -> list[str]:
    """The text of every paragraph. Read tag by tag, so that nothing in the file is ever parsed as XML and a broken
    one takes no longer than a good one."""
    lines: list[str] = []
    open_ones: list[list[str]] = []  # a text box is a paragraph inside another
    skipping = reading = False
    for match in re.finditer(r"<([^<>]*)>([^<]*)", xml):
        name = (match[1].split(None, 1) or [""])[0]
        if match[1].endswith("/"):  # it has nothing inside
            if open_ones and not skipping:
                open_ones[-1].append(EMPTY_TAGS.get(name.rstrip("/"), ""))
        elif name.strip("/") == "mc:Fallback":  # the same text box again, for old programs
            skipping = name[0] != "/"
        elif skipping:
            continue
        elif name in ("w:p", "a:p"):
            open_ones.append([])
        elif name in ("/w:p", "/a:p") and open_ones:
            lines.append(re.sub(r"\^\((\w?)\)", lambda m: m[1] and f"^{m[1]}", "".join(open_ones.pop())))  # "^2" needs no brackets
        elif open_ones:
            if name.lstrip("/") in ("w:t", "a:t", "m:t"):
                reading = name[0] != "/"
            open_ones[-1].append(FORMULA_TAGS.get(name, "") + (html.unescape(match[2]) if reading else ""))
    return lines


EMPTY_TAGS = {"w:tab": " ", "w:br": " ", "a:br": " ", "w:noBreakHyphen": "-"}
FORMULA_TAGS = {"m:sup": "^(", "/m:sup": ")", "m:num": "(", "/m:num": ")", "m:den": "/(", "/m:den": ")"}


def _unzipped(archive: zipfile.ZipFile, name: str, limit: int = MAX_XML_BYTES) -> str:
    with archive.open(name) as part:
        data = part.read(limit + 1)  # reading a limited amount is what stops a zip bomb
    if len(data) > limit:
        sys.exit(TOO_COMPLEX)
    return data.decode("utf-8", "replace")


def _docx_text(data: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        return "\n\n".join(_xml_paragraphs(_unzipped(archive, "word/document.xml")))


def _pptx_text(data: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        slides = sorted((n for n in archive.namelist() if re.fullmatch(r"ppt/slides/slide\d+\.xml", n)), key=lambda n: int(re.findall(r"\d+", n)[0]))
        if len(slides) > MAX_SLIDES:
            sys.exit(TOO_MANY_PAGES)
        lines, left = [], MAX_SLIDES_BYTES
        for name in slides:
            xml = _unzipped(archive, name, min(left, MAX_XML_BYTES))
            left -= len(xml)
            lines += _xml_paragraphs(xml)
        return "\n\n".join(lines)


def _read_file(kind: str) -> None:
    """The other process: a file comes in through stdin and its text goes out through stdout."""
    try:
        import resource  # not on Windows

        resource.setrlimit(resource.RLIMIT_AS, (PDF_MEMORY, PDF_MEMORY))
    except ImportError:
        pass
    text = {"pdf": _pdf_text, "docx": _docx_text, "pptx": _pptx_text}[kind](sys.stdin.buffer.read())
    # One more than the limit, so that a longer file is refused and never cut without a word.
    sys.stdout.buffer.write(text[: MAX_CHARS + 1].encode("utf-8", "replace"))


if __name__ == "__main__":
    _read_file(sys.argv[1])
