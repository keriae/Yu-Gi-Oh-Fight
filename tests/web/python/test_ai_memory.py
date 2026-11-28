"""Private, deterministic mac AI memory without native assets or model calls."""
import copy
import json
import struct
import unittest
import re

from services.game.ai_memory import observe, record_decision, snapshot_memory, MOVE_REASONS
from services.game.prompt_tokens import count_tokens
from shared.paths import ROOT


class Catalog:
    def __init__(self):
        self.calls = []
        self.text = '完整卡片效果。' * 1800

    def card(self, code):
        self.calls.append(code)
        return {'code': code, 'name': f'卡片{code}', 'desc': self.text,
                'type': 33, 'atk': 1500, 'def': 1200, 'level': 4,
                'attribute': 32, 'race': 1}

    def effect(self, value):
        return f'效果{value}'


def card(code, player=0, location=2, sequence=0, position=8, **fields):
    return {'code': code, 'player': player, 'location': location,
            'sequence': sequence, 'position': position, **fields}


def ref(value, *, position=True):
    tail = value.get('overlay_sequence', 0) if value['location'] & 128 else value.get('position', 0) if position else 0
    return struct.pack('<BBBB', value['player'], value['location'], value.get('sequence', 0), tail)


def move(code, source, destination):
    return struct.pack('<I', code) + ref(source) + ref(destination) + struct.pack('<I', 1)


def draw(player, *codes):
    return bytes([player, len(codes)]) + struct.pack('<' + 'I' * len(codes), *codes)


def chaining(value, effect=10001, link=1):
    return struct.pack('<I', value['code']) + ref(value, position=False) + struct.pack('<BBBIB', value['player'], value['location'], value.get('sequence', 0), effect, link)


def prompt(kind=11, actions=None, player=0, **fields):
    return {'kind': kind, 'player': player, 'id': 'prompt1', 'title': '选择',
            'min': 1, 'max': 1, 'cancelable': False, 'meta': {},
            'actions': actions if actions is not None else [{'id': 'a', 'kind': 'end', 'label': '结束回合'}],
            **fields}


class AiMemoryTests(unittest.TestCase):
    def setUp(self):
        self.catalog = Catalog()
        self.data = {'players': [{'id': 'human'}, {'id': 'shadow', 'ai': True, 'controller': 'human'}],
                     'zones': [{'hand': [], 'monster': [], 'spell': [], 'grave': []},
                               {'hand': [], 'monster': [], 'spell': [], 'grave': []}],
                     'turn': 2, 'turn_player': 0, 'phase_code': 4, 'lp': [6000, 7000], 'chains': []}

    def observe(self, kind, payload=b''):
        return observe(self.data, kind, payload, self.catalog)

    def snapshot(self, viewer=0):
        return snapshot_memory(self.data, viewer, self.catalog)

    def events(self, viewer=0):
        return self.snapshot(viewer)['duel_history']['events']

    def activate(self, value=None):
        value = value or card(100)
        return record_decision(self.data, prompt(actions=[{'id': 'a', 'kind': 'activate',
                               'label': '发动卡片', 'card': value, '_effect_id': 10001,
                               '_response': b'private native bytes'}]), ['a'], self.catalog)

    def test_only_derived_memory_changes_and_snapshots_are_independent(self):
        before = copy.deepcopy(self.data)
        self.observe(90, draw(0, 100))
        self.activate()
        actual = {key: value for key, value in self.data.items() if key != 'ai_memory'}
        self.assertEqual(actual, before)
        snapshot = self.snapshot()
        snapshot['recent_decisions'][0]['selected_choices'][0]['card']['id'] = 999
        snapshot['duel_history']['events'].clear()
        self.assertEqual(self.snapshot()['recent_decisions'][0]['selected_choices'][0]['card']['id'], 100)
        self.assertEqual(len(self.events()), 1)
        json.dumps(self.snapshot(), ensure_ascii=False)

    def test_draws_are_private_and_viewer_one_is_normalized(self):
        self.observe(90, draw(0, 100, 101))
        self.observe(90, draw(1, 200))
        own, opponent = self.events()
        self.assertEqual([entry['id'] for entry in own['cards']], [100, 101])
        self.assertNotIn('cards', opponent)
        other = self.events(1)
        self.assertEqual(other[0]['player'], 1)
        self.assertNotIn('cards', other[0])
        self.assertEqual(other[1]['cards'][0]['id'], 200)
        self.assertEqual(other[1]['player'], 0)

    def test_faceup_bits_do_not_publish_opponent_hand_or_deck(self):
        for location in (1, 2):
            source = card(200, 1, location, 7, 1)
            self.observe(50, move(200, source, {**source, 'sequence': 8}))
            event = self.events()[-1]
            self.assertTrue(event['card']['hidden'])
            self.assertNotIn('id', event['card'])
            if location == 1:
                self.assertNotIn('sequence', event['from'])
                self.assertNotIn('sequence', event['to'])

    def test_confirmation_recipient_permission_and_public_top(self):
        value = card(200, 1, 1, 12)
        packed = struct.pack('<I BBB', 200, 1, 1, 12)
        self.observe(31, bytes([1, 0, 1]) + packed)
        self.assertEqual(self.events()[0]['cards'], [])
        self.assertTrue(self.events()[0]['private'])
        self.assertEqual(self.events(1)[0]['cards'][0]['id'], 200)
        self.observe(30, bytes([1, 1]) + packed)
        self.assertEqual(self.events()[-1]['cards'][0]['id'], 200)
        self.assertNotIn('sequence', self.events()[-1]['cards'][0])

    def test_public_movement_history_survives_current_hidden_location(self):
        value = card(200, 1, 4, 0, 1)
        self.observe(60, struct.pack('<I', 200) + ref(value))
        self.observe(61)
        destination = card(200, 1, 2, 0, 1)
        self.observe(50, move(200, value, destination))
        self.assertEqual(self.events()[-1]['card']['id'], 200)
        self.catalog.calls.clear()
        remembered = self.snapshot()['last_summoned_cards'][0]
        self.assertTrue(remembered['hidden'])
        self.assertEqual(remembered['location'], 'Hand')
        self.assertNotIn('id', remembered)
        self.assertNotIn(200, self.catalog.calls)

    def test_cost_and_material_movement_keeps_mac_reason_names(self):
        value = card(100)
        destination = card(100, 0, 16, 0, 1)
        flags = 0x8 | 0x80 | 0x40000
        payload = struct.pack('<I', 100) + ref(value) + ref(destination) + struct.pack('<I', flags)
        self.observe(50, payload)
        event = self.events()[-1]
        self.assertEqual((event['reason'], event['reason_flags']), ('MATERIAL/COST/Fusion', flags))
        text = (ROOT / 'clients/unity/Assets/Scripts/MDPro3/Duel/YGOSharp/YGOSharpOCGWrapperEnums.cs').read_text()
        body = text.split('public enum CardReason', 1)[1].split('}', 1)[0]
        mac = tuple((int(value, 16), name) for name, value in re.findall(r'(\w+)\s*=\s*(0x[0-9a-fA-F]+)', body))
        self.assertEqual(MOVE_REASONS, mac)

    def test_sequential_moves_compact_hand_without_stale_query_fallback(self):
        first, second, target = card(100), card(101, sequence=1), card(200, 1, 4, 0, 1)
        self.data['zones'][0]['hand'] = [first, second]
        self.data['zones'][1]['monster'] = [target]
        a, b = card(100, 0, 4, 0, 1), card(101, 0, 4, 1, 1)
        self.observe(50, move(100, first, a))
        self.observe(50, move(101, {**second, 'sequence': 0}, b))
        self.observe(110, ref(b, position=False) + ref(target, position=False))
        self.assertEqual(self.events()[-1]['attacker']['id'], 101)
        self.assertEqual(self.events()[-1]['target']['id'], 200)
        self.assertEqual(self.data['zones'][0]['monster'], [])

    def test_shuffle_hand_rebuilds_own_cache_then_draw_appends(self):
        self.data['zones'][0]['hand'] = [card(100), card(101, sequence=1)]
        self.observe(33, draw(0, 101, 100))
        self.observe(90, draw(0, 102))
        self.observe(83, bytes([3]) + b''.join(ref(card(0, sequence=i), position=False) for i in range(3)))
        self.assertEqual([value['id'] for value in self.events()[-1]['cards']], [101, 100, 102])

    def test_draw_without_known_hand_count_does_not_guess_gps(self):
        self.data['zones'][0] = {}
        self.observe(90, draw(0, 100))
        self.observe(83, bytes([1]) + ref(card(0), position=False))
        self.assertTrue(self.events()[-1]['cards'][0]['hidden'])
        self.assertEqual(self.events()[0]['cards'][0]['id'], 100)

    def test_overlay_detach_invalidates_stale_material_compaction(self):
        host = card(100, 0, 4, 0, 1, materials=[300, 301])
        self.data['zones'][0]['monster'] = [host]
        material = card(300, 0, 132, 0, 0, overlay_sequence=0)
        self.observe(50, move(300, material, card(300, 0, 16, 0, 1)))
        self.observe(83, bytes([1]) + ref(material, position=False))
        self.assertTrue(self.events()[-1]['cards'][0]['hidden'])
        self.assertNotIn('id', self.events()[-1]['cards'][0])

    def test_shuffle_updates_own_tracked_hand_and_clears_deck_identity(self):
        value = card(100, 0, 4, 0, 1)
        self.observe(60, struct.pack('<I', 100) + ref(value))
        self.observe(61)
        hand = card(100)
        self.observe(50, move(100, value, hand))
        self.observe(33, draw(0, 101, 100))
        self.assertEqual(self.snapshot()['last_summoned_cards'][0]['id'], 101)
        self.observe(50, move(101, hand, card(101, 0, 1, 0, 8)))
        self.observe(32, bytes([0]))
        remembered = self.snapshot()['last_summoned_cards'][0]
        self.assertTrue(remembered['hidden'])
        self.assertNotIn('id', remembered)
        self.assertNotIn('sequence', remembered)

    def test_new_phase_clears_last_summoned_and_battle_context_like_mac(self):
        value, target = card(100, 0, 4, 0, 1), card(200, 1, 4, 1, 1)
        self.data['zones'][0]['monster'] = [value]
        self.data['zones'][1]['monster'] = [target]
        self.observe(60, struct.pack('<I', 100) + ref(value))
        self.observe(61)
        self.observe(110, ref(value, position=False) + ref(target, position=False))
        self.assertEqual(self.snapshot()['last_summoned_cards'][0]['id'], 100)
        self.assertTrue(self.snapshot()['players'][1]['under_attack'])
        self.observe(41, struct.pack('<H', 8))
        snapshot = self.snapshot()
        self.assertEqual(snapshot['summoning_cards'], [])
        self.assertEqual(snapshot['last_summoned_cards'], [])
        self.assertTrue(all(player['battle_monster'] is None and not player['under_attack'] for player in snapshot['players']))
        self.assertEqual(snapshot['duel_history']['events'][-1]['phase'], 'BattleStart')

    def test_full_announced_chain_survives_high_link_resolution(self):
        a, b = card(100), card(200, 1, 4, 2, 1)
        self.observe(70, chaining(a, 10001, 1))
        self.observe(70, chaining(b, 20002, 2))
        self.observe(50, move(200, b, card(200, 1, 16, 0, 1)))
        self.observe(72, bytes([2]))
        resolving = self.snapshot()['decision_context']['resolving_effect']
        self.assertEqual((resolving['activation_location'], resolving['activation_sequence']), ('MonsterZone', 2))
        self.assertEqual(resolving['card_text'], self.catalog.text)
        self.observe(73, bytes([2]))
        state = self.snapshot()
        self.assertEqual(state['chain_resolution_order'], [2, 1])
        self.assertEqual(len(state['chain_effects']), 2)
        self.assertIsNone(state['decision_context']['resolving_effect'])
        self.assertEqual(self.events()[-1]['resolving_chain'], 2)
        self.observe(72, bytes([1]))
        self.assertEqual(self.snapshot()['decision_context']['resolving_effect']['card_id'], 100)
        self.observe(74)
        self.assertEqual(self.snapshot()['chain_effects'], [])

    def test_pending_activation_survives_followup_and_finish_not_execution(self):
        self.activate()
        followup = prompt(15, [{'id': 'b', 'kind': 'select', 'card': card(101)}], meta={'ai_hint': 511})
        record_decision(self.data, followup, ['b'], self.catalog)
        toggles = prompt(26, [{'id': 'b', 'kind': 'select', 'card': card(101), 'selected': True}],
                         cancelable=True, meta={'overall_min': 2, 'overall_max': 3, 'finish': True})
        answer = record_decision(self.data, toggles, [], self.catalog)
        self.assertEqual(answer['answer'], {'selected': []})
        self.assertEqual(self.snapshot()['decision_context']['pending_operation']['operation'], 'activate')
        self.observe(70, chaining(card(100)))
        self.assertIsNone(self.snapshot()['decision_context']['pending_operation'])

    def test_unspecified_effect_offers_never_establish_pending_source(self):
        actions = [{'id': 'yes', 'kind': 'yes', 'card': card(100)},
                   {'id': 'no', 'kind': 'no', 'card': card(100)}]
        for description in (0, 221):
            self.activate()
            record_decision(self.data, prompt(12, actions, meta={'effect_description': description}), ['yes'], self.catalog)
            self.assertIsNone(self.snapshot()['decision_context']['pending_operation'])
            self.assertEqual(self.snapshot()['recent_decisions'][-1]['constraints']['effect'], 'effect')
        record_decision(self.data, prompt(12, actions, meta={'effect_description': 10001}), ['yes'], self.catalog)
        pending = self.snapshot()['decision_context']['pending_operation']
        self.assertEqual(pending['operation'], 'activate')
        self.assertEqual(pending['source_details']['card']['text'], self.catalog.text)
        record_decision(self.data, prompt(12, actions, meta={'effect_description': 10001}), ['no'], self.catalog)
        self.assertIsNone(self.snapshot()['decision_context']['pending_operation'])

    def test_recent_decisions_immutable_bounded_and_actor_private(self):
        offered = prompt(actions=[{'id': 'a', 'kind': 'activate', 'card': card(100), '_effect_id': 10001,
                                  '_response': b'secret'}], player='human')
        first = record_decision(self.data, offered, ['a'], self.catalog)
        offered['actions'][0]['card']['code'] = 999
        first['selected_choices'][0]['card']['id'] = 999
        self.assertEqual(self.snapshot()['recent_decisions'][0]['selected_choices'][0]['card']['id'], 100)
        self.assertEqual(self.snapshot(1)['recent_decisions'], [])
        for _ in range(20):
            record_decision(self.data, prompt(), ['a'], self.catalog)
        self.assertEqual(len(self.snapshot()['recent_decisions']), 16)
        self.assertNotIn('_response', json.dumps(self.snapshot()))

    def test_decision_deck_sequence_removed_from_choices_and_constraints(self):
        value = card(100, 0, 1, 29, 8)
        self.activate(value)
        self.assertNotIn('sequence', self.snapshot()['decision_context']['pending_operation']['source_choice']['card'])
        actions = [{'id': 'yes', 'kind': 'yes', 'card': value}, {'id': 'no', 'kind': 'no', 'card': value}]
        record_decision(self.data, prompt(12, actions, meta={'effect_description': 10001}), ['yes'], self.catalog)
        pending = self.snapshot()['decision_context']['pending_operation']
        self.assertNotIn('sequence', pending['source_details']['card'])

    def test_hidden_candidates_and_mandatory_cards_never_query_catalog(self):
        hidden = card(999, 1, 2, 0, 1)
        self.data['zones'][1]['hand'] = [hidden]
        actions = [{'id': 'a', 'kind': 'select', 'card': hidden, 'label': '秘密名字', 'description': '秘密效果'}]
        mandatory = {**hidden, 'values': [4, 0]}
        recorded = record_decision(self.data, prompt(23, actions, target=8, exact=True,
                                   meta={'mandatory': [mandatory], 'target': 8, 'exact': True}), ['a'], self.catalog)
        self.assertNotIn(999, self.catalog.calls)
        serialized = json.dumps(recorded, ensure_ascii=False)
        self.assertNotIn('999', serialized)
        self.assertNotIn('秘密', serialized)
        self.assertTrue(recorded['selected_choices'][0]['card']['hidden'])

    def test_attack_player_effects_hint_order_and_viewer_normalization(self):
        a, b = card(100, 0, 4, 0, 1), card(200, 1, 4, 1, 1)
        self.data['zones'][0]['monster'] = [a]
        self.data['zones'][1]['monster'] = [b]
        self.observe(110, ref(a, position=False) + ref(b, position=False))
        own = self.snapshot(1)['players']
        self.assertTrue(own[0]['under_attack'])
        self.assertEqual(own[0]['battle_monster']['id'], 200)
        self.assertEqual(own[0]['battle_monster']['controller'], 0)
        self.observe(165, struct.pack('<BBi', 1, 6, 42))
        self.observe(165, struct.pack('<BBi', 1, 6, 42))
        self.assertEqual(self.snapshot(1)['players'][0]['player_effects'], ['效果42'])
        self.observe(165, struct.pack('<BBi', 1, 7, 42))
        self.assertEqual(self.snapshot(1)['players'][0]['player_effects'], [])
        self.observe(2, struct.pack('<BBi', 1, 0, 24))
        self.assertFalse(any(p['under_attack'] for p in self.snapshot()['players']))
        self.assertEqual(self.events()[-1]['hint_type'], 1)
        self.assertEqual(self.events()[-1]['player'], 0)
        self.observe(40, bytes([1]))
        event = self.events(1)[-1]
        self.assertEqual((event['player'], event['lp'], event['turn']), (0, [7000, 6000], 3))

    def test_history_retention_reports_omissions_and_only_parse_failures_are_gaps(self):
        self.observe(90, draw(0, 100))
        self.data['ai_memory']['history_budget_tokens'] = 45
        for _ in range(8):
            self.observe(41, struct.pack('<H', 4))
        history = self.snapshot()['duel_history']
        self.assertGreater(history['omitted_events'], 0)
        self.assertFalse(history['complete'])
        self.assertEqual(history['unparsed_events'], 0)
        count = self.data['ai_memory']['views']['0']['total_events']
        self.observe(162, b'normal non-history reload data')
        self.observe(255, b'unknown non-history data')
        self.assertEqual(self.data['ai_memory']['views']['0']['total_events'], count)
        self.activate()
        self.observe(50, b'\x00')
        history = self.snapshot()['duel_history']
        self.assertEqual(history['unparsed_events'], 1)
        self.assertIsNone(self.snapshot()['decision_context']['pending_operation'])

    def test_history_retention_uses_mac_tokens_and_supports_large_local_budget(self):
        text = '界' * 4096
        encoded = text.encode('utf-8')
        payload = struct.pack('<H', len(encoded)) + encoded
        for _ in range(55):
            self.observe(164, payload)
        memory = self.data['ai_memory']['views']['0']
        expected = sum(count_tokens(json.dumps(event, ensure_ascii=False, separators=(',', ':'))) + 1
                       for event in memory['events'])
        self.assertEqual(memory['history_tokens'], expected)
        self.assertGreater(expected, 200000)
        self.assertEqual(len(memory['events']), 55)
        self.assertTrue(self.snapshot()['duel_history']['complete'])

    def test_malformed_frame_invalidates_identity_fallback_until_prompt(self):
        value = card(100, 0, 4, 0, 1)
        self.data['zones'][0]['monster'] = [value]
        self.observe(50, b'\x00')
        self.observe(83, bytes([1]) + ref(value, position=False))
        self.assertTrue(self.events()[-1]['cards'][0]['hidden'])
        record_decision(self.data, prompt(), ['a'], self.catalog)
        self.observe(83, bytes([1]) + ref(value, position=False))
        self.assertEqual(self.events()[-1]['cards'][0]['id'], 100)

    def test_catalog_failure_does_not_interrupt_observation(self):
        class BrokenCatalog(Catalog):
            def card(self, code):
                raise RuntimeError('metadata unavailable')
        observe(self.data, 70, chaining(card(100)), BrokenCatalog())
        self.assertEqual(self.snapshot()['duel_history']['unparsed_events'], 1)

    def test_native_start_resets_and_journal_rebuild_is_deterministic(self):
        original = copy.deepcopy(self.data)
        stream = [(4, b''), (90, draw(0, 100)), (40, bytes([0])), (41, struct.pack('<H', 4)),
                  (70, chaining(card(100))), (72, bytes([1])), (73, bytes([1])), (74, b'')]
        for kind, payload in stream:
            self.observe(kind, payload)
        replay = copy.deepcopy(original)
        for kind, payload in stream:
            observe(replay, kind, payload, self.catalog)
        self.assertEqual(self.snapshot(), snapshot_memory(replay, 0, self.catalog))
        self.assertTrue(self.snapshot()['duel_history']['complete'])
        self.activate()
        self.observe(4)
        self.assertEqual(self.snapshot()['recent_decisions'], [])
        self.assertEqual([event['event'] for event in self.events()], ['Start'])


if __name__ == '__main__':
    unittest.main()
