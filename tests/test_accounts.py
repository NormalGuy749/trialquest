"""The rules of the database, against the local Supabase of dev.ps1. Without it, they are skipped."""
import os
import re
import time
import uuid

import httpx
import pytest

URL = "http://localhost:56321"
MAIL = "http://localhost:56324"
KEY = os.getenv("LOCAL_SUPABASE_KEY", "sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH")  # the same in every computer
PASSWORD = "three green chameleons"


def is_running():
    try:
        return httpx.get(f"{URL}/auth/v1/settings", headers={"apikey": KEY}, timeout=1).status_code == 200
    except httpx.HTTPError:
        return False


pytestmark = pytest.mark.skipif(not is_running(), reason="the local Supabase is not running")


def call(method, path, token=None, **options):
    headers = {"apikey": KEY, "Prefer": "return=representation"} | ({"Authorization": f"Bearer {token}"} if token else {})
    return httpx.request(method, URL + path, headers=headers, **options)


def code_for(email):
    """The last code sent to an address. Nothing leaves the computer."""
    for _ in range(50):
        found = httpx.get(f"{MAIL}/api/v1/search", params={"query": f"to:{email}"}).json()["messages"]
        if found:
            text = httpx.get(f"{MAIL}/api/v1/message/{found[0]['ID']}").json()["HTML"]
            return re.search(r">\s*(\d{6})\s*<", text).group(1)
        time.sleep(0.1)
    raise AssertionError("no email came")


@pytest.fixture
def join():
    """Creates accounts, and deletes them at the end."""
    tokens = []

    def create():
        email = f"{uuid.uuid4().hex}@example.com"
        assert call("POST", "/auth/v1/signup", json={"email": email, "password": PASSWORD}).status_code == 200
        early = call("POST", "/auth/v1/token?grant_type=password", json={"email": email, "password": PASSWORD})
        assert early.json()["error_code"] == "email_not_confirmed"
        body = {"email": email, "token": code_for(email), "type": "signup"}
        tokens.append(call("POST", "/auth/v1/verify", json=body).json()["access_token"])
        return tokens[-1]

    yield create
    for token in tokens:
        call("POST", "/rest/v1/rpc/delete_account", token)


def user_id(token):
    return call("GET", "/auth/v1/user", token).json().get("id")


def test_nobody_reaches_the_progress_of_another(join):
    ana, bob = join(), join()
    row = {"data": {"points": 1, "notes": ["secret"]}}
    assert call("POST", "/rest/v1/progress", ana, json=row).status_code == 201
    mine = f"/rest/v1/progress?user_id=eq.{user_id(ana)}"

    assert call("GET", mine, ana).json()[0]["data"] == row["data"]
    assert call("GET", "/rest/v1/progress", bob).json() == []
    assert call("PATCH", mine, bob, json={"data": {}}).json() == []
    assert call("DELETE", mine, bob).status_code in (401, 403)
    assert call("POST", "/rest/v1/progress", bob, json=row | {"user_id": user_id(ana)}).status_code in (401, 403)
    for method in ("GET", "POST", "PATCH", "DELETE"):
        assert call(method, mine, json=row if method != "GET" else None).status_code in (401, 403)
    assert call("PATCH", mine, ana, json={"user_id": user_id(bob)}).status_code in (401, 403)
    assert call("GET", mine, ana).json()[0]["data"] == row["data"]


def test_the_row_has_a_limit(join):
    token = join()
    for data in ({"notes": "x" * 1_000_001}, [1], None):
        assert call("POST", "/rest/v1/progress", token, json={"data": data}).status_code == 400


def test_deleting_an_account_only_deletes_yours(join):
    ana, bob = join(), join()
    for token in (ana, bob):
        call("POST", "/rest/v1/progress", token, json={"data": {}})
    assert call("POST", "/rest/v1/rpc/delete_account").status_code in (401, 403)
    assert call("POST", "/rest/v1/rpc/delete_account", ana).status_code == 204
    assert user_id(ana) is None
    assert call("GET", "/rest/v1/progress", ana).json() == []
    assert len(call("GET", "/rest/v1/progress", bob).json()) == 1


def test_short_passwords_are_refused():
    body = {"email": f"{uuid.uuid4().hex}@example.com", "password": "short"}
    assert call("POST", "/auth/v1/signup", json=body).json()["error_code"] == "weak_password"
