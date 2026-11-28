"""Read the academy's publisher-compatible YRP3D packet recordings.

These files already contain the native core's complete field queries. Playback
decodes those recorded fields, without asking an AI or manufacturing a new duel.
Only the catalog's installed, hash-checked teaching resources are accepted.
"""
from __future__ import annotations

import copy
import hashlib
import struct

from .duel import PHASES, PROMPTS, ZONES
from .protocol import Reader
from .presentation import (public_presentation, update_attached_effects, update_grave_inspection,
                           attached_effects_snapshot, presentation_snapshot, chains_snapshot,
                           update_board_flags, update_chain_card_states, advance_chain_resolving)
from .target_refs import update_target_refs, target_refs_snapshot, set_target_zone_count
from .card_hints import update_card_hints, annotate_card_hints, card_hint_instances

MAX_REPLAY_BYTES = 16 * 1024 * 1024
MAX_PACKETS = 20000
QUERY_SCALARS = {1: 'code', 2: 'gps', 4: 'alias', 8: 'type', 16: 'level', 32: 'rank',
                 64: 'attribute', 128: 'race', 256: 'atk', 512: 'def', 1024: 'base_atk',
                 2048: 'base_def', 4096: 'reason', 8192: 'reason_card', 16384: 'equip',
                 262144: 'owner', 524288: 'status', 2097152: 'lscale', 4194304: 'rscale'}


def packets(data):
    if not data or len(data) > MAX_REPLAY_BYTES:
        raise ValueError('原生展开回放大小不正确')
    result, cursor = [], 0
    while cursor < len(data):
        if len(data) - cursor < 5 or len(result) >= MAX_PACKETS:
            raise ValueError('原生展开回放帧头不完整或帧数过多')
        length = struct.unpack_from('<I', data, cursor + 1)[0]
        end = cursor + 5 + length
        if end > len(data):
            raise ValueError('原生展开回放帧被截断')
        result.append((data[cursor], data[cursor + 5:end]))
        cursor = end
    if result[0][0] != 162 or result[-1][0] not in (11, 5) or any(kind == 1 for kind, _ in result):
        raise ValueError('原生展开回放缺少初始场面或合法结束提示')
    return result


def query_rows(data, player, location):
    """Legacy query flags follow the publisher's complete UpdateData layout."""
    result, cursor, sequence = [], 0, 0
    while cursor < len(data):
        if len(data) - cursor < 4:
            raise ValueError('原生回放卡片查询被截断')
        length = struct.unpack_from('<I', data, cursor)[0]
        end = cursor + length
        if length < 4 or 4 < length < 8 or end > len(data):
            raise ValueError('原生回放卡片查询长度不正确')
        if length == 4:
            cursor = end; sequence += 1; continue
        mask = struct.unpack_from('<I', data, cursor + 4)[0]
        reader = Reader(data[cursor + 8:end])
        card = {'player': player, 'location': location, 'sequence': sequence}
        for bit in (1 << i for i in range(32)):
            if not mask & bit:
                continue
            if bit == 1048576:  # IsPublic is a flag-only marker in this ABI.
                continue
            if bit in (32768, 65536, 131072):
                count = reader.u32()
                if count > (len(reader.data) - reader.pos) // 4:
                    raise ValueError('原生回放卡片查询数组被截断')
                values = [reader.u32() for _ in range(count)]
                if bit != 32768:
                    card[{65536: 'materials', 131072: 'counters'}[bit]] = values
            elif bit == 8388608:
                card['link'], card['link_marker'] = reader.u32(), reader.u32()
            elif bit in QUERY_SCALARS:
                key = QUERY_SCALARS[bit]
                value = reader.u32()
                card[key] = value - 0x100000000 if key in ('atk', 'def', 'base_atk', 'base_def') and value >= 0x80000000 else value
            else:
                raise ValueError('原生回放含不支持的卡片查询字段')
        if reader.pos != len(reader.data) or 'code' not in card:
            raise ValueError('原生回放卡片查询缺少编号或字段长度不正确')
        gps = card.pop('gps', 0)
        card['position'] = (gps >> 24) & 255
        if gps:
            card['sequence'] = (gps >> 16) & 255
        # Relationship pointers are not needed for presentation.
        for key in ('alias', 'reason', 'reason_card', 'equip', 'owner'):
            card.pop(key, None)
        result.append(card)
        cursor = end; sequence += 1
    return result


def confirmation_payload(payload):
    """Normalize the two ConfirmCards headers accepted by desktop playback.

    Old YRP3D records contain recipient/count, while YRP2-compatible records
    include another byte before count. Their complete seven-byte card rows
    make the two lengths unambiguous; never guess from a card code's byte.
    """
    if len(payload) >= 3 and len(payload) == 3 + payload[2] * 7:
        return payload
    if len(payload) >= 2 and len(payload) == 2 + payload[1] * 7:
        return payload[:1] + b'\x00' + payload[1:]
    raise ValueError('原生回放确认卡片长度不正确')


def load_academy_replay(catalog, deck):
    path, expected_hash = catalog.replay_source(deck['id'])
    if path.stat().st_size > MAX_REPLAY_BYTES:
        raise ValueError('原生展开回放超过大小限制')
    data = path.read_bytes()
    source_hash = hashlib.sha256(data).hexdigest()
    if expected_hash and source_hash != expected_hash:
        raise ValueError('原生展开回放与学院资源校验值不一致')
    source = packets(data)
    # Academy recordings can begin inside turn one, omitting NEW_TURN. A full
    # initialization still starts at zero and counts its first NEW_TURN once.
    initial_turn = 1
    for kind, _ in source:
        if kind == 40:
            initial_turn = 0
            break
        if kind in PROMPTS | {41, 60, 62, 64, 70, 110}:
            break
    state = {'id': 'academy-' + deck['id'], 'mode': 'academy-replay', 'academy_id': deck['id'],
             'status': 'playing', 'winner': None, 'turn': initial_turn, 'phase': '主要阶段 1', 'phase_code': 4,
             'turn_player': 'academy-player', 'board': {'viewer_side': 0}, 'prompt': None,
             'events': [], 'chains': [], 'target_refs': [], 'attached_effects': [], 'initial_lp': [8000, 8000], 'log': [], 'players': [
                 {'id': 'academy-player', 'name': deck['name'], 'ai': False, 'lp': 8000, 'summon_count': 0, 'special_summon_count': 0, 'zones': {key: [] for key in ZONES}},
                 {'id': 'academy-opponent', 'name': '展开练习陪练', 'ai': False, 'lp': 8000, 'summon_count': 0, 'special_summon_count': 0, 'zones': {key: [] for key in ZONES}}]}
    effects, target_counts, grave_inspection, deck_knowledge = {}, {}, [False, False], {}
    card_hint_records = []
    hint_instances = []
    initial_lp_confirmed = False
    frames, full_frames, decks, observed_zones, event_sequence = [], [], [], set(), 0
    pending_events = []
    def card_name(code):
        card = catalog.card(code & 0x7fffffff)
        return card.get('name', str(code)) if card else str(code)
    def add_event(event_type, **fields):
        nonlocal event_sequence
        event_sequence += 1
        event = {'id': event_sequence, 'type': event_type, **fields}
        state['events'].append(event)
        pending_events.append(event)
        state['events'] = state['events'][-64:]
    def capture(native_frame, native_kind):
        if len(observed_zones) != 14:
            return
        frame = copy.deepcopy(state)
        for player in frame['players']:
            for cards in player['zones'].values():
                for card in cards:
                    annotate_card_hints(card_hint_records,card)
        if grave_inspection[0]:
            frame['board']['cannot_check_grave'] = True
        frame['chains'] = chains_snapshot(state['chains'])
        frame['target_refs'] = target_refs_snapshot(state['target_refs'],[player['zones'] for player in state['players']])
        # A native scene can contain more than the rolling history's 64 events.
        # Keep its missing prefix only until a complete scene is published;
        # later unchanged scenes still use the normal bounded history.
        history_ids = {event['id'] for event in frame['events']}
        frame['events'] = [copy.deepcopy(event) for event in pending_events
                           if event['id'] not in history_ids] + frame['events']
        frame.update(revision=len(frames) + 1, native_frame=native_frame, native_kind=native_kind)
        full_frame = copy.deepcopy(frame)
        full_frame['events'] = presentation_snapshot(full_frame['events'], omniscient=True)
        frame['events'] = presentation_snapshot(frame['events'], [0])
        if not decks:
            for player in state['players']:
                zones = player['zones']
                decks.append({'main': [card['code'] for zone in ('deck','hand','monster','spell','grave','banished') for card in zones[zone]],
                              'extra': [card['code'] for card in zones['extra']], 'side': []})
        for player in full_frame['players']:
            for cards in player['zones'].values():
                for card in cards:
                    if card['code']:
                        card.update(name=card_name(card['code']), image=f"/card-art/{card['code']}")
        full_frames.append(full_frame)
        for index, player in enumerate(frame['players']):
            for zone, cards in player['zones'].items():
                deck_top = max((card['sequence'] for card in cards), default=-1) if zone == 'deck' else -1
                for card in cards:
                    hidden = (zone == 'deck' and not (frame['board'].get('deck_reversed') and card['sequence'] == deck_top)) or index == 1 and zone in ('hand', 'extra', 'monster', 'spell', 'banished') and not card['position'] & (5 | 0x80)
                    if hidden:
                        identity = {key: card[key] for key in ('player', 'location', 'sequence', 'position')}
                        card.clear(); card.update(identity, code=0)
                    elif card['code']:
                        card.update(name=card_name(card['code']), image=f"/card-art/{card['code']}")
        frames.append(frame)
        pending_events.clear()
    for index, (kind, payload) in enumerate(source):
        if kind == 31:
            payload = confirmation_payload(payload)
        next_kind = source[index + 1][0] if index + 1 < len(source) else None
        presentation_next_kind = next_kind
        if kind == 111:
            # OcgCore.GetNextPackage skips field/card queries when checking
            # whether damage follows the battle impact.
            presentation_next_kind = next((source[cursor][0] for cursor in range(index + 1, len(source))
                                           if source[cursor][0] not in (6, 7)), None)
        reader = Reader(payload)
        presentation_counts=dict(target_counts)
        update_card_hints(kind,payload,card_hint_records,catalog,
                          zones=[player['zones'] for player in state['players']],
                          zone_counts=presentation_counts,instances=hint_instances)
        if kind in (4, 37, 162):
            deck_knowledge.clear()
        elif kind in (32, 35):
            deck_knowledge = {key: code for key, code in deck_knowledge.items() if key[0] != payload[0]}
        elif kind == 50:
            source_gps, destination_gps = payload[4:7], payload[8:11]
            moved = deck_knowledge.get((source_gps[0], source_gps[2])) if source_gps[1] == 1 else None
            shifted = {}
            for (player, sequence), code in deck_knowledge.items():
                if source_gps[1] == 1 and player == source_gps[0]:
                    if sequence == source_gps[2]:
                        continue
                    if sequence > source_gps[2]:
                        sequence -= 1
                if destination_gps[1] == 1 and player == destination_gps[0] and sequence >= destination_gps[2]:
                    sequence += 1
                shifted[player, sequence] = code
            if moved and destination_gps[1] == 1:
                shifted[destination_gps[0], destination_gps[2]] = moved
            deck_knowledge = shifted
        update_target_refs(kind,payload,state['target_refs'],target_counts)
        update_board_flags(kind,payload,state['board'])
        update_grave_inspection(kind, payload, grave_inspection)
        if update_attached_effects(kind, payload, effects):
            state['attached_effects'] = attached_effects_snapshot(effects, catalog)
        shuffle_hand = None
        if kind == 33:
            # Native preload uses the immediate post-shuffle UPDATE_DATA,
            # before the next real message. Later queries may describe a
            # moved card, another shuffle or a changed EFFECT_PUBLIC scope.
            for cursor in range(index + 1, len(source)):
                following_kind, following_payload = source[cursor]
                if following_kind not in (6, 7):
                    break
                if following_kind == 6 and following_payload[:2] == bytes([payload[0], 2]):
                    shuffle_hand = query_rows(following_payload[2:], payload[0], 2)
                    break
        for event in public_presentation(kind, payload, state['chains'], [player['lp'] for player in state['players']], catalog, presentation_next_kind, hand_identity=kind == 33, zone_counts=presentation_counts, board_flags=state['board'], card_states=[player['zones'] for player in state['players']], shuffle_hand=shuffle_hand):
            if kind == 72:
                # Native playback looks ahead through UPDATE_DATA to the next
                # solved link. Set resolution negation before any replay frame
                # is captured, so the explicit disable does not animate twice.
                for cursor in range(index + 1, len(source)):
                    following_kind, following_payload = source[cursor]
                    if following_kind in PROMPTS | {72, 73, 74, 5}:
                        break
                    advance_chain_resolving(following_kind, following_payload, state['chains'], event)
            if kind == 38:
                for revealed in event['cards']:
                    at, code = revealed['at'], revealed['card']['code']
                    if code:
                        deck_knowledge[at['player'], at['sequence']] = code
            add_event(event.pop('type'), **event)
        if kind == 6:
            player, location = reader.u8(), reader.u8()
            zone = next((name for name, value in ZONES.items() if value == location), None)
            if player not in (0, 1) or zone is None:
                raise ValueError('原生展开回放区域不正确')
            state['players'][player]['zones'][zone] = query_rows(payload[2:], player, location)
            if location == 1:
                # MDPro3 SetCode(0) retains an identity learned through
                # DECK_TOP. A publisher-filtered UPDATE_DATA must not erase
                # that public top before the opponent's filtered DRAW.
                for card in state['players'][player]['zones'][zone]:
                    if not card['code']:
                        card['code'] = deck_knowledge.get((player, card['sequence']), 0)
            set_target_zone_count(target_counts,player,location,state['players'][player]['zones'][zone])
            update_chain_card_states(state['chains'], [participant['zones'] for participant in state['players']])
            observed_zones.add((player, location))
            # Recorded complete queries refresh types at this exact replay
            # boundary; later messages continue from their logical GPS moves.
            hint_instances[:] = [item for item in hint_instances if not (
                item['at']['player'] == player and item['at']['location'] & 127 == location)]
            queried_zones=[{},{}]
            queried_zones[player]={zone:state['players'][player]['zones'][zone]}
            hint_instances.extend(card_hint_instances(queried_zones,catalog))
            # Complete native query batches belong to a single scene. Publish
            # only after the batch so summons see their new card position.
            if next_kind != 6:
                capture(index, kind)
            continue
        if kind == 7:
            raise ValueError('此原生展开回放需要完整区域查询')
        if kind == 162:
            reader.u8()
            for player in state['players']:
                player['lp'] = reader.u32()
                for _ in range(7):
                    if reader.u8():
                        reader.take(2)
                for _ in range(8):
                    if reader.u8():
                        reader.take(1)
                reader.take(6)
            if not initial_lp_confirmed:
                state['initial_lp'] = [player['lp'] for player in state['players']]
                initial_lp_confirmed = True
        elif kind == 4 and len(payload) in (17, 18):
            offset = 2 if len(payload) == 18 else 1
            state['initial_lp'] = list(struct.unpack_from('<II', payload, offset))
            initial_lp_confirmed = True
        elif kind == 40:
            player = reader.u8()
            state['turn_player'] = state['players'][player]['id']; state['turn'] += 1
            for participant in state['players']:
                participant.update(summon_count=0, special_summon_count=0)
        elif kind == 41:
            state['phase_code'] = reader.u16()
            state['phase'] = PHASES.get(state['phase_code'], '对战阶段')
            add_event('phase', player=next(i for i, player in enumerate(state['players']) if player['id']==state['turn_player']), phase_code=state['phase_code'])
        elif kind in (91, 92, 94, 100):
            player, value = reader.u8(), reader.u32()
            if kind == 94:
                state['players'][player]['lp'] = value
            elif kind == 92:
                state['players'][player]['lp'] += value
            else:
                state['players'][player]['lp'] = max(0, state['players'][player]['lp'] - value)
        elif kind == 164:
            state['log'].append(reader.take(reader.u16()).decode('utf-8', errors='replace'))
        elif kind == 2:
            hint_type, player, code = reader.u8(), reader.u8(), reader.u32()
            if hint_type == 10:
                state['log'].append('效果适用 · ' + card_name(code))
        elif kind in (60, 62, 64):
            code, player, location, sequence = reader.u32(), reader.u8(), reader.u8(), reader.u8()
            if kind in (60, 62):
                state['players'][player]['summon_count' if kind == 60 else 'special_summon_count'] += 1
            state['log'].append({60: '通常召唤 · ', 62: '特殊召唤 · ', 64: '反转召唤 · '}[kind] + (card_name(code) if payload[7]&5 else '未知卡片'))
            add_event('summon', player=player, position=payload[7],kind={60: 'normal', 62: 'special', 64: 'flip'}[kind],
                      at={'player': player, 'location': location & 0x7f, 'sequence': sequence},
                      **({'card':{**copy.deepcopy(catalog.card(code & 0x7fffffff)), 'position':payload[7],
                          'player':player,'location':location & 0x7f,'sequence':sequence}} if payload[7]&5 else {}))
        elif kind == 70:
            code=reader.u32()
            state['log'].append('发动效果 · ' + card_name(code))
        elif kind == 90:
            player, count = reader.u8(), reader.u8()
            state['log'].append(f"{state['players'][player]['name']} 抽 {count} 张卡")
            raw_drawn=[reader.u32() for _ in range(count)]
            drawn=[{'code':value&0x7fffffff, **({'position':5} if value&0x80000000 else {})}
                   for value in raw_drawn]
            deck_count = presentation_counts.get((player, 1), 0)
            if drawn and state['board'].get('deck_reversed') and not drawn[0]['code']:
                drawn[0]['code'] = deck_knowledge.get((player, deck_count - 1), 0)
            public_cards=[copy.deepcopy(card) if card.get('position')==5 else {'code':0} for card in drawn]
            reversed_deck=bool(drawn and state['board'].get('deck_reversed'))
            if reversed_deck and not public_cards[0]['code']:
                public_cards[0]={'code':drawn[0]['code']}
            add_event('draw', player=player, count=count,
                      **({'_owner_viewers':[player],'_owner_cards':drawn,'cards':public_cards}
                         if reversed_deck or any(card.get('position')==5 for card in drawn) else {}),
                      **({'deck_reversed':True,'from_position':1} if reversed_deck else {}))
            deck_knowledge = {key: code for key, code in deck_knowledge.items()
                              if key[0] != player or key[1] < deck_count - count}
        elif kind == 38:
            reader.take(2)
            state['log'].append('确认卡片 · ' + card_name(reader.u32()))
        elif kind == 110:
            state['log'].append('攻击宣言')
        elif kind == 5:
            winner = reader.u8()
            state['winner'] = state['players'][winner]['id'] if winner < 2 else None
            state['status'] = 'finished'; state['log'].append('对战结束')
        state['log'] = state['log'][-150:]
        if kind in PROMPTS | {40, 41, 5, 164} and next_kind != 6:
            capture(index, kind)
    if not frames:
        raise ValueError('原生展开回放没有完整可播放场面')
    if frames[-1]['native_frame'] != len(source) - 1:
        capture(len(source) - 1, source[-1][0])
    frames[-1]['status'] = 'finished'
    full_frames[-1]['status'] = 'finished'
    omniscient = all(card['code'] > 0 for frame in full_frames for player in frame['players']
                     for cards in player['zones'].values() for card in cards)
    steps = copy.deepcopy(deck.get('steps', []))
    for step in steps:
        target = step.get('replay_frame')
        if type(target) is int and 0 <= target < len(source):
            # A frame may represent a whole query batch. Choose the first
            # scene at/after the recorded teaching marker, preserving order.
            step['frame_index'] = next((i for i, frame in enumerate(frames) if frame['native_frame'] >= target), len(frames) - 1)
    result = {**copy.deepcopy(frames[-1]), 'name': '展开演示 · ' + deck['name'], 'frames': frames,
            'steps': steps, 'native_frame_count': len(source), 'frame_count': len(frames),
            'source_format': 'yrp3d', 'source_sha256': source_hash, 'frames_truncated': False,
            'decks': decks, 'omniscient_available': omniscient}
    if omniscient: result['omniscient_frames'] = full_frames
    return result
