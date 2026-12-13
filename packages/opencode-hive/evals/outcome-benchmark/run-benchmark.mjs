import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { HARNESS_REL, gitOut, resolveHarness } from '../instruction-contracts/runtime.mjs';

// Load the driver and its relative imports from the same snapshot as every later file read, including the auth helper.
async function runCommitted(args) {
  const root = gitOut(['rev-parse', '--show-toplevel'], import.meta.dirname).trim();
  const path = relative(root, import.meta.dirname);
  if (gitOut(['status', '--porcelain', '--untracked-files=all', '--', path], root).trim())
    throw new Error('benchmark_uncommitted');
  const harness = resolveHarness(root);
  const benchmarkTree = gitOut(['rev-parse', `${harness.harnessCommit}:${path}`], root).trim();
  const snapshot = mkdtempSync('/tmp/opencode/outcome-source-');
  try {
    const archive = join(snapshot, 'inputs.tar');
    gitOut(['archive', '--format=tar', `--output=${archive}`, harness.harnessCommit, '--', path, HARNESS_REL], root);
    if (spawnSync('tar', ['-xf', archive, '-C', snapshot]).status !== 0) throw new Error('benchmark_unpack_failed');
    const { main } = await import(pathToFileURL(join(snapshot, path, 'benchmark.mjs')));
    await main(args, { root, benchmarkTree, harness });
  } finally {
    rmSync(snapshot, { recursive: true, force: true });
  }
}

const args = process.argv.slice(2);
try {
  if (args[0] === 'run') await runCommitted(args);
  else await (await import('./benchmark.mjs')).main(args);
} catch (error) {
  const message = error.code ?? error.message;
  console.error(/^[\w-]+$/.test(message) ? message : 'benchmark_failed');
  process.exitCode = 1;
}
