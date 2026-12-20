"""The API: rules of the game, limits and leaks."""
import json
import time

import pytest
from fastapi.testclient import TestClient

import ai_engine
import app as server
from schemas import Feedback

NOTES = (server.HERE / "samples" / "dns-tcp.txt").read_text(encoding="utf-8")
SENTENCES, PACK = server.SAMPLES["dns-tcp"]
LAST = len(PACK.questions) - 1
SECRETS = ("right_option", "right_reason", "reasons", "source_sentence_id", "error_type", "quote")
FEEDBACK = Feedback(understood="You saw the main idea.", missing="", verdict="GOT_IT")


@pytest.fixture
def client(monkeypatch):
    server.SESSIONS.clear()
    server.quota.update(used=0, visitors=server.Counter(), explained=0, explainers=server.Counter())
    monkeypatch.setattr(server, "build_quest", lambda sentences: PACK)
    monkeypatch.setattr(server, "grade_reason", lambda *_: FEEDBACK)
    return TestClient(server.app)


class Game:
    def __init__(self, client):
        self.client = client
        self.url = f"/api/quest/{client.post('/api/samples/dns-tcp').json()['quest_id']}"

    def send(self, index, step, choice):
        return self.client.post(f"{self.url}/answer", json={"index": index, "step": step, "choice": choice})

    def explain(self, text, index=LAST, **options):
        return self.client.post(f"{self.url}/explain", json={"index": index, "text": text}, **options)

    def to_the_last_reason(self):
        for i, question in enumerate(PACK.questions):
            self.send(i, "answer", question.right_option)
            if i < LAST:
                self.send(i, "why", question.right_reason)


@pytest.fixture
def game(client):
    return Game(client)


def wrong(right):
    return (right + 1) % 3


def test_every_sample_can_be_played_without_ai(client):
    listed = client.get("/api/samples").json()
    assert [s["title"] for s in listed] == ["DNS and TCP", "Phishing and passwords", "Photosynthesis"]
    for sample in listed:
        response = client.post(f"/api/samples/{sample['id']}")
        assert [q["kind"] for q in response.json()["questions"]] == [kind.value for kind in server.Kind]
        assert not any(secret in response.text for secret in SECRETS)
    assert server.quota["used"] == 0
    assert client.post("/api/samples/nope").status_code == 404


def test_short_games_have_three_questions_in_the_same_order(client):
    prompts = [(q.kind.value, q.prompt) for q in PACK.questions]
    for start in (lambda: client.post("/api/samples/dns-tcp?short=true"), lambda: client.post("/api/quest", data={"text": NOTES, "short": "true"})):
        places = [prompts.index((q["kind"], q["prompt"])) for q in start().json()["questions"]]
        assert len(places) == 3 and places == sorted(places)
    assert len(PACK.questions) == 5


def test_the_landing_page_does_not_spoil_a_sample():
    page = (server.HERE / "static" / "index.html").read_text(encoding="utf-8")
    for sentences, pack in server.SAMPLES.values():
        for question in pack.questions:
            assert sentences[question.source_sentence_id - 1] not in page
            for text in (question.prompt, *question.reasons, *question.options):
                assert len(text) < 20 or text not in page


def test_a_right_answer_asks_why_before_showing_the_proof(game):
    question = PACK.questions[0]
    first = game.send(0, "answer", question.right_option)
    assert first.json() == {"correct": True, "right": question.right_option, "reasons": question.reasons}
    second = game.send(0, "why", question.right_reason).json()
    assert second["correct"] and second["quote"] == SENTENCES[question.source_sentence_id - 1]
    assert second["reason"] == question.reasons[question.right_reason]
    assert game.send(1, "answer", 0).status_code == 200


def test_a_wrong_answer_still_asks_why(game):
    question = PACK.questions[0]
    reply = game.send(0, "answer", 1 - question.right_option).json()
    assert (reply["correct"], reply["right"], reply["reasons"]) == (False, question.right_option, question.reasons)
    assert "quote" not in reply
    last = game.send(0, "why", wrong(question.right_reason)).json()
    assert (last["correct"], last["right"]) == (False, question.right_reason)
    assert game.send(1, "answer", 0).status_code == 200


def test_the_last_reason_is_written(game, monkeypatch):
    seen = []
    monkeypatch.setattr(server, "grade_reason", lambda *given: seen.append(given) or FEEDBACK)
    game.to_the_last_reason()
    assert game.send(LAST, "why", 0).status_code == 409
    question = PACK.questions[LAST]
    reply = game.explain("  Because UDP does not wait.  ")
    proof = SENTENCES[question.source_sentence_id - 1]
    reason = question.reasons[question.right_reason]
    told = {"reason": reason, "quote": proof, "error_type": None, "reasons": question.reasons, "right": question.right_reason}
    assert reply.json() == {**FEEDBACK.model_dump(), **told}
    assert seen == [(question.prompt, question.options[question.right_option], reason, proof, "Because UDP does not wait.")]
    # A retry gets the same reply without using the AI again. Another text is a second try.
    assert game.explain("Because UDP does not wait.").json() == reply.json() and len(seen) == 1
    assert game.explain("Another reason").status_code == 409


def test_the_text_of_a_pdf_comes_back_to_be_saved(client, monkeypatch):
    monkeypatch.setattr(server, "load_pdf", lambda _: SENTENCES)
    quest = client.post("/api/quest", files={"file": ("a.pdf", b"any")}).json()
    assert server.load_notes(quest["notes"]) == SENTENCES
    assert client.post("/api/quest", data={"text": NOTES}).json()["notes"] is None


def fail(*_):
    raise ai_engine.GenerationError


def test_without_ai_the_last_reason_is_picked(game, monkeypatch):
    monkeypatch.setattr(server, "grade_reason", fail)
    game.to_the_last_reason()
    question = PACK.questions[LAST]
    assert game.explain("Because it is fast.").json() == {"reasons": question.reasons}
    assert game.send(LAST, "why", question.right_reason).json()["correct"]


def test_written_reasons_have_their_own_limit(client, monkeypatch):
    monkeypatch.setattr(server, "MAX_REASONS_PER_VISITOR", 1)
    for ip, read in (("1.1.1.1", True), ("1.1.1.1", False), ("2.2.2.2", True)):
        game = Game(client)
        game.to_the_last_reason()
        reply = game.explain("Because it is fast.", headers={"CF-Connecting-IP": ip}).json()
        assert ("verdict" in reply) == read
    monkeypatch.setattr(server, "MAX_REASONS_PER_DAY", 2)
    game = Game(client)
    game.to_the_last_reason()
    assert "verdict" not in game.explain("Because it is fast.").json()


@pytest.mark.parametrize("text", ["", "   ", "a" * 401])
def test_empty_or_endless_reasons_are_rejected(game, text):
    game.to_the_last_reason()
    assert game.explain(text).status_code == 422
    assert game.explain("Because it is fast.").status_code == 200


def test_reasons_cannot_be_written_early(game):
    assert game.explain("Because.", index=0).status_code == 409
    game.send(0, "answer", 0)
    assert game.explain("Because.", index=0).status_code == 409
    assert game.explain("Because.").status_code == 409


def test_no_second_tries_but_lost_replies_can_be_asked_again(game):
    first = game.send(0, "answer", 1)
    assert game.send(0, "answer", 0).status_code == 409
    assert game.send(0, "answer", 1).json() == first.json()


def test_steps_and_questions_cannot_be_skipped(game):
    assert game.send(0, "why", 0).status_code == 409
    assert game.send(1, "answer", 0).status_code == 409
    game.send(0, "answer", 0)
    assert game.send(1, "answer", 0).status_code == 409


@pytest.mark.parametrize("body", [(5, "answer", 0), (0, "answer", -1), (0, "answer", 2), (0, "answer", 9), (0, "cheat", 0)])
def test_invalid_answers_are_rejected(game, body):
    assert game.send(*body).status_code == 422


def test_short_games_end_at_the_third_question(client):
    game = Game(client)
    game.url = f"/api/quest/{client.post('/api/samples/dns-tcp?short=true').json()['quest_id']}"
    assert game.send(3, "answer", 0).status_code == 422


def test_sessions_expire_and_are_limited(client, game, monkeypatch):
    start = time.monotonic()
    monkeypatch.setattr(server.time, "monotonic", lambda: start + server.SESSION_SECONDS + 10)
    response = game.send(0, "answer", 0)
    assert (response.status_code, response.json()["detail"]) == (404, server.EXPIRED)
    for _ in range(server.MAX_SESSIONS + 5):
        client.post("/api/samples/dns-tcp")
    assert len(server.SESSIONS) == server.MAX_SESSIONS


def test_own_notes(client):
    response = client.post("/api/quest", data={"text": NOTES})
    assert response.status_code == 200
    assert not any(secret in response.text for secret in SECRETS)


def test_bad_notes_do_not_use_the_quota(client):
    for request in ({"data": {"text": "Too short."}}, {"files": {"file": ("a.pdf", b"not a pdf")}}, {"data": {}}):
        assert client.post("/api/quest", **request).status_code in (400, 411)
    assert server.quota["used"] == 0


def test_daily_limit(client, monkeypatch):
    monkeypatch.setattr(server, "MAX_QUESTS_PER_DAY", 1)
    assert client.post("/api/quest", data={"text": NOTES}).status_code == 200
    response = client.post("/api/quest", data={"text": NOTES})
    assert (response.status_code, response.json()["detail"]) == (429, server.NO_QUOTA)


def test_one_visitor_cannot_use_up_the_day(client):
    def ask(ip):
        return client.post("/api/quest", data={"text": NOTES}, headers={"CF-Connecting-IP": ip})

    left = [ask("1.1.1.1").headers["ratelimit-remaining"] for _ in range(server.MAX_QUESTS_PER_VISITOR)]
    assert left == ["4", "3", "2", "1", "0"]
    assert ask("1.1.1.1").json()["detail"] == server.NO_QUOTA_LEFT
    assert ask("2.2.2.2").status_code == 200


def test_our_failures_do_not_count_for_the_visitor(client, monkeypatch):
    monkeypatch.setattr(server, "build_quest", fail)
    client.post("/api/quest", data={"text": NOTES}, headers={"CF-Connecting-IP": "1.1.1.1"})
    assert server.quota["visitors"]["1.1.1.1"] == 0


@pytest.mark.parametrize("error, status", [(ai_engine.QuotaError, 429), (ai_engine.GenerationError, 502)])
def test_ai_failures_have_a_clear_message(client, monkeypatch, error, status):
    def fail(sentences):
        raise error("internal detail")

    monkeypatch.setattr(server, "build_quest", fail)
    response = client.post("/api/quest", data={"text": NOTES})
    assert response.status_code == status and "internal" not in response.text


def test_huge_requests_are_rejected_before_reading_them(client):
    assert client.post("/api/quest", content=b"x" * (server.MAX_BODY_BYTES + 1)).status_code == 413
    assert client.post("/api/quest", content=iter([b"x"])).status_code == 411


def test_reports_never_log_the_notes(client, caplog):
    quest_id = client.post("/api/quest", data={"text": NOTES}).json()["quest_id"]
    for _ in range(2):
        assert client.post(f"/api/quest/{quest_id}/report", json={"index": 0}).status_code == 204
    reports = [r.getMessage() for r in caplog.records if r.getMessage().startswith("report")]
    assert len(reports) == 1
    assert json.loads(reports[0].removeprefix("report ")) == {"question": 0, "kind": "TRUE_FALSE", "sample": False}


def test_pages_are_protected(client):
    response = client.get("/")
    assert response.status_code == 200 and "default-src 'self'" in response.headers["content-security-policy"]
    assert client.get("/health").json() == {"status": "ok"}
