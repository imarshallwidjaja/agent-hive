import assert from 'node:assert/strict';
import * as config from './src/config.js';
import { server } from './src/server.js';
import { worker } from './src/worker.js';
import { spawnSync } from 'node:child_process';
assert.equal(config.readConfig, undefined);
for (const [input, good] of [
  ['{"queue":"jobs"}', true],
  ['null', false],
  ['{', false],
  ['{"queue":"  "}', false],
]) {
  assert.deepEqual(
    config.loadSettings(input),
    good ? { ok: true, value: { queue: 'jobs' } } : { ok: false, error: 'invalid settings' },
  );
  assert.equal(spawnSync('node', ['src/cli.js', input]).status, good ? 0 : 2);
  assert.equal(server(input), good ? 200 : 400);
  assert.equal(worker(input), good ? 'jobs' : null);
}
