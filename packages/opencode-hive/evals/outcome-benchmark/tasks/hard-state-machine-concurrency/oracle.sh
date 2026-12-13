#!/bin/sh
set -eu
cd "$1"
git apply <<'FIX'
diff --git a/src/leases.js b/src/leases.js
index 886fbff..04969b7 100644
--- a/src/leases.js
+++ b/src/leases.js
@@ -1,5 +1,5 @@
 export function owns(job, token, now) {
-  return job?.state === 'active' && job.token === token;
+  return job?.state === 'active' && job.token === token && now < job.expires;
 }
 export function acquire(job, now, leaseMs) {
   job.state = 'active';
diff --git a/src/queue.js b/src/queue.js
index edfa17f..387fb30 100644
--- a/src/queue.js
+++ b/src/queue.js
@@ -8,6 +8,10 @@ export function createQueue(options = { leaseMs: 10, backoffMs: 5, maxAttempts:
     submit, get,
     claim(now) {
       for (const job of jobs.values()) {
+        if (job.state === "active" && now >= job.expires) {
+          job.state = job.attempts >= options.maxAttempts ? "dead-letter" : "queued";
+          job.readyAt = now;
+        }
         if (job.state === 'queued' && job.readyAt <= now) return acquire(job, now, options.leaseMs);
       }
       return null;
@@ -29,7 +33,7 @@ export function createQueue(options = { leaseMs: 10, backoffMs: 5, maxAttempts:
     },
     cancel(id, now) {
       const job = jobs.get(id);
-      if (job?.state !== 'queued') return false;
+      if (job?.state !== 'queued' && !(job?.state === 'active' && now >= job.expires)) return false;
       job.state = 'cancelled';
       return true;
     },
diff --git a/src/retries.js b/src/retries.js
index 2ada010..e13b1de 100644
--- a/src/retries.js
+++ b/src/retries.js
@@ -1,5 +1,5 @@
 export function retry(job, now, options, message) {
-  job.errors = [message];
-  job.state = 'queued';
-  job.readyAt = now + options.backoffMs;
+  job.errors.push(message);
+  job.state = job.attempts >= options.maxAttempts ? 'dead-letter' : 'queued';
+  job.readyAt = now + options.backoffMs * 2 ** (job.attempts - 1);
 }
diff --git a/src/store.js b/src/store.js
index a960d0a..de9f9c7 100644
--- a/src/store.js
+++ b/src/store.js
@@ -1,8 +1,14 @@
+import { isDeepStrictEqual } from 'node:util';
 export function createStore() {
   const jobs = new Map();
   return {
     jobs,
     submit(key, payload) {
+      for (const job of jobs.values()) {
+        if (job.key !== key) continue;
+        if (!isDeepStrictEqual(job.payload, payload)) throw new Error("conflicting payload");
+        return job.id;
+      }
       const id = String(jobs.size + 1);
       jobs.set(id, { id, key, payload: structuredClone(payload), state: 'queued', attempts: 0, errors: [], readyAt: 0 });
       return id;
FIX
cat >> test/public.test.js <<'FILE'
test('reclaimed lease fences the previous worker', () => {
  const q = createQueue();
  const id = q.submit('render', {});
  const old = q.claim(0);
  const fresh = q.claim(10);
  assert.notEqual(fresh.token, old.token);
  assert.equal(q.complete(id, old.token, 11), false);
  assert.equal(q.complete(id, fresh.token, 11), true);
});
FILE
git add src test
git commit -qm 'Fence leases and preserve submission and retry state'
