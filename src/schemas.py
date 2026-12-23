"""What the models write, what we accept and what the browser sees."""
from enum import Enum
from typing import Literal

from pydantic import BaseModel, ConfigDict, ValidationError, ValidationInfo, model_validator


class ErrorType(str, Enum):
    WRONG_FACT = "WRONG_FACT"
    TERM_CONFUSION = "TERM_CONFUSION"
    CORRELATION_VS_CAUSATION = "CORRELATION_VS_CAUSATION"
    INVERTED_DIRECTION = "INVERTED_DIRECTION"
    OVER_SCOPE = "OVER_SCOPE"
    MISSING_CONDITION = "MISSING_CONDITION"
    FALSE_ANALOGY = "FALSE_ANALOGY"


class Strict(BaseModel):
    # Groq's strict mode needs additionalProperties: false and every field required.
    model_config = ConfigDict(extra="forbid")


# --- Written by the models -------------------------------------------------
# Shape only: Groq's structured output rejects richer constraints.


class Explained(Strict):
    """Everything the student has to explain. After the fact check, no wrong_reasons means "do not ask why"."""

    source_sentence_id: int  # goes first, so that the model picks the evidence before writing
    right_reason: str
    wrong_reasons: list[str]


class TrueStatement(Explained):
    text: str


class FalseStatement(Explained):
    error_type: ErrorType
    text: str
    wrong_part: str
    fixed_part: str  # what makes the whole statement true when it takes the place of wrong_part


class DraftQuestion(Explained):
    question: str
    right_answer: str
    wrong_answers: list[str]


class Draft(Strict):
    topic: str
    true_statements: list[TrueStatement]
    false_statements: list[FalseStatement]
    questions: list[DraftQuestion]
    what_ifs: list[DraftQuestion]

    @model_validator(mode="before")
    @classmethod
    def keep_whole_items(cls, data):
        """The AI sometimes forgets a field in a few items. The others are still useful."""
        if not isinstance(data, dict):
            return data

        def whole(shape, item) -> bool:
            try:
                shape.model_validate(item)
            except ValidationError:
                return False
            return True

        shapes = {"true_statements": TrueStatement, "false_statements": FalseStatement, "questions": DraftQuestion, "what_ifs": DraftQuestion}
        lists = {name: data.get(name) if isinstance(data.get(name), list) else [] for name in shapes}
        return {**data, **{name: [item for item in items if whole(shapes[name], item)] for name, items in lists.items()}}


class Verdict(str, Enum):
    SUPPORTED = "SUPPORTED"
    CONTRADICTED = "CONTRADICTED"
    UNCLEAR = "UNCLEAR"


class CheckedStatement(Strict):
    id: int
    both_can_be_true: bool  # asked before the verdict, so that the model thinks about it first
    verdict: Verdict


class CheckedQuestion(Strict):
    id: int
    answer: int
    proven: bool  # the evidence is about the same case, and not only about the opposite one


# Two shapes: with a single one, the big model sometimes filled in the part that was not asked.


class StatementCheck(Strict):
    statements: list[CheckedStatement]


class QuestionCheck(Strict):
    questions: list[CheckedQuestion]


class CheckedReason(Strict):
    id: int
    teaches: Literal["CAUSE", "PURPOSE", "CONDITION", "DETAIL", "REPEATS"]  # a reason that only repeats the answer asks for no thinking


class ReasonCheck(Strict):
    reasons: list[CheckedReason]


class Feedback(Strict):
    """What the AI says about a reason that the student wrote."""

    understood: str
    missing: str
    verdict: Literal["GOT_IT", "PARTLY", "NOT_YET"]


class Tutor(Strict):
    """Why the student's choice was wrong, in a few words."""

    explanation: str


class ChatAnswer(Strict):
    """An answer about the notes, with the numbers of the sentences that prove it. No sentence, no answer."""

    answer: str
    sources: list[int]


# --- Safe to play -----------------------------------------------------------


class Kind(str, Enum):
    """In the order they are played: the ones that need more thought go last."""

    TRUE_FALSE = "TRUE_FALSE"
    BEST_ANSWER = "BEST_ANSWER"
    FIND_FALSE = "FIND_FALSE"
    FIND_MISTAKE = "FIND_MISTAKE"
    WHAT_IF = "WHAT_IF"


TRUE_OR_FALSE = ["True", "False"]
MIN_QUESTIONS, MAX_QUESTIONS = 3, 20
BATCH = 5  # what the AI writes in one go: a longer game is written in several


def three_different(texts: list[str]) -> bool:
    return len(texts) == 3 and all(t.strip() for t in texts) and len({t.strip().lower() for t in texts}) == 3


class Question(Strict):
    kind: Kind
    prompt: str  # a sentence or a question, and empty in FIND_FALSE
    options: list[str]
    right_option: int
    reasons: list[str]
    right_reason: int
    source_sentence_id: int
    error_type: ErrorType | None

    @model_validator(mode="after")
    def check_rules(self) -> "Question":
        if self.kind is Kind.TRUE_FALSE:
            fits = self.options == TRUE_OR_FALSE
        elif self.kind is Kind.FIND_MISTAKE:
            fits = 3 <= len(self.options) <= 8 and " ".join(self.options) == self.prompt
        else:
            fits = three_different(self.options)
        if not fits or not three_different(self.reasons):
            raise ValueError("the options do not fit this kind of question")
        if self.right_option not in range(len(self.options)) or self.right_reason not in range(3):
            raise ValueError("right index out of range")
        if not self.prompt.strip() and self.kind is not Kind.FIND_FALSE:
            raise ValueError("empty question")
        return self


class Checks(Strict):
    """What happened to everything that the AI wrote for a game, so that the student can see it."""

    written: int
    thrown: int
    example: str = ""  # one that the checkers did not accept


class QuestPack(Strict):
    """Validate with context={"sentences": [...]}, and "fewest" when a part of a game may be shorter."""

    topic: str
    questions: list[Question]
    checks: Checks | None = None  # the ready-made topics have none

    @model_validator(mode="after")
    def check_rules(self, info: ValidationInfo) -> "QuestPack":
        fewest = info.context.get("fewest", MIN_QUESTIONS)
        if not fewest <= len(self.questions) <= MAX_QUESTIONS:
            raise ValueError(f"expected {fewest} to {MAX_QUESTIONS} questions")
        sources = [q.source_sentence_id for q in self.questions]
        if len(set(sources)) != len(sources):
            raise ValueError("two questions about the same sentence")
        if any(not 1 <= source <= len(info.context["sentences"]) for source in sources):
            raise ValueError("source_sentence_id out of range")
        return self


class PublicQuestion(Strict):
    kind: Kind
    prompt: str
    options: list[str]


class QuestPublic(Strict):
    """Sent before the student answers: no indexes, reasons, error types or quotes."""

    quest_id: str
    topic: str
    questions: list[PublicQuestion]
    planned: int  # how long the game will be; more questions may still be on their way
    language: str  # of the notes, to read them aloud with the right voice
    numbers: list[int] | None = None  # the place of each question in a ready-made topic, so that the browser knows which ones are new
    notes: str | None = None  # the text read from a file, so that the browser can save it
    checks: Checks | None = None


def public(questions: list[Question]) -> list[PublicQuestion]:
    return [PublicQuestion(kind=q.kind, prompt=q.prompt, options=q.options) for q in questions]


class More(Strict):
    """The next part of a long game."""

    questions: list[PublicQuestion]
    planned: int
    checks: Checks | None = None
