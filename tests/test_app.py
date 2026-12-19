"""The API: rules of the game, limits and leaks."""
import json
import time

import pytest
from fastapi.testclient import TestClient

import ai_engine
import app as server

NOTES = (server.HERE / "samples" / "dns-tcp.txt").read_text(encoding="utf-8")
PACK = server.SAMPLES["dns-tcp"][1]
TRAPS = [next(i for i, s in enumerate(c.statements) if s.is_trap) for c in PACK.cases]
SECRETS = ("is_trap", "correct_reason_index", "correct_option_index", "source_sentence_id", "error_type", "quote")


@pytest.fixture
def client(monkeypatch):
    server.SESSIONS.clear()
    server.quota.update(used=0, visitors=server.Counter())
    monkeypatch.setattr(server, "build_quest", lambda sentences: PACK)
    return TestClient(server.app)


@pytest.fixture
def game(client):
    quest_id = client.post("/api/samples/dns-tcp").json()["quest_id"]

    def send(case, step, choice):
        return client.post(f"/api/quest/{quest_id}/answer", json={"case_index": case, "step": step, "choice": choice})

    send.id = quest_id
    return send


def wrong(right):
    return (right + 1) % 3


def test_every_sample_can_be_played_without_ai(client):
    listed = client.get("/api/samples").json()
    assert [s["title"] for s in listed] == ["DNS and TCP", "Phishing and passwords", "Photosynthesis"]
    for sample in listed:
        response = client.post(f"/api/samples/{sample['id']}")
        assert len(response.json()["cases"]) == 3
        assert not any(secret in response.text for secret in SECRETS)
    assert server.quota["used"] == 0
    assert client.post("/api/samples/nope").status_code == 404


def test_the_solved_example_on_the_home_page_does_not_spoil_a_sample():
    quote = "Unlike TCP, UDP does not perform a handshake"
    assert quote in (server.HERE / "static" / "app.js").read_text(encoding="utf-8")
    for sentences, pack in server.SAMPLES.values():
        assert not any(sentences[s.source_sentence_id - 1].startswith(quote) for c in pack.cases for s in c.statements)


def test_perfect_case(game):
    case, trap = PACK.cases[0], TRAPS[0]
    first = game(0, "statement", trap)
    assert first.json() == {"correct": True, "reasons": case.why_trap_options}
    second = game(0, "reason", case.correct_reason_index).json()
    assert second["correct"] and second["bridge"] is None
    assert second["quote"] == server.SAMPLES["dns-tcp"][0][case.statements[trap].source_sentence_id - 1]
    assert game(1, "statement", 0).status_code == 200


def test_wrong_statement_reveals_the_proof_and_opens_the_quick_question(game):
    case, picked = PACK.cases[0], wrong(TRAPS[0])
    reply = game(0, "statement", picked).json()
    assert (reply["correct"], reply["false_index"]) == (False, TRAPS[0])
    assert reply["picked_quote"] == server.SAMPLES["dns-tcp"][0][case.statements[picked].source_sentence_id - 1]
    assert set(reply["bridge"]) == {"question", "options"}
    assert game(0, "reason", 0).status_code == 409
    right = case.bridge_challenge.correct_option_index
    assert game(0, "bridge", right).json()["correct"]


def test_wrong_reason_opens_the_quick_question(game):
    game(0, "statement", TRAPS[0])
    reply = game(0, "reason", wrong(PACK.cases[0].correct_reason_index)).json()
    assert not reply["correct"] and reply["picked_quote"] is None
    bridge = PACK.cases[0].bridge_challenge
    last = game(0, "bridge", wrong(bridge.correct_option_index)).json()
    assert last == {
        "correct": False,
        "answer": bridge.options[bridge.correct_option_index],
        "explanation": bridge.explanation,
    }


def test_no_second_tries_but_lost_replies_can_be_asked_again(game):
    picked = wrong(TRAPS[0])
    first = game(0, "statement", picked)
    assert game(0, "statement", TRAPS[0]).status_code == 409
    assert game(0, "statement", picked).json() == first.json()


def test_steps_and_cases_cannot_be_skipped(game):
    assert game(0, "reason", 0).status_code == 409
    assert game(0, "bridge", 0).status_code == 409
    assert game(1, "statement", 0).status_code == 409
    game(0, "statement", wrong(TRAPS[0]))
    assert game(1, "statement", 0).status_code == 409


@pytest.mark.parametrize("body", [(3, "statement", 0), (0, "statement", -1), (0, "statement", 3), (0, "cheat", 0)])
def test_invalid_answers_are_rejected(game, body):
    assert game(*body).status_code == 422


def test_sessions_expire_and_are_limited(client, game, monkeypatch):
    start = time.monotonic()
    monkeypatch.setattr(server.time, "monotonic", lambda: start + server.SESSION_SECONDS + 10)
    response = game(0, "statement", 0)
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
    def fail(sentences):
        raise ai_engine.GenerationError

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
        assert client.post(f"/api/quest/{quest_id}/report", json={"case_index": 0}).status_code == 204
    reports = [r.getMessage() for r in caplog.records if r.getMessage().startswith("report")]
    assert len(reports) == 1
    assert json.loads(reports[0].removeprefix("report ")) == {"case": 0, "type": "INVERTED_DIRECTION", "sample": False}


def test_pages_are_protected(client):
    response = client.get("/")
    assert response.status_code == 200 and "default-src 'self'" in response.headers["content-security-policy"]
    assert client.get("/health").json() == {"status": "ok"}
