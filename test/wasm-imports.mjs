// Independent ABI expectations for the installed consumer. Run in a separate
// Node process with --experimental-wasm-type-reflection, never in the compiler.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const [, , file, mode] = process.argv;
assert(['fill', 'cancel', 'plain', 'gate', 'observed', 'inspect', 'metadata', 'refresh', 'authority'].includes(mode));
const module = new WebAssembly.Module(readFileSync(file));
const actual = WebAssembly.Module.imports(module).map(({ module, name, kind, type }) =>
  ({ module, name, kind, parameters: type.parameters, results: type.results }));

const expected = [];
function add(module, fields) {
  for (const [name, shape] of Object.entries(fields)) {
    const parameters = Array.isArray(shape) ? shape : Array(shape).fill('i32');
    expected.push({ module, name, kind: 'function', parameters, results: ['i32'] });
  }
}
add('fastly_abi', { init: ['i64'] });
add('fastly_http_req', { body_downstream_get: 2, method_get: 4, uri_get: 4 });
add('fastly_http_body', { new: 1, write: 5 });
add('fastly_http_resp', { new: 1, header_append: 5, send_downstream: 3, status_set: 2 });
// The explicit request deadline also needs these in the plain control.
add('fastly_async_io', { select: 4 });
add('wasi_snapshot_preview1', { clock_time_get: ['i32', 'i64', 'i32'] });
if (mode !== 'plain') {
  add('fastly_http_body', { close: 1, read: 4 });
  add('fastly_http_resp', { status_get: 2 });
  // Lookup needs transaction_cancel to release an unconsumed claim.
  add('fastly_cache', { transaction_lookup_async: 5, get_state: 2, get_body: 4,
    transaction_cancel: 1, close: 1, cache_busy_handle_wait: 2, close_busy: 1, get_length: 2 });
  if (mode === 'authority') add('fastly_config_store', { open: 3, get: 6 });
  if (mode === 'refresh' || mode === 'authority') add('fastly_cache', { transaction_update: 3 });
  if (mode === 'inspect' || mode === 'metadata' || mode === 'refresh' || mode === 'authority') {
    add('fastly_cache', { get_age_ns: 2, get_max_age_ns: 2, get_hits: 2, get_stale_while_revalidate_ns: 2, get_user_metadata: 4 });
    // Only the example handler opts into POP and region.
    if (mode === 'inspect') add('wasi_snapshot_preview1', { environ_sizes_get: 2, environ_get: 2 });
  }
  if (mode !== 'cancel') {
    add('fastly_cache', { transaction_insert: 4 });
    add('fastly_http_body', { abandon: 1 });
  }
}
if (mode === 'observed') {
  add('fastly_config_store', { open: 3, get: 6 });
  add('fastly_http_req', { header_value_get: 6 });
  add('fastly_http_downstream', { downstream_client_ip_addr: 3 });
  add('fastly_geo', { lookup: 5 });
  add('fastly_device_detection', { lookup: 5 });
  add('wasi_snapshot_preview1', { environ_sizes_get: 2, environ_get: 2, fd_write: 4 });
}
if (mode === 'gate') {
  add('fastly_http_req', { new: 1, method_set: 3, uri_set: 3, header_append: 5, send_async: 5,
    pending_req_poll_v2: 5, pending_req_wait_v2: 4, close: 1 });
  add('fastly_http_resp', { close: 1 });
  add('wasi_snapshot_preview1', { fd_write: 4 });
}
const ordered = rows => rows.toSorted((a, b) => a.module.localeCompare(b.module) || a.name.localeCompare(b.name));
assert.deepEqual(ordered(actual), ordered(expected), mode + ' binary import signatures');
console.log(JSON.stringify(actual));
