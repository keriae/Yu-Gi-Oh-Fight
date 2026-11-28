"""Regenerate the scene identity fixtures with isolated real OCG scenarios."""
import json
from pathlib import Path
import unittest

from . import test_native_board_state as native_board


FIXTURES = json.loads((Path(__file__).parents[1] / 'fixtures' / 'native-movement-identity-wire.json').read_text())['scenarios']
CARD_FIELDS = {'code', 'name', 'type', 'attribute', 'level', 'rank', 'link', 'link_marker',
               'atk', 'def', 'position', 'materials', 'location', 'sequence', 'material_index', 'player'}


def display_fields(value):
    if isinstance(value, list):
        return [display_fields(item) for item in value]
    if not isinstance(value, dict):
        return value
    result = {key: display_fields(item) for key, item in value.items()}
    return {key: item for key, item in result.items() if key in CARD_FIELDS} if 'code' in result else result


class NativeMovementIdentityFixturesTests(unittest.TestCase):
    setUpClass = classmethod(native_board.NativeBoardStateTests.setUpClass.__func__)
    setUp = native_board.NativeBoardStateTests.setUp
    tearDown = native_board.NativeBoardStateTests.tearDown
    scenario = native_board.NativeBoardStateTests.scenario
    record_native = native_board.NativeBoardStateTests.record_native
    respond = native_board.NativeBoardStateTests.respond
    pass_chains = native_board.NativeBoardStateTests.pass_chains

    def regenerate(self, key):
        fixture = FIXTURES[key]
        original = self.engine.create_puzzle

        def create(*args, **kwargs):
            kwargs['_seed'] = fixture['seed']
            return original(*args, **kwargs)

        self.engine.create_puzzle = create
        with self.record_native() as recorded, self.scenario(fixture['lua'], deck_codes=fixture['deck_codes']) as (room, before):
            after = self.respond(room, before, kind='activate', code=84013237)
            after = self.pass_chains(room, after)
            wire = [{'kind': kind, 'payload': payload.hex()} for kind, payload in recorded if kind in (30, 31, 32, 34, 39, 50, 53)]
            self.assertEqual(wire, fixture['wire'])
            for actual, expected in ((before, fixture['before']), (after, fixture['after'])):
                self.assertEqual(display_fields(actual['events']), expected['events'])
                self.assertEqual(display_fields([player['zones'] for player in actual['players']]),
                                 [player['zones'] for player in expected['players']])
            self.assertEqual(after['prompt']['kind'], 14)
            self.assertEqual(self.engine.core.errors, [])

    def test_overlay_confirmation_fixture_comes_from_independent_host_and_material_messages(self):
        self.regenerate('overlay-confirm')

    def test_shuffled_deck_confirmation_fixture_reveals_a_different_top_card(self):
        self.regenerate('deck-shuffle-confirm')

    def test_shuffled_extra_confirmation_fixture_reveals_a_different_concealed_slot(self):
        fixture = FIXTURES['extra-shuffle-confirm']
        self.assertEqual([entry['kind'] for entry in fixture['wire']], [50, 39, 31])
        moved = next(event for event in fixture['after']['events'] if event['type'] == 'move')
        revealed = next(event for event in fixture['after']['events'] if event['type'] == 'confirm')
        self.assertNotIn('card', moved, 'the actor cannot identify the opponent facedown banished source')
        replacement = next(entry['card'] for entry in revealed['cards'] if entry['at'] == moved['to'])
        original = next(entry for entry in revealed['cards'] if entry['card']['code'] == 23995346)
        self.assertEqual(replacement['code'], 56655675)
        self.assertNotEqual(original['at'], moved['to'])
        self.regenerate('extra-shuffle-confirm')


if __name__ == '__main__':
    unittest.main()
