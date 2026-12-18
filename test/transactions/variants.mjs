import assert from 'node:assert/strict';

// The skip build uses the original handler. Only the request budget changes.
// The gated build preserves the key and both response branches. Hold only a
// proven miss, so waiters cannot contact the origin or prime the cache.
export function variants(examples) {
  return examples.filter(test => test.mode === 'fill').flatMap(test => {
    const branch = "  if (found.status === 'miss') {";
    assert.equal(test.source.split(branch).length, 2);
    const gate = `
    if (ctx.req.path === '/owner') {
      const ready = await ctx.fetch('https://origin.test/gate').text();
      if (ready !== 'ok') return ctx.text('Origin failed', { status: 503 });
    }`;
    return [
      { ...test, id: test.id + '-skip', budget: 250 },
      { ...test, id: test.id + '-gate', gate: true, source: test.source.replace(branch, branch + gate) }
    ];
  });
}
