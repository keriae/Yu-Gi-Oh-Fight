"""Native target identity trajectories without card-code matching."""
import copy
import json
import struct
import unittest

from services.game.presentation import public_presentation
from services.game.replays import replay_frame
from services.game.target_refs import update_target_refs, target_refs_snapshot, target_zone_counts


def ref(player, location, sequence):
    return {'player': player, 'location': location, 'sequence': sequence}


def gps(player, location, sequence, position=1):
    return bytes([player, location, sequence, position])


def move(source, destination):
    # Identical card codes deliberately cannot resolve the moving identity.
    return struct.pack('<I', 89631139) + source + destination + struct.pack('<I', 0)


class TargetRefsTests(unittest.TestCase):
    def test_move_tracks_target_and_ordered_zone_neighbors_without_marking_replacement(self):
        targets, counts = [], {}
        update_target_refs(83, b'\x02' + gps(1, 4, 0) + gps(1, 16, 2), targets, counts)
        update_target_refs(50, move(gps(1, 4, 0), gps(1, 16, 3)), targets, counts)
        update_target_refs(50, move(gps(1, 16, 0), gps(1, 2, 0)), targets, counts)
        update_target_refs(50, move(gps(1, 2, 0), gps(1, 4, 0)), targets, counts)
        self.assertEqual(targets, [ref(1, 16, 1), ref(1, 16, 2)])
        self.assertNotIn(ref(1, 4, 0), targets)
        self.assertNotIn('89631139', json.dumps(targets))

    def test_same_zone_remove_then_insert_moves_each_target_once(self):
        targets = [ref(0, 2, sequence) for sequence in (0, 1, 2, 3)]
        counts = {(0, 2): 4}
        update_target_refs(50, move(gps(0, 2, 1), gps(0, 2, 3)), targets, counts)
        self.assertEqual(targets, [ref(0, 2, 0), ref(0, 2, 1), ref(0, 2, 2), ref(0, 2, 3)])
        self.assertEqual(counts, {(0, 2): 4})
        # Only the original second hand object was targeted this time.
        targets = [ref(0, 2, 1)]
        update_target_refs(50, move(gps(0, 2, 1), gps(0, 2, 3)), targets, counts)
        self.assertEqual(targets, [ref(0, 2, 3)])

    def test_native_random_and_become_target_append_deduplicate_and_ignore_overlays(self):
        targets, counts = [], {}
        update_target_refs(81, b'\x01\x02' + gps(1, 8, 3) + gps(1, 0x84, 0, 2), targets, counts)
        update_target_refs(83, b'\x02' + gps(1, 8, 3) + gps(0, 4, 6), targets, counts)
        self.assertEqual(targets, [ref(1, 8, 3), ref(0, 4, 6)])
        event = public_presentation(81, b'\x01\x02' + gps(1, 8, 3) + gps(1, 0x84, 0, 2), [])[0]
        self.assertEqual(event['targets'], [ref(1, 8, 3)])

    def test_overlay_detach_never_moves_the_host_target_and_attach_drops_material_binding(self):
        targets = [ref(0, 4, 2), ref(0, 4, 1), ref(0, 16, 0)]
        counts = {(0, 4): 2, (0, 16): 1}
        update_target_refs(50, move(gps(0, 0x84, 2, 0), gps(0, 16, 0)), targets, counts)
        self.assertEqual(targets, [ref(0, 4, 2), ref(0, 4, 1), ref(0, 16, 1)])
        update_target_refs(50, move(gps(0, 4, 2), gps(0, 0x84, 1, 1)), targets, counts)
        self.assertEqual(targets, [ref(0, 4, 1), ref(0, 16, 1)])

    def test_swap_is_atomic_on_normal_fields_and_conservative_in_ordered_zones(self):
        targets = [ref(0, 4, 0), ref(1, 4, 2), ref(0, 16, 1)]
        payload = struct.pack('<I', 89631139) + gps(0, 4, 0) + struct.pack('<I', 89631139) + gps(1, 4, 2)
        update_target_refs(55, payload, targets, {})
        self.assertEqual(targets, [ref(1, 4, 2), ref(0, 4, 0), ref(0, 16, 1)])
        payload = struct.pack('<I', 89631139) + gps(0, 16, 1) + struct.pack('<I', 89631139) + gps(0, 4, 0)
        update_target_refs(55, payload, targets, {})
        self.assertEqual(targets, [ref(1, 4, 2)])

    def test_shuffle_and_replacement_clear_only_the_affected_regions(self):
        original = [ref(player, location, 0) for player in (0, 1) for location in (1, 2, 4, 8, 16, 32, 64)]
        cases = ((32, b'\x00', {(0, 1)}), (34, b'\x01', {(1, 1)}),
                 (33, b'\x00\x00', {(0, 2)}), (39, b'\x01\x00', {(1, 64)}),
                 (35, b'\x01', {(1, 1), (1, 16), (1, 64)}),
                 (37, b'', {(0, 1), (1, 1)}),
                 (161, bytes([0, 3, 2, 0, 1]) + bytes(4), {(0, 1), (0, 2), (0, 64)}),
                 (36, bytes([8, 1]) + gps(1, 8, 0, 8) + gps(1, 0, 0, 0), {(1, 8)}))
        for kind, payload, removed in cases:
            with self.subTest(kind=kind):
                targets = copy.deepcopy(original)
                update_target_refs(kind, payload, targets, {})
                self.assertEqual(targets, [value for value in original if (value['player'], value['location']) not in removed])

    def test_chain_links_keep_targets_until_native_end_start_or_reload(self):
        for kind in (70, 71, 72, 73, 75, 76):
            targets = [ref(1, 4, 0)]
            update_target_refs(kind, b'', targets, {})
            self.assertEqual(targets, [ref(1, 4, 0)])
        for kind in (4, 74, 162):
            targets = [ref(1, 4, 0)]
            update_target_refs(kind, b'', targets, {})
            self.assertEqual(targets, [])

    def test_draw_uses_trusted_pre_draw_counts_and_never_private_draw_codes(self):
        zones = [{'deck': [{'sequence': i} for i in range(5)], 'hand': [{'sequence': i} for i in range(2)]}, {}]
        counts = target_zone_counts(zones)
        targets = [ref(0, 1, 4), ref(0, 1, 3), ref(0, 1, 0), ref(0, 2, 0)]
        update_target_refs(90, b'\x00\x02' + struct.pack('<II', 987654321, 987654321), targets, counts)
        self.assertEqual(targets, [ref(0, 2, 2), ref(0, 2, 3), ref(0, 1, 0), ref(0, 2, 0)])
        self.assertEqual(counts, {(0, 1): 3, (0, 2): 4})
        update_target_refs(50, move(gps(0, 2, 3), gps(0, 4, 0)), targets, counts)
        self.assertIn(ref(0, 4, 0), targets)
        self.assertNotIn('987654321', json.dumps(targets))
        for bad_counts in ({}, {(0, 1): 1, (0, 2): 2}, {(0, 1): 5}):
            targets = [ref(0, 1, 4), ref(0, 2, 0), ref(1, 1, 0)]
            update_target_refs(90, b'\x00\x02' + bytes(8), targets, bad_counts)
            self.assertEqual(targets, [ref(0, 2, 0), ref(1, 1, 0)])
        self.assertNotIn((0, 1), target_zone_counts([{'deck': [{'sequence': 0}, {'sequence': 2}]}, {}]))

    def test_final_snapshot_and_recorded_replay_include_only_occupied_public_gps(self):
        zones = [{'monster': [{'sequence': 0, 'code': 89631139}], 'grave': [{'sequence': 0, 'code': 0}]}, {}]
        targets = [{**ref(0, 4, 0), 'code': 89631139, '_identity': 'private'}, ref(0, 16, 0),
                   ref(0, 4, 1), ref(0, 0x84, 0), ref(1, 4, 0)]
        expected = [ref(0, 4, 0), ref(0, 16, 0)]
        self.assertEqual(target_refs_snapshot(targets, zones), expected)
        frame = replay_frame({'target_refs': targets, 'players': [{'zones': zone} for zone in zones]})
        self.assertEqual(frame['target_refs'], expected)
        self.assertTrue(all(set(value) == {'player', 'location', 'sequence'} for value in frame['target_refs']))
        self.assertEqual(replay_frame({'target_refs': [], 'players': []})['target_refs'], [])
        self.assertEqual(replay_frame({'target_refs': None, 'players': []})['target_refs'], [])
        self.assertEqual(target_refs_snapshot([ref(0,4,0)],[{'monster':[{'sequence':0,'location':0x84}]},{}]),[])


if __name__ == '__main__':
    unittest.main()
