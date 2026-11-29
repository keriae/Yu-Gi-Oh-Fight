"""Durable native room checkpoints: deterministic replay, privacy and rejection."""
from .resources import resource_config, native_config
import copy
import json
import unittest
from unittest.mock import patch

from services.game.catalog import Catalog
from services.game.duel import DuelEngine
from services.game.protocol import Prompt


class NativeRecoveryTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.catalog=Catalog(resource_config())
        normals=[card['code'] for card in cls.catalog.cards.values()
                 if card['type']==0x11 and card['level']==4 and card['atk']>=1700 and not card['alias']][:14]
        cls.deck={'main':([code for code in normals for _ in range(3)])[:40],'extra':[],'side':[]}

    def setUp(self):
        config=native_config({'enforce_regulation':False})
        self.engine=DuelEngine(config,self.catalog)
        if not self.engine.available: self.skipTest(self.engine.error)

    def tearDown(self): self.engine.close()

    def players(self):
        return [{'id':'one','name':'玩家一','deck':copy.deepcopy(self.deck)},
                {'id':'two','name':'玩家二','deck':copy.deepcopy(self.deck)}]

    def play(self,room,count):
        for _ in range(count):
            duel=self.engine.duels[room]
            if duel['status']!='playing': break
            prompt=duel['prompt']; player=duel['players'][prompt.player]
            self.engine.respond(room,player.get('controller',player['id']),prompt.id,prompt.default_ids())

    def roundtrip(self,room):
        checkpoint=json.loads(json.dumps(self.engine.export_duel(room)))
        before={player['id']:self.engine.snapshot(room,player['id']) for player in self.engine.duels[room]['players']}
        self.engine.close(room)
        self.assertEqual(self.engine.restore_duel(checkpoint),room)
        after={player['id']:self.engine.snapshot(room,player['id']) for player in self.engine.duels[room]['players']}
        self.assertEqual(before,after)
        self.assertEqual(self.engine.export_duel(room),checkpoint)
        return checkpoint

    def test_live_combo_restores_both_views_and_continues_with_same_prompts(self):
        players=self.players()
        players[0]['deck']=self.catalog.deck('ryzeal')
        players[1]['deck']=self.catalog.deck('blue-eyes')
        room=self.engine.create(players,settings={'seed':42})
        self.engine.set_presentation_sync(room,True)
        self.play(room,35)
        checkpoint=self.roundtrip(room)
        self.assertGreater(len(checkpoint['journal']),10)
        self.assertTrue(checkpoint['presentation_sync'])
        self.play(room,10)
        self.assertGreater(len(self.engine.export_duel(room)['journal']),len(checkpoint['journal']))
        for player in self.engine.duels[room]['players']:
            state=self.engine.snapshot(room,player['id'])
            for opponent in state['players']:
                if opponent['id']!=player['id']:
                    self.assertTrue(all(card['code']==0 for card in opponent['zones']['hand']))

    def test_natural_win_and_surrender_restore_terminal_results(self):
        room=self.engine.create(self.players())
        self.play(room,240)
        state=self.engine.snapshot(room,'one')
        self.assertEqual((state['status'],state['end_reason']),('finished','native'))
        self.roundtrip(room)
        self.engine.close(room)
        room=self.engine.create(self.players())
        self.play(room,3)
        self.engine.surrender(room,'two')
        checkpoint=self.roundtrip(room)
        self.assertEqual(checkpoint['journal'][-1],{'command':'surrender','user_id':'two'})
        self.assertEqual(self.engine.snapshot(room,'one')['winner'],'one')

    def test_puzzle_and_academy_preserve_native_seed_and_ai_identity(self):
        for kind,resource in [('puzzle','puzzle-sample1'),('practice','ryzeal')]:
            with self.subTest(kind=kind):
                method=self.engine.create_puzzle if kind=='puzzle' else self.engine.create_practice
                room=method({'id':'one','name':'玩家一'},resource)
                self.play(room,8)
                checkpoint=self.roundtrip(room)
                self.assertEqual(checkpoint['initialization']['kind'],kind)
                self.assertTrue(checkpoint['initialization']['source_fingerprint'])
                self.engine.close(room)

    def test_private_seed_and_input_validation_do_not_mutate_state(self):
        room=self.engine.create(self.players())
        snapshot=self.engine.snapshot(room,'one')
        self.assertNotIn('seed',snapshot['settings'])
        self.assertNotIn('initialization',snapshot)
        before=self.engine.export_duel(room)
        snapshot=self.engine.snapshot(room,snapshot['prompt']['controller'])
        prompt=snapshot['prompt']
        self.engine.validate_response(room,prompt['controller'],prompt['id'],prompt['default_actions'])
        self.assertEqual(self.engine.export_duel(room),before)
        for user,pid,ids in [('outsider',prompt['id'],prompt['default_actions']),
                             (prompt['controller'],'stale',prompt['default_actions']),
                             (prompt['controller'],prompt['id'],['forged'])]:
            with self.assertRaises(ValueError): self.engine.validate_response(room,user,pid,ids)
        self.assertEqual(self.engine.export_duel(room),before)
        self.assertEqual(before['journal'],[])
        self.assertIsInstance(before['initialization']['seed'],int)

    def test_changed_rules_and_tampered_journal_fail_closed(self):
        room=self.engine.create(self.players(),settings={'seed':42})
        self.play(room,5)
        checkpoint=self.engine.export_duel(room)
        self.engine.close(room)
        changed=copy.deepcopy(checkpoint); changed['resources_fingerprint']='other-rules'
        with self.assertRaisesRegex(ValueError,'版本已变化'): self.engine.restore_duel(changed)
        self.assertNotIn(room,self.engine.duels)
        changed=copy.deepcopy(checkpoint); changed['journal'][0]['action_ids']=['forged']
        with self.assertRaises(ValueError): self.engine.restore_duel(changed)
        self.assertNotIn(room,self.engine.duels)
        self.assertEqual(self.engine.restore_duel(checkpoint),room)

    def test_native_retry_is_journaled_and_replayed_before_next_accepted_move(self):
        room=self.engine.create(self.players(),settings={'seed':42})
        prompt=self.engine.duels[room]['prompt']
        # Exercise the native MSG_RETRY branch, independently of Python's
        # stricter action validation: the actual core receives an invalid wire
        # command, returns rejection and retains the current legal prompt.
        encode=Prompt.encode
        def retry_encoding(value,ids):
            return 2147483647 if ids==['native-retry'] else encode(value,ids)
        with patch.object(Prompt,'encode',retry_encoding):
            with self.assertRaisesRegex(ValueError,'拒绝了选择'):
                self.engine.respond(room,self.engine.duels[room]['players'][prompt.player]['id'],prompt.id,['native-retry'])
            self.assertEqual(self.engine.export_duel(room)['journal'][0]['outcome'],'rejected')
            self.play(room,3)
            self.roundtrip(room)

    def test_expired_live_room_remains_available_for_durable_interrupted_settlement(self):
        room=self.engine.create(self.players())
        self.engine.duels[room]['last_active']-=7201
        self.engine._expire()
        self.assertIn(room,self.engine.duels)
        state=self.engine.snapshot(room,'one')
        self.assertEqual((state['status'],state['winner'],state['end_reason']),('finished',None,'timeout'))
        checkpoint=self.roundtrip(room)
        self.assertEqual(checkpoint['journal'][-1],{'command':'interrupt','reason':'timeout'})

    def test_restoring_a_room_does_not_expire_other_rooms(self):
        room=self.engine.create(self.players())
        checkpoint=self.engine.export_duel(room)
        self.engine.close(room)
        other=self.engine.create(self.players())
        self.engine.duels[other]['last_active']-=7201
        self.assertEqual(self.engine.restore_duel(checkpoint),room)
        self.assertEqual(self.engine.snapshot(other,'one')['status'],'playing')

    def test_lower_capacity_and_stricter_new_game_policy_do_not_abort_saved_rooms(self):
        players=self.players()
        banned=next(code for code,limit in self.catalog.limits.items() if limit==0 and code in self.catalog.cards
                    and not self.catalog.cards[code]['type']&(0x40|0x2000|0x800000|0x4000000|0x4000))
        players[0]['deck']['main'][0]=banned
        with self.assertRaisesRegex(ValueError,'超过允许张数'):
            self.catalog.validate_deck(players[0]['deck'],regulation=True)
        rooms=[self.engine.create(players),
               self.engine.create_puzzle({'id':'puzzle-user','name':'残局玩家'},'puzzle-sample1'),
               self.engine.create_practice({'id':'practice-user','name':'学院玩家'},'ryzeal')]
        checkpoints=[self.engine.export_duel(room) for room in rooms]
        config={**self.engine.config,'max_duels':1,'enforce_regulation':True}
        self.engine.close()
        self.engine=DuelEngine(config,self.catalog)
        for checkpoint in checkpoints:
            self.assertEqual(self.engine.restore_duel(checkpoint),checkpoint['id'])
            self.assertEqual(self.engine.duels[checkpoint['id']]['status'],'playing')
        self.assertEqual(len(self.engine.duels),3)
        with self.assertRaisesRegex(ValueError,'房间已满'): self.engine.create(self.players())
        self.engine.close()
        with self.assertRaisesRegex(ValueError,'超过允许张数'): self.engine.create(players)

    def test_terminal_state_survives_ttl_until_server_can_commit_settlement(self):
        room=self.engine.create(self.players())
        self.play(room,3)
        self.engine.surrender(room,'two')
        checkpoint=self.engine.export_duel(room)
        self.engine.duels[room]['last_active']-=7201
        self.engine._expire()
        self.assertIn(room,self.engine.duels)
        self.assertEqual(self.engine.export_duel(room),checkpoint)
        self.assertEqual(self.engine.snapshot(room,'one')['winner'],'one')


if __name__=='__main__': unittest.main()
