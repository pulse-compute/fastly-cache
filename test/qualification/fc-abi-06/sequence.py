"""Group the short revision lifecycle per POP without changing any reader or expected result."""
from pathlib import Path
import hashlib
import shutil
import sys

archive, target = map(Path, sys.argv[1:])
root = target/'runner'
if root.exists():
    raise FileExistsError('Choose a new runner directory')
shutil.copytree(archive/'runner', root)
cache = root/'pulse/wasm/test/qualification/cache'
changed = set()


def patch(name, before, after):
    path = cache/name
    s = path.read_text()
    if s.count(before) != 1:
        raise ValueError('Unrecognized runner '+name)
    path.write_text(s.replace(before, after))
    changed.add(path.resolve())


plan = 'review/plan.mjs'
patch(plan, "['seed-access','still-warm']", "['seed-access','still-warm'],['seed-old','restore']")
patch(plan, 'end-i>=5', 'end-i>=6')
patch(plan, 'batch.length>5', 'batch.length>6')
driver = 'review/driver.js'
patch(driver, '      const one=await trial(entry,', '''      const start=Date.now();
      if (entry.mode==='stale-link') await new Promise(resolve=>setTimeout(resolve,2010));
      const elapsed=Date.now()-start;
      const one=await trial(entry,''')
patch(driver, '      rows.push(one);', """      if (entry.mode==='stale-link') one.pause=elapsed;
      rows.push(one);""")
host = 'review/hosted.cjs'
patch(host, """      if (t.mode==='stale-link' && t.site===sites[0]) {
        const at=performance.now();
        await sleep(2010);
        delay[t.budget]=performance.now()-at;
      }
""", '')
patch(host, 'const rows=[],delay={},queued=[];', 'const rows=[],delay={},queued=[],pauses={};')
patch(host, '      assert.equal(r.id,t.id);', """      assert.equal(r.id,t.id);
      if (t.mode==='stale-link') {
        assert(Number.isSafeInteger(r.pause) && r.pause>=2000);
        pauses[t.id]=r.pause;
        save('pauses',pauses);
        delay[t.budget]=Math.min(delay[t.budget]??Infinity,r.pause);
        delete r.pause;
      }""")
# Only the external relay's envelope grows. Each of the six requests still has 4 s.
patch('hosted/control.py', "'first_byte_timeout': 15000", "'first_byte_timeout': 29000")
sums = root/'SHA256SUMS'
lines = []
for line in sums.read_text().splitlines():
    old, name = line.split(maxsplit=1)
    path = (root/name).resolve()
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    if path in changed:
        changed.remove(path)
    elif old != digest:
        raise ValueError('Unexpected change')
    lines.append(digest+'  '+name)
if changed:
    raise ValueError('Unpinned source')
sums.write_text('\n'.join(lines)+'\n')
