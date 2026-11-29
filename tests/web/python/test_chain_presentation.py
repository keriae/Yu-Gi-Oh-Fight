"""Native GameCard identity, resolve lookahead and shader negation state."""
import json
import struct
import unittest

from services.game.duel import DuelEngine
from services.game.presentation import (
    advance_chain_resolving, chains_snapshot, presentation_snapshot,
    public_presentation, update_chain_card_states,
)


class Cards:
    def card(self, code):
        return {'code': code, 'name': 'Public activation'}
    def effect(self, description):
        return 'Native option ' + str(description)


def activate(chains, number=1, code=100, gps=(0, 4, 0, 1), **kwargs):
    payload = struct.pack('<I', code) + bytes(gps) + bytes(gps[:3]) + struct.pack('<I', 0) + bytes([number])
    return public_presentation(70, payload, chains, catalog=Cards(), **kwargs)[0]


def move(chains, source, destination, code=100):
    payload = struct.pack('<I', code) + bytes(source) + bytes(destination) + struct.pack('<I', 0)
    return public_presentation(50, payload, chains, catalog=Cards())[0]


class NativeChainInstanceTests(unittest.TestCase):
    def test_reconnected_chain_snapshots_keep_activation_controller_after_control_change(self):
        chains = []
        activation = activate(chains)
        moved = move(chains, (0, 4, 0, 1), (1, 4, 3, 1))
        chained = public_presentation(71, b'\x01', chains)[0]
        reconnected = chains_snapshot(chains)[0]
        for entry in (activation, chained, reconnected):
            self.assertEqual(entry['controller'], 0)
        self.assertEqual(reconnected['at']['player'], 1)
        self.assertEqual(chained['at']['player'], 1)
        self.assertNotIn('controller', moved)


    def test_effect_negation_survives_movement_and_solved_duplicate_link(self):
        chains = []
        activate(chains, 1)
        activate(chains, 2)
        activate(chains, 3, gps=(0, 4, 1, 1))
        public_presentation(76, b'\x02', chains)
        move(chains, (0, 4, 0, 1), (1, 16, 0, 1), code=101)
        public_presentation(73, b'\x02', chains)
        lower = public_presentation(72, b'\x01', chains)[0]
        self.assertTrue(lower['disabled_in_chain'])
        self.assertTrue(lower['card_changed'])
        self.assertFalse(lower['resolving_negation'])
        self.assertTrue(public_presentation(76, b'\x01', chains)[0]['repeated'])
        other = public_presentation(72, b'\x03', chains)[0]
        self.assertFalse(other['disabled_in_chain'])
        self.assertFalse(other['card_changed'])
        self.assertNotIn('_current_code', json.dumps(presentation_snapshot([lower])))
        self.assertNotIn('_instance_id', json.dumps(chains_snapshot(chains)))

    def test_activation_negation_suppresses_its_link_and_animates_once_on_another(self):
        chains = []
        activate(chains, 1)
        activate(chains, 2)
        public_presentation(75, b'\x02', chains)
        negated = public_presentation(72, b'\x02', chains)[0]
        self.assertTrue(negated['activation_negated'])
        self.assertFalse(negated['resolving_negation'])
        public_presentation(73, b'\x02', chains)
        lower = public_presentation(72, b'\x01', chains)[0]
        self.assertFalse(lower['activation_negated'])
        self.assertTrue(lower['effect_disabled'])
        self.assertFalse(lower['disabled_in_chain'])
        self.assertTrue(lower['resolving_negation'])
        self.assertTrue(public_presentation(76, b'\x01', chains)[0]['repeated'])
        public_presentation(74, b'', chains)
        activate(chains)
        self.assertFalse(public_presentation(72, b'\x01', chains)[0]['negated'])

    def test_overlay_materials_keep_distinct_instances_and_follow_host_and_detach(self):
        chains = []
        activate(chains, 1, gps=(0, 0x84, 2, 0))
        activate(chains, 2, gps=(0, 0x84, 2, 1))
        public_presentation(76, b'\x01', chains)
        self.assertNotIn('disabled_in_chain', chains[1])
        move(chains, (0, 4, 2, 1), (1, 4, 3, 1), code=200)
        self.assertEqual([link['at'] for link in chains], [
            {'player': 1, 'location': 0x84, 'sequence': 3, 'material_index': 0},
            {'player': 1, 'location': 0x84, 'sequence': 3, 'material_index': 1},
        ])
        move(chains, (1, 0x84, 3, 0), (1, 16, 0, 1))
        self.assertEqual(chains[0]['at'], {'player': 1, 'location': 16, 'sequence': 0})
        self.assertEqual(chains[1]['at']['material_index'], 0)
        self.assertFalse(public_presentation(76, b'\x02', chains)[0]['repeated'])

    def test_draw_moves_live_chain_with_native_deck_top_order(self):
        chains = []
        activate(chains, 1, gps=(1, 1, 9, 2))
        activate(chains, 2, gps=(1, 1, 8, 2))
        activate(chains, 3, gps=(1, 1, 7, 2))
        public_presentation(76, b'\x01', chains)
        draw = bytes([1, 2]) + struct.pack('<II', 99999999, 88888888)
        self.assertEqual(public_presentation(90, draw, chains, zone_counts={(1, 1): 10, (1, 2): 3}), [])
        self.assertEqual([(link['at']['location'], link['at']['sequence']) for link in chains], [(2, 3), (2, 4), (1, 7)])
        resolved = public_presentation(72, b'\x01', chains)[0]
        self.assertTrue(resolved['disabled_in_chain'])
        self.assertNotIn('99999999', json.dumps(presentation_snapshot([resolved])))

    def test_disabled_shader_state_animates_once_and_resets_when_card_moves(self):
        chains = []
        state = [{'monster': [{'code': 100, 'player': 0, 'location': 4, 'sequence': 0, 'position': 1, 'status': 1}]}, {}]
        activate(chains, card_states=state)
        resolved = public_presentation(72, b'\x01', chains)[0]
        self.assertTrue(resolved['effect_disabled'])
        self.assertTrue(resolved['resolving_negation'])
        self.assertFalse(resolved['disabled_in_chain'])
        self.assertTrue(chains[0]['disabled_in_chain'])
        public_presentation(74, b'', chains)
        activate(chains, card_states=state)
        move(chains, (0, 4, 0, 1), (0, 16, 0, 1))
        resolved = public_presentation(72, b'\x01', chains)[0]
        self.assertFalse(resolved['effect_disabled'])
        self.assertFalse(resolved['resolving_negation'])

    def test_hidden_query_codes_cannot_reidentify_shuffled_activation(self):
        chains = []
        activate(chains, gps=(1, 2, 0, 2))
        shuffle = bytes([1, 1]) + struct.pack('<I', 12345678)
        public_presentation(33, shuffle, chains)
        update_chain_card_states(chains, [{}, {'hand': [{'code': 100, 'location': 2, 'sequence': 0, 'position': 1, 'status': 1}]}])
        resolved = public_presentation(72, b'\x01', chains)[0]
        self.assertTrue(resolved['card_changed'])
        self.assertFalse(resolved['resolving_negation'])
        self.assertNotIn('12345678', json.dumps(presentation_snapshot([resolved])))

    def test_lookahead_marks_resolving_before_explicit_disable_until_next_solved(self):
        chains = []
        activate(chains)
        resolved = public_presentation(72, b'\x01', chains)[0]
        advance_chain_resolving(91, bytes([0]) + struct.pack('<I', 200), chains, resolved)
        advance_chain_resolving(76, b'\x01', chains, resolved)
        self.assertTrue(resolved['resolving_negation'])
        self.assertFalse(resolved['disabled_in_chain'])
        self.assertTrue(public_presentation(76, b'\x01', chains)[0]['repeated'])
        self.assertIsNone(advance_chain_resolving(73, b'\x02', chains, resolved))
        self.assertIsNone(advance_chain_resolving(76, b'\x01', chains, None))


class NativeChainPumpTests(unittest.TestCase):
    def fixture(self, wire):
        class Core:
            def __init__(self): self.wire = iter(wire)
            def step(self, pointer): return 0, next(self.wire)
            def zones(self, pointer, player): return {}
            def activate(self): pass
            def end(self, pointer): pass
        engine = DuelEngine.__new__(DuelEngine)
        engine.core, engine.catalog = Core(), Cards()
        duel = {
            'id': 'fixture', 'pointer': 1, 'mode': 'cpu', 'revision': 0,
            'status': 'playing', 'players': [{'id': 'me', 'name': 'Me'}, {'id': 'opponent', 'name': 'Opponent'}],
            'lp': [8000, 8000], 'zones': [{}, {}], 'chains': [], 'target_refs': [],
            'attached_effects': {}, 'board_flags': {}, 'initial_lp_confirmed': True,
            'log': [], 'event_log': [], 'events': [], 'step_events': [], 'event_seq': 0,
            'hint': 0, 'prompt_seq': 0, 'ai_select_hint_player': -1,
        }
        return engine, duel

    def test_disable_lookahead_survives_separate_process_step_returns(self):
        activation = struct.pack('<I', 100) + bytes([0, 4, 0, 1, 0, 4, 0]) + struct.pack('<I', 0) + b'\x01'
        engine, duel = self.fixture([b'\x46' + activation, b'\x47\x01', b'\x48\x01', b'\x4c\x01', b'\x49\x01', b'\x4a', b'\x05\x02\x00'])
        engine._advance(duel)
        resolving = next(event for event in duel['events'] if event['type'] == 'chain_resolving')
        disabled = next(event for event in duel['events'] if event['type'] == 'chain_negated')
        self.assertTrue(resolving['resolving_negation'])
        self.assertFalse(resolving['disabled_in_chain'])
        self.assertTrue(disabled['repeated'])
        self.assertLess(resolving['id'], disabled['id'])

    def test_prompt_boundary_never_mutates_an_already_published_resolving_event(self):
        activation = struct.pack('<I', 100) + bytes([0, 4, 0, 1, 0, 4, 0]) + struct.pack('<I', 0) + b'\x01'
        option = bytes([14, 0, 2]) + struct.pack('<II', 1, 2)
        engine, duel = self.fixture([b'\x46' + activation, b'\x48\x01', option, b'\x4c\x01', b'\x49\x01', b'\x4a', b'\x05\x02\x00'])
        engine._advance(duel)
        self.assertIsNotNone(duel['prompt'])
        published = json.loads(json.dumps(next(event for event in duel['events'] if event['type'] == 'chain_resolving')))
        self.assertFalse(published['resolving_negation'])
        engine._advance(duel)
        self.assertEqual(next(event for event in duel['events'] if event['type'] == 'chain_resolving'), published)
        self.assertFalse(next(event for event in duel['step_events'] if event['type'] == 'chain_negated')['repeated'])


if __name__ == '__main__':
    unittest.main()
