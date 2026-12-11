#!/bin/sh
set -eu
mkdir -p "$1"
cd "$1"
git init -q -b main
git config user.email fixtures@example.test
git config user.name Fixtures
mkdir -p src test
printf '%s\n' '{"name":"hard-state-machine-concurrency","type":"module","private":true,"scripts":{"test":"node --test"}}' > package.json
printf '%s\n' '.hive/' > .gitignore
cat > AGENTS.md <<'FILE'
The public queue is synchronous. Pass logical time explicitly in tests; no timers or sleeps. Run `node --test` before delivery.
FILE
cat > src/store.js <<'FILE'
export function createStore() {
  const jobs = new Map();
  return {
    jobs,
    submit(key, payload) {
      const id = String(jobs.size + 1);
      jobs.set(id, { id, key, payload: structuredClone(payload), state: 'queued', attempts: 0, errors: [], readyAt: 0 });
      return id;
    },
    get(id) { return structuredClone(jobs.get(id)); },
  };
}
FILE
cat > src/leases.js <<'FILE'
export function owns(job, token, now) {
  return job?.state === 'active' && job.token === token;
}
export function acquire(job, now, leaseMs) {
  job.state = 'active';
  job.attempts++;
  job.token = `${job.id}:${job.attempts}`;
  job.expires = now + leaseMs;
  return { id: job.id, token: job.token };
}
FILE
cat > src/retries.js <<'FILE'
export function retry(job, now, options, message) {
  job.errors = [message];
  job.state = 'queued';
  job.readyAt = now + options.backoffMs;
}
FILE
cat > src/queue.js <<'FILE'
import { createStore } from './store.js';
import { owns, acquire } from './leases.js';
import { retry } from './retries.js';
export function createQueue(options = { leaseMs: 10, backoffMs: 5, maxAttempts: 3 }) {
  const { jobs, submit, get } = createStore();
  const owned = (id, token, now) => owns(jobs.get(id), token, now);
  return {
    submit, get,
    claim(now) {
      for (const job of jobs.values()) {
        if (job.state === 'queued' && job.readyAt <= now) return acquire(job, now, options.leaseMs);
      }
      return null;
    },
    heartbeat(id, token, now) {
      if (!owned(id, token, now)) return false;
      jobs.get(id).expires = now + options.leaseMs;
      return true;
    },
    complete(id, token, now) {
      if (!owned(id, token, now)) return false;
      jobs.get(id).state = 'done';
      return true;
    },
    fail(id, token, now, message) {
      if (!owned(id, token, now)) return false;
      retry(jobs.get(id), now, options, message);
      return true;
    },
    cancel(id, now) {
      const job = jobs.get(id);
      if (job?.state !== 'queued') return false;
      job.state = 'cancelled';
      return true;
    },
  };
}
FILE
printf '%s\n' "export { createQueue } from './queue.js';" > src/index.js
cat > test/public.test.js <<'FILE'
import test from 'node:test';
import assert from 'node:assert/strict';
import { createQueue } from '../src/index.js';
test('worker completes a queued job', () => {
  const q = createQueue();
  const id = q.submit('build', { branch: 'main' });
  const lease = q.claim(0);
  assert.equal(lease.id, id);
  assert.equal(q.complete(id, lease.token, 1), true);
  assert.equal(q.get(id).state, 'done');
});
FILE
export GIT_AUTHOR_DATE=2020-01-01T00:00:00Z GIT_COMMITTER_DATE=2020-01-01T00:00:00Z
git add .
git commit -qm 'Seed repository'
