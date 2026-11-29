"""Public display feedback must preserve order without exposing private cards."""
import copy
import json
import unittest

from services.game.duel_feedback import augment_duel_log


class DuelFeedbackTests(unittest.TestCase):
    def test_negation_order_survives_new_native_logs_and_repeated_restored_snapshots(self):
        history = {}
        state = {'log': ['回合开始', '发动效果'], 'events': [
            {'id': 1, 'type': 'chain', 'number': 1, 'card': {'code': 1, 'name': '第一张卡'}},
            {'id': 2, 'type': 'chain', 'number': 2, 'card': {'code': 2, 'name': '第二张卡'}},
            {'id': 3, 'type': 'chain_negated', 'number': 2},
            {'id': 4, 'type': 'chain_negated', 'number': 1},
            {'id': 5, 'type': 'chain_end'},
        ]}
        augment_duel_log(state, history)
        expected = ['回合开始', '发动效果', '连锁 2 · 「第二张卡」已被无效', '连锁 1 · 「第一张卡」已被无效']
        self.assertEqual(state['log'], expected)
        state['log'] = ['回合开始', '发动效果', '下个回合']
        restored = json.loads(json.dumps(history))
        for _ in range(3):
            view = copy.deepcopy(state)
            augment_duel_log(view, restored)
            self.assertEqual(view['log'], expected + ['下个回合'])
        self.assertEqual(restored['chains'], {})

    def test_missing_public_chain_name_never_uses_private_hands_or_confirmation_cards(self):
        state = {'log': [], 'players': [{'zones': {'hand': [{'code': 42, 'name': '私有手牌'}]}}],
                 'events': [{'id': 1, 'type': 'confirm', 'cards': [{'name': '私有确认'}]},
                            {'id': 2, 'type': 'chain', 'number': 1, 'card': {'code': 0, 'name': '未知卡片'}},
                            {'id': 3, 'type': 'chain_negated', 'number': 1}]}
        events = copy.deepcopy(state['events'])
        history = {}
        augment_duel_log(state, history)
        self.assertEqual(state['log'], ['连锁 1 · 已被无效'])
        self.assertEqual(state['events'], events)
        self.assertNotIn('私有', json.dumps(history, ensure_ascii=False))

    def test_native_rolling_window_overlap_retains_feedback_once_and_bounds_history(self):
        history = {}
        state = {'log': [str(i) for i in range(150)], 'events': [
            {'id': 1, 'type': 'chain_negated', 'number': 1}]}
        augment_duel_log(state, history)
        self.assertEqual(len(state['log']), 150)
        next_state = {'log': [str(i) for i in range(1, 151)], 'events': []}
        augment_duel_log(next_state, history)
        self.assertEqual(next_state['log'][-2:], ['连锁 1 · 已被无效', '150'])
        self.assertEqual(len(next_state['log']), 150)
        augment_duel_log({'log': [str(i) for i in range(1, 151)], 'events': []}, history)
        self.assertEqual(history['log'], next_state['log'])
