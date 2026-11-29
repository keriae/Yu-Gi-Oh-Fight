"""Decode public desktop OCG presentation without publishing private codes."""
import struct
import copy

from .target_refs import ORDERED


def update_board_flags(kind, payload, board):
    """Keep native field locks and Convulsion of Nature's deck orientation.

    FIELD_DISABLED uses absolute native sides, irrespective of who is viewing
    the scene. REVERSE_DECK toggles both decks, rather than changing their
    native position bits (the legacy query still reports a face-down deck).
    """
    if kind in (4, 162):
        board.pop('disabled_fields', None)
        board.pop('deck_reversed', None)
    elif kind == 56:
        mask = struct.unpack('<I', payload)[0]
        if mask:
            board['disabled_fields'] = mask
        else:
            board.pop('disabled_fields', None)
    elif kind == 37:
        if board.get('deck_reversed'):
            board.pop('deck_reversed', None)
        else:
            board['deck_reversed'] = True


def update_grave_inspection(kind, payload, blocked):
    """Track MDPro3's viewer-specific prohibition on opening grave lists.

    This is CardList.Show's cantCheckGrave flag, not a loss of public card
    knowledge: pile tops, native history and the AI's field remain available.
    """
    before = list(blocked)
    if kind in (4, 5, 162):
        blocked[:] = [False, False]
    elif kind == 165 and len(payload) == 6:
        player, hint_type, description = struct.unpack('<BBi', payload)
        if player in (0, 1) and description == 38723936 and hint_type in (6, 7):
            blocked[player] = hint_type == 6
    return before != blocked


def update_attached_effects(kind, payload, effects):
    """Track only the native, public PLAYER_HINT attached-effect messages.

    CARD_HINT (160) describes an individual card and is deliberately excluded.
    Values below 10000 and signed negative values are ordinary player statuses.
    Internal ownership uses absolute native sides; snapshots map it to the viewer.
    """
    if kind != 165 or len(payload) != 6:
        return False
    player, hint_type, description = struct.unpack('<BBi', payload)
    if player not in (0, 1) or hint_type not in (6, 7) or description < 10000:
        return False
    code, bit = description >> 4, 1 << player
    before = effects.get(code, 0)
    after = before | bit if hint_type == 6 else before & ~bit
    if after:
        effects[code] = after
    else:
        effects.pop(code, None)
    return before != after


def attached_effects_snapshot(effects, catalog, viewer_side=0):
    """Return the desktop list's code and owner (1=my, 2=opponent, 3=both)."""
    return [{'code': code,
             'owner': ((mask & 1) << 1 | (mask & 2) >> 1) if viewer_side == 1 else mask,
             'card': copy.deepcopy(catalog.card(code))}
            for code, mask in effects.items() if mask in (1, 2, 3)]


def reference(payload, offset=0):
    return {'player': payload[offset], 'location': payload[offset + 1] & 0x7f,
            'sequence': payload[offset + 2]}


def _chain_reference(payload, offset):
    # A material GPS and its host share controller/sequence, but are distinct
    # native objects. Detaching an Xyz cost must not move the host's chain.
    result = {'player': payload[offset], 'location': payload[offset + 1],
              'sequence': payload[offset + 2]}
    if result['location'] & 0x80:
        result['material_index'] = payload[offset + 3]
    return result


def update_chain_positions(kind, payload, chains, *, zone_counts=None, card_states=None):
    """Keep cardsInChain's live GPS as the desktop GameCard object moves.

    CHAINING precedes activation costs. CHAINED adds its spot using the same
    GameCard's updated GPS after those costs; later resolution also retains that
    object. Replace references instead of mutating earlier presentation events.
    """
    if kind == 35:
        player = payload[0]
        areas = card_states[player] if card_states is not None and len(card_states) > player else {}
        grave = areas.get('grave', ())
        extra = areas.get('extra', ())
        extra_count = (zone_counts or {}).get((player, 64), len(extra))
        complete_extra = (len(extra) == extra_count
                          and sorted(card.get('sequence', -1) for card in extra) == list(range(len(extra))))
        extra_insert = sum(not bool(card.get('position', 0) & 5) for card in extra)
        complete = sorted(card.get('sequence', -1) for card in grave) == list(range(len(grave)))
        if (player, 16) in (zone_counts or {}):
            complete = complete and len(grave) == zone_counts[player, 16]
        for chain in chains:
            at = chain.get('at', {})
            if at.get('player') != player or at.get('location') not in (1, 16, 64):
                continue
            updated = dict(at)
            if at['location'] == 64:
                # Returned extra-deck monsters become face-down and are
                # inserted before the already face-up Pendulum suffix.
                if complete and chain.get('_current_position', 0) & 5:
                    updated['sequence'] += sum(bool(card.get('type', 0) & 0x4802040) for card in grave)
                    chain['at'] = updated
                    if isinstance(chain.get('card'), dict):
                        chain['card'] = {**chain['card'], **updated}
                continue
            if at['location'] == 1:
                updated['location'] = 16
            else:
                extra_card = bool((chain.get('card') or {}).get('type', 0) & 0x4802040)
                updated['location'] = 64 if extra_card else 1
                # Extra-deck monsters are removed from the old grave before
                # the new deck is shuffled. Count that stable public prefix;
                # a partial recording retains the desktop's original index.
                if complete and (not extra_card or complete_extra) and at['sequence'] < len(grave):
                    before = [card for card in grave if card['sequence'] < at['sequence']]
                    prefix = sum(bool(card.get('type', 0) & 0x4802040) == extra_card for card in before)
                    updated['sequence'] = extra_insert + prefix if extra_card else prefix
            chain['at'] = updated
            chain['_current_disabled'] = False
            chain['_current_position'] = 5 if updated['location'] == 16 else 8
            if isinstance(chain.get('card'), dict):
                chain['card'] = {**chain['card'], **updated}
        return
    if kind == 36:
        count = payload[1]
        for chain in chains:
            if chain.get('_identity_unbound'):
                continue
            current = chain.get('at', {})
            for index in range(count):
                source = _chain_reference(payload, 2 + index * 4)
                host = {**current, 'location': current.get('location', 0) & 0x7f}
                host.pop('material_index', None)
                if current != source and host != source:
                    continue
                destination = _chain_reference(payload, 2 + count * 4 + index * 4)
                chain['_current_code'] = 0
                chain['_current_disabled'] = False
                chain['_identity_unbound'] = not bool(destination['location'])
                if destination['location']:
                    updated = {**current, **destination}
                    if current.get('location', 0) & 0x80:
                        updated['location'] |= 0x80
                        updated['material_index'] = current['material_index']
                    chain['at'] = updated
                    if isinstance(chain.get('card'), dict):
                        chain['card'] = {**chain['card'], **updated}
                break
        return
    if kind == 90:
        player, count = payload[0], payload[1]
        deck, hand = (zone_counts or {}).get((player, 1)), (zone_counts or {}).get((player, 2))
        if type(deck) is int and deck >= count and type(hand) is int and hand >= 0:
            for chain in chains:
                at = chain.get('at', {})
                if not chain.get('_identity_unbound') and (at.get('player'), at.get('location')) == (player, 1) and deck - count <= at.get('sequence', -1) < deck:
                    updated = {**at, 'location': 2, 'sequence': hand + deck - 1 - at['sequence']}
                    chain['at'] = updated
                    chain['_current_disabled'] = False
                    if isinstance(chain.get('card'), dict):
                        chain['card'] = {**chain['card'], **updated}
        return
    if kind not in (50, 55):
        return
    source = _chain_reference(payload, 4)
    destination = _chain_reference(payload, 8 if kind == 50 else 12)
    for chain in chains:
        if chain.get('_identity_unbound'):
            continue
        current = chain.get('at')
        if not isinstance(current, dict):
            continue
        updated = dict(current)
        if current == source:
            updated = dict(destination)
            chain['_current_position'] = payload[11] if kind == 50 and not destination['location'] & 0x80 else payload[7] if kind == 55 else 0
            if kind == 50 and (source['location'] != destination['location'] or payload[11] & 10):
                chain['_current_disabled'] = False
            # SetCode(0) preserves native GameCard.data. A private MOVE
            # must not replace a revealed activation with a hidden code.
            if kind == 50 and (code := struct.unpack_from('<I', payload)[0] & 0x7fffffff):
                if destination['location'] in (4, 8, 16, 32, 64) and payload[11] & (5 | 0x80):
                    chain['_current_code'] = code
        elif kind == 55:
            if current == destination:
                updated = dict(source)
                chain['_current_position'] = payload[15]
            elif current['location'] & 0x80:
                host = current['player'], current['location'] & 0x7f, current['sequence']
                for old, new in ((source, destination), (destination, source)):
                    if not old['location'] & 0x80 and host == (old['player'], old['location'], old['sequence']):
                        updated.update(player=new['player'], location=new['location'] | 0x80, sequence=new['sequence'])
                        break
        elif current['location'] & 0x80 and not source['location'] & 0x80 and (
                current['player'], current['location'] & 0x7f, current['sequence']) == (
                source['player'], source['location'], source['sequence']):
            # Moving an Xyz host moves its GameCard overlay objects too.
            updated.update(player=destination['player'], location=destination['location'] | 0x80,
                           sequence=destination['sequence'])
        else:
            if (source['location'] in ORDERED
                    and (current['player'], current['location']) == (source['player'], source['location'])
                    and updated['sequence'] > source['sequence']):
                updated['sequence'] -= 1
            if (destination['location'] in ORDERED
                    and (current['player'], current['location']) == (destination['player'], destination['location'])
                    and updated['sequence'] >= destination['sequence']):
                updated['sequence'] += 1
            if current['location'] & 0x80:
                for at, delta, inclusive in ((source, -1, False), (destination, 1, True)):
                    if (current['player'], current['location'], current['sequence']) == (at['player'], at['location'], at['sequence']) and at['location'] & 0x80:
                        index = updated.get('material_index', -1)
                        participates = index >= at.get('material_index', 0) if inclusive else index > at.get('material_index', 0)
                        if participates:
                            updated['material_index'] = index + delta
        if updated != current:
            chain['at'] = updated
            if isinstance(chain.get('card'), dict):
                chain['card'] = {**chain['card'], **updated}
                if not updated['location'] & 0x80:
                    chain['card'].pop('material_index', None)


def _same_chain_instance(first, second):
    return first['_instance_id'] == second['_instance_id']


def _mark_chain_instance(chains, entry, key):
    for link in chains:
        if link is entry or _same_chain_instance(link, entry):
            link[key] = True


def update_chain_card_states(chains, zones):
    """Apply public UPDATE_DATA knowledge at the desktop refresh boundaries.

    Hidden query codes cannot identify a shuffled card. Only face-up ordinary
    field/pile rows can update the current code and Disabled shader status.
    """
    public = {}
    for player, areas in enumerate(zones):
        for name in ('monster', 'spell', 'grave', 'banished', 'extra'):
            for card in areas.get(name, ()):
                if card.get('code') and card.get('position', 0) & (5 | 0x80):
                    public[player, card.get('location'), card.get('sequence')] = card
    for link in chains:
        if link.get('_identity_unbound'):
            continue
        at = link.get('at', {})
        card = public.get((at.get('player'), at.get('location'), at.get('sequence')))
        if card is not None:
            link['_current_code'] = card['code']
            link['_current_disabled'] = bool(card.get('status', 0) & 1)
            link['_current_position'] = card.get('position', 0)


def advance_chain_resolving(kind, payload, chains, pending):
    """Match Core.CurrentChainDisabled's lookahead up to CHAIN_SOLVED.

    The native server pump can split these messages into separate step calls.
    Change the already queued resolving event before publishing that pump, and
    mark the instance so the subsequent explicit MSG76 animation is not repeated.
    """
    if kind in (72, 73, 74, 5):
        return None
    if kind == 76 and pending is not None and payload[0] == pending.get('number'):
        if not any(pending.get(key) for key in ('card_changed', 'activation_negated', 'disabled_in_chain')):
            pending.update(effect_disabled=True, resolving_negation=True, negated=True)
            entry = next((link for link in chains if link['number'] == payload[0]), None)
            if entry is not None:
                _mark_chain_instance(chains, entry, 'disabled_in_chain')
    return pending


def _presentation_entry(source):
    entry = copy.deepcopy(source)
    entry.pop('_activation_at', None)
    for key in ('_current_code', '_current_disabled', '_current_position', '_card_negated', '_activation_negated', '_activation_code', '_instance_id', '_identity_unbound'):
        entry.pop(key, None)
    return entry


def chains_snapshot(chains):
    result = [_presentation_entry(chain) for chain in chains]
    for source, link in zip(chains, result):
        activated = source.get('_activation_at', source.get('at', {}))
        if isinstance(activated, dict) and activated.get('player') in (0, 1):
            link['controller'] = source.get('controller', activated['player'])
    return result


def presentation_snapshot(events, viewers=(), omniscient=False, hand_identity=True):
    """Preserve event IDs while limiting native confirmations to recipients."""
    result = []
    for source in events:
        event = _presentation_entry(source)
        owner_card = event.pop('_owner_card', None)
        owner_cards = event.pop('_owner_cards', None)
        owners = event.pop('_owner_viewers', ())
        if hand_identity and (omniscient or any(viewer in owners for viewer in viewers)):
            if owner_card is not None:
                event['card'] = owner_card
            if owner_cards is not None:
                event['cards'] = owner_cards
        recipients = event.pop('_viewers', None)
        if recipients is not None and not omniscient and not any(viewer in recipients for viewer in viewers):
            event['cards'] = []
        result.append(event)
    return result


def _shuffle_hand_cards(payload, queried_hand):
    """Keep MSG33's replacement slots and its immediate query's public mask.

    SHUFFLE_HAND has bare codes even for EFFECT_PUBLIC cards. Only a complete
    query at this message boundary can reveal those slots to other viewers;
    an old or later field cannot establish their visibility.
    """
    player, count = payload[0], payload[1]
    codes = [struct.unpack_from('<I', payload, 2 + index * 4)[0] & 0x7fffffff
             for index in range(count)]
    rows = list(queried_hand or ())
    complete = (len(rows) == count
                and all(isinstance(card, dict) and type(card.get('sequence')) is int for card in rows)
                and sorted(card.get('sequence', -1) for card in rows) == list(range(count)))
    if complete:
        complete = all(type(card.get('player')) is int and card['player'] == player
                       and type(card.get('location')) is int and card['location'] == 2
                       and type(card.get('code')) is int and card['code'] >= 0
                       and type(card.get('position')) is int
                       and (not codes[card['sequence']] or card['code'] in (0, codes[card['sequence']]))
                       for card in rows)
    public = {card['sequence']: card['code'] for card in rows
              if complete and card['code'] and card['position'] & 5 == 5}
    owner_cards, public_cards = [], []
    for sequence, code in enumerate(codes):
        at = {'player': player, 'location': 2, 'sequence': sequence}
        revealed = public.get(sequence, 0)
        owner_cards.append({'code': code or revealed, **at, 'position': 5 if revealed else 1})
        public_cards.append({'code': revealed, **at, 'position': 5 if revealed else 10})
    return owner_cards, public_cards


def public_presentation(kind, payload, chains, lp=None, catalog=None, next_kind=None, *, hand_identity=False, zone_counts=None, board_flags=None, card_states=None, shuffle_hand=None):
    update_chain_positions(kind, payload, chains, zone_counts=zone_counts, card_states=card_states)
    if kind in (32, 33, 34, 39):
        area = payload[0], {32: 1, 33: 2, 34: 1, 39: 64}[kind]
        for link in chains:
            at = link.get('at', {})
            if (at.get('player'), at.get('location')) == area:
                # SHUFFLE_EXTRA's count includes its face-up cards, which
                # retain their fixed public slots after the hidden shuffle.
                if kind == 39 and link.get('_current_position', 0) & 5:
                    continue
                link['_current_code'] = 0
                link['_current_disabled'] = False
                link['_identity_unbound'] = True
    elif kind == 53:
        at = _chain_reference(payload, 4)
        code = struct.unpack_from('<I', payload)[0] & 0x7fffffff
        for link in chains:
            if not link.get('_identity_unbound') and link.get('at') == at:
                if code:
                    link['_current_code'] = code
                if payload[8] & 10:
                    link['_current_disabled'] = False
                link['_current_position'] = payload[8]
    events = []
    if kind == 2 and len(payload) == 6:
        hint_type, player, code = struct.unpack('<BBI', payload)
        if hint_type == 10 and code and catalog is not None:
            # MDPro3's HINT_CARD applies an effect without starting a chain.
            # CastCard reveals its source code, including a card now in a pile;
            # this hint carries no GPS or affected-card selection.
            events.append({'type': 'effect_applied', 'native_message': 2,
                           'hint_type': hint_type, 'player': player,
                           'card': copy.deepcopy(catalog.card(code))})
    elif kind in (30, 31):
        recipient, count = payload[0], payload[2 if kind == 31 else 1]
        cards = []
        for index in range(count):
            offset = (3 if kind == 31 else 2) + index * 7
            code = struct.unpack_from('<I', payload, offset)[0] & 0x7fffffff
            at = reference(payload, offset + 4)
            # ConfirmDecktop addresses cards by distance from the top. The
            # desktop intentionally ignores the supplied short GPS's sequence.
            deck_count = (zone_counts or {}).get((recipient, 1))
            if kind == 30 and type(deck_count) is int and deck_count > index:
                at = {'player': recipient, 'location': 1, 'sequence': deck_count - 1 - index}
            cards.append({'index': index, 'at': at,
                          'card': {**copy.deepcopy(catalog.card(code)), **at} if catalog is not None else {'code': code, **at}})
        events.append({'type': 'confirm', 'native_message': kind, 'player': recipient,
                       'count': count, 'cards': cards, 'list_only': kind == 31 and count > 3,
                       'title': f'确认卡片：{count}张。',
                       **({'_viewers': [recipient]} if kind == 31 else {})})
    elif kind in (32, 34, 39):
        # These public identity boundaries are needed even without a scene
        # animation: an open card detail must not bind an old object to the
        # replacement card at the same hidden slot.
        events.append({'type': 'shuffle_extra' if kind == 39 else 'shuffle_deck',
                       'native_message': kind, 'player': payload[0],
                       **({'count': payload[1]} if kind == 39 else {})})
    elif kind == 35:
        events.append({'type': 'swap_deck_grave', 'native_message': 35, 'player': payload[0]})
    elif kind == 36:
        count = payload[1]
        moves = []
        for index in range(count):
            source = reference(payload, 2 + index * 4)
            destination = reference(payload, 2 + count * 4 + index * 4)
            moves.append({'from': source, 'to': destination if destination['location'] else None})
        events.append({'type': 'shuffle_set', 'native_message': 36, 'moves': moves})
    elif kind == 33:
        # Native hand objects stay in their slots while EraseData/SetCode
        # replaces their identities after 140ms. A final field may already
        # have consumed one of these slots, or include another later shuffle.
        owner_cards, public_cards = _shuffle_hand_cards(payload, shuffle_hand)
        events.append({'type': 'shuffle_hand', 'native_message': 33,
                       'player': payload[0], 'count': payload[1], 'cards': public_cards,
                       **({'_owner_viewers': [payload[0]], '_owner_cards': owner_cards}
                          if hand_identity else {})})
    elif kind == 38:
        player, top_offset = payload[0], payload[1]
        deck_count = (zone_counts or {}).get((player, 1))
        if type(deck_count) is int and deck_count > top_offset:
            code = struct.unpack_from('<I', payload, 2)[0] & 0x7fffffff
            at = {'player': player, 'location': 1, 'sequence': deck_count - 1 - top_offset}
            card = {**copy.deepcopy(catalog.card(code)), **at} if catalog is not None else {'code': code, **at}
            events.append({'type': 'confirm', 'native_message': 38, 'player': player,
                           'count': 1, 'cards': [{'index': 0, 'at': at, 'card': card}],
                           'list_only': False, 'title': '确认卡片：1张。'})
    elif kind == 50:
        event = {'type': 'move', 'from': reference(payload, 4), 'to': reference(payload, 8),
                       'from_position': payload[7], 'to_position': payload[11],
                       'from_overlay': bool(payload[5] & 0x80), 'to_overlay': bool(payload[9] & 0x80),
                       'reason': struct.unpack_from('<I', payload, 12)[0]}
        # EFFECT_PUBLIC hands use the complete POS_FACEUP mask (5), unlike a
        # private hand's ordinary attack-position bit. Overlay position is a
        # material index, so never interpret its bits as a face-up marker.
        for offset, key in ((4, 'from_public_hand'), (8, 'to_public_hand')):
            if payload[offset + 1] == 2 and payload[offset + 3] & 5 == 5:
                event[key] = True
        visible = any(payload[offset + 1] in (4, 8, 16, 32, 64)
                      and payload[offset + 3] & (5 | (0x80 if payload[offset + 1] in (4, 8) else 0))
                      for offset in (4, 8))
        visible = visible or event.get('from_public_hand') or event.get('to_public_hand')
        if (payload[5] == 1 and (board_flags or {}).get('deck_reversed')
                and payload[6] == (zone_counts or {}).get((payload[4], 1), 0) - 1):
            visible = True
            event['deck_reversed'] = True
        code = struct.unpack_from('<I', payload)[0] & 0x7fffffff
        if visible and code and catalog is not None:
            event['card'] = {**copy.deepcopy(catalog.card(code)), **event['to'], 'position': event['to_position']}
        elif hand_identity and code and event['to']['location'] == 2 and not event['to_overlay']:
            event['_owner_card'] = {'code': code, **event['to'], 'position': event['to_position']}
            event['_owner_viewers'] = [event['to']['player']]
        events.append(event)
    elif kind == 53:
        event = {'type': 'position', 'at': reference(payload, 4),
                 'from_position': payload[7], 'position': payload[8]}
        code = struct.unpack_from('<I', payload)[0] & 0x7fffffff
        # POS_CHANGE carries the revealed code before the next complete field
        # query. Preserve it for an intermediate flip, even if later messages
        # move that card away again. POS_REVEAL belongs only to ordinary field
        # cards; overlay's fourth byte is its material index.
        if (code and catalog is not None and payload[5] in (4, 8)
                and (payload[7] | payload[8]) & (5 | 0x80)):
            event['card'] = {**copy.deepcopy(catalog.card(code)), **event['at'],
                             'position': event['position']}
        events.append(event)
    elif kind == 54:
        events.append({'type': 'set', 'at': reference(payload, 4), 'position': payload[7]})
    elif kind == 55:
        # The desktop starts both moves together. Separate sequential MOVE
        # events would overwrite the other card's source slot before it moves.
        moves = []
        for code_offset, source_offset, destination_offset in ((0, 4, 12), (8, 12, 4)):
            source, destination = reference(payload, source_offset), reference(payload, destination_offset)
            position = payload[source_offset + 3]
            move = {'from': source, 'to': destination,
                    'from_position': position, 'to_position': position,
                    'from_overlay': bool(payload[source_offset + 1] & 0x80),
                    'to_overlay': bool(payload[destination_offset + 1] & 0x80), 'reason': 0}
            code = struct.unpack_from('<I', payload, code_offset)[0] & 0x7fffffff
            visible = (payload[source_offset + 1] in (4, 8, 16, 32, 64)
                       and position & (5 | (0x80 if payload[source_offset + 1] in (4, 8) else 0)))
            if visible and code and catalog is not None:
                move['card'] = {**copy.deepcopy(catalog.card(code)), **destination, 'position': position}
            moves.append(move)
        events.append({'type': 'swap', 'native_message': 55, 'moves': moves})
    elif kind == 70:
        entry = {'number': payload[15], 'at': _chain_reference(payload, 4), 'chained': False,
                 '_activation_at': reference(payload, 4)}
        # CHAINING explicitly reveals the activated card, even from a private
        # hand. Native activation animations cannot rely on a field model there.
        code = struct.unpack_from('<I', payload)[0] & 0x7fffffff
        if catalog is not None and code:
            entry['card'] = {**copy.deepcopy(catalog.card(code)), **entry['at']}
        entry['controller'] = payload[4]
        entry['_current_code'] = code
        entry['_current_position'] = payload[7] if not entry['at']['location'] & 0x80 else 0
        entry['_activation_code'] = code
        entry['_instance_id'] = payload[15]
        if card_states is not None:
            update_chain_card_states([entry], card_states)
            # CHAINING.SetCode reveals the activation code after the last
            # native refresh, while preserving the instance's Disabled.
            entry['_current_code'] = code
        for link in chains:
            if not link.get('_identity_unbound') and isinstance(link.get('at'), dict) and link['at'].get('location') and link['at'] == entry['at']:
                entry['_instance_id'] = link['_instance_id']
                link['_current_code'] = code
                for key in ('disabled_in_chain', '_card_negated', '_current_disabled'):
                    if link.get(key):
                        entry[key] = True
        chains.append(entry)
        # Native keeps the complete chain stack until CHAIN_END. Preserve its
        # size when the public live list drops each solved entry.
        for link in chains:
            link['chain_count'] = payload[15]
        events.append({'type': 'chain', **copy.deepcopy({key: value for key, value in entry.items()
                                                       if not key.startswith('_') or key == '_activation_at'})})
    elif kind == 71:
        number = payload[0]
        entry = next((chain for chain in chains if chain['number'] == number), None)
        if entry:
            entry['chained'] = True
        event = {'type': 'chain_chained', 'native_message': 71, 'number': number,
                 **({key: copy.deepcopy(entry[key]) for key in ('at', 'card', '_activation_at') if key in entry} if entry else {})}
        if entry:
            event['controller'] = entry.get('controller', entry.get('_activation_at', entry.get('at', {})).get('player', 0))
        events.append(event)
    elif kind in (72, 73, 75, 76):
        number = payload[0]
        entry = next((chain for chain in chains if chain['number'] == number), None)
        event_type = {72: 'chain_resolving', 73: 'chain_solved', 75: 'chain_negated', 76: 'chain_negated'}[kind]
        event = {'type': event_type, 'number': number,
                 **({key: copy.deepcopy(entry[key]) for key in ('at', '_activation_at') if key in entry} if entry else {})}
        event['native_message'] = kind
        event.update({key: copy.deepcopy(entry[key]) for key in ('card', 'chain_count') if entry and key in entry})
        if kind == 72:
            event['links'] = [dict(number=link['number'],
                                   controller=link.get('_activation_at', link.get('at', {})).get('player', 0),
                                   **{key: copy.deepcopy(link[key]) for key in ('at', 'card') if key in link})
                              for link in chains if number - 2 <= link['number'] <= number]
            activation_negated = bool(entry and entry.get('_activation_negated', entry.get('negated') and not entry.get('disabled_in_chain')))
            disabled = bool(entry and entry.get('disabled_in_chain'))
            card_changed = bool(entry and '_current_code' in entry and entry['_current_code'] != entry.get('_activation_code', (entry.get('card') or {}).get('code', entry['_current_code'])))
            effect_disabled = bool(entry and (entry.get('_card_negated') or entry.get('_current_disabled')))
            resolving_negation = not (card_changed or activation_negated or disabled) and effect_disabled
            event.update(activation_negated=activation_negated, disabled_in_chain=disabled,
                         card_changed=card_changed, effect_disabled=effect_disabled,
                         resolving_negation=resolving_negation,
                         negated=activation_negated or disabled or effect_disabled)
            if resolving_negation:
                _mark_chain_instance(chains, entry, 'disabled_in_chain')
        elif kind in (75, 76):
            event['negation_kind'] = 'activation' if kind == 75 else 'effect'
            if kind == 75 and entry:
                entry['_activation_negated'] = True
                _mark_chain_instance(chains, entry, '_card_negated')
            if kind == 76 and entry:
                event['repeated'] = bool(entry.get('disabled_in_chain'))
                # GameCard.disabledInChain belongs to the instance, shared by
                # all of that card's links. Another copy keeps its own effect.
                _mark_chain_instance(chains, entry, 'disabled_in_chain')
        events.append(event)
        if entry:
            if kind == 73:
                chains.remove(entry)
            else:
                entry['resolving' if kind == 72 else 'negated'] = True
    elif kind == 74:
        chains.clear()
        events.append({'type': 'chain_end'})
    elif kind in (91, 92, 94, 100):
        player, value = payload[0], struct.unpack_from('<I', payload, 1)[0]
        event = {'type': {91: 'damage', 92: 'recover', 94: 'lp', 100: 'cost'}[kind], 'player': player, 'value': value}
        if lp is not None and player in (0, 1):
            event['resulting_lp'] = value if kind == 94 else lp[player] + value if kind == 92 else max(0, lp[player] - value)
        events.append(event)
    elif kind in (130, 131):
        events.append({'type': 'coin' if kind == 130 else 'dice', 'player': payload[0],
                       'results': list(payload[2:2 + payload[1]])})
    elif kind in (81, 83):
        start, count = (2, payload[1]) if kind == 81 else (1, payload[0])
        events.append({'type': 'targets', 'targets': [reference(payload, start + i * 4) for i in range(count)
                                                     if not payload[start + i * 4 + 1] & 0x80]})
    elif kind == 110:
        # MSG_ATTACK is a declaration, before either player may respond. It
        # must not imply that the attack reached damage calculation.
        events.append({'type': 'attack', 'native_message': 110,
                       'from': reference(payload),
                       'to': reference(payload, 4) if payload[5] else None})
    elif kind == 111:
        # The legacy wire contains two GPS/ATK/DEF/destroyed 13-byte records.
        # These are the public values at damage calculation, which can differ
        # from both the declaration and the next queried field snapshot.
        events.append({'type': 'battle', 'native_message': 111,
                       'damage_next': next_kind == 91,
                       'from': reference(payload),
                       'to': reference(payload, 13) if payload[14] else None,
                       'attacker': {'position': payload[3],
                                    'atk': struct.unpack_from('<i', payload, 4)[0],
                                    'def': struct.unpack_from('<i', payload, 8)[0],
                                    'destroyed': bool(payload[12])},
                       'defender': {'position': payload[16],
                                    'atk': struct.unpack_from('<i', payload, 17)[0],
                                    'def': struct.unpack_from('<i', payload, 21)[0],
                                    'destroyed': bool(payload[25])}})
    elif kind in (5, 10, 112):
        # SelectBattleCmd clears an interrupted attack just as the explicit
        # AttackDisabled message does. No prompt candidates cross this event.
        events.append({'type': 'attack_disabled' if kind == 112 else 'attack_end',
                       'native_message': kind})
    return events
