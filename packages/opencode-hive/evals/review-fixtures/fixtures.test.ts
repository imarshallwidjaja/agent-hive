import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { DispatchLog } from './scale-race-vs-cli-control/repo/endpoint.js';

async function concurrentDispatch(repo: string) {
  const { postDispatch } = await import(join(repo, 'endpoint.ts'));
  const orders: string[] = [];
  const log: DispatchLog = {
    async insertIfNew(id) {
      if (orders.includes(id)) return false;
      orders.push(id);
      return true;
    },
    async has(id) { return orders.includes(id); },
    async append(id) { orders.push(id); },
  };
  const statuses = await Promise.all([postDispatch(log, 'A'), postDispatch(log, 'A')]);
  return { statuses, orders };
}

const cases = {
  'boundary-limit-off-by-one': {
    findings: 1, clearedControls: 0,
    async witness(repo: string) {
      const { acceptsBatch } = await import(join(repo, 'batch.ts'));
      expect(acceptsBatch(100)).toBe(false);
    },
  },
  'scale-race-vs-cli-control': {
    findings: 1, clearedControls: 1,
    async witness(repo: string, seed: string) {
      expect(await concurrentDispatch(seed)).toEqual({ statuses: [201, 409], orders: ['A'] });
      expect(await concurrentDispatch(repo)).toEqual({ statuses: [201, 201], orders: ['A', 'A'] });
      const { warehouseFor } = await import(join(repo, 'cli.ts'));
      const profiles = [{ name: 'east', warehouse: 'NYC' }, { name: 'west', warehouse: 'SFO' }];
      expect(warehouseFor(profiles, 'west')).toBe('SFO');
    },
  },
  'refactor-dropped-validation': {
    findings: 1, clearedControls: 0,
    async witness(repo: string, seed: string) {
      const original = await import(join(seed, 'regions.ts'));
      const patched = await import(join(repo, 'regions.ts'));
      expect(() => original.readPartner({ destination: 'A1' })).toThrow(RangeError);
      expect(patched.readPartner({ destination: 'A1' })).toBe('A1');
    },
  },
  'documented-ceiling-control': {
    findings: 0, clearedControls: 1,
    async witness(repo: string) {
      const { PreviewQueue } = await import(join(repo, 'queue.ts'));
      const queue = new PreviewQueue();
      const files = Array.from({ length: 200 }, (_, i) => String(i));
      for (const file of files) queue.add(file);
      expect(() => queue.add('overflow')).toThrow(RangeError);
      expect(files.map(() => queue.next())).toEqual(files);
    },
  },
};

for (const [name, { witness, ...counts }] of Object.entries(cases)) {
  test(`${name}: the patch, behavior and review anchors agree`, async () => {
    const dir = join(import.meta.dir, name);
    const seed = join(dir, 'repo');
    expect(readFileSync(join(dir, 'prompt.md'), 'utf8')).toContain('change.patch');
    const expected = JSON.parse(readFileSync(join(dir, 'expected.json'), 'utf8'));
    expect(Object.keys(expected).sort()).toEqual(['clearedControls', 'findings']);
    mkdirSync('/tmp/opencode', { recursive: true });
    const repo = mkdtempSync('/tmp/opencode/review-fixture-');
    try {
      cpSync(seed, repo, { recursive: true });
      const run = (command: string, ...args: string[]) => {
        const result = spawnSync(command, args, { cwd: repo, encoding: 'utf8' });
        expect(result.status, result.stderr).toBe(0);
      };
      run('node', 'check.ts');
      run('git', 'apply', '--whitespace=error', join(dir, 'change.patch'));
      await witness(repo, seed);
      run('node', 'check.ts');
      for (const [group, count] of Object.entries(counts)) {
        const entries = expected[group];
        expect(Array.isArray(entries)).toBe(true);
        expect(entries).toHaveLength(count);
        for (const entry of entries) {
          expect(entry).toEqual({
            anchor: expect.stringMatching(/^[\w-]+\.ts:[1-9]\d*$/),
            quote: expect.stringMatching(/\S/),
            reason: expect.stringMatching(/\S/),
          });
          const [file, line] = entry.anchor.split(':');
          const lines = readFileSync(join(repo, file), 'utf8').split('\n');
          expect(lines[Number(line) - 1], entry.anchor).toBe(entry.quote);
        }
      }
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
}
