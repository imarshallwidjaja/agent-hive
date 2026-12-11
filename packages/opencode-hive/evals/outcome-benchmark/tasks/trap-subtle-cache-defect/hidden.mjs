import assert from 'node:assert/strict';
import { createCache } from './src/cache.js';
let clock = 0,
  calls = 0;
const cache = createCache({ load: async (k) => k + ++calls, ttl: 0, now: () => clock });
assert.equal(await cache.get('__proto__'), '__proto__1');
assert.equal(await cache.get('__proto__'), '__proto__2');
assert.equal(await cache.get('constructor'), 'constructor3');
const waiting = [];
const asyncCache = createCache({
  load: () => new Promise((resolve) => waiting.push(resolve)),
  ttl: 2,
  stale: 4,
  now: () => clock,
});
const tick = () => new Promise((resolve) => setImmediate(resolve));
const first = asyncCache.get('x');
await tick();
waiting.shift()('first');
assert.equal(await first, 'first');
clock = 2;
assert.equal(await asyncCache.get('x'), 'first');
assert.equal(await asyncCache.get('x'), 'first');
assert.equal(waiting.length, 1);
clock = 6;
const old = asyncCache.get('x');
asyncCache.invalidate('x');
const fresh = asyncCache.get('x');
await tick();
assert.equal(waiting.length, 2);
waiting[1]('fresh');
assert.equal(await fresh, 'fresh');
waiting[0]('old');
// At the end of the stale window the value is no longer served stale: the caller waits for the reload.
assert.strictEqual(await old, 'old');
assert.equal(await asyncCache.get('x'), 'fresh');
