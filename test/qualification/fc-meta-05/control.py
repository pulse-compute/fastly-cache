"""Isolated FC-META-05 lifecycle. Adapted from Pulse's Apache-2.0 CACHE-04B controller."""
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import re
import secrets
import sys
import tarfile
import threading
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor

os.umask(0o077)
command, directory = sys.argv[1:]
root = Path(directory).resolve()
journal = root / 'resources.json'
state = json.loads(journal.read_text()) if journal.exists() else None
lock = threading.RLock()
token = os.environ['FASTLY_API_TOKEN']
readers = ('control', 'off', 'observed', 'js')
stores = ('off', 'log')
shields = {'iad': 'iad-va-us', 'lhr': 'london-uk'}
store_route = '/resources/stores/config'


def save():
    with lock:
        tmp = journal.with_suffix('.tmp')
        tmp.write_text(json.dumps(state, indent=2) + '\n')
        tmp.replace(journal)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def api(route, method='GET', fields=None, binary=None, absent=False):
    headers = {'Fastly-Key': token, 'Accept': 'application/json'}
    data = None
    if binary:
        boundary = secrets.token_hex(20)
        headers['Content-Type'] = 'multipart/form-data; boundary=' + boundary
        data = (('--' + boundary + '\r\nContent-Disposition: form-data; name="package"; filename="package.tar.gz"\r\n'
                 'Content-Type: application/gzip\r\n\r\n').encode() + binary + ('\r\n--' + boundary + '--\r\n').encode())
    elif fields:
        if route.startswith('/resources/'):
            headers['Content-Type'] = 'application/json'
            data = json.dumps(fields).encode()
        else:
            data = urllib.parse.urlencode(fields).encode()
    req = urllib.request.Request('https://api.fastly.com' + route, data=data, method=method, headers=headers)
    try:
        with urllib.request.build_opener(NoRedirect).open(req, timeout=90) as resp:
            body = resp.read()
            if absent == 'service':
                result = json.loads(body)
                check(result.get('deleted_at') and not result.get('active_version'), 'Service still active')
                return result['deleted_at']
            if absent:
                raise RuntimeError('Resource still present')
            return json.loads(body) if body else {}
    except urllib.error.HTTPError as error:
        if absent and error.code == 404:
            return 404
        raise RuntimeError(f'Fastly {method} {route.split("?")[0]} returned {error.code}') from None


def check(ok, why):
    if not ok:
        raise RuntimeError(why)


def ident(value):
    check(re.fullmatch('[A-Za-z0-9]+', value), 'Invalid resource ID')
    return value


def package(name, artifact):
    wasm = Path(artifact['file']).read_bytes()
    check(hashlib.sha256(wasm).hexdigest() == artifact['sha256'], 'Wasm changed')
    config = f'manifest_version = 3\nname = "{name}"\nlanguage = "other"\nauthors = []\ndescription = "Synthetic FC-META-05"\n'
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode='w') as tar:
        for file, data in [('fastly.toml', config.encode()), ('bin/main.wasm', wasm)]:
            info = tarfile.TarInfo('package/' + file)
            info.size = len(data)
            tar.addfile(info, io.BytesIO(data))
    return gzip.compress(buf.getvalue(), mtime=0)


def parallel(fn, roles):
    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(fn, roles))


def owned(row, role, route):
    name = state['prefix'] + '-' + role
    check(api(route)['name'] == row['name'] == name, 'Resource ownership mismatch')


def store(mode):
    name = state['prefix'] + '-' + mode
    result = api(store_route, 'POST', {'name': name})
    row = {'id': ident(result['id']), 'name': name}
    with lock:
        state['stores'][mode] = row
        save()
    route = store_route + '/' + row['id']
    for key, value in [('published', 'r1'), ('cache_observation', mode)]:
        api(route + '/item', 'POST', {'item_key': key, 'item_value': value})
    row['ready'] = True
    save()
    print('configured', mode, flush=True)


def create(role):
    name = state['prefix'] + '-' + role
    kind = 'vcl' if role in shields else 'wasm'
    result = api('/service', 'POST', {'name': name, 'type': kind})
    domain = name + ('.global.ssl.fastly.net' if kind == 'vcl' else '.edgecompute.app')
    row = {'id': ident(result['id']), 'name': name, 'domain': domain}
    with lock:
        state['services'][role] = row
        save()
    print('created', role, flush=True)
    return row


def retire(role):
    row = state['services'][role]
    if row.get('absent'):
        return
    route = '/service/' + ident(row['id'])
    if not row.get('deleted'):
        owned(row, role, route)
        if row.get('activationAttempted'):
            active = api(route + '/details').get('active_version')
            if active and active['active']:
                check(active['number'] == 1, 'Unexpected version')
                api(route + '/version/1/deactivate', 'PUT')
        api(route, 'DELETE')
        row['deleted'] = True
        save()
    row['absent'] = api(route + '/details', absent='service')
    save()
    print('retired', role, flush=True)


def remove_store(role):
    row = state['stores'][role]
    if row.get('absent'):
        return
    route = store_route + '/' + ident(row['id'])
    if not row.get('deleted'):
        owned(row, role, route)
        api(route, 'DELETE')
        row['deleted'] = True
        save()
    row['absent'] = api(route, absent=True)
    save()
    print('removed store', role, flush=True)


def backend(version, name, target, shield=None):
    host = state['services'][target]['domain']
    fields = {'name': name, 'address': host, 'port': 443, 'use_ssl': 1,
              'ssl_check_cert': 1, 'ssl_sni_hostname': host, 'ssl_cert_hostname': host,
              'override_host': host, 'first_byte_timeout': 20000, 'between_bytes_timeout': 15000}
    if shield:
        fields['shield'] = shield
    api(version + '/backend', 'POST', fields)


def launch(role):
    check(role not in state['services'], 'Do not replace an existing service')
    row = create(role)
    service = '/service/' + row['id']
    v = service + '/version/1'
    api(v + '/domain', 'POST', {'name': row['domain']})
    if role in shields:
        backend(v, 'driver', 'driver', shields[role])
        guard = (root / 'guard').read_text().strip()
        check(re.fullmatch('[0-9a-f]{48}', guard), 'Missing run guard')
        for name, phase, text in [
            ('access', 'recv', 'if (req.method != "GET" || req.http.x-control != "' + guard + '") { error 403; }'),
            ('private', 'fetch', 'set beresp.ttl = 0s; set beresp.http.Cache-Control = "private, no-store"; return(pass);')
        ]:
            api(v + '/snippet', 'POST', {'name': name, 'type': phase, 'priority': 10, 'dynamic': 0, 'content': text})
    else:
        if role == 'driver':
            parallel(lambda r: backend(v, r, r), readers)
        elif role != 'js':
            config = state['stores']['log' if role == 'observed' else 'off']
            check(config['ready'], 'Missing configuration')
            api(v + '/resource', 'POST', {'name': 'pulse_config', 'resource_id': config['id']})
        artifact = 'observed' if role == 'off' else role
        path = root / (artifact + '.wasm')
        digest = state['pins'][path.name]
        data = package(row['name'], {'file': path, 'sha256': digest})
        row.update(wasm=digest, sha512=hashlib.sha512(data).hexdigest())
        meta = api(v + '/package', 'PUT', binary=data)['metadata']
        check(meta['hashsum'] == row['sha512'], 'Uploaded bytes changed')
        row['filesHash'] = meta['files_hash']
    check(api(v + '/validate')['status'] == 'ok', 'Invalid version')
    row['activationAttempted'] = True
    save()
    api(v + '/activate', 'PUT')
    row['active'] = True
    save()
    print('activated', role, flush=True)


def inspect(role):
    row = state['services'][role]
    service = '/service/' + ident(row['id'])
    active = api(service + '/details')['active_version']
    check(active['active'] and active['number'] == 1, 'Unexpected version')
    check([d['name'] for d in active['domains']] == [row['domain']], 'Unexpected domain')
    targets = readers if role == 'driver' else ['driver'] if role in shields else []
    expected = sorted((t, state['services'][t]['domain']) for t in targets)
    check(sorted((b['name'], b['address']) for b in active['backends']) == expected, 'Unexpected backend')
    if role in shields:
        check(api(service + '/version/1/backend')[0]['shield'] == shields[role], 'Unexpected shield')
    else:
        meta = api(service + '/version/1/package')['metadata']
        check((meta['hashsum'], meta['files_hash']) == (row['sha512'], row['filesHash']), 'Package mismatch')
    row['verified'] = True
    save()
    print('verified', role, flush=True)


def deploy():
    if command == 'readers':
        check(all(state['stores'][m]['ready'] for m in stores), 'Incomplete config')
        parallel(launch, readers)
    elif command == 'driver':
        check(all(state['services'][m]['active'] for m in readers), 'Incomplete readers')
        launch('driver')
    elif command == 'relays':
        check(state['services']['driver']['active'], 'Missing driver')
        parallel(launch, shields)
    elif command == 'verify':
        check(set(state['services']) == {*readers, 'driver', *shields}, 'Incomplete service set')
        parallel(inspect, list(state['services']))


def run():
    global state
    if command == 'init':
        check(state is None, 'Use a fresh directory')
        pins = {name: digest for digest, name in
                (line.split() for line in (root / 'SHA256SUMS').read_text().splitlines())}
        check(set(pins) == {'observed.wasm', 'control.wasm', 'driver.wasm', 'js.wasm'}, 'Invalid build')
        for name, digest in pins.items():
            check(hashlib.sha256((root / name).read_bytes()).hexdigest() == digest, 'Changed build')
        state = {'prefix': 'pm5-' + secrets.token_hex(14), 'services': {}, 'stores': {}, 'pins': pins}
        save()
        parallel(store, stores)
        return
    check(re.fullmatch('pm5-[0-9a-f]{28}', state['prefix']), 'Wrong run')
    if command in ('headers', 'log'):
        check((state.get('mode'), command) in [(None, 'headers'), ('headers', 'log')], 'Wrong phase')
        row = state['stores']['log']
        route = store_route + '/' + ident(row['id'])
        owned(row, 'log', route)
        item = route + '/item/cache_observation'
        api(item, 'PUT', {'item_value': command})
        check(api(item)['item_value'] == command, 'Config mismatch')
        state['mode'] = command
        save()
    elif command == 'retire':
        parallel(retire, list(state['services']))
        parallel(remove_store, list(state['stores']))
    elif command in ('readers', 'driver', 'relays', 'verify'):
        deploy()
    else:
        raise ValueError('Unknown command')


if __name__ == '__main__':
    run()
