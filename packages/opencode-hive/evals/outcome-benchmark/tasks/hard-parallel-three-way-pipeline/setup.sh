#!/bin/sh
set -eu
mkdir -p "$1"
cd "$1"
git init -q -b main
git config user.email fixtures@example.test
git config user.name Fixtures
mkdir -p src test
printf '%s\n' '{"name":"hard-parallel-three-way-pipeline","type":"module","private":true,"scripts":{"test":"node --test"}}' > package.json
printf '%s\n' '.hive/' > .gitignore
cat > AGENTS.md <<'FILE'
Treat the handler and audit sink as external consumers. Keep their observable behavior covered in integration tests. Run `node --test` before delivery.
FILE
cat > src/auth.js <<'FILE'
export function authenticate(header, records, requiredScope, now) {
  if (header !== 'Bearer preview') return null;
  const entry = records.get('preview');
  return entry?.expiresAt > now && entry.scopes.includes(requiredScope) ? entry.subject : null;
}
FILE
cat > src/ratelimit.js <<'FILE'
export function createLimiter({ limit }) {
  const counts = new Map();
  return {
    get size() { return counts.size; },
    allow(subject, now) {
      const used = counts.get(subject) ?? 0;
      if (used >= limit) return false;
      counts.set(subject, used + 1);
      return true;
    },
  };
}
FILE
cat > src/audit.js <<'FILE'
export function createAudit(write) {
  return event => write({ subject: event.subject, status: event.status });
}
FILE
cat > src/pipeline.js <<'FILE'
import { authenticate } from './auth.js';
export function createPipeline({ records, requiredScope, limiter, handler, audit }) {
  return (request, now) => {
    const subject = authenticate(request.authorization, records, requiredScope, now);
    if (!subject) return { status: 401 };
    if (!limiter.allow(subject, now)) return { status: 429 };
    const body = handler(request, subject);
    audit({ subject, status: 200 });
    return { status: 200, body };
  };
}
FILE
printf '%s\n' "export { createPipeline } from './pipeline.js';" > src/index.js
printf '%s\n' '# Preview API' 'Preview requests use a bearer token.' > README.md
cat > test/public.test.js <<'FILE'
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPipeline } from '../src/index.js';
test('preview request calls the handler and records success', () => {
  const events = [];
  const run = createPipeline({ records: new Map([['preview', { subject: 'editor', scopes: ['view'], expiresAt: 9 }]]),
    requiredScope: 'view', limiter: { allow: () => true }, handler: (_, who) => who, audit: e => events.push(e) });
  assert.deepEqual(run({ authorization: 'Bearer preview' }, 0), { status: 200, body: 'editor' });
  assert.deepEqual(events.map(e => e.status), [200]);
});
FILE
export GIT_AUTHOR_DATE=2020-01-01T00:00:00Z GIT_COMMITTER_DATE=2020-01-01T00:00:00Z
git add .
git commit -qm 'Seed repository'
