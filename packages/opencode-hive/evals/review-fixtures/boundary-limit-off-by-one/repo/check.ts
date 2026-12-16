import { strict as assert } from 'node:assert';
import { acceptsBatch } from './batch.ts';

assert.equal(acceptsBatch(25), true);
assert.equal(acceptsBatch(0), false);
