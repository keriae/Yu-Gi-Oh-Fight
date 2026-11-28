"""AI watch decks remain independent in native input, recovery, and replays."""
from collections import Counter
import copy
import unittest
from unittest.mock import patch

from . import test_multiplayer_persistence as persistence_fixture


class AiDuelDeckPersistenceTests(unittest.TestCase):
    # Reuse the isolated HTTP/native fixture without inheriting its test suite.
    setUpClass = classmethod(persistence_fixture.MultiplayerPersistenceContract.setUpClass.__func__)
    setUp = persistence_fixture.MultiplayerPersistenceContract.setUp
    tearDown = persistence_fixture.MultiplayerPersistenceContract.tearDown
    prepare_database = persistence_fixture.MultiplayerPersistenceContract.prepare_database
    storage = persistence_fixture.MultiplayerPersistenceContract.storage
    start = persistence_fixture.MultiplayerPersistenceContract.start
    stop = persistence_fixture.MultiplayerPersistenceContract.stop
    restart = persistence_fixture.MultiplayerPersistenceContract.restart
    state = persistence_fixture.MultiplayerPersistenceContract.state
    step = persistence_fixture.MultiplayerPersistenceContract.step

    def create_watch(self):
        normals = [card['code'] for card in self.catalog.cards.values()
                   if card['type'] == 0x11 and card['level'] == 4
                   and card['atk'] >= 1700 and not card['alias']]
        self.assertGreaterEqual(len(normals), 30)
        decks = []
        for side in range(2):
            codes = normals[side * 14:(side + 1) * 14]
            status, deck, _ = self.clients[0].request('/api/decks', 'POST', {
                'name': f'AI seat {side}',
                'main': [code for code in codes for _ in range(3)][:40],
                'extra': [], 'side': [normals[28 + side]],
            })
            self.assertEqual(status, 201, deck)
            decks.append(deck)
        status, profile, _ = self.clients[0].request('/api/profiles/default', 'PUT', {
            'deck_id': decks[0]['id'],
        })
        self.assertEqual(status, 200, profile)
        with patch('services.game.duel.secrets.randbelow', return_value=1):
            status, created, _ = self.clients[0].request('/api/duels', 'POST', {
                'mode': 'ai-vs-ai', 'deck_id': decks[0]['id'],
                'deck_a_id': decks[0]['id'], 'deck_b_id': decks[1]['id'],
                'profile_a_id': 'default', 'profile_id': 'default',
                'ai_local_a': True, 'ai_local': True, 'settings': {'seed': 42},
            })
        self.assertEqual(status, 201, created)
        self.assertEqual(self.clients[0].request('/api/profiles/default')[1], profile)
        return created['duel_id'], decks

    def core_decks(self, room, decks):
        state = self.state(room)
        return list(decks) if state['players'][0]['id'] == state['primary_player'] else list(reversed(decks))

    def assert_submitted_decks(self, room, decks):
        players = self.state(room)['players']
        self.assertNotEqual(players[0]['id'], players[1]['id'])
        for side, deck in enumerate(self.core_decks(room, decks)):
            status, submitted, _ = self.clients[0].request(
                f'/api/duels/{room}/deck?player={players[side]["id"]}')
            self.assertEqual(status, 200, submitted)
            self.assertEqual(submitted['player_index'], side)
            self.assertEqual(submitted['player'], players[side]['id'])
            self.assertEqual({key: submitted[key] for key in ('name', 'main', 'extra', 'side')},
                             {key: deck[key] for key in ('name', 'main', 'extra', 'side')})
        self.assertEqual(self.clients[1].request(f'/api/duels/{room}/deck')[0], 404)

    def test_same_profile_uses_distinct_native_decks_and_each_ai_context(self):
        room, decks = self.create_watch()
        core_decks = self.core_decks(room, decks)
        initial = self.app.engine.export_duel(room)['initialization']['players']
        for side, player in enumerate(initial):
            self.assertEqual(player['profile']['id'], 'default')
            self.assertEqual(player['deck']['id'], core_decks[side]['id'])
            view = self.app.engine.snapshot(room, player['id'])
            hand = view['players'][side]['zones']['hand']
            self.assertTrue(hand)
            self.assertTrue(all(card['code'] in core_decks[side]['main'] for card in hand))
            self.assertTrue(all(card['code'] == 0 for card in view['players'][side ^ 1]['zones']['hand']))
        self.assert_submitted_decks(room, decks)
        seen = set()
        for _ in range(40):
            state = self.state(room)
            self.assertEqual(state['status'], 'playing')
            side = next(index for index, player in enumerate(state['players'])
                        if player['id'] == state['prompt']['player'])
            status, context, _ = self.clients[0].request(f'/api/duels/{room}/ai-context')
            self.assertEqual(status, 200, context)
            self.assertEqual(context['board']['viewer_side'], side)
            self.assertEqual(context['ai_profile_id'], 'default')
            self.assertEqual({card['id']: card['copies'] for card in context['mac_state']['own_deck_main']},
                             dict(Counter(core_decks[side]['main'])))
            seen.add(side)
            if len(seen) == 2:
                break
            self.step(room)
        self.assertEqual(seen, {0, 1})
        self.assertEqual(self.app.engine.core.errors, [])

    def test_selected_decks_survive_library_changes_crash_and_terminal_replay(self):
        room, decks = self.create_watch()
        for _ in range(3):
            self.step(room)
        checkpoint = copy.deepcopy(self.app.engine.export_duel(room))
        saved = next(item for item in self.app.storage.active_duels() if item['id'] == room)
        self.assertEqual(saved['engine'], checkpoint)
        expected = [{key: deck[key] for key in ('name', 'main', 'extra', 'side')}
                    for deck in self.core_decks(room, decks)]
        self.assertEqual(saved['meta']['owner_decks'][self.user_ids[0]], expected)
        status, updated, _ = self.clients[0].request('/api/decks/' + decks[0]['id'], 'PUT', {
            'name': 'Changed after launch', 'main': decks[1]['main'],
        })
        self.assertEqual(status, 200, updated)
        self.assertEqual(self.clients[0].request('/api/decks/' + decks[1]['id'], 'DELETE')[0], 200)
        self.assert_submitted_decks(room, decks)
        self.restart(crash=True)
        self.assertEqual(self.app.recovery_report, {'restored': 1, 'interrupted': 0})
        self.assertEqual(self.app.engine.export_duel(room), checkpoint)
        self.assert_submitted_decks(room, decks)
        status, final, _ = self.clients[0].request(f'/api/duels/{room}/surrender', 'POST', {})
        self.assertEqual(status, 200, final)
        self.assertEqual((final['status'], final['end_reason']), ('finished', 'spectator_stop'))
        self.assertEqual(self.app.storage.active_duels(), [])
        status, replay, _ = self.clients[0].request('/api/replays/' + room)
        self.assertEqual(status, 200, replay)
        self.assertEqual(replay['decks'], expected)
        self.assertEqual(self.clients[1].request('/api/replays/' + room)[0], 404)
        self.restart()
        self.assertEqual(self.clients[0].request('/api/replays/' + room)[1]['decks'], expected)
        self.assertIsNone(self.clients[0].request('/api/session')[1]['active_duel_id'])
        self.assertEqual(self.app.engine.core.errors, [])
