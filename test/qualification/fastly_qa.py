"""Shared Fastly QA packaging and API helpers. No network activity on import."""
import gzip
import hashlib
import io
import json
import os
import re
import secrets
import tarfile
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def api(route, method='GET', fields=None, binary=None, absent=False):
    headers = {'Fastly-Key': os.environ['FASTLY_API_TOKEN'], 'Accept': 'application/json'}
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
