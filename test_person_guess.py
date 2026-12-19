"""Avoid confident guesses from isolated, weak, or shared presenter evidence."""
import unittest
from unittest.mock import patch, Mock

import engine
import person_guess as G


REFS = [{'id': 'a', 'name': '가', 'face': [1, 0]},
        {'id': 'b', 'name': '나', 'face': [0, 1]}]


class GuessTests(unittest.TestCase):
    def test_repeated_clear_face_is_selected(self):
        result = G.summarize(REFS, [(t, {'a': .7, 'b': .1}) for t in (1, 5, 10, 15)])
        self.assertEqual(result['selected'], 'a')
        self.assertEqual(result['candidates'][0]['hits'], 4)

    def test_one_frame_never_selects_even_with_high_score(self):
        self.assertIsNone(G.summarize(REFS, [(1, {'a': .99})])['selected'])

    def test_weak_repeated_matches_remain_candidates(self):
        result = G.summarize(REFS, [(t, {'a': .5}) for t in (1, 5, 10)])
        self.assertIsNone(result['selected'])
        self.assertEqual(result['candidates'][0]['name'], '가')

    def test_co_presenters_require_manual_choice(self):
        result = G.summarize(REFS, [(t, {'a': .8, 'b': .7}) for t in (1, 5, 10)])
        self.assertIsNone(result['selected'])
        self.assertEqual(len(result['candidates']), 2)

    def test_similar_reference_names_cannot_silently_replace_each_other(self):
        result = G.summarize(REFS, [(t, {'a': .75, 'b': .74}) for t in (1, 5, 10)])
        self.assertIsNone(result['selected'])

    def test_unknown_face_does_not_pick_the_only_registered_person(self):
        result = G.summarize(REFS[:1], [(t, {'a': .2}) for t in (1, 5, 10)])
        self.assertEqual(result['candidates'], [])
        self.assertIsNone(result['selected'])

    def test_stricter_person_preference_is_respected(self):
        result = G.summarize(REFS, [(t, {'a': .7}) for t in (1, 5, 10)],
                             {'가': {'face_threshold': .8}})
        self.assertEqual(result['candidates'], [])

    def test_sample_range_is_bounded_and_rejects_invalid_values(self):
        times = G.sample_times(600, 5000)
        self.assertEqual(len(times), 12)
        self.assertTrue(all(600 <= t < 900 for t in times))
        self.assertEqual(len(set(times)), 12)
        for start, end in ((0, 1), (-1, 10), (20, 10), (0, float('nan'))):
            with self.assertRaises(ValueError):
                G.sample_times(start, end)

    def test_other_work_is_never_interrupted(self):
        engine.ACTIVE.acquire()
        try:
            with patch.object(engine, 'metadata') as read, self.assertRaises(ValueError):
                G.guess('unused.ts')
            read.assert_not_called()
        finally:
            engine.ACTIVE.release()

    def test_failed_media_read_releases_work_lock(self):
        with patch.object(engine, 'profiles', return_value=REFS), \
             patch.object(engine, 'metadata', side_effect=ValueError('broken')):
            with self.assertRaises(ValueError):
                G.guess('unused.ts')
        self.assertFalse(engine.ACTIVE.locked())

    def test_deadline_stops_sampling_and_releases_both_locks(self):
        with patch.object(engine, 'profiles', return_value=REFS), \
             patch.object(engine, 'metadata', return_value={'duration': 30}), \
             patch.object(engine, 'models', return_value=Mock()), \
             patch.object(G.time, 'monotonic', side_effect=[0, 100]), \
             patch.object(engine, 'command') as decode:
            result = G.guess('unused.ts')
        decode.assert_not_called()
        self.assertEqual(result['sampled'], 0)
        self.assertIsNone(result['selected'])
        self.assertFalse(engine.ACTIVE.locked())
        self.assertFalse(engine.AI_LOCK.locked())


if __name__ == '__main__':
    unittest.main()
