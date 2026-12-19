"""Builds a quest in three steps: one model writes it, the other checks it, and code assembles it."""
import json
import logging
import os
import random
import re
import time
from typing import TypeVar

from dotenv import load_dotenv
from groq import BadRequestError, Groq, GroqError, RateLimitError
from pydantic import BaseModel, ValidationError

from prompts import CHECKER_PROMPT, WRITER_PROMPT, checker_request, writer_request
from schemas import Draft, FactCheck, FalseStatement, QuestPack, TrueStatement, Verdict, three_different

load_dotenv()
log = logging.getLogger("trialquest")

MAIN_MODEL = os.getenv("GROQ_MODEL", "openai/gpt-oss-120b")
BACKUP_MODEL = "openai/gpt-oss-20b"
# The free tier allows 8,000 tokens a minute per model, prompt included.
MAX_OUTPUT_TOKENS = 4_000
TIMEOUT_SECONDS = 20

Answer = TypeVar("Answer", bound=BaseModel)


class GenerationError(RuntimeError):
    """No model produced a quest that is safe to play."""


class QuotaError(GenerationError):
    """It failed because the free quota ran out, so trying again right away is pointless."""


def ask(model: str, system: str, user: str, shape: type[Answer], effort: str = "low") -> Answer:
    """The only function that talks to the AI provider."""
    started = time.perf_counter()
    try:
        # No retries: a second call to the same model could use up its minute.
        response = Groq(timeout=TIMEOUT_SECONDS, max_retries=0).chat.completions.create(
            model=model,
            messages=[{"role": "system", "content": system}, {"role": "user", "content": user}],
            response_format={
                "type": "json_schema",
                "json_schema": {"name": shape.__name__, "strict": True, "schema": shape.model_json_schema()},
            },
            reasoning_effort=effort,
            max_completion_tokens=MAX_OUTPUT_TOKENS,
        )
        raw, tokens = response.choices[0].message.content or "", response.usage.total_tokens
    except BadRequestError as error:
        # Groq rejects some answers over small format slips, such as wrapping them in a list.
        body = error.body.get("error", {}) if isinstance(error.body, dict) else {}
        if not body.get("failed_generation"):
            raise
        raw, tokens = body["failed_generation"], "?"
    log.info("step=%s model=%s seconds=%.1f tokens=%s", shape.__name__, model, time.perf_counter() - started, tokens)
    data = json.loads(raw)
    return shape.model_validate(data[0] if isinstance(data, list) and data else data)


def _hide_sentence_numbers(text: str, notes: str) -> str:
    """Drops references such as " (note S12)", unless the notes use that label themselves."""
    text = text.replace("\u2011", "-")  # some fonts lack the non-breaking hyphen
    return re.sub(r"\s*[(\[][^()\[\]]*\b(S\d{1,2})[)\]]", lambda m: m[0] if m[1] in notes else "", text)


def clean(draft: Draft, sentences: list[str]) -> Draft:
    """Keeps only the items that are well formed."""
    notes = " ".join(sentences)

    def tidy(value):
        if isinstance(value, dict):
            return {key: tidy(item) for key, item in value.items()}
        if isinstance(value, list):
            return [tidy(item) for item in value]
        return _hide_sentence_numbers(value, notes) if isinstance(value, str) else value

    draft = Draft.model_validate(tidy(draft.model_dump(mode="json")))
    # The model sometimes writes more wrong options than we asked for. Two are enough.
    for item in draft.false_statements:
        item.wrong_reasons = item.wrong_reasons[:2]
        item.bridge_challenge.wrong_answers = item.bridge_challenge.wrong_answers[:2]

    def problem(item: TrueStatement | FalseStatement) -> str | None:
        if not item.text.strip() or not 1 <= item.source_sentence_id <= len(sentences):
            return "empty text or unknown sentence"
        if any(label not in notes for label in re.findall(r"\bS\d{1,2}\b", item.model_dump_json())):
            return "mentions a sentence number"
        if isinstance(item, FalseStatement):
            bridge = item.bridge_challenge
            if not three_different([item.right_reason, *item.wrong_reasons]):
                return "needs 3 different reasons"
            if not three_different([bridge.right_answer, *bridge.wrong_answers]):
                return "needs 3 different answers"
            if not bridge.question.strip() or not bridge.explanation.strip():
                return "empty question"
        return None

    def usable(item: TrueStatement | FalseStatement) -> bool:
        if reason := problem(item):
            log.info("%s dropped: %s", type(item).__name__, reason)
        return reason is None

    draft.true_statements = [s for s in draft.true_statements if usable(s)]
    draft.false_statements = [s for s in draft.false_statements if usable(s)]
    return draft


def mix(right: str, wrong: list[str], rng: random.Random) -> tuple[list[str], int]:
    """Returns the shuffled options and the position of the right one."""
    options = [right, *wrong]
    rng.shuffle(options)
    return options, options.index(right)


def check_facts(draft: Draft, sentences: list[str], model: str, rng: random.Random) -> Draft:
    """The checker never sees our answers. Anything it disagrees with is dropped."""
    items = [*draft.true_statements, *draft.false_statements]
    rng.shuffle(items)
    evidence = [sentences[item.source_sentence_id - 1] for item in items]
    questions, expected = [], []
    for item in draft.false_statements:
        proof, bridge = sentences[item.source_sentence_id - 1], item.bridge_challenge
        for question, right, wrong in (
            (f'Why is this false: "{item.text}"', item.right_reason, item.wrong_reasons),
            (bridge.question, bridge.right_answer, bridge.wrong_answers),
        ):
            options, position = mix(right, wrong, rng)
            questions.append((question, proof, options))
            expected.append(position)

    request = checker_request([(item.text, proof) for item, proof in zip(items, evidence)], questions)
    # Judging needs more thought than writing: with "low" it accepts statements that could be true.
    result = ask(model, CHECKER_PROMPT, request, FactCheck, effort="medium")
    verdicts = {
        s.id: Verdict.UNCLEAR if s.both_can_be_true == (s.verdict is Verdict.CONTRADICTED) else s.verdict
        for s in result.statements
    }
    answers = {q.id: q.answer for q in result.questions}

    supported = [item for i, item in enumerate(items) if verdicts.get(i) is Verdict.SUPPORTED]
    contradicted = [item for i, item in enumerate(items) if verdicts.get(i) is Verdict.CONTRADICTED]
    kept = draft.model_copy()
    kept.true_statements = [s for s in draft.true_statements if any(s is item for item in supported)]
    kept.false_statements = [
        s
        for i, s in enumerate(draft.false_statements)
        if any(s is item for item in contradicted)
        and answers.get(2 * i) == expected[2 * i]
        and answers.get(2 * i + 1) == expected[2 * i + 1]
    ]
    log.info(
        "checker=%s kept true=%d/%d false=%d/%d",
        model,
        len(kept.true_statements),
        len(draft.true_statements),
        len(kept.false_statements),
        len(draft.false_statements),
    )
    return kept


def assemble(draft: Draft, sentences: list[str], rng: random.Random) -> QuestPack:
    """Picks 3 false statements and gives each one 2 true ones that do not reveal it."""
    by_source: dict[int, FalseStatement] = {}
    for item in draft.false_statements:
        by_source.setdefault(item.source_sentence_id, item)
    # Variety first: statements that repeat an error type go last.
    seen, fresh, repeated = set(), [], []
    for item in by_source.values():
        (repeated if item.error_type in seen else fresh).append(item)
        seen.add(item.error_type)
    traps = (fresh + repeated)[:3]

    # A sentence behind any trap cannot also appear as a true statement.
    trap_sources = {trap.source_sentence_id for trap in traps}
    pool = [s for s in draft.true_statements if s.source_sentence_id not in trap_sources]
    uses = [0] * len(pool)
    cases = []
    for trap in traps:
        # Least used first, then the closest in the notes, so that each round stays on one subject.
        nearest = sorted(
            range(len(pool)), key=lambda i: (uses[i], abs(pool[i].source_sentence_id - trap.source_sentence_id))
        )[:2]
        statements = [{"text": trap.text, "is_trap": True, "source_sentence_id": trap.source_sentence_id}]
        for i in nearest:
            uses[i] += 1
            statements.append({**pool[i].model_dump(), "is_trap": False})
        rng.shuffle(statements)
        bridge = trap.bridge_challenge
        reasons, right_reason = mix(trap.right_reason, trap.wrong_reasons, rng)
        options, right_option = mix(bridge.right_answer, bridge.wrong_answers, rng)
        cases.append(
            {
                "error_type": trap.error_type,
                "statements": statements,
                "why_trap_options": reasons,
                "correct_reason_index": right_reason,
                "bridge_challenge": {
                    "question": bridge.question,
                    "options": options,
                    "correct_option_index": right_option,
                    "explanation": bridge.explanation,
                },
            }
        )
    return QuestPack.model_validate({"topic": draft.topic, "cases": cases}, context={"sentences": sentences})


def _log_failure(step: str, model: str, error: Exception) -> None:
    # Validation errors quote their input, and the input is the student's notes.
    reason = [e["msg"] for e in error.errors()] if isinstance(error, ValidationError) else type(error).__name__
    log.warning("%s failed with %s: %s", step, model, reason)


def build_quest(sentences: list[str]) -> QuestPack:
    rng = random.Random()
    out_of_quota = False
    # The small model checks first because it has its own quota. If it is not available or rejects
    # too much, the big one gives a second opinion, without seeing which answers were meant to be
    # right. The small model never checks itself: in our tests it approved its own mistakes.
    for writer, checkers in ((MAIN_MODEL, (BACKUP_MODEL, MAIN_MODEL)), (BACKUP_MODEL, (MAIN_MODEL,))):
        try:
            draft = clean(ask(writer, WRITER_PROMPT, writer_request(sentences), Draft), sentences)
        except (GroqError, ValueError) as error:
            _log_failure("writing", writer, error)
            out_of_quota |= isinstance(error, RateLimitError)
            continue
        if len(draft.false_statements) < 3:
            log.warning("writing with %s left too few false statements", writer)
            continue
        for checker in checkers:
            try:
                return assemble(check_facts(draft, sentences, checker, rng), sentences, rng)
            except (GroqError, ValueError) as error:
                _log_failure("checking", checker, error)
                out_of_quota |= isinstance(error, RateLimitError)
    raise (QuotaError if out_of_quota else GenerationError)("no model produced a quest that is safe to play")
