"""What the models write, what we accept and what the browser sees."""
from enum import Enum

from pydantic import BaseModel, ConfigDict, ValidationInfo, model_validator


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


# The sentence number goes first, so that the model picks the evidence before writing.


class TrueStatement(Strict):
    source_sentence_id: int
    text: str


class DraftQuestion(Strict):
    question: str
    right_answer: str
    wrong_answers: list[str]
    explanation: str


class FalseStatement(Strict):
    source_sentence_id: int
    error_type: ErrorType
    text: str
    right_reason: str
    wrong_reasons: list[str]
    bridge_challenge: DraftQuestion


class Draft(Strict):
    topic: str
    true_statements: list[TrueStatement]
    false_statements: list[FalseStatement]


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


class FactCheck(Strict):
    statements: list[CheckedStatement]
    questions: list[CheckedQuestion]


# --- Safe to play -----------------------------------------------------------


class Statement(Strict):
    text: str
    is_trap: bool
    source_sentence_id: int


class Question(Strict):
    question: str
    options: list[str]
    correct_option_index: int
    explanation: str


class Case(Strict):
    error_type: ErrorType
    statements: list[Statement]
    why_trap_options: list[str]
    correct_reason_index: int
    bridge_challenge: Question


def three_different(texts: list[str]) -> bool:
    return len(texts) == 3 and all(t.strip() for t in texts) and len({t.strip().lower() for t in texts}) == 3


class QuestPack(Strict):
    """Validate with context={"sentences": [...]}."""

    topic: str
    cases: list[Case]

    @model_validator(mode="after")
    def check_rules(self, info: ValidationInfo) -> "QuestPack":
        total = len(info.context["sentences"])
        traps = []
        for case in self.cases:
            bridge = case.bridge_challenge
            for texts in ([s.text for s in case.statements], case.why_trap_options, bridge.options):
                if not three_different(texts):
                    raise ValueError("expected 3 different texts")
            if case.correct_reason_index not in range(3) or bridge.correct_option_index not in range(3):
                raise ValueError("correct index out of range")
            sources = [s.source_sentence_id for s in case.statements]
            if any(not 1 <= source <= total for source in sources):
                raise ValueError("source_sentence_id out of range")
            trap = [s.source_sentence_id for s in case.statements if s.is_trap]
            if len(trap) != 1:
                raise ValueError("expected exactly 1 trap per case")
            if sources.count(trap[0]) > 1:
                raise ValueError("a true statement gives away the trap")
            traps += trap
        if len(traps) != 3 or len(set(traps)) != 3:
            raise ValueError("expected 3 cases with traps from different sentences")
        return self


class PublicCase(Strict):
    statements: list[str]


class QuestPublic(Strict):
    """Sent before the student answers: no trap, error type, indexes or quotes."""

    quest_id: str
    topic: str
    cases: list[PublicCase]

    @classmethod
    def from_pack(cls, quest_id: str, pack: QuestPack) -> "QuestPublic":
        return cls(
            quest_id=quest_id,
            topic=pack.topic,
            cases=[
                PublicCase(
                    statements=[s.text for s in case.statements],
                )
                for case in pack.cases
            ],
        )
