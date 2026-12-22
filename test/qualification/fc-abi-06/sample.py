"""Record each planned batch once. Readiness never consumes a scored key."""
import json
import os
import re
import secrets
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

os.umask(0o077)
root = Path(sys.argv[1])
mode, start, end = sys.argv[2:]
start, end = int(start), int(end)
if mode not in ('ready', 'comparison', 'short', 'long', 'rollback') or not 0 <= start < end <= 200:
    raise ValueError('Unknown schedule')
state = json.loads((root / 'resources.json').read_text())
guard = (root / 'guard').read_text().strip()
if not re.fullmatch('pa6-[0-9a-f]{28}', state['prefix']) or not re.fullmatch('[0-9a-f]{48}', guard):
    raise ValueError('Invalid run')
if any(not r.get('verified') or r.get('deleted') for r in state['services'].values()):
    raise ValueError('Unverified service')
out = root/'samples'
out.mkdir(exist_ok=True)
sites = ['driver', 'iad']


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def sample(pair):
    site, n = pair
    host = state['prefix'] + '-' + site + ('.edgecompute.app' if site == 'driver' else '.global.ssl.fastly.net')
    if host != state['services'][site]['domain']:
        raise ValueError('Wrong service')
    path_mode = 'ready' if mode == 'rollback' else mode
    target = f'https://{host}/{path_mode}?batch={n}&serial={secrets.token_hex(8)}'
    path = out/f'{site}-{mode}-{n:03}.json'
    req = urllib.request.Request(target, headers={'x-control': guard, 'cache-control': 'no-cache'})
    with path.open('x') as f:
        try:
            with urllib.request.build_opener(NoRedirect).open(req, timeout=60) as response:
                data = json.load(response)
        except Exception as exc:
            data = {'error': getattr(exc, 'code', type(exc).__name__)}
        json.dump(data, f)
    rows = data.get('rows', [])
    print(site, n, data.get('pop'), data.get('error'), len(rows), sorted(set(r[3] for r in rows)), flush=True)
    return data


def ready(result):
    return len(result.get('rows', [])) == 4 and all(
        r[2] == result['pop'] and r[3:] == [200, r[4], 'Featured' if mode == 'rollback' and r[0] == 'renew' else 'ready'] for r in result['rows'])


with ThreadPoolExecutor(max_workers=6) as pool:
    if mode == 'rollback' and not state['services']['renew'].get('restored'):
        raise ValueError('Verify restore first')
    if mode in ('ready', 'rollback'):
        count = 0
        for i in range(start, end):
            results = list(pool.map(sample, [(s, i) for s in sites]))
            count = count + 1 if all(map(ready, results)) and results[0]['pop'] != results[1]['pop'] else 0
            if count == 2:
                break
            time.sleep(3)
        if count != 2:
            raise RuntimeError('Readiness blocked')
    else:
        for s in sites:
            waves = sorted(out.glob(s+'-ready-*.json'))
            if len(waves) < 2 or not all(ready(json.loads(p.read_text())) for p in waves[-2:]):
                raise ValueError('Need two clean readiness waves')
        list(pool.map(sample, [(site, n) for n in range(start, end) for site in sites]))
