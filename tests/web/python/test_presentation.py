import json
import struct
import unittest
from services.game.presentation import public_presentation, update_attached_effects, update_grave_inspection, attached_effects_snapshot, presentation_snapshot
from services.game.protocol import Prompt


class PublicPresentationTests(unittest.TestCase):
    def test_effect_negation_is_shared_by_links_of_one_instance_but_not_another_copy(self):
        class Cards:
            def card(self, code): return {'code': code, 'name': 'Public activation'}
        chains = []
        for number, sequence in ((1, 0), (2, 0), (3, 1)):
            payload = struct.pack('<I', 100) + bytes([0, 4, sequence, 1, 0, 4, sequence]) + struct.pack('<I', number) + bytes([number])
            public_presentation(70, payload, chains, catalog=Cards())
        first = public_presentation(76, b'\x02', chains)[0]
        self.assertFalse(first['repeated'])
        self.assertTrue(chains[0]['disabled_in_chain'])
        self.assertTrue(chains[1]['disabled_in_chain'])
        self.assertNotIn('disabled_in_chain', chains[2])
        repeated = public_presentation(76, b'\x01', chains)[0]
        self.assertTrue(repeated['repeated'])
        self.assertTrue(public_presentation(72, b'\x01', chains)[0]['negated'])
        self.assertFalse(public_presentation(72, b'\x03', chains)[0]['negated'])
        other_copy = public_presentation(76, b'\x03', chains)[0]
        self.assertFalse(other_copy['repeated'])

    def test_chain_resolve_retains_original_count_and_activation_controller_without_private_metadata(self):
        class Cards:
            def card(self, code): return {'code': code, 'name': 'Public activation'}
        chains = []
        for number, player in ((1, 0), (2, 1), (3, 0)):
            payload = struct.pack('<I', 100 + number) + bytes([player, 4, number, 1, player, 4, number]) + struct.pack('<I', 0) + bytes([number])
            public_presentation(70, payload, chains, catalog=Cards())
        self.assertEqual([link['chain_count'] for link in chains], [3, 3, 3])
        moved = struct.pack('<I', 101) + bytes([0, 4, 1, 1, 1, 4, 1, 1]) + struct.pack('<I', 0)
        public_presentation(50, moved, chains, catalog=Cards())
        for number in (3, 2):
            event = public_presentation(72, bytes([number]), chains)[0]
            self.assertEqual(event['chain_count'], 3)
            public_presentation(73, bytes([number]), chains)
        event = public_presentation(72, b'\x01', chains)[0]
        self.assertEqual(event['chain_count'], 3)
        self.assertEqual(event['links'][0]['controller'], 0)
        self.assertEqual(event['links'][0]['at']['player'], 1)
        public = presentation_snapshot([event], [1])[0]
        self.assertNotIn('_activation_at', json.dumps(public))
        self.assertEqual(public['links'][0]['card']['code'], 101)


    def test_question_hint_only_blocks_affected_viewers_grave_list_until_removed(self):
        blocked = [False, False]
        self.assertTrue(update_grave_inspection(165, struct.pack('<BBi', 1, 6, 38723936), blocked))
        self.assertEqual(blocked, [False, True])
        self.assertFalse(update_grave_inspection(165, struct.pack('<BBi', 1, 6, 38723936), blocked))
        for kind, payload in ((160, struct.pack('<BBi', 1, 7, 38723936)),
                              (165, struct.pack('<BBi', 1, 7, 38723935)),
                              (165, struct.pack('<BBi', 2, 7, 38723936)),
                              (165, struct.pack('<BBi', 1, 1, 38723936)), (165, b'')):
            self.assertFalse(update_grave_inspection(kind, payload, blocked))
        self.assertEqual(blocked, [False, True])
        self.assertTrue(update_grave_inspection(165, struct.pack('<BBi', 1, 7, 38723936), blocked))
        self.assertEqual(blocked, [False, False])
        for kind in (4, 5, 162):
            blocked[:] = [True, True]
            self.assertTrue(update_grave_inspection(kind, b'', blocked))
            self.assertEqual(blocked, [False, False])

    def test_decktop_confirmation_is_public_and_never_uses_private_confirmation_list(self):
        class Cards:
            def card(self, code): return {'code': code, 'name': 'Revealed deck card'}
        payload = bytes([1, 4]) + b''.join(
            struct.pack('<I', 89631139 + index) + bytes([1, 1, 9 - index])
            for index in range(4))
        event = {'id': 50, **public_presentation(30, payload, [], catalog=Cards())[0]}
        for viewers in ([0], [1], []):
            with self.subTest(viewers=viewers):
                view = presentation_snapshot([event], viewers)[0]
                self.assertEqual((view['native_message'], view['player'], view['count']), (30, 1, 4))
                self.assertFalse(view['list_only'])
                self.assertEqual([entry['at']['sequence'] for entry in view['cards']], [9, 8, 7, 6])
                self.assertEqual([entry['card']['code'] for entry in view['cards']],
                                 [89631139 + index for index in range(4)])
                self.assertNotIn('_viewers', view)

    def test_position_change_keeps_wire_identity_for_public_flip_before_later_query(self):
        class Cards:
            def card(self, code): return {'code': code, 'name': 'Flipped card'}
        for before, after in ((8, 1), (1, 8), (0x88, 8)):
            with self.subTest(before=before, after=after):
                payload = struct.pack('<I', 89631139) + bytes([1, 4, 2, before, after])
                event = public_presentation(53, payload, [], catalog=Cards())[0]
                self.assertEqual(event['card'], {'code': 89631139, 'name': 'Flipped card',
                                                'player': 1, 'location': 4, 'sequence': 2,
                                                'position': after})
        for location, before, after in ((4, 8, 2), (2, 8, 1), (0x84, 1, 2)):
            with self.subTest(location=location):
                payload = struct.pack('<I', 89631139) + bytes([1, location, 2, before, after])
                self.assertNotIn('card', public_presentation(53, payload, [], catalog=Cards())[0])

    def test_move_revealed_facedown_field_card_preserves_public_identity(self):
        class Cards:
            def card(self, code): return {'code': code}
        payload = struct.pack('<I', 89631139) + bytes([1, 4, 0, 0x88, 1, 2, 0, 10]) + struct.pack('<I', 0)
        event = public_presentation(50, payload, [], catalog=Cards())[0]
        self.assertEqual(event['card']['code'], 89631139)
        self.assertEqual(event['card']['location'], 2)

    def test_confirmation_keeps_native_order_and_only_recipient_receives_revealed_cards(self):
        class Cards:
            def card(self, code): return {'code': code, 'name': 'Confirmed card'}
        for count in (1, 3, 4):
            payload = bytes([0, 0, count]) + b''.join(struct.pack('<I', 89631139 + index) + bytes([1, 2, index]) for index in range(count))
            event = {'id': 41, **public_presentation(31, payload, [], catalog=Cards())[0]}
            own = presentation_snapshot([event], [0])[0]
            other = presentation_snapshot([event], [1])[0]
            spectator = presentation_snapshot([event], [])[0]
            self.assertEqual((own['type'], own['native_message'], own['count'], own['list_only']), ('confirm', 31, count, count > 3))
            self.assertEqual([card['index'] for card in own['cards']], list(range(count)))
            self.assertEqual([card['card']['code'] for card in own['cards']], [89631139 + index for index in range(count)])
            self.assertTrue(all(card['at'] == {'player': 1, 'location': 2, 'sequence': index} for index, card in enumerate(own['cards'])))
            self.assertEqual(other['cards'], [])
            self.assertEqual(spectator['cards'], [])
            self.assertEqual((other['id'], other['count']), (41, count))
            self.assertNotIn('_viewers', json.dumps([own, other, spectator]))
            self.assertNotIn('89631139', json.dumps([other, spectator]))
            self.assertEqual(presentation_snapshot([event], omniscient=True)[0], own)
            self.assertIn('_viewers', event)

    def test_chaining_and_chained_reveal_activation_card_without_a_field_model(self):
        class Cards:
            def card(self, code): return {'code': code, 'name': 'Activated hand card', 'image': '/art'}
        payload = struct.pack('<I', 89631139) + bytes([1, 2, 0, 1, 1, 2, 0]) + struct.pack('<I', 220) + b'\x01'
        chains = []
        activation = public_presentation(70, payload, chains, catalog=Cards())[0]
        self.assertEqual(activation['card']['code'], 89631139)
        self.assertEqual(activation['card']['location'], 2)
        self.assertIs(chains[0]['chained'], False)
        # Mutation of the authoritative chain must not alter its earlier event.
        public_presentation(72, b'\x01', chains)
        self.assertNotIn('resolving', activation)
        committed = public_presentation(71, b'\x01', chains, catalog=Cards())[0]
        self.assertIs(chains[0]['chained'], True)
        self.assertIs(activation['chained'], False)
        self.assertEqual((committed['type'], committed['native_message'], committed['number']), ('chain_chained', 71, 1))
        self.assertEqual(committed['at'], activation['at'])
        self.assertEqual(committed['card'], activation['card'])

    def test_activation_cost_moves_live_chain_before_chained_without_rewriting_history(self):
        class Cards:
            def card(self, code): return {'code': code}
        chains = []
        def activate(code, sequence, number):
            payload = struct.pack('<I', code) + bytes([0, 2, sequence, 10, 0, 2, sequence]) + struct.pack('<I', 0) + bytes([number])
            return public_presentation(70, payload, chains, catalog=Cards())[0]
        first = activate(1498449, 0, 1)
        second = activate(7375867, 1, 2)
        move = struct.pack('<I', 1498449) + bytes([0, 2, 0, 10, 0, 16, 0, 5]) + struct.pack('<I', 0x4080)
        public_presentation(50, move, chains, catalog=Cards())
        self.assertEqual(chains[0]['at'], {'player': 0, 'location': 16, 'sequence': 0})
        self.assertEqual(chains[1]['at'], {'player': 0, 'location': 2, 'sequence': 0})
        self.assertEqual(first['at'], {'player': 0, 'location': 2, 'sequence': 0})
        self.assertEqual(second['at'], {'player': 0, 'location': 2, 'sequence': 1})
        chained = public_presentation(71, bytes([1]), chains)[0]
        resolving = public_presentation(72, bytes([1]), chains)[0]
        self.assertEqual(chained['at'], chains[0]['at'])
        self.assertEqual(chained['card']['location'], 16)
        self.assertEqual(resolving['at'], chains[0]['at'])

    def test_detached_overlay_cost_cannot_move_its_host_chain(self):
        chains = []
        payload = struct.pack('<I', 33760966) + bytes([0, 4, 0, 1, 0, 4, 0]) + struct.pack('<I', 0) + bytes([1])
        public_presentation(70, payload, chains)
        detach = struct.pack('<I', 7375867) + bytes([0, 0x84, 0, 0, 0, 16, 0, 5]) + struct.pack('<I', 0x4080)
        public_presentation(50, detach, chains)
        self.assertEqual(chains[0]['at'], {'player': 0, 'location': 4, 'sequence': 0})

    def test_live_chains_follow_ordered_zone_insertion_and_same_zone_reordering(self):
        class Cards:
            def card(self, code): return {'code': code}
        chains = []
        for sequence in (0, 2, 3):
            payload = struct.pack('<I', 100 + sequence) + bytes([0, 16, sequence, 5, 0, 16, sequence]) + struct.pack('<I', 0) + bytes([len(chains) + 1])
            public_presentation(70, payload, chains, catalog=Cards())
        committed = public_presentation(71, bytes([2]), chains)[0]
        # An unrelated card is inserted before the live chain in the graveyard.
        insertion = struct.pack('<I', 200) + bytes([0, 2, 0, 10, 0, 16, 1, 5]) + struct.pack('<I', 0)
        public_presentation(50, insertion, chains)
        self.assertEqual([entry['at']['sequence'] for entry in chains], [0, 3, 4])
        # Moving the first grave card to the same zone applies removal then insertion.
        reorder = struct.pack('<I', 100) + bytes([0, 16, 0, 5, 0, 16, 3, 5]) + struct.pack('<I', 0)
        public_presentation(50, reorder, chains)
        self.assertEqual([entry['at']['sequence'] for entry in chains], [3, 2, 4])
        self.assertEqual([entry['card']['sequence'] for entry in chains], [3, 2, 4])
        self.assertEqual(committed['at']['sequence'], 2)

    def test_swapped_field_cards_keep_their_own_chain_numbers_and_history(self):
        class Cards:
            def card(self, code): return {'code': code}
        chains = []
        for player, sequence in ((0, 1), (1, 3)):
            payload = struct.pack('<I', 100 + player) + bytes([player, 4, sequence, 1, player, 4, sequence]) + struct.pack('<I', 0) + bytes([player + 1])
            public_presentation(70, payload, chains, catalog=Cards())
        resolving = public_presentation(72, bytes([1]), chains)[0]
        swap = struct.pack('<I', 100) + bytes([0, 4, 1, 1]) + struct.pack('<I', 101) + bytes([1, 4, 3, 1])
        public_presentation(55, swap, chains)
        self.assertEqual(chains[0]['at'], {'player': 1, 'location': 4, 'sequence': 3})
        self.assertEqual(chains[1]['at'], {'player': 0, 'location': 4, 'sequence': 1})
        self.assertEqual([entry['card']['code'] for entry in chains], [100, 101])
        self.assertEqual(resolving['at'], {'player': 0, 'location': 4, 'sequence': 1})

    def test_player_hint_attached_effects_are_public_idempotent_and_viewer_relative(self):
        class Cards:
            def card(self, code): return {'code': code, 'name': 'Effect card', 'desc': 'Public effect'}
        effects = {}
        def hint(player, kind, value):
            return update_attached_effects(165, struct.pack('<BBi', player, kind, value), effects)
        code = 89631139
        self.assertTrue(hint(0, 6, code << 4))
        self.assertFalse(hint(0, 6, code << 4))
        self.assertEqual(attached_effects_snapshot(effects, Cards(), 0)[0]['owner'], 1)
        self.assertEqual(attached_effects_snapshot(effects, Cards(), 1)[0]['owner'], 2)
        self.assertTrue(hint(1, 6, (code << 4) + 2))
        self.assertEqual(attached_effects_snapshot(effects, Cards(), 1)[0]['owner'], 3)
        self.assertFalse(update_attached_effects(160, struct.pack('<BBi', 0, 6, 46986414 << 4), effects))
        for player, kind, value in ((0, 6, 9999), (0, 6, -1), (2, 6, code << 4), (0, 1, code << 4)):
            self.assertFalse(hint(player, kind, value))
        self.assertTrue(hint(0, 7, code << 4))
        self.assertEqual(attached_effects_snapshot(effects, Cards(), 1), [{'code': code, 'owner': 1, 'card': Cards().card(code)}])
        self.assertFalse(hint(0, 7, code << 4))
        self.assertTrue(hint(1, 7, code << 4)); self.assertEqual(effects, {})

    def test_native_chain_response_metadata_and_forced_candidates_survive_decoding(self):
        class Cards:
            def effect(self,value): return str(value)
            def card(self,code): return {'code':code,'name':str(code)}
        for special,forced in ((0,False),(1,False),(1,True)):
            # player/count/spcount, two native hints, flag/forced, GPS and desc.
            payload=bytes([0,1,special])+struct.pack('<II',100,200)+bytes([0,int(forced)])+struct.pack('<I',89631139)+bytes([0,2,0,1])+struct.pack('<I',300)
            prompt=Prompt(16,payload,Cards())
            self.assertEqual(prompt.meta['special_count'],special)
            self.assertEqual(prompt.meta['forced'],forced)
            passes=[action for action in prompt.actions if action.get('kind')=='pass']
            self.assertEqual(len(passes),0 if forced else 1)
            if passes:self.assertEqual(prompt.encode([passes[0]['id']]),-1)

    def test_move_and_set_never_include_private_card_identity(self):
        code=87654321
        payload=struct.pack('<I',code)+bytes([0,2,3,1,0,8,2,8])+struct.pack('<I',32)
        event=public_presentation(50,payload,[])[0]
        self.assertEqual(event['from'],{'player':0,'location':2,'sequence':3})
        self.assertEqual(event['to'],{'player':0,'location':8,'sequence':2})
        self.assertEqual((event['from_position'],event['to_position']),(1,8))
        self.assertNotIn(str(code),json.dumps(event))
        event=public_presentation(54,struct.pack('<I',code)+bytes([0,8,2,8]),[])[0]
        self.assertEqual(event['type'],'set');self.assertNotIn(str(code),json.dumps(event))

    def test_move_cards_only_use_public_native_endpoints(self):
        class Cards:
            def card(self, code): return {'code': code, 'name': 'Public card', 'type': 1}
        code = 89631139
        def move(source, target):
            payload = struct.pack('<I', code) + bytes(source) + bytes(target) + struct.pack('<I', 0)
            return public_presentation(50, payload, [], catalog=Cards())[0]
        for source, target in (((0, 2, 0, 1), (0, 1, 0, 8)), ((1, 1, 0, 1), (1, 2, 0, 1)),
                               ((1, 4, 0, 8), (1, 32, 0, 8)), ((0, 2, 0, 1), (0, 0x84, 0, 1))):
            event = move(source, target)
            self.assertNotIn('card', event)
            self.assertNotIn(str(code), json.dumps(event))
        for source, target in (((0, 2, 0, 1), (0, 4, 2, 1)), ((0, 4, 2, 1), (0, 16, 0, 1)),
                               ((1, 4, 0, 1), (1, 1, 0, 8))):
            event = move(source, target)
            self.assertEqual(event['card']['code'], code)
            self.assertEqual(event['card']['position'], target[3])
            self.assertEqual(event['card']['location'], target[1])
            self.assertEqual((event['from_position'], event['to_position']), (source[3], target[3]))

    def test_chain_lifecycle_preserves_numbers_and_public_positions(self):
        chains=[]
        payload=struct.pack('<I',87654321)+bytes([0,8,2,1,0,8,2])+struct.pack('<I',555)+b'\x01'
        event=public_presentation(70,payload,chains)[0]
        self.assertEqual(event['number'],1);self.assertEqual(len(chains),1)
        self.assertNotIn('87654321',json.dumps(event))
        event=public_presentation(72,b'\x01',chains)[0]
        self.assertEqual(event['type'],'chain_resolving');self.assertTrue(chains[0]['resolving'])
        public_presentation(75,b'\x01',chains);self.assertTrue(chains[0]['negated'])
        public_presentation(73,b'\x01',chains);self.assertEqual(chains,[])
        public_presentation(70,payload,chains);public_presentation(74,b'',chains);self.assertEqual(chains,[])


    def test_native_random_and_lp_results_are_exact(self):
        self.assertEqual(public_presentation(131,bytes([1,3,1,6,4]),[]),[{'type':'dice','player':1,'results':[1,6,4]}])
        self.assertEqual(public_presentation(130,bytes([0,2,0,1]),[])[0]['results'],[0,1])
        event=public_presentation(91,b'\x01'+struct.pack('<I',2800),[])[0]
        self.assertEqual(event,{'type':'damage','player':1,'value':2800})

    def test_public_lp_events_preserve_the_exact_intermediate_life_value(self):
        damage = public_presentation(91, b'\x00' + struct.pack('<I', 7000), [], [8000, 8000])[0]
        recovery = public_presentation(92, b'\x00' + struct.pack('<I', 6000), [], [1000, 8000])[0]
        update = public_presentation(94, b'\x01' + struct.pack('<I', 500), [], [7000, 8000])[0]
        cost = public_presentation(100, b'\x01' + struct.pack('<I', 999), [], [7000, 500])[0]
        self.assertEqual([event['resulting_lp'] for event in (damage, recovery, update, cost)], [1000, 7000, 500, 0])


if __name__=='__main__':unittest.main()
