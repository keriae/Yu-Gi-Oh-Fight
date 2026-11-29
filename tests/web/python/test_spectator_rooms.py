"""Native public spectator views and read-only room privileges."""
import json
import threading
import unittest
from unittest.mock import patch

from services.game.catalog import Catalog
from services.game.duel import DuelEngine
from services.game.duel_clock import DuelClock
from services.game.validation import ApiError
from . import test_blue_eyes_operations as operations
from .test_multiplayer_persistence import MultiplayerPersistenceContract
from .resources import native_config, resource_config


class NativeSpectatorPrivacy(unittest.TestCase):
    scenario = operations.BlueEyesOperations.scenario
    respond = operations.BlueEyesOperations.respond
    pass_chains = operations.BlueEyesOperations.pass_chains

    @classmethod
    def setUpClass(cls):
        cls.catalog = Catalog(resource_config())

    def setUp(self):
        self.engine = DuelEngine(native_config({'enforce_regulation': False}), self.catalog)
        if not self.engine.available: self.skipTest(self.engine.error)

    def tearDown(self):
        self.engine.close()

    def test_native_spectator_hides_both_hands_decks_and_facedown_cards_without_ownership(self):
        cards = '''Debug.AddCard(38517737,0,0,LOCATION_HAND,0,POS_FACEDOWN)
Debug.AddCard(97268402,1,1,LOCATION_HAND,0,POS_FACEDOWN)
Debug.AddCard(40640057,0,0,LOCATION_MZONE,0,POS_FACEDOWN_DEFENSE)
Debug.AddCard(44095762,1,1,LOCATION_SZONE,0,POS_FACEDOWN)
Debug.AddCard(46986414,0,0,LOCATION_MZONE,1,POS_FACEUP_ATTACK)
Debug.AddCard(89631139,1,1,LOCATION_GRAVE,0,POS_FACEUP_ATTACK)
'''
        with self.scenario(cards) as (room, owner):
            before = self.engine.export_duel(room)
            spectator = self.engine.spectator_snapshot(room)
            self.assertTrue(spectator['spectator'])
            self.assertEqual(spectator['board']['viewer_side'], 0)
            for side in (0, 1):
                for name in ('hand', 'deck'):
                    self.assertTrue(spectator['players'][side]['zones'][name])
                    for card in spectator['players'][side]['zones'][name]:
                        self.assertEqual(card['code'], 0)
                        self.assertLessEqual(set(card), {'player', 'location', 'sequence', 'position', 'code'})
            self.assertEqual(spectator['players'][0]['zones']['monster'][0]['code'], 0)
            self.assertEqual(spectator['players'][1]['zones']['spell'][0]['code'], 0)
            self.assertEqual(spectator['players'][0]['zones']['monster'][1]['code'], 46986414)
            self.assertEqual(spectator['players'][1]['zones']['grave'][0]['code'], 89631139)
            self.assertEqual(spectator['prompt']['actions'], [])
            self.assertNotIn('default_actions', spectator['prompt'])
            self.assertNotIn('mandatory', spectator['prompt'])
            self.assertNotIn('caption', spectator['prompt'])
            self.assertEqual(self.engine.snapshot(room, 'player'), owner)
            self.assertEqual(self.engine.export_duel(room), before)
            with self.assertRaisesRegex(ValueError, '无权访问'): self.engine.snapshot(room, 'watcher')
            with self.assertRaisesRegex(ValueError, '无权访问'):
                self.engine.respond(room, 'watcher', owner['prompt']['id'], owner['prompt']['default_actions'])
            # The public snapshot must not rely on a valid AI-controller field
            # to hide a prompt; None is a transport sentinel, never ownership.
            player = self.engine.duels[room]['players'][self.engine.duels[room]['prompt'].player]
            player['ai'] = True
            player.pop('controller', None)
            public = self.engine.spectator_snapshot(room)['prompt']
            self.assertEqual(public['actions'], [])
            self.assertNotIn('default_actions', public)

    def test_private_native_confirmation_and_draw_metadata_do_not_enter_spectator_view(self):
        cards = '''Debug.AddCard(97268402,1,1,LOCATION_HAND,0,POS_FACEDOWN)
local c=Debug.AddCard(89631139,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
local e=Effect.CreateEffect(c)
e:SetType(EFFECT_TYPE_IGNITION)
e:SetRange(LOCATION_MZONE)
e:SetOperation(function()
  Duel.ConfirmCards(0,Duel.GetFieldGroup(1,LOCATION_HAND,0))
  Duel.Draw(0,1,REASON_EFFECT)
end)
c:RegisterEffect(e)
'''
        with self.scenario(cards) as (room, owner):
            owner = self.respond(room, owner, kind='activate', code=89631139)
            owner = self.pass_chains(room, owner)
            confirmation = next(event for event in owner['events'] if event.get('native_message') == 31)
            self.assertEqual(confirmation['cards'][0]['card']['code'], 97268402)
            self.assertTrue(next(event for event in owner['events'] if event['type'] == 'draw').get('cards'))
            spectator = self.engine.spectator_snapshot(room)
            self.assertFalse(any(event.get('native_message') == 31 for event in spectator['events']))
            self.assertNotIn(self.catalog.card(97268402)['name'], '\n'.join(spectator['log']))
            self.assertNotIn('cards', next(event for event in spectator['events'] if event['type'] == 'draw'))
            self.assertFalse(any(key.startswith('_') for event in spectator['events'] for key in event))

    def test_public_native_summon_updates_spectator_and_current_checkpoint_restores(self):
        cards = '''Debug.AddCard(40640057,0,0,LOCATION_HAND,0,POS_FACEDOWN)
Debug.AddCard(97268402,1,1,LOCATION_HAND,0,POS_FACEDOWN)
'''
        with self.scenario(cards) as (room, owner):
            owner = self.respond(room, owner, kind='summon', code=40640057)
            if owner['prompt']['kind'] == 18: owner = self.respond(room, owner, sequence=0)
            owner = self.pass_chains(room, owner)
            spectator = self.engine.spectator_snapshot(room)
            self.assertEqual(spectator['players'][0]['zones']['monster'][0]['code'], 40640057)
            self.assertEqual(spectator['players'][1]['zones']['hand'][0]['code'], 0)
            self.assertTrue(any(event.get('type') == 'summon' and event.get('card', {}).get('code') == 40640057
                                for event in spectator['events']))
            checkpoint = json.loads(json.dumps(self.engine.export_duel(room)))
            self.engine.close(room)
            self.assertEqual(self.engine.restore_duel(checkpoint), room)
            self.assertEqual(self.engine.spectator_snapshot(room), spectator)

    def test_spectator_keeps_public_events_when_it_misses_a_presentation_revision(self):
        cards = '''Debug.AddCard(40640057,0,0,LOCATION_HAND,0,POS_FACEDOWN)
Debug.AddCard(44095762,0,0,LOCATION_HAND,1,POS_FACEDOWN)
'''
        with self.scenario(cards) as (room, owner):
            self.engine.set_presentation_sync(room, True)
            owner = self.respond(room, owner, kind='summon', code=40640057)
            if owner['prompt']['kind'] == 18: owner = self.respond(room, owner, sequence=0)
            owner = self.pass_chains(room, owner)
            summon = next(event for event in self.engine.spectator_snapshot(room)['events'] if event['type'] == 'summon')
            owner = self.respond(room, owner, kind='set_spell', code=44095762)
            if owner['prompt']['kind'] == 18: owner = self.respond(room, owner, sequence=0)
            # The owner waits on each specific step. A viewer polling after both
            # inputs must still receive the earlier public summon by its ID.
            self.assertFalse(any(event['id'] == summon['id'] for event in owner['events']))
            spectator = self.engine.spectator_snapshot(room)
            self.assertIn(summon, spectator['events'])
            self.assertEqual(spectator['players'][0]['zones']['spell'][0]['code'], 0)


class SpectatorRoomPrivileges(unittest.TestCase):
    setUpClass = classmethod(MultiplayerPersistenceContract.setUpClass.__func__)
    setUp = MultiplayerPersistenceContract.setUp
    tearDown = MultiplayerPersistenceContract.tearDown
    prepare_database = MultiplayerPersistenceContract.prepare_database
    storage = MultiplayerPersistenceContract.storage
    start = MultiplayerPersistenceContract.start
    stop = MultiplayerPersistenceContract.stop
    restart = MultiplayerPersistenceContract.restart

    def custom_duel(self):
        room = self.app.create_duel([
            {'id': self.user_ids[0], 'name': 'First', 'deck': self.deck},
            {'id': self.user_ids[1], 'name': 'Second', 'deck': self.deck},
        ], 'custom', presentation_sync=True,
            custom_room={'id': 'TESTROOM', 'allow_spectators': True, 'spectators': [self.user_ids[2]]})
        return room

    def test_spectator_only_reads_public_state_and_cannot_change_actions_ai_or_presentation(self):
        room = self.custom_duel()
        spectator_id = self.user_ids[2]
        status, state, _ = self.clients[2].request('/api/duels/' + room)
        self.assertEqual(status, 200, state)
        self.assertTrue(state['spectator'])
        self.assertEqual(state['custom_room_id'], 'TESTROOM')
        self.assertTrue(state['allow_spectators'])
        self.assertTrue(all(card['code'] == 0 for player in state['players'] for card in player['zones']['hand']))
        owner = self.app.state(room, self.user_ids[0])
        self.assertTrue(owner['allow_spectators'])
        before = json.loads(json.dumps(self.app.engine.export_duel(room)))
        meta = self.app.duel_meta[room]
        for suffix, payload in (
            ('respond', {'prompt_id': state['prompt']['id'], 'revision': state['revision'], 'action_ids': ['0']}),
            ('surrender', {}), ('ai', {'prompt_id': state['prompt']['id']}), ('ai-control', {'paused': True}),
            ('presentation', {'client_id': 'viewer', 'completed_revision': state['revision'], 'paused': True}),
        ):
            with self.subTest(action=suffix):
                result = self.clients[2].request('/api/duels/' + room + '/' + suffix, 'POST', payload)
                self.assertEqual(result[0], 403, result[1])
        self.assertEqual(self.clients[2].request('/api/duels/' + room + '/presentation', 'DELETE', {'client_id': 'viewer'})[0], 403)
        self.assertEqual(self.app.engine.export_duel(room), before)
        self.assertNotIn(spectator_id, meta['users'])
        self.assertNotIn(spectator_id, meta.get('replay', {}))
        self.assertNotIn(spectator_id, meta.get('duel_feedback', {}))
        self.assertFalse(any(key[0] == spectator_id for key in meta.get('presentation_leases', {})))
        self.assertEqual(self.clients[3].request('/api/duels/' + room)[0], 404)
        for call in (
            lambda: self.app.respond(room, spectator_id, {'prompt_id': state['prompt']['id'], 'action_ids': ['0']}),
            lambda: self.app.ai_control(room, spectator_id, {'paused': True}),
            lambda: self.app.ai(room, spectator_id, {}),
            lambda: self.app.durable_command(room, spectator_id, 'surrender'),
        ):
            with self.assertRaises(ApiError) as error: call()
            self.assertEqual(error.exception.status, 403)
        self.assertEqual(self.app.engine.snapshot(room, self.user_ids[0])['prompt']['id'], owner['prompt']['id'])

    def test_spectator_long_poll_sees_player_response_and_rechecks_revoked_permission(self):
        room = self.custom_duel()
        state = self.app.state(room, self.user_ids[2])
        waiting, result = threading.Event(), []
        original = self.app.state
        def observe(duel_id, uid):
            value = original(duel_id, uid)
            if uid == self.user_ids[2]: waiting.set()
            return value
        def wait(): result.append(self.clients[2].request(f'/api/duels/{room}?since={state["revision"]}&wait=5'))
        with patch.object(self.app, 'state', side_effect=observe):
            thread = threading.Thread(target=wait); thread.start()
            self.assertTrue(waiting.wait(2))
            player = self.app.state(room, self.user_ids[0])
            actor = self.users[player['prompt']['controller']]
            actor_state = actor.request('/api/duels/' + room)[1]
            status, advanced, _ = actor.request('/api/duels/' + room + '/respond', 'POST', {
                'prompt_id': actor_state['prompt']['id'], 'revision': actor_state['revision'],
                'action_ids': actor_state['prompt']['default_actions']})
            self.assertEqual(status, 200, advanced)
            thread.join(3)
        self.assertFalse(thread.is_alive())
        self.assertEqual(result[0][0], 200, result)
        self.assertGreater(result[0][1]['revision'], state['revision'])
        self.assertTrue(result[0][1]['spectator'])
        with self.app.duel_lock:
            self.app.duel_meta[room]['spectators'] = []
            self.app.duel_meta[room]['changed'].notify_all()
        self.assertEqual(self.clients[2].request('/api/duels/' + room)[0], 404)

    def test_recovery_preserves_spectator_privileges_without_player_history_and_clock_reads_owner(self):
        room = self.custom_duel()
        spectators = list(self.app.duel_meta[room]['spectators'])
        expected = self.app.state(room, spectators[0])
        with self.app.duel_lock:
            meta = self.app.duel_meta[room]
            clock = DuelClock(meta['users'], 300)
            meta['_clock'] = clock
            clock.update(self.app.engine.snapshot(room, meta['users'][0]))
            real = self.app.engine.snapshot
            with patch.object(self.app.engine, 'snapshot', side_effect=lambda did, uid, **kw:
                              real(did, uid, **kw) if uid in meta['users'] else self.fail('Clock queried spectator as native owner')):
                clocked = self.app.state(room, spectators[0])
            self.assertIn('clock', clocked)
            meta.pop('_clock')
            meta.pop('match_clock', None)
            self.app.persist_room(room)
        self.restart(crash=True)
        recovered = self.app.state(room, spectators[0])
        self.assertTrue(recovered['spectator'])
        self.assertEqual(recovered['players'], expected['players'])
        self.assertEqual(self.app.duel_meta[room]['spectators'], spectators)
        self.assertNotIn(spectators[0], self.app.duel_meta[room].get('replay', {}))
        status, terminal, _ = self.clients[0].request('/api/duels/' + room + '/surrender', 'POST', {})
        self.assertEqual(status, 200, terminal)
        self.assertEqual(self.clients[2].request('/api/replays')[1]['items'], [])
        self.assertEqual(self.app.state(room, spectators[0])['status'], 'finished')


if __name__ == '__main__':
    unittest.main()
