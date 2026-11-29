"""HTTP host and CLI. Run: python3 -m services.game.server --config deploy/web/config.json."""
from __future__ import annotations

import argparse
import base64
from email.utils import formatdate, parsedate_to_datetime
import hashlib
import gzip
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import mimetypes
import os
from pathlib import Path
import re
import secrets
import threading
from urllib.parse import parse_qs, unquote, urlsplit

from .application import Application
from .config import load_config
from .duel import normalize_duel_settings
from .duel_transport import parse_compact_query
from .http_encoding import GZIP_SUFFIXES, MIN_GZIP_BYTES, MAX_GZIP_BYTES, accepts_gzip, gzip_payload
from .storage import StorageBusy, StorageConflict, create_storage
from .replay_storage import REPLAY_RECENT_LIMIT, REPLAY_PINNED_LIMIT
from .validation import ApiError, presentation_flag, safe_text, strict_fields

from .prompt_tokens import TOKENIZER_PATH
from .public_resources import build_public_cache_manifest, content_sha, versioned_document, versioned_stylesheet
from .preload_resources import preload_resources, parse_card_codes, PACK_TYPE

from shared.paths import CONTENT, WEB_CLIENT
STATIC = WEB_CLIENT


class Handler(BaseHTTPRequestHandler):
    server_version = "YuGiOhFightWeb/1"
    protocol_version = "HTTP/1.1"
    REQUEST_TIMEOUT_SECONDS = 15

    def setup(self):
        super().setup()
        # Bound idle connections and partial headers before the HTTP parser
        # starts. Setting this only inside do_GET/do_POST is already too late.
        self.connection.settimeout(self.REQUEST_TIMEOUT_SECONDS)

    @property
    def app(self):
        return self.server.app

    def log_message(self, fmt, *args):
        # Never log request bodies, credentials, model URLs or untrusted query strings.
        if args:
            try:
                route = urlsplit(getattr(self, "path", "")).path
            except ValueError:
                route = ""
            print(self.client_address[0], getattr(self, "command", ""), route, getattr(self, "response_code", ""))

    def json(self, value, status=200, cookie=None, *, public=False, max_age=0, headers=None):
        payload = json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode()
        cacheable = public and status == 200 and not cookie and self.command in ("GET", "HEAD")
        digest = hashlib.sha256(payload).hexdigest() if cacheable else None
        etag = f'W/"{digest}"' if digest else None
        cache_control = (f"public, max-age={max_age}, must-revalidate" if max_age else "public, no-cache") if cacheable else "no-store"
        if cacheable and max_age:
            query = parse_qs(urlsplit(getattr(self, "path", "")).query)
            if query.get("v") == [digest]:
                cache_control = "public, max-age=31536000, immutable"
        if etag and self.not_modified(etag):
            return self.not_modified_response(etag, cache_control)
        compressed = gzip_payload(payload, digest) if accepts_gzip(self.headers.get("Accept-Encoding")) else None
        if compressed is not None:
            payload = compressed
        if status >= 400 or (getattr(self, "_request_body_length", 0) and not getattr(self, "_body_consumed", False)):
            # Rejected POSTs may still have an unread body. Never parse it as
            # the next request on a persistent connection.
            self.close_connection = True
        self.response_code = status
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.security_headers()
        self.send_header("Cache-Control", cache_control)
        self.send_header("Vary", "Accept-Encoding")
        if compressed is not None:
            self.send_header("Content-Encoding", "gzip")
        if self.close_connection:
            self.send_header("Connection", "close")
        if etag:
            self.send_header("ETag", etag)
        if cookie:
            self.send_header("Set-Cookie", cookie)
        for name, value in (headers or {}).items():
            self.send_header(name, value)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(payload)

    @staticmethod
    def http_date_timestamp(value):
        try:
            return parsedate_to_datetime(value).timestamp()
        except (ValueError, TypeError, OverflowError, AttributeError):
            return None

    def not_modified(self, etag, modified=None):
        if self.command not in ("GET", "HEAD"):
            return False
        supplied = self.headers.get("If-None-Match")
        if supplied is not None:
            # GET/HEAD use weak comparison, including after Nginx has gzipped
            # the representation. If-None-Match takes precedence over dates.
            opaque = etag.removeprefix("W/")
            return any(tag.strip() == "*" or tag.strip().removeprefix("W/") == opaque
                       for tag in supplied.split(","))
        since = self.http_date_timestamp(self.headers.get("If-Modified-Since"))
        return modified is not None and since is not None and int(modified) <= since

    def not_modified_response(self, etag, cache_control, modified=None):
        self.response_code = 304
        self.send_response(304)
        self.send_header("ETag", etag)
        self.send_header("Cache-Control", cache_control)
        self.send_header("Vary", "Accept-Encoding")
        if modified is not None:
            self.send_header("Last-Modified", formatdate(modified, usegmt=True))
        self.security_headers()
        self.end_headers()

    def json_error(self, message, status):
        try:
            self.json({"error": message}, status)
        except (ConnectionError, TimeoutError):
            # The client may disconnect while an error response is being sent.
            # Do not retry writes or leak a thread traceback for that connection.
            self.close_connection = True

    def security_headers(self):
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "same-origin")
        self.send_header("X-Frame-Options", "DENY")
        # connect-src must allow user-selected model hosts; no local credentials enter HTML.
        self.send_header("Content-Security-Policy", "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline' blob:; script-src 'self'; connect-src 'self' https: http: blob:; font-src 'self' blob:; frame-ancestors 'none'")

    def token(self):
        cookie = SimpleCookie()
        try:
            cookie.load(self.headers.get("Cookie", ""))
        except Exception:
            return ""
        return cookie["ygo_session"].value if "ygo_session" in cookie else ""

    def user(self, required=True, online=True):
        token = self.token()
        user = self.app.storage.session_user(token)
        if required and not user:
            raise ApiError("请先登录", 401)
        if user and online:
            self.app.admit_online_session(token)
        return user

    def cookie(self, token):
        result = f"ygo_session={token}; HttpOnly; SameSite=Strict; Path=/; Max-Age={7 * 86400 if token else 0}"
        if self.app.config.get("secure_cookies"):
            result += "; Secure"
        return result

    def body(self, max_bytes=128 * 1024):
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            raise ApiError("请求长度不正确") from None
        if length < 0 or length > max_bytes:
            raise ApiError("请求内容过大", 413)
        if self.headers.get_content_type() != "application/json" and length:
            raise ApiError("请使用 application/json")
        try:
            payload = self.rfile.read(length) if length else b""
        except TimeoutError:
            raise ApiError("请求接收超时，请重新连接后重试", 408) from None
        if len(payload) != length:
            raise ApiError("请求内容未完整收到，操作未执行，请重试")
        self._body_consumed = True
        try:
            data = json.loads(payload) if length else {}
        except (ValueError, UnicodeError):
            raise ApiError("JSON 请求内容不正确") from None
        if not isinstance(data, dict):
            raise ApiError("JSON 请求必须为对象")
        return data

    @staticmethod
    def loading_resources(body):
        value = body.get("loading_resources", False)
        if type(value) is not bool:
            raise ApiError("loading_resources 需为布尔值")
        return value

    def check_origin(self):
        if self.headers.get("Sec-Fetch-Site") == "cross-site":
            raise ApiError("拒绝跨站修改请求", 403)
        origin = self.headers.get("Origin")
        if origin:
            parsed = urlsplit(origin)
            if parsed.scheme not in ("http", "https") or parsed.netloc.lower() != self.headers.get("Host", "").lower():
                raise ApiError("拒绝跨站修改请求", 403)

    def do_GET(self):
        self.handle_request()

    def do_HEAD(self):
        self.handle_request()

    def do_POST(self):
        self.handle_request()

    def do_PUT(self):
        self.handle_request()

    def do_DELETE(self):
        self.handle_request()

    def handle_request(self):
        self._body_consumed = False
        self._request_body_length = 0
        try:
            if self.headers.get_all("Transfer-Encoding"):
                raise ApiError("不支持分块请求，请提供 Content-Length", 400)
            lengths = self.headers.get_all("Content-Length", [])
            if len(lengths) > 1 or lengths and not re.fullmatch(r"\d+", lengths[0].strip()):
                raise ApiError("请求长度不正确", 400)
            self._request_body_length = int(lengths[0]) if lengths else 0
            if self.command in ("GET", "HEAD") and self._request_body_length:
                raise ApiError("读取请求不能包含请求体", 400)
            parts = urlsplit(self.path)
            route = unquote(parts.path)
            query = parse_qs(parts.query, keep_blank_values=True)
            method = "GET" if self.command == "HEAD" else self.command
            if method in ("POST", "PUT", "DELETE"):
                self.check_origin()
            if route.startswith("/api/"):
                self.api(method, route, query)
            elif method == "GET":
                self.file(route, query)
            else:
                raise ApiError("找不到此接口", 404)
        except ApiError as error:
            self.json_error(error.message, error.status)
        except StorageBusy:
            self.json_error("服务器存储连接已中断，请稍后重新连接", 503)
        except (ValueError, KeyError, PermissionError) as error:
            # Engine validation strings are controlled by our engine, never include config.
            self.json_error(str(error)[:300], 400 if not isinstance(error, PermissionError) else 403)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, TimeoutError):
            self.close_connection = True
        except Exception as error:
            print("Web request failed:", type(error).__name__)
            self.json_error("请求未完成，请刷新后重试", 500)

    def api(self, method, route, query):
        app = self.app
        if route == "/api/session" and method == "GET":
            user = self.user(False)
            active_duel_id = None
            if user and app.engine is not None:
                with app.duel_lock:
                    for duel_id, meta in app.duel_meta.items():
                        if user["id"] in meta["users"]:
                            try:
                                if app.engine.snapshot(duel_id, user["id"]).get("status") == "playing":
                                    active_duel_id = duel_id
                                    break
                            except ValueError:
                                continue
            active_room_id = app.lobbies.active_room(user['id']) if user else None
            invitations = app.lobbies.invitations(user['id']) if user else {'items': []}
            friends = app.storage.friends_snapshot(user['id']) if user else {
                'items': [], 'requests': {'incoming': [], 'outgoing': []}}
            return self.json({"user": user, "active_duel_id": active_duel_id,
                              "active_room_id": active_room_id, "room_invitations": invitations,
                              "friends": friends})
        if route == "/api/config" and method == "GET":
            return self.json(app.public_config(), public=True)
        if route == "/api/cache-manifest" and method == "GET":
            return self.json(build_public_cache_manifest(app, static_root=STATIC), public=True)
        if route in ("/api/resources/preload", "/api/resources/cards", "/api/resources/pack") and method == "GET":
            service=preload_resources(app, static_root=STATIC)
            locale=query.get("locale", [""])[0];style=query.get("style", ["OCG_TCG"])[0]
            if route == "/api/resources/preload":
                return self.json(service.common_manifest(locale=locale, style=style), public=True)
            codes=parse_card_codes(query.get("codes", [""])[0]) if query.get("codes") else None
            width=query.get("width", ["352"])[0]
            if width not in ("352", "704"):
                raise ApiError("卡面宽度必须为 352 或 704")
            if route == "/api/resources/cards":
                if not codes:raise ApiError("请提供卡片编号")
                return self.json(service.cards_manifest(codes, locale=locale, style=style, width=int(width)), public=True)
            path=service.pack(query.get("pack", [""])[0], revision=query.get("revision", [""])[0],
                              locale=locale, style=style, kind=query.get("kind", ["common"])[0],codes=codes,width=int(width))
            return self.send_resource_pack(path)
        if route == "/api/ai/tokenizer" and method == "GET":
            return self.send_file(TOKENIZER_PATH)
        if route == "/api/settings/resources" and method == "GET":
            return self.json(app.settings_resources.public(), public=True, max_age=60)
        if route == "/api/catalog" and method == "GET":
            catalog = app.catalog_for(query.get("locale", [""])[0])
            q = safe_text(query.get("q", [""])[0], "搜索词", 100)
            try:
                limit = min(200, max(1, int(query.get("limit", [60])[0])))
                offset = min(200000, max(0, int(query.get("offset", [0])[0])))
            except ValueError:
                raise ApiError("分页参数不正确") from None
            filters = {}
            if "related" in query:
                related = query["related"][0]
                if not re.fullmatch(r"\d{1,10}", related) or not 0 < int(related) <= 0xffffffff:
                    raise ApiError("related 需为有效的卡片编号")
                filters["related"] = int(related)
            if "codes" in query:
                text = query["codes"][0]
                if len(text) > 100000 or not re.fullmatch(r"(?:\d{1,10}(?:,\d{1,10})*)?", text):
                    raise ApiError("codes 需为逗号分隔的卡片编号")
                filters["codes"] = [int(code) for code in text.split(",") if code]
                if len(filters["codes"]) > 5000:
                    raise ApiError("codes 最多 5000 项")
            if query.get("kind", [""])[0]:
                kind = query["kind"][0]
                if kind not in ("monster", "spell", "trap", "fusion", "synchro", "xyz", "link"):
                    raise ApiError("卡片类型不正确")
                filters["kind"] = kind
            for key in ("attribute", "level"):
                if query.get(key, [""])[0]:
                    try: value = int(query[key][0])
                    except ValueError: raise ApiError("卡片筛选参数不正确") from None
                    if not 0 <= value <= (127 if key == "attribute" else 13):
                        raise ApiError("卡片筛选参数超出范围")
                    filters[key] = value
            sort = query.get("sort", [""])[0]
            if sort:
                if sort not in ("code", "name", "atk", "def", "level"):
                    raise ApiError("卡片排序参数不正确")
                filters["sort"] = sort
            return self.json(catalog.search(q, limit, offset, filters=filters) if filters else catalog.search(q, limit, offset), public=True, max_age=60)
        card_match = re.fullmatch(r"/api/cards/(\d{1,10})", route)
        if card_match and method == "GET":
            catalog = app.card_catalog_for(query.get("locale", [""])[0])
            card = catalog.card(int(card_match[1]))
            if not card or card.get("code") != int(card_match[1]):
                raise ApiError("找不到卡片", 404)
            return self.json({**card, "dynamic_image": app.settings_resources.videos.get(card["code"])}, public=True, max_age=60)
        if route == "/api/academy" and method == "GET":
            return self.json({"items": getattr(app.catalog, "decks", app.catalog.starter_decks)(),
                              "recommendations": getattr(app.catalog, "recommendations", lambda: [])()}, public=True, max_age=60)
        academy_replay = re.fullmatch(r"/api/academy/([\w\-]{1,80})/replay", route)
        if academy_replay and method == "GET":
            record = app.academy_replay(academy_replay[1])
            viewer = self.user(False)
            return self.json(app.replay_preferences(record, viewer["id"]) if viewer else record)
        if route == "/api/puzzles" and method == "GET":
            return self.json({"items": app.catalog.puzzles()}, public=True, max_age=60)
        if route == "/api/appearance" and method == "GET":
            return self.json(app.appearance_catalog.public(), public=True, max_age=60)
        if route == "/api/banlist" and method == "GET":
            if "name" in query:
                name = query["name"][0]
                if name not in app.settings_resources.banlists:
                    raise ApiError("找不到此禁限表", 404)
                catalog = app.catalog_for(query.get("locale", [""])[0])
                items = []
                for code, limit in app.settings_resources.banlists[name].items():
                    card = catalog.card(code)
                    if card and card.get("code") == code:
                        items.append({**card, "limit": limit})
                return self.json({"name": name, "items": items}, public=True, max_age=60)
            return self.json(app.catalog.banlist(), public=True, max_age=60)
        if route in ("/api/auth/register", "/api/auth/login") and method == "POST":
            app.rate_auth(self.client_address[0])
            body = self.body()
            strict_fields(body, ("username", "password"))
            username = safe_text(body.get("username"), "用户名", 32)
            password = body.get("password")
            if not re.fullmatch(r"[\w\-.]{2,32}", username) or not isinstance(password, str) or not 8 <= len(password) <= 128:
                raise ApiError("用户名需 2–32 字，仅含文字、数字、下划线、横线；密码需 8–128 字")
            if route.endswith("register"):
                # Avoid creating an account when the server is already full.
                # Atomic admission below still handles concurrent arrivals.
                if app.storage.online_user_count() >= app.config["max_online_users"]:
                    raise app.online_limit_error()
                try:
                    user = app.storage.create_user(username, password)
                except StorageConflict:
                    raise ApiError("这个用户名已被使用", 409) from None
                app.seed_user(user["id"])
            else:
                user = app.storage.authenticate(username, password)
                if not user:
                    raise ApiError("用户名或密码不正确", 401)
                app.seed_user(user["id"])
            token = app.storage.create_session(user["id"])
            try:
                app.admit_online_session(token)
            except Exception as error:
                app.storage.delete_session(token)
                if route.endswith("register") and isinstance(error, ApiError) and error.status == 503:
                    raise ApiError("账号已创建，但服务器在线人数已满，请稍后登录", 503) from None
                raise
            # Failed admission must not destroy an existing browser session.
            app.storage.delete_session(self.token())
            return self.json({"user": user}, cookie=self.cookie(token))
        user = self.user(online=route != "/api/auth/logout")
        uid = user["id"]
        if route == "/api/presence" and method == "POST":
            strict_fields(self.body(), ())
            return self.json(dict(app.capacity_status(), room_invitations=app.lobbies.invitations(uid),
                                  friends=app.storage.friends_snapshot(uid)))
        if route == '/api/friends' and method == 'GET':
            return self.json(app.storage.friends_snapshot(uid))
        if route == '/api/friends/search' and method == 'GET':
            return self.json(app.friend_search(user, query))
        if route == '/api/friends/requests' and method == 'POST':
            return self.json(app.friend_request(user, self.body()))
        friend_request = re.fullmatch(r'/api/friends/requests/([\w\-]{1,128})(?:/(accept|reject))?', route)
        if friend_request:
            request_id, action = friend_request.groups()
            if method == 'POST' and action:
                return self.json(app.friend_request_action(user, request_id, action, self.body()))
            if method == 'DELETE' and not action:
                return self.json(app.friend_request_action(user, request_id, 'cancel', self.body()))
            raise ApiError('找不到此好友申请接口', 404)
        friend = re.fullmatch(r'/api/friends/([\w\-]{1,128})(?:/(messages|read))?', route)
        if friend:
            peer_id, action = friend.groups()
            if method == 'DELETE' and not action:
                return self.json(app.friend_remove(user, peer_id, self.body()))
            if method == 'GET' and action == 'messages':
                return self.json(app.friend_messages(user, peer_id, query))
            if method == 'POST' and action == 'messages':
                return self.json(app.friend_send(user, peer_id, self.body()))
            if method == 'POST' and action == 'read':
                return self.json(app.friend_read(user, peer_id, self.body()))
            raise ApiError('找不到此好友接口', 404)
        if route == '/api/room-invitations' and method == 'GET':
            return self.json(app.lobbies.invitations(uid))
        invitation = re.fullmatch(r'/api/room-invitations/([a-f0-9]{24})/(accept|decline)', route)
        if invitation and method == 'POST':
            invitation_id, action = invitation.groups()
            return self.json(getattr(app.lobbies, action+'_invitation')(invitation_id, user, self.body()))
        if route == '/api/rooms':
            if method == 'GET': return self.json(app.lobbies.list(uid))
            if method == 'POST': return self.json(app.lobbies.create(user, self.body()), 201)
        custom_room = re.fullmatch(r'/api/rooms/([\w\-]{1,80})(?:/(join|ready|start|leave|close|invite))?', route)
        if custom_room:
            code, action = custom_room.groups()
            if method == 'GET' and not action: return self.json(app.lobbies.get(code, uid))
            if method == 'PUT' and action == 'ready': return self.json(app.lobbies.ready(code, user, self.body()))
            if method == 'POST' and action == 'invite':
                return self.json(app.lobbies.invite(code, user, self.body()), 201)
            if method == 'POST' and action in ('join', 'start', 'leave', 'close'):
                return self.json(getattr(app.lobbies, action)(code, user, self.body()))
            raise ApiError('找不到此房间接口', 404)
        if route == "/api/ai/quota" and method == "GET":
            return self.json(app.ai_quota.summary(user))
        if route == "/api/ai/quota/redeem" and method == "POST":
            return self.json(app.ai_quota.redeem(user, self.body()))
        if route == "/api/admin/ai/codes":
            if method == "GET":
                return self.json({"items": app.ai_quota.list_codes(user)})
            if method == "POST":
                return self.json(app.ai_quota.create_code(user, self.body()), 201)
        revoke_code = re.fullmatch(r"/api/admin/ai/codes/([\w\-]{1,80})/revoke", route)
        if revoke_code and method == "POST":
            strict_fields(self.body(), ())
            return self.json(app.ai_quota.revoke_code(user, revoke_code[1]))
        if route == "/api/player":
            if method == "GET":
                return self.json(app.player_state(user))
            if method == "PUT":
                result = app.update_player(user, self.body())
                app.notify_viewer_state(uid)
                return self.json(result)
        if route == "/api/progress" and method == "GET":
            return self.json(app.player_state(user)["progress"])
        academy_practice = re.fullmatch(r"/api/academy/([\w\-]{1,80})/practice", route)
        if academy_practice and method == "POST":
            body = self.body()
            strict_fields(body, ("presentation_sync", "loading_resources"))
            presentation_sync = presentation_flag(body)
            resource_options = {"loading_resources": True} if self.loading_resources(body) else {}
            try:
                deck = app.catalog.deck(academy_practice[1])
            except ValueError:
                raise ApiError("找不到此学院教学", 404) from None
            if not deck or not deck.get("practice_available"):
                raise ApiError("此教学没有原生固定起手练习资源", 404)
            app.lobbies.ensure_no_lobby(uid)
            duel_id = app.create_puzzle(user, deck["id"], academy=True, presentation_sync=presentation_sync, **resource_options)
            return self.json({"duel_id": duel_id, "state": app.state(duel_id, uid)}, 201)
        if route == "/api/data/export" and method == "GET":
            return self.json(app.export_data(user, query.get("kind", ["all"])[0]))
        if route == "/api/deck-groups":
            if method == "GET":
                return self.json({"items": app.deck_groups(uid)})
            if method == "POST":
                return self.json(app.manage_group(user, method, None, self.body()), 201)
        group_match = re.fullmatch(r"/api/deck-groups/([\w\-]{1,80})", route)
        if group_match and method in ("PUT", "DELETE"):
            return self.json(app.manage_group(user, method, group_match[1], self.body()))
        if route == "/api/card-records" and method == "GET":
            return self.json({"items": app.storage.list_items("card-records", uid)})
        record_match = re.fullmatch(r"/api/card-records/(\d{1,10})", route)
        if record_match:
            if method == "PUT":
                return self.json(app.card_record(uid, int(record_match[1]), self.body()))
            if method == "DELETE":
                strict_fields(self.body(), ())
                if not app.storage.delete_item("card-records", uid, record_match[1]):
                    raise ApiError("找不到卡片收藏记录", 404)
                return self.json({"deleted": True})
        if route == "/api/assistant" and method == "POST":
            return self.json(app.assistant(user, self.body(), self.token()))
        if route == "/api/preferences":
            if method == "GET":
                return self.json(app.preferences(user))
            if method == "PUT":
                result = app.update_preferences(user, self.body())
                app.notify_viewer_state(uid)
                return self.json(result)
        if route == "/api/preferences/background":
            if method == "GET":
                record = app.background(user)
                payload = base64.b64decode(record["data"], validate=True)
                self.response_code = 200
                self.send_response(200)
                self.send_header("Content-Type", record["mime_type"])
                self.send_header("Content-Length", str(len(payload)))
                self.security_headers()
                self.send_header("Cache-Control", "private, no-store")
                self.end_headers()
                if self.command != "HEAD":
                    self.wfile.write(payload)
                return
            if method == "PUT":
                return self.json(app.save_background(user, self.body(8 * 1024 * 1024)))
            if method == "DELETE":
                return self.json(app.delete_background(user, self.body()))
        if route == "/api/auth/logout" and method == "POST":
            self.body()
            with app.duel_lock:
                app.matchmaker.cancel(uid)
                for duel_id, meta in app.duel_meta.items():
                    if uid in meta["users"]:
                        leases = meta.get("presentation_leases", {})
                        for key in [key for key in leases if key[0] == uid]:
                            del leases[key]
                    if uid in meta["users"] and meta["ai_routes"]:
                        meta["ai_generation"] = meta.get("ai_generation", 0) + 1
                        meta["ai_worker"] = None
                        meta["ai_paused"] = True
                        app.state(duel_id, uid)
                app.storage.delete_session(self.token())
                for meta in app.duel_meta.values():
                    if uid in meta["users"] and meta.get("changed"):
                        meta["changed"].notify_all()
            return self.json({"user": None}, cookie=self.cookie(""))
        item_match = re.fullmatch(r"/api/(decks|profiles)(?:/([\w\-.]{1,80}))?", route)
        if item_match:
            kind, item_id = item_match.groups()
            if method == "GET":
                if item_id:
                    item = app.storage.get_item(kind, uid, item_id)
                    if not item:
                        raise ApiError("找不到此记录", 404)
                    if kind == "decks":
                        item = app.present_deck(item)
                    return self.json(item)
                items = app.storage.list_items(kind, uid)
                if kind == "decks":
                    items = [app.present_deck(item) for item in items]
                return self.json({"items": items})
            if method in ("POST", "PUT"):
                body = self.body()
                if method == "PUT" and not item_id:
                    raise ApiError("缺少记录编号")
                return self.json(app.save_item(user, kind, item_id, body), 201 if method == "POST" else 200)
            if method == "DELETE" and item_id:
                app.delete_item(user, kind, item_id)
                return self.json({"deleted": True})
        if route == "/api/match":
            if method == "GET":
                return self.json(app.matchmaker.status(uid))
            if method == "POST":
                body = self.body()
                strict_fields(body, ("deck_id", "presentation_sync", "loading_resources"))
                presentation_sync = presentation_flag(body)
                resource_options = {"loading_resources": True} if self.loading_resources(body) else {}
                deck = app.deck(uid, body.get("deck_id"))
                duelist = {**user, "username": app.preferences(user)["display_name"]}
                with app.duel_lock:
                    app.lobbies.ensure_no_lobby(uid)
                    status = app.matchmaker.status(uid)
                    if status["status"] != "matched":
                        for duel_id, meta in app.duel_meta.items():
                            if uid in meta["users"] and app.engine.snapshot(duel_id, uid).get("status") == "playing":
                                raise ApiError("已有进行中的对战，请先返回对战或认输", 409)
                    result = app.matchmaker.join(duelist, deck, presentation_sync=presentation_sync, **resource_options)
                return self.json(result)
            if method == "DELETE":
                return self.json(app.matchmaker.cancel(uid))
        if route == "/api/cpu-opponents" and method == "GET":
            return self.json({"items": app.catalog.cpu_opponents()})
        if route == "/api/duels" and method == "POST":
            body = self.body()
            strict_fields(body, ("deck_id", "deck_a_id", "deck_b_id", "mode", "profile_id", "ai_local", "profile_a_id", "ai_local_a", "academy_id", "puzzle_id", "settings", "presentation_sync", "loading_resources", "cpu_opponent_id", "cpu_deck_id"))
            presentation_sync = presentation_flag(body)
            resource_options = {"loading_resources": True} if self.loading_resources(body) else {}
            mode = body.get("mode", "cpu")
            if mode not in ("cpu", "ai", "ai-vs-ai", "practice", "puzzle"):
                raise ApiError("对战模式不正确")
            if mode != "ai-vs-ai" and ("deck_a_id" in body or "deck_b_id" in body):
                raise ApiError("双方独立卡组选项仅用于 AI vs AI 对战")
            if mode == "cpu":
                strict_fields(body, ("deck_id", "mode", "cpu_opponent_id", "cpu_deck_id", "settings", "presentation_sync", "loading_resources"))
            elif mode == "practice":
                strict_fields(body, ("mode", "academy_id", "settings", "presentation_sync", "loading_resources"))
            elif "cpu_opponent_id" in body or "cpu_deck_id" in body:
                raise ApiError("电脑对手选项仅用于人机对战")
            settings = normalize_duel_settings(body.get("settings"), practice=mode == "practice")
            if mode in ("cpu", "ai", "ai-vs-ai") and settings["turn_order"] != "random":
                raise ApiError("此对战模式使用随机先后手；先后手配置仅用于自定义房间")
            if type(body.get("ai_local", False)) is not bool or type(body.get("ai_local_a", body.get("ai_local", False))) is not bool:
                raise ApiError("ai_local 和 ai_local_a 需为布尔值")
            app.lobbies.ensure_no_lobby(uid)
            if app.matchmaker.status(uid)["status"] == "queued":
                raise ApiError("正在匹配中，请先取消匹配", 409)
            if mode == "cpu":
                opponent_id = safe_text(body.get("cpu_opponent_id"), "cpu_opponent_id", 80)
                if not opponent_id:
                    raise ApiError("请选择电脑对手")
                if not any(item["id"] == opponent_id for item in app.catalog.cpu_opponents()):
                    raise ApiError("找不到此电脑对手", 404)
                opponent = app.catalog.cpu_opponent(opponent_id, regulation=app.config.get("enforce_regulation", True))
                if not opponent:
                    raise ApiError("找不到此电脑对手", 404)
                deck = app.deck(uid, body.get("deck_id"))
                if opponent.get("custom"):
                    cpu_deck_id = safe_text(body.get("cpu_deck_id"), "cpu_deck_id", 80)
                    if not cpu_deck_id:
                        raise ApiError("请为自选卡组模式选择电脑卡组")
                    cpu_deck = app.deck(uid, cpu_deck_id)
                else:
                    if "cpu_deck_id" in body:
                        raise ApiError("预设电脑模式使用固定卡组，请选择自选卡组模式更换电脑卡组")
                    cpu_deck = opponent.get("deck")
                    if not isinstance(cpu_deck, dict):
                        raise ApiError("此电脑对手的原生卡组未安装", 503)
                players = [{"id": uid, "name": app.preferences(user)["display_name"], "deck": deck},
                           {"id": "cpu:" + secrets.token_hex(12), "name": opponent["name"], "deck": cpu_deck,
                            "ai": True, "cpu": True, "controller": uid, "cpu_executor": opponent["executor"],
                            "cpu_opponent": {key: opponent[key] for key in ("id", "name", "description", "cover", "custom") if key in opponent}}]
                duel_id = app.create_duel(players, mode, settings=settings, presentation_sync=presentation_sync, **resource_options)
                return self.json({"duel_id": duel_id, "state": app.state(duel_id, uid)}, 201)
            if mode == "puzzle":
                if body.get("settings"):
                    raise ApiError("残局脚本自行设定规则，不能覆盖对战设置")
                puzzle_id = safe_text(body.get("puzzle_id"), "puzzle_id", 80)
                duel_id = app.create_puzzle(user, puzzle_id, presentation_sync=presentation_sync, **resource_options)
                return self.json({"duel_id": duel_id, "state": app.state(duel_id, uid)}, 201)
            if mode == "practice":
                if body.get("settings"):
                    raise ApiError("学院练习脚本自行设定规则，不能覆盖对战设置")
                academy_id = safe_text(body.get("academy_id"), "academy_id", 80)
                duel_id = app.create_puzzle(user, academy_id, academy=True, presentation_sync=presentation_sync, **resource_options)
                return self.json({"duel_id": duel_id, "state": app.state(duel_id, uid)}, 201)
            deck = app.deck(uid, body.get("deck_id"))
            profile = app.storage.get_item("profiles", uid, body.get("profile_id", "default"))
            if not profile:
                raise ApiError("找不到 AI 分身", 404)
            ai_deck_id = body["deck_b_id"] if "deck_b_id" in body else profile.get("deck_id") or deck["id"]
            ai_deck = app.deck(uid, ai_deck_id)
            ai_id = "ai:" + secrets.token_hex(12)
            players = [{"id": uid, "name": app.preferences(user)["display_name"], "deck": deck}, {"id": ai_id, "name": profile["name"], "deck": ai_deck, "ai": True, "controller": uid, "ai_local": body.get("ai_local", False), "profile": profile}]
            if mode == "ai-vs-ai":
                profile_a = app.storage.get_item("profiles", uid, body.get("profile_a_id", "default"))
                if not profile_a:
                    raise ApiError("找不到 AI 分身", 404)
                deck_a_id = body["deck_a_id"] if "deck_a_id" in body else profile_a.get("deck_id") or deck["id"]
                players[0].update({"id": "ai:" + secrets.token_hex(12), "name": profile_a["name"], "deck": app.deck(uid, deck_a_id), "ai": True, "controller": uid, "ai_local": body.get("ai_local_a", body.get("ai_local", False)), "profile": profile_a})
            duel_id = app.create_duel(players, mode, settings=settings, presentation_sync=presentation_sync, **resource_options)
            return self.json({"duel_id": duel_id, "state": app.state(duel_id, uid)}, 201)
        duel_match = re.fullmatch(r"/api/duels/([\w\-]{1,80})(?:/(respond|surrender|ai|ai-context|ai-control|deck|presentation|resources|resources-ready))?", route)
        if duel_match:
            duel_id, action = duel_match.groups()
            if method in ('POST', 'PUT', 'DELETE'):
                with app.duel_lock:
                    meta = app.duel_meta.get(duel_id)
                    if meta and uid in meta.get('spectators', ()) and uid not in meta['users']:
                        raise ApiError('观战者只能查看对战，不能提交对局操作', 403)
            if action == "presentation" and method == "DELETE":
                return self.json(app.presentation(duel_id, uid, self.body(), release=True))
            if method == "GET" and action == "resources":
                return self.json(app.duel_resources(duel_id, uid))
            if method == "POST" and action == "resources-ready":
                return self.json(app.resources_ready(duel_id, uid, self.body()))
            if method == "GET" and action == "deck":
                return self.json(app.submitted_duel_deck(duel_id, uid, query.get("player", [None])[0]))
            if method == "GET" and not action:
                compact, state_token = parse_compact_query(query)
                if "since" in query:
                    try:
                        since = int(query["since"][0])
                        wait = float(query.get("wait", [25])[0])
                        since_clock = int(query["since_clock_version"][0]) if "since_clock_version" in query else None
                    except ValueError:
                        raise ApiError("长轮询参数不正确") from None
                    if (not 0 <= since <= 0x7fffffffffffffff or not 0 <= wait <= 25
                            or since_clock is not None and not 0 <= since_clock <= 0x7fffffffffffffff):
                        raise ApiError("长轮询参数超出范围")
                    options = {"since_state_token": state_token} if compact else {}
                    state = app.wait_state(duel_id, uid, since, wait, self.token(), since_clock, **options)
                    return self.json(app.compact_duel_state(state, uid, since=since, state_token=state_token,
                                                           delta=query.get("delta") == ["1"])
                                     if compact else state)
                if "wait" in query or "since_clock_version" in query:
                    raise ApiError("长轮询需要 since 版本号")
                state = app.state(duel_id, uid)
                return self.json(app.compact_duel_state(state, uid, delta=query.get("delta") == ["1"]) if compact else state)
            if method == "GET" and action == "ai-context":
                with app.duel_lock:
                    state = app.state(duel_id, uid)
                    if app.resources_pending(app.duel_meta[duel_id]):
                        raise ApiError("双方正在加载对战资源，请稍后再试", 409)
                    if state.get("mode") == "cpu":
                        raise ApiError("人机对战使用预设电脑算法，不提供 AI 分身提示", 409)
                    prompt = state.get("prompt")
                    if not prompt or prompt.get("controller") != uid:
                        raise ApiError("当前没有可由你控制的 AI 提示", 409)
                    context = app.engine.ai_context(duel_id, uid)
                    context["revision"] = state["revision"]
                    profile = app.duel_meta[duel_id]["profiles"].get(prompt["player"], {})
                    context["ai_persona"] = profile.get("persona", "")
                    context["ai_name"] = profile.get("name", "决斗搭档")
                    context["ai_profile_id"] = profile.get("id", "default")
                from .ai_decision import prepare_decision
                context["ai_decision"] = prepare_decision(context, profile)
                return self.json(context)
            if method == "POST":
                # SELECT_COUNTER's u16 total can require 65,535 repeated IDs,
                # while its actual native response remains at most 64 bytes.
                body = self.body(512 * 1024 if action == "respond" else 128 * 1024)
                if action == "presentation":
                    return self.json(app.presentation(duel_id, uid, body))
                if action == "respond":
                    return self.json(app.respond(duel_id, uid, body))
                if action == "ai":
                    return self.json(app.ai(duel_id, uid, body, self.token()))
                if action == "ai-control":
                    return self.json(app.ai_control(duel_id, uid, body))
                if action == "surrender":
                    strict_fields(body, ())
                    with app.duel_lock:
                        app.state(duel_id, uid)
                        app.durable_command(duel_id, uid, "surrender")
                        result = app.state(duel_id, uid)
                    return self.json(result)
        if route == "/api/replays" and method == "GET":
            items = app.storage.list_replays(uid)
            return self.json({"items": items, "retention": {
                "recent_limit": REPLAY_RECENT_LIMIT,
                "pinned_limit": REPLAY_PINNED_LIMIT,
                "recent_count": sum(item.get("recent") is True for item in items),
                "pinned_count": sum(item.get("pinned") is True for item in items),
            }})
        replay_match = re.fullmatch(r"/api/replays/([\w\-]{1,80})", route)
        if replay_match and method in ("GET", "PUT", "DELETE"):
            if method == "PUT":
                body = self.body(); strict_fields(body, ("name", "pinned"))
                if not body:
                    raise ApiError("请指定回放名称或保留状态")
                changes = {}
                if "name" in body:
                    name = safe_text(body["name"], "回放名称", 80)
                    if not name: raise ApiError("请输入回放名称")
                    changes["name"] = name
                if "pinned" in body:
                    if type(body["pinned"]) is not bool:
                        raise ApiError("回放保留状态必须为布尔值")
                    changes["pinned"] = body["pinned"]
                result = app.storage.update_replay(uid, replay_match[1], **changes)
                if result and result.get("deleted") is True:
                    return self.json(result)
            elif method == "DELETE":
                strict_fields(self.body(), ())
                if not app.storage.delete_replay(uid, replay_match[1]):
                    raise ApiError("找不到回放", 404)
                return self.json({"deleted": True})
            else:
                result = app.storage.replay(uid, replay_match[1])
            if result is None:
                raise ApiError("找不到回放", 404)
            return self.json(app.replay_preferences(result, uid))
        raise ApiError("找不到此接口", 404)

    def file(self, route, query=None):
        query = query or {}
        if route.startswith(("/card-video/", "/settings-resource/")):
            target = self.app.settings_resources.asset(route)
            if target is None:
                raise ApiError("找不到此设置资源", 404)
            return self.send_file(target)
        if re.fullmatch(r"/card-image/\d{1,10}", route):
            code = int(route.rsplit("/", 1)[1])
            card = self.app.catalog.card(code)
            if not card or card.get("code") != code:
                raise ApiError("找不到卡片", 404)
            try:
                locale = query.get("locale", [""])[0]
                self.app.card_catalog_for(locale)
                style = query.get("style", ["OCG_TCG"])[0]
                if style not in ("OCG_TCG", "RUSH_DUEL"):
                    raise ApiError("卡面风格不正确")
                width = query.get("width", ["704"])[0]
                if width not in ("352", "704"):
                    raise ApiError("卡面宽度必须为 352 或 704")
                renderer = self.app.localized_images[locale or self.app.config.get("locale", "zh-CN")]
                target = renderer.image(code, style=style, width=352) if width == "352" else renderer.image(code, style=style)
            except RuntimeError as error:
                raise ApiError(str(error), 503) from None
            return self.send_file(target)
        if route.startswith("/appearance/"):
            target = self.app.appearance_catalog.asset(route)
            if target is None:
                raise ApiError("找不到外观资源", 404)
            return self.send_file(target)
        if route.startswith("/assets/"):
            relative = route.removeprefix("/assets/")
            local_assets = STATIC / "assets"
            candidate = (local_assets / relative).resolve()
            base = local_assets if candidate.is_relative_to(local_assets.resolve()) and candidate.is_file() else CONTENT / "client-ui"
        elif re.fullmatch(r"/card-art/\d{1,10}", route):
            code = int(route.rsplit("/", 1)[1])
            width = query.get("width", [None])[0]
            if width is not None and query.get("width") != ["352"]:
                raise ApiError("卡图缩略图宽度必须为 352")
            client = Path(self.app.config["client_dir"])
            for folder in ("Art", "Art2", "OverFrame"):
                for suffix in (".jpg", ".png", ".webp"):
                    target = client / "Picture" / folder / (str(code) + suffix)
                    if target.is_file():
                        if width == "352":
                            target = self.app.card_images.art_thumbnail(target, code)
                        return self.send_file(target)
            fallback = STATIC / "card-back.svg"
            if fallback.is_file():
                return self.send_file(fallback)
            raise ApiError("找不到卡图", 404)
        else:
            base = STATIC
            relative = "index.html" if route == "/" else route.lstrip("/")
        target = (base / relative).resolve()
        if not target.is_relative_to(base.resolve()) or not target.is_file():
            raise ApiError("找不到文件", 404)
        return self.send_file(target)

    def send_resource_pack(self, path):
        compressed=accepts_gzip(self.headers.get("Accept-Encoding"))
        payload=None if compressed else gzip.decompress(path.read_bytes())
        length=path.stat().st_size if compressed else len(payload)
        etag=f'W/"{path.name.rsplit("-",1)[-1].split(".")[0]}"'
        policy="public, max-age=31536000, immutable"
        if self.not_modified(etag):return self.not_modified_response(etag,policy)
        self.response_code=200;self.send_response(200)
        self.send_header("Content-Type",PACK_TYPE)
        self.send_header("Content-Length",str(length))
        self.send_header("Cache-Control",policy);self.send_header("ETag",etag)
        self.send_header("Vary","Accept-Encoding")
        if compressed:self.send_header("Content-Encoding","gzip")
        self.security_headers();self.end_headers()
        if self.command=="HEAD":return
        if payload is not None:self.wfile.write(payload);return
        remaining=length
        try:
            with path.open("rb") as source:
                while remaining:
                    block=source.read(min(remaining,64*1024))
                    if not block:break
                    self.wfile.write(block);remaining-=len(block)
        except OSError:
            self.close_connection=True;return
        if remaining:self.close_connection=True

    def send_file(self, path):
        info = path.stat()
        transformed = (versioned_stylesheet(path, static_root=STATIC) if path.suffix.lower() == ".css"
                       else versioned_document(path, static_root=STATIC) if path.suffix.lower() == ".html" else None)
        length = len(transformed) if transformed is not None else info.st_size
        digest = hashlib.sha256(transformed).hexdigest() if transformed is not None else content_sha(path)
        etag = f'W/"{digest}"'
        # Document validators follow the rewritten bytes and their dependencies,
        # rather than a potentially unchanged source-file modification date.
        modified = None if transformed is not None else info.st_mtime
        cache_control = "no-cache" if path.suffix.lower() in (".html", ".js", ".mjs", ".css", ".json") else "public, max-age=300, must-revalidate"
        # Never grant immutable caching for an arbitrary query token: verify
        # that v, or a hash in the exported filename, addresses these bytes.
        query = parse_qs(urlsplit(getattr(self, "path", "")).query)
        version = query.get("v", [""])[0]
        named_version = re.search(r"-([a-f0-9]{12,64})\.[^.]+$", path.name)
        candidates = [version] + ([named_version[1]] if named_version else [])
        candidates = [item for item in candidates if re.fullmatch(r"[a-f0-9]{12,64}", item)]
        if candidates:
            if any(digest.startswith(item) for item in candidates):
                cache_control = "public, max-age=31536000, immutable"
                etag = f'W/"{digest}"'
        if self.not_modified(etag, modified):
            return self.not_modified_response(etag, cache_control, modified)
        start, end, status = 0, length - 1, 200
        requested = self.headers.get("Range") if self.command == "GET" else None
        if_range = self.headers.get("If-Range")
        if requested and if_range is not None:
            # Weak entity tags cannot validate byte ranges. A stale/invalid
            # If-Range falls back to the full representation rather than 416.
            date = self.http_date_timestamp(if_range)
            if date is None or modified is None or int(modified) > date:
                requested = None
        if requested:
            match = re.fullmatch(r"bytes=(\d*)-(\d*)", requested)
            if not match or not any(match.groups()):
                return self.json({"error": "无效的媒体字节范围"}, 416,
                                 headers={"Content-Range": f"bytes */{length}"})
            if match[1]:
                start = int(match[1]); end = min(length - 1, int(match[2])) if match[2] else length - 1
            else:
                count = int(match[2]); start = max(0, length - count)
            if start >= length or end < start:
                return self.json({"error": "媒体字节范围超出文件"}, 416,
                                 headers={"Content-Range": f"bytes */{length}"})
            status = 206
        count = max(0, end - start + 1)
        compressed = None
        if (status == 200 and not requested and path.suffix.lower() in GZIP_SUFFIXES
                and MIN_GZIP_BYTES <= length <= MAX_GZIP_BYTES
                and accepts_gzip(self.headers.get("Accept-Encoding"))):
            compressed = gzip_payload(transformed if transformed is not None else path.read_bytes(), digest)
            if compressed is not None:
                count = len(compressed)
        self.response_code = status
        self.send_response(status)
        self.send_header("Content-Type", mimetypes.guess_type(str(path))[0] or "application/octet-stream")
        self.send_header("Content-Length", str(count))
        if compressed is not None:
            self.send_header("Content-Encoding", "gzip")
        self.send_header("Accept-Ranges", "bytes")
        if status == 206:
            self.send_header("Content-Range", f"bytes {start}-{end}/{length}")
        self.security_headers()
        self.send_header("Cache-Control", cache_control)
        self.send_header("ETag", etag)
        if modified is not None:
            self.send_header("Last-Modified", formatdate(modified, usegmt=True))
        self.send_header("Vary", "Accept-Encoding")
        self.end_headers()
        if self.command != "HEAD":
            if compressed is not None:
                self.wfile.write(compressed)
                return
            if transformed is not None:
                self.wfile.write(transformed[start:start + count])
                return
            try:
                with path.open("rb") as source:
                    source.seek(start)
                    while count:
                        payload = source.read(min(count, 64 * 1024))
                        if not payload:
                            break
                        self.wfile.write(payload)
                        count -= len(payload)
            except OSError:
                self.close_connection = True
                return
            if count:
                # Deployment or cache cleanup shortened the file mid-transfer.
                # Closing prevents another response filling its missing bytes.
                self.close_connection = True

class WebServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, address, app):
        self.app = app
        super().__init__(address, Handler)

def main():
    parser = argparse.ArgumentParser(description="Yu-Gi-Oh! Fight Web server")
    parser.add_argument("--config", help="JSON server configuration (contains server-only model credentials)")
    parser.add_argument("--host")
    parser.add_argument("--port", type=int)
    parser.add_argument("--check-config", action="store_true", help="Validate configuration without opening the database")
    parser.add_argument("--init-db", action="store_true", help="Initialize the configured player database and exit")
    args = parser.parse_args()
    try:
        config = load_config(args.config or os.environ.get("YGO_CONFIG"))
    except (ValueError, OSError) as error:
        parser.error(str(error))
    host, port = args.host or config["host"], args.port if args.port is not None else config["port"]
    if not 0 <= port <= 65535:
        parser.error("--port must be between 0 and 65535")
    if args.check_config:
        print("Server configuration valid; player database:", config["database"]["driver"])
        return
    try:
        storage = create_storage(config, initialize=False)
        with storage.service_lock():
            storage.initialize_schema()
            if args.init_db:
                print("Player database initialized:", config["database"]["driver"])
                return
            app = Application(config, storage=storage)
            try:
                with WebServer((host, port), app) as server:
                    display_host = "localhost" if host in ("0.0.0.0", "::") else host
                    print(f"Yu-Gi-Oh! Fight Web: http://{display_host}:{server.server_address[1]}", flush=True)
                    print("Player database:", config["database"]["driver"], storage.path, flush=True)
                    print("Rooms:", app.recovery_report, flush=True)
                    print("Computer: native WindBot scripted executors", flush=True)
                    print("AI:", "server model configured" if config["ai"].get("base_url") else "built-in legal action strategy", flush=True)

                    def maintain():
                        while not app.closing.is_set():
                            app.maintenance_changed.wait(app.maintenance_wait())
                            app.maintenance_changed.clear()
                            if app.closing.is_set():
                                return
                            if not storage.service_lock_alive():
                                print("Database service ownership lost; stopping server", flush=True)
                                try:
                                    app.close()
                                except Exception as error:
                                    print("Room checkpoint unavailable during shutdown:", type(error).__name__, flush=True)
                                finally:
                                    server.shutdown()
                                return
                            try:
                                app.maintenance()
                            except Exception as error:
                                print("Room maintenance deferred:", type(error).__name__, flush=True)

                    worker = threading.Thread(target=maintain, name="room-maintenance", daemon=True)
                    worker.start()
                    try:
                        app.maintenance()
                        server.serve_forever(poll_interval=0.5)
                    except KeyboardInterrupt:
                        pass
                    finally:
                        app.close()
                        worker.join(timeout=6)
            finally:
                app.close()
    except Exception as error:
        # Connector exceptions may embed usernames or secrets. Print only their type.
        parser.exit(1, f"Server startup failed ({type(error).__name__}); check database configuration, service ownership and native resources.\n")

if __name__ == "__main__":
    main()
