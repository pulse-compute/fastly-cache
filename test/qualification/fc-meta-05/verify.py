"""Validate private batches and emit only counts, bounded labels, build hashes and timings."""
from collections import Counter, defaultdict
import hashlib
import json
import math
from pathlib import Path
import re
import sys

ROUTES = ('driver', 'iad', 'lhr')
ARMS = ('control', 'off', 'observed')
MODES = ('headers', 'log')
FLAGS = ('mobile', 'tablet', 'bot')
FIELDS = ('pop', 'region', 'country', 'subdivision', *FLAGS)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def batches():
    for route in ROUTES:
        for number in (10, 11):
            yield 'headers', route, 'parity', number
        for mode in MODES:
            for number in range(20, 32):
                yield mode, route, 'time', number


def filename(mode, route, kind, number):
    return f'{mode}-{route}-{kind}-{number:03}.json'


def validate_metadata(meta, native, pop, region, traces):
    expected = set(FIELDS) | {'trace-id'}
    if native:
        expected.add('cache')
        require(meta.get('cache') in ('hit', 'filled'), 'Unexpected cache outcome')
    require(set(meta) == expected, 'Invalid diagnostic field set')
    require((meta['pop'], meta['region']) == (pop, region), 'Wrong Compute location')
    require(re.fullmatch('[A-Z]{2}|unknown', meta['country']), 'Invalid peer country')
    require(re.fullmatch('[A-Z0-9]{1,3}|unknown', meta['subdivision']), 'Invalid subdivision')
    require(all(meta[k] in ('true', 'false', 'unknown') for k in FLAGS), 'Invalid hint')
    trace = meta['trace-id']
    require(re.fullmatch('[0-9a-f]{32}', trace) and trace not in traces, 'Invalid or repeated trace')
    traces.add(trace)


def validate_coverage(hints, geo):
    require(any(k.startswith('true/') for k in hints[0]), 'No mobile signal for phone')
    require(any(k.split('/')[1] == 'true' for k in hints[1]), 'No tablet signal')
    require(set(hints[3]) == {'unknown/unknown/unknown'}, 'Hints without User-Agent')
    for locations in geo.values():
        require(any('unknown' not in k for k in locations), 'No peer geo for site')


def validate_batch(record, key, traces):
    mode, route, kind, number = key
    require(tuple(record[k] for k in ('mode', 'route', 'kind', 'number')) == key, 'Wrong batch')
    require('error' not in record and 'result' in record, 'Batch failed')
    result = record['result']
    rows, pop, region = result['rows'], result['pop'], result['region']
    require(re.fullmatch('[A-Z0-9]{3,8}', pop) and re.fullmatch('[A-Za-z-]{2,32}', region), 'Invalid site')
    if route != 'driver':
        require(pop == route.upper(), 'Relay missed target POP')
    parity = kind == 'parity'
    roles = ('observed', 'js') if parity else ARMS
    size = len(roles)
    require(result['batch'] == number and len(rows) == (8 if parity else 18), 'Incomplete batch')
    for i in range(len(rows) // size):
        group = rows[i*size:(i+1)*size]
        shift = (number + i) % size
        order = roles[shift:] + roles[:shift]
        if number % 2:
            order = order[::-1]
        require(tuple(r['role'] for r in group) == order, 'Wrong arm order')
        for r in group:
            require(r['agent'] == (number + i) % 4 and r['site'] == pop, 'Wrong client or site')
            require(r['status'] == 200 and r['match'] is True and r['private'] is True, 'Reader failure')
            require(type(r['ms']) is int and r['ms'] >= 0, 'Invalid latency')
            if mode == 'headers' and r['role'] in ('observed', 'js'):
                validate_metadata(r['metadata'], r['role'] == 'observed', pop, region, traces)
            else:
                require(r['metadata'] == {}, 'Unexpected diagnostic response')
        if parity:
            a, b = (r['metadata'] for r in group)
            require(all(a[k] == b[k] for k in FIELDS), 'JS and Native disagree')
    return pop, region, rows


def ready(root, mode, route):
    # A successful control-plane PUT can precede edge propagation.
    for kind, minimum in ([('parity', 1), ('time', 1)] if mode == 'headers' else [('time', 2)]):
        files = sorted((root / 'ready').glob(f'{mode}-{route}-{kind}-*.json'))
        require(len(files) >= minimum, 'Need more readiness batches')
        for path in files[-minimum:]:
            record = json.loads(path.read_text())
            validate_batch(record, (mode, route, kind, record['number']), set())


def stats(values):
    ordered = sorted(values)
    return {f'p{q}': ordered[math.ceil(len(ordered)*q/100)-1] for q in (50, 95, 100)}


def summarize(timings):
    require(set(timings) == set(MODES), 'Missing mode')
    sites = set(timings['headers'])
    require(len(sites) == 3 and sites == set(timings['log']), 'Wrong POP coverage')
    result = {}
    for mode, pops in timings.items():
        result[mode] = {}
        for pop, arms in pops.items():
            require(set(arms) == set(ARMS) and all(len(v) == 72 for v in arms.values()), 'Unpaired timings')
            values = {k: stats(v) for k, v in arms.items()}
            for a, b in [('off', 'control'), ('observed', 'control'), ('observed', 'off')]:
                values[a + '-' + b] = stats(x-y for x, y in zip(arms[a], arms[b]))
            result[mode][pop] = values
    return result


def artifacts(root):
    state = json.loads((root / 'resources.json').read_text())
    services, stores = state['services'], state['stores']
    require(set(services) == {*ROUTES, *ARMS, 'js'} and set(stores) == {'log', 'off'}, 'Wrong resource set')
    require(all(v.get('verified') for v in services.values()), 'Unverified deployment')
    require(all(v.get('deleted') and v.get('absent') for v in [*services.values(), *stores.values()]),
            'Retirement incomplete')
    result = {}
    for role in (*ARMS, 'js', 'driver'):
        name = 'observed' if role == 'off' else role
        data = (root / (name + '.wasm')).read_bytes()
        digest = hashlib.sha256(data).hexdigest()
        require(digest == services[role]['wasm'], 'Deployed Wasm mismatch')
        result[name] = dict(bytes=len(data), sha256=digest)
    return result


def verify(root):
    files = {p.name for p in (root / 'score').glob('*.json')}
    require(files == {filename(*key) for key in batches()}, 'Missing or additional scored batches')
    timings = {mode: {} for mode in MODES}
    sites, hints, geo = {}, defaultdict(Counter), defaultdict(Counter)
    outcomes, traces, total, pairs = Counter(), set(), 0, 0
    for key in batches():
        mode, route, kind, _ = key
        record = json.loads((root / 'score' / filename(*key)).read_text())
        pop, region, rows = validate_batch(record, key, traces)
        require(sites.setdefault(route, (pop, region)) == (pop, region), 'Route changed')
        total += len(rows)
        for r in rows:
            if kind == 'time':
                arms = timings[mode].setdefault(pop, {k: [] for k in ARMS})
                arms[r['role']].append(r['ms'])
            elif r['role'] == 'js':
                pairs += 1
            m = r['metadata']
            if m:
                geo[pop][m['country'] + '/' + m['subdivision']] += 1
                hints[r['agent']]['/'.join(m[k] for k in FLAGS)] += 1
                if 'cache' in m:
                    outcomes[m['cache']] += 1
    validate_coverage(hints, geo)
    require(set(outcomes) == {'hit', 'filled'}, 'Missing hit or fill')
    for mode in MODES:
        for route in ROUTES:
            ready(root, mode, route)
    warmups = [json.loads(p.read_text()) for p in (root / 'ready').glob('*.json')]
    return dict(wasm=artifacts(root), servicesRetired=7, storesRetired=2, sites=sites,
                readinessBatches=len(warmups), readinessErrors=sum('error' in x for x in warmups),
                scoredBatches=len(files), requests=total, parityPairs=pairs, distinctTraces=len(traces),
                cache=outcomes, peerGeo=geo, mobileTabletBot=hints, latencyMs=summarize(timings)), timings


if __name__ == '__main__':
    summary, timings = verify(Path(sys.argv[1]))
    output = Path(sys.argv[2])
    output.mkdir()
    (output / 'results.json').write_text(json.dumps(summary, indent=2, sort_keys=True) + '\n')
    (output / 'timings.json').write_text(json.dumps(timings, sort_keys=True).replace('], ', '],\n') + '\n')
