// FCQ-02 uses the standalone package only. The four backend names are the
// fixed slots of the pinned Pulse provisioning script.
export const roles = {
  live: { budget: 2000, diagnostic: false },
  prepared: { budget: 2000, diagnostic: true },
  simple: { budget: 1000, diagnostic: false },
  transaction: { budget: 1000, diagnostic: true }
};

export const plan = [];
for (const [role, config] of Object.entries(roles)) {
  for (const mode of ['fill', 'prompt', 'slow', 'revoke', 'cancel', 'interrupt', 'skip']) {
    if (mode === 'revoke' && !config.diagnostic) continue;
    plan.push({ ...config, role, mode, id: String(6200 + plan.length) });
  }
}

export function key(t) {
  return ['fcq01', 'fcq02', t.role, t.budget, 'html', 'p' + t.id, t.mode, 'utf8'].join(':');
}
export const content = t => 'edition·' + key(t) + '·✓';
export const optional = (t, who) => (t.mode === 'slow' && +who >= 1 && +who <= 5)
  || (t.mode === 'skip' && who === '00');
export const reply = (status, text = '', headers = {}) => new Response(text, {
  status, headers: { ...headers, 'cache-control': 'private, no-store', 'surrogate-control': 'no-store' }
});
export async function matches(value, digest) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value || ''));
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('') === digest;
}
