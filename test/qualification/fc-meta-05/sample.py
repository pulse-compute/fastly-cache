"""One request per batch. Record failed starts separately, never retry a measured batch."""
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import re
import secrets
import sys
import urllib.error
import urllib.request

from verify import batches, ready, validate_batch

os.umask(0o077)
root, phase, kind, batch, *sites = sys.argv[1:]
root = Path(root)
state = json.loads((root/'resources.json').read_text())
guard = (root/'guard').read_text().strip()
if not re.fullmatch('pm5-[0-9a-f]{28}', state['prefix']) or not re.fullmatch('[0-9a-f]{48}', guard):
    raise ValueError('Invalid run')
if kind not in ('parity', 'time') or phase not in ('ready', 'score') or not sites:
    raise ValueError('Invalid phase')
if len(set(sites)) != len(sites) or not set(sites) <= {'driver', 'iad', 'lhr'}:
    raise ValueError('Invalid routes')
mode = state['mode']
out = root / phase
out.mkdir(exist_ok=True)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def sample(target):
    role, number = target
    host = state['prefix'] + '-' + role + ('.edgecompute.app' if role == 'driver' else '.global.ssl.fastly.net')
    if host != state['services'][role]['domain'] or any(
            not r.get('verified') or r.get('deleted') for r in state['services'].values()):
        raise ValueError('Unverified deployment')
    name = f'{mode}-{role}-{kind}-{number:03d}'
    record = dict(mode=mode, route=role, kind=kind, number=number)
    with (out / (name + '.json')).open('x') as f:
        request = urllib.request.Request(f'https://{host}/{kind}?batch={number}&serial={secrets.token_hex(8)}',
            headers={'x-control': guard, 'cache-control': 'no-cache'})
        try:
            with urllib.request.build_opener(NoRedirect).open(request, timeout=60) as response:
                record['result'] = json.load(response)
        except urllib.error.HTTPError as error:
            record['error'] = error.code
        except Exception as error:
            record['error'] = type(error).__name__
        json.dump(record, f)
    if phase == 'score':
        validate_batch(record, (mode, role, kind, number), set())
    result = record.get('result', {})
    rows = result.get('rows', [])
    print(name, result.get('pop'), record.get('error'), len(rows),
          [(r['role'], r['status'], r.get('site'), r.get('metadata', {}).get('cache')) for r in rows[:3]], flush=True)


start, count = map(int, batch.split('+'))
if not (0 <= start and start + count <= 1000 and 1 <= count <= 16):
    raise ValueError('Invalid batch range')
if phase == 'score':
    allowed = set(batches())
    for route in sites:
        ready(root, mode, route)
        if any((mode, route, kind, i) not in allowed for i in range(start, start+count)):
            raise ValueError('Unexpected scored batch')
with ThreadPoolExecutor(max_workers=4) as pool:
    list(pool.map(sample, [(role, i) for i in range(start, start + count) for role in sites]))
