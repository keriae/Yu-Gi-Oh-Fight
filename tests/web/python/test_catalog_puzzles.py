"""Native puzzle-directory resources remain separate from academy practice."""
from .resources import card_database
from pathlib import Path
import tempfile
import unittest

from services.game.catalog import Catalog


class PuzzleCatalogTests(unittest.TestCase):
    def test_nested_resources_keep_unique_ids_and_source_without_solutions_or_academy(self):
        with tempfile.TemporaryDirectory() as directory:
            client = Path(directory) / 'client'
            root = client / 'Puzzle'
            for folder in (root, root / 'ExpansionA', root / 'ExpansionB', root / 'Academy'):
                folder.mkdir(parents=True, exist_ok=True)
            script = '--[[message\nAuthored question\n]]\n--[[solution\nPRIVATE SOLUTION\n]]\nDebug.AddCard(89631139,0,0,4,0,1)'
            (root / 'sample1.lua').write_text(script)
            (root / 'ExpansionA/same.lua').write_text(script)
            (root / 'ExpansionB/same.lua').write_text(script)
            (root / 'Academy/lesson.lua').write_text(script)
            outside = Path(directory) / 'outside.lua'
            outside.write_text(script)
            (root / 'escaped.lua').symlink_to(outside)
            config = {'client_dir': str(client), 'card_database': str(card_database())}
            catalog = Catalog(config)
            resources = catalog.puzzles()
            self.assertEqual(len(resources), 3)
            self.assertEqual(len({item['id'] for item in resources}), 3)
            self.assertEqual({item['source'] for item in resources}, {'Puzzle', 'ExpansionA', 'ExpansionB'})
            self.assertTrue(all(item['description'] == 'Authored question' for item in resources))
            self.assertTrue(all(item['name'] in ('sample1', 'same') for item in resources))
            self.assertEqual(next(item['id'] for item in resources if item['name'] == 'sample1'), 'puzzle-sample1')
            self.assertTrue(catalog.deck('ryzeal')['practice_available'])
            self.assertNotIn('ryzeal', {item['id'] for item in resources})
            self.assertEqual(catalog.puzzle_source('ryzeal').name, 'ryzeal.lua')


if __name__ == '__main__':
    unittest.main()
