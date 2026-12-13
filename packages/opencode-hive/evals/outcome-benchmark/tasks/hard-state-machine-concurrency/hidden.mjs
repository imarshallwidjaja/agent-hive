import assert from 'node:assert/strict';
import { createQueue } from './src/index.js';
const queue = () => createQueue({ leaseMs: 7, backoffMs: 3, maxAttempts: 3 });
{
  const q = queue();
  const id = q.submit('build', { a: 1, b: 2 });
  const lease = q.claim(0);
  assert.equal(q.complete(id, lease.token, 1), true);
  assert.equal(q.submit('build', { b: 2, a: 1 }), id);
  assert.throws(() => q.submit('build', { a: 1 }));
  assert.equal(q.claim(2), null);
}
{
  const q = queue();
  const id = q.submit('render', {});
  const a = q.claim(0);
  assert.equal(q.heartbeat(id, a.token, 4), true);
  assert.equal(q.cancel(id, 10), false);
  assert.equal(q.heartbeat(id, a.token, 11), false);
  assert.equal(q.complete(id, a.token, 11), false);
  const b = q.claim(11);
  assert.equal(b.id, id);
  assert.notEqual(b.token, a.token);
  assert.equal(q.fail(id, a.token, 12, 'late'), false);
  assert.equal(q.claim(12), null);
  assert.equal(q.cancel(id, 18), true);
  assert.equal(q.get(id).state, 'cancelled');
  assert.equal(q.complete(id, b.token, 18), false);
  assert.equal(q.claim(30), null);
}
{
  const q = queue();
  const id = q.submit('publish', null);
  for (const [time, error] of [[0, 'first'], [4, 'second'], [11, 'last']]) {
    if (time) assert.equal(q.claim(time - 1), null);
    assert.equal(q.fail(id, q.claim(time).token, time + 1, error), true);
  }
  assert.equal(q.claim(100), null);
  assert.equal(q.get(id).state, 'dead-letter');
  assert.deepEqual(q.get(id).errors, ['first', 'second', 'last']);
}
{
  const q = queue();
  const id = q.submit('expire', null);
  for (const time of [0, 7, 14]) assert.equal(q.claim(time).id, id);
  assert.equal(q.claim(21), null);
  assert.equal(q.get(id).state, 'dead-letter');
}
