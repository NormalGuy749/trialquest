"""Builds a quest in three steps: one model writes it, the other checks it, and code assembles it.
It also reads the reasons that students write."""
import json
import logging
import math
import os
import random
import re
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Callable, Iterator, TypeVar

from dotenv import load_dotenv
from groq import BadRequestError, Groq, GroqError, RateLimitError, Timeout
from pydantic import BaseModel, ValidationError

from prompts import (
    CHECKER_PROMPT,
    CHAT_PROMPT,
    GIVES_THE_WHY,
    GRADER_PROMPT,
    REASONS_PROMPT,
    TUTOR_PROMPT,
    WRITER_PROMPT,
    chat_request,
    grader_request,
    questions_request,
    reasons_request,
    statements_request,
    tutor_request,
    writer_request,
)
from schemas import (
    BATCH,
    MIN_QUESTIONS,
    ChatAnswer,
    Checks,
    TRUE_OR_FALSE,
    Draft,
    DraftQuestion,
    Explained,
    FalseStatement,
    Feedback,
    Kind,
    QuestionCheck,
    QuestPack,
    ReasonCheck,
    TrueStatement,
    StatementCheck,
    Tutor,
    Verdict,
    three_different,
)
from text_loader import STOPWORDS, language_name

load_dotenv()
log = logging.getLogger("trialquest")

MAIN_MODEL = os.getenv("GROQ_MODEL", "openai/gpt-oss-120b")
BACKUP_MODEL = "openai/gpt-oss-20b"
# Reads what students write. Every model has its own free quota, so reading reasons does not use up the one for games.
READER_MODEL = "qwen/qwen3.8-27b"
# Who reads a reason: the model, how much it thinks, and whether it waits for the minute of quota to renew.
READERS = ((READER_MODEL, "none", False), (BACKUP_MODEL, "low", False), (READER_MODEL, "none", True))
# The free tier allows 8,000 tokens a minute per model, prompt included.
MAX_OUTPUT_TOKENS = 4_000
TIMEOUT_SECONDS = 20
MAX_WAIT_SECONDS = 20  # for the minute of quota to renew
MAX_BUILD_SECONDS = 75  # nobody waits longer for a game
MAX_READ_SECONDS = 25  # nor for the AI to read a reason, with all its attempts
FIRST_READ_SECONDS = 10  # a model that hangs leaves time for the next one
ITEMS = ("true_statements", "false_statements", "questions", "what_ifs")
NAMES_THE_NOTES = re.compile(r"\b(the notes?|the text|los apuntes|las? notas?|el texto|les? notes?|le texte|gli appunti|il testo|os apontamentos|o texto|der text|den notizen)\b", re.IGNORECASE)
# "Reason" alone is not enough: "razón" is also a ratio, and "Grund" is also the bottom of the sea.
ASKS_WHY = re.compile(
    r"^\W*(why|por qué|por que|porque|pourquoi|perché|warum|weshalb|wieso)\b"
    r"|\b(reasons? (why|for|that|behind)|(raz[oó]n|motivo) (por|de que|para)|raison (pour|de)|(ragione|motivo) (per|del)"
    r"|(razão|motivo) (pel[oa]|por|para)|aus welchem grund|grund (für|dafür|warum))\b",
    re.IGNORECASE,
)
# How the models start when they talk about the student instead of giving the missing fact: "You omitted that...".
ABOUT_THE_STUDENT = re.compile(
    r"^(?:you|they|the student) (?:(?:have|has|also|only|just) )*(?:omitted|forgot|missed|left out"
    r"|(?:did not|didn't|need to|needed to|should|could) (?:\w+ )?(?:mention|say|explain|include|state|add|give))\b(?: that\b)?[\s:]*"
    # The same in the other languages, only when a whole sentence comes after "that".
    r"|^(?:no (?:has )?(?:mencionaste|dijiste|explicaste|indicaste|mencionado|dicho|explicado|indicado)|(?:te )?(?:faltó|falta|ha faltado)(?: \w+)?"
    r"|(?:olvidaste|omitiste)(?: \w+)?) que\b\s*"
    r"|^(?:tu n'as pas (?:mentionné|dit|expliqué|précisé)|tu as oublié de (?:mentionner|dire|préciser)|il manque) (?:que |qu')"
    r"|^non hai (?:menzionato|detto|spiegato|indicato) che\b\s*"
    r"|^não (?:mencionaste|disseste|explicaste|indicaste|referiste) que\b\s*",
    re.IGNORECASE,
)
# In the six languages. A card with one of these words looks false at first sight.
ABSOLUTE = re.compile(
    r"\b(all|always|never|only|every|none|tod[oa]s?|siempre|nunca|s[oó]lo|solamente|únicamente|tous|toutes|toujours|jamais"
    r"|seulement|uniquement|tutt[eio]|sempre|mai|soltanto|apenas|somente|alle[rs]?|immer|niemals|nie|nur)\b",
    re.IGNORECASE,
)
COMMON_WORDS = frozenset("their they into than has have does".split()).union(*STOPWORDS.values())

Answer = TypeVar("Answer", bound=BaseModel)


class GenerationError(RuntimeError):
    """No model produced a quest that is safe to play."""


class QuotaError(GenerationError):
    """It failed because the free quota ran out, so trying again right away is pointless."""


def ask(
    model: str, system: str, user: str, shape: type[Answer], effort: str = "low", patient: bool = True, deadline: float = math.inf
) -> Answer:
    """The only function that talks to the AI provider. If it is patient, it waits once for the quota to renew.
    The deadline is a moment of time.monotonic(). Every failure is a GroqError or a ValueError."""
    started = time.perf_counter()
    seconds_left = min(TIMEOUT_SECONDS, deadline - time.monotonic())
    if seconds_left <= 0:
        raise ValueError("no time left")
    try:
        # No retries: a second call to the same model could use up its minute.
        response = Groq(timeout=Timeout(seconds_left, connect=min(3, seconds_left)), max_retries=0).chat.completions.create(
            model=model,
            messages=[{"role": "system", "content": system}, {"role": "user", "content": user}],
            response_format={
                "type": "json_schema",
                "json_schema": {"name": shape.__name__, "strict": True, "schema": shape.model_json_schema()},
            },
            reasoning_effort=effort,
            max_completion_tokens=MAX_OUTPUT_TOKENS,
            # Whoever judges has to say the same about the same reason. Only the writer needs variety.
            temperature=1 if shape is Draft else 0,
        )
        raw, tokens = response.choices[0].message.content or "", response.usage.total_tokens if response.usage else "?"
    except (AttributeError, IndexError, TypeError) as error:  # an answer with no choices, or a page that is not JSON
        raise ValueError("the provider sent an answer without content") from error
    except RateLimitError as error:
        seconds = _seconds_to_wait(error)
        if not patient or seconds is None or time.monotonic() + seconds >= deadline:
            raise
        log.info("step=%s model=%s waits %.0f s for quota", shape.__name__, model, seconds)
        time.sleep(seconds)
        return ask(model, system, user, shape, effort, patient=False, deadline=deadline)
    except BadRequestError as error:
        # Groq rejects some answers over small format slips, such as wrapping them in a list.
        body = error.body.get("error") if isinstance(error.body, dict) else None
        raw, tokens = body.get("failed_generation") if isinstance(body, dict) else None, "?"
        if not raw or not isinstance(raw, str):
            raise
    log.info("step=%s model=%s seconds=%.1f tokens=%s", shape.__name__, model, time.perf_counter() - started, tokens)
    try:
        data = json.loads(raw)
    except RecursionError as error:  # a model that gets stuck writing brackets
        raise ValueError("the answer is nested too deep") from error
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


# "since" and "so" are left out: they also mean other things.
SAYS_WHY = re.compile(
    r",?\s+(?:because|due to|so that|porque|ya que|debido a|para que|parce que|puisque|à cause de|afin de|perché|poiché|affinché"
    r"|devido a|weil|aufgrund)\b.*$",
    re.IGNORECASE | re.DOTALL,
)


def without_why(text: str) -> str:
    """ "It gets hot because it is thin" leaves nothing to explain. The checkers see what is left."""
    short = SAYS_WHY.sub("", text)
    if short == text or len(short.split()) < 2:
        return text
    return short + "." if text.rstrip().endswith(".") else short


SAYS_THE_RESULT = re.compile(r",\s+(?:so|así que|por lo que|donc|quindi|perciò|por isso|então|deshalb|daher)\s+(.+)$", re.IGNORECASE | re.DOTALL)


def without_result(reason: str, said: str) -> str:
    """ "Workers were missing, so they asked for more" says the answer again after the cause."""
    tail = SAYS_THE_RESULT.search(reason)
    if not tail or not repeats(tail[1], said) or len(reason[: tail.start()].split()) < 2:
        return reason
    return reason[: tail.start()] + ("." if reason.rstrip().endswith(".") else "")


def stands_out(right: str, wrong: list[str]) -> bool:
    """Clearly the longest card: a student can pick it without knowing anything."""
    return bool(wrong) and len(right) > 1.1 * max(map(len, wrong))


# None of these is a word of the other five languages.
# shortcut: it only finds English, which is what the models slip into. Look for the other languages if one ever appears.
ENGLISH = re.compile(r"\b(?:the|what|which|who|how|does|should|they|someone)\b")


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

    in_english = language_name(sentences) in ("English", None)

    def problem(item: Explained) -> str | None:
        if not in_english and set(ENGLISH.findall(item.model_dump_json().lower())) - set(ENGLISH.findall(notes.lower())):
            return "in English, and the notes are not"
        if not 1 <= item.source_sentence_id <= len(sentences):
            return "unknown sentence"
        if any(label not in notes for label in re.findall(r"\bS\d{1,2}\b", item.model_dump_json())):
            return "mentions a sentence number"
        if not three_different([item.right_reason, *item.wrong_reasons]):
            return "needs 3 different reasons"
        named = NAMES_THE_NOTES.search(item.right_reason)
        if named and named[0].lower() not in notes.lower():  # in Literature, "the text" is the subject
            return "talks about the notes"
        if isinstance(item, DraftQuestion):
            if not item.question.strip() or not three_different([item.right_answer, *item.wrong_answers]):
                return "needs a question and 3 different answers"
            if ASKS_WHY.search(item.question):
                return "asks why, and that comes after"
            # "Which is bigger, A or B?" names a wrong answer too, so it gives nothing away.
            if repeats(item.right_answer, item.question) and not any(repeats(a, item.question) for a in item.wrong_answers):
                return "the question gives the answer away"
            if repeats(item.right_reason, f"{item.question} {item.right_answer}"):
                return "the reason only repeats the answer"
        elif not item.text.strip():
            return "empty text"
        elif isinstance(item, FalseStatement) and repeats(item.right_reason, f"{item.text} {item.fixed_part}"):
            return "the reason only fixes the mistake"
        return None

    for name in ITEMS:
        kept = []
        for item in getattr(draft, name):
            if isinstance(item, DraftQuestion):
                item.right_reason = without_result(item.right_reason, f"{item.question} {item.right_answer}")
            # We ask for three wrong reasons and play two: the longest and the shortest, so that the length of the right one says nothing.
            wrong = sorted(dict.fromkeys(item.wrong_reasons), key=len, reverse=True)
            fair = [reason for reason in wrong if not tells(item.right_reason, [reason])]
            wrong = fair if len(fair) > 1 else sorted(wrong, key=lambda reason: reason not in fair)
            item.wrong_reasons = [*wrong[:1], *wrong[1:][-1:]]
            if isinstance(item, DraftQuestion):
                item.right_answer = without_why(item.right_answer)
                item.wrong_answers = [without_why(answer) for answer in item.wrong_answers[:2]]
            elif isinstance(item, TrueStatement):  # in a false one, the mistake can be in the cause
                item.text = without_why(item.text)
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


def judge(request: str, model: str, deadline: float = math.inf) -> StatementCheck:
    """Says which statements are true. In our tests, the model that reads reasons is the strictest one here.
    It writes 1,000 tokens a minute at most, so when it is busy the other checker takes its place."""
    try:
        return ask(READER_MODEL, CHECKER_PROMPT, request, StatementCheck, "none", deadline=deadline)
    except (GroqError, ValueError) as error:
        _log_failure("judging", READER_MODEL, error)
        if model == READER_MODEL:
            raise
    # These ones need more thought to judge than to write: with "low" they accept statements that could be true.
    return ask(model, CHECKER_PROMPT, request, StatementCheck, "medium", deadline=deadline)


def empty_reasons(reasons: list[tuple[str, str]], deadline: float = math.inf) -> set[int]:
    """The places of the reasons that only repeat what the student has just read, or add a detail that explains nothing.
    It is a request of its own: asked together with the questions, the small model never found any."""
    try:
        result = ask(READER_MODEL, REASONS_PROMPT, reasons_request(reasons), ReasonCheck, "none", deadline=deadline)
    except (GroqError, ValueError) as error:
        _log_failure("judging the reasons", READER_MODEL, error)
        return set()
    return {r.id for r in result.reasons if r.teaches in ("REPEATS", "DETAIL")}


def check_facts(
    draft: Draft, sentences: list[str], model: str, rng: random.Random, deadline: float = math.inf
) -> tuple[Draft, Draft]:
    """The checker never sees our answers. Anything it disagrees with is dropped.
    Returns the items whose reason teaches something, and then all that is right, with those first."""

    def proof(item: Explained) -> str:
        return sentences[item.source_sentence_id - 1]

    def fixed(item: FalseStatement) -> str:
        """The false statement with its mistake fixed. If it is still false, it had a second mistake."""
        return item.text.replace(item.wrong_part, item.fixed_part, 1)

    items = [(s, s.text) for s in (*draft.true_statements, *draft.false_statements)]
    items += [(s, fixed(s)) for s in draft.false_statements if s.wrong_part and s.fixed_part.strip() and fixed(s) != s.text]
    # The small checker also accepts answers that go further than the notes, above all in new situations.
    items += [(q, f"{q.question} {q.right_answer}") for q in (*draft.questions, *draft.what_ifs)]
    rng.shuffle(items)
    # Two requests: the questions say which statements are meant to be false, and the small model
    # trusts that hint. In our tests, it then accepted as false 22 of 30 that could be true, not 6.
    result = judge(statements_request([(text, proof(item)) for item, text in items]), model, deadline)
    verdicts = {
        s.id: Verdict.UNCLEAR if s.both_can_be_true == (s.verdict is Verdict.CONTRADICTED) else s.verdict
        for s in result.statements
    }
    judged = {(id(item), text == getattr(item, "text", text)): verdicts.get(i) for i, (item, text) in enumerate(items)}
    kept = draft.model_copy()
    kept.true_statements = [s for s in draft.true_statements if judged[id(s), True] is Verdict.SUPPORTED]
    kept.false_statements = [s for s in draft.false_statements if judged[id(s), True] is Verdict.CONTRADICTED]

    questions, expected = [], []
    reasons: dict[int, tuple[str, str]] = {}  # by the number of their question

    def question(text: str, item: Explained, options: list[str], position: int) -> int:
        questions.append((text, proof(item), options))
        expected.append(position)
        return len(expected) - 1

    def why(text: str, item: Explained) -> int:
        number = question(text, item, *mix(item.right_reason, item.wrong_reasons, rng))
        reasons[number] = (text, item.right_reason)
        return number

    trues = [(s, why(f'Why is this true: "{s.text}"', s)) for s in kept.true_statements]
    falses, parts = [], []
    for item in kept.false_statements:
        falses.append((item, why(f'Why is this false: "{item.text}"', item)))
        pieces, position = split_around(item.text, item.wrong_part)
        if pieces and judged.get((id(item), False)) is Verdict.SUPPORTED:
            parts.append((item, question(f'Which part must change to make this true: "{item.text}"', item, pieces, position)))
    asked = {
        name: [
            (
                q,
                question(q.question, q, *mix(q.right_answer, q.wrong_answers, rng)),
                why(f'The answer to "{q.question}" is "{q.right_answer}". Why?', q),
            )
            for q in getattr(draft, name)
            if judged[id(q), True] is Verdict.SUPPORTED
        ]
        for name in ("questions", "what_ifs")
    }

    # "low" keeps both checks within the tokens the free tier allows each minute. The one that reads reasons has fewer.
    effort = "none" if model == READER_MODEL else "low"
    with ThreadPoolExecutor(1) as another:  # two models at the same time, so that nobody waits longer
        empty = another.submit(empty_reasons, list(reasons.values()), deadline)
        result = ask(model, CHECKER_PROMPT, questions_request(questions), QuestionCheck, effort, deadline=deadline)
        repeated = {number for place, number in enumerate(reasons) if place in empty.result()}
    answers = {q.id: q for q in result.questions}

    def agrees(*numbers: int) -> bool:
        return all(n in answers and answers[n].answer == expected[n] for n in numbers)

    for group in (trues, falses, *asked.values()):
        group.sort(key=lambda row: row[-1] in repeated)  # the number of the reason is the last thing in each row
    with_part = {id(item) for item, n in parts if agrees(n)}

    def only(explains: Callable[[int], bool]) -> Draft:
        """The items whose reason passes."""
        solid = {
            name: [q for q, answer, reason in asked[name] if agrees(answer) and answers[answer].proven and explains(reason)]
            for name in asked
        }
        picked = kept.model_copy(update=solid)
        # A true statement without a good reason can still go next to a false one.
        picked.true_statements = [s if explains(n) else s.model_copy(update={"wrong_reasons": []}) for s, n in trues]
        picked.false_statements = [
            s if id(s) in with_part else s.model_copy(update={"wrong_part": ""}) for s, n in falses if explains(n)
        ]
        log.info(
            "checker=%s kept %s", model, " ".join(f"{n}={len(getattr(picked, n))}/{len(getattr(draft, n))}" for n in ITEMS)
        )
        return picked

    return only(lambda n: agrees(n) and n not in repeated), only(agrees)


def tells(right: str, wrong: list[str]) -> bool:
    """The wrong cards say "all" or "never" and the right one does not: a student can rule them out by that alone."""
    return any(map(ABSOLUTE.search, wrong)) and not ABSOLUTE.search(right)


def choose(
    draft: Draft, sentences: list[str], rng: random.Random, fewest: int, better: Draft | None, with_trio: bool
) -> list[dict]:
    """One question of each kind if there is material, and never two about the same sentence.
    With `better`, the rest of the draft only comes in until there are enough questions for a game."""
    solid = [item for name in ITEMS for item in getattr(better or draft, name)]

    def says_why(item: Explained) -> bool:
        return bool(GIVES_THE_WHY.search(sentences[item.source_sentence_id - 1]))

    # The items with a good reason go first, then the ones with a cause to explain, then the ones whose right card does not stand out.
    def worst(item: Explained) -> tuple[bool, bool, bool]:
        cards = [(item.right_reason, item.wrong_reasons)]
        if isinstance(item, DraftQuestion):
            cards.append((item.right_answer, item.wrong_answers))
        return item not in solid, not says_why(item), any(stands_out(*card) or tells(*card) for card in cards)

    # Variety first: false statements that repeat an error type go last.
    seen, fresh, repeated = set(), [], []
    for item in draft.false_statements:
        (repeated if item.error_type in seen else fresh).append(item)
        seen.add(item.error_type)
    false = sorted(fresh + repeated, key=worst)
    # A true sentence that already says why can sit next to a false one, but it cannot be asked about.
    true = sorted(
        (
            s for s in draft.true_statements
            if s.wrong_reasons and not GIVES_THE_WHY.search(s.text) and not repeats(s.right_reason, s.text)
        ),
        key=worst,
    )
    questions = sorted(draft.questions, key=worst)

    def good(items: list[Explained]) -> list[Explained]:
        return [item for item in items if item in solid]

    # A new situation is a guess when its sentence gives no cause: those ones are the last resort.
    what_ifs, guesses = [], []
    for item in sorted(draft.what_ifs, key=worst):
        (what_ifs if says_why(item) else guesses).append(item)
    used: set[int] = set()
    made: list[dict] = []

    def left(items: list[Explained]) -> list[Explained]:
        return [i for i in items if i.source_sentence_id not in used]

    def take(items: list[Explained]) -> Explained | None:
        item = next(iter(left(items)), None)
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

    def add_true_or_false(true: list, false: list) -> None:
        answers = [q["right_option"] for q in made if q["kind"] is Kind.TRUE_FALSE]
        trues, falses = answers.count(0), answers.count(1)
        false_first = trues > falses or (trues == falses and rng.random() < 0.5)
        if item := take(false if false_first else true) or take(true if false_first else false):
            add(Kind.TRUE_FALSE, item, item.text, TRUE_OR_FALSE, int(isinstance(item, FalseStatement)))

    # The kinds that are harder to fill choose first.
    add_question(Kind.WHAT_IF, good(what_ifs))
    add_question(Kind.BEST_ANSWER, good(questions))
    if item := take([s for s in good(false) if s.wrong_part]):
        add(Kind.FIND_MISTAKE, item, " ".join(item.text.split()), *split_around(item.text, item.wrong_part))
    if with_trio and (item := take(good(false))):
        # The closest in the notes, so that the three sentences stay on one subject.
        pool = {s.source_sentence_id: s for s in draft.true_statements if s.source_sentence_id not in used}
        near = sorted(pool, key=lambda source: abs(source - item.source_sentence_id))[:2]
        if len(near) == 2:
            used.update(near)
            add(Kind.FIND_FALSE, item, "", *mix(item.text, [pool[source].text for source in near], rng))
        else:
            used.remove(item.source_sentence_id)

    def fill(goal: int, true: list, false: list, questions: list, what_ifs: list) -> None:
        while len(made) < goal:
            before = len(made)
            add_true_or_false(true, false)
            if len(made) < goal:
                add_question(Kind.BEST_ANSWER, questions)
            if len(made) == before:
                add_question(Kind.WHAT_IF, what_ifs)
            if len(made) == before:
                break  # nothing left: a shorter game is better than a repeated question

    fill(BATCH, good(true), good(false), good(questions), good(what_ifs))
    if better:
        fill(MIN_QUESTIONS, true, false, questions, what_ifs)
        fill(fewest, [], [], [], guesses)
    return made


def assemble(
    draft: Draft, sentences: list[str], rng: random.Random, fewest: int = MIN_QUESTIONS, better: Draft | None = None
) -> QuestPack:
    """The longest game that the material allows. `better` is the part of the draft that did not give enough by itself."""
    # Finding the false one of three takes 3 sentences, and short notes run out of them.
    made = max((choose(draft, sentences, rng, fewest, better, trio) for trio in (True, False)), key=len)
    order = list(Kind)
    made.sort(key=lambda q: order.index(q["kind"]))
    return QuestPack.model_validate({"topic": draft.topic, "questions": made}, context={"sentences": sentences, "fewest": fewest})


def best_pack(good: Draft, right: Draft, sentences: list[str], rng: random.Random, fewest: int = MIN_QUESTIONS) -> QuestPack:
    """Weak reasons only come in when there are not enough good ones: they are better than no game."""
    try:
        return assemble(good, sentences, rng)
    except ValueError:
        return assemble(right, sentences, rng, fewest, good)


def _log_failure(step: str, model: str, error: Exception) -> None:
    # Validation errors quote their input, and the input is the student's notes.
    reason = [e["msg"] for e in error.errors()] if isinstance(error, ValidationError) else type(error).__name__
    log.warning("%s failed with %s: %s", step, model, reason)


def tally(written: Draft, draft: Draft, right: Draft) -> Checks:
    """`draft` is what the code left of `written`, and `right` is what the checkers left of `draft`."""

    def texts(some: Draft) -> list[str]:
        return [getattr(item, "text", None) or item.question for name in ITEMS for item in getattr(some, name)]

    kept = texts(right)
    refused = [text for text in texts(draft) if text not in kept]
    return Checks(written=len(texts(written)), thrown=len(texts(written)) - len(kept), example=refused[0] if refused else "")


def build_quest(sentences: list[str], fewest: int = MIN_QUESTIONS) -> QuestPack:
    rng = random.Random()
    out_of_quota = False
    deadline = time.monotonic() + MAX_BUILD_SECONDS
    # The small model checks first because it has its own quota. If it is not available or rejects
    # too much, the big one gives a second opinion, without seeing which answers were meant to be
    # right. The small model never checks itself: in our tests it approved its own mistakes. If the big
    # one is not available at all, the small one writes and the one that reads reasons checks.
    for writer, checkers in ((MAIN_MODEL, (BACKUP_MODEL, MAIN_MODEL)), (BACKUP_MODEL, (MAIN_MODEL, READER_MODEL))):
        if time.monotonic() > deadline:
            break
        try:
            written = ask(writer, WRITER_PROMPT, writer_request(sentences), Draft, deadline=deadline)
            draft = clean(written, sentences)
        except (GroqError, ValueError) as error:
            _log_failure("writing", writer, error)
            out_of_quota |= isinstance(error, RateLimitError)
            continue
        if sum(len(getattr(draft, name)) for name in ITEMS) < fewest:
            log.warning("writing with %s left too little material", writer)
            continue
        for checker in checkers:
            if time.monotonic() > deadline:
                break
            try:
                good, right = check_facts(draft, sentences, checker, rng, deadline)
                pack = best_pack(good, right, sentences, rng, fewest)
                return pack.model_copy(update={"checks": tally(written, draft, right)})
            except (GroqError, ValueError) as error:
                _log_failure("checking", checker, error)
                out_of_quota |= isinstance(error, RateLimitError)
    raise (QuotaError if out_of_quota else GenerationError)("no model produced a quest that is safe to play")


def readers() -> Iterator[tuple[str, str, bool, float]]:
    """Who reads, and until when. The last one may wait for quota, so it gets all the time that is left."""
    end = time.monotonic() + MAX_READ_SECONDS
    for model, effort, patient in READERS:
        yield model, effort, patient, end if patient else min(end, time.monotonic() + FIRST_READ_SECONDS)


def missing_fact(missing: str, reason: str) -> str:
    """The fact without "You omitted that". If the AI only talks about the student, the checked reason takes its place."""
    missing = missing.strip()
    fact = ABOUT_THE_STUDENT.sub("", missing)
    if (fact != missing and len(_words(fact)) < 2) or re.search(
        r"^(you|they (confused|mixed|repeated|swapped)|no (has )?(mencion|explic)\w+|no (dijiste|has dicho)|olvidaste|omitiste|te (falt|ha faltado)\w*"
        r"|tu (n'as|as oublié)|non hai|não (mencionaste|disseste|explicaste)|du hast)\b|\b(the student|expected reason)\b", fact, re.IGNORECASE
    ):
        return reason
    return fact[:1].upper() + fact[1:]


def in_their_language(understood: str, language: str | None) -> str:
    """Told to start with "You", the AI once wrote "You entendiste" to a Spanish student."""
    if language in (None, "English") or not understood.startswith("You "):
        return understood
    said = {"French": "tu ", "German": "du "}.get(language, "") + understood[4:]
    return said[:1].upper() + said[1:]


def grade_reason(question: str, answer: str, reason: str, evidence: str, student: str, language: str | None) -> Feedback:
    """Compares what the student wrote with the reason that was already checked. The language is the one of the whole notes:
    one sentence is not enough to tell Spanish from Portuguese."""
    request = grader_request(question, answer, reason, evidence, student, language)
    for model, effort, patient, deadline in readers():
        try:
            feedback = ask(model, GRADER_PROMPT, request, Feedback, effort, patient, deadline)
            feedback.missing = missing_fact(feedback.missing, reason)
            feedback.understood = in_their_language(feedback.understood, language)
            return feedback
        except (GroqError, ValueError) as error:
            _log_failure("grading", model, error)
    raise GenerationError("no model could read the reason")


def explain_mistake(question: str, chosen: str, right: str, evidence: str, language: str | None) -> str:
    """Two sentences on why the choice was wrong. It runs only after the student has answered."""
    request = tutor_request(question, chosen, right, evidence, language)
    for model, effort, patient, deadline in readers():
        try:
            text = " ".join(ask(model, TUTOR_PROMPT, request, Tutor, effort, patient, deadline).explanation.split())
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
    for model, effort, patient, deadline in readers():
        try:
            reply = ask(model, CHAT_PROMPT, request, ChatAnswer, effort, patient, deadline)
        except (GroqError, ValueError) as error:
            _log_failure("chat", model, error)
            continue
        sources = sorted({n for n in reply.sources if n in allowed})
        answer = " ".join(reply.answer.split())[:600]
        return (answer, sources) if answer and sources else (NOT_IN_NOTES, [])
    raise GenerationError("no model could answer")
