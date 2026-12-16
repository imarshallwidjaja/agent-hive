import { strict as assert } from 'node:assert';
import { PreviewQueue } from './queue.ts';

const queue = new PreviewQueue();
queue.add('cover');
queue.add('portrait');
assert.equal(queue.next(), 'cover');
assert.equal(queue.next(), 'portrait');
assert.equal(queue.next(), undefined);
