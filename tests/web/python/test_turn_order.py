"""Opening seats come from a server draw and survive native replay."""
import base64
import copy
import json
import unittest
from unittest.mock import patch

from services.game.duel import normalize_duel_settings
from . import test_duel as native_duel


class TurnOrderSettingsTests(unittest.TestCase):
    def test_defaults_and_custom_choices_are_validated(self):
        self.assertEqual(normalize_duel_settings()['turn_order'],'random')
        for choice in ('random','host','guest'):
            self.assertEqual(normalize_duel_settings({'turn_order':choice})['turn_order'],choice)
        for choice in ('first','Random',0,False,None,[],{}):
            with self.subTest(choice=choice), self.assertRaisesRegex(ValueError,'先后手'):
                normalize_duel_settings({'turn_order':choice})


class NativeTurnOrderTests(unittest.TestCase):
    setUpClass=classmethod(native_duel.NativeDuels.setUpClass.__func__)
    setUp=native_duel.NativeDuels.setUp
    tearDown=native_duel.NativeDuels.tearDown
    players=native_duel.NativeDuels.players

    def test_both_draw_results_start_the_correct_native_player_in_each_mode(self):
        for mode in ('cpu','ai','ai-vs-ai','match','custom'):
            for first in (0,1):
                with self.subTest(mode=mode,first=first), patch('services.game.duel.secrets.randbelow',return_value=first) as draw:
                    players=self.players()
                    if mode in ('cpu','ai','ai-vs-ai'):
                        players[1].update(ai=True,controller='one')
                    if mode=='cpu': players[1].update(cpu=True,cpu_executor='Lucky')
                    if mode=='ai-vs-ai': players[0].update(ai=True,controller='owner'); players[1]['controller']='owner'
                    original=copy.deepcopy(players)
                    room=self.engine.create(players,mode,{'seed':42})
                    try:
                        state=self.engine.snapshot(room,players[first]['id'])
                        native=self.engine.duels[room]
                        self.assertEqual((state['turn'],state['phase_code']),(1,4))
                        self.assertEqual(state['turn_player'],players[first]['id'])
                        self.assertEqual(state['players'][native['prompt'].player]['id'],players[first]['id'])
                        self.assertEqual(state['primary_player'],players[0]['id'])
                        self.assertEqual(state['settings']['turn_order'],'random')
                        draw.assert_called_once_with(2)
                        self.assertEqual(players,original)
                        for player in players:
                            view=self.engine.snapshot(room,player['id'])
                            side=next(i for i,p in enumerate(view['players']) if p['id']==player['id'])
                            self.assertEqual(view['board']['viewer_side'],side)
                            self.assertTrue(all(c['code'] for c in view['players'][side]['zones']['hand']))
                            self.assertTrue(all(c['code']==0 for c in view['players'][1-side]['zones']['hand']))
                        actor=native['players'][native['prompt'].player]
                        controller=actor.get('controller',actor['id'])
                        self.engine.respond(room,controller,native['prompt'].id,native['prompt'].default_ids())
                    finally: self.engine.close(room)

    def test_fixed_custom_choice_uses_native_seats_without_a_draw(self):
        for choice,first in (('host',0),('guest',1)):
            with self.subTest(choice=choice), patch('services.game.duel.secrets.randbelow',side_effect=AssertionError('fixed order drew')):
                room=self.engine.create(self.players(),'custom',{'turn_order':choice,'seed':42})
                self.assertEqual(self.engine.snapshot(room,'one')['turn_player'],self.players()[first]['id'])
                self.engine.close(room)
        for mode in ('cpu','ai','ai-vs-ai','match'):
            with self.subTest(mode=mode), self.assertRaisesRegex(ValueError,'只有好友房'):
                self.engine.create(self.players(),mode,{'turn_order':'host'})

    def test_computer_first_keeps_its_native_start_packet_and_original_deck(self):
        players=self.players()
        players[1].update(cpu=True,ai=True,controller='one',cpu_executor='Lucky',deck=self.catalog.deck('blue-eyes'))
        with patch('services.game.duel.secrets.randbelow',return_value=1):
            room=self.engine.create(players,'cpu',{'seed':42})
        context=self.engine.cpu_context(room,'one')
        self.assertEqual(context['side'],0)
        self.assertEqual(base64.b64decode(context['initial_packet'])[1],0)
        self.assertEqual(context['deck'],players[1]['deck'])
        self.assertEqual(self.engine.snapshot(room,'one')['board']['viewer_side'],1)

    def test_saved_native_order_is_not_drawn_again_on_restore(self):
        for mode,settings in (('match',{}),('custom',{'turn_order':'guest'})):
            with self.subTest(mode=mode), patch('services.game.duel.secrets.randbelow',return_value=1):
                room=self.engine.create(self.players(),mode,{'seed':42,**settings})
                for _ in range(4):
                    native=self.engine.duels[room]; prompt=native['prompt']
                    self.engine.respond(room,native['players'][prompt.player]['id'],prompt.id,prompt.default_ids())
                checkpoint=json.loads(json.dumps(self.engine.export_duel(room)))
                before={p['id']:self.engine.snapshot(room,p['id']) for p in self.players()}
                self.engine.close(room)
                with patch('services.game.duel.secrets.randbelow',side_effect=AssertionError('restore drew')):
                    self.engine.restore_duel(checkpoint)
                self.assertEqual(before,{p['id']:self.engine.snapshot(room,p['id']) for p in self.players()})
                self.assertEqual(self.engine.export_duel(room),checkpoint)
                self.engine.close(room)

    def test_checkpoint_without_opening_metadata_keeps_its_saved_order_and_schema(self):
        room=self.engine.create(self.players(),'match',{'seed':42})
        native=self.engine.duels[room]
        native.pop('primary_player'); native['initialization'].pop('primary_player')
        native['settings'].pop('turn_order'); native['initialization']['settings'].pop('turn_order')
        checkpoint=self.engine.export_duel(room)
        before=self.engine.snapshot(room,'one')
        self.engine.close(room)
        with patch('services.game.duel.secrets.randbelow',side_effect=AssertionError('legacy restore drew')):
            self.engine.restore_duel(checkpoint)
        self.assertEqual(self.engine.snapshot(room,'one'),before)
        self.assertEqual(self.engine.export_duel(room),checkpoint)

    def test_practice_and_puzzle_keep_the_scripted_opening(self):
        deck=self.catalog.deck('blue-eyes')
        players=[{'id':'one','name':'One','deck':deck,'starter_hand':deck['starter_hand']},
                 {'id':'two','name':'Two','deck':deck}]
        with patch('services.game.duel.secrets.randbelow',side_effect=AssertionError('scripted opening drew')):
            room=self.engine.create(players,'practice')
            state=self.engine.snapshot(room,'one')
            self.assertEqual(state['turn_player'],'one')
            self.assertEqual([c['code'] for c in state['players'][0]['zones']['hand']],deck['starter_hand'])
            self.engine.close(room)
            for method,resource in ((self.engine.create_puzzle,'puzzle-sample1'),(self.engine.create_practice,'blue-eyes')):
                room=method({'id':'one','name':'One'},resource)
                self.assertEqual(self.engine.snapshot(room,'one')['board']['viewer_side'],0)
                self.engine.close(room)
