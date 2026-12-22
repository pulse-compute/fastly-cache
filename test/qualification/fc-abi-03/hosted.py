"""One isolated service. Activate the installed reader, then a fixture with a 120 s write option."""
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
    check(re.fullmatch('abi03-[a-f0-9]{28}', row['name']), 'Invalid service name')
    return '/service/' + ident(row['id'])


def artifact(directory, guest):
    path = Path(directory)
    receipt = json.loads((path / 'receipt.json').read_text())
    check(receipt['status'] == 'passed', 'Installed replay required')
    replay = (path / 'freshness.json').read_bytes()
    check(hashlib.sha256(replay).hexdigest() == receipt['freshness']['report'], 'Changed replay')
    proof = json.loads(replay)
    check(proof['local']['status'] == 'passed', 'Viceroy required')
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


def sample(host, number):
    opener = urllib.request.build_opener(NoRedirect)
    marker = None if number == 1 else '120'
    rows = row['samples']
    start = len(rows)
    for attempt in range(30):
        # Count the first response from this version. Never retry a scored request.
        sample_id = secrets.token_hex(8)
        try:
            with opener.open('https://' + host + '/sample/' + sample_id, timeout=30) as res:
                check(res.status == 200 and res.read() == b'Featured', 'Unexpected representation')
                h = res.headers
                check(h.get('cache-control') == 'private, no-store', 'Unexpected cache policy')
                if h.get('x-window-fixture') == marker:
                    outcome = h.get('x-cache-outcome')
                    check(outcome in ('hit', 'filled'), 'Missing outcome')
                    record = dict(id=sample_id, version=number, outcome=outcome)
                    for key in ('pop', 'region'):
                        value = h.get('x-' + key, 'unknown')
                        check(re.fullmatch('[A-Za-z0-9_-]{1,32}', value), 'Unexpected location')
                        record[key] = value
                    for field, header in [('hits', 'x-hits'), ('staleWhileRevalidateNs', 'x-swr-ns')]:
                        value = h.get(header)
                        if outcome == 'hit':
                            check(value and re.fullmatch('[0-9]{1,20}', value), 'Missing measurement')
                            record[field] = value
                        else:
                            check(value is None, 'Reading on fill')
                    rows.append(record)
                    save()
                    print('version', number, outcome, record['pop'], record['region'],
                          record.get('hits'), record.get('staleWhileRevalidateNs'), flush=True)
                    if len(rows) == start + 6:
                        return
                    continue
                check(number == 2 and h.get('x-window-fixture') is None, 'Unexpected version')
        except urllib.error.HTTPError as error:
            if error.code not in (404, 500, 503) or len(rows) != start:
                raise
            print('propagation', number, error.code, flush=True)
        check(len(rows) == start, 'Version changed during sampling')
        row['propagation'][str(number)] += 1
        save()
        time.sleep(5)
    raise RuntimeError('Version never ready')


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


if command == 'run':
    check(not journal.exists() and len(inputs) == 2, 'Expected NEW_DIR STOCK_DIR WINDOW_DIR')
    root.mkdir()
    name = 'abi03-' + secrets.token_hex(14)
    artifacts = [artifact(inputs[0], 'inspect'), artifact(inputs[1], 'inspectRequired')]
    archives = [package(name, item) for item in artifacts]
    row.update(name=name, wasm=[a['sha256'] for a in artifacts], verified=[], samples=[], propagation={'1': 0, '2': 0})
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
