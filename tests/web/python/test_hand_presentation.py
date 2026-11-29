"""Native hand-arrival identities are for presentation and the owner only."""
import copy
import json
import struct
import unittest

from services.game.catalog import Catalog
from services.game.duel import DuelEngine
from services.game.presentation import presentation_snapshot, public_presentation
from . import test_blue_eyes_operations as native_operations
from .resources import native_config, resource_config


BLUE_EYES = 89631139
ALTERNATIVE = 38517737
VEILER = 97268402
MELODY = 48800175
TRADE_IN = 38120068


def native_move(code, source=(0, 1, 9, 10), destination=(0, 2, 1, 10)):
    return struct.pack('<I', code) + bytes(source + destination) + struct.pack('<I', 64)


def private_draw(player=0):
    return {'id': 9, 'type': 'draw', 'player': player, 'count': 2,
            '_owner_cards': [{'code': BLUE_EYES}, {'code': ALTERNATIVE}],
            '_owner_viewers': [player]}


class HandPresentationPrivacy(unittest.TestCase):
    def assert_no_private_fields(self, events):
        encoded = json.dumps(events)
        self.assertNotIn('_owner_', encoded)
        self.assertNotIn('_viewers', encoded)

    def test_default_decoder_cannot_publish_raw_private_move_even_in_full_replay(self):
        event = public_presentation(50, native_move(BLUE_EYES), [])[0]
        self.assertNotIn('card', event)
        self.assertNotIn('_owner_card', event)
        for viewers, omniscient in (([0], False), ([1], False), ([], True)):
            view = presentation_snapshot([event], viewers, omniscient=omniscient)
            self.assertNotIn(str(BLUE_EYES), json.dumps(view))
            self.assert_no_private_fields(view)

    def test_opt_in_move_keeps_native_identity_and_only_destination_owner_receives_it(self):
        event = {'id': 7, **public_presentation(
            50, native_move(BLUE_EYES | 0x80000000), [], hand_identity=True)[0]}
        original = copy.deepcopy(event)
        owner = presentation_snapshot([event], [0])[0]
        self.assertEqual(owner['card'], {'code': BLUE_EYES, 'player': 0,
                                        'location': 2, 'sequence': 1, 'position': 10})
        for viewers in ([1], []):
            hidden = presentation_snapshot([event], viewers)[0]
            self.assertNotIn('card', hidden)
            self.assertNotIn(str(BLUE_EYES), json.dumps(hidden))
            self.assertEqual((hidden['id'], hidden['from'], hidden['to']),
                             (owner['id'], owner['from'], owner['to']))
            self.assert_no_private_fields([hidden])
        self.assert_no_private_fields([owner])
        self.assertEqual(event, original)
        owner['card']['code'] = 0
        self.assertEqual(event, original, 'a browser view cannot mutate native event identity')

    def test_transfer_identity_is_scoped_to_receiving_player_instead_of_old_controller(self):
        event = public_presentation(50, native_move(
            ALTERNATIVE, source=(0, 1, 4, 10), destination=(1, 2, 2, 10)),
            [], hand_identity=True)[0]
        self.assertEqual(presentation_snapshot([event], [1])[0]['card']['code'], ALTERNATIVE)
        self.assertNotIn('card', presentation_snapshot([event], [0])[0])

    def test_opt_in_does_not_reveal_private_deck_set_field_or_overlay_identity(self):
        for destination in ((0, 1, 2, 10), (0, 4, 0, 10), (0, 0x82, 0, 0)):
            with self.subTest(destination=destination):
                event = public_presentation(50, native_move(
                    BLUE_EYES, source=(0, 2, 0, 10), destination=destination),
                    [], hand_identity=True)[0]
                for viewers in ([0], [1]):
                    self.assertNotIn(str(BLUE_EYES), json.dumps(presentation_snapshot([event], viewers)))

    def test_draw_projects_ordered_cards_without_changing_nonowner_event_shape(self):
        event = private_draw(1)
        original = copy.deepcopy(event)
        owner = presentation_snapshot([event], [1])[0]
        self.assertEqual(owner['cards'], [{'code': BLUE_EYES}, {'code': ALTERNATIVE}])
        for viewers in ([0], []):
            hidden = presentation_snapshot([event], viewers)[0]
            self.assertEqual(hidden, {'id': 9, 'type': 'draw', 'player': 1, 'count': 2})
            self.assert_no_private_fields([hidden])
        self.assert_no_private_fields([owner])
        owner['cards'][0]['code'] = 0
        self.assertEqual(event, original)

    def test_disabling_hand_identity_retains_public_moves_and_recipient_confirmations(self):
        class Cards:
            def card(self, code):
                return {'code': code, 'name': 'Public card'}

        hidden = public_presentation(50, native_move(BLUE_EYES), [], hand_identity=True)[0]
        public = public_presentation(50, native_move(
            ALTERNATIVE, source=(0, 16, 0, 5)), [], catalog=Cards(), hand_identity=True)[0]
        confirm = public_presentation(31, bytes((0, 0, 1)) + struct.pack('<I', BLUE_EYES)
                                      + bytes((1, 64, 0)), [], catalog=Cards())[0]
        events = [hidden, private_draw(), public, confirm]
        owner = presentation_snapshot(events, [0], hand_identity=False)
        other = presentation_snapshot(events, [1], hand_identity=False)
        self.assertNotIn('card', owner[0])
        self.assertNotIn('cards', owner[1])
        self.assertEqual(owner[2]['card']['code'], ALTERNATIVE)
        self.assertEqual(other[2]['card'], owner[2]['card'])
        self.assertEqual(owner[3]['cards'][0]['card']['code'], BLUE_EYES)
        self.assertEqual(other[3]['cards'], [])
        self.assert_no_private_fields(owner + other)


class NativeHandArrivals(unittest.TestCase):
    # Import the module, not its TestCase: unittest discovery must not run the
    # original operation tests a second time from this module's namespace.
    scenario = native_operations.BlueEyesOperations.scenario
    respond = native_operations.BlueEyesOperations.respond
    pass_chains = native_operations.BlueEyesOperations.pass_chains

    @classmethod
    def setUpClass(cls):
        cls.catalog = Catalog(resource_config())

    def setUp(self):
        self.engine = DuelEngine(native_config({'enforce_regulation': False}), self.catalog)
        if not self.engine.available:
            self.skipTest(self.engine.error)

    def tearDown(self):
        self.engine.close()

    def activate_hand_spell(self, room, state, code):
        state = self.respond(room, state, kind='activate', code=code)
        self.assertEqual(state['prompt']['kind'], 18)
        return self.respond(room, state, sequence=0)

    def test_melody_search_uses_wire_identity_despite_candidate_gps_and_hand_shuffle(self):
        cards = '''Debug.AddCard(48800175,0,0,LOCATION_HAND,0,POS_FACEDOWN)
Debug.AddCard(46986414,0,0,LOCATION_HAND,1,POS_FACEDOWN)
Debug.AddCard(97268402,0,0,LOCATION_HAND,2,POS_FACEDOWN)
for i=0,2 do Debug.AddCard(38517737,0,0,LOCATION_DECK,i,POS_FACEDOWN) end
'''
        errors = len(self.engine.core.errors)
        with self.scenario(cards) as (room, state):
            state = self.activate_hand_spell(room, state, MELODY)
            state = self.respond(room, state, code=46986414)
            state = self.pass_chains(room, state)
            self.assertEqual(state['prompt']['kind'], 15)
            selected = [next(action for action in state['prompt']['actions']
                             if action.get('card', {}).get('code') == code)
                        for code in (BLUE_EYES, ALTERNATIVE)]
            state = self.engine.respond(room, 'player', state['prompt']['id'],
                                        [action['id'] for action in selected])
            arrivals = [event for event in state['events']
                        if event['type'] == 'move' and event['to']['location'] == 2]
            self.assertEqual([event['card']['code'] for event in arrivals], [BLUE_EYES, ALTERNATIVE])
            self.assertEqual([event['to']['sequence'] for event in arrivals], [1, 2])
            self.assertNotEqual([event['from']['sequence'] for event in arrivals],
                                [action['card']['sequence'] for action in selected])
            self.assertEqual([card['code'] for card in state['players'][0]['zones']['hand']],
                             [VEILER, ALTERNATIVE, BLUE_EYES])
            # The owner did not receive CONFIRM31; MOVE alone must bind both
            # arrivals to their identities before the native hand shuffle.
            confirms = [event for event in state['events'] if event['type'] == 'confirm']
            self.assertEqual(len(confirms), 1)
            self.assertEqual(confirms[0]['cards'], [])
            other = self.engine.snapshot(room, state['players'][1]['id'])
            other_arrivals = [event for event in other['events']
                              if event['type'] == 'move' and event['to']['location'] == 2]
            self.assertTrue(all('card' not in event for event in other_arrivals))
            self.assertEqual([event['id'] for event in other_arrivals],
                             [event['id'] for event in arrivals])
            self.assertEqual([card['code'] for card in other['players'][0]['zones']['hand']], [0, 0, 0])
            disabled = self.engine.snapshot(room, 'player', _hand_presentation=False)
            self.assertTrue(all('card' not in event for event in disabled['events']
                                if event['type'] == 'move' and event['to']['location'] == 2))
            self.assertEqual(len(self.engine.core.errors), errors)

    def test_trade_in_draws_two_after_costs_and_opponent_receives_only_count(self):
        cards = '''Debug.AddCard(38120068,0,0,LOCATION_HAND,0,POS_FACEDOWN)
Debug.AddCard(89631139,0,0,LOCATION_HAND,1,POS_FACEDOWN)
Debug.AddCard(97268402,0,0,LOCATION_HAND,2,POS_FACEDOWN)
Debug.AddCard(38517737,0,0,LOCATION_DECK,0,POS_FACEDOWN)
Debug.AddCard(14558127,0,0,LOCATION_DECK,1,POS_FACEDOWN)
'''
        errors = len(self.engine.core.errors)
        with self.scenario(cards) as (room, state):
            state = self.activate_hand_spell(room, state, TRADE_IN)
            state = self.pass_chains(room, state)
            draws = [event for event in state['events'] if event['type'] == 'draw']
            self.assertEqual(len(draws), 1)
            draw = draws[0]
            self.assertEqual((draw['player'], draw['count']), (0, 2))
            self.assertEqual(draw['cards'], [{'code': BLUE_EYES}, {'code': ALTERNATIVE}])
            self.assertEqual([card['code'] for card in state['players'][0]['zones']['hand']],
                             [VEILER, BLUE_EYES, ALTERNATIVE])
            costs = [event for event in state['events'] if event['type'] == 'move'
                     and event['from']['location'] == 2]
            self.assertEqual([event['card']['code'] for event in costs], [TRADE_IN, BLUE_EYES])
            self.assertTrue(all(event['id'] < draw['id'] for event in costs))
            other = self.engine.snapshot(room, state['players'][1]['id'])
            other_draw = next(event for event in other['events'] if event['type'] == 'draw')
            self.assertEqual(other_draw, {key: draw[key] for key in ('id', 'type', 'player', 'count')})
            self.assertEqual([card['code'] for card in other['players'][0]['zones']['hand']], [0, 0, 0])
            disabled = self.engine.snapshot(room, 'player', _hand_presentation=False)
            self.assertEqual(next(event for event in disabled['events'] if event['type'] == 'draw'), other_draw)
            self.assertEqual(len(self.engine.core.errors), errors)

    def test_ai_input_excludes_animation_identity_while_native_owner_can_receive_it(self):
        deck = self.catalog.deck('blue-eyes')
        players = [{'id': f'ai:{index}', 'name': f'AI {index}', 'ai': True,
                    'controller': 'spectator', 'deck': deck} for index in (0, 1)]
        room = self.engine.create(players, 'ai-vs-ai', settings={'seed': 42})
        native = self.engine.duels[room]
        actor_id = native['players'][native['prompt'].player]['id']
        owner = self.engine.snapshot(room, actor_id)
        ai = self.engine.ai_context(room, 'spectator')
        before_animation_metadata = self.engine.snapshot(room, actor_id, _hand_presentation=False)
        spectator = self.engine.snapshot(room, 'spectator')
        self.assertEqual(ai['events'], before_animation_metadata['events'])
        self.assertEqual(ai['events'], spectator['events'])
        self.assertTrue(any('cards' in event for event in owner['events'] if event['type'] == 'draw'))
        self.assertTrue(all('cards' not in event for event in ai['events'] if event['type'] == 'draw'))
        self.assertTrue(all('cards' not in event for event in spectator['events'] if event['type'] == 'draw'))
        self.assertTrue(all(card['code'] == 0 for player in spectator['players']
                            for card in player['zones']['hand']))
        self.assertTrue(all('_owner_' not in json.dumps(view['events'])
                            for view in (owner, ai, spectator, before_animation_metadata)))
