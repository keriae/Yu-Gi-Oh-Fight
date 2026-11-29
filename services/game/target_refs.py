"""Track desktop cardsBeTarget by public positions, never by card identity.

Native MOVE supplies an object's old/new GPS. Ordered ordinary zones compact
after removal and insert before the destination sequence. Overlay GPS also
needs a material index, so a three-field reference cannot safely represent it.
"""

LOCATIONS = {'deck': 1, 'hand': 2, 'monster': 4, 'spell': 8,
             'grave': 16, 'banished': 32, 'extra': 64}
ORDERED = frozenset((1, 2, 16, 32, 64))


def _normal(ref):
    if not isinstance(ref, dict):
        return None
    player, location, sequence = (ref.get(key) for key in ('player', 'location', 'sequence'))
    if any(type(value) is not int for value in (player, location, sequence)):
        return None
    if player not in (0, 1) or location not in LOCATIONS.values() or not 0 <= sequence <= 255:
        return None
    if location == 4 and sequence > 6 or location == 8 and sequence > 7:
        return None
    return {'player': player, 'location': location, 'sequence': sequence}


def _wire(payload, offset):
    # Keep location's overlay bit. Masking it would alias a material to its host.
    return _normal({'player': payload[offset], 'location': payload[offset + 1],
                    'sequence': payload[offset + 2]})


def _key(ref):
    return ref['player'], ref['location'], ref['sequence']


def _zone(ref):
    return ref['player'], ref['location']


def _unique(refs):
    result, seen = [], set()
    if not isinstance(refs, (list, tuple)):
        return result
    for value in refs:
        ref = _normal(value)
        if ref is not None and _key(ref) not in seen:
            seen.add(_key(ref)); result.append(ref)
    return result


def _clear(refs, areas):
    refs[:] = [ref for ref in refs if _zone(ref) not in areas]


def set_target_zone_count(counts, player, location, cards):
    """Only complete, continuous query rows are credible ordered-zone counts."""
    key = player, location
    if player not in (0, 1) or location not in LOCATIONS.values():
        return
    if location in ORDERED and sorted(card.get('sequence', -1) for card in cards) != list(range(len(cards))):
        counts.pop(key, None)
    else:
        counts[key] = len(cards)


def target_zone_counts(zones):
    counts = {}
    for player, areas in enumerate(zones):
        for name, location in LOCATIONS.items():
            if name in areas:
                set_target_zone_count(counts, player, location, areas[name])
    return counts


def target_refs_snapshot(refs, zones):
    """Output only GPS references still occupied in the actual final field."""
    occupied = set()
    for player, areas in enumerate(zones):
        for name, location in LOCATIONS.items():
            for card in areas.get(name, ()):
                ref = _normal({'player': card.get('player',player), 'location': card.get('location',location),
                               'sequence': card.get('sequence')})
                if ref is not None and _zone(ref) == (player,location):
                    occupied.add(_key(ref))
    return [ref for ref in _unique(refs) if _key(ref) in occupied]


def _move(refs, counts, source, destination):
    moving = source is not None and any(_key(ref) == _key(source) for ref in refs)
    refs[:] = [ref for ref in refs if source is None or _key(ref) != _key(source)]
    if source is not None:
        area = _zone(source)
        if source['location'] in ORDERED:
            for ref in refs:
                if _zone(ref) == area and ref['sequence'] > source['sequence']:
                    ref['sequence'] -= 1
        if area in counts:
            count = counts[area]
            if count <= 0 or source['location'] in ORDERED and source['sequence'] >= count:
                counts.pop(area, None)
            else:
                counts[area] -= 1
    if destination is not None:
        area = _zone(destination)
        if destination['location'] in ORDERED:
            for ref in refs:
                if _zone(ref) == area and ref['sequence'] >= destination['sequence']:
                    ref['sequence'] += 1
        if area in counts:
            if destination['location'] in ORDERED and destination['sequence'] > counts[area]:
                counts.pop(area, None)
            else:
                counts[area] += 1
        if moving:
            refs.append(dict(destination))


def update_target_refs(kind, payload, refs, counts):
    """Apply native wire order to a persistent GPS list and private zone counts.

    Shuffles intentionally discard affected bindings. No card code, name,
    visibility, or database metadata can establish a binding after a shuffle.
    """
    refs[:] = _unique(refs)
    if kind in (4, 74, 162):
        refs.clear()
        if kind != 74:
            counts.clear()
    elif kind in (81, 83):
        start, count = (2, payload[1]) if kind == 81 else (1, payload[0])
        refs.extend(ref for index in range(count) if (ref := _wire(payload, start + index * 4)) is not None)
    elif kind == 50:
        _move(refs, counts, _wire(payload, 4), _wire(payload, 8))
    elif kind == 55:
        source, destination = _wire(payload, 4), _wire(payload, 12)
        if source is not None and destination is not None and source['location'] in (4, 8) and destination['location'] in (4, 8):
            first, second = _key(source), _key(destination)
            refs[:] = [dict(destination) if _key(ref) == first else dict(source) if _key(ref) == second else ref for ref in refs]
        else:
            areas = {(payload[offset], payload[offset + 1] & 0x7f) for offset in (4, 12)}
            _clear(refs, areas)
    elif kind in (32, 33, 34, 39):
        _clear(refs, {(payload[0], {32: 1, 33: 2, 34: 1, 39: 64}[kind])})
    elif kind == 35:
        areas = {(payload[0], location) for location in (1, 16, 64)}
        _clear(refs, areas)
        for area in areas:
            counts.pop(area, None)
    elif kind == 36:
        # Even a supplied destination can be hidden by native location=0.
        # Clear the participating zones instead of retaining a hidden mapping.
        count = payload[1]
        areas = {(payload[offset], payload[offset + 1] & 0x7f)
                 for offset in range(2, 2 + count * 8, 4)
                 if payload[offset] in (0, 1) and payload[offset + 1] & 0x7f in LOCATIONS.values()}
        if not areas:
            areas = {(player, payload[0] & 0x7f) for player in (0, 1)}
        _clear(refs, areas)
    elif kind == 37:
        _clear(refs, {(0, 1), (1, 1)})
    elif kind == 161:
        player = payload[0]
        _clear(refs, {(player, location) for location in (1, 2, 64)})
        for location, count in ((1, payload[1]), (64, payload[2]), (2, payload[4])):
            counts[player, location] = count
    elif kind == 90:
        player, count = payload[0], payload[1]
        deck, hand = counts.get((player, 1)), counts.get((player, 2))
        credible = type(deck) is int and deck >= count and type(hand) is int and hand >= 0
        credible = credible and all(ref['sequence'] < deck for ref in refs if _zone(ref) == (player, 1))
        if credible:
            for ref in refs:
                if _zone(ref) == (player, 1) and ref['sequence'] >= deck - count:
                    ref.update(location=2, sequence=hand + deck - 1 - ref['sequence'])
        else:
            _clear(refs, {(player, 1)})
        if type(deck) is int and deck >= count:
            counts[player, 1] = deck - count
        else:
            counts.pop((player, 1), None)
        if type(hand) is int and hand >= 0:
            counts[player, 2] = hand + count
        else:
            counts.pop((player, 2), None)
    refs[:] = _unique(refs)
