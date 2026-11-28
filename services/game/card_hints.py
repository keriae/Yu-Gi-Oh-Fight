"""Keep MDPro3's per-card string tails on exact native instances.

CARD_HINT is separate from PLAYER_HINT. The native query ABI carries neither
these records nor their lifetime, so replay the same wire resets and GPS moves
as GameCard.RefreshData/EraseData rather than guessing from a card code.
"""
from __future__ import annotations

import copy
import struct

from .presentation import _chain_reference, update_chain_positions
from .target_refs import target_zone_counts

LOCATIONS = {1: 'deck', 2: 'hand', 4: 'monster', 8: 'spell',
             16: 'grave', 32: 'banished', 64: 'extra'}


def _key(ref):
    location = ref.get('location')
    return (ref.get('player'), location, ref.get('sequence'),
            ref.get('material_index', ref.get('value')) if type(location) is int and location & 128 else None)


def _valid(ref):
    player, location, sequence, index = _key(ref)
    return (all(type(value) is int for value in (player,location,sequence))
            and player in (0, 1) and location & 127 in LOCATIONS and 0 <= sequence <= 255
            and (not location & 128 or type(index) is int and 0 <= index <= 255))


def _actual(zones, ref):
    player, location, sequence, _ = _key(ref)
    if player not in (0, 1) or player >= len(zones):
        return None
    return next((card for card in zones[player].get(LOCATIONS.get(location & 127), ())
                 if card.get('sequence') == sequence), None)


def card_hint_instances(zones, catalog):
    """Seed exact object types once from the field preceding a native pump."""
    instances = []
    for player, areas in enumerate(zones):
        for location, name in LOCATIONS.items():
            for card in areas.get(name, ()):
                at = {'player': player, 'location': location, 'sequence': card['sequence']}
                instances.append({'at': at, 'card': {'type': card.get('type', 0)},
                                  '_current_position': card.get('position', 0)})
                for index, code in enumerate(card.get('materials', ())):
                    instances.append({'at': {**at, 'location': location | 128, 'material_index': index},
                                      'card': {'type': catalog.card(code).get('type', 0)},
                                      '_current_position': index})
    return instances


def _instance_zones(instances):
    result = [{name: [] for name in LOCATIONS.values()} for _ in (0, 1)]
    for item in instances:
        at = item['at']
        if at['location'] in LOCATIONS:
            result[at['player']][LOCATIONS[at['location']]].append(
                {**at, **item['card'], 'position': item.get('_current_position', 0)})
    return result


def _update_instances(kind, payload, instances, catalog, zones):
    if kind in (4, 162):
        instances.clear()
    elif kind in (35, 50, 55, 90, 36):
        if kind in (50, 55):
            for offset, code_offset in (((4, 0), (12, 8)) if kind == 55 else ((4, 0),)):
                source = _chain_reference(payload, offset)
                code = struct.unpack_from('<I', payload, code_offset)[0] & 0x7fffffff
                if code:
                    for item in instances:
                        if _key(item['at']) == _key(source):
                            item['card'] = {'type': catalog.card(code).get('type', 0)}
        update_chain_positions(kind,payload,instances,zone_counts=target_zone_counts(zones),card_states=zones)
        instances[:] = [item for item in instances if _valid(item['at']) and not item.get('_identity_unbound')]
        if kind == 50:
            destination = _chain_reference(payload, 8)
            code = struct.unpack_from('<I', payload)[0] & 0x7fffffff
            if _valid(destination) and not any(_key(item['at']) == _key(destination) for item in instances):
                instances.append({'at': destination, 'card': {'type': catalog.card(code).get('type', 0)},
                                  '_current_position': payload[11]})
    elif kind in (53, 64):
        at = _chain_reference(payload,4)
        for item in instances:
            if _key(item['at']) == _key(at):
                item['_current_position'] = payload[8] if kind == 53 else 1
    elif kind in (33, 39):
        player, count = payload[0], payload[1]
        location = 2 if kind == 33 else 64
        previous = {item['at']['sequence']: item.get('_current_position', 0) for item in instances
                    if (item['at']['player'],item['at']['location']) == (player,location)}
        instances[:] = [item for item in instances if (item['at']['player'],item['at']['location']) != (player,location)]
        for index in range(count):
            code = struct.unpack_from('<I',payload,2+index*4)[0] & 0x7fffffff
            instances.append({'at':{'player':player,'location':location,'sequence':index},
                              'card':{'type':catalog.card(code).get('type',0)},
                              '_current_position':previous.get(index,8 if location == 64 else 10)})
    elif kind in (32, 34, 161):
        locations = (1, 2, 64) if kind == 161 else (1,)
        instances[:] = [item for item in instances if not (
            item['at']['player'] == payload[0] and item['at']['location'] in locations)]


def _text(catalog, hint_type, value):
    if hint_type in (1, 5):
        return '数字记录：' + str(value)
    if hint_type == 2:
        return '卡片记录：' + catalog.card(value & 0x7fffffff)['name']
    if hint_type == 3:
        names = [catalog.effect(1020 + index) for index in range(26) if abs(value) & 1 << index]
        return '种族记录：' + ('/'.join(names) + '族' if names else '未知')
    if hint_type == 4:
        return '属性记录：' + '/'.join(catalog.effect(1010 + index) for index in range(7) if value & 1 << index)
    return catalog.effect(value)


def update_card_hints(kind, payload, records, catalog, *, zones=(), zone_counts=None, instances=None):
    """Apply one wire message, preserving full overlay GPS and duplicate tails."""
    types = {_key(item['at']): item['card']['type'] for item in instances} if instances is not None else {}
    if instances is not None:
        # The logical field follows earlier messages in this pump. A core
        # query still describes the preceding prompt (or the step's final
        # state) and cannot identify a just-moved card by its new GPS.
        zones = _instance_zones(instances)
        _update_instances(kind,payload,instances,catalog,zones)
    if kind in (4, 162):
        records.clear()
        return
    if kind == 160:
        at = _chain_reference(payload, 0)
        hint_type, value = payload[4], struct.unpack_from('<i', payload, 5)[0]
        if not _valid(at) or hint_type not in range(1, 8):
            return
        record = next((item for item in records if _key(item['at']) == _key(at)), None)
        text = _text(catalog, hint_type, value)
        if record is None:
            if hint_type == 7 or not text.strip():
                return
            record = {'at': at, 'hints': [], '_current_position': payload[3]}
            actual = _actual(zones, at) if instances is None else None
            if _key(at) in types:
                record['card'] = {'type': types[_key(at)]}
            elif actual is not None and not at['location'] & 128:
                record['card'] = {'type': actual.get('type', 0)}
            records.append(record)
        hints = record['hints']
        if hint_type == 7:
            # MultiStringMaster.Remove decrements one matching string, even
            # when two CLIENT_HINT effects have the same description.
            existing = next((item for item in reversed(hints) if text and text in item['text']), None)
            if existing:
                if existing.get('count', 1) > 1:
                    existing['count'] -= 1
                else:
                    hints.remove(existing)
        else:
            category = {1: '数字记录：', 5: '数字记录：', 2: '卡片记录：',
                        3: '种族记录：', 4: '属性记录：'}.get(hint_type)
            if category:
                existing = next((item for item in reversed(hints) if category in item['text']), None)
                if existing:
                    if existing.get('count', 1) > 1:
                        existing['count'] -= 1
                    else:
                        hints.remove(existing)
            existing = next((item for item in hints if item['text'] == text), None)
            if existing:
                existing['count'] = existing.get('count', 1) + 1
            elif text.strip():
                hints.append({'type': hint_type, 'value': value, 'text': text})
        records[:] = [item for item in records if item['hints']]
        return

    if kind in (32, 33, 34, 39, 161):
        player = payload[0]
        locations = (1, 2, 64) if kind == 161 else ({32: 1, 33: 2, 34: 1, 39: 64}[kind],)
        records[:] = [item for item in records if not (item['at']['player'] == player
                       and item['at']['location'] in locations
                       and not (kind == 39 and item.get('_current_position', 0) & 5))]
        return
    if kind == 36:
        sources = [_chain_reference(payload, 2 + index * 4) for index in range(payload[1])]
        destinations = [_chain_reference(payload, 2 + payload[1] * 4 + index * 4)
                        for index in range(payload[1])]
        kept = []
        for item in records:
            at = item['at']
            if any(_key(at) == _key(source) for source in sources):
                continue
            # EraseData is invoked on the host, not on its material objects.
            # A disclosed host destination preserves those children's records;
            # an opaque destination cannot safely bind them to a later query.
            for source, destination in zip(sources, destinations):
                if (at['location'] & 128 and at['player'] == source['player']
                        and at['location'] & 127 == source['location'] and at['sequence'] == source['sequence']):
                    if not destination['location']:
                        item = None
                    else:
                        item['at'] = {**at, 'player': destination['player'],
                                      'location': destination['location'] | 128,
                                      'sequence': destination['sequence']}
                    break
            if item is not None:
                kept.append(item)
        records[:] = kept
        return
    if kind in (53, 64):
        source = _chain_reference(payload, 4)
        if kind == 64 or payload[8] & 10:
            records[:] = [item for item in records if _key(item['at']) != _key(source)]
        else:
            for item in records:
                if _key(item['at']) == _key(source):
                    item['_current_position'] = payload[8]
        return
    if kind not in (35, 50, 55, 90):
        return
    if kind == 90:
        player, count = payload[0], payload[1]
        deck = (zone_counts or {}).get((player, 1))
        # Draw also invokes MoveAsync from Deck to Hand and resets that
        # object's tails. Existing hand objects retain theirs.
        records[:] = [item for item in records if not (
            item['at']['player'] == player and item['at']['location'] == 1
            and (type(deck) is not int or item['at']['sequence'] >= deck - count))]
        return
    # Hydrate only the type used by SwapGraveDeck's extra-card partition. Card
    # identity and statistics never establish a new instance after a shuffle.
    for item in records:
        actual = _actual(zones, item['at']) if instances is None else None
        if 'card' not in item and _key(item['at']) in types:
            item['card'] = {'type': types[_key(item['at'])]}
        elif 'card' not in item and actual is not None and not item['at']['location'] & 128:
            item['card'] = {'type': actual.get('type', 0)}
    if kind in (50, 55):
        source = _chain_reference(payload, 4)
        destination = _chain_reference(payload, 8 if kind == 50 else 12)
        moving = [(source, destination, payload[11] if kind == 50 else payload[7])]
        if kind == 55:
            moving.append((destination, source, payload[15]))
        for offset, code_offset in (((4, 0), (12, 8)) if kind == 55 else ((4, 0),)):
            old = _chain_reference(payload,offset)
            code = struct.unpack_from('<I',payload,code_offset)[0] & 0x7fffffff
            if code:
                for item in records:
                    if _key(item['at']) == _key(old):
                        item['card'] = {'type':catalog.card(code).get('type',0)}
        # GameCard.MoveAsync clears tails on a location change or a facedown
        # destination. Other objects merely reindexed by ArrangeCards keep them.
        records[:] = [item for item in records if not any(
            _key(item['at']) == _key(old) and (old['location'] != new['location'] or position & 10)
            for old, new, position in moving)]
    update_chain_positions(kind, payload, records, zone_counts=zone_counts, card_states=zones)
    records[:] = [item for item in records if _valid(item['at'])]


def card_hints_snapshot(records, card):
    if not _valid(card):
        return []
    record = next((item for item in records if _key(item['at']) == _key(card)), None)
    result = []
    for hint in record['hints'] if record else ():
        entry = copy.deepcopy(hint)
        count = entry.get('count', 1)
        if count > 1:
            entry['text'] += '*' + str(count)
        result.append(entry)
    return result


def annotate_card_hints(records, card):
    """Decorate a copied query row without changing its numeric materials ABI."""
    card.pop('card_hints', None)
    card.pop('material_hints', None)
    if not _valid(card):
        return card
    hints = card_hints_snapshot(records, card)
    if hints:
        card['card_hints'] = hints
    materials = []
    for index, _ in enumerate(card.get('materials', ())):
        hints = card_hints_snapshot(records, {**card, 'location': card['location'] | 128,
                                             'material_index': index})
        if hints:
            materials.append({'index': index, 'card_hints': hints})
    if materials:
        card['material_hints'] = materials
    return card
