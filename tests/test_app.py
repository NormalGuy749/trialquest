"""The API: rules of the game, limits and leaks."""
import io
import itertools
import json
import textwrap
import time
import zipfile
from datetime import timedelta

import httpx
import pytest
from fastapi.testclient import TestClient
from pypdf import PdfWriter

import ai_engine
import app as server
import text_loader
from schemas import Checks, Feedback

LANGUAGES = ["en", "es", "fr", "it", "pt", "de"]
NOTES = (server.HERE / "samples" / "dns-tcp.txt").read_text(encoding="utf-8")
SENTENCES, TOPIC = server.SAMPLES["dns-tcp"]
# A game of five, one of each kind: what the AI writes in one go.
PACK = TOPIC.model_copy(update={"questions": [next(q for q in TOPIC.questions if q.kind is kind) for kind in server.Kind]})
LAST = len(PACK.questions) - 1
SECRETS = ("right_option", "right_reason", "reasons", "source_sentence_id", "error_type", "quote")
FEEDBACK = Feedback(understood="You saw the main idea.", missing="", verdict="GOT_IT")


@pytest.fixture
def client(monkeypatch):
    server.SESSIONS.clear()
    server.quota.update(server.fresh_quota())
    monkeypatch.setattr(server, "ACCOUNTS", False)
    monkeypatch.setenv("GROQ_API_KEY", "a fake one")
    monkeypatch.setitem(server.SAMPLES, "dns-tcp", (SENTENCES, PACK))
    monkeypatch.setattr(server, "MAX_QUESTS_PER_GUEST", server.MAX_QUESTS_PER_VISITOR)
    monkeypatch.setattr(server, "build_quest", lambda sentences, fewest=3: PACK)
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
                self.explain("Because it is like that.", index=i)


@pytest.fixture
def game(client):
    return Game(client)


@pytest.fixture
def picked(client, monkeypatch):
    """A game on a day without written reasons left: every reason is picked from three cards."""
    monkeypatch.setattr(server, "MAX_REASONS_PER_DAY", 0)
    return Game(client)


def wrong(right):
    return (right + 1) % 3


def test_every_sample_can_be_played_without_ai(client, monkeypatch):
    monkeypatch.setitem(server.SAMPLES, "dns-tcp", (SENTENCES, TOPIC))
    order = list(server.Kind)
    listed = client.get("/api/samples").json()
    for language in LANGUAGES:
        assert [s["base"] for s in listed if s["language"] == language] == ["dns-tcp", "phishing", "photosynthesis"]
    for sample in listed:
        assert sample["cards"] == server.MAX_QUESTIONS
        for count in (server.MIN_QUESTIONS, 11, server.MAX_QUESTIONS):
            response = client.post(f"/api/samples/{sample['id']}?count={count}")
            places = [order.index(server.Kind(q["kind"])) for q in response.json()["questions"]]
            assert len(places) == response.json()["planned"] == count and places == sorted(places)
        assert not any(secret in response.text for secret in SECRETS)
    assert server.quota["used"] == 0
    assert client.post("/api/samples/nope").status_code == 404


@pytest.mark.parametrize("language", ["", "-es", "-fr", "-it", "-pt", "-de"])
def test_the_tutorial_game_is_hidden_and_only_its_last_reason_is_written(client, language):
    assert not any(s["id"].startswith("first-steps") for s in client.get("/api/samples").json())
    sentences, pack = server.SAMPLES[f"first-steps{language}"]
    quest = client.post(f"/api/samples/first-steps{language}?count=3").json()
    assert len(quest["questions"]) == len(pack.questions) == 3 and quest["language"] == (language[1:] or "en")
    assert [q.right_option for q in pack.questions] == [q.right_option for q in server.SAMPLES["first-steps"][1].questions]
    for i, question in enumerate(pack.questions):
        reply = client.post(f"/api/quest/{quest['quest_id']}/answer", json={"index": i, "step": "answer", "choice": question.right_option}).json()
        assert reply["reasons"] == (None if i == 2 else question.reasons)
        client.post(f"/api/quest/{quest['quest_id']}/answer", json={"index": i, "step": "why", "choice": question.right_reason})
    reply = client.post(f"/api/quest/{quest['quest_id']}/explain", json={"index": 2, "text": "Because it is like that."}).json()
    assert reply["verdict"] == "GOT_IT" and server.quota["explained"] == 1


def test_short_games_have_three_questions_in_the_same_order(client):
    prompts = [(q.kind.value, q.prompt) for q in PACK.questions]
    for start in (lambda: client.post("/api/samples/dns-tcp?count=3"), lambda: client.post("/api/quest", data={"text": NOTES, "count": "3"})):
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


def test_a_right_answer_asks_why_before_showing_the_proof(picked):
    game = picked
    question = PACK.questions[0]
    first = game.send(0, "answer", question.right_option)
    assert first.json() == {"correct": True, "right": question.right_option, "reasons": question.reasons}
    second = game.send(0, "why", question.right_reason).json()
    assert second["correct"] and second["quote"] == SENTENCES[question.source_sentence_id - 1]
    assert second["reason"] == question.reasons[question.right_reason]
    assert game.send(1, "answer", 0).status_code == 200


def test_a_wrong_answer_still_asks_why(picked):
    game = picked
    question = PACK.questions[0]
    reply = game.send(0, "answer", 1 - question.right_option).json()
    assert (reply["correct"], reply["right"], reply["reasons"]) == (False, question.right_option, question.reasons)
    assert "quote" not in reply
    last = game.send(0, "why", wrong(question.right_reason)).json()
    assert (last["correct"], last["right"]) == (False, question.right_reason)
    assert game.send(1, "answer", 0).status_code == 200


def test_the_student_can_choose_to_pick_a_reason(game):
    body = {"index": 0, "step": "answer", "choice": 0, "write": False}
    assert game.client.post(f"{game.url}/answer", json=body).json()["reasons"] == PACK.questions[0].reasons
    assert game.send(0, "why", 0).status_code == 200 and server.quota["explained"] == 0


def test_every_reason_is_written(game):
    for i, question in enumerate(PACK.questions):
        assert game.send(i, "answer", 0).json()["reasons"] is None
        assert game.send(i, "why", 0).status_code == 409
        assert game.explain("Because it is like that.", index=i).json()["verdict"] == "GOT_IT"
    assert server.quota["explained"] == len(PACK.questions)


def test_saying_i_dont_know_shows_the_reason_without_the_ai(game, monkeypatch):
    monkeypatch.setattr(server, "grade_reason", lambda *_: pytest.fail("called"))
    question = PACK.questions[0]
    game.send(0, "answer", 0)
    reply = game.client.post(f"{game.url}/explain", json={"index": 0, "text": "", "skip": True}).json()
    assert (reply["verdict"], reply["reason"]) == ("NOT_YET", question.reasons[question.right_reason])
    assert server.quota["explained"] == 0 and game.send(1, "answer", 0).status_code == 200


def test_the_reason_the_ai_reads_and_what_comes_back(game, monkeypatch):
    seen = []
    monkeypatch.setattr(server, "grade_reason", lambda *given: seen.append(given) or FEEDBACK)
    game.to_the_last_reason()
    assert game.send(LAST, "why", 0).status_code == 409
    question = PACK.questions[LAST]
    reply = game.explain("  Because UDP does not wait.  ")
    proof = SENTENCES[question.source_sentence_id - 1]
    reason = question.reasons[question.right_reason]
    at = question.source_sentence_id - 1
    around = {"before": SENTENCES[at - 1], "after": SENTENCES[at + 1] if at + 1 < len(SENTENCES) else ""}
    told = {"reason": reason, "quote": proof, **around, "error_type": None, "reasons": question.reasons, "right": question.right_reason}
    assert reply.json() == {**FEEDBACK.model_dump(), **told}
    assert seen[LAST:] == [(question.prompt, question.options[question.right_option], reason, proof, "Because UDP does not wait.", "English")]
    # A second try gets the first reply, with the text that counted, and does not use the AI again.
    first = {**reply.json(), "given": "Because UDP does not wait."}
    assert game.explain("Another reason").json() == first and len(seen) == LAST + 1


def test_the_text_of_a_pdf_comes_back_to_be_saved(client, monkeypatch):
    monkeypatch.setattr(server, "load_file", lambda *_: SENTENCES)
    quest = client.post("/api/quest", files={"file": ("a.pdf", b"any")}).json()
    assert server.load_notes(quest["notes"]) == SENTENCES
    assert client.post("/api/quest", data={"text": NOTES}).json()["notes"] is None


def fail(*_):
    raise ai_engine.GenerationError


@pytest.mark.parametrize("error", [ai_engine.GenerationError, ai_engine.QuotaError])
def test_a_reason_the_ai_could_not_read_does_not_count(game, monkeypatch, error):
    def fail(*_):
        raise error

    monkeypatch.setattr(server, "grade_reason", fail)
    game.send(0, "answer", 0)
    assert game.explain("Because it is fast.", index=0).json() == {"reasons": PACK.questions[0].reasons}
    assert server.quota["explained"] == 0 and server.quota["explainers"]["testclient"] == 0


def test_without_ai_the_last_reason_is_picked(game, monkeypatch):
    game.to_the_last_reason()
    monkeypatch.setattr(server, "grade_reason", fail)
    question = PACK.questions[LAST]
    assert game.explain("Because it is fast.").json() == {"reasons": question.reasons}
    assert game.send(LAST, "why", question.right_reason).json()["correct"]


def test_written_reasons_have_their_own_limit(client, monkeypatch):
    monkeypatch.setattr(server, "MAX_REASONS_PER_VISITOR", 1)

    def written(ip):
        game = Game(client)
        headers = {"CF-Connecting-IP": ip}
        body = {"index": 0, "step": "answer", "choice": 0}
        if client.post(f"{game.url}/answer", json=body, headers=headers).json()["reasons"]:
            return False  # picked, and not written
        return "verdict" in game.explain("Because it is fast.", index=0, headers=headers).json()

    assert [written(ip) for ip in ("1.1.1.1", "1.1.1.1", "2.2.2.2")] == [True, False, True]
    monkeypatch.setattr(server, "MAX_REASONS_PER_DAY", 2)
    assert not written("3.3.3.3")


@pytest.mark.parametrize("text", ["", "   ", "a" * 401])
def test_empty_or_endless_reasons_are_rejected(game, text):
    game.to_the_last_reason()
    assert game.explain(text).status_code == 422
    assert game.explain("Because it is fast.").status_code == 200


LOOSE = {"statement": "True or false: A.", "answer": "True", "reason": "It is so.", "quote": "A is so.", "text": " It is ", "language": "es"}


def test_a_reason_of_a_review_is_read_without_a_game(client, monkeypatch):
    seen = []
    monkeypatch.setattr(server, "grade_reason", lambda *given: seen.append(given) or FEEDBACK)
    assert client.post("/api/explain", json=LOOSE).json() == FEEDBACK.model_dump()
    assert seen == [("True or false: A.", "True", "It is so.", "A is so.", "It is", "Spanish")]
    assert server.quota["explained"] == server.quota["explainers"]["testclient"] == 1
    monkeypatch.setattr(server, "MAX_REASONS_PER_DAY", 1)
    assert client.post("/api/explain", json=LOOSE).json() == {"unread": True} and len(seen) == 1


@pytest.mark.parametrize("error", [ai_engine.GenerationError, ai_engine.QuotaError, IndexError])
def test_a_reason_of_a_review_that_the_ai_cannot_read_does_not_count(client, monkeypatch, caplog, error):
    def fail(*_):
        raise error("It is")

    monkeypatch.setattr(server, "grade_reason", fail)
    assert client.post("/api/explain", json=LOOSE).json() == {"unread": True}
    assert server.quota["explained"] == 0 and "It is" not in caplog.text


@pytest.mark.parametrize(
    "change", [{"text": " "}, {"text": "a" * 401}, {"statement": "a" * 1501}, {"answer": "a" * 501}, {"reason": "a" * 501}, {"quote": "a" * 1001}, {"language": "nl"}]
)
def test_a_reason_of_a_review_has_limits(client, change):
    assert client.post("/api/explain", json=LOOSE | change).status_code == 422
    assert server.quota["explained"] == 0


def test_reasons_cannot_be_written_early(game):
    assert game.explain("Because.", index=0).status_code == 409
    game.send(0, "answer", 0)
    assert game.explain("Because.").status_code == 409


def test_a_second_try_gets_the_reply_to_the_first_one(game):
    first = game.send(0, "answer", 1).json()
    assert game.send(0, "answer", 0).json() == {**first, "given": 1}
    assert game.send(0, "answer", 1).json() == {**first, "given": 1}


def test_a_reason_that_is_being_read_asks_to_wait(game):
    game.send(0, "answer", 0)
    next(iter(server.SESSIONS.values())).turns[0].step = "reading"
    reply = game.explain("Because.", index=0)
    assert reply.status_code == 409 and "still reading" in reply.json()["detail"]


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
    game.url = f"/api/quest/{client.post('/api/samples/dns-tcp?count=3').json()['quest_id']}"
    assert game.send(3, "answer", 0).status_code == 422


def test_sessions_expire_and_are_limited(client, game, monkeypatch):
    start = time.monotonic()
    monkeypatch.setattr(server.time, "monotonic", lambda: start + server.SESSION_SECONDS + 10)
    response = game.send(0, "answer", 0)
    assert (response.status_code, response.json()["detail"]) == (404, server.EXPIRED)
    monkeypatch.setattr(server, "MAX_SESSIONS", 3)
    for i in range(8):
        client.post("/api/samples/dns-tcp", headers={"cf-connecting-ip": f"7.7.7.{i}"})
    assert len(server.SESSIONS) == 3


def test_a_game_lasts_one_hour_after_the_last_move(client, game, monkeypatch):
    start = time.monotonic()
    for i, minutes in enumerate((50, 100)):
        monkeypatch.setattr(server.time, "monotonic", lambda: start + minutes * 60)
        assert game.send(i, "answer", 0).status_code == 200 and game.explain("Because.", index=i).status_code == 200
    # When there are too many games, the one that nobody plays goes first.
    monkeypatch.setattr(server, "MAX_SESSIONS", 2)
    client.post("/api/samples/dns-tcp")
    assert game.send(2, "answer", 0).status_code == 200
    client.post("/api/samples/dns-tcp")
    assert game.explain("Because.", index=2).status_code == 200


def test_the_limits_start_again_the_next_day(client, monkeypatch):
    monkeypatch.setattr(server, "MAX_QUESTS_PER_DAY", 1)
    monkeypatch.setattr(server, "MAX_REASONS_PER_DAY", 1)
    for _ in range(2):
        assert client.post("/api/quest", data={"text": NOTES}).status_code == 200
        assert client.post("/api/quest", data={"text": NOTES}).status_code == 429
        assert "verdict" in client.post("/api/explain", json=LOOSE).json()
        assert client.post("/api/explain", json=LOOSE).json() == {"unread": True}
        server.quota["day"] -= timedelta(days=1)


def test_the_limits_fit_in_the_free_ai():
    # The checker and the judge have 100 requests a day each. A part takes one of the first and two of the second.
    assert 3 * server.MAX_QUESTS_PER_DAY + server.MAX_REASONS_PER_DAY <= 200


@pytest.mark.parametrize("key", ["", "your_groq_key_here"])
def test_without_a_key_the_game_says_so_and_reasons_are_picked(client, monkeypatch, key):
    monkeypatch.setenv("GROQ_API_KEY", key)
    monkeypatch.setattr(server, "grade_reason", lambda *_: pytest.fail("called"))
    response = client.post("/api/quest", data={"text": NOTES})
    assert (response.status_code, response.json()["detail"]) == (503, server.NO_KEY) and server.quota["used"] == 0
    assert Game(client).send(0, "answer", 0).json()["reasons"] == PACK.questions[0].reasons
    assert client.post("/api/explain", json=LOOSE).json() == {"unread": True}


@pytest.mark.parametrize(
    "headers, status",
    [
        ({"sec-fetch-site": "cross-site"}, 403),
        ({"origin": "https://evil.example"}, 403),
        ({"sec-fetch-site": "same-origin", "origin": "http://testserver"}, 200),
        ({"origin": "http://testserver"}, 200),
        ({"origin": "null"}, 200),
        ({}, 200),
    ],
)
def test_another_website_cannot_spend_the_ai(client, headers, status):
    assert client.post("/api/quest", data={"text": NOTES}, headers=headers).status_code == status
    assert server.quota["used"] == (status == 200)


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
    assert (response.status_code, response.json()["detail"]) == (429, server.NO_QUOTA_TODAY)


def test_one_visitor_cannot_use_up_the_day(client):
    def ask(ip):
        return client.post("/api/quest", data={"text": NOTES}, headers={"CF-Connecting-IP": ip})

    left = [ask("1.1.1.1").headers["ratelimit-remaining"] for _ in range(server.MAX_QUESTS_PER_VISITOR)]
    assert left == [str(n) for n in reversed(range(server.MAX_QUESTS_PER_VISITOR))]
    assert ask("1.1.1.1").json()["detail"] == server.NO_QUOTA_LEFT
    assert ask("2.2.2.2").status_code == 200


def test_one_home_counts_once_however_many_addresses_it_has(client, monkeypatch):
    monkeypatch.setattr(server, "MAX_QUESTS_PER_GUEST", 2)
    ips = ["2a0c:5a80:1::1", "2a0c:5a80:1:0:ffff::9", "2a0c:5a80:1::3", "2a0c:5a80:2::1"]
    codes = [client.post("/api/quest", data={"text": NOTES}, headers={"CF-Connecting-IP": ip}).status_code for ip in ips]
    assert codes == [200, 200, 429, 200]


@pytest.mark.parametrize("language", LANGUAGES)
def test_the_example_is_ready_and_uses_no_ai(client, monkeypatch, language):
    monkeypatch.setattr(server, "build_quest", lambda *_: pytest.fail("called"))
    text = client.get(f"/api/example?language={language}").json()["text"]
    quest = client.post("/api/quest", data={"text": text, "count": 5}).json()
    assert len(quest["questions"]) == quest["planned"] == 5 and len({q["kind"] for q in quest["questions"]}) == 5
    assert server.quota["used"] == 0 and quest["language"] == language
    assert server.EXAMPLE not in [s["base"] for s in client.get("/api/samples").json()]


def test_an_example_without_translation_comes_in_english(client):
    assert client.get("/api/example?language=xx").json()["title"] == "Why we have seasons"


@pytest.mark.parametrize("name", [key for key in server.SAMPLES if server.in_language(key)[1] != "en"])
def test_a_translated_deck_asks_the_same_as_the_english_one(name):
    base, language = server.in_language(name)
    ours, theirs = server.SAMPLES[name], server.SAMPLES[base]
    same = [[(q.kind, q.source_sentence_id, q.right_option, q.right_reason, q.error_type) for q in pack.questions] for _, pack in (ours, theirs)]
    assert same[0] == same[1] and len(ours[0]) == len(theirs[0]) and server.language_of(ours[0]) == language


def test_a_topic_starts_with_the_cards_that_are_new(client, monkeypatch):
    monkeypatch.setitem(server.SAMPLES, "dns-tcp", (SENTENCES, TOPIC))
    first = client.post("/api/samples/dns-tcp?count=15").json()["numbers"]
    assert len(set(first)) == 15 and first == sorted(first)
    seen = ",".join(map(str, first))
    second = client.post(f"/api/samples/dns-tcp?count=7&seen={seen}").json()["numbers"]
    new = set(range(20)) - set(first)
    assert new < set(second) and set(second) - new == set(first[:2])  # what the browser puts first comes back first
    assert client.post("/api/samples/dns-tcp?seen=99,x,,3").status_code == 200


@pytest.mark.parametrize("count", [40, 60, 300])
def test_long_notes_are_read_all_over(count):
    sentences = [f"Fact number {i} is about the sun and the sky." for i in range(count)]
    free = list(range(1, count + 1))
    chosen = server.spread(free, sentences)
    assert chosen == sorted(set(chosen)) and len(chosen) <= server.WINDOW
    assert max(b - a for a, b in zip([0, *chosen], [*chosen, count + 1])) <= count / 2.5 + server.RUN
    long = [s * 10 for s in sentences]
    assert sum(len(long[i - 1]) for i in server.spread(free, long)) <= server.MAX_WINDOW_CHARS * 1.05  # about


def test_our_failures_do_not_count_for_the_visitor(client, monkeypatch):
    monkeypatch.setattr(server, "build_quest", fail)
    client.post("/api/quest", data={"text": NOTES}, headers={"CF-Connecting-IP": "1.1.1.1"})
    assert server.quota["visitors"]["1.1.1.1"] == 0


@pytest.mark.parametrize("error, status", [(ai_engine.QuotaError, 429), (ai_engine.GenerationError, 502), (AttributeError, 502)])
def test_ai_failures_have_a_clear_message(client, monkeypatch, error, status):
    def fail(sentences, fewest):
        raise error("internal detail")

    monkeypatch.setattr(server, "build_quest", fail)
    response = client.post("/api/quest", data={"text": NOTES})
    assert response.status_code == status and "internal" not in response.text
    # A busy AI is nobody's fault: it does not count as a game, nor as a failure.
    assert server.quota["used"] == server.quota["failed"]["testclient"] == (status == 502)


def test_huge_requests_are_rejected_before_reading_them(client):
    assert client.post("/api/quest", content=b"x" * (server.MAX_UPLOAD_BYTES + 1)).status_code == 413
    assert client.post("/api/explain", content=b"x" * (server.MAX_BODY_BYTES + 1)).status_code == 413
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


@pytest.fixture
def accounts(client, monkeypatch):
    """Supabase with one good token, and a list of what the server asked it."""
    asked = []

    def supabase(request):
        asked.append(request)
        if request.headers["authorization"] == "Bearer offline":
            raise httpx.ConnectError("down")
        good = request.headers["authorization"] == "Bearer good"
        return httpx.Response(200, json={"id": "ana"}) if good else httpx.Response(403, json={"code": "bad_jwt"})

    real = httpx.AsyncClient
    monkeypatch.setattr(server.httpx, "AsyncClient", lambda **options: real(transport=httpx.MockTransport(supabase), **options))
    monkeypatch.setattr(server, "ACCOUNTS", True)
    monkeypatch.setattr(server, "SUPABASE_FROM_SERVER", "http://supabase.test")
    monkeypatch.setattr(server, "MAX_QUESTS_PER_GUEST", 2)
    return asked


def play_own(client, token=None, ip="1.1.1.1"):
    headers = {"cf-connecting-ip": ip} | ({"Authorization": token} if token else {})
    return client.post("/api/quest", data={"text": NOTES}, headers=headers)


def test_an_account_gives_more_games_a_day(client, accounts, monkeypatch):
    assert [play_own(client).status_code for _ in range(3)] == [200, 200, 429]
    assert play_own(client).json()["detail"] == server.NO_QUOTA_LEFT
    assert accounts == []  # a guest never waits for Supabase
    # The account counts by itself, whatever the address it plays from.
    monkeypatch.setattr(server, "MAX_QUESTS_PER_VISITOR", 3)
    codes = [play_own(client, "Bearer good", f"2.2.2.{i}").status_code for i in range(4)]
    assert codes == [200] * 3 + [429]


@pytest.mark.parametrize("token", ["Bearer fake", "Basic good", "good", "Bearer "])
def test_a_bad_token_is_only_a_guest(client, accounts, token):
    assert [play_own(client, token).status_code for _ in range(3)] == [200, 200, 429]


def test_the_game_goes_on_without_supabase(client, accounts):
    assert play_own(client, "Bearer offline").status_code == 200


def test_the_browser_only_gets_the_public_key(client, monkeypatch):
    assert client.get("/api/config").json() == {}
    monkeypatch.setattr(server, "ACCOUNTS", True)
    monkeypatch.setattr(server, "SUPABASE_URL", "https://x.supabase.co")
    monkeypatch.setattr(server, "SUPABASE_KEY", "sb_publishable_x")
    assert client.get("/api/config").json() == {"url": "https://x.supabase.co", "key": "sb_publishable_x"}


@pytest.mark.parametrize("count", [2, 21, "many"])
def test_a_game_has_from_three_to_twenty_questions(client, count):
    assert client.post(f"/api/samples/dns-tcp?count={count}").status_code == 422
    assert client.post("/api/quest", data={"text": NOTES, "count": count}).status_code == 422
    assert server.quota["used"] == 0


def part(sentences, fewest=3):
    """Like the AI: one question for each of the first five sentences it is given."""
    questions = [PACK.questions[0].model_copy(update={"source_sentence_id": i + 1, "prompt": sentences[i]}) for i in range(min(5, len(sentences)))]
    return PACK.model_copy(update={"questions": questions})


def test_a_long_game_is_written_in_parts_from_unused_sentences(client, monkeypatch):
    monkeypatch.setattr(server, "build_quest", part)
    quest = client.post("/api/quest", data={"text": NOTES, "count": 12}).json()
    url = f"/api/quest/{quest['quest_id']}"
    assert (len(quest["questions"]), quest["planned"]) == (5, 12)
    asked = [q["prompt"] for q in quest["questions"]]
    for expected in (5, 2, 0):
        more = client.post(f"{url}/more", json={})
        assert len(more.json()["questions"]) == expected and not any(secret in more.text for secret in SECRETS)
        asked += [q["prompt"] for q in more.json()["questions"]]
    assert asked == SENTENCES[:12]
    session = server.SESSIONS[quest["quest_id"]]
    assert [q.source_sentence_id for q in session.pack.questions] == list(range(1, 13))
    assert server.quota["used"] == 3 and server.quota["visitors"]["testclient"] == 1  # one game for the student


def test_a_new_game_asks_about_what_has_not_come_out(client, monkeypatch):
    monkeypatch.setattr(server, "build_quest", part)
    known = [f"TRUE_FALSE {sentence}" for sentence in SENTENCES[:5]]
    ask = lambda asked: client.post("/api/quest", data={"text": NOTES, "count": 10, "asked": asked}).json()
    quest = ask([*known, "nonsense", "TRUE_FALSE Not in these notes."])
    more = client.post(f"/api/quest/{quest['quest_id']}/more", json={}).json()
    assert [q["prompt"] for q in quest["questions"] + more["questions"]] == SENTENCES[5:15]
    # With every sentence asked, the oldest ones come back, and the game still starts.
    everything = [f"TRUE_FALSE {sentence}" for sentence in SENTENCES]
    assert {q["prompt"] for q in ask(everything)["questions"]} <= set(SENTENCES[:server.ENOUGH])


def test_few_new_sentences_are_joined_by_the_oldest_ones():
    assert server.still_free(20, [3, 1, 2]) == list(range(4, 21))
    assert server.still_free(10, [9, 1, 5, 9]) == [n for n in range(1, 11) if n not in (5, 9)]  # 9 was asked again later


def test_a_short_game_does_not_ask_twice_about_the_same_sentence():
    before, now = [1, 2, 3, 4, 5, 6, 7, 8], [9, 10, 11, 12]
    assert not set(server.still_free(12, before + now)) & set(now)


def test_the_example_does_not_repeat_until_it_has_to(client):
    text = client.get("/api/example").json()["text"]
    sentences, pack = server.SAMPLES[server.EXAMPLE]
    known = [f"{q.kind.value} {sentences[q.source_sentence_id - 1]}" for q in pack.questions[:6]]
    quest = client.post("/api/quest", data={"text": text, "count": 5, "asked": known}).json()
    assert not {q["prompt"] for q in quest["questions"] if q["prompt"]} & {q.prompt for q in pack.questions[:6] if q.prompt}


def test_the_browser_gets_the_real_numbers_of_the_checks(client, monkeypatch):
    checks = {"written": 14, "thrown": 3, "example": "A sentence that did not pass"}
    monkeypatch.setattr(server, "build_quest", lambda *args: part(*args).model_copy(update={"checks": Checks(**checks)}))
    quest = client.post("/api/quest", data={"text": NOTES, "count": 10}).json()
    assert quest["checks"] == checks == client.post(f"/api/quest/{quest['quest_id']}/more", json={}).json()["checks"]
    assert client.post("/api/samples/dns-tcp").json()["checks"] is None


def test_short_notes_still_give_the_questions_that_were_asked_for(client, monkeypatch):
    """With every sentence used, the same ones are asked in another way, and never twice in the same one."""
    kinds = iter([kind for kind in server.Kind for _ in range(2)])
    starts = itertools.cycle((0, 3))  # as the AI does, not always the first sentences

    def build(sentences, fewest=3):
        kind, start = next(kinds), next(starts)
        questions = [PACK.questions[0].model_copy(update={"source_sentence_id": start + i + 1, "kind": kind}) for i in range(5)]
        return PACK.model_copy(update={"questions": questions})

    monkeypatch.setattr(server, "build_quest", build)
    quest = client.post("/api/quest", data={"text": "\n".join(SENTENCES[:9]), "count": 20}).json()
    assert quest["planned"] == 20
    url = f"/api/quest/{quest['quest_id']}/more"
    for _ in range(12):
        client.post(url)
    session = server.SESSIONS[quest["quest_id"]]
    asked = [(q.kind, q.source_sentence_id) for q in session.pack.questions]
    assert len(asked) == len(set(asked)) == 20


@pytest.mark.parametrize("error, status", [(server.QuotaError(), 429), (server.GenerationError(), 502)])
def test_a_part_that_fails_can_be_asked_again_and_costs_nothing(client, monkeypatch, error, status):
    monkeypatch.setattr(server, "build_quest", part)
    url = f"/api/quest/{client.post('/api/quest', data={'text': NOTES, 'count': 10}).json()['quest_id']}"

    def fail(*_):
        raise error

    monkeypatch.setattr(server, "build_quest", fail)
    assert client.post(f"{url}/more", json={}).status_code == status
    assert server.quota["used"] == 1
    monkeypatch.setattr(server, "build_quest", part)
    assert len(client.post(f"{url}/more", json={}).json()["questions"]) == 5


def test_a_long_game_ends_early_when_the_day_is_used_up(client, monkeypatch):
    monkeypatch.setattr(server, "build_quest", part)
    monkeypatch.setattr(server, "MAX_QUESTS_PER_DAY", 1)
    url = f"/api/quest/{client.post('/api/quest', data={'text': NOTES, 'count': 10}).json()['quest_id']}"
    assert client.post(f"{url}/more", json={}).json() == {"questions": [], "planned": 5, "checks": None}


def test_without_written_reasons_left_the_reason_is_picked(game, monkeypatch):
    monkeypatch.setattr(server, "MAX_REASONS_PER_DAY", 0)
    assert game.send(0, "answer", 0).json()["reasons"]


def test_browsers_always_ask_for_new_files(client):
    assert client.get("/store.js").headers["cache-control"] == "no-cache"
    # Two addresses for one module would give the page two copies of the progress.
    scripts = "".join((server.HERE / "static" / name).read_text(encoding="utf-8") for name in ("app.js", "account.js"))
    assert scripts.count('from "./store.js?v=10"') == 2 and 'from "./store.js"' not in scripts


def test_the_music_is_served_and_starts_off(client):
    reply = client.get("/music.mp3")
    assert reply.headers["content-type"] == "audio/mpeg" and len(reply.content) < 1_000_000
    assert 'music: "off"' in client.get("/prefs.js").text


def test_failures_are_limited_per_visitor(client, monkeypatch):
    def fail(*_args, **_options):
        raise ai_engine.GenerationError("simulated")

    monkeypatch.setattr(server, "build_quest", fail)
    one = {"cf-connecting-ip": "1.1.1.1"}
    codes = [client.post("/api/quest", data={"text": NOTES}, headers=one).status_code for _ in range(10)]
    assert codes == [502] * server.MAX_FAILURES_PER_VISITOR + [429] * (10 - server.MAX_FAILURES_PER_VISITOR)
    assert server.quota["used"] == server.MAX_FAILURES_PER_VISITOR
    monkeypatch.setattr(server, "build_quest", lambda *_args: PACK)
    assert client.post("/api/quest", data={"text": NOTES}, headers={"cf-connecting-ip": "2.2.2.2"}).status_code == 200


def test_next_parts_are_limited_per_visitor(client, monkeypatch):
    monkeypatch.setattr(server, "MAX_QUESTS_PER_GUEST", 4)  # and as many next parts
    long_notes = " ".join(f"Fact number {i} is that the sun is a star in the sky." for i in range(60))

    def part(sentences, fewest=3):
        return PACK

    monkeypatch.setattr(server, "build_quest", part)
    one = {"cf-connecting-ip": "1.1.1.1"}
    first = client.post("/api/quest", data={"text": long_notes, "count": 20}, headers=one).json()
    second = client.post("/api/quest", data={"text": long_notes, "count": 20}, headers=one).json()
    assert first["planned"] == second["planned"] == 20
    for _ in range(3):
        assert client.post(f"/api/quest/{first['quest_id']}/more").json()["questions"]
    assert client.post(f"/api/quest/{second['quest_id']}/more").json()["questions"]
    assert client.post(f"/api/quest/{second['quest_id']}/more").json() == {"questions": [], "planned": 10, "checks": None}
    assert server.quota["parts"]["1.1.1.1"] == 4


def test_a_spent_visitor_is_told_the_real_length_from_the_start(client, monkeypatch):
    server.quota["parts"]["testclient"] = server.MAX_QUESTS_PER_GUEST
    long_notes = " ".join(f"Fact number {i} is that the sun is a star in the sky." for i in range(30))
    assert client.post("/api/quest", data={"text": long_notes, "count": 20}).json()["planned"] == 5


def test_one_visitor_cannot_push_out_the_games_of_others(client, monkeypatch):
    monkeypatch.setattr(server, "MAX_SESSIONS", 30)
    theirs = client.post("/api/samples/dns-tcp", headers={"cf-connecting-ip": "1.1.1.1"}).json()["quest_id"]
    for _ in range(100):
        client.post("/api/samples/dns-tcp", headers={"cf-connecting-ip": "6.6.6.6"})
    assert theirs in server.SESSIONS
    assert len(server.SESSIONS) == 1 + server.MAX_SESSIONS_PER_VISITOR


def test_without_the_header_the_address_is_counted(client, monkeypatch):
    monkeypatch.setattr(server, "MAX_QUESTS_PER_GUEST", 2)
    codes = [client.post("/api/quest", data={"text": NOTES}).status_code for _ in range(4)]
    assert codes == [200, 200, 429, 429]


def test_pdfs_are_limited_before_they_are_read(client, monkeypatch):
    read = []
    monkeypatch.setattr(server, "load_file", lambda data, *_: read.append(data) or SENTENCES)
    monkeypatch.setattr(server, "MAX_PDFS_PER_VISITOR", 2)
    pdf = {"file": ("notes.pdf", b"%PDF", "application/pdf")}
    codes = [client.post("/api/quest", files=pdf).status_code for _ in range(3)]
    assert codes == [200, 200, 429] and len(read) == 2


def test_the_connection_stays_encrypted(client):
    assert client.get("/health").headers["strict-transport-security"] == "max-age=31536000"


def test_a_part_the_browser_missed_is_sent_again_and_costs_nothing(client):
    long_notes = " ".join(f"Fact number {i} is that the sun is a star in the sky." for i in range(30))
    quest = client.post("/api/quest", data={"text": long_notes, "count": 10}).json()
    url = f"/api/quest/{quest['quest_id']}/more"
    written = client.post(f"{url}?have=5").json()
    used = server.quota["used"]
    again = client.post(f"{url}?have=5").json()
    assert again["questions"] == written["questions"] and len(again["questions"]) == 5
    assert server.quota["used"] == used


# --- Tutor and chat -----------------------------------------------------------


def finish(game, wrong_first=False):
    for i, question in enumerate(PACK.questions):
        first = wrong(question.right_option) if wrong_first and i == 0 else question.right_option
        game.send(i, "answer", first)
        game.explain("Because that is how it works.", index=i)


def test_the_tutor_explains_a_wrong_answer_only_after_it(client, game, monkeypatch):
    asked = []
    monkeypatch.setattr(server, "explain_mistake", lambda *args: asked.append(args) or "Port 443 is for HTTPS.")
    url = f"{game.url}/tutor"
    assert client.post(url, json={"index": 0}).status_code == 409  # still open: it would be a hint
    game.send(0, "answer", wrong(PACK.questions[0].right_option))
    assert client.post(url, json={"index": 0}).status_code == 409
    game.explain("Because.", index=0)
    first = client.post(url, json={"index": 0})
    assert first.json() == {"explanation": "Port 443 is for HTTPS."}
    assert client.post(url, json={"index": 0}).json() == first.json() and len(asked) == 1  # the repeat is free
    chosen = PACK.questions[0].options[wrong(PACK.questions[0].right_option)]
    assert asked[0][1] == chosen


def test_the_tutor_has_nothing_to_say_about_a_right_answer(client, game, monkeypatch):
    monkeypatch.setattr(server, "explain_mistake", lambda *_: pytest.fail("called"))
    game.send(0, "answer", PACK.questions[0].right_option)
    game.explain("Because.", index=0)
    assert client.post(f"{game.url}/tutor", json={"index": 0}).status_code == 409


def test_the_tutor_shares_the_daily_reasons_of_the_visitor(client, game, monkeypatch):
    monkeypatch.setattr(server, "explain_mistake", lambda *_: "Because.")
    monkeypatch.setattr(server, "MAX_REASONS_PER_VISITOR", 0)
    game.send(0, "answer", wrong(PACK.questions[0].right_option))
    game.send(0, "why", PACK.questions[0].right_reason)
    assert client.post(f"{game.url}/tutor", json={"index": 0}).status_code == 429


def test_the_chat_is_only_for_accounts_and_after_the_game(client, accounts, monkeypatch):
    monkeypatch.setattr(server, "answer_from_notes", lambda *args: ("TCP opens with a handshake.", [3]))
    game = Game(client)
    ask = lambda token=None: client.post(f"{game.url}/chat", json={"question": "How does TCP open?"}, headers={"Authorization": token} if token else {})
    assert ask().status_code == 401 and ask("Bearer fake").status_code == 401
    assert ask("Bearer good").status_code == 409  # questions are still open
    finish(game)
    reply = ask("Bearer good").json()
    assert reply["answer"] == "TCP opens with a handshake." and reply["sources"] == [{"n": 3, "text": SENTENCES[2]}]
    assert reply["left"] == server.MAX_CHATS_PER_ACCOUNT - 1


def test_the_chat_has_a_limit_for_each_account_and_one_for_the_day(client, accounts, monkeypatch):
    monkeypatch.setattr(server, "answer_from_notes", lambda *args: ("Yes.", [1]))
    monkeypatch.setattr(server, "MAX_CHATS_PER_ACCOUNT", 2)
    game = Game(client)
    finish(game)
    codes = [client.post(f"{game.url}/chat", json={"question": "Why?"}, headers={"Authorization": "Bearer good"}).status_code for _ in range(3)]
    assert codes == [200, 200, 429]


def test_a_chat_question_is_short_and_has_a_short_past(client, accounts):
    game = Game(client)
    finish(game)
    send = lambda **body: client.post(f"{game.url}/chat", json=body, headers={"Authorization": "Bearer good"}).status_code
    assert send(question="x" * 301) == 422 and send(question="") == 422
    assert send(question="Why?", earlier=["a"] * 7) == 422


def test_a_long_past_answer_is_cut_and_never_refused(client, accounts, monkeypatch):
    seen = []
    monkeypatch.setattr(server, "answer_from_notes", lambda _, earlier, __: seen.append(earlier) or ("Yes.", [1]))
    game = Game(client)
    finish(game)
    body = {"question": "Why?", "earlier": ["a" * 2_000]}
    assert client.post(f"{game.url}/chat", json=body, headers={"Authorization": "Bearer good"}).status_code == 200
    assert seen == [["a" * 600]]


# --- The reader of notes and files ------------------------------------------

PARTS = "Nucleus Membrane Ribosome Wall Vacuole Golgi Lysosome Cytoplasm Nucleolus".split()
LIST = [f"{part} is one of the parts of the cell that every student has to know for the exam" for part in PARTS]


def office(name, *xmls):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for number, xml in enumerate(xmls, 1):
            archive.writestr(name.format(number), xml)
    return buffer.getvalue()


def word(*paragraphs):
    return office("word/document.xml", "".join(f"<w:p><w:r><w:t>{p}</w:t></w:r></w:p>" for p in paragraphs))


def slides(*groups):
    return office("ppt/slides/slide{}.xml", *("".join(f"<a:p><a:r><a:t>{p}</a:t></a:r></a:p>" for p in group) for group in groups))


def test_a_list_without_full_stops_nor_bullets_is_read():
    assert server.load_notes("\n".join(["Cell parts", *LIST])) == LIST
    assert server.load_notes("\n".join(LIST).lower()) == [line.lower() for line in LIST]
    assert server.load_file(word("Cell parts", *LIST), "a.docx") == LIST
    assert server.load_file(slides(["Cell parts", *LIST[:4]], LIST[4:]), "a.pptx") == LIST


@pytest.mark.parametrize("mark", ["•", "-", "1.", "a)", "o\t", "§"])
def test_the_marks_of_a_list_are_left_out(mark):
    assert server.load_notes("\n".join(f"{mark} {line}" for line in LIST)) == LIST


def test_words_that_look_like_marks_stay():
    assert text_loader._join_wrapped_lines("§ 5 BGB regelt das.\no sol é uma estrela") == ["§ 5 BGB regelt das.", "o sol é uma estrela"]


@pytest.mark.parametrize("width", [45, 60, 90])
@pytest.mark.parametrize("sample", ["dns-tcp", "photosynthesis-es", "photosynthesis-de"])
def test_the_wrapped_lines_of_a_pdf_are_joined(sample, width):
    sentences = server.SAMPLES[sample][0]
    lines = ["Short title", *textwrap.wrap(" ".join(sentences), width, break_on_hyphens=False)]
    assert set(sentences) <= set(server.load_notes("\n".join(lines)))


def test_a_word_cut_at_the_end_of_a_line_is_whole_again():
    assert text_loader._join_wrapped_lines("Los burgue-\nses") == ["Los burgueses"]
    assert text_loader._join_wrapped_lines("Haupt-\nund Nebensatz") == ["Haupt- und Nebensatz"]


def test_the_header_of_every_page_is_left_out():
    pages = [f"Biology 1\nA fact {n * 'y'}\nThe same line\n\nMore of it {n * 'x'}\nPage {n} of 3\n" for n in (1, 2, 3)]
    text = text_loader._without_headers(pages)
    assert "Biology" not in text and "Page" not in text and text.count("The same line") == text.count("A fact") == 3
    assert text_loader._without_headers(pages[:1]) == pages[0]


@pytest.mark.parametrize("name", [".com or .org", ".NET", "(.env)"])
def test_names_that_start_with_a_dot_keep_their_sentence_whole(name):
    text = f"Each ending, such as {name}, has its own servers in the world."
    assert text_loader.split_sentences(f"{text} It is so for all of them.") == [text, "It is so for all of them."]


OTHER_LANGUAGES = {
    "gl": "A auga é esencial para a vida na Terra. As plantas tómana polas raíces e úsana para fabricar o seu alimento. Isto ocorre cando hai luz do sol.",
    "ca": "L'aigua és essencial per a la vida a la Terra. Les plantes la prenen per les arrels i la fan servir per fabricar el seu aliment.",
    "eu": "Ura ezinbestekoa da Lurreko bizitzarako. Landareek sustraietatik hartzen dute eta elikagaiak egiteko erabiltzen dute.",
    "nl": "Water is belangrijk voor het leven op aarde. Planten nemen het op met hun wortels en gebruiken het om voedsel te maken.",
}


@pytest.mark.parametrize("language", OTHER_LANGUAGES)
def test_languages_that_look_like_ours_are_refused(language):
    with pytest.raises(server.NotesError, match="can't read this language"):
        text_loader.detect_language(OTHER_LANGUAGES[language])


def test_no_piece_of_our_decks_is_taken_for_another_language():
    for name, (sentences, _) in server.SAMPLES.items():
        for i in range(max(1, len(sentences) - 7)):
            assert text_loader.detect_language(" ".join(sentences[i : i + 8])) == server.in_language(name)[1]


def test_word_keeps_formulas_and_hyphens_and_reads_a_text_box_once():
    box = "<w:p><w:r><w:t>In the box</w:t></w:r></w:p>"
    assert text_loader._xml_paragraphs(
        "<w:p><w:r><w:t>The 3</w:t><w:noBreakHyphen/><w:t>2</w:t><w:noBreakHyphen/><w:t>1 rule</w:t></w:r></w:p><w:p/>"
        '<w:p w:x="1"><w:r><w:t xml:space="preserve">So </w:t></w:r><m:oMath><m:t>E=m</m:t><m:sSup><m:e><m:t>c</m:t></m:e>'
        "<m:sup><m:t>2</m:t></m:sup></m:sSup></m:oMath><w:r><w:t> &amp; more</w:t></w:r></w:p>"
        f"<w:p><mc:Choice>{box}</mc:Choice><mc:Fallback>{box}</mc:Fallback><w:r><w:t>Out of it</w:t></w:r></w:p>"
    ) == ["The 3-2-1 rule", "So E=mc^2 & more", "In the box", "Out of it"]


@pytest.mark.parametrize("xml", ["<w:p >" * 400_000, "<w:p>" + "<w:t>" * 400_000, "<w:p>" + "<w:br " * 400_000, "<" + "a" * 2_900_000])
def test_a_broken_word_file_does_not_hold_the_reader(xml):
    start = time.perf_counter()
    text_loader._xml_paragraphs(xml)
    assert time.perf_counter() - start < 10  # it was more than 20 s, and it takes 0.3


def test_all_the_slides_together_have_a_limit():
    heavy = "<a:p><a:t>" + "a" * 2_500_000 + "</a:t></a:p>"
    with pytest.raises(server.NotesError, match="too complex"):
        server.load_file(office("ppt/slides/slide{}.xml", *[heavy] * 3), "a.pptx")


def locked_pdf():
    writer, buffer = PdfWriter(), io.BytesIO()
    writer.add_blank_page(200, 200)
    writer.encrypt("secret", algorithm="RC4-128")
    writer.write(buffer)
    return buffer.getvalue()


@pytest.mark.parametrize(
    "data, name, message",
    [
        (locked_pdf(), "a.pdf", text_loader.FILE_LOCKED),
        (b"x" * (text_loader.MAX_FILE_BYTES + 1), "a.pdf", text_loader.PDF_TOO_BIG),
        (b"x" * (text_loader.MAX_OFFICE_BYTES + 1), "a.docx", text_loader.FILE_TOO_BIG),
        (slides(*[["A line"]] * 31), "a.pptx", text_loader.SLIDES_TOO_LONG),
    ],
    ids=["locked", "pdf", "word", "slides"],
)
def test_each_refused_file_gets_its_reason(data, name, message):
    with pytest.raises(server.NotesError) as error:
        server.load_file(data, name)
    assert str(error.value) == message


def test_a_word_file_with_photos_can_be_uploaded(client):
    photos = io.BytesIO(word(*LIST * 4))
    with zipfile.ZipFile(photos, "a") as archive:
        archive.writestr("word/media/photo.jpg", b"x" * 7_000_000)
    response = client.post("/api/quest", files={"file": ("a.docx", photos.getvalue())})
    assert response.status_code == 200 and response.json()["notes"].splitlines() == LIST * 4


def test_the_messages_of_the_reader_are_translated():
    table = json.loads((server.HERE / "static" / "languages.json").read_text(encoding="utf-8"))
    messages = [server.NO_KEY, server.NO_QUOTA_TODAY, text_loader.PDF_TOO_BIG, text_loader.FILE_TOO_BIG, text_loader.PDF_TOO_LONG]
    messages += [text_loader.SLIDES_TOO_LONG, text_loader.FILE_TOO_COMPLEX, text_loader.FILE_LOCKED, text_loader.UNREADABLE]
    assert [m for m in messages if m not in table] == []
