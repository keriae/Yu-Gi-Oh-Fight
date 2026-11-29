"""Deterministic, player-private memory of native OCG frames and submitted choices.

Call ``observe`` before the regular frame handler. Only ``data['ai_memory']`` is
changed; no core query, file, credential, clock or model request occurs here.
Journal replay rebuilds this derived state. Histories are sanitized when observed,
not reconstructed later from a card's potentially private/current location.
"""
from __future__ import annotations

import copy
import json
import struct
from types import SimpleNamespace

from .ai_state import PHASES, POSITIONS, card_view, location_name, prompt_context
from .native_prompt_text import ai_effect_text
from .prompt_tokens import count_tokens

VERSION = 1
# A browser's private model budget can be larger than the server route's. Keep
# enough history for the maximum supported budget; each request applies its
# actual Mac total prompt budget without uploading browser connection settings.
HISTORY_BUDGET_TOKENS = 2000000
RECENT_DECISIONS = 16
ZONES = {1: 'deck', 2: 'hand', 4: 'monster', 8: 'spell', 16: 'grave', 32: 'banished', 64: 'extra'}
ORDERED = {1, 2, 16, 32, 64}
OPERATIONS = {'summon', 'special_summon', 'attack', 'activate', 'set_card', 'change_position'}
# MDPro3.Duel.YGOSharp.CardReason, in Enum.GetValues order as serialized on mac.
MOVE_REASONS = ((0x1, 'DESTROY'), (0x2, 'RELEASE'), (0x4, 'TEMPORARY'),
                (0x8, 'MATERIAL'), (0x10, 'SUMMON'), (0x20, 'BATTLE'),
                (0x40, 'EFFECT'), (0x80, 'COST'), (0x100, 'ADJUST'),
                (0x200, 'LOST_TARGET'), (0x400, 'RULE'), (0x800, 'SPSUMMON'),
                (0x1000, 'DISSUMMON'), (0x2000, 'FLIP'), (0x4000, 'DISCARD'),
                (0x8000, 'RDAMAGE'), (0x10000, 'RRECOVER'), (0x20000, 'RETURN'),
                (0x40000, 'Fusion'), (0x80000, 'Synchro'), (0x100000, 'Ritual'),
                (0x200000, 'Xyz'), (0x400000, 'Pendulum'), (0x1000000, 'REPLACE'),
                (0x2000000, 'DRAW'), (0x4000000, 'REDIRECT'), (0x8000000, 'REVEAL'),
                (0x10000000, 'Link'), (0x20000000, 'LOST_OVERLAY'))
EVENT_NAMES = {1: 'Retry', 2: 'Hint', 4: 'Start', 5: 'Win', 30: 'ConfirmDecktop',
               31: 'ConfirmCards', 32: 'ShuffleDeck', 33: 'ShuffleHand', 34: 'RefreshDeck',
               35: 'SwapGraveDeck', 36: 'ShuffleSetCard', 37: 'ReverseDeck', 38: 'DeckTop',
               39: 'ShuffleExtra', 40: 'NewTurn', 41: 'NewPhase', 42: 'ConfirmExtratop',
               50: 'Move', 53: 'PosChange', 54: 'Set', 55: 'Swap', 56: 'FieldDisabled',
               60: 'Summoning', 61: 'Summoned', 62: 'SpSummoning', 63: 'SpSummoned',
               64: 'FlipSummoning', 65: 'FlipSummoned', 70: 'Chaining', 71: 'Chained',
               72: 'ChainSolving', 73: 'ChainSolved', 74: 'ChainEnd', 75: 'ChainNegated',
               76: 'ChainDisabled', 80: 'CardSelected', 81: 'RandomSelected', 83: 'BecomeTarget',
               90: 'Draw', 91: 'Damage', 92: 'Recover', 93: 'Equip', 94: 'LpUpdate',
               95: 'Unequip', 96: 'CardTarget', 97: 'CancelTarget', 100: 'PayLpCost',
               101: 'AddCounter', 102: 'RemoveCounter', 110: 'Attack', 111: 'Battle',
               112: 'AttackDisabled', 113: 'DamageStepStart', 114: 'DamageStepEnd',
               120: 'MissedEffect', 130: 'TossCoin', 131: 'TossDice', 160: 'CardHint',
               164: 'ShowHint', 165: 'PlayerHint'}
IGNORED = {3, 6, 7, 8, 10, 11, 12, 13, 14, 15, 16, 18, 19, 20, 21, 22,
           23, 24, 25, 26, 132, 140, 141, 142, 143, 144, 163}
RAW_CARD_KEYS = {'code', 'player', 'location', 'sequence', 'position', 'overlay_sequence',
                 'type', 'atk', 'def', 'base_atk', 'base_def', 'level', 'rank', 'attribute',
                 'race', 'lscale', 'rscale', 'link', 'link_marker', 'status', 'materials'}


class _Reader:
    def __init__(self, payload):
        self.payload = bytes(payload)
        self.pos = 0

    def take(self, size):
        if size < 0 or self.pos + size > len(self.payload):
            raise ValueError('truncated native memory frame')
        result = self.payload[self.pos:self.pos + size]
        self.pos += size
        return result

    def number(self, format):
        return struct.unpack('<' + format, self.take(struct.calcsize('<' + format)))[0]

    def byte(self):
        return self.number('B')

    def ref(self, *, position=True, short=False):
        result = {'player': self.byte(), 'location': self.byte(), 'sequence': self.byte()}
        if not short:
            value = self.byte()
            if result['location'] & 128:
                result['overlay_sequence'] = value
            elif position:
                result['position'] = value
        if result['location'] and result['player'] not in (0, 1):
            raise ValueError('invalid native controller')
        return result

    def card(self, *, short=False):
        code = self.number('I') & 0x7fffffff
        return {**self.ref(short=short), 'code': code}


def _empty_view():
    return {'events': [], 'history_tokens': 0, 'total_events': 0, 'unparsed_events': 0,
            'recent_decisions': [], 'pending_operation': None, 'resolving_effect': None,
            'chains': {}, 'solving_chain': 0, 'summoning': [], 'last_summoned': [],
            'battle': {'attacker': None, 'target': None, 'direct': False},
            'under_attack': [False, False], 'player_effects': [[], []],
            'live_cards': {}, 'invalid_zones': [], 'zone_counts': {}, 'seeded': False}


def _memory(data):
    memory = data.get('ai_memory')
    if not isinstance(memory, dict) or memory.get('version') != VERSION:
        memory = {'version': VERSION, 'history_budget_tokens': HISTORY_BUDGET_TOKENS,
                  'views': {'0': _empty_view(), '1': _empty_view()}}
        data['ai_memory'] = memory
    return memory


def _areas(data):
    zones = data.get('zones')
    if isinstance(zones, (list, tuple)) and len(zones) >= 2:
        return zones[:2]
    zones = [(player or {}).get('zones', {}) for player in data.get('players', [{}, {}])][:2]
    return zones + [{}] * (2 - len(zones))


def _area(ref):
    return f"{ref.get('player')}:{ref.get('location')}"


def _key(ref):
    return f"{ref.get('player')}:{ref.get('location')}:{ref.get('sequence', 0)}:{ref.get('overlay_sequence', 0)}"


def _raw(card):
    return {key: copy.deepcopy(value) for key, value in card.items() if key in RAW_CARD_KEYS}


def _visible(ref, viewer):
    location, player = ref.get('location', 0), ref.get('player')
    if not location or player not in (0, 1):
        return False
    if player == viewer or location & 128 or location == 16:
        return True
    return location not in (1, 2) and bool(ref.get('position', 0) & 5)


def _seed(view, data, viewer):
    if view['seeded']:
        return
    view['seeded'] = True
    for player, zones in enumerate(_areas(data)):
        for location, name in ZONES.items():
            if name in zones:
                view['zone_counts'][f'{player}:{location}'] = len(zones[name])
            if location == 1:
                continue  # Deck order is never a fallback source of knowledge.
            for card in zones.get(name, []):
                ref = {**card, 'player': player, 'location': location}
                if _visible(ref, viewer) and ref.get('code'):
                    view['live_cards'][_key(ref)] = _raw(ref)


def _refresh(view, data, viewer):
    """A submitted prompt is an authoritative boundary, unlike a native pump."""
    areas = _areas(data)
    refreshed = {f'{player}:{location}' for player, zones in enumerate(areas)
                 for location, name in ZONES.items() if name in zones}
    # Overlay identities derive from the newly queried host's material list.
    refreshed |= {f'{player}:{location | 128}' for player, zones in enumerate(areas)
                  for location, name in ZONES.items() if name in zones}
    view['live_cards'] = {key: value for key, value in view['live_cards'].items()
                          if _area(value) not in refreshed}
    view['invalid_zones'] = [area for area in view['invalid_zones'] if area not in refreshed]
    view['seeded'] = False
    _seed(view, data, viewer)


def _lookup(view, data, ref):
    known = view['live_cards'].get(_key(ref))
    if known is not None:
        return known
    if _area(ref) in view['invalid_zones'] or ref.get('location') == 1:
        return None
    player, location = ref.get('player'), ref.get('location', 0)
    areas = _areas(data)
    if player not in (0, 1) or player >= len(areas):
        return None
    if location & 128:
        host = _lookup(view, data, {**ref, 'location': location & 127})
        materials = (host or {}).get('materials', [])
        index = ref.get('overlay_sequence', 0)
        return {**ref, 'code': materials[index]} if 0 <= index < len(materials) else None
    return next((card for card in areas[player].get(ZONES.get(location), [])
                 if card.get('sequence') == ref.get('sequence')), None)


def _ref_view(ref, viewer):
    if ref is None:
        return None
    player = ref.get('player')
    result = {'player': player ^ viewer if player in (0, 1) else player,
              'location': location_name(ref.get('location', 0))}
    if ref.get('location') != 1 and 'sequence' in ref:
        result['sequence'] = ref['sequence']
    if 'position' in ref:
        result['position'] = POSITIONS.get(ref['position'], str(ref['position']))
    if 'overlay_sequence' in ref:
        result['overlay_sequence'] = ref['overlay_sequence']
    return result


def _catalog(catalog, code):
    try:
        card = catalog.card(code) if hasattr(catalog, 'card') else catalog.get(code, {})
        return card if isinstance(card, dict) else {}
    except (KeyError, ValueError, TypeError, AttributeError):
        return {}


def _effect(catalog, description):
    try:
        return ai_effect_text(catalog, description)
    except (KeyError, ValueError, TypeError, AttributeError):
        return str(description)


def _card(view, data, viewer, catalog, ref, code=0, *, revealed=False, fallback=True, full=False):
    if ref is None:
        return None
    actual = _lookup(view, data, ref) if fallback else None
    raw = {**(actual or {}), **ref}
    visible = revealed or _visible(raw, viewer)
    code = (int(code) & 0x7fffffff) or (int((actual or {}).get('code', 0)) if visible and fallback else 0)
    if not visible or not code:
        result = _ref_view(ref, viewer)
        if full:
            result['controller'] = result.pop('player')
        return {**result, 'hidden': True}
    if full:
        # The shared card adapter is used only after visibility has been decided.
        raw['code'] = code
        if hasattr(catalog, 'card'):
            result = card_view(raw, catalog, viewer, revealed=True)
        else:
            result = {**_ref_view(ref, viewer), 'id': code, 'name': _catalog(catalog, code).get('name', '')}
            result['controller'] = result.pop('player')
        if ref.get('location') == 1:
            result.pop('sequence', None)
        return copy.deepcopy(result)
    return {**_ref_view(ref, viewer), 'id': code, 'name': str(_catalog(catalog, code).get('name', ''))}


def _remember(view, ref, code, viewer, source=None):
    if ref.get('location') == 1 or not code or not _visible(ref, viewer):
        return
    card = {**(source or {}), **ref, 'code': code}
    view['live_cards'][_key(ref)] = _raw(card)


def _invalidate(view, areas):
    areas = {_area(ref) for ref in areas}
    view['invalid_zones'] = sorted(set(view['invalid_zones']) | areas)
    view['live_cards'] = {key: card for key, card in view['live_cards'].items() if _area(card) not in areas}


def _tracked(view):
    return [view['summoning'], view['last_summoned'],
            [card for card in (view['battle']['attacker'], view['battle']['target']) if card is not None]]


def _forget_shuffled(view, areas, *, facedown_only=False):
    affected = {_area(value) for value in areas}
    for cards in _tracked(view):
        for value in cards:
            if _area(value) not in affected or facedown_only and value.get('position', 0) & 5:
                continue
            for key in tuple(value):
                if key not in ('player', 'location', 'sequence', 'position', 'overlay_sequence'):
                    value.pop(key)
            value['code'] = 0


def _move(view, data, viewer, source, destination, code):
    old = _lookup(view, data, source)
    moving = {**(old or {}), 'code': code or (old or {}).get('code', 0), **destination}
    # Detaching/attaching can compact every material index on the host. The
    # old queried materials array must not identify a subsequent code-less GPS.
    overlay_areas = [value for value in (source, destination) if value.get('location', 0) & 128]
    if overlay_areas:
        _invalidate(view, overlay_areas)
    if _area(source) != _area(destination):
        for value, delta in ((source, -1), (destination, 1)):
            area = _area(value)
            count = view['zone_counts'].get(area)
            if count is not None:
                view['zone_counts'][area] = max(0, count + delta)
    entries = list(view['live_cards'].values())
    view['live_cards'] = {}
    for entry in entries:
        if _key(entry) == _key(source):
            continue
        entry = copy.deepcopy(entry)
        if _area(entry) == _area(source) and source['location'] in ORDERED and entry['sequence'] > source['sequence']:
            entry['sequence'] -= 1
        if _area(entry) == _area(destination) and destination['location'] in ORDERED and entry['sequence'] >= destination['sequence']:
            entry['sequence'] += 1
        view['live_cards'][_key(entry)] = entry
    view['invalid_zones'] = sorted(set(view['invalid_zones']) | {_area(source), _area(destination)})
    _remember(view, destination, moving.get('code', 0), viewer, moving)
    for cards in _tracked(view):
        for card in cards:
            if _key(card) == _key(source):
                card.update(destination)
            else:
                if _area(card) == _area(source) and source['location'] in ORDERED and card['sequence'] > source['sequence']:
                    card['sequence'] -= 1
                if _area(card) == _area(destination) and destination['location'] in ORDERED and card['sequence'] >= destination['sequence']:
                    card['sequence'] += 1


def _decode(kind, payload):
    if kind in IGNORED:
        return None
    r = _Reader(payload)
    if kind == 4:
        if not payload:
            return {}
        if len(payload) < 10:
            raise ValueError('truncated Start')
        r.take(2)
        return {'lp': [r.number('I'), r.number('I')]}
    if kind in (1, 37, 61, 63, 65, 74, 112, 113, 114):
        return {}
    if kind == 5:
        return {'winner': r.byte(), 'reason': r.byte()}
    if kind == 40:
        return {'player': r.byte()}
    if kind == 41:
        return {'phase_code': r.number('H')}
    if kind == 2:
        hint, player = r.byte(), r.byte()
        return {'player': player, 'hint_type': hint, 'value': r.number('i')}
    if kind == 165:
        return {'player': r.byte(), 'hint_type': r.byte(), 'value': r.number('i')}
    if kind in (30, 31, 42):
        player = r.byte()
        if kind == 31:
            r.byte()
        count = r.byte()
        return {'player': player, 'count': count, 'cards': [r.card(short=True) for _ in range(count)]}
    if kind in (32, 34, 35):
        return {'player': r.byte()}
    if kind in (33, 39, 90):
        player, count = r.byte(), r.byte()
        return {'player': player, 'count': count, 'codes': [r.number('I') & 0x7fffffff for _ in range(count)]}
    if kind == 36:
        location, count = r.byte(), r.byte()
        return {'location': location, 'count': count,
                'from': [r.ref(position=False) for _ in range(count)],
                'to': [r.ref(position=False) for _ in range(count)]}
    if kind == 38:
        return {'player': r.byte(), 'offset': r.byte(), 'code': r.number('I') & 0x7fffffff}
    if kind == 50:
        code = r.number('I') & 0x7fffffff
        return {'code': code, 'from': r.ref(), 'to': r.ref(), 'reason_flags': r.number('I')}
    if kind == 53:
        card = r.card()
        return {'card': card, 'position': r.byte()}
    if kind in (54, 60, 62, 64):
        return {'card': r.card()}
    if kind == 55:
        return {'cards': [r.card(), r.card()]}
    if kind == 56:
        return {'disabled_field': r.number('I')}
    if kind == 70:
        code = r.number('I') & 0x7fffffff
        source = r.ref(position=False)
        player = r.byte()
        location, sequence, effect, link = r.byte(), r.byte(), r.number('I'), r.byte()
        return {'card': {**source, 'code': code}, 'player': player,
                'activation_location': location, 'activation_sequence': sequence,
                'effect_id': effect, 'link': link}
    if kind in (71, 72, 73, 75, 76):
        return {'link': r.byte()}
    if kind in (80, 81, 83):
        player = r.byte() if kind != 83 else None
        count = r.byte()
        return {'player': player, 'cards': [r.ref(position=False) for _ in range(count)]}
    if kind in (91, 92, 94, 100):
        return {'player': r.byte(), 'value': r.number('I')}
    if kind in (93, 96, 97):
        return {'card': r.ref(position=False), 'target': r.ref(position=False)}
    if kind == 95:
        return {'card': r.ref(position=False)}
    if kind in (101, 102):
        counter = r.number('H')
        return {'counter_type': counter, 'card': r.ref(short=True), 'count': r.number('H')}
    if kind == 110:
        attacker, target = r.ref(position=False), r.ref(position=False)
        return {'attacker': attacker, 'target': target if target['location'] else None, 'direct': not target['location']}
    if kind == 111:
        records = []
        for _ in range(2):
            ref = r.ref()
            records.append({**ref, 'atk': r.number('i'), 'def': r.number('i'), 'destroyed': bool(r.byte())})
        return {'attacker': records[0], 'target': records[1] if records[1]['location'] else None,
                'direct': not records[1]['location']}
    if kind == 120:
        ref = r.ref(position=False)
        return {'card': {**ref, 'code': r.number('I') & 0x7fffffff}}
    if kind in (130, 131):
        player, count = r.byte(), r.byte()
        return {'player': player, 'results': [r.byte() for _ in range(count)]}
    if kind == 160:
        ref = r.ref(position=False)
        return {'card': ref, 'hint_type': r.byte(), 'value': r.number('i')}
    if kind == 164:
        size = r.number('H')
        return {'text': r.take(size).decode('utf-8', errors='replace')[:4096]}
    # The mac observer ignores native messages outside its memory/history
    # contract. A legitimate ReloadField/transport message is not a gap.
    return None


def _phase(data):
    return PHASES.get(data.get('phase_code'), str(data.get('phase', 'None')))


def _lp(data, player):
    values = data.get('lp', [])
    if player in (0, 1) and player < len(values):
        return values[player]
    players = data.get('players', [])
    return players[player].get('lp', 0) if player in (0, 1) and player < len(players) else 0


def _add(view, memory, kind, details, data, resolving_chain=0):
    view['total_events'] += 1
    entry = {'event_id': view['total_events'], 'turn': data.get('turn', 0),
             'phase': _phase(data), 'event': EVENT_NAMES.get(kind, f'Native{kind}')}
    if kind == 4:
        entry.update(turn=0, phase='None')
    elif kind == 40:
        entry.update(turn=data.get('turn', 0) + 1, phase='None')
    elif kind == 41:
        entry['phase'] = PHASES.get(details.get('phase_code'), str(details.get('phase_code')))
    if kind != 4 and resolving_chain:
        entry['resolving_chain'] = resolving_chain
    entry.update(details)
    if details.get('history_gap'):
        view['unparsed_events'] += 1
    size = count_tokens(json.dumps(entry, ensure_ascii=False, separators=(',', ':'))) + 1
    view['events'].append(entry)
    view['history_tokens'] += size
    budget = memory.get('history_budget_tokens', HISTORY_BUDGET_TOKENS)
    budget = min(HISTORY_BUDGET_TOKENS, max(1, budget if type(budget) is int else HISTORY_BUDGET_TOKENS))
    while view['events'] and view['history_tokens'] > budget:
        removed = view['events'].pop(0)
        view['history_tokens'] -= count_tokens(json.dumps(removed, ensure_ascii=False, separators=(',', ':'))) + 1


def _process(view, data, viewer, catalog, kind, raw):
    local = lambda player: player ^ viewer if player in (0, 1) else player
    card = lambda ref, code=0, **options: _card(view, data, viewer, catalog, ref, code, **options)
    ref = lambda value: _ref_view(value, viewer)
    details = {}
    if kind in (1, 5, 40, 41, 74):
        view['pending_operation'] = view['resolving_effect'] = None
        view['solving_chain'] = 0
    if kind in (54, 53, 61, 63, 65, 70, 110):
        view['pending_operation'] = None
    if kind in (1, 5, 40, 41):
        view['under_attack'] = [False, False]
    if kind in (40, 41):
        view['summoning'] = []; view['last_summoned'] = []
        view['battle'] = {'attacker': None, 'target': None, 'direct': False}
    if kind == 40:
        details = {'player': local(raw['player']), 'lp': [_lp(data, viewer), _lp(data, 1 ^ viewer)]}
    elif kind == 41:
        details = dict(raw)
    elif kind == 5:
        details = {'winner': local(raw['winner']), 'reason': raw['reason']}
    elif kind == 4:
        lp = raw.get('lp', [_lp(data, 0), _lp(data, 1)])
        details = {'lp': [lp[viewer], lp[1 ^ viewer]]}
    elif kind == 50:
        source, destination, code = raw['from'], raw['to'], raw['code']
        identity = card(source, code) if _visible({**(_lookup(view, data, source) or {}), **source}, viewer) else card(destination, code, fallback=False)
        reason_flags = raw['reason_flags']
        details = {'card': identity, 'from': ref(source), 'to': ref(destination),
                   'reason': '/'.join(name for bit, name in MOVE_REASONS if reason_flags & bit),
                   'reason_flags': reason_flags}
        _move(view, data, viewer, source, destination, code)
    elif kind == 53:
        before = raw['card']; after = {**before, 'position': raw['position']}
        details = {'card': card(before, before['code']) if _visible(before, viewer) else card(after, before['code']), 'from': ref(before), 'to': ref(after)}
        _move(view, data, viewer, before, after, before['code'])
    elif kind == 55:
        left, right = raw['cards']; left_to = {**right, 'code': left['code'], 'position': left.get('position', 0)}; right_to = {**left, 'code': right['code'], 'position': right.get('position', 0)}
        details = {'cards': [card(left, left['code']), card(right, right['code'])], 'from': [ref(left), ref(right)], 'to': [ref(left_to), ref(right_to)]}
        _invalidate(view, [left, right]); _remember(view, left_to, left['code'], viewer); _remember(view, right_to, right['code'], viewer)
        for cards in _tracked(view):
            for tracked in cards:
                if _key(tracked) == _key(left): tracked.update(left_to)
                elif _key(tracked) == _key(right): tracked.update(right_to)
    elif kind in (54, 60, 62, 64):
        value = raw['card']; details = {'card': card(value, value['code'])}
        _remember(view, value, value['code'], viewer)
        if kind != 54:
            view['last_summoned'] = []
            view['summoning'].append(_raw(value))
    elif kind in (61, 63, 65):
        cards = view['summoning']
        details = {'player': local(cards[-1]['player']) if cards else None, 'cards': [card(value, value.get('code', 0)) for value in cards]}
        view['last_summoned'] = copy.deepcopy(cards); view['summoning'] = []
    elif kind == 70:
        value, link = raw['card'], raw['link']; code = value['code']; base = _catalog(catalog, code)
        activation = _ref_view(value, viewer)
        entry = {'link': link, 'player': local(raw['player']), 'card_id': code,
                 'card_name': str(base.get('name', '')), 'card_text': str(base.get('desc', '')),
                 'effect_id': raw['effect_id'], 'effect': _effect(catalog, raw['effect_id']),
                 'activation_controller': local(value['player']),
                 'activation_location': activation['location'],
                 'activation_position': POSITIONS.get((_lookup(view, data, value) or {}).get('position', 0), '0'),
                 'negated': False}
        if value['location'] != 1: entry['activation_sequence'] = value['sequence']
        if 'overlay_sequence' in value: entry['activation_overlay_sequence'] = value['overlay_sequence']
        view['chains'][str(link)] = entry
        details = {'player': local(raw['player']), 'link': link, 'card': card(value, code, revealed=True), 'effect_id': raw['effect_id'], 'effect': entry['effect']}
    elif kind in (71, 72, 73, 75, 76):
        link = raw['link']; entry = view['chains'].get(str(link)); details = {'link': link}
        if entry: details.update({key: entry[key] for key in ('player', 'card_id', 'card_name', 'effect_id', 'effect')})
        if kind == 72:
            view['pending_operation'] = None; view['solving_chain'] = link
            view['resolving_effect'] = {**copy.deepcopy(entry), 'status': 'engine_resolving', 'source_location_semantics': 'snapshot_at_activation'} if entry else None
        elif kind == 73:
            if entry: entry['solved'] = True
            if view['solving_chain'] == link: view['solving_chain'] = 0; view['resolving_effect'] = None
        elif kind in (75, 76) and entry: entry['negated'] = True
    elif kind == 74:
        view['chains'] = {}; view['summoning'] = []
    elif kind in (80, 81, 83):
        details = {'cards': [card(value) for value in raw['cards']], 'link': view['solving_chain'] or len(view['chains'])}
        if raw['player'] is not None: details['player'] = local(raw['player'])
    elif kind in (30, 31, 42):
        visible = kind != 31 or raw['player'] == viewer
        details = {'player': local(raw['player']), 'count': raw['count'],
                   'cards': [card(value, value['code'], revealed=True, fallback=False) for value in raw['cards']] if visible else []}
        if not visible: details['private'] = True
    elif kind in (32, 33, 34, 35, 39):
        player = raw['player']; location = 2 if kind == 33 else 64 if kind == 39 else 1
        areas = [{'player': player, 'location': location}]
        if kind == 35: areas.append({'player': player, 'location': 16})
        preserved = [copy.deepcopy(value) for value in view['live_cards'].values()
                     if kind == 39 and _area(value) == f'{player}:64' and value.get('position', 0) & 5]
        _forget_shuffled(view, areas, facedown_only=kind == 39)
        _invalidate(view, areas); details = {'player': local(player)}
        for value in preserved:
            _remember(view, value, value['code'], viewer, value)
        if kind == 33:
            view['zone_counts'][f'{player}:2'] = raw['count']
            if player == viewer:
                for index, code in enumerate(raw['codes']):
                    _remember(view, {'player': player, 'location': 2, 'sequence': index,
                                     'position': 0}, code, viewer)
                for cards in _tracked(view):
                    for value in cards:
                        index = value.get('sequence', -1)
                        if _area(value) == f'{player}:2' and 0 <= index < raw['count']:
                            value['code'] = raw['codes'][index]
        elif kind == 35:
            deck, grave = f'{player}:1', f'{player}:16'
            counts = view['zone_counts']
            counts[deck], counts[grave] = counts.get(grave), counts.get(deck)
    elif kind == 36:
        _forget_shuffled(view, raw['from'] + raw['to'])
        _invalidate(view, raw['from'] + raw['to']); details = {'location': location_name(raw['location']), 'count': raw['count']}
    elif kind == 37:
        areas = [{'player': player, 'location': 1} for player in (0, 1)]
        _forget_shuffled(view, areas); _invalidate(view, areas)
    elif kind == 38:
        # A top-card update is not an explicit confirmation and must not reveal
        # the opponent's deck code, even when its high-bit position says face-up.
        details = {'player': local(raw['player']), 'offset': raw['offset']}
    elif kind == 90:
        player = raw['player']; details = {'player': local(player), 'count': raw['count']}
        if player == viewer:
            details['cards'] = [card({'player': player, 'location': 2}, code, fallback=False) for code in raw['codes']]
        # Hand insertion order can be reconstructed only from a trusted cache.
        area = f'{player}:2'
        next_sequence = view['zone_counts'].get(area)
        if next_sequence is None and area not in view['invalid_zones']:
            zones = _areas(data)[player] if player in (0, 1) else {}
            if 'hand' in zones:
                next_sequence = len(zones['hand'])
        if next_sequence is not None:
            view['zone_counts'][area] = next_sequence + raw['count']
            if player == viewer:
                for index, code in enumerate(raw['codes']):
                    _remember(view, {'player': player, 'location': 2, 'sequence': next_sequence + index,
                                     'position': 0}, code, viewer)
        view['invalid_zones'] = sorted(set(view['invalid_zones']) | {f'{player}:2'})
    elif kind in (91, 92, 94, 100):
        player, value = raw['player'], raw['value']; before = _lp(data, player)
        after = value if kind == 94 else before + value if kind == 92 else max(0, before - value)
        details = {'player': local(player), 'value': value, 'lp_before': before, 'lp_after': after}
    elif kind in (93, 96, 97):
        details = {'card': card(raw['card']), 'target': card(raw['target'])}
    elif kind in (95, 101, 102, 120):
        details = {key: value for key, value in raw.items() if key != 'card'}
        details['card'] = card(raw['card'], raw['card'].get('code', 0))
    elif kind in (110, 111):
        attacker = raw['attacker']; target = raw['target']
        details = {'attacker': card(attacker), 'target': card(target), 'direct': raw['direct']}
        if kind == 111:
            for key, value in (('attacker', attacker), ('target', target)):
                if value is not None:
                    details[key].update({name: value[name] for name in ('atk', 'def', 'destroyed')})
        view['battle'] = {'attacker': {**(_lookup(view, data, attacker) or {}), **attacker},
                          'target': {**(_lookup(view, data, target) or {}), **target} if target else None, 'direct': raw['direct']}
        view['under_attack'] = [False, False]
        if kind == 110 and attacker['player'] in (0, 1): view['under_attack'][local(1 ^ attacker['player'])] = True
    elif kind == 112:
        view['under_attack'] = [False, False]
    elif kind == 2:
        player, hint, value = raw['player'], raw['hint_type'], raw['value']
        public = hint in (1, 8, 9, 10, 11) or player == viewer
        details = {'player': local(player), 'hint_type': hint}
        if public:
            details['value'] = value
            if hint in (8, 10): details['card'] = card({'player': player, 'location': 0}, value, revealed=True, fallback=False)
            elif hint in (1, 2, 3, 4): details['text'] = _effect(catalog, value)
        else: details['private'] = True
        if hint == 1 and value == 24: view['under_attack'] = [False, False]
    elif kind == 165:
        player, hint, value = raw['player'], raw['hint_type'], raw['value']
        details = {'player': local(player), 'hint_type': hint, 'description': value, 'effect': _effect(catalog, value)}
        if player in (0, 1) and hint in (6, 7):
            effects = view['player_effects'][local(player)]
            if hint == 6 and value not in effects: effects.append(value)
            elif hint == 7 and value in effects: effects.remove(value)
    elif kind == 160:
        value = raw['card']; details = {'card': card(value), 'hint_type': raw['hint_type']}
        if not details['card'].get('hidden'): details.update(value=raw['value'], effect=_effect(catalog, raw['value']))
    elif kind in (130, 131):
        details = {'player': local(raw['player']), 'results': raw['results']}
    elif kind in (56, 164):
        details = dict(raw)
    elif raw.get('history_gap'):
        details = {'history_gap': True}
    return details


def observe(data, kind, payload, catalog):
    """Observe one immutable native payload before its normal handler; return memory.

    Truncated/invalid context frames mark a history gap without consuming the
    payload or throwing into the authoritative game engine. Other frames are
    ignored, just as by the mac observer.
    """
    memory = _memory(data)
    if kind == 4:
        memory['views'] = {'0': _empty_view(), '1': _empty_view()}
    try:
        decoded = _decode(kind, payload)
    except (ValueError, TypeError, IndexError, struct.error):
        decoded = {'history_gap': True}
    if decoded is None:
        return memory
    for viewer in (0, 1):
        view = memory['views'][str(viewer)]; _seed(view, data, viewer)
        resolving_chain = view['solving_chain']
        try:
            details = {'history_gap': True} if decoded.get('history_gap') else _process(view, data, viewer, catalog, kind, decoded)
        except Exception:
            # Derived metadata must never interrupt a legal core frame. Treat
            # its identities as untrusted until the next authoritative prompt.
            details = {'history_gap': True}
        if details.get('history_gap'):
            view['pending_operation'] = view['resolving_effect'] = None
            view['solving_chain'] = 0
            view['live_cards'] = {}; view['zone_counts'] = {}
            view['invalid_zones'] = [f'{player}:{location}' for player in (0, 1)
                                      for location in (*ZONES, 128, 132, 136)]
        _add(view, memory, kind, details, data, resolving_chain)
    return memory


def _prompt_value(prompt, name, default=None):
    return prompt.get(name, default) if isinstance(prompt, dict) else getattr(prompt, name, default)


def _actor(data, prompt):
    player = _prompt_value(prompt, 'player')
    if type(player) is int and player in (0, 1):
        return player
    for index, entry in enumerate(data.get('players', [])):
        if player is not None and player == entry.get('id'):
            return index
    controller = _prompt_value(prompt, 'controller')
    matches = [index for index, entry in enumerate(data.get('players', [])) if controller is not None and controller in (entry.get('id'), entry.get('controller'))]
    return matches[0] if len(matches) == 1 else None


def _restore_text(value, texts):
    if isinstance(value, dict):
        code = value.get('id', value.get('card_id'))
        if str(code) in texts and 'text' not in value and 'card_text' not in value:
            value['text'] = texts[str(code)]
        for child in list(value.values()): _restore_text(child, texts)
    elif isinstance(value, list):
        for child in value: _restore_text(child, texts)


def _scrub_deck_order(value):
    if isinstance(value, dict):
        if value.get('location') in (1, 'Deck'):
            value.pop('sequence', None)
        if value.get('activation_location') in (1, 'Deck'):
            value.pop('activation_sequence', None)
        for child in list(value.values()):
            _scrub_deck_order(child)
    elif isinstance(value, list):
        for child in value:
            _scrub_deck_order(child)


def _private_zones(data, viewer):
    areas = copy.deepcopy(_areas(data))
    for player, zones in enumerate(areas):
        for location, name in ZONES.items():
            for card in zones.get(name, []):
                if not _visible({**card, 'player': player, 'location': location}, viewer):
                    for key in tuple(card):
                        if key not in ('player', 'location', 'sequence', 'position'):
                            card.pop(key)
                    card['code'] = 0
    return areas


def record_decision(data, prompt, action_ids, catalog):
    """Record an already validated submission; keep it private to its actor.

    Native response bytes are excluded. Costs/targets/material choices preserve
    the preceding tentative operation until a native execution frame confirms it.
    """
    actor = _actor(data, prompt)
    actions = _prompt_value(prompt, 'actions', [])
    if actor not in (0, 1) or not isinstance(action_ids, (list, tuple)):
        return None
    by_id = {str(action.get('id')): action for action in actions}
    ids = [str(value) for value in action_ids]
    if any(value not in by_id for value in ids):
        return None
    kind = _prompt_value(prompt, 'kind', 0)
    meta = copy.deepcopy(_prompt_value(prompt, 'meta', {}) or {})
    memory = _memory(data)
    for viewer in (0, 1):
        _refresh(memory['views'][str(viewer)], data, viewer)
    view = memory['views'][str(actor)]
    public = {key: copy.deepcopy(_prompt_value(prompt, key)) for key in ('id', 'kind', 'title', 'min', 'max', 'cancelable') if _prompt_value(prompt, key) is not None}
    public['actions'] = []
    for action in actions:
        item = {key: copy.deepcopy(value) for key, value in action.items() if not key.startswith('_') and key != 'card'}
        if action.get('card'):
            value = action['card']; code = int(value.get('code', 0)) & 0x7fffffff
            explicit = kind in (21, 25) or kind in (12, 16) and action.get('kind') in ('yes', 'no', 'activate')
            visible = _visible({**(_lookup(view, data, value) or {}), **value}, actor) or explicit or value.get('player') == actor
            if visible:
                item['card'] = {**copy.deepcopy(value), 'code': code}
            else:
                item['card'] = {key: value[key] for key in ('player', 'location', 'sequence') if key in value}
                item['card']['code'] = 0
                item['label'] = '选择未知卡片'; item.pop('description', None)
        if '_effect_id' in action: item['effect_id'] = action['_effect_id']
        public['actions'].append(item)
    for name in ('ordered', 'allow_duplicates', 'finishable', 'tribute_min', 'target', 'exact', 'mandatory'):
        value = _prompt_value(prompt, name)
        if value is not None: public[name] = copy.deepcopy(value)
    native = SimpleNamespace(player=actor, kind=kind, meta=meta, actions=actions)
    # Support minimal native/dict prompts as well as the complete protocol Prompt.
    if kind == 12:
        meta.setdefault('effect_description', meta.get('ai_description', 0))
    elif kind == 26:
        for name, fallback in (('overall_min', 0), ('overall_max', 0), ('finish', False), ('cancel', False)):
            meta.setdefault(name, _prompt_value(prompt, name, fallback))
    elif kind == 22:
        meta.setdefault('counter', _prompt_value(prompt, 'counter_type', 0)); meta.setdefault('quantity', _prompt_value(prompt, 'min', 0))
    elif kind == 23:
        meta.setdefault('mandatory', []); meta.setdefault('target', _prompt_value(prompt, 'target', 0)); meta.setdefault('exact', bool(_prompt_value(prompt, 'exact', True)))
        for card in meta['mandatory']:
            if not _visible({**(_lookup(view, data, card) or {}), **card}, actor):
                card['code'] = 0
        public.setdefault('target', meta['target']); public.setdefault('exact', meta['exact'])
    context_data = {**data, 'zones': _private_zones(data, actor)}
    enriched = prompt_context(context_data, native, public, catalog, actor)
    from .ai_decision import KINDS, prepare_decision
    if kind == 132:
        constraints = {}; selected = [{'action': str(by_id[value].get('label', value))} for value in ids]; answer = {'action_ids': ids}; kind_name = KINDS[kind]
    else:
        contract = prepare_decision({'prompt': enriched, 'mac_state': {}, 'turn': data.get('turn'), 'phase': _phase(data)})
        constraints = copy.deepcopy(contract['input']['prompt']); choices = constraints.pop('choices', [])
        _restore_text(choices, contract['input'].get('card_texts', {}))
        _restore_text(constraints, contract['input'].get('card_texts', {}))
        _scrub_deck_order(choices); _scrub_deck_order(constraints)
        mapping = {str(value): index for index, value in enumerate(contract['action_ids'])}
        indexes = [mapping[value] for value in ids if value in mapping]
        if contract['output_key'] == 'amounts':
            amounts = [indexes.count(index) for index in range(len(choices))]
            answer = {'amounts': amounts}; selected = [{**copy.deepcopy(choice), 'selected_amount': amounts[index]} for index, choice in enumerate(choices)]
        elif contract['output_key'] == 'selected':
            answer = {'selected': indexes}; selected = [copy.deepcopy(choices[index]) for index in indexes]
        else:
            answer = {'choice': indexes[0]} if len(indexes) == 1 else {'action_ids': ids}
            selected = [copy.deepcopy(choices[index]) for index in indexes]
        kind_name = contract['input']['kind']
    entry = {'kind': kind_name, 'native_kind': kind, 'action': kind_name, 'turn': data.get('turn', 0), 'phase': _phase(data),
             'status': 'submitted_selection', 'selected_choices': selected, 'constraints': constraints, 'answer': answer}
    view['recent_decisions'].append(copy.deepcopy(entry)); view['recent_decisions'] = view['recent_decisions'][-RECENT_DECISIONS:]
    if kind in (10, 11, 12, 16): view['pending_operation'] = None
    if kind == 12 and constraints.get('operation') == 'confirm_effect_offer':
        return copy.deepcopy(entry)
    if len(selected) == 1 and 'choice' in answer:
        source = selected[0]; operation = source.get('operation')
        if kind == 12 and constraints.get('operation') == 'activate': operation = 'activate' if source.get('answer') else None
        if operation in OPERATIONS:
            view['pending_operation'] = {'operation': operation, 'kind': kind_name, 'turn': data.get('turn', 0), 'phase': _phase(data),
                                         'status': 'submitted_selection', 'source_location_semantics': 'snapshot_at_selection',
                                         'source_choice': copy.deepcopy(source), 'source_details': copy.deepcopy(constraints)}
        elif operation: view['pending_operation'] = None
    return copy.deepcopy(entry)


def _snapshot_card(view, data, viewer, catalog, value):
    if value is None:
        return None
    # At a decision boundary the core's zones are authoritative again. Do not
    # borrow statistics from a replacement card which occupies the same GPS.
    actual = None
    player, location = value.get('player'), value.get('location', 0)
    areas = _areas(data)
    if player in (0, 1) and player < len(areas) and not location & 128:
        actual = next((card for card in areas[player].get(ZONES.get(location), []) if card.get('sequence') == value.get('sequence') and card.get('code') == value.get('code')), None)
    ref = {**value, **(actual or {})}
    return _card(view, data, viewer, catalog, ref, ref.get('code', 0), fallback=False, full=True)


def snapshot_memory(data, viewer_side, catalog):
    """Return an independent JSON-safe mac memory view with this player as zero."""
    if type(viewer_side) is not int or viewer_side not in (0, 1):
        raise ValueError('AI memory viewer_side must be 0 or 1')
    memory = data.get('ai_memory')
    view = memory.get('views', {}).get(str(viewer_side)) if isinstance(memory, dict) and memory.get('version') == VERSION else None
    if not isinstance(view, dict): view = _empty_view()
    chains = sorted(view['chains'].values(), key=lambda entry: entry['link'])
    fields = [{'under_attack': bool(view['under_attack'][player]), 'battle_monster': None,
               'player_effects': [_effect(catalog, value) for value in sorted(view['player_effects'][player])]} for player in (0, 1)]
    for value in (view['battle']['attacker'], view['battle']['target']):
        if value is not None and value.get('player') in (0, 1):
            fields[value['player'] ^ viewer_side]['battle_monster'] = _snapshot_card(view, data, viewer_side, catalog, value)
    total, retained = view['total_events'], len(view['events'])
    result = {'recent_decisions': view['recent_decisions'],
              'decision_context': {'pending_operation': view['pending_operation'], 'resolving_effect': view['resolving_effect']},
              'duel_history': {'perspective': 0, 'order': 'oldest_first', 'complete': total == retained and view['unparsed_events'] == 0,
                               'omitted_events': total - retained, 'unparsed_events': view['unparsed_events'], 'events': view['events']},
              'summoning_cards': [_snapshot_card(view, data, viewer_side, catalog, value) for value in view['summoning']],
              'last_summoned_cards': [_snapshot_card(view, data, viewer_side, catalog, value) for value in view['last_summoned']],
              'chain_effects': chains, 'chain_resolution_order': [entry['link'] for entry in reversed(chains)],
              'chain_resolution_order_scope': 'full_announced_chain_not_remaining_links', 'solving_chain': view['solving_chain'],
              'players': fields, 'battle': {'direct': view['battle']['direct']},
              'player_effects': [field['player_effects'] for field in fields]}
    return copy.deepcopy(result)
