"""The web server: creates quests, checks every answer and never reveals one too early."""
import asyncio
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
from typing import Annotated, Literal

import httpx
from dotenv import load_dotenv
from fastapi import FastAPI, File, Form, HTTPException, Query, Request, Response, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, StringConstraints

from ai_engine import GenerationError, QuotaError, answer_from_notes, build_quest, explain_mistake, grade_reason
from schemas import BATCH, MAX_QUESTIONS, MIN_QUESTIONS, Kind, More, Question, QuestPack, QuestPublic, public
from text_loader import MAX_CHARS, MAX_LONG_CHARS, NotesError, load_file, load_notes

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
MAX_BODY_BYTES = 3 * 1024 * 1024
MAX_QUESTS_PER_DAY = 25  # what the free AI quota can take; each part of a long game counts as one
MAX_QUESTS_PER_VISITOR = 5  # with an account, or when there are no accounts
MAX_QUESTS_PER_GUEST = 2 if ACCOUNTS else MAX_QUESTS_PER_VISITOR
MAX_REASONS_PER_DAY = 45  # they share the quota of the model that checks the quests
MAX_REASONS_PER_VISITOR = 10
MAX_CHATS_PER_ACCOUNT = 10
MAX_CHATS_PER_DAY = 60
MAX_FAILURES_PER_VISITOR = 3  # a failed game costs AI quota too, even if it does not count as one of theirs
MAX_PDFS_PER_VISITOR = 10
PDF_SLOT = asyncio.Semaphore(1)  # one file at a time: a heavy one must not take all the memory
WINDOW = 40  # sentences the AI reads in one go: the cost of a part stays the same however long the notes are

TOO_BIG = "This file is too big. Use one up to 2 MB and 10 pages."
NO_QUOTA = "We can't take more notes right now. Try one of our topics."
NO_QUOTA_LEFT = "You have used your own notes {} times today. Try one of our topics{}."
NO_PDFS = "You have sent many files today. Paste your notes instead."
AI_FAILED = "That didn't work. Try again, or pick one of our topics."
EXPIRED = "This game has expired. Start a new one."

SECURITY_HEADERS = {
    "Content-Security-Policy": (
        "default-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; "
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
# The practice game of the tutorial: it is not in the list, and its last question has a card to pick instead of a text to write, so it never calls the AI.
GUIDED = "first-steps"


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
    created: float
    turns: list[TurnState]
    guided: bool = False
    planned: int = 0  # how many questions the game will have
    writing: bool = False  # a next part is being written
    failures: int = 0
    owner: str = ""  # who started it: an account or an address
    most_parts: int = 0  # how many next parts its owner may have written in a day


SESSIONS: dict[str, Session] = {}


def fresh_quota() -> dict:
    counters = {name: Counter() for name in ("visitors", "explainers", "failed", "parts", "pdfs", "chatters")}
    return {"day": date.today(), "used": 0, "explained": 0, "chats": 0, **counters}


quota = fresh_quota()


def start_session(
    sentences: list[str], pack: QuestPack, is_sample: bool, count: int, owner: str,
    guided: bool = False, planned: int = 0, most_parts: int = 0,
) -> QuestPublic:
    if not guided and count < len(pack.questions):
        kept = sorted(random.sample(range(len(pack.questions)), count))
        pack = pack.model_copy(update={"questions": [pack.questions[i] for i in kept]})
    now = time.monotonic()
    for key in [k for k, s in SESSIONS.items() if now - s.created > SESSION_SECONDS]:
        del SESSIONS[key]
    theirs = [k for k, s in SESSIONS.items() if s.owner == owner]
    for key in theirs[: max(0, len(theirs) - MAX_SESSIONS_PER_VISITOR + 1)]:
        del SESSIONS[key]
    while len(SESSIONS) >= MAX_SESSIONS:
        del SESSIONS[next(iter(SESSIONS))]  # the oldest one
    quest_id = uuid.uuid4().hex
    planned = max(planned, len(pack.questions))
    turns = [TurnState() for _ in pack.questions]
    SESSIONS[quest_id] = Session(
        sentences, pack, is_sample, now, turns, guided, planned, owner=owner, most_parts=most_parts
    )
    return QuestPublic.from_pack(quest_id, pack, planned)


def find_session(quest_id: str) -> Session:
    session = SESSIONS.get(quest_id)
    if session is None or time.monotonic() - session.created > SESSION_SECONDS:
        raise HTTPException(404, EXPIRED)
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
    return request.headers.get("cf-connecting-ip") or (request.client.host if request.client else "unknown")


def use_quota(visitor: str, limit: int) -> None:
    new_day()
    if quota["visitors"][visitor] >= limit:
        more = "" if limit == MAX_QUESTS_PER_VISITOR else f", or get {MAX_QUESTS_PER_VISITOR} a day with a free account"
        raise HTTPException(429, NO_QUOTA_LEFT.format(limit, more))
    if quota["used"] >= MAX_QUESTS_PER_DAY or quota["failed"][visitor] >= MAX_FAILURES_PER_VISITOR:
        raise HTTPException(429, NO_QUOTA)
    quota["used"] += 1
    quota["visitors"][visitor] += 1


# --- Rules of the game --------------------------------------------------------
# Every question has two steps: the answer, and then why. In the last one, the student writes why.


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


def reasons_left(visitor: str) -> bool:
    """Reading a written reason uses the AI, so it has its own daily limit."""
    new_day()
    if quota["explained"] >= MAX_REASONS_PER_DAY:
        return False
    return quota["explainers"][visitor] < MAX_REASONS_PER_VISITOR


def may_explain(visitor: str) -> bool:
    """Takes one of the day's written reasons, if there is one left."""
    if not reasons_left(visitor):
        return False
    quota["explained"] += 1
    quota["explainers"][visitor] += 1
    return True


# --- API ----------------------------------------------------------------------

app = FastAPI(title="TrialQuest", docs_url=None, redoc_url=None, openapi_url=None)


@app.middleware("http")
async def protect(request: Request, call_next):
    if request.method == "POST":
        size = request.headers.get("content-length", "")
        if not size.isdecimal():
            return JSONResponse({"detail": "Content-Length is required."}, 411)
        if int(size) > MAX_BODY_BYTES:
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
    return [{"id": key, "title": pack.topic, "cards": len(pack.questions)} for key, (_, pack) in SAMPLES.items() if key != GUIDED]


@app.post("/api/samples/{sample_id}")
async def play_sample(
    request: Request, sample_id: str, count: int = Query(BATCH, ge=MIN_QUESTIONS, le=MAX_QUESTIONS)
) -> QuestPublic:
    if sample_id not in SAMPLES:
        raise HTTPException(404, "We don't have that topic.")
    guided = sample_id == GUIDED
    return start_session(*SAMPLES[sample_id], is_sample=True, count=count, owner=visitor_of(request), guided=guided)


@app.post("/api/quest")
async def create_quest(
    request: Request,
    response: Response,
    text: str = Form(""),
    file: UploadFile | None = File(None),
    count: int = Form(BATCH, ge=MIN_QUESTIONS, le=MAX_QUESTIONS),
) -> QuestPublic:
    account = await account_of(request)
    visitor = visitor_of(request, account)
    longest = MAX_LONG_CHARS if account else MAX_CHARS  # an account can send longer notes
    try:
        if file is not None:
            new_day()
            if quota["pdfs"][visitor] >= MAX_PDFS_PER_VISITOR:  # before reading it: that is the costly part
                raise HTTPException(429, NO_PDFS)
            quota["pdfs"][visitor] += 1
            data = await file.read()
            async with PDF_SLOT:
                sentences = await run_in_threadpool(load_file, data, file.filename or "", longest)
        else:
            sentences = await run_in_threadpool(load_notes, text, longest)
    except NotesError as error:
        raise HTTPException(400, str(error)) from error
    limit = MAX_QUESTS_PER_VISITOR if account else MAX_QUESTS_PER_GUEST
    use_quota(visitor, limit)
    try:
        pack = await run_in_threadpool(build_quest, sentences[:WINDOW])
    except GenerationError as error:
        quota["visitors"][visitor] -= 1  # our failure, not theirs
        quota["failed"][visitor] += 1
        if isinstance(error, QuotaError):
            raise HTTPException(429, NO_QUOTA) from error
        raise HTTPException(502, AI_FAILED) from error
    response.headers["RateLimit-Remaining"] = str(limit - quota["visitors"][visitor])
    # Each question is about a different sentence, so the notes set the limit of a long game.
    most_parts = limit + 2
    can_write = BATCH * (1 + max(0, most_parts - quota["parts"][visitor]))
    planned = min(count, len(sentences), can_write) if count > BATCH else 0
    quest = start_session(
        sentences, pack, is_sample=False, count=count, owner=visitor, planned=planned, most_parts=most_parts
    )
    if file is not None:
        quest.notes = "\n".join(sentences)
    return quest


@app.post("/api/quest/{quest_id}/more")
async def more(quest_id: str, have: int | None = Query(None, ge=0, le=MAX_QUESTIONS)) -> More:
    """Writes the next part of a long game, from sentences that no question has used yet."""
    session = find_session(quest_id)
    if have is not None and have < len(session.turns):  # the browser missed a part that is already written
        return More(questions=public(session.pack.questions[have:]), planned=session.planned)
    if session.writing:
        raise HTTPException(409, "The next questions are already being written.")
    have = len(session.turns)
    used = {q.source_sentence_id for q in session.pack.questions}
    free = [i for i in range(1, len(session.sentences) + 1) if i not in used]
    new_day()
    spent = quota["used"] >= MAX_QUESTS_PER_DAY or quota["parts"][session.owner] >= session.most_parts
    if have >= session.planned or not free or spent:
        session.planned = have  # the game ends with what it has
        return More(questions=[], planned=have)
    quota["used"] += 1
    quota["parts"][session.owner] += 1
    session.writing = True
    try:
        free = free[:WINDOW]
        pack = await run_in_threadpool(build_quest, [session.sentences[i - 1] for i in free], 1)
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
    new = [q.model_copy(update={"source_sentence_id": free[q.source_sentence_id - 1]}) for q in pack.questions]
    new = new[: session.planned - have]
    session.pack = session.pack.model_copy(update={"questions": [*session.pack.questions, *new]})
    session.turns.extend(TurnState() for _ in new)
    return More(questions=public(new), planned=session.planned)


class Turn(BaseModel):
    index: int = Field(ge=0, lt=MAX_QUESTIONS)


class Choice(Turn):
    step: Literal["answer", "why"]
    choice: int = Field(ge=0, lt=8)
    write: bool = False  # the student wants to write the reason of this question too


class Explanation(Turn):
    text: str = Field(min_length=1, max_length=400)


def find_turn(quest_id: str, index: int) -> tuple[Session, Question, TurnState]:
    session = find_session(quest_id)
    if index >= len(session.turns):
        raise HTTPException(422, "This question does not exist.")
    return session, session.pack.questions[index], session.turns[index]


def already_sent(state: TurnState, step: str, given: int | str) -> dict | None:
    """The same answer again is a retry after a lost connection. A different one is a second try."""
    if step not in state.replies:
        return None
    before, reply = state.replies[step]
    if before != given:
        raise HTTPException(409, "You already answered this.")
    return reply


def check_open(session: Session, body: Turn, state: TurnState, step: str) -> None:
    if state.step != step or any(turn.step != "done" for turn in session.turns[: body.index]):
        raise HTTPException(409, "This step is not open yet.")


@app.post("/api/quest/{quest_id}/answer")
async def answer(request: Request, quest_id: str, body: Choice) -> dict:
    session, question, state = find_turn(quest_id, body.index)
    if reply := already_sent(state, body.step, body.choice):
        return reply
    check_open(session, body, state, body.step)
    if body.step == "answer":
        if body.choice >= len(question.options):
            raise HTTPException(422, "This option does not exist.")
        right = question.right_option
        asked = body.write and reasons_left(visitor_of(request))
        written = (body.index == session.planned - 1 or asked) and not session.guided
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
    if reply := already_sent(state, "explain", text):
        return reply
    check_open(session, body, state, "explain")
    if not text:
        raise HTTPException(422, "Write your reason first.")
    state.step = "reading"  # so that a second request cannot come in during the wait
    feedback = None
    if may_explain(visitor_of(request)):
        given = question.options[question.right_option]
        told = solution(session, question)
        try:
            feedback = await run_in_threadpool(
                grade_reason, statement_of(question), given, told["reason"], told["quote"], text
            )
        except GenerationError:
            pass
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


class Chat(BaseModel):
    question: str = Field(min_length=1, max_length=300)
    earlier: list[Annotated[str, StringConstraints(max_length=600)]] = Field(default_factory=list, max_length=6)  # what was said before, oldest first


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
    if not may_explain(visitor_of(request)):
        raise HTTPException(429, "You have used all the explanations of today.")
    chosen = question.options[state.replies["answer"][0]]
    try:
        text = await run_in_threadpool(
            explain_mistake, statement_of(question), chosen, question.options[question.right_option], solution(session, question)["quote"]
        )
    except GenerationError as error:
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
        raise HTTPException(429, "You have asked all your questions of today.")
    quota["chatters"][account] += 1
    quota["chats"] += 1
    try:
        answer, sources = await run_in_threadpool(answer_from_notes, session.sentences, body.earlier, body.question.strip())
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
