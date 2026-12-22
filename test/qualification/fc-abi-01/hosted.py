"""FC-ABI-01 only. One temporary Compute service, one version, no external bindings."""
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import sys
import time
import urllib.error
import urllib.request

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from fastly_qa import NoRedirect, api, check, ident, package

os.umask(0o077)
command, directory = sys.argv[1:]
root = Path(directory).resolve()
journal = root / 'service.json'
row = json.loads(journal.read_text()) if journal.exists() else {}


def save():
    tmp = journal.with_suffix('.tmp')
    tmp.write_text(json.dumps(row, indent=2) + '\n')
    tmp.replace(journal)


def service():
    check(re.fullmatch('abi01-[a-f0-9]{28}', row['name']), 'Invalid service name')
    return '/service/' + ident(row['id'])


def launch():
    check(not journal.exists(), 'Use a new directory')
    name = 'abi01-' + secrets.token_hex(14)
    wasm = root / 'probe.wasm'
    digest = hashlib.sha256(wasm.read_bytes()).hexdigest()
    check(digest == (root / 'local.sha256').read_text().strip(), 'Require matching local run')
    data = package(name, {'file': wasm, 'sha256': digest})
    row.update(name=name, wasm=digest, archive=hashlib.sha512(data).hexdigest())
    row['id'] = ident(api('/service', 'POST', {'name': name, 'type': 'wasm'})['id'])
    save()
    version = service() + '/version/1'
    api(version + '/domain', 'POST', {'name': name + '.edgecompute.app'})
    meta = api(version + '/package', 'PUT', binary=data)['metadata']
    check(meta['hashsum'] == row['archive'], 'Upload changed')
    check(api(version + '/validate')['status'] == 'ok', 'Invalid version')
    row['filesHash'] = meta['files_hash']
    save()
    api(version + '/activate', 'PUT')


def sample():
    route = service()
    details = api(route + '/details')
    active = details['active_version']
    host = row['name'] + '.edgecompute.app'
    check(details['name'] == row['name'] and active['active'] and active['number'] == 1, 'Wrong service')
    check([d['name'] for d in active['domains']] == [host] and not active['backends'], 'Unexpected route')
    meta = api(route + '/version/1/package')['metadata']
    check((meta['hashsum'], meta['files_hash']) == (row['archive'], row['filesHash']), 'Package changed')
    row['verified'] = True
    save()
    opener = urllib.request.build_opener(NoRedirect)
    # A request without the run header does no cache work. Never retry a scored request.
    for attempt in range(24):
        try:
            with opener.open('https://' + host + '/ready', timeout=15) as res:
                if res.read() == b'{}':
                    break
        except urllib.error.HTTPError as error:
            print('readiness', attempt, error.code, flush=True)
        time.sleep(5)
    else:
        raise RuntimeError('No ready guest. Check deployment and import support.')
    for i in range(3):
        req = urllib.request.Request('https://' + host + '/probe/' + str(i),
                                     headers={'x-abi-run': secrets.token_hex(16)})
        with (root / f'hosted-{i}.json').open('x') as target, opener.open(req, timeout=30) as res:
            check(res.headers.get('cache-control') == 'private, no-store', 'Unexpected response')
            json.dump(json.load(res), target)
        print('completed', i, flush=True)


def retire():
    if not journal.exists() or row.get('absent'):
        return
    route = service()
    if not row.get('deleted'):
        check(api(route)['name'] == row['name'], 'Wrong service')
        active = api(route + '/details').get('active_version')
        if active and active['active']:
            check(active['number'] == 1, 'Unexpected version')
            api(route + '/version/1/deactivate', 'PUT')
        api(route, 'DELETE')
        row['deleted'] = True
        save()
    row['absent'] = api(route + '/details', absent='service')
    save()
    print('retirement verified', flush=True)


if command == 'run':
    check(not journal.exists(), 'New runs require a fresh journal')
    try:
        launch()
        sample()
    finally:
        retire()
elif command == 'retire':
    retire()
else:
    raise ValueError('Expected run or retire')
