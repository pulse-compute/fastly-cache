// Adapted from Pulse's Apache-2.0 cache experiments for the standalone package.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { npmPackage, contractId } = require('./pulse.package.json');
const definitions = require('./definitions.cjs');

const readRuntime = file => fs.readFileSync(path.join(__dirname, 'runtime', file + '.as.ts'), 'utf8');

// Keep the original runtime bytes and grants intact. Weave the two inspection
// sites into that same state machine, failing closed if either site changes.
function replaceOnce(source, site, replacement) {
  const parts = source.split(site);
  if (parts.length !== 2) throw new Error('Expected one cache runtime site: ' + site);
  return parts.join(replacement);
}

function inspectionRuntime(owner = false) {
  let source = readRuntime('lookup');
  const state = 'const state = load<i32>(ptr+20)';
  source = replaceOnce(source, state, state + `
    const freshness = new Freshness()
    if ((state & 1) != 0) freshness.read(h, ptr+32, key)`);
  source = replaceOnce(source, 'result = openHit(h, ptr)', 'result = freshness.attach(openHit(h, ptr))');
  let inspection = readRuntime('inspect');
  if (owner) {
    const obligation = 'if ((state & 8) != 0) {';
    source = replaceOnce(source, obligation, obligation +
      '\n      if ((state & 1) != 0) return transferOwner(h, key, freshness)');
    inspection = replaceOnce(inspection, 'result.status != "hit"',
      'result.status != "hit" && result.status != "revalidate"') + readRuntime('owner');
  }
  return replaceOnce(readRuntime('metadata'), 'validRecord', 'validReadRecord') + inspection + source;
}

// Keep claim consumption, body writes and cleanup identical to an ordinary fill.
function metadataRuntime() {
  let source = replaceOnce(readRuntime('fill'), 'ttl: f64)',
    'ttl: f64, revision: string, validator: string, swr: f64)');
  const config = 'const config = new ArrayBuffer(128), ptr = changetype<usize>(config)';
  source = replaceOnce(source, config, `if (swr < 0 || swr > 300 || swr != Math.floor(swr) ||
      revision != key.split(":")[5] || validator.length > 256) return rejectFill(h, failure("metadata"))
  const record = Uint8Array.wrap(String.UTF8.encode("v1:" + revision + ":" + validator))
  if (!validWriteRecord(key, record, record.length)) return rejectFill(h, failure("metadata"))
  ${config}
  store<u64>(ptr+32, u64(swr) * 1000000000)
  store<usize>(ptr+56, record.dataStart)
  store<u32>(ptr+60, record.length)`);
  source = replaceOnce(source, '__fastly_cache_fill(h, 64,', '__fastly_cache_fill(h, 64 | 16 | 128,');
  return replaceOnce(readRuntime('metadata'), 'validRecord', 'validWriteRecord') + source;
}

const isOwner = name => name === 'lookupForRefresh' || name === 'lookupRequiredForRefresh';

function contribution(name, owner = false) {
  const { hostExtensions } = require('@pulse-compute/wasm-contracts/provider/toolchain');
  if (typeof hostExtensions?.returning?.binding !== 'function') {
    throw new Error('Fastly Cache requires Pulse returning host extensions with bounded wait support.');
  }
  if (!Object.hasOwn(definitions, name)) throw new Error('Unknown cache operation');
  const definition = definitions[name];
  const { operation } = definition;
  let runtime = isOwner(name) ? inspectionRuntime(true)
    : name === 'inspect' || name === 'inspectRequired' ? inspectionRuntime()
    : name === 'fillWithMetadata' ? metadataRuntime() : readRuntime(operation);
  if (owner === true && operation === 'fill') {
    // A cold-miss claim may insert. A revalidation claim may only update or cancel.
    const consumed = 'if (h == -1) return failure("claim")';
    runtime = replaceOnce(runtime, consumed, consumed +
      '\n  if (heldRevision.length) return rejectFill(h, failure("claim"))');
  }
  return { id: npmPackage + ':' + operation, version: hostExtensions.VERSION, kind: 'host-extension',
    mediaType: 'text/assemblyscript', package: npmPackage, contractId,
    data: hostExtensions.returning.binding(definition, '__fastly_cache_' + operation, runtime) };
}
function build({ typescript: ts, sourceFile: source }) {
  const effects = [], diagnostics = [], used = new Map(), bindings = new Map();
  const checker = ts.createProgram([source.fileName], { noLib: true, noResolve: true }, {
    ...ts.createCompilerHost({}), getSourceFile: file => file === source.fileName ? source : undefined
  }).getTypeChecker();
  const symbol = node => node && checker.getSymbolAtLocation(node);
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || statement.moduleSpecifier.text !== npmPackage) continue;
    const clause = statement.importClause;
    if (!clause || clause.isTypeOnly || !clause.namedBindings || !ts.isNamedImports(clause.namedBindings)) continue;
    for (const spec of clause.namedBindings.elements) {
      const name = (spec.propertyName || spec.name).text;
      if (!spec.isTypeOnly && Object.hasOwn(definitions,name) && symbol(spec.name)) bindings.set(symbol(spec.name),name);
    }
  }
  function visit(node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const name = bindings.get(symbol(node.expression));
      if (name) {
        const { id, inputs, operation } = definitions[name];
        const start = node.getStart(source);
        const pos = source.getLineAndCharacterOfPosition(start);
        const loc = { file: source.fileName, start: { line: pos.line + 1, column: pos.character + 1, offset: start } };
        const local = node.parent.parent;
        let owner = node.parent;
        while (owner && !ts.isFunctionLike(owner)) owner = owner.parent;
        const context = owner?.parameters[0]?.name;
        const valid = ts.isAwaitExpression(node.parent) && ts.isVariableDeclaration(local)
          && ts.isIdentifier(local.name) && local.initializer === node.parent && !node.questionDotToken
          && node.arguments.length === inputs.length + 1 && !node.arguments.some(ts.isSpreadElement)
          && context && ts.isIdentifier(context) && ts.isIdentifier(node.arguments[0])
          && symbol(context) && symbol(context) === symbol(node.arguments[0]);
        if (!valid) diagnostics.push({ code: 'PULSE_HOST_EXTENSION_PLACEMENT', severity: 'error', loc,
          message: 'Bind the awaited operation to a local with the current handler context.' });
        else if (used.has(operation) && used.get(operation) !== name) {
          diagnostics.push({ code: 'PULSE_HOST_EXTENSION_CONFLICT', severity: 'error', loc,
            message: 'Select one reader and one fill shape per build. Each set requires its own grant.' });
        } else {
          used.set(operation, name);
          effects.push({ version: 'pulse.canonical-package-effect.v1', package: npmPackage, contractId,
            import: npmPackage, kind: 'host.extension', providerKind: 'host-extension', operation,
            capability: 'host.extension', providerRequirements: ['host.extension'], result: 'object', placement: 'variable',
            loc, range: { start, end: node.getEnd() }, resource: { kind: 'literal', value: id }, payload: {},
            runtimeInputs: inputs.map(({name}, i) => ({ name, argumentIndex: i+1, source: 'package-call-argument' })) });
        }
      }
    }
    ts.forEachChild(node,visit);
  }
  visit(source);
  const owner = isOwner(used.get('lookup'));
  if (used.has('refresh') && !owner) {
    diagnostics.push({ code: 'PULSE_HOST_EXTENSION_PLACEMENT', severity: 'error',
      loc: effects.find(e => e.operation === 'refresh').loc,
      message: 'Refresh requires lookupForRefresh or lookupRequiredForRefresh in the same build.' });
  }
  const hasErrors = diagnostics.length > 0;
  return { artifact: { version: 'pulse.fastly-cache.v1', status: hasErrors ? 'error' : 'ok', contractId, package: npmPackage },
    canonicalEffects: effects, realizationArtifacts: [...used.values()].map(name => contribution(name, owner)), diagnostics, hasErrors };
}
module.exports = { build, contribution };
