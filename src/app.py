"""The web server: creates quests, checks every answer and never reveals one too early."""
import json
import logging
import random
import time
import uuid
from collections import Counter
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, File, Form, HTTPException, Request, Response, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from ai_engine import GenerationError, QuotaError, build_quest, grade_reason
from schemas import MAX_QUESTIONS, MIN_QUESTIONS, Kind, Question, QuestPack, QuestPublic
from text_loader import NotesError, load_notes, load_pdf

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s %(message)s")
logging.getLogger("httpx").setLevel(logging.WARNING)
log = logging.getLogger("trialquest")

HERE = Path(__file__).parent
SESSION_SECONDS = 60 * 60
MAX_SESSIONS = 100
MAX_BODY_BYTES = 3 * 1024 * 1024
MAX_QUESTS_PER_DAY = 25  # what the free AI quota can take
MAX_QUESTS_PER_VISITOR = 5
MAX_REASONS_PER_DAY = 45  # they share the quota of the model that checks the quests
MAX_REASONS_PER_VISITOR = 10

TOO_BIG = "This PDF is too big. Use one up to 2 MB and 10 pages."
NO_QUOTA = "We can't take more notes right now. Try one of our topics."
NO_QUOTA_LEFT = "You have used your own notes 5 times today. Try one of our topics."
AI_FAILED = "That didn't work. Try again, or pick one of our topics."
EXPIRED = "This game has expired. Start a new one."

SECURITY_HEADERS = {
    "Content-Security-Policy": (
        "default-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; "
        "frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
    ),
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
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


SESSIONS: dict[str, Session] = {}
quota = {"day": date.today(), "used": 0, "visitors": Counter(), "explained": 0, "explainers": Counter()}


def start_session(sentences: list[str], pack: QuestPack, is_sample: bool, short: bool) -> QuestPublic:
    if short:
        kept = sorted(random.sample(range(len(pack.questions)), MIN_QUESTIONS))
        pack = pack.model_copy(update={"questions": [pack.questions[i] for i in kept]})
    now = time.monotonic()
    for key in [k for k, s in SESSIONS.items() if now - s.created > SESSION_SECONDS]:
        del SESSIONS[key]
    while len(SESSIONS) >= MAX_SESSIONS:
        del SESSIONS[next(iter(SESSIONS))]  # the oldest one
    quest_id = uuid.uuid4().hex
    SESSIONS[quest_id] = Session(sentences, pack, is_sample, now, [TurnState() for _ in pack.questions])
    return QuestPublic.from_pack(quest_id, pack)


def find_session(quest_id: str) -> Session:
    session = SESSIONS.get(quest_id)
    if session is None or time.monotonic() - session.created > SESSION_SECONDS:
        raise HTTPException(404, EXPIRED)
    return session


def new_day() -> None:
    if quota["day"] != date.today():
        quota.update(day=date.today(), used=0, visitors=Counter(), explained=0, explainers=Counter())


def use_quota(visitor: str | None) -> None:
    new_day()
    if visitor and quota["visitors"][visitor] >= MAX_QUESTS_PER_VISITOR:
        raise HTTPException(429, NO_QUOTA_LEFT)
    if quota["used"] >= MAX_QUESTS_PER_DAY:
        raise HTTPException(429, NO_QUOTA)
    quota["used"] += 1
    quota["visitors"][visitor] += 1


# --- Rules of the game --------------------------------------------------------
# Every question has two steps: the answer, and then why. In the last one, the student writes why.


def solution(session: Session, question: Question) -> dict:
    """What the student sees once the question is over."""
    return {
        "reason": question.reasons[question.right_reason],
        "quote": session.sentences[question.source_sentence_id - 1],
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


def may_explain(visitor: str | None) -> bool:
    """Reading a written reason uses the AI, so it has its own daily limit."""
    new_day()
    if quota["explained"] >= MAX_REASONS_PER_DAY:
        return False
    if visitor and quota["explainers"][visitor] >= MAX_REASONS_PER_VISITOR:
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


@app.get("/api/samples")
async def samples() -> list[dict]:
    return [{"id": key, "title": pack.topic} for key, (_, pack) in SAMPLES.items()]


@app.post("/api/samples/{sample_id}")
async def play_sample(sample_id: str, short: bool = False) -> QuestPublic:
    if sample_id not in SAMPLES:
        raise HTTPException(404, "We don't have that topic.")
    return start_session(*SAMPLES[sample_id], is_sample=True, short=short)


@app.post("/api/quest")
async def create_quest(
    request: Request,
    response: Response,
    text: str = Form(""),
    file: UploadFile | None = File(None),
    short: bool = Form(False),
) -> QuestPublic:
    try:
        if file is not None:
            sentences = await run_in_threadpool(load_pdf, await file.read())
        else:
            sentences = await run_in_threadpool(load_notes, text)
    except NotesError as error:
        raise HTTPException(400, str(error)) from error
    # Render is behind Cloudflare, which sets this header and rejects requests that fake it.
    visitor = request.headers.get("cf-connecting-ip")
    use_quota(visitor)
    try:
        pack = await run_in_threadpool(build_quest, sentences)
    except GenerationError as error:
        quota["visitors"][visitor] -= 1  # our failure, not theirs
        if isinstance(error, QuotaError):
            raise HTTPException(429, NO_QUOTA) from error
        raise HTTPException(502, AI_FAILED) from error
    if visitor:
        response.headers["RateLimit-Remaining"] = str(MAX_QUESTS_PER_VISITOR - quota["visitors"][visitor])
    quest = start_session(sentences, pack, is_sample=False, short=short)
    if file is not None:
        quest.notes = "\n".join(sentences)
    return quest


class Turn(BaseModel):
    index: int = Field(ge=0, lt=MAX_QUESTIONS)


class Choice(Turn):
    step: Literal["answer", "why"]
    choice: int = Field(ge=0, lt=8)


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
async def answer(quest_id: str, body: Choice) -> dict:
    session, question, state = find_turn(quest_id, body.index)
    if reply := already_sent(state, body.step, body.choice):
        return reply
    check_open(session, body, state, body.step)
    if body.step == "answer":
        if body.choice >= len(question.options):
            raise HTTPException(422, "This option does not exist.")
        right = question.right_option
        written = body.index == len(session.turns) - 1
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
    if may_explain(request.headers.get("cf-connecting-ip")):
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
