"""HTTP client and deterministic doubles shared by isolated integration tests."""
import copy
from http.cookiejar import CookieJar
import json
import secrets
from urllib.error import HTTPError
from urllib.request import build_opener, HTTPCookieProcessor, Request

from services.game.catalog import Catalog


def clear_mysql_players(storage):
    """Reset only an explicitly isolated test database, keeping its lock rows."""
    name = storage.config.get("name")
    if not isinstance(name, str) or not name.startswith("ygo_test_"):
        raise RuntimeError("MySQL test cleanup requires a database named ygo_test_*")
    # Migration lists every player table in parent-before-child insertion
    # order. Reverse it for deletion so later additions cannot leave foreign
    # keys behind in another contract's shared test database.
    from services.game.migrate_storage import TABLE_COLUMNS
    with storage.connection() as db:
        for table in reversed(TABLE_COLUMNS):
            db.execute("DELETE FROM " + table)


class FakeCatalog:
    deck_cover = Catalog.deck_cover

    def card(self, code):
        return {"code": code, "type": 1, "alias": 0, "name": f"Card {code}"} if 1 <= code <= 60 else None

    def starter_decks(self):
        return [{"id": "starter", "name": "Starter", "main": list(range(1, 41)), "extra": [], "side": [], "starter_hand": [1, 2, 3, 4, 5], "practice_available": True, "steps": [{"title": "Opening", "text": "Summon the opening card"}]}]

    def deck(self, deck_id):
        return self.starter_decks()[0] if deck_id == "starter" else None

    def puzzles(self):
        return [{"id": "puzzle-sample1", "name": "Native puzzle", "description": "Original Lua puzzle", "cover": 1}]

    def search(self, q, limit, offset, filters=None):
        if filters is not None:
            catalog = Catalog.__new__(Catalog)
            catalog.cards = {code: {**self.card(code), "desc": "", "level": code % 12 + 1,
                                   "attribute": 16 if code % 2 else 32, "atk": code * 100, "def": code * 10}
                             for code in range(1, 61)}
            return catalog.search(q, limit, offset, filters)
        return {"cards": [self.card(1)], "total": 1}

    def banlist(self):
        return {"name": "2026.10", "items": [{**self.card(1), "limit": 1}]}


class FakeEngine:
    def __init__(self):
        self.states = {}
        self.calls = 0

    def create(self, players, mode, settings=None):
        self.calls += 1
        self.created_players = copy.deepcopy(players)
        self.created_settings = copy.deepcopy(settings)
        did = secrets.token_hex(10)
        self.states[did] = {"id": did, "revision": 1, "status": "playing", "mode": mode, "players": [{k: p[k] for k in ("id", "name", "ai", "controller") if k in p} for p in players], "prompt": {"id": "first", "player": players[-1]["id"], "controller": players[-1].get("controller", players[-1]["id"]), "min": 1, "max": 1, "actions": [{"id": "summon", "label": "通常召唤"}]}, "log": []}
        return did

    def create_puzzle(self, user, puzzle_id):
        return self.create([{"id": user["id"], "name": user["name"], "deck": {}}, {"id": "native-puzzle-opponent", "name": "Puzzle", "deck": {}}], "puzzle")

    def create_practice(self, user, academy_id):
        deck = FakeCatalog().deck(academy_id)
        self.practice_id = academy_id
        return self.create([{"id": user["id"], "name": user["name"], "deck": deck,
                             "starter_hand": list(deck["starter_hand"])},
                            {"id": "native-practice-opponent", "name": "Practice", "deck": {}}], "practice")

    def snapshot(self, did, uid):
        return copy.deepcopy(self.states[did])

    def ai_context(self, did, uid):
        return self.snapshot(did, uid)

    def respond(self, did, uid, prompt_id, ids):
        state = self.states[did]
        if prompt_id != state["prompt"]["id"] or ids != ["summon"]:
            raise ValueError("Illegal action")
        state["revision"] += 1
        state["prompt"]["id"] = "next"

    def surrender(self, did, uid):
        self.states[did]["status"] = "finished"
        self.states[did]["prompt"] = None
        self.states[did]["revision"] += 1

    def close(self):
        pass


class Client:
    def __init__(self, base):
        self.base = base
        self.cookies = CookieJar()
        self.opener = build_opener(HTTPCookieProcessor(self.cookies))

    def request(self, path, method="GET", data=None, headers=None):
        request = Request(self.base + path, method=method, data=json.dumps(data).encode() if data is not None else None, headers={"Content-Type": "application/json", **(headers or {})})
        try:
            # Native initialization and supported 25-second long polls can
            # legitimately exceed the old five-second transport timeout.
            with self.opener.open(request, timeout=60) as response:
                return response.status, json.load(response), response.headers
        except HTTPError as error:
            return error.code, json.load(error), error.headers

    def resource(self, path):
        try:
            with self.opener.open(self.base + path, timeout=60) as response:
                return response.status, response.read(), response.headers
        except HTTPError as error:
            return error.code, error.read(), error.headers
