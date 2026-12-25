"""The web server: creates quests, checks every answer and never reveals one too early."""
import asyncio
import ipaddress
import json
import logging
import os
import random
import time
import uuid
from collections import Counter
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path
from urllib.parse import urlsplit
from typing import Callable, Literal

import httpx
from dotenv import load_dotenv
from fastapi import FastAPI, File, Form, HTTPException, Query, Request, Response, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from ai_engine import GenerationError, QuotaError, answer_from_notes, build_quest, explain_mistake, grade_reason
from schemas import BATCH, MAX_QUESTIONS, MIN_QUESTIONS, Feedback, Kind, More, Question, QuestPack, QuestPublic, public
from text_loader import (
    FILE_TOO_BIG,
    LANGUAGE_NAMES,
    MAX_OFFICE_BYTES,
    NotesError,
    detect_language,
    language_name,
    load_file,
    load_notes,
)

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s %(message)s")
logging.getLogger("httpx").setLevel(logging.WARNING)
log = logging.getLogger("trialquest")

load_dotenv()
HERE = Path(__file__).parent
# Accounts are optional: without these two, everybody plays as a guest. The key is the public one.
SUPABASE_URL = os.getenv("SUPABASE_URL", "").rstrip("/")
SUPABASE_KEY = os.getenv("SUPABASE_PUBLISHABLE_KEY", "")
ACCOUNTS = bool(SUPABASE_URL and SUPABASE_KEY)
SUPABASE_FROM_SERVER = os.getenv("SUPABASE_SERVER_URL", SUPABASE_URL)  # inside Docker it has another address
SESSION_SECONDS = 60 * 60
MAX_SESSIONS = 500
MAX_SESSIONS_PER_VISITOR = 20  # so that one person cannot push everybody else's games out
MAX_BODY_BYTES = 1024 * 1024
MAX_UPLOAD_BYTES = MAX_OFFICE_BYTES + 100_000  # the file, and what the form adds around it
# Every model of the free AI takes 100 requests and 200,000 tokens a day. A part of a game takes one request of the
# writer, one of the checker and two of the judge. The judge also reads the reasons, and the checker does when the judge
# cannot. Between those two there are 200 requests: 35 parts take 35 + 70, and 95 are left for the reasons.
# With no quota left, students pick the reason.
MAX_QUESTS_PER_DAY = 35  # each part of a long game counts as one
MAX_QUESTS_PER_VISITOR = 5  # and as many next parts. With an account, or when there are no accounts
MAX_QUESTS_PER_GUEST = 4 if ACCOUNTS else MAX_QUESTS_PER_VISITOR
MAX_REASONS_PER_DAY = 95
MAX_REASONS_PER_VISITOR = 40  # two games of 20, so that two addresses cannot use up the day
MAX_CHATS_PER_ACCOUNT = 10
MAX_CHATS_PER_DAY = 60
MAX_FAILURES_PER_VISITOR = 3  # a failed game costs AI quota too, even if it does not count as one of theirs
MAX_PDFS_PER_VISITOR = 10
PDF_SLOT = asyncio.Semaphore(1)  # one file at a time: a heavy one must not take all the memory
TEXT_SLOTS = asyncio.Semaphore(2)  # a text made to be slow takes seconds, and must not stop the games of the others
WINDOW = 40  # sentences the AI reads in one go: the cost of a part stays the same however long the notes are
MAX_WINDOW_CHARS = 7_000
ENOUGH = 8  # sentences to choose from: with fewer new ones, the ones asked longest ago come back. With 12, short notes repeated at once
MAX_ASKED = 60  # what the browser may say that it has already played
RUN = 8  # sentences in a row, so that the AI sees each idea complete

TOO_BIG = FILE_TOO_BIG
NO_KEY = "This server has no AI key. Add a Groq key in .env to play with your own notes."
NO_QUOTA = "The free AI is busy right now. Try again in a while, or play a ready-made deck."
NO_QUOTA_TODAY = "We can't take more notes today. Come back tomorrow, or play a ready-made deck."
NO_QUOTA_LEFT = "You have used all your games for today. Play your saved decks or a ready-made one."
NO_PDFS = "You have sent many files today. Paste your notes instead."
AI_FAILED = "That didn't work. Try again, or play a ready-made deck."
EXPIRED = "This game has expired. Start a new one."

SECURITY_HEADERS = {
    "Content-Security-Policy": (
        "default-src 'self'; "
        f"connect-src 'self' {SUPABASE_URL if ACCOUNTS else ''}; "
        "frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
    ),
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-cache",  # ask every time, or a browser can mix old files with new ones
    "Referrer-Policy": "no-referrer",
    "Strict-Transport-Security": "max-age=31536000",
}


# --- Content ----------------------------------------------------------------


def load_samples() -> dict[str, tuple[list[str], QuestPack]]:
    samples = {}
    for path in sorted((HERE / "samples").glob("*.json")):
        sentences = load_notes(path.with_suffix(".txt").read_text(encoding="utf-8"))
        pack = QuestPack.model_validate_json(path.read_text(encoding="utf-8"), context={"sentences": sentences})
        samples[path.stem] = (sentences, pack)
    return samples


SAMPLES = load_samples()
# The practice game of the tutorial: it is not in the list. Its reasons are picked from three cards, except the last one, which is written.
GUIDED = "first-steps"  # there is one in each language of the page: "first-steps-es"
# The notes of "Try an example". Their first questions are already written, so the example works without the AI.
EXAMPLE = "seasons"


def in_language(sample_id: str) -> tuple[str, str]:
    """"phishing-es" is the topic "phishing" in Spanish. Without an ending, it is in English."""
    base, _, end = sample_id.rpartition("-")
    return (base, end) if base and len(end) == 2 else (sample_id, "en")


# --- Sessions ---------------------------------------------------------------
# They live in memory: a restart ends every game. Only `async` endpoints touch them, and never
# across an `await`, so two requests cannot change the same game at once.


@dataclass
class TurnState:
    step: str = "answer"  # then "why", or "explain" in the last question, and "done"
    replies: dict[str, tuple[int | str, dict]] = field(default_factory=dict)
    reported: bool = False


@dataclass
class Session:
    sentences: list[str]
    pack: QuestPack
    is_sample: bool
    used: float  # the last time that the student did something
    turns: list[TurnState]
    guided: bool = False
    planned: int = 0  # how many questions the game will have
    writing: bool = False  # a next part is being written
    failures: int = 0
    owner: str = ""  # who started it: an account or an address
    most_parts: int = 0  # how many next parts its owner may have written in a day
    asked: list[tuple[str, int]] = field(default_factory=list)  # in the games before this one


SESSIONS: dict[str, Session] = {}


def language_of(sentences: list[str]) -> str:
    try:
        return detect_language(" ".join(sentences))
    except NotesError:
        return "en"


def unseen_first(kinds: list[Kind], count: int, seen: list[int]) -> list[int]:
    """The cards the student has not played yet, and then the others in the order that the browser sends."""
    new = [n for n in range(len(kinds)) if n not in seen]
    random.shuffle(new)
    # One of each kind before a second one of any.
    turn = Counter()
    turns = {}
    for n in new:
        turns[n] = turn[kinds[n]]
        turn[kinds[n]] += 1
    new.sort(key=turns.get)
    old = [n for n in dict.fromkeys(seen) if n < len(kinds)]
    return sorted([*new, *old][:count])


def asked_before(given: list[str], sentences: list[str]) -> list[tuple[str, int]]:
    """The browser sends "KIND sentence" for each question it has saved, the oldest first. What is no longer in the notes is left out."""
    places = {sentence: i for i, sentence in enumerate(sentences, 1)}
    pairs = [item.partition(" ")[::2] for item in given[-MAX_ASKED:]]
    return [(kind, places[sentence]) for kind, sentence in pairs if sentence in places]


def still_free(total: int, asked: list[int]) -> list[int]:
    """The sentences that no question has used. If they are few, also the ones used longest ago."""
    last = {n: when for when, n in enumerate(asked)}
    new = [n for n in range(1, total + 1) if n not in last]
    return sorted(new + sorted(last, key=last.get)[: max(0, ENOUGH - len(new))])


def spread(free: list[int], sentences: list[str]) -> list[int]:
    """The sentences for one part of the game. Long notes are read all over, in runs, and not only at the start."""
    average = sum(len(sentences[i - 1]) for i in free) / len(free)
    size = min(WINDOW, int(MAX_WINDOW_CHARS / average))
    if len(free) <= size:
        return free
    runs = max(1, size // RUN)
    edges = [round(i * len(free) / runs) for i in range(runs + 1)]
    chosen = []
    for a, b in zip(edges, edges[1:]):
        start = random.randint(a, max(a, b - RUN))
        chosen += free[start : min(b, start + RUN)]
    return chosen


async def write_part(sentences: list[str], free: list[int], fewest: int) -> QuestPack:
    """Questions about some of the `free` sentences, with the numbers that those have in the whole notes."""
    chosen = spread(free, sentences)
    pack = await with_ai(build_quest, [sentences[i - 1] for i in chosen], fewest)
    moved = [q.model_copy(update={"source_sentence_id": chosen[q.source_sentence_id - 1]}) for q in pack.questions]
    return pack.model_copy(update={"questions": moved})


def fresh_quota() -> dict:
    counters = {name: Counter() for name in ("visitors", "explainers", "failed", "parts", "pdfs", "chatters")}
    return {"day": date.today(), "used": 0, "explained": 0, "chats": 0, **counters}


quota = fresh_quota()


def start_session(
    sentences: list[str], pack: QuestPack, is_sample: bool, count: int, owner: str,
    guided: bool = False, planned: int = 0, most_parts: int = 0, seen: list[int] | tuple = (),
    asked: list[tuple[str, int]] | tuple = (),
) -> QuestPublic:
    kinds = [q.kind for q in pack.questions]
    kept = unseen_first(kinds, len(kinds) if guided else count, seen)
    pack = pack.model_copy(update={"questions": [pack.questions[i] for i in kept]})
    now = time.monotonic()
    for key in [k for k, s in SESSIONS.items() if now - s.used > SESSION_SECONDS]:
        del SESSIONS[key]
    theirs = [k for k, s in SESSIONS.items() if s.owner == owner]
    for key in theirs[: max(0, len(theirs) - MAX_SESSIONS_PER_VISITOR + 1)]:
        del SESSIONS[key]
    while len(SESSIONS) >= MAX_SESSIONS:
        del SESSIONS[next(iter(SESSIONS))]  # the one that nobody has used for longest
    quest_id = uuid.uuid4().hex
    planned = max(planned, len(pack.questions))
    turns = [TurnState() for _ in pack.questions]
    SESSIONS[quest_id] = Session(
        sentences, pack, is_sample, now, turns, guided, planned, owner=owner, most_parts=most_parts, asked=list(asked)
    )
    return QuestPublic(
        quest_id=quest_id, topic=pack.topic, questions=public(pack.questions), planned=planned,
        language=language_of(sentences), numbers=kept if is_sample and not guided else None, checks=pack.checks,
    )


def find_session(quest_id: str) -> Session:
    session = SESSIONS.get(quest_id)
    now = time.monotonic()
    if session is None or now - session.used > SESSION_SECONDS:
        raise HTTPException(404, EXPIRED)
    session.used = now
    SESSIONS[quest_id] = SESSIONS.pop(quest_id)  # to the end: the first ones are the first to be deleted
    return session


def new_day() -> None:
    if quota["day"] != date.today():
        quota.update(fresh_quota())


async def account_of(request: Request) -> str | None:
    """The id of the student's account. Supabase checks the token, so a fake or old one counts as a guest."""
    token = request.headers.get("authorization", "")
    if not (ACCOUNTS and token.startswith("Bearer ")):
        return None
    try:
        async with httpx.AsyncClient(timeout=5) as client:
            url = f"{SUPABASE_FROM_SERVER}/auth/v1/user"
            response = await client.get(url, headers={"apikey": SUPABASE_KEY, "Authorization": token})
        return response.json()["id"] if response.status_code == 200 else None
    except (httpx.HTTPError, ValueError, KeyError):
        log.warning("could not check an account")
        return None


def visitor_of(request: Request, account: str | None = None) -> str:
    """Who the daily limits count. Render is behind Cloudflare, which sets the header and rejects requests that fake it."""
    if account:
        return f"account {account}"
    address = request.headers.get("cf-connecting-ip") or (request.client.host if request.client else "unknown")
    try:
        # One home gets millions of IPv6 addresses, all with the same first half.
        return str(ipaddress.ip_network((address, 64), strict=False)) if ":" in address else address
    except ValueError:
        return address


def use_quota(visitor: str, limit: int) -> None:
    new_day()
    if quota["visitors"][visitor] >= limit:
        raise HTTPException(429, NO_QUOTA_LEFT)
    if quota["used"] >= MAX_QUESTS_PER_DAY or quota["failed"][visitor] >= MAX_FAILURES_PER_VISITOR:
        raise HTTPException(429, NO_QUOTA_TODAY)
    quota["used"] += 1
    quota["visitors"][visitor] += 1


# --- Rules of the game --------------------------------------------------------
# Every question has two steps: the answer, and then why. The student writes why, and picks it only when the AI cannot read.


def solution(session: Session, question: Question) -> dict:
    """What the student sees once the question is over."""
    at = question.source_sentence_id - 1
    return {
        "reason": question.reasons[question.right_reason],
        "quote": session.sentences[at],
        # The sentences around the proof, so that the student sees it inside their own notes.
        "before": session.sentences[at - 1] if at > 0 else "",
        "after": session.sentences[at + 1] if at + 1 < len(session.sentences) else "",
        "error_type": question.error_type,
    }


def statement_of(question: Question) -> str:
    """The question in words, for the AI that reads the student's reason."""
    if question.kind is Kind.TRUE_FALSE:
        return f"True or false: {question.prompt}"
    if question.kind is Kind.FIND_FALSE:
        return "Which of these sentences is false? " + " / ".join(question.options)
    if question.kind is Kind.FIND_MISTAKE:
        return f"Which part of this false sentence is a mistake? {question.prompt}"
    return question.prompt


def has_key() -> bool:
    return os.getenv("GROQ_API_KEY", "") not in ("", "your_groq_key_here")  # the one of .env.example


def reasons_left(visitor: str) -> bool:
    """Reading a written reason uses the AI, so it has its own daily limit."""
    new_day()
    if not has_key() or quota["explained"] >= MAX_REASONS_PER_DAY:
        return False
    return quota["explainers"][visitor] < MAX_REASONS_PER_VISITOR


def may_explain(visitor: str) -> bool:
    """Takes one of the day's written reasons, if there is one left."""
    if not reasons_left(visitor):
        return False
    quota["explained"] += 1
    quota["explainers"][visitor] += 1
    return True


def give_back(visitor: str) -> None:
    """The AI failed, so it does not count."""
    quota["explained"] -= 1
    quota["explainers"][visitor] -= 1


async def with_ai(work: Callable, *given):
    """Calls the AI. A failure that nobody expected, such as an empty reply, is one more failure and never an error 500."""
    try:
        return await run_in_threadpool(work, *given)
    except GenerationError:
        raise
    except Exception as error:
        log.error("the AI failed with %s", type(error).__name__)  # its message could have texts of the student
        raise GenerationError("unexpected failure") from error


async def read_reason(visitor: str, *given: str | None) -> Feedback | None:
    """What the AI says about a written reason, or None when it cannot read it."""
    if not may_explain(visitor):
        return None
    try:
        return await with_ai(grade_reason, *given)
    except GenerationError:
        give_back(visitor)
        return None


# --- API ----------------------------------------------------------------------

app = FastAPI(title="TrialQuest", docs_url=None, redoc_url=None, openapi_url=None)


def from_another_site(request: Request) -> bool:
    """A page of somebody else could spend the free AI from the browsers of its visitors. Old browsers and
    programs do not say where a request comes from, and they can pass."""
    if site := request.headers.get("sec-fetch-site"):
        return site == "cross-site"
    origin = request.headers.get("origin", "null")
    return origin != "null" and urlsplit(origin).netloc != request.headers.get("host")


@app.middleware("http")
async def protect(request: Request, call_next):
    if request.method == "POST":
        if from_another_site(request):
            return JSONResponse({"detail": "This request comes from another website."}, 403)
        size = request.headers.get("content-length", "")
        if not size.isdecimal():
            return JSONResponse({"detail": "Content-Length is required."}, 411)
        if int(size) > (MAX_UPLOAD_BYTES if request.url.path == "/api/quest" else MAX_BODY_BYTES):
            return JSONResponse({"detail": TOO_BIG}, 413)
    response = await call_next(request)
    response.headers.update(SECURITY_HEADERS)
    return response


@app.get("/health")
async def health() -> dict:
    return {"status": "ok"}


@app.get("/api/config")
async def config() -> dict:
    return {"url": SUPABASE_URL, "key": SUPABASE_KEY} if ACCOUNTS else {}


@app.get("/api/samples")
async def samples() -> list[dict]:
    """Every topic in every language it has. The page shows the ones in its language."""
    found = [(key, *in_language(key), pack) for key, (_, pack) in SAMPLES.items()]
    return [
        {"id": key, "base": base, "language": language, "title": pack.topic, "cards": len(pack.questions)}
        for key, base, language, pack in found
        if base not in (EXAMPLE, GUIDED)
    ]


@app.get("/api/example")
async def example(language: str = Query("en", max_length=2)) -> dict:
    sentences, pack = SAMPLES.get(f"{EXAMPLE}-{language}", SAMPLES[EXAMPLE])
    return {"title": pack.topic, "text": "\n".join(sentences)}


@app.post("/api/samples/{sample_id}")
async def play_sample(
    request: Request, sample_id: str, count: int = Query(BATCH, ge=MIN_QUESTIONS, le=MAX_QUESTIONS), seen: str = Query("", max_length=100)
) -> QuestPublic:
    """`seen` has the numbers of the cards already played, the ones to repeat first at the front."""
    if sample_id not in SAMPLES:
        raise HTTPException(404, "We don't have that topic.")
    guided = sample_id.startswith(GUIDED)
    numbers = [int(n) for n in seen.split(",") if n.isdecimal()]
    return start_session(*SAMPLES[sample_id], is_sample=True, count=count, owner=visitor_of(request), guided=guided, seen=numbers)


@app.post("/api/quest")
async def create_quest(
    request: Request,
    response: Response,
    text: str = Form(""),
    file: UploadFile | None = File(None),
    count: int = Form(BATCH, ge=MIN_QUESTIONS, le=MAX_QUESTIONS),
    asked: list[str] = Form([]),
) -> QuestPublic:
    account = await account_of(request)
    visitor = visitor_of(request, account)
    try:
        if file is not None:
            new_day()
            if quota["pdfs"][visitor] >= MAX_PDFS_PER_VISITOR:  # before reading it: that is the costly part
                raise HTTPException(429, NO_PDFS)
            quota["pdfs"][visitor] += 1
            async with PDF_SLOT:
                sentences = await run_in_threadpool(load_file, await file.read(), file.filename or "")
        else:
            async with TEXT_SLOTS:
                sentences = await run_in_threadpool(load_notes, text)
    except NotesError as error:
        raise HTTPException(400, str(error)) from error
    before = asked_before(asked, sentences)
    limit = MAX_QUESTS_PER_VISITOR if account else MAX_QUESTS_PER_GUEST
    ready = next((pack for key, (known, pack) in SAMPLES.items() if in_language(key)[0] == EXAMPLE and known == sentences), None)
    if ready:
        new_day()
        pack = ready
    elif not has_key():
        raise HTTPException(503, NO_KEY)
    else:
        use_quota(visitor, limit)
        try:
            pack = await write_part(sentences, still_free(len(sentences), [n for _, n in before]), MIN_QUESTIONS)
            new = [q for q in pack.questions if (q.kind, q.source_sentence_id) not in before]
            if len(new) >= MIN_QUESTIONS:
                pack = pack.model_copy(update={"questions": new})
        except QuotaError as error:  # the free AI is busy: nobody loses anything
            quota["visitors"][visitor] -= 1
            quota["used"] -= 1
            raise HTTPException(429, NO_QUOTA) from error
        except GenerationError as error:
            quota["visitors"][visitor] -= 1  # our failure, not theirs
            quota["failed"][visitor] += 1
            raise HTTPException(502, AI_FAILED) from error
    response.headers["RateLimit-Remaining"] = str(limit - quota["visitors"][visitor])
    # The game has the questions that the student asked for. The ones still missing are written while they play.
    most_parts = limit
    planned = max(min(count, len(pack.questions)), min(count, BATCH * (1 + max(0, most_parts - quota["parts"][visitor]))))
    # The oldest first: they are the ones to repeat when there is nothing new.
    seen = sorted((n for n, q in enumerate(pack.questions) if (q.kind, q.source_sentence_id) in before), key=lambda n: before.index((pack.questions[n].kind, pack.questions[n].source_sentence_id)))
    quest = start_session(
        sentences, pack, is_sample=False, count=count, owner=visitor, planned=planned, most_parts=most_parts, seen=seen, asked=before
    )
    if file is not None:
        quest.notes = "\n".join(sentences)
    return quest


@app.post("/api/quest/{quest_id}/more")
async def more(quest_id: str, have: int | None = Query(None, ge=0, le=MAX_QUESTIONS)) -> More:
    """Writes the next part of a long game, first from sentences that no question has used yet."""
    session = find_session(quest_id)
    if have is not None and have < len(session.turns):  # the browser missed a part that is already written
        return More(questions=public(session.pack.questions[have:]), planned=session.planned)
    if session.writing:
        raise HTTPException(409, "The next questions are already being written.")
    have = len(session.turns)
    # Short notes: the same sentences, asked in another way.
    free = still_free(len(session.sentences), [n for _, n in session.asked] + [q.source_sentence_id for q in session.pack.questions])
    new_day()
    spent = quota["used"] >= MAX_QUESTS_PER_DAY or quota["parts"][session.owner] >= session.most_parts
    if have >= session.planned or spent:
        session.planned = have  # the game ends with what it has
        return More(questions=[], planned=have)
    quota["used"] += 1
    quota["parts"][session.owner] += 1
    session.writing = True
    try:
        pack = await write_part(session.sentences, free, 1)
        asked = {(q.kind, q.source_sentence_id) for q in session.pack.questions}
        new = [q for q in pack.questions if (q.kind, q.source_sentence_id) not in asked]
        new.sort(key=lambda q: (q.kind, q.source_sentence_id) in session.asked)  # the ones of other games, last
        new = new[: session.planned - have]
        if not new:
            raise GenerationError("every question was already asked")
    except GenerationError as error:
        quota["used"] -= 1
        quota["parts"][session.owner] -= 1
        if isinstance(error, QuotaError):  # the minute of free quota: the browser asks again later
            raise HTTPException(429, NO_QUOTA) from error
        session.failures += 1
        if session.failures < 3:
            raise HTTPException(502, AI_FAILED) from error
        session.planned = have
        return More(questions=[], planned=have)
    finally:
        session.writing = False
    session.failures = 0
    session.pack = session.pack.model_copy(update={"questions": [*session.pack.questions, *new]})
    session.turns.extend(TurnState() for _ in new)
    return More(questions=public(new), planned=session.planned, checks=pack.checks)


class Turn(BaseModel):
    index: int = Field(ge=0, lt=MAX_QUESTIONS)


class Choice(Turn):
    step: Literal["answer", "why"]
    choice: int = Field(ge=0, lt=8)
    write: bool = True  # whether the student wants to write this reason or to pick it


class Explanation(Turn):
    text: str = Field(max_length=400)
    skip: bool = False  # "I don't know": it shows the reason without using the AI


def find_turn(quest_id: str, index: int) -> tuple[Session, Question, TurnState]:
    session = find_session(quest_id)
    if index >= len(session.turns):
        raise HTTPException(422, "This question does not exist.")
    return session, session.pack.questions[index], session.turns[index]


def already_sent(state: TurnState, step: str) -> dict | None:
    """The browser did not get the reply. It gets the same one again, with what the student gave the first time: only that counts."""
    if step not in state.replies:
        return None
    given, reply = state.replies[step]
    return {**reply, "given": given}


def check_open(session: Session, body: Turn, state: TurnState, step: str) -> None:
    if step == "explain" and state.step == "reading":
        raise HTTPException(409, "I am still reading your reason. Try again in a few seconds.")
    if state.step != step or any(turn.step != "done" for turn in session.turns[: body.index]):
        raise HTTPException(409, "This step is not open yet.")


@app.post("/api/quest/{quest_id}/answer")
async def answer(request: Request, quest_id: str, body: Choice) -> dict:
    session, question, state = find_turn(quest_id, body.index)
    if reply := already_sent(state, body.step):
        return reply
    check_open(session, body, state, body.step)
    if body.step == "answer":
        if body.choice >= len(question.options):
            raise HTTPException(422, "This option does not exist.")
        right = question.right_option
        written = body.write and reasons_left(visitor_of(request)) and (not session.guided or body.index == len(session.turns) - 1)
        state.step = "explain" if written else "why"
        reply = {"reasons": None if written else question.reasons}
    else:
        if body.choice >= len(question.reasons):
            raise HTTPException(422, "This option does not exist.")
        right = question.right_reason
        state.step = "done"
        reply = solution(session, question)
    reply |= {"correct": body.choice == right, "right": right}
    state.replies[body.step] = (body.choice, reply)
    return reply


@app.post("/api/quest/{quest_id}/explain")
async def explain(request: Request, quest_id: str, body: Explanation) -> dict:
    session, question, state = find_turn(quest_id, body.index)
    text = body.text.strip()
    if reply := already_sent(state, "explain"):
        return reply
    check_open(session, body, state, "explain")
    if not text and not body.skip:
        raise HTTPException(422, "Write your reason first.")
    state.step = "reading"  # so that a second request cannot come in during the wait
    feedback = Feedback(understood="", missing="", verdict="NOT_YET") if body.skip else None
    visitor = visitor_of(request)
    if not feedback:
        given = question.options[question.right_option]
        told = solution(session, question)
        try:
            feedback = await read_reason(
                visitor, statement_of(question), given, told["reason"], told["quote"], text, language_name(session.sentences)
            )
        except BaseException:
            state.step = "explain"
            raise
    if feedback:
        state.step = "done"
        # The browser keeps the reasons, to ask for them again in a review.
        shown = {"reasons": question.reasons, "right": question.right_reason}
        reply = {**feedback.model_dump(), **solution(session, question), **shown}
    else:
        # Without the AI the game goes on: the student picks the reason instead of writing it.
        state.step = "why"
        reply = {"reasons": question.reasons}
    state.replies["explain"] = (text, reply)
    return reply


class LooseReason(BaseModel):
    """A question of a review or of a saved deck. Those games live in the browser, so it sends all that the AI needs."""

    statement: str = Field(min_length=1, max_length=1500)
    answer: str = Field(min_length=1, max_length=500)
    reason: str = Field(min_length=1, max_length=500)
    quote: str = Field(min_length=1, max_length=1000)
    text: str = Field(min_length=1, max_length=400)
    language: Literal["en", "es", "fr", "it", "pt", "de"]


@app.post("/api/explain")
async def explain_loose(request: Request, body: LooseReason) -> dict:
    text = body.text.strip()
    if not text:
        raise HTTPException(422, "Write your reason first.")
    feedback = await read_reason(
        visitor_of(request), body.statement, body.answer, body.reason, body.quote, text, LANGUAGE_NAMES[body.language]
    )
    return feedback.model_dump() if feedback else {"unread": True}


class Chat(BaseModel):
    question: str = Field(min_length=1, max_length=300)
    earlier: list[str] = Field(default_factory=list, max_length=6)  # what was said before, oldest first


@app.post("/api/quest/{quest_id}/tutor")
async def tutor(request: Request, quest_id: str, body: Turn) -> dict:
    """Why the choice was wrong. Only after the question is over, so that it can never be a hint."""
    session, question, state = find_turn(quest_id, body.index)
    if state.step != "done":
        raise HTTPException(409, "Finish the question first.")
    if "tutor" in state.replies:
        return state.replies["tutor"][1]
    if "answer" not in state.replies or state.replies["answer"][1]["correct"]:
        raise HTTPException(409, "There is no mistake to explain.")
    if not has_key():
        raise HTTPException(503, AI_FAILED)
    visitor = visitor_of(request)
    if not may_explain(visitor):
        raise HTTPException(429, "You have used all your explanations for today.")
    chosen = question.options[state.replies["answer"][0]]
    try:
        text = await with_ai(
            explain_mistake, statement_of(question), chosen, question.options[question.right_option], solution(session, question)["quote"],
            language_name(session.sentences),
        )
    except GenerationError as error:
        give_back(visitor)
        raise HTTPException(502, AI_FAILED) from error
    reply = {"explanation": text}
    state.replies["tutor"] = (0, reply)
    return reply


@app.post("/api/quest/{quest_id}/chat")
async def chat(request: Request, quest_id: str, body: Chat) -> dict:
    """Questions about the notes of a finished game, for accounts. Every answer shows the sentences it comes from."""
    account = await account_of(request)
    if not account:
        raise HTTPException(401, "Sign in to ask about your notes.")
    session = find_session(quest_id)
    if any(turn.step != "done" for turn in session.turns):
        raise HTTPException(409, "Finish the game first.")
    new_day()
    if quota["chatters"][account] >= MAX_CHATS_PER_ACCOUNT or quota["chats"] >= MAX_CHATS_PER_DAY:
        raise HTTPException(429, "You have used all your questions for today.")
    quota["chatters"][account] += 1
    quota["chats"] += 1
    try:
        answer, sources = await with_ai(answer_from_notes, session.sentences, [said[:600] for said in body.earlier], body.question.strip())
    except GenerationError as error:
        quota["chatters"][account] -= 1
        quota["chats"] -= 1
        raise HTTPException(502, AI_FAILED) from error
    left = MAX_CHATS_PER_ACCOUNT - quota["chatters"][account]
    return {"answer": answer, "sources": [{"n": n, "text": session.sentences[n - 1]} for n in sources], "left": left}


@app.post("/api/quest/{quest_id}/report", status_code=204)
async def report(quest_id: str, body: Turn) -> None:
    session, question, state = find_turn(quest_id, body.index)
    if state.reported:
        return
    state.reported = True
    entry = {"question": body.index, "kind": question.kind.value, "sample": session.is_sample}
    if session.is_sample:  # never log anything that comes from a student's notes
        entry["topic"] = session.pack.topic
    log.warning("report %s", json.dumps(entry))


app.mount("/", StaticFiles(directory=HERE / "static", html=True))
