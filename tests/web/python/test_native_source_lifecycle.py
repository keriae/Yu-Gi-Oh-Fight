"""A missing puzzle source must release its newly allocated native duel."""
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from services.game.catalog import Catalog
from services.game.duel import DuelEngine
from .resources import native_config, resource_config


SOURCE = '''Debug.ReloadFieldBegin(DUEL_ATTACK_FIRST_TURN+DUEL_SIMPLE_AI,5)
Debug.SetPlayerInfo(0,8000,0,0)
Debug.SetPlayerInfo(1,8000,0,0)
Debug.AddCard(89631139,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
Debug.AddCard(46986414,1,1,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
Debug.ReloadFieldEnd()
aux.BeginPuzzle()
'''


class NativeSourceLifecycleTests(unittest.TestCase):
    def test_missing_source_releases_only_the_failed_puzzle_and_permits_retry(self):
        catalog = Catalog(resource_config())
        engine = DuelEngine(native_config({'enforce_regulation': False, 'max_duels': 2}), catalog)
        if not engine.available:
            self.skipTest(engine.error)
        user = {'id': 'one', 'name': 'Source lifecycle'}
        try:
            with tempfile.TemporaryDirectory() as directory:
                valid = Path(directory) / 'valid.lua'
                valid.write_text(SOURCE)
                missing = Path(directory) / 'missing.lua'
                catalog._puzzle_sources['source-existing'] = valid
                catalog._puzzle_sources['source-failure'] = missing
                # Academy practice uses the same native source loader.
                catalog._puzzle_sources['blue-eyes'] = missing
                existing = engine.create_puzzle(user, 'source-existing')
                pointer = engine.duels[existing]['pointer']
                for method, key in ((engine.create_puzzle, 'source-failure'),
                                    (engine.create_practice, 'blue-eyes')):
                    with self.subTest(method=method.__name__):
                        with patch.object(engine.core, 'end', wraps=engine.core.end) as end:
                            with self.assertRaises(FileNotFoundError):
                                method(user, key)
                            self.assertEqual(end.call_count, 1)
                            self.assertNotEqual(end.call_args.args[0], pointer)
                        self.assertEqual(set(engine.duels), {existing})
                        self.assertEqual(engine.snapshot(existing, user['id'])['status'], 'playing')
                missing.write_text(SOURCE)
                created = engine.create_puzzle(user, 'source-failure')
                self.assertEqual(set(engine.duels), {existing, created})
                self.assertEqual(engine.snapshot(created, user['id'])['status'], 'playing')
        finally:
            engine.close()


if __name__ == '__main__':
    unittest.main()
