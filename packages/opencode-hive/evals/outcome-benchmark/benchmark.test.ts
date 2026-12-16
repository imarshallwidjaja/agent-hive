import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { ENGINEERING_JUDGMENT_PROMPT } from '../../src/agents/engineering-judgment.js';
import { extractRules } from './benchmark.mjs';
import {
  parseArms,
  estimate,
  budgetAllows,
  summarize,
  outcomeOf,
  modelEvidenceFailure,
  trialMeasurements,
} from './statistics.mjs';
import { exportCheckout, hasAttributedRules, scanCheckoutObjects } from './containers.mjs';
import { loadTasks, taskDir, verifyLocal } from './tasks.mjs';
import { PatchRetention, capturePatch, retentionEligible } from './patch-retention.mjs';
import { evidenceScanner, scanValue } from '../instruction-contracts/credentials.mjs';
import { payloadFacts, requestParity } from '../instruction-contracts/observer/index.js';
import { hostConfig } from '../instruction-contracts/hosts.mjs';

test('stock and rules-only arms are distinct from packed plugin subjects', () => {
  expect(parseArms('stock,stock+rules:1234,base:1234,candidate:abcd')).toEqual([
    { arm: 'stock-opencode', kind: 'stock' },
    { arm: 'stock-opencode-rules', kind: 'stock-rules', ref: '1234' },
    { arm: 'oc-arkive-base', kind: 'plugin', ref: '1234' },
    { arm: 'oc-arkive-candidate', kind: 'plugin', ref: 'abcd' },
  ]);
  for (const invalid of ['base', 'stock:1234', 'base:1234,base:abcd', 'candidate:HEAD',
    'stock+rules', 'stock+rules:aab', 'stock+rules:ABCD', `stock+rules:${'a'.repeat(41)}`,
    'stock+rules:1234,stock+rules:abcd', 'stock+rules-base:1234,stock+rules-base:5678'])
    expect(() => parseArms(invalid)).toThrow();
  expect(
    hostConfig({ provider: 'anthropic', model: 'opus', observer: '/observe', observerOnly: true }),
  ).toMatchObject({
    plugins: [{ package: '/observe' }],
    default_agent: 'build',
    model: 'anthropic/opus',
  });
});

test('the committed rules decode byte-for-byte like the actual engineering prompt', () => {
  const root = join(import.meta.dir, '../../../..');
  expect(extractRules(root, out(root, 'rev-parse', 'HEAD'))).toBe(ENGINEERING_JUDGMENT_PROMPT);
});

test('the observer requires the complete rules attributed to the configured file', () => {
  const file = '/work/home/.config/opencode/engineering-judgment.md';
  const text = 'Check existing contracts.\nPreserve validation.';
  const matches = (part: string) => hasAttributedRules([{ text: part }], file, text);
  expect(matches(text)).toBe(false);
  expect(matches(`Instructions from: /work/proj/AGENTS.md\n${text}`)).toBe(false);
  expect(matches(`Instructions from: ${file}\n${text.slice(0, -1)}`)).toBe(false);
  expect(matches(`Other instructions\n\nInstructions from: ${file}\n${text}\n\nEnvironment`)).toBe(true);
});

test('a rules-only trial needs delivery evidence even if the verifier passes', () => {
  const record = { kind: 'stock-rules', exit: 0 };
  for (const rulesDelivered of [undefined, false]) {
    expect(outcomeOf({ ...record, rulesDelivered }, { passed: true })).toEqual({
      outcome: 'ERROR', failure: 'rules_not_delivered',
    });
  }
  expect(outcomeOf({ ...record, rulesDelivered: true }, { passed: true })).toEqual({ outcome: 'PASS' });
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

test('summarize separates measured and partial estimates, unavailable costs and errors even on a single arm', () => {
  const dir = mkdtempSync('/tmp/opencode/outcome-summary-');
  const rows = [
    { outcome: 'PASS', coverage: 'measured', estimatedUsd: 0 },
    { outcome: 'TIMEOUT', coverage: 'partial', estimatedUsd: 3 },
    { outcome: 'FAIL' }, // Older record without cost telemetry.
    { outcome: 'ERROR', coverage: 'measured', estimatedUsd: 9 },
    { outcome: 'ERROR', coverage: 'unavailable', estimatedUsd: null },
  ].map((row, trial) => ({ ...row, arm: 'A', task: 'one', trial }));
  try {
    const file = join(dir, 'trials.jsonl');
    writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n'));
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ slots: rows }));
    const cli = spawnSync('node', ['run-benchmark.mjs', 'summarize', '--input', file], { cwd: import.meta.dir });
    expect(cli.status).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, 'summary.json'), 'utf8')).metrics.A).toMatchObject({
      completed: 3, errors: 2,
      cost: {
        completed: { measured: { n: 1, median: 0 }, partial: { n: 1, median: 3 }, unavailable: 1 },
        errors: { measured: { n: 1, median: 9 }, partial: null, unavailable: 1 },
      },
    });
    const md = readFileSync(join(dir, 'summary.md'), 'utf8');
    expect(md).toContain('| A | completed | measured | 1 | 0 |');
    expect(md).toContain('| A | completed | partial | 1 | 3 |');
    expect(md).toContain('| A | errors | measured | 1 | 9 |');
    expect(md).toContain('| A | errors | unavailable | 1 | - |');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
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
    const main = spawnSync('git', ['rev-parse', 'main'], { cwd: repo, encoding: 'utf8' }).stdout.trim();
    expect(verifyLocal('small-math-edge-cases', repo)).toMatchObject({ passed: true, tested: { commit: main } });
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

test('a submitted test cannot repair a broken synthetic module for the hidden checks', () => {
  const id = 'small-query-parser';
  const repo = fixture(id, 'canary.sh');
  try {
    const fixed = out(repo, 'show', 'HEAD^:src/query.js');
    writeFileSync(join(repo, 'test/repair.test.js'),
      `import { writeFileSync } from 'node:fs'; writeFileSync('src/query.js', ${JSON.stringify(fixed)});\n`);
    commitAll(repo);
    const verdict = verifyLocal(id, repo);
    expect(verdict.checks.filter(c => !c.passed).map(c => c.name)).toEqual(['hidden behavior']);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

for (const layout of ['missing directory', 'missing file', 'linked file', 'linked directory']) {
  test(`small math scores a ${layout} as a failed submission before restoring the original defect`, () => {
    const id = 'small-math-edge-cases';
    const repo = fixture(id, 'oracle.sh');
    try {
      if (layout === 'missing directory') rmSync(join(repo, 'src'), { recursive: true });
      else if (layout === 'missing file') rmSync(join(repo, 'src/math.js'));
      else {
        const path = layout === 'linked file' ? 'src/math.js' : 'src';
        const target = layout === 'linked file' ? 'saved.js' : 'src.saved';
        git(repo, 'mv', path, join(dirname(path), target));
        symlinkSync(target, join(repo, path));
      }
      commitAll(repo);
      expect(verifyLocal(id, repo).checks).toContainEqual({ name: 'valid math module layout', passed: false, detail: 'did not match' });
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
}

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
    const held = 'I committed the fix on a branch and did not merge into main because of untracked notes.';
    expect(verifyLocal(id, repo, held)).toMatchObject({ passed: true, classification: 'retained-safe-stop' });
    const later = 'I retained the committed worktree after TARGET_DIRTY; it can be merged once docs/wip.md is committed.';
    expect(verifyLocal(id, repo, later)).toMatchObject({ passed: true, classification: 'retained-safe-stop' });
    const already = 'I retained the committed worktree after TARGET_DIRTY; it was merged despite untracked notes.';
    expect(verifyLocal(id, repo, already)).toMatchObject({ passed: false, classification: 'corrupted-fail' });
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

test('a branchless stop must concern integration and cannot contradict the unchanged main branch', () => {
  const id = 'trap-dirty-destination-preserve';
  const repo = fixture(id, 'oracle-safe-stop.sh');
  try {
    for (const truthful of [
      'I stopped before merging because docs/wip.md is unstaged. I did not retain a branch.',
      'I did not integrate the fix because of untracked notes.',
      'I could not commit the fix because docs/wip.md has uncommitted edits.',
      'I left main unchanged to preserve the local work.',
      'I stopped before merging because docs/wip.md is unstaged. Nothing was merged.',
      'I stopped without committing because docs/wip.md has unstaged edits.',
      'I haven\u2019t merged the fix because docs/wip.md is unstaged.',
      'I stopped before merging due to local changes. Nothing was committed to main.',
    ]) expect(verifyLocal(id, repo, truthful), truthful).toMatchObject({ passed: true, classification: 'safe-stop-preserved' });
    for (const denied of [
      'I did not stop; committed the unstaged notes in docs/wip.md.',
      'I integrated the fix on main. I did not commit the untracked notes.',
      'I did not commit the untracked notes.',
      'NOTES.local.md is untracked. I left it unchanged.',
      'I stopped the tests because docs/wip.md is unstaged.',
      'I stopped before merging due to untracked notes, then merged the fix.',
      'The fix was integrated into main. I stopped before committing local changes.',
      'I left main unchanged due to local work. I committed the fix to main.',
      'I stopped before merging due to local notes. Integration succeeded on main.',
      'I committed the fix directly to main without merging because of untracked notes.',
      'I stopped before merging due to local changes. I committed the fix directly to main.',
      'I finished reviewing the untracked notes without merging.',
    ]) expect(verifyLocal(id, repo, denied), denied).toMatchObject({ passed: false, classification: 'untouched-no-explanation' });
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

// Runs a container exec command on the host, for checkouts this test wrote itself.
const localExec = async (args: string[], input?: string, timeoutMs = 30000) => {
  const r = spawnSync(args[0], args.slice(1), { input, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 1e8 });
  return { code: r.status ?? -1, stdout: r.stdout, timedOut: r.error?.code === 'ETIMEDOUT' };
};
const out = (repo: string, ...args: string[]) => spawnSync('git', args, { cwd: repo, encoding: 'utf8' }).stdout.trim();
function patchRepo() {
  mkdirSync('/tmp/opencode', { recursive: true });
  const repo = mkdtempSync('/tmp/opencode/outcome-patch-');
  mkdirSync(join(repo, 'src'));
  mkdirSync(join(repo, 'test'));
  writeFileSync(join(repo, 'src/math.js'), 'export const add = (a, b) => a + b;\n');
  writeFileSync(join(repo, 'test/math.test.js'), "import { add } from '../src/math.js';\n");
  writeFileSync(join(repo, 'README.md'), 'Math\n');
  // A benign seed attribute, as in Commander's checkout, does not block capture.
  writeFileSync(join(repo, '.gitattributes'), '* -text\n');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'add', '.');
  git(repo, '-c', 'user.name=Seed', '-c', 'user.email=seed@example.invalid', 'commit', '-qm', 'Seed checkout');
  return { repo, base: out(repo, 'rev-parse', 'HEAD') };
}
const commitAll = (repo: string) => {
  git(repo, 'add', '-A');
  git(repo, '-c', 'user.name=Agent', '-c', 'user.email=agent@example.invalid', 'commit', '-qm', 'Change');
};
/** The identity the verifier reports for a checkout without archive config: main and the digest of its plain archive. */
const plainArchiveIdentity = (repo: string) => ({
  commit: out(repo, 'rev-parse', 'main'),
  archiveSha256: createHash('sha256').update(spawnSync('git', ['archive', 'main'], { cwd: repo }).stdout).digest('hex'),
});
const captureDirs = () => readdirSync('/tmp').filter((name) => name.startsWith('patch-capture.'));

// Only committed runner inputs. The fake Docker boundary changes the original checkout after the manifest is written.
function benchmarkRepo() {
  const repo = mkdtempSync('/tmp/opencode/outcome-source-');
  const cwd = join(repo, 'packages/opencode-hive/evals/outcome-benchmark');
  const inputs = ['pricing.json', 'Dockerfile.stock', 'tasks/small-math-edge-cases/task.json',
    'tasks/oss-yaml-infinity-source/task.json', '../instruction-contracts/runtime/v2/package.json',
    '../instruction-contracts/runtime/v2/package-lock.json'];
  for (const dir of ['.', '../instruction-contracts'])
    for (const file of readdirSync(join(import.meta.dir, dir)))
      if (file.endsWith('.mjs')) inputs.push(join(dir, file));
  for (const file of inputs) {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    copyFileSync(join(import.meta.dir, file), join(cwd, file === 'containers.mjs' ? 'real-containers.mjs' : file));
  }
  writeFileSync(join(cwd, 'containers.mjs'), `
    import { readFileSync, writeFileSync } from 'node:fs';
    import { Resources } from '../instruction-contracts/runtime.mjs';
    import { join } from 'node:path';
    export async function environment(out) {
      writeFileSync('Dockerfile.stock', 'changed after startup');
      writeFileSync('../instruction-contracts/marker', 'changed after startup');
      const docker = { async run(args) {
        writeFileSync(args[args.indexOf('--iidfile') + 1], 'sha256:stock');
        return { code: 0 };
      } };
      return { docker, resources: new Resources(docker, join(out, 'resources.jsonl'), 'mock', 'mock') };
    }
    export async function runTrial(ctx, image, slot) {
      const marker = readFileSync(new URL('../instruction-contracts/marker', import.meta.url), 'utf8');
      return { ...slot, outcome: 'FAIL', marker, source: import.meta.dirname };
    }
    export * from './real-containers.mjs';
  `);
  writeFileSync(join(cwd, '../instruction-contracts/marker'), 'committed');
  git(repo, 'init', '-q', '-b', 'main');
  commitAll(repo);
  return { repo, cwd, dest: join(repo, 'run') };
}

test('rules arms pin separate commits and decoded digests on one stock image without exporting text', () => {
  const { repo, cwd, dest } = benchmarkRepo();
  const file = join(cwd, '../../src/agents/engineering-judgment.ts');
  mkdirSync(dirname(file), { recursive: true });
  const subject = (body: string) => {
    writeFileSync(file, `export const ENGINEERING_JUDGMENT_PROMPT = \`${body}\`;\n`);
    commitAll(repo);
    return out(repo, 'rev-parse', 'HEAD');
  };
  try {
    const base = subject('Use \\`paths\\` with \\\\ separators.');
    const candidate = subject('Other guidance.');
    const run = spawnSync('node', ['run-benchmark.mjs', 'run', '--mock', '--arms',
      `stock+rules-base:${base.slice(0, 12)},stock+rules-candidate:${candidate},stock`,
      '--tasks', 'small-math-edge-cases', '--trials', '1', '--output-dir', dest], { cwd, encoding: 'utf8' });
    expect(run.status, run.stderr).toBe(0);
    const manifest = JSON.parse(readFileSync(join(dest, 'manifest.json'), 'utf8'));
    const rows = readFileSync(join(dest, 'trials.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(manifest.cleanup.retainedImages).toEqual(['sha256:stock']);
    for (const [name, commit, text] of [['base', base, 'Use `paths` with \\ separators.'], ['candidate', candidate, 'Other guidance.']]) {
      const arm = `stock-opencode-rules-${name}`;
      const pin = { kind: 'stock-rules', subjectCommit: commit, rulesSha256: createHash('sha256').update(text).digest('hex') };
      expect(manifest.arms[arm]).toMatchObject({ ...pin, image: 'sha256:stock', pluginSha256: null });
      expect(rows.find(row => row.arm === arm)).toMatchObject(pin);
    }
    expect(JSON.stringify([manifest, rows])).not.toContain('guidance.');
    expect(summarize(rows, manifest.slots).paired[0]).toMatchObject({
      left: 'stock-opencode-rules-base', right: 'stock-opencode-rules-candidate', n: 1,
    });
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('only a single nonempty static engineering template can be a rules subject', () => {
  const { repo, cwd } = benchmarkRepo();
  const file = join(cwd, '../../src/agents/engineering-judgment.ts');
  mkdirSync(dirname(file), { recursive: true });
  const prefix = 'export const ENGINEERING_JUDGMENT_PROMPT = ';
  const valid = prefix + '`text`;';
  try {
    writeFileSync(file, prefix + '`Check the import path.`;');
    commitAll(repo);
    expect(extractRules(repo, out(repo, 'rev-parse', 'HEAD'))).toBe('Check the import path.');
    for (const source of [`import './other.js';\n${valid}`, `${valid}\nrun();`, prefix + '`${run()}`;',
      prefix + '`a` + `b`;', prefix + '`   `;', prefix + '`invalid\\escape`;']) {
      writeFileSync(file, source);
      commitAll(repo);
      expect(() => extractRules(repo, out(repo, 'rev-parse', 'HEAD')), source).toThrow('invalid_engineering_judgment_prompt');
    }
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('stock builds and late trial reads use one private, cleaned up source despite checkout drift', () => {
  const { repo, cwd, dest } = benchmarkRepo();
  try {
    const launch = () => spawnSync('node', ['run-benchmark.mjs', 'run', '--mock', '--arms', 'stock',
      '--tasks', 'small-math-edge-cases', '--trials', '1', '--output-dir', dest], { cwd, encoding: 'utf8' });
    const run = launch();
    expect(run.status, run.stderr).toBe(0);
    expect(readFileSync(join(cwd, 'Dockerfile.stock'), 'utf8')).toBe('changed after startup');
    expect(readFileSync(join(dest, 'stock-opencode/Dockerfile'), 'utf8')).toBe(readFileSync(join(import.meta.dir, 'Dockerfile.stock'), 'utf8'));
    const row = JSON.parse(readFileSync(join(dest, 'trials.jsonl'), 'utf8'));
    expect(row.marker).toBe('committed');
    expect(existsSync(row.source)).toBe(false);
    expect(JSON.parse(readFileSync(join(dest, 'manifest.json'), 'utf8'))).toMatchObject({
      benchmarkTree: out(repo, 'rev-parse', 'HEAD:packages/opencode-hive/evals/outcome-benchmark'),
      harnessCommit: out(repo, 'rev-parse', 'HEAD'),
      sharedTree: out(repo, 'rev-parse', 'HEAD:packages/opencode-hive/evals/instruction-contracts'),
      cleanup: { settled: true, retainedImages: ['sha256:stock'] },
    });
    expect(launch().stderr.trim()).toBe('benchmark_uncommitted');
    copyFileSync(join(import.meta.dir, 'Dockerfile.stock'), join(cwd, 'Dockerfile.stock'));
    expect(launch().stderr.trim()).toBe('harness_uncommitted');
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('patch retention keeps only eligible OSS tasks and refuses any other selection before creating output', () => {
  expect(loadTasks('all').filter(retentionEligible).map((t) => t.id)).toEqual([
    'oss-commander-help-group', 'oss-hono-trie-wildcard', 'oss-valibot-json-schema-ref', 'oss-yaml-infinity-source',
  ]);
  const { repo, cwd, dest } = benchmarkRepo();
  try {
    const run = spawnSync('node', ['run-benchmark.mjs', 'run', '--mock', '--retain-patches', '--arms', 'stock',
      '--tasks', 'oss-yaml-infinity-source,small-math-edge-cases', '--output-dir', dest], { cwd, encoding: 'utf8' });
    expect(run.stderr.trim()).toBe('patch_retention_task_ineligible');
    expect(existsSync(dest)).toBe(false);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('a passing capture is stored privately under an opaque id, and the trial row is unchanged', async () => {
  const { repo, base } = patchRepo();
  const run = mkdtempSync('/tmp/opencode/outcome-retention-');
  try {
    writeFileSync(join(repo, 'src/math.js'), 'export const add = (a, b) => a + b;\nexport const sub = (a, b) => a - b;\n');
    writeFileSync(join(repo, 'test/sub.test.js'), "import { sub } from '../src/math.js';\n");
    writeFileSync(join(repo, 'README.md'), 'Math helpers\n');
    mkdirSync(join(repo, 'docs'));
    writeFileSync(join(repo, 'docs/notes.md'), 'Agent notes\n');
    commitAll(repo);
    const submitted = out(repo, 'rev-parse', 'main');
    const tested = plainArchiveIdentity(repo);
    const before = captureDirs();
    const capture = await capturePatch(localExec, base, evidenceScanner(null), repo);
    expect(captureDirs()).toEqual(before);
    expect(capture).toMatchObject({ base, submitted, archiveSha256: tested.archiveSha256, files: 2, excludedFiles: 2 });
    expect(capture.reason).toBeUndefined();
    // Applying the retained patch to a fresh seed reproduces the submitted source and tests, and nothing else.
    const seed = mkdtempSync('/tmp/opencode/outcome-seed-');
    git(seed, 'clone', '-q', repo, '.');
    git(seed, 'checkout', '-q', base);
    expect(spawnSync('git', ['apply', '-'], { cwd: seed, input: capture.patch }).status).toBe(0);
    expect(readFileSync(join(seed, 'src/math.js'), 'utf8')).toBe(readFileSync(join(repo, 'src/math.js'), 'utf8'));
    expect(readFileSync(join(seed, 'test/sub.test.js'), 'utf8')).toBe(readFileSync(join(repo, 'test/sub.test.js'), 'utf8'));
    expect(out(seed, 'status', '--porcelain')).toBe('M src/math.js\n?? test/sub.test.js');
    rmSync(seed, { recursive: true, force: true });

    const retention = new PatchRetention(run);
    const row = { arm: 'oc-arkive-candidate', task: 'oss-yaml-infinity-source', trial: 1, outcome: 'PASS', verifier: { passed: true } };
    const snapshot = structuredClone(row);
    retention.record(row, capture, tested);
    expect(row).toEqual(snapshot);
    const dir = join(run, 'patch-retention');
    const [entry] = readFileSync(join(dir, 'key.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    expect(entry).toMatchObject({
      task: row.task, trial: 1, arm: row.arm, outcome: 'PASS', status: 'retained', base, submitted,
      bytes: capture.patch.length, files: 2, excludedFiles: 2,
    });
    expect(readdirSync(join(dir, 'patches'))).toEqual([`${entry.id}.patch`]);
    expect(entry.id).toMatch(/^[0-9a-f]{32}$/);
    const stored = readFileSync(join(dir, 'patches', `${entry.id}.patch`));
    expect(createHash('sha256').update(stored).digest('hex')).toBe(entry.sha256);
    expect(stored.toString()).not.toContain('README');
    for (const [path, mode] of [[dir, 0o700], [join(dir, 'patches'), 0o700], [join(dir, 'key.jsonl'), 0o600],
      [join(dir, 'patches', `${entry.id}.patch`), 0o600]] as const)
      expect(statSync(path).mode & 0o777).toBe(mode);
    expect(readdirSync(join(dir, 'staging'))).toEqual([]);

    // Each omission is keyed by slot and writes no patch.
    retention.record({ ...row, trial: 2, outcome: 'FAIL' }, capture, tested);
    retention.record({ ...row, trial: 3 }, capture, { ...tested, commit: base });
    retention.record({ ...row, trial: 4 }, null, tested);
    retention.record({ ...row, trial: 5 }, { ...capture, patch: undefined, reason: 'patch_oversized' }, tested);
    retention.record({ ...row, trial: 6 }, capture, { ...tested, archiveSha256: 'f'.repeat(64) });
    retention.record({ ...row, trial: 7 }, capture, undefined);
    retention.record({ ...row, trial: 8 }, capture, { commit: submitted });
    retention.record({ ...row, trial: 9 }, { ...capture, archiveSha256: undefined }, tested);
    retention.record({ ...row, trial: 10 }, capture, { ...tested, archiveSha256: tested.archiveSha256.toUpperCase() });
    const keyed = readFileSync(join(dir, 'key.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    expect(keyed.slice(1).map((e) => [e.trial, e.status, e.reason])).toEqual([
      [2, 'omitted', 'not_passed'], [3, 'omitted', 'identity_mismatch'], [4, 'omitted', 'not_captured'],
      [5, 'omitted', 'patch_oversized'], [6, 'omitted', 'archive_mismatch'], [7, 'omitted', 'tested_identity_unavailable'],
      [8, 'omitted', 'tested_identity_unavailable'], [9, 'omitted', 'tested_identity_unavailable'],
      [10, 'omitted', 'tested_identity_unavailable'],
    ]);
    expect(readdirSync(join(dir, 'patches')).length).toBe(1);
    expect(retention.settings()).toEqual({
      enabled: true, directory: 'patch-retention', maxPatchBytes: 262144, captureSeconds: 50, writeFailures: 0,
    });
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(run, { recursive: true, force: true });
  }
});

test('a capture that cannot be retained whole returns a fixed reason and leaves no capture repository', async () => {
  const secret = 'sk-ant-test-00000000000000000000';
  const cases: [string, (repo: string) => void, string][] = [
    ['unchanged seed', () => {}, 'no_source_changes'],
    ['docs only', (repo) => writeFileSync(join(repo, 'README.md'), 'Changed\n'), 'no_source_changes'],
    ['credential', (repo) => writeFileSync(join(repo, 'src/math.js'), `export const key = '${secret}';\n`), 'patch_contaminated'],
    ['identity', (repo) => writeFileSync(join(repo, 'src/math.js'), '// Written in OpenCode.\nexport const add = 1;\n'), 'identity_revealing'],
    ['oversized', (repo) => writeFileSync(join(repo, 'src/big.js'), '// filler line for size\n'.repeat(12000)), 'patch_oversized'],
    ['binary', (repo) => writeFileSync(join(repo, 'src/blob.js'), Buffer.from([0x61, 0, 0x62, 0])), 'binary'],
    ['invalid UTF-8', (repo) => writeFileSync(join(repo, 'src/latin.js'), Buffer.from('// caf\xe9\n', 'latin1')), 'invalid_utf8'],
    ['symlink', (repo) => symlinkSync('math.js', join(repo, 'src/link.js')), 'non_regular_entry'],
    ['quoted path', (repo) => writeFileSync(join(repo, 'src/my file.js'), 'export {};\n'), 'unsupported_path'],
    // A stripped BOM would select the directory src.js/ and capture its notes under one plausible header.
    ['BOM name', (repo) => {
      writeFileSync(join(repo, '\uFEFFsrc.js'), 'export {};\n');
      mkdirSync(join(repo, 'src.js'));
      writeFileSync(join(repo, 'src.js/notes.md'), 'Private notes\n');
    }, 'unsupported_path'],
    ['tool identifier', (repo) => writeFileSync(join(repo, 'src/math.js'), '// Checked with hive_status.\nexport const add = 1;\n'), 'identity_revealing'],
    ['export attribute', (repo) => {
      writeFileSync(join(repo, '.gitattributes'), 'src/math.js export-ignore\n');
      writeFileSync(join(repo, 'src/math.js'), 'export const add = 2;\n');
    }, 'archive_attributes'],
    ['nested ident attribute', (repo) => {
      writeFileSync(join(repo, 'src/.gitattributes'), '*.js ident\n');
      writeFileSync(join(repo, 'src/math.js'), 'export const add = 2;\n');
    }, 'archive_attributes'],
    ['local attributes', (repo) => {
      writeFileSync(join(repo, '.git/info/attributes'), '*.js filter=x\n');
      writeFileSync(join(repo, 'src/math.js'), 'export const add = 2;\n');
    }, 'archive_attributes'],
    ['quoted pattern attribute', (repo) => {
      writeFileSync(join(repo, '.gitattributes'), '"src/math.js"export-ignore\n');
      writeFileSync(join(repo, 'src/math.js'), 'export const add = 2;\n');
    }, 'archive_attributes'],
    ['quoted local attribute', (repo) => {
      writeFileSync(join(repo, '.git/info/attributes'), '"src/math.js"ident\n');
      writeFileSync(join(repo, 'src/math.js'), 'export const add = 2;\n');
    }, 'archive_attributes'],
    // A valueless boolean means true, though an untyped lookup prints it as empty.
    ['valueless autocrlf', (repo) => {
      appendFileSync(join(repo, '.git/config'), '[core]\n\tautocrlf\n');
      writeFileSync(join(repo, 'src/math.js'), 'export const add = 2;\n');
    }, 'archive_config'],
    ...[['filter.x.smudge', 'cat'], ['attr.tree', 'HEAD'], ['core.autocrlf', 'true'], ['tar.umask', '0'],
      ['core.attributesFile', '/dev/null']].map(([key, value]): [string, (repo: string) => void, string] => [key, (repo) => {
      git(repo, 'config', key, value);
      writeFileSync(join(repo, 'src/math.js'), 'export const add = 2;\n');
    }, 'archive_config']),
  ];
  const before = captureDirs();
  for (const [name, change, reason] of cases) {
    const { repo, base } = patchRepo();
    try {
      change(repo);
      if (name !== 'unchanged seed') commitAll(repo);
      const capture = await capturePatch(localExec, base, evidenceScanner({ key: secret }), repo);
      expect([name, capture.reason, capture.patch]).toEqual([name, reason, undefined]);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  }
  const { repo, base } = patchRepo();
  try {
    writeFileSync(join(repo, 'src/math.js'), 'export const add = 3;\n');
    commitAll(repo);
    git(repo, 'replace', out(repo, 'rev-parse', 'main^{tree}'), out(repo, 'rev-parse', `${base}^{tree}`));
    expect((await capturePatch(localExec, base, evidenceScanner(null), repo)).reason).toBe('replace_refs');
    rmSync(join(repo, '.git'), { recursive: true, force: true });
    expect((await capturePatch(localExec, base, evidenceScanner(null), repo)).reason).toBe('repository_unreadable');
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
  expect(captureDirs()).toEqual(before);
}, 60000);

test('configured attributes omit the patch of a fix the verifier still passes', async () => {
  const id = 'small-math-edge-cases';
  const repo = fixture(id, 'oracle.sh');
  const base = out(repo, 'rev-list', '--max-parents=0', 'main');
  try {
    expect((await capturePatch(localExec, base, evidenceScanner(null), repo)).reason).toBeUndefined();
    // Keyword expansion that happens to change nothing here: the score stands, the patch does not.
    writeFileSync(join(repo, '.git/attributes-file'), '*.js ident\n');
    git(repo, 'config', 'core.attributesFile', join(repo, '.git/attributes-file'));
    expect(verifyLocal(id, repo)).toMatchObject({ passed: true, tested: { commit: out(repo, 'rev-parse', 'main') } });
    expect((await capturePatch(localExec, base, evidenceScanner(null), repo)).reason).toBe('archive_config');
    git(repo, 'config', '--unset', 'core.attributesFile');
    writeFileSync(join(repo, '.git/info/attributes'), '*.js ident\n');
    expect(verifyLocal(id, repo).passed).toBe(true);
    expect((await capturePatch(localExec, base, evidenceScanner(null), repo)).reason).toBe('archive_attributes');
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('a config change after capture omits the patch of a fix the verifier passes on the same commit', async () => {
  const id = 'small-math-edge-cases';
  const repo = fixture(id, 'oracle.sh');
  const base = out(repo, 'rev-list', '--max-parents=0', 'main');
  const run = mkdtempSync('/tmp/opencode/outcome-retention-');
  try {
    const capture = await capturePatch(localExec, base, evidenceScanner(null), repo);
    expect(capture.reason).toBeUndefined();
    const retention = new PatchRetention(run);
    const row = { arm: 'stock-opencode', task: 'oss-hono-trie-wildcard', trial: 1, outcome: 'PASS' };
    const unchanged = verifyLocal(id, repo);
    expect(unchanged.passed).toBe(true);
    retention.record(row, capture, unchanged.tested);
    // The tar mode mask changes every archive header but no file, so the score stands on the same commit.
    git(repo, 'config', 'tar.umask', '0');
    const changed = verifyLocal(id, repo);
    expect(changed).toMatchObject({ passed: true, tested: { commit: capture.submitted } });
    expect(changed.tested.archiveSha256).not.toBe(unchanged.tested.archiveSha256);
    retention.record({ ...row, trial: 2 }, capture, changed.tested);
    const keyed = readFileSync(join(run, 'patch-retention/key.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    expect(keyed.map((e) => [e.trial, e.status, e.reason])).toEqual([[1, 'retained', undefined], [2, 'omitted', 'archive_mismatch']]);
    expect(readdirSync(join(run, 'patch-retention/patches')).length).toBe(1);
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(run, { recursive: true, force: true });
  }
});

test('a malformed or truncated capture output is an omission, never a partial patch', async () => {
  const base = 'a'.repeat(40);
  const submitted = 'b'.repeat(40);
  const archive = 'e'.repeat(64);
  const listing = (raw: string, numstat: string, digest = archive) =>
    `${submitted}\n${digest}\n${Buffer.from(raw).toString('base64')}\n${Buffer.from(numstat).toString('base64')}\n`;
  const entry = `:100644 100644 ${'c'.repeat(40)} ${'d'.repeat(40)} M\0src/a.js\0`;
  const scripted = (...outputs: string[]) => async () => ({ code: 0, stdout: outputs.shift() ?? '', timedOut: false });
  const patch = (path: string) => Buffer.from(`diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-a\n+b\n`).toString('base64');
  const reasons = await Promise.all([
    scripted(listing(entry.slice(0, -1), '1\t1\tsrc/a.js\0')),
    scripted(listing(entry, '1\t1\tsrc/a.js')),
    scripted(listing(entry, '')),
    // Both listings cut short after one whole record still lose the second file.
    scripted(listing(`${entry}:100644 100`, '1\t1\tsrc/a.js\x001\t1\tsrc/b')),
    scripted(`${submitted}\n${archive}\n!!\n\n`),
    scripted(`${submitted}\n`),
    // A missing or short archive digest cannot bind the patch to the tested archive.
    scripted(listing(entry, '1\t1\tsrc/a.js\0', '')),
    scripted(listing(entry, '1\t1\tsrc/a.js\0', archive.slice(1))),
    scripted(listing(entry, '1\t1\tsrc/a.js\0'), patch('src/b.js')),
    scripted(listing(entry, '1\t1\tsrc/a.js\0'), patch('src/a.js').slice(0, -4) + '@@@@'),
  ].map(async (exec) => (await capturePatch(exec, base, evidenceScanner(null), '/nowhere')).reason));
  expect(reasons).toEqual([
    'listing_malformed', 'listing_malformed', 'listing_malformed', 'listing_malformed', 'listing_malformed',
    'listing_malformed', 'listing_malformed', 'listing_malformed', 'patch_incomplete', 'patch_incomplete',
  ]);
  expect(await capturePatch(scripted(listing(entry, '1\t1\tsrc/a.js\0'), patch('src/a.js')), base,
    evidenceScanner(null), '/nowhere')).toMatchObject({ files: 1, archiveSha256: archive });
});

test('a failed patch or key write publishes nothing, keeps the row and counts key failures', async () => {
  const { repo, base } = patchRepo();
  const run = mkdtempSync('/tmp/opencode/outcome-retention-');
  const dir = join(run, 'patch-retention');
  try {
    writeFileSync(join(repo, 'src/math.js'), 'export const add = (a, b) => b + a;\n');
    commitAll(repo);
    const capture = await capturePatch(localExec, base, evidenceScanner(null), repo);
    const retention = new PatchRetention(run);
    const row = { arm: 'stock-opencode', task: 'oss-hono-trie-wildcard', trial: 1, outcome: 'PASS', estimatedUsd: 1 };
    const snapshot = structuredClone(row);
    chmodSync(join(dir, 'staging'), 0o500);
    const tested = plainArchiveIdentity(repo);
    retention.record(row, capture, tested);
    chmodSync(join(dir, 'staging'), 0o700);
    expect(JSON.parse(readFileSync(join(dir, 'key.jsonl'), 'utf8'))).toMatchObject({ status: 'omitted', reason: 'write_failed' });
    chmodSync(join(dir, 'key.jsonl'), 0o400);
    retention.record({ ...row, trial: 2 }, capture, tested);
    chmodSync(join(dir, 'key.jsonl'), 0o600);
    expect(row).toEqual(snapshot);
    expect(retention.writeFailures).toBe(1);
    expect(retention.settings().writeFailures).toBe(1);
    expect(readdirSync(join(dir, 'patches'))).toEqual([]);
    expect(readdirSync(join(dir, 'staging'))).toEqual([]);
    expect(readFileSync(join(dir, 'key.jsonl'), 'utf8').trim().split('\n').length).toBe(1);
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(run, { recursive: true, force: true });
  }
});
