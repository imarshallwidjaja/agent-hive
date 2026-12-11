import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { linkDependencies } from './fixture.mjs';
export const directory = fileURLToPath(new URL('.', import.meta.url));
export const taskDir = (id) => join(directory, 'tasks', id);
export function loadTasks(selection) {
  const ids = readdirSync(join(directory, 'tasks')).sort();
  const selected = selection === 'all' ? ids : selection.split(',');
  if (new Set(selected).size !== selected.length || selected.some((id) => !ids.includes(id)))
    throw new Error('unknown_or_duplicate_task');
  return selected.map((id) => {
    const task = JSON.parse(readFileSync(join(taskDir(id), 'task.json')));
    for (const key of ['verifierTimeoutSeconds', 'maxArchiveBytes', 'minPublicPassCount']) {
      if (key in task && !(Number.isSafeInteger(task[key]) && task[key] > 0))
        throw new Error('invalid_verifier_limit');
    }
    if (task.fixture && !('minPublicPassCount' in task)) throw new Error('invalid_verifier_limit');
    return task;
  });
}
export function verifiedResult(status, text) {
  const v = JSON.parse(text);
  if (status === 2 && ['verifier_timeout', 'verifier_overflow'].includes(v.failure))
    throw new Error(v.failure);
  if (
    ![0, 1].includes(status) ||
    typeof v.passed !== 'boolean' ||
    !Array.isArray(v.checks) ||
    !v.checks.length ||
    !v.checks.every(
      (c) => typeof c.name === 'string' && typeof c.detail === 'string' && typeof c.passed === 'boolean',
    ) ||
    v.passed !== v.checks.every((c) => c.passed) ||
    (status === 0) !== v.passed
  )
    throw new Error('invalid_verifier_result');
  return v;
}
/** Runs the verifier on a local fixture checkout; only for checkouts this harness wrote itself. */
export function verifyLocal(id, repo, reply = '') {
  const res = spawnSync(process.execPath, [join(directory, 'verify.mjs'), taskDir(id), repo], {
    input: reply,
    encoding: 'utf8',
    timeout: (loadTasks(id)[0].verifierTimeoutSeconds ?? 60) * 1000,
  });
  if (res.error?.code === 'ETIMEDOUT') throw new Error('verifier_timeout');
  if (res.error?.code === 'ENOBUFS') throw new Error('verifier_overflow');
  if (res.error) throw res.error;
  return verifiedResult(res.status, res.stdout);
}
/**
 * Each `oracle*.sh` control must pass and each `canary*.sh` control must fail. A control's stdout is the agent's
 * final reply.
 */
export function checkTasks(tasks) {
  for (const task of tasks) {
    const { id } = task;
    const controls = readdirSync(taskDir(id))
      .filter((name) => /^(oracle|canary)[\w-]*\.sh$/.test(name))
      .sort();
    for (const control of controls) {
      const repo = mkdtempSync('/tmp/opencode/outcome-task-');
      try {
        const run = (name) =>
          spawnSync('sh', [join(taskDir(id), name), repo], { encoding: 'utf8', timeout: 30000 });
        if (task.fixture) {
          const unpack = spawnSync('tar', ['-xf', `/opt/fixtures-seeds/${id}.tar`, '-C', repo]);
          if (unpack.status !== 0) throw new Error(`${id}:setup_failed`);
          linkDependencies(task, repo);
        } else if (run('setup.sh').status !== 0) throw new Error(`${id}:setup_failed`);
        const applied = run(control);
        if (applied.status !== 0) throw new Error(`${id}:${control}_failed`);
        const v = verifyLocal(id, repo, applied.stdout);
        const failed = v.checks.filter((c) => !c.passed).map((c) => c.name);
        console.log(`${id} ${control}: ${v.passed ? 'PASS' : 'FAIL'} (${failed.join(', ') || 'all checks'})`);
        if (v.passed !== control.startsWith('oracle')) throw new Error(`${id}:${control}_unexpected`);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    }
  }
}
