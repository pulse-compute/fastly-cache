'use strict';
// Adapted from Pulse's Apache-2.0 bounded returning tests. This file runs
// inside the installed consumer. No provider source checkout is on its path.
const assert = require('node:assert/strict');
const path = require('node:path');
const compiler = require('@pulse-compute/wasm-compiler/canonical-project-compiler');
const { buildCanonicalNativePlan } = require('@pulse-compute/wasm-compiler/canonical-native-plan');
const platform = require('./node_modules/@pulse-compute/provider-fastly/src/build/native-platform-capabilities');
const { assertExactProviderNative } = require('./node_modules/@pulse-compute/provider-fastly/src/build/canonical-target');

// Reviewed lookup + fill + cancel set. The two CLI grants remain separate.
const returningSha256 = '40c8b25661e28ab25364ee39753bf001d8818784849a85ebdf78ecfc365d00d8';

function hooks(site) {
  // Only this guest uses lifecycle instrumentation. It has no JWT operations,
  // so reuse the provider test counter instead of exporting rights or tickets.
  // The low two nibbles count accepted lookups and mutation results.
  // Higher bits witness verified closure (256) and a rejected probe (4096).
  const owner = 'test.boundary';
  return [{
    point: 'effect.settle', owner, order: 1,
    body: `  if (effect == ${site} && __pulse_fastly_request_path == "/again") {
      if (ticket <= 0 || unchecked(__pulse_invocation_tickets[effect]) != ticket ||
          pulseReturningWait(910) != "closed" || __pulse_fastly_error_stage != 294) unreachable()
      return false
    }
    return true`
  }, {
    point: 'effect.deliver', owner, order: 1,
    before: '  // Observe the accepted result before the driver clears the ticket.',
    after: `  if (accepted == 1 && __pulse_returning_owns(effect) && effect != ${site}) {
      __pulse_fastly_jwt_schema_calls += 16
      if (__pulse_fastly_request_path == "/duplicate" && pulseReturningHold("second").length > 0) unreachable()
    }
    if (effect == ${site} && accepted == 1) {
      __pulse_fastly_jwt_schema_calls++
      if (__pulse_fastly_request_path == "/waiter" && (__pulse_returning_issued ||
          __pulse_returning_reference.length != 0 || held != -1)) unreachable()
      if (__pulse_fastly_request_path == "/trap" && __pulse_returning_reference.length > 0) unreachable()
      if (__pulse_fastly_request_path == "/replay") {
        if (__pulse_fastly_jwt_schema_calls != 1 || __pulse_returning_ticket <= 0 ||
            __pulse_invocation_settle(effect, __pulse_returning_ticket, result) != 0 ||
            __pulse_fastly_error_stage != 171) unreachable()
        __pulse_fastly_jwt_schema_calls += 4096
      }
      if (__pulse_fastly_request_path == "/copy") {
        const copy = String.fromCharCode(60, 62)
        if (copy != __pulse_returning_reference || pulseReturningTake(__pulse_returning_key, copy)) unreachable()
        __pulse_fastly_jwt_schema_calls += 4096
      }
    }`
  }, {
    point: 'invocation.closed', owner, order: 1,
    body: `  if (!__pulse_returning_disposed || __pulse_returning_reference.length != 0 ||
        __pulse_returning_key.length != 0 || __pulse_returning_ticket != 0 || held != -1) unreachable()
    __pulse_fastly_jwt_schema_calls += 256`
  }];
}

function build(file) {
  const cwd = process.cwd();
  const compiled = compiler.compileCanonicalProject(path.resolve(file),
    { rootDir: cwd, workspaceRoot: cwd, strict: true, requireAsync: true });
  const plan = buildCanonicalNativePlan(compiled);
  const lookups = plan.effects.filter(e => e.operation === 'lookup');
  assert.equal(lookups.length, 1);
  const bindings = { returningSha256, backends: { 'https://origin.test': 'origin' } };
  const native = platform.compileFastlyNativePlatformCapabilitiesPlan(plan, {
    cwd, maxDurationMs: 1000, bindings, lifecycleServices: hooks(plan.effects.indexOf(lookups[0])),
    realizationArtifacts: compiler.packageRealizationArtifactsForCompiled(compiled)
  });
  assertExactProviderNative(native, bindings);
  const close = native.source.match(/function __pulse_returning_close\(\): void \{[^}]*\}/)?.[0];
  assert.match(close, /__pulse_returning_revoke\(\)[^}]*__fastly_cache_lookup_dispose\(\)/);
  return native.wasm;
}
module.exports = { build, returningSha256 };
