"""Durable custom-room invitations and two-player readiness before native start."""
from __future__ import annotations

import copy
import re
import secrets
import threading
import time

from .duel import normalize_duel_settings
from .validation import ApiError, presentation_flag, safe_text, strict_fields


class CustomRooms:
    CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"
    MAX_SPECTATORS = 32
    INVITATION_TTL_SECONDS = 300
    MAX_ROOM_INVITATIONS = 64

    def __init__(self, app):
        self.app = app
        self.rooms = {record['id']: record for record in app.storage.lobbies()}
        with app.duel_lock:
            self._expire()
            for room in list(self.rooms.values()): self._refresh(room)

    def _commit(self, room, *, touch=True):
        room = copy.deepcopy(room)
        room['version'] = room.get('version', 0) + 1
        if touch:
            room['updated_at'] = int(time.time())
        try: self.app.storage.save_lobby(room['id'], room)
        except Exception:
            raise ApiError('房间存储暂时不可用，请稍后重试', 503) from None
        self.rooms[room['id']] = room
        return room

    def _expire(self):
        now = int(time.time())
        timeout = max(60, int(self.app.config.get('duel_timeout_seconds', 7200)))
        for room in list(self.rooms.values()):
            if room['status'] == 'waiting' and (room.get('start_uncertain') or
                    any(meta.get('custom_room_id') == room['id'] for meta in self.app.duel_meta.values())):
                room = self._refresh(room)
            if room['status'] in ('closed', 'finished') and now-room['updated_at'] > timeout:
                self.app.storage.delete_lobby(room['id'])
                self.rooms.pop(room['id'], None)
                continue
            if room['status'] == 'waiting' and now-room['updated_at'] > timeout:
                expired = copy.deepcopy(room)
                expired.update(status='closed', players=[], spectators=[], invitations=[])
                self._commit(expired)

    def _watchers(self, room):
        meta = self.app.duel_meta.get(room.get('duel_id'))
        if not meta: return
        spectators = [person['id'] for person in room['spectators']]
        if meta.get('spectators', []) == spectators and meta.get('allow_spectators') == room['allow_spectators']:
            return
        previous = {key: meta.get(key) for key in ('spectators', 'allow_spectators')}
        meta.update(spectators=spectators, allow_spectators=room['allow_spectators'])
        try:
            if not meta.get('settled'): self.app.persist_room(room['duel_id'])
        except Exception:
            meta.update(previous)
            raise
        if meta.get('changed'): meta['changed'].notify_all()

    def _refresh(self, room):
        # Native creation commits its custom_room_id before returning. A crash
        # or lost final lobby write is reconciled against that durable identity.
        if room['status'] == 'closed': return room
        linked = next((duel_id for duel_id, meta in self.app.duel_meta.items()
                       if meta.get('custom_room_id') == room['id']), room.get('duel_id'))
        changed = copy.deepcopy(room)
        if linked:
            changed['duel_id'] = linked
            meta = self.app.duel_meta.get(linked)
            status = 'finished'
            if meta and self.app.engine:
                try: status = 'playing' if self.app.engine.snapshot(linked, meta['users'][0]).get('status') == 'playing' else 'finished'
                except (ValueError, KeyError): pass
            changed['status'] = status
            changed['invitations'] = [invitation for invitation in room.get('invitations', [])
                                      if status == 'playing' and (invitation['role'] == 'spectator'
                                          or invitation['status'] == 'accepted')]
            changed.pop('start_intent', None)
            changed.pop('start_uncertain', None)
        elif room.get('start_intent'):
            if room.get('start_uncertain') and self._recover_start(room):
                return self._refresh(room)
            # No native checkpoint exists after startup, so readiness remains
            # available; an admitted game is never silently created again.
            changed.pop('start_intent', None)
            changed.pop('start_uncertain', None)
        if changed != room: room = self._commit(changed)
        self._watchers(room)
        return room

    def _recover_start(self, room):
        """Resolve a lost database COMMIT acknowledgement before another start.

        RoomLifecycle can have discarded its local core after a failed save
        while the database already contains the admitted native checkpoint.
        Restore that exact checkpoint and identity; a failed read never means
        no game exists and must not permit a second creation.
        """
        try:
            records = [record for record in self.app.storage.active_duels()
                       if record.get('meta', {}).get('custom_room_id') == room['id']]
        except Exception:
            raise ApiError('对战创建状态暂时无法确认，请稍后重试', 503) from None
        if not records: return None
        if len(records) != 1: raise ApiError('房间对局记录需要恢复，暂时不能再次开始', 503)
        record = records[0]
        if (not record.get('engine') or not hasattr(self.app.engine, 'restore_duel')):
            raise ApiError('已创建的对局需要服务器恢复，暂时不能再次开始', 503)
        duel_id = record['id']
        if duel_id not in self.app.duel_meta:
            try: self.app.engine.restore_duel(record['engine'])
            except (ValueError, KeyError):
                raise ApiError('已创建的对局暂时无法恢复，请稍后重试', 503) from None
            meta = copy.deepcopy(record['meta'])
            meta['created_at'] = time.monotonic()
            meta['started_at'] = meta.get('started_at', int(time.time()))
            meta['changed'] = threading.Condition(self.app.duel_lock)
            self.app.duel_meta[duel_id] = meta
            self.app.restore_resource_loading(meta)
            self.app.configure_presentation(meta, bool(meta.get('presentation_sync')), duel_id)
            pending = record.get('pending')
            if pending:
                try:
                    if pending['command'] == 'respond':
                        self.app.engine.respond(duel_id, pending['user_id'], pending['prompt_id'], pending['action_ids'])
                    else: self.app.engine.surrender(duel_id, pending['user_id'])
                except ValueError: pass
            first = self.app.engine.snapshot(duel_id, meta['users'][0])
            self.app.configure_duel_clock(meta, first, saved=meta.get('match_clock'))
            self.app.update_duel_clock(meta, first, meta.get('public_revision', 0))
            # Keep the restored local identity even if this acknowledgement is
            # lost again. Its next read/retry must continue the same native game.
            self.app.persist_room(duel_id)
        return duel_id

    def _get(self, code):
        self._expire()
        code = safe_text(code, '房间号', 80).upper()
        if not re.fullmatch(r'[2-9A-HJ-NP-Z]{10}', code) or code not in self.rooms:
            raise ApiError('找不到此房间，请检查房间号', 404)
        return self._refresh(self.rooms[code])

    def _public(self, room, uid):
        result = {key: copy.deepcopy(room.get(key)) for key in
                  ('id', 'code', 'name', 'host_id', 'status', 'visibility', 'allow_spectators',
                   'settings', 'presentation_sync', 'duel_id', 'version')}
        result['players'] = [{key: person[key] for key in ('id', 'name', 'ready')} |
                             {'deck_name': person['deck']['name']} for person in room['players']]
        result['settings'].pop('seed', None)
        if room['status'] == 'waiting':
            result['settings'].setdefault('turn_order', 'random')
        result['spectators'] = copy.deepcopy(room['spectators'])
        player = next((person for person in room['players'] if person['id'] == uid), None)
        result['my_role'] = 'player' if player else 'spectator' if any(person['id'] == uid for person in room['spectators']) else None
        result['my_deck_id'] = player['deck_id'] if player else None
        return result

    def active_room(self, uid):
        with self.app.duel_lock:
            self._expire()
            for room in list(self.rooms.values()):
                room = self._refresh(room)
                if room['status'] in ('waiting', 'playing') and any(person['id'] == uid for person in room['players']+room['spectators']):
                    return room['id']
        return None

    def ensure_available(self, uid, room_id=None):
        """One active game, queue or custom-room membership per account."""
        with self.app.duel_lock:
            self._expire()
            current = self.active_room(uid)
            if current and current != room_id:
                raise ApiError('已加入其他房间，请先返回或离开该房间', 409)
            if self.app.matchmaker.status(uid)['status'] == 'queued':
                raise ApiError('正在匹配对战，请先取消匹配', 409)
            for duel_id, meta in self.app.duel_meta.items():
                if uid in meta['users'] and (not room_id or meta.get('custom_room_id') != room_id):
                    try:
                        if self.app.engine.snapshot(duel_id, uid).get('status') == 'playing':
                            raise ApiError('已有进行中的对战，请先返回对战或认输', 409)
                    except (ValueError, KeyError): continue

    def ensure_no_lobby(self, uid):
        with self.app.duel_lock:
            if self.active_room(uid): raise ApiError('已加入房间，请先返回或离开该房间', 409)

    def _deck(self, uid, deck_id):
        deck = self.app.deck(uid, deck_id)
        if hasattr(self.app.catalog, 'validate_deck'):
            self.app.catalog.validate_deck(deck, regulation=self.app.config.get('enforce_regulation', True))
        return deck

    def list(self, uid):
        with self.app.duel_lock:
            self._expire()
            rooms = [self._refresh(room) for room in list(self.rooms.values())]
            items = [self._public(room, uid) for room in rooms if room['status'] in ('waiting', 'playing') and
                     (room['visibility'] == 'public' or any(person['id'] == uid for person in room['players']+room['spectators']))]
            items.sort(key=lambda room: (room['status'] != 'waiting', room['id']))
            return {'items': items, 'active_room_id': self.active_room(uid)}

    @staticmethod
    def _invitation_public(room, invitation):
        return {key: copy.deepcopy(invitation[key]) for key in
                ('id', 'role', 'status', 'inviter', 'recipient', 'created_at', 'expires_at')} | {
                    'room_id': room['id'], 'code': room['code'], 'room_name': room['name']}

    def _can_accept_invitation(self, room, invitation, now):
        if invitation['status'] != 'pending' or invitation['expires_at'] <= now:
            return False
        if invitation['inviter']['id'] != room['host_id']:
            return False
        if invitation['role'] == 'player':
            return room['status'] == 'waiting' and len(room['players']) < 2
        return (room['status'] in ('waiting', 'playing') and room['allow_spectators']
                and len(room['spectators']) < self.MAX_SPECTATORS)

    def invitations(self, uid):
        with self.app.duel_lock:
            self._expire()
            now = int(time.time())
            items = []
            for room in list(self.rooms.values()):
                # Presence heartbeats need only refresh rooms addressed to this
                # user, rather than taking native snapshots of every duel.
                if not any(invitation['recipient']['id'] == uid and invitation['status'] == 'pending'
                           and invitation['expires_at'] > now for invitation in room.get('invitations', [])):
                    continue
                room = self._refresh(room)
                for invitation in room.get('invitations', []):
                    if invitation['recipient']['id'] == uid and self._can_accept_invitation(room, invitation, now):
                        items.append(self._invitation_public(room, invitation))
            items.sort(key=lambda item: (item['created_at'], item['id']), reverse=True)
            return {'items': items}

    def invite(self, code, user, body):
        strict_fields(body, ('username', 'role'))
        username = safe_text(body.get('username'), '用户名', 32)
        if not re.fullmatch(r'[\w\-.]{2,32}', username):
            raise ApiError('请输入有效的用户名')
        role = body.get('role', 'player')
        if role not in ('player', 'spectator'):
            raise ApiError('role 需为 player 或 spectator')
        with self.app.duel_lock:
            room = self._get(code)
            if room['host_id'] != user['id']:
                raise ApiError('只有房主可以邀请玩家', 403)
            if room['status'] not in ('waiting', 'playing'):
                raise ApiError('此房间已结束', 409)
            if role == 'player' and (room['status'] != 'waiting' or len(room['players']) >= 2):
                raise ApiError('决斗席位已满或对战已开始', 409)
            if role == 'spectator':
                if not room['allow_spectators']:
                    raise ApiError('本房间未开放观战', 403)
                if len(room['spectators']) >= self.MAX_SPECTATORS:
                    raise ApiError('观战席位已满', 409)
            recipient = self.app.storage.user_for_username(username)
            if recipient is None:
                raise ApiError('找不到此用户名', 404)
            if recipient['id'] == user['id']:
                raise ApiError('不能邀请自己')
            if self._public(room, recipient['id'])['my_role']:
                raise ApiError('该玩家已在房间内', 409)
            self.ensure_available(recipient['id'], room['id'])
            now = int(time.time())
            retained = [entry for entry in room.get('invitations', []) if entry['expires_at'] > now]
            existing = next((entry for entry in retained if entry['recipient']['id'] == recipient['id']
                             and entry['status'] == 'pending' and entry['role'] == role), None)
            if existing:
                return self._invitation_public(room, existing)
            # Changing an invitation's role gets a new nonce, so an old prompt
            # cannot accidentally join a seat other than the one it offered.
            retained = [entry for entry in retained if not (entry['recipient']['id'] == recipient['id']
                         and entry['status'] == 'pending')]
            if len(retained) >= self.MAX_ROOM_INVITATIONS:
                raise ApiError('房间邀请数量已达上限，请稍后再试', 409)
            invitation = {'id': secrets.token_hex(12), 'role': role, 'status': 'pending',
                          'inviter': dict(user, name=self.app.preferences(user)['display_name']),
                          'recipient': dict(recipient, name=self.app.preferences(recipient)['display_name']),
                          'created_at': now, 'expires_at': now+self.INVITATION_TTL_SECONDS}
            candidate = copy.deepcopy(room)
            candidate['invitations'] = retained+[invitation]
            room = self._commit(candidate, touch=False)
            return self._invitation_public(room, invitation)

    def _find_invitation(self, invitation_id, uid):
        self._expire()
        now = int(time.time())
        for room in list(self.rooms.values()):
            entry = next((entry for entry in room.get('invitations', [])
                          if entry['id'] == invitation_id and entry['recipient']['id'] == uid
                          and entry['expires_at'] > now), None)
            if entry is not None:
                room = self._refresh(room)
                entry = next((entry for entry in room.get('invitations', []) if entry['id'] == invitation_id), None)
                if entry is not None and room['status'] in ('waiting', 'playing'):
                    return room, entry
        raise ApiError('邀请已失效或不存在', 404)

    def accept_invitation(self, invitation_id, user, body):
        strict_fields(body, ('deck_id', 'loading_resources'))
        if type(body.get('loading_resources', False)) is not bool: raise ApiError('loading_resources 需为布尔值')
        with self.app.duel_lock:
            room, invitation = self._find_invitation(invitation_id, user['id'])
            if invitation['role'] == 'spectator' and 'deck_id' in body:
                raise ApiError('观战不需要选择卡组')
            if invitation['status'] == 'declined':
                raise ApiError('此邀请已拒绝', 409)
            if invitation['status'] == 'accepted':
                if self._public(room, user['id'])['my_role'] == invitation['role']:
                    return self._public(room, user['id'])
                raise ApiError('此邀请已使用', 409)
            # join rechecks capacity, spectator permissions and account state.
            # It consumes this invitation in the same durable membership write.
            return self.join(room['id'], user, dict(body, role=invitation['role']), invitation_id=invitation_id)

    def decline_invitation(self, invitation_id, user, body):
        strict_fields(body, ())
        with self.app.duel_lock:
            room, invitation = self._find_invitation(invitation_id, user['id'])
            if invitation['status'] == 'accepted':
                raise ApiError('此邀请已接受', 409)
            if invitation['status'] != 'declined':
                candidate = copy.deepcopy(room)
                next(entry for entry in candidate['invitations'] if entry['id'] == invitation_id)['status'] = 'declined'
                self._commit(candidate, touch=False)
            return {'declined': True}

    def get(self, code, uid):
        with self.app.duel_lock:
            self._expire()
            return self._public(self._get(code), uid)

    def create(self, user, body):
        strict_fields(body, ('name', 'deck_id', 'settings', 'presentation_sync', 'allow_spectators', 'visibility', 'loading_resources'))
        name = safe_text(body.get('name'), '房间名称', 80)
        if not name: raise ApiError('请输入房间名称')
        visibility = body.get('visibility', 'public')
        if visibility not in ('public', 'private'): raise ApiError('visibility 需为 public 或 private')
        allow = body.get('allow_spectators', True)
        if type(allow) is not bool: raise ApiError('allow_spectators 需为布尔值')
        settings = normalize_duel_settings(body.get('settings'))
        sync = presentation_flag(body)
        loading = body.get('loading_resources', False)
        if type(loading) is not bool: raise ApiError('loading_resources 需为布尔值')
        with self.app.duel_lock:
            if self.app.closing.is_set(): raise ApiError('服务器正在停止，请稍后重新连接', 503)
            if self.app.engine is None: raise ApiError('规则核心尚未就绪', 503)
            self.ensure_available(user['id'])
            if sum(room['status'] in ('waiting', 'playing') for room in self.rooms.values()) >= self.app.config['max_online_users']:
                raise ApiError('服务器房间已满，请稍后再试', 409)
            deck = self._deck(user['id'], body.get('deck_id'))
            code = ''.join(secrets.choice(self.CODE_ALPHABET) for _ in range(10))
            while code in self.rooms: code = ''.join(secrets.choice(self.CODE_ALPHABET) for _ in range(10))
            now = int(time.time())
            room = {'id': code, 'code': code, 'name': name, 'host_id': user['id'], 'status': 'waiting',
                    'visibility': visibility, 'allow_spectators': allow, 'settings': settings,
                    'presentation_sync': sync, 'players': [{'id': user['id'], 'name': self.app.preferences(user)['display_name'],
                     'deck_id': deck['id'], 'deck': deck, 'ready': False, 'loading_resources': loading}], 'spectators': [], 'duel_id': None,
                    'invitations': [], 'version': 0, 'created_at': now, 'updated_at': now}
            return self._public(self._commit(room), user['id'])

    def join(self, code, user, body, *, invitation_id=None):
        strict_fields(body, ('role', 'deck_id', 'loading_resources'))
        role = body.get('role', 'player')
        if role not in ('player', 'spectator'): raise ApiError('role 需为 player 或 spectator')
        if role == 'spectator' and 'deck_id' in body: raise ApiError('观战不需要选择卡组')
        loading = body.get('loading_resources', False)
        if type(loading) is not bool: raise ApiError('loading_resources 需为布尔值')
        with self.app.duel_lock:
            room = self._get(code)
            uid = user['id']
            existing = self._public(room, uid)['my_role']
            if existing:
                if existing != role: raise ApiError('请先离开房间后再切换身份', 409)
                return self._public(room, uid)
            if room['status'] not in ('waiting', 'playing'): raise ApiError('此房间已结束', 409)
            self.ensure_available(uid, room['id'])
            candidate = copy.deepcopy(room)
            person = {'id': uid, 'name': self.app.preferences(user)['display_name']}
            if role == 'player':
                if room['status'] != 'waiting': raise ApiError('对战已经开始，不能再加入决斗席位', 409)
                if len(room['players']) >= 2: raise ApiError('决斗席位已满，可以选择观战', 409)
                deck = self._deck(uid, body.get('deck_id'))
                person.update(deck_id=deck['id'], deck=deck, ready=False, loading_resources=loading)
                candidate['players'].append(person)
            else:
                if not room['allow_spectators']: raise ApiError('房主未允许观战', 403)
                if len(room['spectators']) >= self.MAX_SPECTATORS: raise ApiError('观战席位已满', 409)
                candidate['spectators'].append(person)
            for invitation in candidate.get('invitations', []):
                if invitation['recipient']['id'] == uid and invitation['status'] == 'pending':
                    invitation['status'] = 'accepted' if invitation['id'] == invitation_id else 'declined'
            room = self._commit(candidate)
            self._watchers(room)
            return self._public(room, uid)

    def ready(self, code, user, body):
        strict_fields(body, ('ready', 'deck_id', 'loading_resources'))
        if type(body.get('ready')) is not bool: raise ApiError('ready 需为布尔值')
        loading = body.get('loading_resources', False)
        if type(loading) is not bool: raise ApiError('loading_resources 需为布尔值')
        with self.app.duel_lock:
            room = self._get(code)
            if room['status'] != 'waiting': raise ApiError('对战已经开始，不能修改准备状态', 409)
            candidate = copy.deepcopy(room)
            person = next((person for person in candidate['players'] if person['id'] == user['id']), None)
            if person is None: raise ApiError('只有房间内的决斗者可以准备', 403)
            person['loading_resources'] = person.get('loading_resources', False) or loading
            if 'deck_id' in body:
                deck = self._deck(user['id'], body['deck_id'])
                changed_deck = deck != person['deck']
                person.update(deck_id=deck['id'], deck=deck)
            elif body['ready'] and hasattr(self.app.catalog, 'validate_deck'):
                self.app.catalog.validate_deck(person['deck'], regulation=self.app.config.get('enforce_regulation', True))
            person['ready'] = body['ready'] and not ('deck_id' in body and changed_deck)
            return self._public(self._commit(candidate), user['id'])

    def start(self, code, user, body):
        strict_fields(body, ())
        with self.app.duel_lock:
            room = self._get(code)
            if room['host_id'] != user['id']: raise ApiError('只有房主可以开始对战', 403)
            if room.get('duel_id'): return self._public(room, user['id'])
            if room['status'] != 'waiting': raise ApiError('此房间不能开始对战', 409)
            if len(room['players']) != 2 or not all(person['ready'] for person in room['players']):
                raise ApiError('需要两位决斗者选择卡组并准备后才能开始', 409)
            for person in room['players']: self.ensure_available(person['id'], room['id'])
            # Capacity rejection happens before writing a start intention;
            # a full server is a definite refusal, not a lost DB admission.
            self.app.require_duel_capacity()
            intent = copy.deepcopy(room)
            intent['settings'] = normalize_duel_settings(room.get('settings'))
            intent['start_intent'] = True
            room = self._commit(intent)
            players = [{key: copy.deepcopy(person[key]) for key in ('id', 'name', 'deck')} for person in room['players']]
            loading = [person['id'] for person in room['players'] if person.get('loading_resources', False)]
            try:
                duel_id = self.app.create_duel(players, 'custom', settings=room['settings'], presentation_sync=room['presentation_sync'],
                    custom_room={'id': room['id'], 'allow_spectators': room['allow_spectators'],
                                 'spectators': [person['id'] for person in room['spectators']]},
                    **({'loading_resources': loading} if loading else {}))
            except Exception as error:
                if isinstance(error, ApiError) and error.status == 503:
                    uncertain = copy.deepcopy(room)
                    uncertain['start_uncertain'] = True
                    try: room = self._commit(uncertain)
                    except ApiError:
                        # start_intent was already durable before core creation;
                        # hold uncertainty locally until storage can be queried.
                        self.rooms[room['id']] = room = uncertain
                    try: self._refresh(room)
                    except ApiError: pass
                    raise
                restored = self._refresh(room)
                if restored.get('duel_id'): return self._public(restored, user['id'])
                raise
            candidate = copy.deepcopy(room)
            candidate.update(status='playing', duel_id=duel_id)
            candidate.pop('start_intent', None)
            # Losing this final write never tears down the admitted native game.
            return self._public(self._commit(candidate), user['id'])

    def leave(self, code, user, body):
        strict_fields(body, ())
        with self.app.duel_lock:
            room = self._get(code)
            uid = user['id']
            role = self._public(room, uid)['my_role']
            if role is None: return self._public(room, uid)
            if role == 'player' and room['status'] == 'playing':
                raise ApiError('对战仍在进行，请先返回对战或认输', 409)
            candidate = copy.deepcopy(room)
            candidate['spectators'] = [person for person in candidate['spectators'] if person['id'] != uid]
            candidate['players'] = [person for person in candidate['players'] if person['id'] != uid]
            if uid == room['host_id'] and candidate['players']:
                candidate['host_id'] = candidate['players'][0]['id']
                candidate['invitations'] = []
            if not candidate['players']:
                candidate.update(status='closed', spectators=[], invitations=[])
            room = self._commit(candidate)
            self._watchers(room)
            return self._public(room, uid)

    def close(self, code, user, body):
        strict_fields(body, ())
        with self.app.duel_lock:
            room = self._get(code)
            if room['host_id'] != user['id']: raise ApiError('只有房主可以关闭房间', 403)
            if room['status'] == 'playing': raise ApiError('对战仍在进行，请先认输或等待对战结束', 409)
            candidate = copy.deepcopy(room)
            candidate.update(status='closed', players=[], spectators=[], invitations=[])
            room = self._commit(candidate)
            self._watchers(room)
            return self._public(room, user['id'])
