"""Run the actual installed refresh reader, then isolated concurrent transactions."""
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
command, directory, *inputs = sys.argv[1:]
root = Path(directory).resolve()
journal = root / 'service.json'
row = json.loads(journal.read_text()) if journal.exists() else {}


def save():
    tmp = journal.with_suffix('.tmp')
    tmp.write_text(json.dumps(row, indent=2) + '\n')
    tmp.replace(journal)


def service():
    check(re.fullmatch('abi05-[a-f0-9]{28}', row['name']), 'Invalid service name')
    return '/service/' + ident(row['id'])


def artifact(directory, guest):
    path = Path(directory)
    receipt = json.loads((path / 'receipt.json').read_text())
    check(receipt['status'] == 'passed', 'Installed replay required')
    replay = (path / 'refresh.json').read_bytes()
    check(hashlib.sha256(replay).hexdigest() == receipt['refresh']['report'], 'Changed replay')
    proof = json.loads(replay)
    check(proof['local']['results'][guest]['rows'][-1]['body'] == 'Featured', 'Viceroy required')
    binary = next(b for b in receipt['builds'] if b['example'] == guest)
    check(proof['wasm'][guest] == binary['wasm'], 'Missing local run')
    return {'file': path / guest / 'main.wasm', 'sha256': binary['wasm']}


def deploy(number, data):
    route = service()
    host = row['name'] + '.edgecompute.app'
    version = route + '/version/' + str(number)
    if number == 1:
        api(version + '/domain', 'POST', {'name': host})
    else:
        check(api(route + '/version/1/clone', 'PUT')['number'] == 2, 'Unexpected clone')
    digest = hashlib.sha512(data).hexdigest()
    meta = api(version + '/package', 'PUT', binary=data)['metadata']
    check(meta['hashsum'] == digest, 'Upload changed')
    check(api(version + '/validate')['status'] == 'ok', 'Invalid version')
    api(version + '/activate', 'PUT')
    details = api(route + '/details')
    active = details['active_version']
    check(details['name'] == row['name'] and active['active'] and active['number'] == number, 'Wrong service')
    check([d['name'] for d in active['domains']] == [host] and not active['backends'], 'Unexpected route')
    current = api(version + '/package')['metadata']
    check((current['hashsum'], current['files_hash']) == (digest, meta['files_hash']), 'Package changed')
    row['verified'].append(number)
    save()
    return host


def retire():
    if not journal.exists() or row.get('absent'):
        return
    route = service()
    if not row.get('deleted'):
        check(api(route)['name'] == row['name'], 'Wrong service')
        active = api(route + '/details').get('active_version')
        if active and active['active']:
            check(active['number'] in (1, 2), 'Unexpected version')
            api(route + '/version/' + str(active['number']) + '/deactivate', 'PUT')
        api(route, 'DELETE')
        row['deleted'] = True
        save()
    row['absent'] = api(route + '/details', absent='service')
    save()
    print('retirement verified', flush=True)


def sample(host, number):
    opener = urllib.request.build_opener(NoRedirect)
    url = 'https://' + host
    expected = b'ready' if number == 1 else b'ready-overlap'
    for i in range(30):
        try:
            with opener.open(url + '/ready', timeout=20) as response:
                if response.read() == expected:
                    break
        except urllib.error.HTTPError as error:
            if error.code not in (404, 500, 503):
                raise
        time.sleep(5)
    else:
        raise RuntimeError('Propagation timeout')
    row['propagation'].append(i)
    save()
    print('active', number, 'after', i, 'probes', flush=True)
    if number == 1:
        def request(path):
            with opener.open(url + '/' + path, timeout=30) as response:
                body = response.read().decode()
                check(body in ['filled', 'cancelled', 'refreshed', 'bypass', 'timeout', 'skipped', 'Featured',
                               'update:unknown', 'close:committed', 'ineligible', 'withheld', 'error'], 'Unknown outcome')
                sample = dict(path=path, body=body)
                if body == 'Featured':
                    for field in ['age', 'max-age', 'window']:
                        value = response.headers.get('x-' + field, '')
                        check(re.fullmatch('[0-9]{1,20}', value), 'Missing measurement')
                        sample[field] = value
                row['reader'].append(sample)
                save()
                print(sample, flush=True)
                return body
        if request('seed') == 'filled':
            time.sleep(1.5)
            for attempt in range(6):
                # Only a non-owner can be followed by a new request. Never retry a mutation.
                outcome = request('renew')
                if outcome != 'bypass':
                    break
            if outcome == 'refreshed':
                request('verify')
    else:
        for i in range(3):
            req = urllib.request.Request(url + '/trial/' + str(i), headers={'x-abi-run': secrets.token_hex(16)})
            with opener.open(req, timeout=45) as response:
                check(response.headers.get('cache-control') == 'private, no-store', 'Cache policy')
                trial = json.load(response)
                row['trials'].append(trial)
                save()
                print([(x['scenario'], x['owner']['after'], x['verify']['before']) for x in trial], flush=True)


if command == 'run':
    check(not journal.exists() and len(inputs) == 2, 'Expected NEW_DIR INSTALLED_DIR OVERLAP_DIR')
    root.mkdir()
    name = 'abi05-' + secrets.token_hex(14)
    probe = Path(inputs[1])
    build = json.loads((probe / 'build.json').read_text())
    local = json.loads((probe / 'local.json').read_text())
    check(local['wasm'] == build['sha256'] and local['rows'][0]['owner']['after'] == 'refreshed', 'Local proof')
    artifacts = [artifact(inputs[0], 'lookupRequiredForRefresh'), {'file': probe / 'overlap.wasm', 'sha256': build['sha256']}]
    archives = [package(name, item) for item in artifacts]
    row.update(name=name, wasm=[a['sha256'] for a in artifacts], verified=[], reader=[], trials=[], propagation=[])
    try:
        row['id'] = ident(api('/service', 'POST', {'name': name, 'type': 'wasm'})['id'])
        save()
        for index, data in enumerate(archives, 1):
            sample(deploy(index, data), index)
    finally:
        retire()
elif command == 'retire':
    retire()
else:
    raise ValueError('Expected run or retire')
