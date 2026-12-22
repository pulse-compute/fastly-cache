'use strict';
// All clock inputs are nanoseconds. Expected select timeouts are literal
// milliseconds, independent of the provider's cutoff calculation.
const ms = 1000000;
const cap = 150 * ms;
const drop = 'start select drop';
const acquired = 'start select acquire';
const known = acquired + ' state';
const cancelled = known + ' cancel close';
const filled = known + ' insert write publish close';
const hit = known + ' length body readerClose close';
const timeout = { noReady: true, wake: cap };
const hard = { status: 504, lookups: 0 };
const gateway = 'Gateway Timeout';
const cases = [];
function add(name, events, body, options = {}) {
  cases.push({ name, guest: 'probe', events, body, lookups: 1, mutations: 0,
    ticks: events.includes('select') ? (options.guest === 'required' ? 1000 : 150) : undefined, ...options });
}

// The required reader uses a 4 s request budget. Both profiles reserve 250 ms.
add('optional skip', '', 'Home', { guest: 'optional', prior: 750 * ms });
add('required skip', '', 'Unavailable', { guest: 'required', prior: 3750 * ms, status: 503 });
add('optional timeout', drop, 'Home', { guest: 'optional', ...timeout });
add('required timeout', drop, 'Unavailable', { guest: 'required', noReady: true, wake: 1000 * ms, status: 503 });
add('optional cutoff', drop, 'Home', { guest: 'optional', wake: 150 * ms });
add('required after optional cutoff', hit, 'Featured', { guest: 'required', hit: true, wake: 225 * ms });
add('required at old cutoff', hit, 'Featured', { guest: 'required', hit: true, wake: 400 * ms });
add('required delayed sibling', hit, 'Featured', { guest: 'required', hit: true, wake: 755627800 });
add('required shortened allowance', drop, 'Unavailable', {
  guest: 'required', prior: 3000 * ms, ticks: 750, wake: 750 * ms, status: 503
});
add('required just before cutoff', hit, 'Featured', { guest: 'required', hit: true, wake: 1000 * ms - 1 });
add('required at cutoff', drop, 'Unavailable', { guest: 'required', wake: 1000 * ms, status: 503 });
add('required after cutoff', drop, 'Unavailable', { guest: 'required', wake: 1000 * ms + 1, status: 503 });
add('required reserve and dispatch', drop, 'Unavailable', {
  guest: 'required', prior: 3400 * ms, dispatch: 40 * ms + 1, ticks: 309, wake: 310 * ms - 1, status: 503
});
add('optional fill', filled, 'Home / Featured', { guest: 'optional' });
add('required hit', hit, 'Featured', { guest: 'required', hit: true });
add('explicit cancel', cancelled, 'cancelled', { guest: 'cancel' });
add('required hard expiry', drop, gateway, { guest: 'required', ...hard, wake: 4000 * ms });

// Original deadline 1000 ms, reserve 250 ms. Dispatch spends the same
// allowance as select. Sub-millisecond waits cannot safely be rounded up.
add('reserve only', '', 'skipped', { prior: 750 * ms });
add('less than reserve', '', 'skipped', { prior: 751 * ms });
add('less than one tick before dispatch', '', 'skipped', { prior: 749 * ms + 1 });
add('one full tick', drop, 'timeout', { prior: 749 * ms, ticks: 1, wake: ms });
add('reserve limits wait', drop, 'timeout', { prior: 650 * ms, ticks: 100, wake: 100 * ms });
add('reserve and dispatch', drop, 'timeout', {
  prior: 650 * ms, dispatch: 40 * ms + 1, ticks: 59, wake: 60 * ms - 1
});
add('cap and dispatch', drop, 'timeout', { dispatch: 40 * ms + 1, ticks: 109, wake: 110 * ms - 1 });
add('sub-tick after dispatch', 'start drop', 'skipped', { dispatch: cap - 1 });
add('dispatch consumes allowance', 'start drop', 'timeout', { dispatch: cap });
add('ready one ns before cutoff', filled, 'filled', { wake: cap - 1, mutations: 1 });
add('ready at cutoff', drop, 'timeout', { wake: cap });
add('ready one ns late', drop, 'timeout', { wake: cap + 1 });
add('early empty wake', drop, 'timeout', { noReady: true, wake: ms });
add('single soft timeout', drop, 'timeout', timeout);
add('second wait on same ticket', drop, null, { ...timeout, path: '/again', guard: 294 });
// Both plans reject the replay inside the hook. Only the fetch-capable
// plan restores the outer settlement's saved diagnostic on normal return.
const replay = { path: '/replay', witness: 'ticket replay' };
add('replay timeout with fetch in plan', drop, 'timeout', { ...timeout, ...replay });
add('replay owner with fetch in plan', filled, 'filled', { ...replay, mutations: 1 });
const cacheOnly = { guest: 'cache-only', path: '/replay', guard: 171 };
add('replay timeout in cache-only plan', drop, null, { ...timeout, ...cacheOnly });
add('replay owner in cache-only plan', cancelled, null, cacheOnly);

add('clock fails before dispatch', '', gateway, { ...hard, clockError: 'request' });
add('hard expiry before dispatch', '', gateway, { ...hard, prior: 1000 * ms });
add('clock fails on wake', drop, gateway, { ...hard, clockError: 'select' });
add('clock regresses one ns', drop, gateway, { ...hard, prior: ms, wake: -1 });
add('hard expiry during dispatch', 'start drop', gateway, { ...hard, dispatch: 1000 * ms });
add('hard expiry at wake', drop, gateway, { ...hard, wake: 1000 * ms });
add('hard expiry dropping waiter', drop, gateway, { ...hard, ...timeout, block: 'drop', delay: 850 * ms });
add('hard expiry acquiring transaction', acquired + ' close', gateway, { ...hard, block: 'acquire', delay: 970 * ms });
add('expiry on owner state', cancelled, gateway, { ...hard, block: 'state', delay: 970 * ms });
add('blocking acquire past wait cap', filled, 'filled', { block: 'acquire', delay: 300 * ms, mutations: 1 });
add('expiry before publication', known + ' insert write abandon close', gateway,
  { status: 504, block: 'write', delay: 970 * ms });
add('publication outlives deadline', filled, gateway, { status: 504, block: 'publish', delay: 970 * ms });

add('claim survives backend await', known + ' fetch insert write publish close', 'filled:Featured', { path: '/await', fetches: 1, mutations: 1 });
add('expiry across backend await', known + ' fetch cancel close', gateway,
  { path: '/await', fetches: 1, block: 'fetch', delay: 970 * ms, status: 504 });
add('wrong key cannot consume right', filled, 'filled', { path: '/wrong', mutations: 3 });
add('equal string has no authority', filled, 'filled', { path: '/copy', mutations: 1, witness: 'copied reference' });
add('fill then reuse', filled, 'filled:claim:claim', { path: '/duplicate', mutations: 3 });
add('cancel then reuse', cancelled, 'cancelled:claim:claim', { path: '/cancel', mutations: 3 });
add('close with unspent claim', cancelled, 'early', { path: '/early' });
add('failed disposal still revokes', cancelled, 'early', { path: '/early', fail: 'cancel', cleanup: true });
add('trap with live owner', known, null, { path: '/trap', trap: true });
add('fresh instance after trap', filled, 'filled', { mutations: 1 });
// Check both the public responses and the diagnostic returned to the
// application. Every trace allows exactly one attempt, including the case
// where publication succeeded but its acknowledgement was lost.
for (const [fail, events, code] of [
  ['insert', known + ' insert close', 'insert'],
  ['write', known + ' insert write abandon close', 'write'],
  ['publish', filled, 'write']
]) {
  const fault = { fail, status: 503, cleanup: fail === 'publish' };
  for (const guest of ['optional', 'required']) {
    add(guest + ' uncertain ' + fail, events, 'Unavailable', { ...fault, guest });
  }
  add('outcome for ' + fail, events, code + '/unknown', { ...fault, mutations: 1 });
}
add('timed out without a claim', drop, 'timeout', { path: '/waiter', ...timeout });
add('skipped without a claim', '', 'skipped', { path: '/waiter', prior: 750 * ms });
add('follower hit without a claim', hit, 'hit:Featured', { path: '/waiter', hit: true });
module.exports = cases;
