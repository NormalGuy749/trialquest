"""The web server: creates quests, checks every answer and never reveals one too early."""
import json
import logging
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

from ai_engine import GenerationError, QuotaError, build_quest
from schemas import Case, QuestPack, QuestPublic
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

TOO_BIG = "This PDF is too big. Use one up to 2 MB and 10 pages."
NO_QUOTA = "We can't take more notes right now. Try one of our topics."
NO_QUOTA_LEFT = "You have used your own notes 5 times today. Try one of our topics."
AI_FAILED = "That didn't work. Try again, or pick one of our topics."
EXPIRED = "This round has expired. Start a new one."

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
class CaseState:
    step: str = "statement"  # then "reason", "bridge" or "done"
    replies: dict[str, tuple[int, dict]] = field(default_factory=dict)
    reported: bool = False


@dataclass
class Session:
    sentences: list[str]
    pack: QuestPack
    is_sample: bool
    created: float
    cases: list[CaseState] = field(default_factory=lambda: [CaseState() for _ in range(3)])


SESSIONS: dict[str, Session] = {}
quota = {"day": date.today(), "used": 0, "visitors": Counter()}  # forgotten every day


def start_session(sentences: list[str], pack: QuestPack, is_sample: bool) -> QuestPublic:
    now = time.monotonic()
    for key in [k for k, s in SESSIONS.items() if now - s.created > SESSION_SECONDS]:
        del SESSIONS[key]
    while len(SESSIONS) >= MAX_SESSIONS:
        del SESSIONS[next(iter(SESSIONS))]  # the oldest one
    quest_id = uuid.uuid4().hex
    SESSIONS[quest_id] = Session(sentences, pack, is_sample, created=now)
    return QuestPublic.from_pack(quest_id, pack)


def find_session(quest_id: str) -> Session:
    session = SESSIONS.get(quest_id)
    if session is None or time.monotonic() - session.created > SESSION_SECONDS:
        raise HTTPException(404, EXPIRED)
    return session


def use_quota(visitor: str | None) -> None:
    if quota["day"] != date.today():
        quota.update(day=date.today(), used=0, visitors=Counter())
    if visitor and quota["visitors"][visitor] >= MAX_QUESTS_PER_VISITOR:
        raise HTTPException(429, NO_QUOTA_LEFT)
    if quota["used"] >= MAX_QUESTS_PER_DAY:
        raise HTTPException(429, NO_QUOTA)
    quota["used"] += 1
    quota["visitors"][visitor] += 1


# --- Rules of the game --------------------------------------------------------


def reveal(session: Session, case: Case, caught: bool, picked: int | None = None) -> dict:
    """Everything the student may see once the case is decided."""
    trap = next(i for i, s in enumerate(case.statements) if s.is_trap)
    quote = session.sentences[case.statements[trap].source_sentence_id - 1]
    bridge = case.bridge_challenge
    return {
        "correct": caught,
        "false_index": trap,
        "quote": quote,
        "reason": case.why_trap_options[case.correct_reason_index],
        "error_type": case.error_type.value,
        "picked_quote": session.sentences[case.statements[picked].source_sentence_id - 1] if picked is not None else None,
        "bridge": None if caught else {"question": bridge.question, "options": bridge.options},
    }


def play(session: Session, case: Case, step: str, choice: int) -> tuple[str, dict]:
    """Returns the next step and the reply."""
    if step == "statement":
        if case.statements[choice].is_trap:
            return "reason", {"correct": True, "reasons": case.why_trap_options}
        return "bridge", reveal(session, case, False, picked=choice)
    if step == "reason":
        caught = choice == case.correct_reason_index
        return ("done" if caught else "bridge"), reveal(session, case, caught)
    bridge = case.bridge_challenge
    return "done", {
        "correct": choice == bridge.correct_option_index,
        "answer": bridge.options[bridge.correct_option_index],
        "explanation": bridge.explanation,
    }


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
async def play_sample(sample_id: str) -> QuestPublic:
    if sample_id not in SAMPLES:
        raise HTTPException(404, "We don't have that topic.")
    return start_session(*SAMPLES[sample_id], is_sample=True)


@app.post("/api/quest")
async def create_quest(
    request: Request, response: Response, text: str = Form(""), file: UploadFile | None = File(None)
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
    return start_session(sentences, pack, is_sample=False)


class Answer(BaseModel):
    case_index: int = Field(ge=0, le=2)
    step: Literal["statement", "reason", "bridge"]
    choice: int = Field(ge=0, le=2)


@app.post("/api/quest/{quest_id}/answer")
async def answer(quest_id: str, body: Answer) -> dict:
    session = find_session(quest_id)
    state = session.cases[body.case_index]
    if body.step in state.replies:
        # The same answer again is a retry after a lost connection. A different one is a second try.
        choice, reply = state.replies[body.step]
        if choice == body.choice:
            return reply
        raise HTTPException(409, "You already answered this.")
    earlier_done = all(case.step == "done" for case in session.cases[: body.case_index])
    if body.step != state.step or not earlier_done:
        raise HTTPException(409, "This step is not open yet.")
    state.step, reply = play(session, session.pack.cases[body.case_index], body.step, body.choice)
    state.replies[body.step] = (body.choice, reply)
    return reply


class Report(BaseModel):
    case_index: int = Field(ge=0, le=2)


@app.post("/api/quest/{quest_id}/report", status_code=204)
async def report(quest_id: str, body: Report) -> None:
    session = find_session(quest_id)
    state = session.cases[body.case_index]
    if state.reported:
        return
    state.reported = True
    case = session.pack.cases[body.case_index]
    entry = {"case": body.case_index, "type": case.error_type.value, "sample": session.is_sample}
    if session.is_sample:  # never log anything that comes from a student's notes
        entry["topic"] = session.pack.topic
    log.warning("report %s", json.dumps(entry))


app.mount("/", StaticFiles(directory=HERE / "static", html=True))
