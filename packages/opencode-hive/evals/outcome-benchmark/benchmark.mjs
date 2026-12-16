import { appendFileSync, readFileSync, writeFileSync, existsSync, mkdtempSync } from 'node:fs';
import { resolve, join, dirname, basename } from 'node:path';
import { parseArgs } from 'node:util';
import { createRunDir, gitOut, resolveSubject, sha256Text } from '../instruction-contracts/runtime.mjs';
import { splitModelRef } from '../instruction-contracts/hosts.mjs';
import { checkTasks, loadTasks } from './tasks.mjs';
import { budgetAllows, parseArms, pricing, summarize } from './statistics.mjs';
import { environment, buildImage, buildFixtures, withFixturesImage, checkFixtureTasks, errorCode, runTrial } from './containers.mjs';
import { PatchRetention, retentionEligible } from './patch-retention.mjs';

const json = (value) => JSON.stringify(value, null, 2) + '\n';

// Treat a subject as data. Only the escapes used for literal backticks and backslashes are supported.
export function extractRules(root, subjectCommit) {
  const path = 'packages/opencode-hive/src/agents/engineering-judgment.ts';
  const source = gitOut(['show', `${subjectCommit}:${path}`], root);
  const match = /^\s*export\s+const\s+ENGINEERING_JUDGMENT_PROMPT\s*=\s*`((?:[^`\\]|\\[`\\])*)`;\s*$/.exec(source);
  if (!match?.[1].trim() || source.includes('${'))
    throw new Error('invalid_engineering_judgment_prompt');
  return match[1].replace(/\\([`\\])/g, '$1').replace(/\r\n?/g, '\n');
}

function report(file) {
  const dir = dirname(file);
  const rows = readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((s) => JSON.parse(s));
  const manifestFile = join(dir, 'manifest.json');
  if (!existsSync(manifestFile)) throw new Error('manifest_missing');
  const manifest = JSON.parse(readFileSync(manifestFile));
  const stats = summarize(rows, manifest.slots);
  writeFileSync(join(dir, 'summary.json'), json(stats));
  const lines = [
    '# Outcome benchmark',
    '',
    `${manifest.mock ? 'Loopback rehearsal' : 'Model trials'}: ${rows.length} trial records.`,
    '',
    '| Arm | Completed | Timed out | Errors | pass@1 | All k passed | Complete tasks |',
    '|---|---:|---:|---:|---:|---:|---:|',
  ];
  for (const [arm, m] of Object.entries(stats.metrics))
    lines.push(
      `| ${arm} | ${m.completed} | ${m.timeouts} | ${m.errors} | ${m.passAt1 ?? '-'} | ${m.passPowerK ?? '-'} | ${m.fullTasks} |`,
    );
  lines.push(
    '',
    '## Trial measurements',
    '',
    '| Arm | Metric | n | Median | Min | Max |',
    '|---|---|---:|---:|---:|---:|',
  );
  for (const [arm, m] of Object.entries(stats.metrics))
    for (const [metric, value] of Object.entries(m.spread)) {
      if (metric === 'estimatedUsd') continue; // Show these separately by coverage below.
      lines.push(
        `| ${arm} | ${metric} | ${value?.n ?? 0} | ${value?.median ?? '-'} | ${value?.min ?? '-'} | ${value?.max ?? '-'} |`,
      );
    }
  lines.push(
    '',
    '## Estimated cost per trial (USD)',
    '',
    '| Arm | Trials | Coverage | n | Median | Min | Max |',
    '|---|---|---|---:|---:|---:|---:|',
  );
  for (const [arm, m] of Object.entries(stats.metrics)) {
    for (const [group, cost] of Object.entries(m.cost)) {
      if (group === 'errors' && !m.errors) continue;
      for (const coverage of ['measured', 'partial']) {
        const value = cost[coverage];
        lines.push(`| ${arm} | ${group} | ${coverage} | ${value?.n ?? 0} | ${value?.median ?? '-'} | ${value?.min ?? '-'} | ${value?.max ?? '-'} |`);
      }
      lines.push(`| ${arm} | ${group} | unavailable | ${cost.unavailable} | - | - | - |`);
    }
  }
  lines.push(
    '',
    '## Paired pass-rate differences',
    '',
    '| Task | Right minus left | Pairs | Delta |',
    '|---|---|---:|---:|',
  );
  for (const p of stats.paired) lines.push(`| ${p.task} | ${p.right} minus ${p.left} | ${p.n} | ${p.delta ?? '-'} |`);
  lines.push(
    '',
    '## Incomplete pairs',
    '',
    ...stats.incomplete.map((p) => `- ${p.task} ${p.trial}: ${p.left} ${p.outcomes[0]}, ${p.right} ${p.outcomes[1]}`),
  );
  if (!stats.incomplete.length) lines.push('None.');
  for (const [key, heading] of [['topSkills', 'Top skills'], ['toolErrors', 'Tool errors']]) {
    const entries = Object.entries(stats.metrics).filter(([, m]) => m[key].length);
    if (entries.length) lines.push('', `## ${heading}`, '');
    for (const [arm, m] of entries)
      lines.push(`- ${arm}: ${m[key].map(([name, count]) => `${name} (${count})`).join(', ')}`);
  }
  writeFileSync(join(dir, 'summary.md'), lines.join('\n') + '\n');
}

async function run(o, { root, benchmarkTree, harness }) {
  if (!o.arms || !o['output-dir']) throw new Error('arms_and_output_dir_required');
  const arms = parseArms(o.arms);
  const tasks = loadTasks(o.tasks);
  const k = Number(o.trials);
  if (!Number.isSafeInteger(k) || k < 1) throw new Error('invalid_trial_count');
  if (o['retain-patches'] && !tasks.every(retentionEligible)) throw new Error('patch_retention_task_ineligible');
  // The one model every trial, price and row uses.
  const model = o.mock ? 'mock/benchmark' : o.model;
  const provider = splitModelRef(model).providerID;
  if (!o.mock && !Object.hasOwn(pricing.models, model)) throw new Error('model_rate_unavailable');
  const caps = Object.fromEntries(['openai', 'anthropic'].map((p) => [p, Number(o[`max-${p}-usd`])]));
  const reserve = Number(o['reserve-usd'] ?? (o.mock ? 0 : 5));
  if ([...Object.values(caps), reserve].some((n) => !Number.isFinite(n) || n < 0)) throw new Error('invalid_budget');
  if (o['anthropic-op-ref'] && o['anthropic-key-env']) throw new Error('choose_one_key_source');
  const subjects = {};
  const rules = new Map();
  for (const { arm, kind, ref } of arms) {
    const subjectCommit = kind === 'stock' ? null : resolveSubject(root, ref);
    subjects[arm] = { kind, subjectCommit };
    if (kind === 'stock-rules') {
      const text = extractRules(root, subjectCommit);
      rules.set(arm, text);
      subjects[arm].rulesSha256 = sha256Text(text);
    }
  }
  const slots = [];
  for (let trial = 1; trial <= k; trial++)
    for (const [i, t] of tasks.entries()) {
      for (let n = 0; n < arms.length; n++) {
        const arm = arms[(n + i + trial - 1) % arms.length].arm;
        slots.push({ arm, task: t.id, trial });
      }
    }
  if (!o.interleave) slots.sort((a, b) => a.arm.localeCompare(b.arm));
  const dest = resolve(o['output-dir']);
  const out = createRunDir(dirname(dest), basename(dest));
  const trials = join(out, 'trials.jsonl');
  const retention = o['retain-patches'] ? new PatchRetention(out) : null;
  const manifest = {
    benchmarkTree,
    sharedTree: harness.harnessTree,
    harnessCommit: harness.harnessCommit,
    model,
    mock: o.mock,
    caps,
    reserveUsd: reserve,
    pricingVersion: pricing.version,
    slots,
    fixturesImage: null,
    patchRetention: retention?.settings() ?? { enabled: false },
    arms: subjects,
  };
  const save = () => writeFileSync(join(out, 'manifest.json'), json(manifest));
  save();
  writeFileSync(trials, '', { flag: 'wx' });
  const ctx = await environment(out);
  ctx.retention = retention;
  const rows = [];
  try {
    if (tasks.some(t => t.fixture)) manifest.fixturesImage = await buildFixtures(ctx, out);
    let stockImage;
    for (const [name, subject] of Object.entries(subjects)) {
      let built = subject.kind === 'plugin' ? null : stockImage;
      if (!built) {
        const dir = join(out, name);
        built = await buildImage(ctx, root, dir, { ...harness, subjectCommit: subject.subjectCommit }, subject.kind);
        if (manifest.fixturesImage) built.image = await withFixturesImage(ctx, built.image, manifest.fixturesImage, dir);
        if (subject.kind !== 'plugin') stockImage = built;
      }
      Object.assign(subject, built);
      save();
    }
    for (const slot of slots) {
      if (!o.mock && !budgetAllows(rows, provider, caps[provider], reserve)) {
        manifest.stopped = 'provider_budget_or_incomplete_cost';
        break;
      }
      const { image, kind, subjectCommit, rulesSha256 } = subjects[slot.arm];
      const trial = { ...slot, kind, subjectCommit, rulesSha256, fixturesImage: manifest.fixturesImage };
      let row;
      try {
        row = await runTrial(
          ctx,
          image,
          trial,
          tasks.find((t) => t.id === slot.task),
          model,
          { ...o, rulesText: rules.get(slot.arm) },
        );
      } catch (error) {
        row = {
          ...trial,
          provider,
          model,
          outcome: 'ERROR',
          failure: errorCode(error, 'trial_error'),
          coverage: 'unavailable',
          estimatedUsd: null,
        };
        retention?.record(row, null);
      }
      row.benchmarkTree = benchmarkTree;
      rows.push(row);
      appendFileSync(trials, JSON.stringify(row) + '\n');
      console.log(`${slot.arm} ${slot.task} #${slot.trial}: ${row.outcome}${row.failure ? ' ' + row.failure : ''}`);
      if (!ctx.resources.settled) throw new Error('cleanup_unsettled');
    }
  } finally {
    await ctx.resources.removeAll();
    manifest.cleanup = { settled: ctx.resources.settled, ...ctx.resources.counts };
    if (retention) manifest.patchRetention = retention.settings();
    save();
    // Scores stand; only the retained patch set is incomplete.
    if (retention?.writeFailures) console.error('patch_retention_write_failures');
    report(trials);
    if (!ctx.resources.settled) throw new Error('cleanup_unsettled');
  }
  if (rows.some((r) => r.outcome === 'ERROR') || manifest.stopped) process.exitCode = 1;
}

export async function main([command, ...args], source) {
  const string = { type: 'string' };
  if (command === 'check-tasks' && !args.length) {
    const tasks = loadTasks('all');
    checkTasks(tasks.filter(t => !t.fixture));
    const external = tasks.filter(t => t.fixture);
    if (external.length) {
      const out = mkdtempSync('/tmp/opencode/outcome-fixture-check-');
      console.log(`Fixture build and control evidence: ${out}`);
      const ctx = await environment(out);
      try {
        await checkFixtureTasks(ctx, await buildFixtures(ctx, out), external);
      } finally {
        await ctx.resources.removeAll();
        if (!ctx.resources.settled) throw new Error('cleanup_unsettled');
      }
    }
  }
  else if (command === 'summarize') {
    const { values } = parseArgs({ args, options: { input: string } });
    report(resolve(values.input));
  } else if (command === 'run') {
    const { values } = parseArgs({
      args,
      allowNegative: true,
      options: {
        arms: string,
        tasks: { ...string, default: 'all' },
        trials: { ...string, default: '2' },
        model: { ...string, default: 'openai/gpt-6.2-sol' },
        'max-openai-usd': { ...string, default: '40' },
        'max-anthropic-usd': { ...string, default: '40' },
        'reserve-usd': string,
        interleave: { type: 'boolean', default: true },
        mock: { type: 'boolean', default: false },
        'retain-patches': { type: 'boolean', default: false },
        'output-dir': string,
        'anthropic-key-env': string,
        'anthropic-op-ref': string,
      },
    });
    await run(values, source);
  } else throw new Error('expected_check-tasks_run_or_summarize');
}
