"""Prompt captions compared with the shipping desktop's Chinese strings."""
from .resources import resource_config
import re
import struct
import unittest

from services.game.catalog import Catalog
from services.game.native_prompt_text import ai_effect_text, event_hint, event_text, location_text
from services.game.protocol import Prompt


class NativePromptTextTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.catalog = Catalog(resource_config())
        text = (cls.catalog.database.parent / 'strings.conf').read_text(encoding='utf-8-sig')
        cls.strings = {int(match[1]): match[2].strip() for line in text.splitlines()
                       if (match := re.match(r'!system\s+(\d+)\s+(.+)', line))}

    def effect_prompt(self, description, location=2, sequence=0, context=None):
        payload = bytes([0]) + struct.pack('<I', 89631139) + bytes([0, location, sequence, 1]) + struct.pack('<I', description)
        return Prompt(12, payload, self.catalog, event_hint=context)

    def test_effect_confirmation_formats_native_location_name_event_and_trigger_followup(self):
        quoted = '「' + self.catalog.card(89631139)['name'] + '」'
        for description, system in ((0, 200), (221, 221)):
            prompt = self.effect_prompt(description, 8, 5, {'player': 1, 'action': '受到伤害时'})
            expected = self.strings[system].replace('[%ls]', self.strings[1008], 1).replace('[%ls]', quoted, 1)
            if description == 221:
                expected += '\n' + self.strings[223]
            self.assertEqual(prompt.native_title(0), '对方受到伤害时，' + expected)
            self.assertEqual(prompt.native_title(1), '我方受到伤害时，' + expected)
            self.assertEqual(prompt.encode(['0']), 1)
            self.assertEqual(prompt.encode(['1']), 0)
        # Other descriptions substitute the first card placeholder and omit
        # the event prefix, exactly as SelectEffectYn's third native branch.
        self.assertEqual(self.effect_prompt(220, context={'text': '攻击时'}).title,
                         self.strings[220].replace('[%ls]', quoted, 1))

    def test_native_location_formatting_includes_field_pendulum_and_overlay_zones(self):
        for location, sequence, system in ((1, 0, 1000), (2, 0, 1001), (4, 0, 1002),
                                            (8, 4, 1003), (8, 5, 1008), (8, 6, 1009),
                                            (8, 7, 1009), (16, 0, 1004), (32, 0, 1005),
                                            (64, 0, 1006), (128, 0, 1007)):
            with self.subTest(location=location, sequence=sequence):
                self.assertEqual(location_text({'location': location, 'sequence': sequence}, self.catalog), self.strings[system])

    def test_select_chain_keeps_event_caption_effect_descriptor_and_forcing(self):
        for forced in (False, True):
            payload = bytes([0, 1, 1]) + struct.pack('<II', 0, 0) + bytes([2, int(forced)])
            payload += struct.pack('<I', 89631139) + bytes([0, 16, 0, 1]) + struct.pack('<I', 220)
            prompt = Prompt(16, payload, self.catalog, event_hint={'system': 1606})
            self.assertEqual(prompt.title, self.strings[1606] + ('，请选择效果发动。' if forced else '，是否连锁？'))
            self.assertEqual(prompt.actions[0]['description'], self.catalog.effect(220))
            self.assertEqual(prompt.actions[0]['flag'], 2)
            self.assertEqual(prompt.actions[0]['forced'], forced)

    def test_place_caption_keeps_last_native_hint_card_and_viewer_relative_owner(self):
        payload = bytes([1, 1]) + struct.pack('<I', 0xfffffffe)
        prompt = Prompt(18, payload, self.catalog, select_message={'type': 3, 'player': 1, 'value': 89631139})
        name = self.catalog.card(89631139)['name']
        self.assertEqual(prompt.native_title(0), '请为对方的「' + name + '」选择位置。')
        self.assertEqual(prompt.native_title(1), '请为我方的「' + name + '」选择位置。')
        self.assertEqual(prompt.encode(['0']), bytes([1, 4, 0]))
        disfield = Prompt(24, payload, self.catalog)
        self.assertEqual(disfield.title, self.strings[570])

    def test_native_public_event_context_is_retained_without_hidden_names(self):
        known = self.catalog.card(89631139)['name']
        for kind, suffix in ((60, '通常召唤宣言时'), (62, '特殊召唤宣言时'), (64, '反转召唤宣言时'), (70, '被发动时')):
            payload = struct.pack('<I', 89631139) + bytes([0, 4, 0, 1])
            context = event_hint(kind, payload, self.catalog)
            self.assertEqual(event_text(context, self.catalog), '「' + known + '」' + suffix)
            if kind != 70:
                hidden = event_hint(kind, payload[:-1] + b'\x08', self.catalog)
                self.assertNotIn(known, event_text(hidden, self.catalog))
        hint = event_hint(2, struct.pack('<BBI', 1, 0, 1604), self.catalog)
        self.assertEqual(event_text(hint, self.catalog), self.strings[1604])
        self.assertIsNone(event_hint(2, struct.pack('<BBI', 3, 0, 506), self.catalog))
        self.assertEqual(event_text(event_hint(90, bytes([1, 1]), self.catalog), self.catalog, 1), '我方抽卡时')

    def test_ai_descriptors_keep_raw_system_text_and_missing_effect_identity(self):
        self.assertEqual(ai_effect_text(self.catalog, 0), 'effect')
        self.assertEqual(ai_effect_text(self.catalog, -1), 'effect')
        self.assertEqual(ai_effect_text(self.catalog, 221), self.strings[221])
        self.assertIn('[%ls]', ai_effect_text(self.catalog, 221))
        self.assertNotEqual(ai_effect_text(self.catalog, 221), self.catalog.effect(221))
        missing_system = next(number for number in range(1, 10000) if number not in self.strings)
        self.assertEqual(ai_effect_text(self.catalog, missing_system), 'hint ' + str(missing_system))
        missing_effect = 999999999
        self.assertEqual(ai_effect_text(self.catalog, missing_effect),
                         f'effect {missing_effect} (card {missing_effect >> 4}, effect {missing_effect & 15})')
        code, strings = next((code, strings) for code, strings in self.catalog._strings.items()
                             if code << 4 >= 10000 and any(strings))
        index = next(index for index, value in enumerate(strings) if value)
        self.assertEqual(ai_effect_text(self.catalog, code << 4 | index), strings[index])


if __name__ == '__main__':
    unittest.main()
