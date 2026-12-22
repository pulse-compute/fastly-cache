from pathlib import Path
import json
import unittest

import verify


def parity():
    rows = []
    for i in range(4):
        for role in (('js', 'observed') if i % 2 else ('observed', 'js')):
            meta = {'pop': 'IAD', 'region': 'US-East', 'trace-id': f'{len(rows):032x}',
                    'country': 'GB', 'subdivision': 'LND', 'mobile': 'true', 'tablet': 'true', 'bot': 'unknown'}
            if role == 'observed':
                meta['cache'] = 'hit'
            rows.append(dict(role=role, agent=(10+i) % 4, site='IAD', ms=2, status=200,
                             match=True, private=True, metadata=meta))
    return dict(mode='headers', route='iad', kind='parity', number=10,
                result=dict(pop='IAD', region='US-East', batch=10, rows=rows))


class Checks(unittest.TestCase):
    def check_pair(self, batch):
        return verify.validate_batch(batch, ('headers', 'iad', 'parity', 10), set())

    def test_independent_hints_and_peer_location(self):
        self.check_pair(parity())

    def test_parity_rejections(self):
        for key, bad in [('trace-id', '0'*32), ('country', 'US'), ('bot', 'false'),
                         ('region', 'spoof'), ('cache', 'hit')]:
            with self.subTest(field=key), self.assertRaises(ValueError):
                batch = parity()
                batch['result']['rows'][1]['metadata'][key] = bad
                self.check_pair(batch)

    def test_response_rejections(self):
        for key, bad in [('match', False), ('private', False), ('status', 503), ('site', 'DEN'),
                         ('agent', 0), ('ms', -1), ('role', 'js')]:
            with self.subTest(field=key), self.assertRaises(ValueError):
                batch = parity()
                batch['result']['rows'][0][key] = bad
                self.check_pair(batch)

    def test_log_has_no_response_diagnostics(self):
        batch = parity()
        batch['mode'] = 'log'
        with self.assertRaisesRegex(ValueError, 'Unexpected diagnostic'):
            verify.validate_batch(batch, ('log', 'iad', 'parity', 10), set())

    def test_unknowns_alone_cannot_qualify(self):
        unknown = {'unknown/unknown/unknown': 2}
        hints = {0: unknown, 1: {'true/true/unknown': 2}, 3: unknown}
        with self.assertRaisesRegex(ValueError, 'mobile signal'):
            verify.validate_coverage(hints, {})
        hints[0] = {'true/false/unknown': 2}
        with self.assertRaisesRegex(ValueError, 'peer geo'):
            verify.validate_coverage(hints, {'IAD': {'unknown/unknown': 4}})

    def test_incomplete(self):
        batch = parity()
        batch['result']['rows'].pop()
        with self.assertRaisesRegex(ValueError, 'Incomplete'):
            self.check_pair(batch)

    def test_replay(self):
        folder = Path(__file__).parent / 'evidence'
        times = json.loads((folder / 'timings.json').read_text())
        results = json.loads((folder / 'results.json').read_text())
        self.assertEqual(verify.summarize(times), results['latencyMs'])
        self.assertEqual(len(set(verify.batches())), results['scoredBatches'])
        samples = sum(len(v) for sites in times.values() for arms in sites.values() for v in arms.values())
        self.assertEqual(samples + 2*results['parityPairs'], results['requests'])
        times['headers']['DEN']['off'].pop()
        with self.assertRaisesRegex(ValueError, 'Unpaired'):
            verify.summarize(times)


if __name__ == '__main__':
    unittest.main()
