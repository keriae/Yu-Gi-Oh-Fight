"""Native WindBot strategy, response contracts and player visibility."""
import hashlib
import json
import struct
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from services.game.catalog import Catalog
from services.game import cpu
from services.game.cpu import NativeViewer, native_action_ids
from services.game.duel import DuelEngine
from services.game.protocol import Prompt
from shared.paths import ROOT
from .resources import native_config, resource_config
from .test_protocol_parity import ProtocolCatalog, card


class WindBotResponses(unittest.TestCase):
    def prompt(self, kind, payload):
        return Prompt(kind, payload, ProtocolCatalog())

    def test_native_reply_translates_every_response_encoding(self):
        cases = [
            (13, bytes([0]) + struct.pack('<I', 10), struct.pack('<i', 0), ['1']),
            (15, bytes([0, 1, 1, 2, 2]) + card(tail=1) + card(1, tail=8), bytes([1, 1]), ['1']),
            (15, bytes([0, 1, 1, 2, 2]) + card(tail=1) + card(1, tail=8), struct.pack('<i', -1), ['2']),
            (20, bytes([0, 0, 2, 2, 2]) + card(tail=1) + card(1, tail=2), bytes([1, 1]), ['1']),
            (18, bytes([1, 2]) + struct.pack('<I', ~(1 | 256) & 0xffffffff), bytes([1, 4, 0, 1, 8, 0]), ['0', '1']),
            (18, bytes([1, 0]) + struct.pack('<I', 0xffffffff), bytes([1, 0, 0]), ['0']),
            (21, bytes([0, 3]) + card() + card(1) + card(2), bytes([1, 2, 0]), ['2', '0', '1']),
            (21, bytes([0, 3]) + card() + card(1) + card(2), struct.pack('<i', -1), ['0', '1', '2']),
            (22, bytes([0]) + struct.pack('<HHB', 0x10, 3, 2) + card() + struct.pack('<H', 1) + card(1) + struct.pack('<H', 3), struct.pack('<HH', 1, 2), ['0', '1', '1']),
            (23, bytes([0, 0]) + struct.pack('<I', 7) + bytes([1, 2, 2]) + card(value=2) + card(1, value=3) + bytes([1]) + card(2, value=2), bytes([3, 0, 0, 0]), ['0']),
            (140, bytes([0, 2]) + struct.pack('<I', 0x201), struct.pack('<i', 0x201), ['0', '1']),
        ]
        for kind, payload, response, ids in cases:
            with self.subTest(kind=kind, response=response):
                self.assertEqual(native_action_ids(self.prompt(kind, payload), response), ids)

    def test_illegal_script_reply_is_rejected_without_strategy_fallback(self):
        cases = [
            (13, bytes([0]) + struct.pack('<I', 10), struct.pack('<i', 2)),
            (15, bytes([0, 0, 1, 2, 2]) + card(tail=1) + card(1, tail=8), bytes([2, 0, 0])),
            (15, bytes([0, 0, 1, 2, 2]) + card(tail=1) + card(1, tail=8), bytes([1, 2])),
            (20, bytes([0, 0, 2, 2, 2]) + card(tail=1) + card(1, tail=2), bytes([1, 0])),
            (21, bytes([0, 3]) + card() + card(1) + card(2), bytes([1, 1, 0])),
            (25, bytes([0, 3]) + card() + card(1) + card(2), struct.pack('<i', -1)),
            (22, bytes([0]) + struct.pack('<HHB', 0x10, 3, 2) + card() + struct.pack('<H', 1) + card(1) + struct.pack('<H', 3), struct.pack('<HH', 2, 1)),
            (23, bytes([0, 0]) + struct.pack('<I', 8) + bytes([1, 2, 1]) + card(value=2) + bytes([1]) + card(1, value=4), bytes([2, 0, 0])),
            (140, bytes([0, 2]) + struct.pack('<I', 0x201), struct.pack('<i', 0x205)),
        ]
        for kind, payload, response in cases:
            with self.subTest(kind=kind), self.assertRaises(ValueError):
                native_action_ids(self.prompt(kind, payload), response)

    def test_native_surrender_is_cached_until_backend_commits_it(self):
        client = cpu._CpuClient.__new__(cpu._CpuClient)
        client.lock = threading.RLock()
        client.cursor = 0
        client.cached = None
        client.viewer = NativeViewer(1)
        calls = []
        def rpc(request):
            calls.append(request)
            return {'surrendered': True, 'responses': []}
        client._rpc = rpc
        context = {'packets': [], 'prompt': self.prompt(13, bytes([1]) + struct.pack('<I', 10))}
        for revision in (1, 2):
            with self.assertRaises(cpu.CpuSurrender): client.decision({**context, 'revision': revision})
        self.assertEqual(len(calls), 1)

    def test_nonreading_host_stdin_obeys_response_deadline(self):
        client = cpu._CpuClient.__new__(cpu._CpuClient)
        client.closed = False
        release = threading.Event()
        client.process = SimpleNamespace(stdin=SimpleNamespace(
            write=lambda line: release.wait(2), flush=lambda: None))
        client.replies = cpu.queue.Queue()
        client.close = release.set
        # Advance the deadline while the independent pipe writer is blocked.
        with patch('services.game.cpu.time.monotonic', side_effect=[0, 21]):
            with self.assertRaisesRegex(ValueError, '响应超时'):
                client._rpc({'command': 'init'})
        self.assertTrue(release.is_set())


def row(player, location, sequence, position, code=89631139):
    return struct.pack('<III4B', 16, 3, code, player, location, sequence, position)


class WindBotVisibility(unittest.TestCase):
    def test_queries_hide_deck_order_and_opponent_private_cards(self):
        viewer = NativeViewer(1)
        hidden = struct.pack('<II', 8, 0)
        for player, location, position, visible in (
            (1, 1, 8, False), (0, 1, 1, False), (1, 2, 8, True),
            (1, 64, 8, True), (0, 2, 8, False), (0, 64, 8, False),
            (0, 64, 1, True), (0, 16, 8, True), (0, 32, 8, False),
            (0, 4, 8, False), (0, 4, 1, True), (0, 8, 0x80, True),
        ):
            with self.subTest(player=player, location=location, position=position):
                source = row(player, location, 0, position)
                self.assertEqual(viewer.packet(6, bytes([player, location]) + source),
                                 bytes([6, player, location]) + (source if visible else hidden))
        # Empty field slots retain their sequence and UPDATE_CARD shares the
        # same privacy rule; masking never shifts later card records.
        empty = struct.pack('<I', 4)
        self.assertEqual(viewer.packet(6, bytes([0, 4]) + empty + row(0, 4, 1, 8)),
                         bytes([6, 0, 4]) + empty + hidden)
        self.assertEqual(viewer.packet(7, bytes([0, 2, 1]) + row(0, 2, 1, 8)),
                         bytes([7, 0, 2, 1]) + hidden)

    def test_human_prompts_and_select_hints_never_reach_computer(self):
        viewer = NativeViewer(1)
        self.assertIsNone(viewer.packet(13, bytes([0]) + struct.pack('<I', 10)))
        self.assertIsNone(viewer.packet(2, struct.pack('<BBI', 3, 0, 575)))
        own_hint = struct.pack('<BBI', 3, 1, 575)
        self.assertEqual(viewer.packet(2, own_hint), bytes([2]) + own_hint)

    def test_private_draw_shuffle_and_confirmations_are_filtered(self):
        viewer = NativeViewer(1)
        cards = struct.pack('<II', 89631139, 46986414)
        for kind in (33, 39, 90):
            self.assertEqual(viewer.packet(kind, bytes([0, 2]) + cards), bytes([kind, 0, 2]) + bytes(8))
            self.assertEqual(viewer.packet(kind, bytes([1, 2]) + cards), bytes([kind, 1, 2]) + cards)
        confirmation = bytes([0, 0, 1]) + struct.pack('<IBBB', 89631139, 0, 2, 0)
        self.assertIsNone(viewer.packet(31, confirmation))
        self.assertEqual(viewer.packet(31, bytes([1]) + confirmation[1:]), bytes([31, 1]) + confirmation[1:])

    def test_moves_and_selection_do_not_disclose_hidden_opponent_identity(self):
        viewer = NativeViewer(1)
        # Deck to hidden opponent hand; both endpoints hide identity.
        move = struct.pack('<I4B4BI', 89631139, 0, 1, 9, 8, 0, 2, 2, 8, 1)
        self.assertEqual(viewer.packet(50, move)[1:5], bytes(4))
        summon = struct.pack('<I4B', 89631139, 0, 4, 0, 1)
        self.assertEqual(viewer.packet(60, summon), bytes([60]) + summon)
        # Tribute's final byte is release value, not a visibility position.
        selection = bytes([1, 0, 1, 1, 1]) + struct.pack('<I4B', 89631139, 0, 4, 0, 1)
        self.assertEqual(viewer.packet(20, selection)[6:10], bytes(4))
        viewer.packet(6, bytes([0, 4]) + row(0, 4, 0, 1))
        self.assertEqual(viewer.packet(20, selection), bytes([20]) + selection)
        viewer.packet(6, bytes([0, 4]) + row(0, 4, 0, 8))
        self.assertEqual(viewer.packet(20, selection)[6:10], bytes(4))


class NativeWindBotDuels(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.catalog = Catalog(resource_config())
        try: cpu.native_command({})
        except ValueError as error: raise unittest.SkipTest(str(error))

    def setUp(self):
        # Existing native fixtures intentionally assign a particular core seat.
        fixed_order = patch('services.game.duel.secrets.randbelow', return_value=0)
        fixed_order.start()
        self.addCleanup(fixed_order.stop)
        self.engine = DuelEngine(native_config({'enforce_regulation': False}), self.catalog)
        if not self.engine.available: self.skipTest(self.engine.error)

    def tearDown(self):
        self.engine.close()
        cpu.close_cpu()

    def create(self, executor='Blue-Eyes', seed=42):
        preset = next((record for record in self.catalog._cpu_records
                       if record['executor'] == executor and 'deck' in record), None)
        deck = preset['deck'] if preset else self.catalog.deck('blue-eyes')
        return self.engine.create([
            {'id': 'human', 'name': 'Human', 'deck': self.catalog.deck('blue-eyes')},
            {'id': 'computer', 'name': 'Computer', 'deck': deck, 'cpu': True, 'ai': True,
             'cpu_executor': executor, 'controller': 'human'},
        ], 'cpu', {'seed': seed})

    def next_cpu_prompt(self, room):
        for _ in range(100):
            state = self.engine.duels[room]; prompt = state['prompt']
            if state['status'] != 'playing' or prompt is None: self.fail('No computer prompt')
            if prompt.player == 1: return self.engine.cpu_context(room, 'human')
            self.engine.respond(room, 'human', prompt.id, prompt.default_ids())
        self.fail('Computer never received a turn')

    def test_real_engine_preset_and_custom_native_executors_play_multiple_steps(self):
        for executor in ('Blue-Eyes', 'Lucky', 'Swordsoul'):
            with self.subTest(executor=executor):
                room = self.create(executor, 123)
                kinds, count, pid = set(), 0, None
                with patch('services.game.ai.model_decision', side_effect=AssertionError('CPU called model')):
                    for _ in range(150):
                        state = self.engine.duels[room]; prompt = state['prompt']
                        if state['status'] != 'playing' or prompt is None: break
                        if prompt.player == 1:
                            ids, note = cpu.cpu_decision(self.engine.cpu_context(room, 'human'))
                            self.assertIn('WindBot', note)
                            kinds.add(prompt.kind); count += 1
                            current = cpu._CLIENTS[room].process.pid
                            if pid is not None: self.assertEqual(current, pid)
                            pid = current
                        else: ids = prompt.default_ids()
                        self.engine.respond(room, 'human', prompt.id, ids)
                self.assertGreaterEqual(count, 15)
                self.assertIn(11, kinds)
                self.assertGreaterEqual(self.engine.duels[room]['turn'], 2)
                self.engine.close(room)
                self.assertNotIn(room, cpu._CLIENTS)

    def test_random_opening_plays_the_native_executor_from_either_core_seat(self):
        for first in (0, 1):
            with self.subTest(first=first), patch('services.game.duel.secrets.randbelow', return_value=first):
                room = self.create()
                initial = self.engine.duels[room]
                self.assertEqual(initial['players'][initial['turn_player']]['id'],
                                 'human' if first == 0 else 'computer')
                cpu_steps = 0
                for _ in range(80):
                    state = self.engine.duels[room]; prompt = state['prompt']
                    if state['status'] != 'playing' or prompt is None:
                        break
                    if state['players'][prompt.player].get('cpu'):
                        context = self.engine.cpu_context(room, 'human')
                        self.assertEqual(context['side'], 1 - first)
                        ids, _ = cpu.cpu_decision(context)
                        cpu_steps += 1
                    else:
                        ids = prompt.default_ids()
                    self.engine.respond(room, 'human', prompt.id, ids)
                    if cpu_steps >= 10 and state['turn'] >= 2:
                        break
                self.assertGreaterEqual(cpu_steps, 10)
                self.assertGreaterEqual(self.engine.duels[room]['turn'], 2)
                self.engine.close(room)

    def test_computer_first_preserves_native_player_mapping_without_model_memory(self):
        deck = next(record['deck'] for record in self.catalog._cpu_records
                    if record['executor'] == 'Blue-Eyes')
        with patch('services.game.duel.observe_ai', side_effect=AssertionError('CPU observed model memory')), \
             patch('services.game.duel.record_decision', side_effect=AssertionError('CPU wrote model memory')):
            room = self.engine.create([
                {'id': 'computer', 'name': 'Computer', 'deck': deck, 'cpu': True, 'ai': True,
                 'cpu_executor': 'Blue-Eyes', 'controller': 'human'},
                {'id': 'human', 'name': 'Human', 'deck': self.catalog.deck('blue-eyes')},
            ], 'cpu', {'seed': 42})
            with self.assertRaisesRegex(ValueError, '不提供模型上下文'):
                self.engine.ai_context(room, 'human')
            cpu_steps = 0
            for _ in range(80):
                state = self.engine.duels[room]; prompt = state['prompt']
                if state['status'] != 'playing' or prompt is None: break
                if prompt.player == 0:
                    context = self.engine.cpu_context(room, 'human')
                    self.assertEqual(context['side'], 0)
                    ids, _ = cpu.cpu_decision(context)
                    cpu_steps += 1
                else: ids = prompt.default_ids()
                self.engine.respond(room, 'human', prompt.id, ids)
            self.assertGreaterEqual(cpu_steps, 10)

    def test_repeat_paused_prompt_and_recovered_room_retain_original_decision(self):
        room = self.create()
        context = self.next_cpu_prompt(room)
        first, _ = cpu.cpu_decision(context)
        process = cpu._CLIENTS[room].process
        self.assertEqual(cpu.cpu_decision({**context, 'revision': 999})[0], first)
        self.assertEqual(cpu._CLIENTS[room].process.pid, process.pid)
        # Advance native executor memory before restoring its transport.
        self.engine.respond(room, 'human', context['prompt'].id, first)
        context = self.next_cpu_prompt(room)
        expected, _ = cpu.cpu_decision(context)
        checkpoint = json.loads(json.dumps(self.engine.export_duel(room)))
        history = context['packets']
        self.engine.close(room)
        self.assertIsNotNone(process.poll())
        self.assertNotIn(room, cpu._CLIENTS)
        self.assertEqual(self.engine.restore_duel(checkpoint), room)
        recovered = self.engine.cpu_context(room, 'human')
        self.assertEqual(recovered['packets'], history)
        self.assertEqual(cpu.cpu_decision(recovered)[0], expected)
        self.assertNotEqual(cpu._CLIENTS[room].process.pid, process.pid)

    def test_unknown_native_executor_fails_closed(self):
        room = self.create()
        context = self.next_cpu_prompt(room)
        with self.assertRaisesRegex(ValueError, 'Unknown native WindBot executor'):
            cpu.cpu_decision({**context, 'executor': 'model-or-fallback'})
        self.assertNotIn(room, cpu._CLIENTS)

    def test_host_provenance_excludes_model_implementation(self):
        proof = json.loads((ROOT / 'build/web-windbot/provenance.json').read_text())
        self.assertFalse(proof['models'])
        self.assertEqual(proof['commit'], '72fb92ad02d173aeb5a5bb06f23603d892aec9c1')
        self.assertFalse(any('Responses' in name for name in proof['sources']))
        self.assertEqual(set(proof['adapted_sources']), {'Windbot/Game/AI/DecksManager.cs'})
        sources = ROOT / 'build/web-windbot/sources'
        for name, pinned in proof['sources'].items():
            actual = hashlib.sha256((sources / name).read_bytes()).hexdigest()
            self.assertEqual(actual, proof['adapted_sources'].get(name, pinned), name)


if __name__ == '__main__':
    unittest.main()
