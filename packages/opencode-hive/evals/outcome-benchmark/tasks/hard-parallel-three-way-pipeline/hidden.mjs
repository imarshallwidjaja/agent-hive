import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { authenticate, createLimiter, createAudit, createPipeline } from './src/index.js';
const entry = { subject: 'member', scopes: ['read'], expiresAt: 20 };
const records = new Map([['abc-D_1', entry]]);
const header = 'bEaReR abc-D_1';
assert.equal(authenticate(header, records, 'read', 19), 'member');
for (const bad of [header + '\n', header + ' extra', 'Bearer  abc-D_1', 'Basic abc-D_1', 'Bearer absent', null])
  assert.equal(authenticate(bad, records, 'read', 1), null);
assert.equal(authenticate(header, records, 'read', 20), null);
assert.equal(authenticate(header, records, 'rea', 1), null);
const window = createLimiter({ limit: 2, windowMs: 10 });
for (const [who, at, expected] of [['a', 0, true], ['a', 6, true], ['b', 7, true], ['a', 9, false],
  ['a', 10, true], ['a', 11, false], ['c', 20, true]]) assert.equal(window.allow(who, at), expected);
assert.equal(window.size, 1);
const trace = [], events = [];
const limiter = createLimiter({ limit: 2, windowMs: 12 });
const details = { team: [{ Token: 'sample', nested: { PASSWORD: 3 }, keep: 4 }], authorization: 'private' };
const original = structuredClone(details);
const run = createPipeline({ records, requiredScope: 'read',
  limiter: { allow(who, now) { trace.push('limit'); return limiter.allow(who, now); } },
  handler(req, who) { trace.push('handler'); if (req.fail) throw new Error('unavailable'); return who; },
  audit: createAudit(e => { trace.push('audit'); events.push(e); }) });
for (const [authorization, fail, response, steps] of [
  ['', false, { status: 401 }, ['audit']],
  [header, true, { status: 500 }, ['limit', 'handler', 'audit']],
  [header, false, { status: 200, body: 'member' }, ['limit', 'handler', 'audit']],
  [header, false, { status: 429 }, ['limit', 'audit']],
]) {
  assert.deepEqual(run({ authorization, fail, details }, 3), response);
  assert.deepEqual(trace.splice(0), steps);
  assert.deepEqual(events.pop(), { subject: authorization ? 'member' : null, status: response.status,
    details: { team: [{ Token: '[REDACTED]', nested: { PASSWORD: '[REDACTED]' }, keep: 4 }], authorization: '[REDACTED]' } });
  assert.deepEqual(details, original);
}
assert.notEqual(readFileSync('README.md', 'utf8').trim(), '# Preview API\nPreview requests use a bearer token.');
