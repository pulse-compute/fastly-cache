const fs = require('node:fs');
const { join, resolve } = require('node:path');
const { hash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const grants = { ...require('../../lookup-grants.json'), ...require('../../refresh-grants.json') };
const [, , consumer, directory] = process.argv;
const root = resolve(directory);
fs.mkdirSync(root, {mode:0o700, recursive:true});
const source = fs.readFileSync(join(__dirname, 'reader.ts'), 'utf8');
const config = fs.readFileSync(join(consumer, '.pulse/config.ts'), 'utf8');
const pins = {};
for (const [role, name] of Object.entries({
  plain:'lookupRequired', inspect:'inspectRequired', renew:'lookupRequiredForRefresh'
})) {
  const owned = role === 'renew';
  const grant = grants[name]['lookup+fillWithMetadata+cancel' + (owned ? '+refresh' : '')];
  const dir = join(root, role);
  fs.mkdirSync(join(dir, '.pulse'), {recursive:true});
  if (!fs.existsSync(join(dir,'node_modules'))) fs.symlinkSync(resolve(consumer,'node_modules'),join(dir,'node_modules'));
  const code = source.replace('lookupRequired as read', name + ' as read' + (owned ? ', refresh' : ''))
    .replace('// OWNER', owned ? `if (found.status === 'revalidate') {
    const updated = await refresh(ctx, key, found.claim, 120, changed ? 'r2' : 'r1', 'original', 30, !denied);
    return ctx.text(updated.status);
  }` : '');
  fs.writeFileSync(join(dir,'app.ts'),code);
  fs.writeFileSync(join(dir,'.pulse/config.ts'),config.replace(/[a-f0-9]{64}/, grant)
    .replace(',"backends":{"https://origin.test":"origin"}',''));
  execFileSync(process.execPath,['--no-global-search-paths','node_modules/@pulse-compute/cli/bin/pulse.js','build','--json'], {cwd:dir});
  const binary = fs.readFileSync(join(dir,'out/bin/main.wasm'));
  fs.writeFileSync(join(root,role+'.wasm'),binary);
  const imports = WebAssembly.Module.imports(new WebAssembly.Module(binary))
    .filter(i=>i.module==='fastly_cache').map(i=>i.name).sort();
  pins[role]={grant, bytes:binary.length, sha256:hash('sha256',binary), imports};
  console.log(role,binary.length);
}
fs.writeFileSync(join(root,'readers.json'),JSON.stringify(pins,null,2)+'\n');
