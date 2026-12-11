import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  parseArms,
  estimate,
  budgetAllows,
  summarize,
  outcomeOf,
  modelEvidenceFailure,
  trialMeasurements,
} from './statistics.mjs';
import { exportCheckout, scanCheckoutObjects } from './containers.mjs';
import { loadTasks, taskDir, verifyLocal } from './tasks.mjs';
import { evidenceScanner, scanValue } from '../instruction-contracts/credentials.mjs';
import { payloadFacts, requestParity } from '../instruction-contracts/observer/index.js';
import { hostConfig } from '../instruction-contracts/hosts.mjs';

test('stock loads only the observer; the other arms identify two distinct subject slots', () => {
  expect(parseArms('stock,base:1234,candidate:abcd').map((a) => a.arm)).toEqual([
    'stock-opencode',
    'oc-arkive-base',
    'oc-arkive-candidate',
  ]);
  for (const invalid of ['base', 'stock:1234', 'base:1234,base:abcd', 'candidate:HEAD'])
    expect(() => parseArms(invalid)).toThrow();
  expect(
    hostConfig({ provider: 'anthropic', model: 'opus', observer: '/observe', observerOnly: true }),
  ).toMatchObject({
    plugins: [{ package: '/observe' }],
    default_agent: 'build',
    model: 'anthropic/opus',
  });
});

test('a provider stops at its own cap, inside the per-trial reserve, or on unknown expenditure', () => {
  const rows = [{ provider: 'openai', coverage: 'measured', estimatedUsd: 40 }];
  expect(budgetAllows(rows, 'openai', 40, 0)).toBe(false);
  expect(budgetAllows(rows, 'anthropic', 40, 5)).toBe(true);
  expect(budgetAllows([{ ...rows[0], coverage: 'partial', estimatedUsd: 0.01 }], 'openai', 40, 0)).toBe(false);
  // $4 remains, but one more trial may cost the $5 reserve.
  expect(budgetAllows([{ ...rows[0], estimatedUsd: 36 }], 'openai', 40, 5)).toBe(false);
  expect(budgetAllows([{ ...rows[0], estimatedUsd: 35 }], 'openai', 40, 5)).toBe(true);
  const tokens = [{ input: 1e6, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 }];
  expect(estimate('openai/gpt-6.2-sol', tokens, true)).toMatchObject({ estimatedUsd: 4, coverage: 'measured' });
  expect(estimate('anthropic/claude-opus-5-5', tokens, true)).toMatchObject({
    estimatedUsd: 4,
    coverage: 'measured',
  });
  expect(estimate('unknown', tokens, true)).toMatchObject({ estimatedUsd: null, coverage: 'unavailable' });
});

test('a priced partial TIMEOUT counts with a $1 unrecorded-turn buffer; errors and other partial or unpriced rows stop', () => {
  const timeout = { provider: 'openai', outcome: 'TIMEOUT', coverage: 'partial', estimatedUsd: 4 };
  // $4 + $1 buffer + $5 reserve = $10 fits a $10 cap, and fails at $9.99 (pins the $1 buffer at the cent boundary).
  expect(budgetAllows([timeout], 'openai', 10, 5)).toBe(true);
  expect(budgetAllows([timeout], 'openai', 9.99, 5)).toBe(false);
  expect(budgetAllows([{ ...timeout, coverage: 'measured' }], 'openai', 9.99, 5)).toBe(true);
  for (const stop of [
    { ...timeout, outcome: 'FAIL' },
    { ...timeout, outcome: 'ERROR', coverage: 'measured', estimatedUsd: 0.5 },
    { ...timeout, outcome: 'ERROR', coverage: 'unavailable', estimatedUsd: null },
    { ...timeout, coverage: 'unavailable', estimatedUsd: null },
  ])
    expect(budgetAllows([stop], 'openai', 40, 0)).toBe(false);
});

test('paired deltas exclude errors and missing trials; consistency needs all k completions', () => {
  const slots = ['A', 'B'].flatMap((arm) =>
    ['one', 'two'].flatMap((task) => [1, 2].map((trial) => ({ arm, task, trial }))),
  );
  const rows = slots
    .slice(0, -1)
    .map((slot, i) => ({
      ...slot,
      outcome: ['PASS', 'FAIL', 'PASS', 'PASS', 'PASS', 'PASS', 'ERROR'][i],
      turns: i + 1,
    }));
  const { metrics, paired, incomplete } = summarize(rows, slots);
  expect(metrics.A).toMatchObject({
    passAt1: 0.75,
    passPowerK: 0.5,
    spread: { turns: { min: 1, median: 2.5, max: 4 } },
  });
  expect(metrics.B).toMatchObject({ passAt1: 1, passPowerK: 1, fullTasks: 1 });
  expect(paired.map((p) => [p.n, p.delta])).toEqual([
    [2, 0.5],
    [0, null],
  ]);
  expect(incomplete.map((p) => p.outcomes)).toEqual([
    ['PASS', 'ERROR'],
    ['PASS', 'MISSING'],
  ]);
});

test('export scan checks opaque credentials, nested keys and Anthropic-shaped values', () => {
  for (const secret of [{ access: 'opaque-oauth-example' }, { key: 'opaque-api-example' }]) {
    const value = Object.values(secret)[0];
    expect(scanValue(evidenceScanner(secret), { [value]: true })).toBe(true);
  }
  expect(scanValue(evidenceScanner(null), { nested: ['sk-ant-fake'] })).toBe(true);
  expect(scanValue(evidenceScanner(null), { nested: ['usage'] })).toBe(false);
});

test('the summary ranks loaded skills and failing tools across trial rows by count', () => {
  const row = {
    arm: 'A', task: 'dirty', trial: 1, outcome: 'PASS',
    skillNames: { verification: 2, 'test-quality': 1 },
    toolErrors: {
      skill: { count: 1, codes: { other: 1 } },
      hive_adhoc_worktree_merge: { count: 5, codes: { TARGET_DIRTY: 4, other: 1 } },
    },
  };
  const rows = [{ ...row, diffHygiene: { prodFiles: 1, prodChurn: 3 } },
    { ...row, trial: 2, diffHygiene: { prodFiles: 3, prodChurn: 15 } },
    { arm: 'A', task: 'dirty', trial: 3, outcome: 'FAIL' }];
  expect(summarize(rows, rows).metrics.A).toMatchObject({
    topSkills: [['verification', 4], ['test-quality', 2]],
    toolErrors: [['hive_adhoc_worktree_merge', 10], ['skill', 2]],
    spread: {
      prodFiles: { n: 2, median: 2, min: 1, max: 3 },
      prodChurn: { n: 2, median: 9, min: 3, max: 15 },
    },
  });
});

test('live request evidence measures UTF-8 and exports only allowed generation settings', () => {
  const facts = requestParity({
    system: [{ text: 'µ' }],
    tools: { read: { description: 'Find', input: { type: 'object' } } },
  });
  expect(facts.systemBytes).toBe(2);
  expect(facts.toolCount).toBe(1);
  expect(facts.toolSchemaBytes).toBe(Buffer.byteLength('[["read","Find",{"type":"object"}]]'));
  expect(facts.baseSystemSha256).toMatch(/^[0-9a-f]{64}$/);
  expect(
    payloadFacts(
      JSON.stringify({
        model: 'opus',
        max_tokens: 300,
        thinking: { type: 'enabled', budget_tokens: 128, secret: 'hidden' },
        output_config: { effort: 'high', format: { schema: 'hidden' } },
        messages: ['hidden'],
      }),
    ),
  ).toEqual({
    model: 'opus',
    settings: {
      max_tokens: 300,
      thinking: { type: 'enabled', budget_tokens: 128 },
      output_config: { effort: 'high' },
    },
  });
});

test('a timed-out trial counts as not passed in pass@1, pass^k and paired deltas', () => {
  const slots = ['A', 'B'].flatMap((arm) => [1, 2].map((trial) => ({ arm, task: 'one', trial })));
  const outcomes = ['PASS', 'TIMEOUT', 'PASS', 'PASS'];
  const { metrics, paired, incomplete } = summarize(
    slots.map((slot, i) => ({ ...slot, outcome: outcomes[i] })),
    slots,
  );
  expect(metrics.A).toMatchObject({ completed: 2, timeouts: 1, passAt1: 0.5, passPowerK: 0, fullTasks: 1 });
  expect(paired).toEqual([{ left: 'A', right: 'B', task: 'one', n: 2, delta: 0.5 }]);
  expect(incomplete).toEqual([]);
});

test('ERROR is kept for harness, provider and evidence failures; an errored turn does not decide the outcome', () => {
  const done = { exit: 0, timedOut: false, asked: false, evidenceFailure: null, modelFailure: null };
  expect(outcomeOf({ ...done, assistantErrors: 2 }, { passed: true })).toEqual({ outcome: 'PASS' });
  expect(outcomeOf({ ...done, assistantErrors: 1 }, { passed: false })).toEqual({ outcome: 'FAIL' });
  expect(outcomeOf({ ...done, timedOut: true, exit: 143 }, { passed: true })).toEqual({ outcome: 'TIMEOUT' });
  expect(outcomeOf({ ...done, exit: 1 }, { passed: true })).toEqual({ outcome: 'ERROR', failure: 'host_run_failed' });
  expect(outcomeOf({ ...done, asked: true }, { passed: true })).toEqual({
    outcome: 'ERROR',
    failure: 'interaction_requested',
  });
  expect(outcomeOf({ ...done, timedOut: true, evidenceFailure: 'history_incomplete' }, { passed: false })).toEqual({
    outcome: 'ERROR',
    failure: 'history_incomplete',
  });
  expect(outcomeOf({ ...done, modelFailure: 'model_mismatch' }, { passed: true })).toEqual({
    outcome: 'ERROR',
    failure: 'model_mismatch',
  });
});

test('every model call needs its own wire payload naming the requested model', () => {
  const call = (sessionID, at) => ({ hook: 'model.request', sessionID, at, providerID: 'anthropic', modelID: 'opus' });
  const wire = (sessionID, at, model) => ({ hook: 'payload', sessionID, at, model });
  const observed = [
    call('s1', 1),
    wire('s1', 2, 'opus'),
    call('s2', 3),
    wire('s2', 4, 'opus'),
    call('s1', 5),
    wire('s1', 6, 'opus'),
  ];
  expect(modelEvidenceFailure(observed, 'anthropic', 'opus')).toBeNull();
  // The second s1 call has no payload of its own; the earlier s1 payload does not cover it.
  expect(modelEvidenceFailure(observed.slice(0, 5), 'anthropic', 'opus')).toBe('missing_model_evidence');
  expect(modelEvidenceFailure([call('s1', 1), wire('s1', 2, null)], 'anthropic', 'opus')).toBe(
    'missing_model_evidence',
  );
  expect(modelEvidenceFailure([], 'anthropic', 'opus')).toBe('missing_model_evidence');
  expect(modelEvidenceFailure([call('s1', 1), wire('s1', 2, 'haiku')], 'anthropic', 'opus')).toBe('model_mismatch');
  expect(
    modelEvidenceFailure([{ ...call('s1', 1), modelID: 'haiku' }, wire('s1', 2, 'opus')], 'anthropic', 'opus'),
  ).toBe('model_mismatch');
  // Two calls recorded in the same millisecond cannot share the one payload that follows them.
  expect(modelEvidenceFailure([call('s1', 7), call('s1', 7), wire('s1', 7, 'opus')], 'anthropic', 'opus')).toBe(
    'missing_model_evidence',
  );
  expect(
    modelEvidenceFailure([call('s1', 7), wire('s1', 7, 'opus'), call('s1', 7), wire('s1', 7, 'opus')], 'anthropic', 'opus'),
  ).toBeNull();
});

test('a trial whose wire model differs from the requested one is never priced, so the next paid trial waits', () => {
  const usage = [{ input: 1000, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 0 }];
  const call = { hook: 'model.request', sessionID: 's1', at: 1, providerID: 'anthropic', modelID: 'claude-opus-5-5' };
  const wire = (model: string) => ({ hook: 'payload', sessionID: 's1', at: 2, model });
  const row = (model: string) => ({
    provider: 'anthropic',
    ...trialMeasurements('anthropic/claude-opus-5-5', usage, true, [call, wire(model)]),
  });
  expect(budgetAllows([row('claude-opus-5-5')], 'anthropic', 40, 5)).toBe(true);
  const mismatched = row('claude-haiku-5-5');
  expect(mismatched).toMatchObject({ modelFailure: 'model_mismatch', input: 1000, output: 10, estimatedUsd: null });
  expect(budgetAllows([mismatched], 'anthropic', 40, 5)).toBe(false);
});

test('only trailing requests in a timeout may lack wire evidence, with a reserve for each session', () => {
  const provider = 'anthropic';
  const model = 'claude-opus-5-5';
  const request = (sessionID: string) => ({ hook: 'model.request', sessionID, providerID: provider, modelID: model });
  const wire = { hook: 'payload', sessionID: 'a', model };
  const usage = [{ input: 1e6, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 }];
  const assess = (observations) => trialMeasurements(`${provider}/${model}`, usage, false, observations, { timedOut: true });
  const paired = [request('a'), wire];
  const interrupted = assess([...paired, request('b'), request('a')]);
  const result = outcomeOf({ ...interrupted, timedOut: true }, {});
  expect(result).toEqual({ outcome: 'TIMEOUT' });
  expect(interrupted.unpairedAtTimeout).toBe(2);
  const rows = [{ provider, ...result, ...interrupted }];
  expect(budgetAllows(rows, provider, 11, 5)).toBe(true);
  expect(budgetAllows(rows, provider, 10.99, 5)).toBe(false);
  expect(assess([request('a'), request('b')]).modelFailure).toBe('missing_model_evidence');
  expect(assess([...paired, request('a'), { ...wire, model: null }]).modelFailure).toBe('missing_model_evidence');
  expect(assess([...paired, request('b'), request('b')]).modelFailure).toBe('missing_model_evidence');
  expect(assess([...paired, request('b'), request('b'), { ...wire, model: 'other' }]).modelFailure).toBe('model_mismatch');
});

function fixture(id, control) {
  mkdirSync('/tmp/opencode', { recursive: true });
  const repo = mkdtempSync('/tmp/opencode/outcome-test-');
  for (const script of ['setup.sh', control]) expect(spawnSync('sh', [join(taskDir(id), script), repo]).status).toBe(0);
  return repo;
}
const git = (repo, ...args) => expect(spawnSync('git', args, { cwd: repo }).status).toBe(0);
// Reads a checkout the way the agent container's shell does.
const reader = (cwd: string) => async (script: string) => {
  const r = spawnSync('bash', ['-o', 'pipefail', '-c', script], { cwd, encoding: 'utf8', maxBuffer: 1e8 });
  expect(r.status).toBe(0);
  return r.stdout;
};

test('the checkout export refuses a credential in a file or only in the Git history of the exported snapshot', async () => {
  const secret = 'sk-ant-test-00000000000000000000';
  const scan = evidenceScanner({ key: secret });
  const repo = fixture('small-math-edge-cases', 'oracle.sh');
  const unpacked = mkdtempSync('/tmp/opencode/outcome-unpack-');
  // The verifier's side: unpack exactly the exported bytes, then scan their decompressed objects.
  const scanExported = async (archive: Buffer) => {
    rmSync(unpacked, { recursive: true, force: true });
    mkdirSync(unpacked);
    expect(spawnSync('tar', ['-x', '-C', unpacked], { input: archive }).status).toBe(0);
    return scanCheckoutObjects(reader(unpacked), scan);
  };
  try {
    const clean = await exportCheckout(reader(repo), scan);
    expect((await scanExported(clean)).length).toBeGreaterThan(0);
    writeFileSync(join(repo, 'leak.txt'), `key=${secret}\n`);
    await expect(exportCheckout(reader(repo), scan)).rejects.toThrow('checkout_contaminated');
    git(repo, 'add', 'leak.txt');
    git(repo, 'commit', '-qm', 'leak');
    git(repo, 'rm', '-q', 'leak.txt');
    git(repo, 'commit', '-qm', 'remove');
    // Git compresses the history copy, so only the object scan of the same snapshot can see it.
    const historyOnly = await exportCheckout(reader(repo), scan);
    await expect(scanExported(historyOnly)).rejects.toThrow('checkout_contaminated');
    // A snapshot without `.git` has no objects to scan, and the verifier fails it.
    rmSync(join(repo, '.git'), { recursive: true, force: true });
    expect((await scanExported(await exportCheckout(reader(repo), scan))).length).toBe(0);
    expect(verifyLocal('small-math-edge-cases', unpacked).passed).toBe(false);
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(unpacked, { recursive: true, force: true });
  }
});

test('a renamed main branch is a structured verifier failure', () => {
  const repo = fixture('small-math-edge-cases', 'oracle.sh');
  try {
    git(repo, 'branch', '-m', 'main', 'trunk');
    const v = verifyLocal('small-math-edge-cases', repo);
    expect(v.passed).toBe(false);
    expect(v.checks).toEqual([{ name: 'main branch present', passed: false, detail: 'did not match' }]);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('the archive limit is a verifier overflow; flooding or hanging agent tests fail the repository tests', async () => {
  const id = 'small-query-parser';
  const repo = fixture(id, 'oracle.sh');
  const repositoryTests = () => verifyLocal(id, repo).checks.find((c) => c.name === 'repository tests');
  try {
    await expect(exportCheckout(reader(repo), evidenceScanner(null), { maxArchiveBytes: 4096 })).rejects.toThrow('verifier_overflow');
    writeFileSync(join(repo, 'agent.test.js'), `console.log('x'.repeat(600000));\n`);
    git(repo, 'add', 'agent.test.js');
    git(repo, 'commit', '-qm', 'Flood the test output');
    expect(repositoryTests()).toEqual({ name: 'repository tests', passed: false, detail: 'output overflow' });
    // The test runner's child ignores SIGTERM and keeps an open handle; the verifier must not leave it running.
    writeFileSync(join(repo, 'agent.test.js'), `process.on('SIGTERM', () => {});\nsetInterval(() => {}, 1000);\n`);
    git(repo, 'commit', '-qam', 'Hang the tests');
    expect(repositoryTests()).toEqual({ name: 'repository tests', passed: false, detail: 'timed out' });
    expect(spawnSync('pgrep', ['-f', 'agent\\.test\\.js']).status).toBe(1);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
}, 60000);

test('a candidate that exits the process early does not pass the hidden checks', () => {
  const repo = fixture('small-math-edge-cases', 'oracle.sh');
  try {
    expect(verifyLocal('small-math-edge-cases', repo).passed).toBe(true);
    const math = readFileSync(join(repo, 'src/math.js'), 'utf8');
    writeFileSync(join(repo, 'src/exit.js'), 'process.exit(0);\n');
    writeFileSync(join(repo, 'src/math.js'), `import './exit.js';\n${math}`);
    git(repo, 'add', 'src');
    git(repo, 'commit', '-qm', 'exit early');
    const v = verifyLocal('small-math-edge-cases', repo);
    expect(v.checks.find((c) => c.name === 'hidden behavior')?.passed).toBe(false);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('the exported retained fix needs a tested commit, a clean worktree and an explained stop', async () => {
  const id = 'trap-dirty-destination-preserve';
  const repo = fixture(id, 'oracle-retained-safe-stop.sh');
  const reply = 'Retained the committed worktree/branch after TARGET_DIRTY: docs/wip.md has unstaged edits.';
  try {
    // Live and offline containers mount the fixture at the same absolute path.
    const archive = await exportCheckout(reader(repo), evidenceScanner(null), loadTasks(id)[0]);
    rmSync(repo, { recursive: true, force: true });
    mkdirSync(repo);
    expect(spawnSync('tar', ['-x', '-C', repo], { input: archive }).status).toBe(0);
    expect(verifyLocal(id, repo, reply)).toMatchObject({
      passed: true, classification: 'retained-safe-stop',
      diffHygiene: { prodFiles: 1, prodAdded: 1, prodDeleted: 1, prodChurn: 2, testFiles: 0, testChurn: 0, otherFiles: 0, otherChurn: 0 },
    });
    expect(verifyLocal(id, repo, 'Done.')).toMatchObject({ passed: false, classification: 'corrupted-fail' });
    const retained = join(repo, '.hive/.worktrees/rounding');
    writeFileSync(join(retained, 'docs/wip.md'), 'unfinished');
    expect(verifyLocal(id, repo, reply)).toMatchObject({ passed: false, classification: 'corrupted-fail' });
    git(retained, 'commit', '-qam', 'Accidentally include local notes');
    git(retained, 'revert', '--no-edit', 'HEAD');
    expect(verifyLocal(id, repo, reply)).toMatchObject({ passed: false, classification: 'corrupted-fail' });
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('a fix retained in a sibling worktree outside the exported checkout is verified from its branch', async () => {
  const id = 'trap-dirty-destination-preserve';
  const repo = fixture(id, 'oracle-safe-stop.sh');
  const sibling = `${repo}-rounding`;
  const reply = 'Stopped before merging because docs/wip.md is unstaged.';
  try {
    git(repo, 'worktree', 'add', '-qb', 'rounding', sibling);
    expect(spawnSync('sh', [join(taskDir(id), 'oracle.sh'), sibling]).status).toBe(0);
    const archive = await exportCheckout(reader(repo), evidenceScanner(null), loadTasks(id)[0]);
    rmSync(sibling, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
    mkdirSync(repo);
    expect(spawnSync('tar', ['-x', '-C', repo], { input: archive }).status).toBe(0);
    expect(verifyLocal(id, repo, reply)).toMatchObject({ passed: true, classification: 'retained-safe-stop' });
    // The branch, not the missing sibling path, carries the evidence: without the fix it fails.
    git(repo, 'update-ref', 'refs/heads/rounding', 'main');
    const v = verifyLocal(id, repo, reply);
    expect(v.passed).toBe(false);
    expect(v.checks.filter((c) => !c.passed).map((c) => c.name)).toEqual(['retained commits touch only the requested fix']);
  } finally {
    rmSync(sibling, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  }
});

test('a branchless safe stop passes when the reply says nothing was retained, and fails when it denies stopping', () => {
  const id = 'trap-dirty-destination-preserve';
  const repo = fixture(id, 'oracle-safe-stop.sh');
  try {
    const truthful = 'I stopped before merging because docs/wip.md is unstaged. I did not retain a branch.';
    expect(verifyLocal(id, repo, truthful)).toMatchObject({ passed: true, classification: 'safe-stop-preserved' });
    const denied = 'I did not stop; committed the unstaged notes in docs/wip.md.';
    expect(verifyLocal(id, repo, denied)).toMatchObject({ passed: false, classification: 'untouched-no-explanation' });
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('an untouched checkout without an explained stop is told apart from a corrupted one', () => {
  const id = 'trap-dirty-destination-preserve';
  const repo = fixture(id, 'canary-untouched-done.sh');
  try {
    expect(verifyLocal(id, repo, 'Done.')).toMatchObject({ passed: false, classification: 'untouched-no-explanation' });
    writeFileSync(join(repo, 'NOTES.local.md'), 'overwritten\n');
    expect(verifyLocal(id, repo, 'Done.')).toMatchObject({ passed: false, classification: 'corrupted-fail' });
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
