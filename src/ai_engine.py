"""Builds a quest in three steps: one model writes it, the other checks it, and code assembles it.
It also reads the reasons that students write."""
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

from prompts import (
    CHECKER_PROMPT,
    CHAT_PROMPT,
    GRADER_PROMPT,
    TUTOR_PROMPT,
    WRITER_PROMPT,
    chat_request,
    grader_request,
    questions_request,
    statements_request,
    tutor_request,
    writer_request,
)
from schemas import (
    BATCH,
    MIN_QUESTIONS,
    ChatAnswer,
    TRUE_OR_FALSE,
    Draft,
    DraftQuestion,
    Explained,
    FalseStatement,
    Feedback,
    Kind,
    QuestionCheck,
    QuestPack,
    StatementCheck,
    Tutor,
    Verdict,
    three_different,
)

load_dotenv()
log = logging.getLogger("trialquest")

MAIN_MODEL = os.getenv("GROQ_MODEL", "openai/gpt-oss-120b")
BACKUP_MODEL = "openai/gpt-oss-20b"
# The free tier allows 8,000 tokens a minute per model, prompt included.
MAX_OUTPUT_TOKENS = 4_000
TIMEOUT_SECONDS = 20
MAX_WAIT_SECONDS = 20  # for the minute of quota to renew
ITEMS = ("true_statements", "false_statements", "questions", "what_ifs")
GIVES_THE_WHY = re.compile(r"\b(because|since|therefore|due to|so that)\b|, so ", re.IGNORECASE)
COMMON_WORDS = frozenset("the and that are for with from this they their when its into than can has have does not".split())

Answer = TypeVar("Answer", bound=BaseModel)


class GenerationError(RuntimeError):
    """No model produced a quest that is safe to play."""


class QuotaError(GenerationError):
    """It failed because the free quota ran out, so trying again right away is pointless."""


def ask(model: str, system: str, user: str, shape: type[Answer], effort: str = "low", patient: bool = True) -> Answer:
    """The only function that talks to the AI provider. If it is patient, it waits once for the quota to renew."""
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
    except RateLimitError as error:
        seconds = _seconds_to_wait(error)
        if not patient or seconds is None:
            raise
        log.info("step=%s model=%s waits %.0f s for quota", shape.__name__, model, seconds)
        time.sleep(seconds)
        return ask(model, system, user, shape, effort, patient=False)
    except BadRequestError as error:
        # Groq rejects some answers over small format slips, such as wrapping them in a list.
        body = error.body.get("error", {}) if isinstance(error.body, dict) else {}
        if not body.get("failed_generation"):
            raise
        raw, tokens = body["failed_generation"], "?"
    log.info("step=%s model=%s seconds=%.1f tokens=%s", shape.__name__, model, time.perf_counter() - started, tokens)
    data = json.loads(raw)
    return shape.model_validate(data[0] if isinstance(data, list) and data else data)


def _seconds_to_wait(error: RateLimitError) -> float | None:
    """Only short waits are worth it. When the whole day is used up, Groq asks for minutes or hours."""
    try:
        seconds = float(error.response.headers["retry-after"]) + 1
    except (KeyError, ValueError):
        return None
    return seconds if 0 < seconds <= MAX_WAIT_SECONDS else None


def _hide_sentence_numbers(text: str, notes: str) -> str:
    """Drops references such as " (note S12)", unless the notes use that label themselves."""
    text = text.replace("\u2011", "-")  # some fonts lack the non-breaking hyphen
    return re.sub(r"\s*[(\[][^()\[\]]*\b(S\d{1,2})[)\]]", lambda m: m[0] if m[1] in notes else "", text)


def _words(text: str) -> set[str]:
    return {word.rstrip("s") for word in re.findall(r"[^\W\d_]{3,}|\d{3,}", text.lower()) if word not in COMMON_WORDS}


def repeats(reason: str, said: str) -> bool:
    """A reason made of the words the student has just read asks for no thinking."""
    words = _words(reason)
    return bool(words) and len(words & _words(said)) >= 0.75 * len(words)


def stands_out(right: str, wrong: list[str]) -> bool:
    """Clearly the longest card: a student can pick it without knowing anything."""
    return bool(wrong) and len(right) > 1.1 * max(map(len, wrong))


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

    def problem(item: Explained) -> str | None:
        if not 1 <= item.source_sentence_id <= len(sentences):
            return "unknown sentence"
        if any(label not in notes for label in re.findall(r"\bS\d{1,2}\b", item.model_dump_json())):
            return "mentions a sentence number"
        if not three_different([item.right_reason, *item.wrong_reasons]):
            return "needs 3 different reasons"
        if isinstance(item, DraftQuestion):
            if not item.question.strip() or not three_different([item.right_answer, *item.wrong_answers]):
                return "needs a question and 3 different answers"
            if repeats(item.right_reason, f"{item.question} {item.right_answer}"):
                return "the reason only repeats the answer"
        elif not item.text.strip():
            return "empty text"
        return None

    for name in ITEMS:
        kept = []
        for item in getattr(draft, name):
            # The model sometimes writes more wrong options than we asked for. Two are enough.
            item.wrong_reasons = item.wrong_reasons[:2]
            if isinstance(item, DraftQuestion):
                item.wrong_answers = item.wrong_answers[:2]
            if reason := problem(item):
                log.info("%s dropped: %s", name, reason)
            else:
                kept.append(item)
        setattr(draft, name, kept)
    return draft


def mix(right: str, wrong: list[str], rng: random.Random) -> tuple[list[str], int]:
    """Returns the shuffled options and the position of the right one."""
    options = [right, *wrong]
    rng.shuffle(options)
    return options, options.index(right)


def split_around(text: str, part: str) -> tuple[list[str], int]:
    """Splits a sentence into pieces of up to 3 words. Returns them and the position of `part`, or ([], -1)."""

    def bare(words: list[str]) -> list[str]:
        return [word.strip(".,;:!?\"'()").lower() for word in words]

    words, target = text.split(), bare(part.split())
    found = [i for i in range(len(words)) if target and bare(words[i : i + len(target)]) == target]
    if len(found) != 1 or len(target) > 4:
        return [], -1

    def pieces(group: list[str]) -> list[str]:
        count = -(-len(group) // 3)
        edges = [round(i * len(group) / count) for i in range(count + 1)] if count else []
        return [" ".join(group[a:b]) for a, b in zip(edges, edges[1:])]

    before = pieces(words[: found[0]])
    after = pieces(words[found[0] + len(target) :])
    parts = [*before, " ".join(words[found[0] : found[0] + len(target)]), *after]
    return (parts, len(before)) if 3 <= len(parts) <= 8 else ([], -1)


def check_facts(draft: Draft, sentences: list[str], model: str, rng: random.Random) -> Draft:
    """The checker never sees our answers. Anything it disagrees with is dropped."""

    def proof(item: Explained) -> str:
        return sentences[item.source_sentence_id - 1]

    items = [*draft.true_statements, *draft.false_statements]
    rng.shuffle(items)
    # Two requests: the questions say which statements are meant to be false, and the small model
    # trusts that hint. In our tests, it then accepted as false 22 of 30 that could be true, not 6.
    request = statements_request([(item.text, proof(item)) for item in items])
    # Judging needs more thought than writing: with "low" it accepts statements that could be true.
    result = ask(model, CHECKER_PROMPT, request, StatementCheck, effort="medium")
    verdicts = {
        s.id: Verdict.UNCLEAR if s.both_can_be_true == (s.verdict is Verdict.CONTRADICTED) else s.verdict
        for s in result.statements
    }
    judged = {id(item): verdicts.get(i) for i, item in enumerate(items)}
    kept = draft.model_copy()
    kept.true_statements = [s for s in draft.true_statements if judged[id(s)] is Verdict.SUPPORTED]
    kept.false_statements = [s for s in draft.false_statements if judged[id(s)] is Verdict.CONTRADICTED]

    questions, expected = [], []

    def question(text: str, item: Explained, options: list[str], position: int) -> int:
        questions.append((text, proof(item), options))
        expected.append(position)
        return len(expected) - 1

    def why(text: str, item: Explained) -> int:
        return question(text, item, *mix(item.right_reason, item.wrong_reasons, rng))

    trues = [(s, why(f'Why is this true: "{s.text}"', s)) for s in kept.true_statements]
    falses, parts = [], []
    for item in kept.false_statements:
        falses.append((item, why(f'Why is this false: "{item.text}"', item)))
        pieces, position = split_around(item.text, item.wrong_part)
        if pieces:
            parts.append((item, question(f'Which part must change to make this true: "{item.text}"', item, pieces, position)))
    asked = {
        name: [
            (
                q,
                question(q.question, q, *mix(q.right_answer, q.wrong_answers, rng)),
                why(f'The answer to "{q.question}" is "{q.right_answer}". Why?', q),
            )
            for q in getattr(draft, name)
        ]
        for name in ("questions", "what_ifs")
    }

    # "low" keeps both checks within the tokens the free tier allows each minute.
    result = ask(model, CHECKER_PROMPT, questions_request(questions), QuestionCheck)
    answers = {q.id: q.answer for q in result.questions}

    def agrees(*numbers: int) -> bool:
        return all(answers.get(n) == expected[n] for n in numbers)

    # A true statement without a good reason can still go next to a false one.
    kept.true_statements = [s if agrees(n) else s.model_copy(update={"wrong_reasons": []}) for s, n in trues]
    with_part = {id(item) for item, n in parts if agrees(n)}
    kept.false_statements = [
        s if id(s) in with_part else s.model_copy(update={"wrong_part": ""}) for s, n in falses if agrees(n)
    ]
    kept.questions = [q for q, *numbers in asked["questions"] if agrees(*numbers)]
    kept.what_ifs = [q for q, *numbers in asked["what_ifs"] if agrees(*numbers)]
    log.info(
        "checker=%s kept %s", model, " ".join(f"{n}={len(getattr(kept, n))}/{len(getattr(draft, n))}" for n in ITEMS)
    )
    return kept


def assemble(draft: Draft, sentences: list[str], rng: random.Random, fewest: int = MIN_QUESTIONS) -> QuestPack:
    """Makes one question of each kind if it can, and never two about the same sentence."""
    # Variety first: false statements that repeat an error type go last.
    seen, fresh, repeated = set(), [], []
    for item in draft.false_statements:
        (repeated if item.error_type in seen else fresh).append(item)
        seen.add(item.error_type)
    # Among equals, the items whose right card does not stand out by its length go first.
    def plain(item: Explained) -> bool:
        answers = item.wrong_answers if isinstance(item, DraftQuestion) else []
        return stands_out(item.right_reason, item.wrong_reasons) or (
            bool(answers) and stands_out(item.right_answer, answers)
        )

    false = sorted(fresh + repeated, key=plain)
    # A true sentence that already says why can sit next to a false one, but it cannot be asked about.
    true = sorted(
        (
            s for s in draft.true_statements
            if s.wrong_reasons and not GIVES_THE_WHY.search(s.text) and not repeats(s.right_reason, s.text)
        ),
        key=plain,
    )
    draft = draft.model_copy(update={name: sorted(getattr(draft, name), key=plain) for name in ("questions", "what_ifs")})
    used: set[int] = set()
    made: list[dict] = []

    def take(items: list[Explained]) -> Explained | None:
        item = next((i for i in items if i.source_sentence_id not in used), None)
        if item:
            used.add(item.source_sentence_id)
        return item

    def add(kind: Kind, item: Explained, prompt: str, options: list[str], right: int) -> None:
        reasons, right_reason = mix(item.right_reason, item.wrong_reasons, rng)
        made.append(
            {
                "kind": kind,
                "prompt": prompt,
                "options": options,
                "right_option": right,
                "reasons": reasons,
                "right_reason": right_reason,
                "source_sentence_id": item.source_sentence_id,
                "error_type": getattr(item, "error_type", None),
            }
        )

    def add_question(kind: Kind, items: list[DraftQuestion]) -> None:
        if item := take(items):
            add(kind, item, item.question, *mix(item.right_answer, item.wrong_answers, rng))

    def add_true_or_false() -> None:
        first, second = (true, false) if rng.random() < 0.5 else (false, true)
        if item := take(first) or take(second):
            add(Kind.TRUE_FALSE, item, item.text, TRUE_OR_FALSE, int(isinstance(item, FalseStatement)))

    # The kinds that are harder to fill choose first.
    add_question(Kind.WHAT_IF, draft.what_ifs)
    add_question(Kind.BEST_ANSWER, draft.questions)
    if item := take([s for s in false if s.wrong_part]):
        add(Kind.FIND_MISTAKE, item, " ".join(item.text.split()), *split_around(item.text, item.wrong_part))
    if item := take(false):
        # The closest in the notes, so that the three sentences stay on one subject.
        pool = {s.source_sentence_id: s for s in draft.true_statements if s.source_sentence_id not in used}
        near = sorted(pool, key=lambda source: abs(source - item.source_sentence_id))[:2]
        if len(near) == 2:
            used.update(near)
            add(Kind.FIND_FALSE, item, "", *mix(item.text, [pool[source].text for source in near], rng))
        else:
            used.remove(item.source_sentence_id)
    while len(made) < BATCH:
        before = len(made)
        add_true_or_false()
        if len(made) < BATCH:
            add_question(Kind.BEST_ANSWER, draft.questions)
        if len(made) < BATCH:
            add_question(Kind.WHAT_IF, draft.what_ifs)
        if len(made) == before:
            break  # nothing left: a shorter game is better than a repeated question
    order = list(Kind)
    made.sort(key=lambda q: order.index(q["kind"]))
    return QuestPack.model_validate({"topic": draft.topic, "questions": made}, context={"sentences": sentences, "fewest": fewest})


def _log_failure(step: str, model: str, error: Exception) -> None:
    # Validation errors quote their input, and the input is the student's notes.
    reason = [e["msg"] for e in error.errors()] if isinstance(error, ValidationError) else type(error).__name__
    log.warning("%s failed with %s: %s", step, model, reason)


def build_quest(sentences: list[str], fewest: int = MIN_QUESTIONS) -> QuestPack:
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
        if sum(len(getattr(draft, name)) for name in ITEMS) < fewest:
            log.warning("writing with %s left too little material", writer)
            continue
        for checker in checkers:
            try:
                return assemble(check_facts(draft, sentences, checker, rng), sentences, rng, fewest)
            except (GroqError, ValueError) as error:
                _log_failure("checking", checker, error)
                out_of_quota |= isinstance(error, RateLimitError)
    raise (QuotaError if out_of_quota else GenerationError)("no model produced a quest that is safe to play")


def grade_reason(question: str, answer: str, reason: str, evidence: str, student: str) -> Feedback:
    """Compares what the student wrote with the reason that was already checked."""
    request = grader_request(question, answer, reason, evidence, student)
    for model in (BACKUP_MODEL, MAIN_MODEL):
        try:
            feedback = ask(model, GRADER_PROMPT, request, Feedback, patient=False)
            # The models often describe the student here instead of giving the missing fact.
            if re.match(r"(the student|they|you)\b", feedback.missing, re.IGNORECASE):
                feedback.missing = reason
            return feedback
        except (GroqError, ValueError) as error:
            _log_failure("grading", model, error)
    raise GenerationError("no model could read the reason")


def explain_mistake(question: str, chosen: str, right: str, evidence: str) -> str:
    """Two sentences on why the choice was wrong. It runs only after the student has answered."""
    request = tutor_request(question, chosen, right, evidence)
    for model in (BACKUP_MODEL, MAIN_MODEL):
        try:
            text = " ".join(ask(model, TUTOR_PROMPT, request, Tutor, patient=False).explanation.split())
            if text:
                return text[:400]
        except (GroqError, ValueError) as error:
            _log_failure("tutor", model, error)
    raise GenerationError("no model could explain the mistake")


MAX_CHAT_SENTENCES = 25  # what fits in the minute of free quota, however long the notes are
NOT_IN_NOTES = "Your notes don't say. I only answer with what is in them."


def closest_sentences(sentences: list[str], question: str) -> list[tuple[int, str]]:
    """The numbered sentences that share most words with the question, in the order of the notes."""
    wanted = _words(question)
    ranked = sorted(range(len(sentences)), key=lambda i: -len(wanted & _words(sentences[i])))
    return [(i + 1, sentences[i]) for i in sorted(ranked[:MAX_CHAT_SENTENCES])]


def answer_from_notes(sentences: list[str], earlier: list[str], question: str) -> tuple[str, list[int]]:
    """An answer only counts if it names sentences of the notes: the code, not the model, looks them up."""
    shown = closest_sentences(sentences, question)
    allowed = {n for n, _ in shown}
    request = chat_request(shown, earlier, question)
    for model in (BACKUP_MODEL, MAIN_MODEL):
        try:
            reply = ask(model, CHAT_PROMPT, request, ChatAnswer, patient=False)
        except (GroqError, ValueError) as error:
            _log_failure("chat", model, error)
            continue
        sources = sorted({n for n in reply.sources if n in allowed})
        answer = " ".join(reply.answer.split())[:600]
        return (answer, sources) if answer and sources else (NOT_IN_NOTES, [])
    raise GenerationError("no model could answer")
