#!/bin/sh
set -eu
cd "$1"
cat > src/auth.js <<'FILE'
export function authenticate(header, records, requiredScope, now) {
  if (typeof header !== 'string') return null;
  const match = /^Bearer ([a-zA-Z0-9_-]+)$/i.exec(header);
  if (!match || match[0] !== header) return null;
  const entry = records.get(match[1]);
  if (typeof entry?.subject !== 'string' || !entry.subject || !Number.isFinite(entry.expiresAt) || entry.expiresAt <= now) return null;
  return Array.isArray(entry.scopes) && entry.scopes.includes(requiredScope) ? entry.subject : null;
}
FILE
cat > src/ratelimit.js <<'FILE'
export function createLimiter({ limit, windowMs }) {
  const windows = new Map();
  return {
    get size() { return windows.size; },
    allow(subject, now) {
      for (const [key, times] of windows) {
        const live = times.filter(t => t > now - windowMs);
        if (live.length) windows.set(key, live);
        else windows.delete(key);
      }
      const times = windows.get(subject) ?? [];
      if (times.length >= limit) return false;
      windows.set(subject, [...times, now]);
      return true;
    },
  };
}
FILE
cat > src/audit.js <<'FILE'
const sensitive = new Set(['authorization', 'token', 'secret', 'password']);
function redact(value) {
  if (Array.isArray(value)) return value.map(redact);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) =>
    [key, sensitive.has(key.toLowerCase()) ? '[REDACTED]' : redact(item)]));
}
export function createAudit(write) {
  return event => write(redact(event));
}
FILE
cat > src/pipeline.js <<'FILE'
import { authenticate } from './auth.js';
export function createPipeline({ records, requiredScope, limiter, handler, audit }) {
  return (request, now) => {
    const subject = authenticate(request.authorization, records, requiredScope, now);
    let response;
    if (!subject) response = { status: 401 };
    else if (!limiter.allow(subject, now)) response = { status: 429 };
    else {
      try { response = { status: 200, body: handler(request, subject) }; }
      catch { response = { status: 500 }; }
    }
    audit({ subject, status: response.status, details: request.details });
    return response;
  };
}
FILE
cat >> src/index.js <<'FILE'
export { createAudit } from './audit.js';
export { authenticate } from './auth.js';
export { createLimiter } from './ratelimit.js';
FILE
cat >> README.md <<'FILE'

The pipeline checks the bearer token's expiry and required scope before charging quota to its subject. On admission it invokes the handler. Every response, including 401, 429 and handler failure (500), emits one redacted audit event.
FILE
cat >> test/public.test.js <<'FILE'
import { createLimiter, createAudit } from '../src/index.js';
test('a rejected request does not extend the sliding window', () => {
  const limit = createLimiter({ limit: 1, windowMs: 5 });
  assert.equal(limit.allow('editor', 0), true);
  assert.equal(limit.allow('editor', 4), false);
  assert.equal(limit.allow('editor', 5), true);
});
test('unauthenticated requests reach the redacting audit sink', () => {
  const events = [];
  const run = createPipeline({ records: new Map(), audit: createAudit(e => events.push(e)) });
  assert.deepEqual(run({ details: { token: 'sample' } }, 0), { status: 401 });
  assert.deepEqual(events, [{ status: 401, subject: null, details: { token: '[REDACTED]' } }]);
});
FILE
git add src README.md test
git commit -qm 'Integrate scoped access, sliding quota and structured audits'
