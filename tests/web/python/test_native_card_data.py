"""Card identities that cannot be represented by the SQL packed series field."""
import unittest

from services.game.catalog import Catalog, native_setcodes
from services.game.duel import DuelEngine
from shared.rules.abi import CardData
from . import test_blue_eyes_operations as operations
from .resources import native_config, resource_config


class NativeCardDataTests(unittest.TestCase):
    scenario = operations.BlueEyesOperations.scenario
    respond = operations.BlueEyesOperations.respond
    pass_chains = operations.BlueEyesOperations.pass_chains

    @classmethod
    def setUpClass(cls):
        cls.catalog = Catalog(resource_config())

    def setUp(self):
        self.engine = DuelEngine(native_config({'enforce_regulation': False}), self.catalog)
        if not self.engine.available:
            self.skipTest(self.engine.error)

    def tearDown(self):
        self.engine.close()

    def test_publisher_five_series_reach_native_card_reader(self):
        expected = [0x8f, 0x54, 0x59, 0x82, 0x13a] + [0] * 11
        for code in (8512558, 55088578):
            with self.subTest(code=code):
                record = CardData.from_buffer_copy(self.engine.core.card_records[code])
                self.assertEqual(list(record.setcodes), expected)

    def test_series_override_uses_card_identity_and_signed_packed_values(self):
        self.assertEqual(native_setcodes({'code': 8512558, 'setcode': 0}),
                         (0x8f, 0x54, 0x59, 0x82, 0x13a))
        self.assertEqual(native_setcodes({'code': 89631139, 'setcode': 0x8200590054008f}),
                         (0x8f, 0x54, 0x59, 0x82))
        self.assertEqual(native_setcodes({'code': 1, 'setcode': (0xfabc << 48) - (1 << 64)}),
                         (0xfabc,))
        self.assertIn('拟声', self.catalog.native_set_names(self.catalog.card(8512558)))

    def test_real_core_recognizes_fifth_series_in_card_script(self):
        cards = '''local c=Debug.AddCard(89631139,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
local a=Debug.AddCard(8512558,0,0,LOCATION_GRAVE,0,POS_FACEUP_ATTACK)
local b=Debug.AddCard(55088578,0,0,LOCATION_GRAVE,1,POS_FACEUP_ATTACK)
local e=Effect.CreateEffect(c)
e:SetType(EFFECT_TYPE_IGNITION)
e:SetRange(LOCATION_MZONE)
e:SetOperation(function(e,tp)
 assert(a:IsSetCard(0x13a),"Missing Utopic Onomatopoeia series")
 assert(b:IsSetCard(0x13a),"Missing Zubababancho series")
 assert(not c:IsSetCard(0x13a),"Unexpected Blue-Eyes series")
 Duel.SelectYesNo(tp,30)
end)
c:RegisterEffect(e)
'''
        errors = len(self.engine.core.errors)
        with self.scenario(cards) as (room, state):
            state = self.respond(room, state, kind='activate', code=89631139)
            state = self.pass_chains(room, state)
            self.assertEqual(state['prompt']['kind'], 13)
            self.assertEqual(self.engine.core.errors[errors:], [])
