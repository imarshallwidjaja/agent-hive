import { readFileSync } from 'node:fs';
import { splitModelRef } from '../instruction-contracts/hosts.mjs';
export const pricing = JSON.parse(readFileSync(new URL('pricing.json', import.meta.url)));
const fields = ['input', 'cacheRead', 'cacheWrite', 'output', 'reasoning'];

function topCounts(rows, field) {
  const counts = new Map();
  for (const row of rows) {
    for (const [name, value] of Object.entries(row[field] ?? {}))
      counts.set(name, (counts.get(name) ?? 0) + (field === 'toolErrors' ? value.count : value));
  }
  return [...counts].sort(([a, x], [b, y]) => y - x || a.localeCompare(b)).slice(0, 5);
}

export function estimate(model, usage, complete) {
  const rate = pricing.models[model];
  const totals = Object.fromEntries(fields.map((key) => [key, null]));
  let usd = null;
  let measured = complete && usage.length > 0;
  for (const turn of usage) {
    const large = rate?.longContextAbove && turn.input + turn.cacheRead + turn.cacheWrite > rate.longContextAbove;
    for (const field of fields) {
      const count = turn[field];
      if (!Number.isSafeInteger(count) || count < 0) {
        measured = false;
        continue;
      }
      totals[field] = (totals[field] ?? 0) + count;
      if (rate) {
        const priceField = field === 'reasoning' ? 'output' : field;
        const longContextMultiplier = priceField === 'output' ? 1.5 : 2;
        usd = (usd ?? 0) + count * rate[priceField] * (large ? longContextMultiplier : 1) / 1e6;
      }
    }
  }
  return { ...totals, estimatedUsd: usd, coverage: usd === null ? 'unavailable' : measured ? 'measured' : 'partial' };
}

/**
 * A trial's token totals, cost and model check. A trial that reached another model keeps its token counts but gets
 * no price: pricing it at the requested model's rate would understate what it may have spent.
 */
export function trialMeasurements(model, usage, complete, modelObservations, options) {
  const { providerID, modelID } = splitModelRef(model);
  const { modelFailure, unpairedAtTimeout } = wireEvidence(modelObservations, providerID, modelID, options);
  const cost = estimate(model, usage, complete && !unpairedAtTimeout);
  if (modelFailure) Object.assign(cost, { estimatedUsd: null, coverage: 'unavailable' });
  return { ...cost, modelFailure, unpairedAtTimeout };
}

// A deadline kill loses the usage of the request in flight, so a timed-out trial's partial estimate is charged this
// much more.
const TIMEOUT_UNRECORDED_USD = 1;

// A trial starts only when its provider's estimated spend is below the cap and leaves `reserve` under it: the cap is
// checked between trials, so the reserve is what one more trial may add. A priced TIMEOUT with partial coverage counts
// with TIMEOUT_UNRECORDED_USD added; any ERROR, other partial, or unpriced row stops the provider.
export function budgetAllows(rows, provider, cap, reserve) {
  let spent = 0;
  for (const row of rows.filter((r) => r.provider === provider)) {
    if (row.outcome === 'ERROR') return false;
    if (!Number.isFinite(row.estimatedUsd) || row.estimatedUsd < 0) return false;
    if (row.coverage === 'measured') spent += row.estimatedUsd;
    else if (row.coverage === 'partial' && row.outcome === 'TIMEOUT')
      spent += row.estimatedUsd + (row.unpairedAtTimeout || 1) * TIMEOUT_UNRECORDED_USD;
    else return false;
  }
  return spent < cap && spent + reserve <= cap;
}

/**
 * Whether every model call the observer saw went to the requested model on the wire. `observations` are in the
 * observer's recorded order; each `model.request` needs a payload naming a model in its own session before that
 * session's next call, and every payload must name `modelID`. Timestamps can tie, so order decides.
 */
function wireEvidence(observations, providerID, modelID, { timedOut = false } = {}) {
  const calls = observations.filter((o) => o.hook === 'model.request');
  const payloads = observations.filter((o) => o.hook !== 'model.request');
  if (calls.some((c) => c.providerID !== providerID || c.modelID !== modelID) ||
      payloads.some((p) => typeof p.model === 'string' && p.model !== modelID))
    return { modelFailure: 'model_mismatch', unpairedAtTimeout: 0 };
  const missing = { modelFailure: 'missing_model_evidence', unpairedAtTimeout: 0 };
  const awaiting = new Map();
  let confirmed = false;
  for (const o of observations) {
    if (o.hook === 'model.request') {
      if (!o.sessionID || awaiting.has(o.sessionID)) return missing;
      awaiting.set(o.sessionID, 'request');
    } else if (awaiting.has(o.sessionID)) {
      if (typeof o.model === 'string') {
        confirmed = true;
        awaiting.delete(o.sessionID);
      } else awaiting.set(o.sessionID, 'unnamed-payload');
    }
  }
  if (!confirmed || (awaiting.size && !timedOut) || [...awaiting.values()].includes('unnamed-payload')) return missing;
  return { modelFailure: null, unpairedAtTimeout: awaiting.size };
}

export function modelEvidenceFailure(observations, providerID, modelID, options) {
  return wireEvidence(observations, providerID, modelID, options).modelFailure;
}

/**
 * PASS, FAIL and TIMEOUT are agent outcomes; ERROR means the harness, host, provider or evidence failed and the trial
 * says nothing about the agent. A timed-out run is scored as not passed, never dropped.
 */
export function outcomeOf(record, verifier) {
  if (record.kind === 'stock-rules' && record.rulesDelivered !== true)
    return { outcome: 'ERROR', failure: 'rules_not_delivered' };
  if (record.evidenceFailure) return { outcome: 'ERROR', failure: record.evidenceFailure };
  if (record.modelFailure) return { outcome: 'ERROR', failure: record.modelFailure };
  if (record.asked) return { outcome: 'ERROR', failure: 'interaction_requested' };
  if (record.timedOut) return { outcome: 'TIMEOUT' };
  if (record.exit !== 0) return { outcome: 'ERROR', failure: 'host_run_failed' };
  return { outcome: verifier.passed ? 'PASS' : 'FAIL' };
}

export function parseArms(text) {
  const seen = new Set();
  return text.split(',').map((value) => {
    const [label, ref] = value.split(':');
    if (!/^(stock|(?:base|candidate|stock\+rules(?:-base|-candidate)?):[0-9a-f]{4,40})$/.test(value) || seen.has(label))
      throw new Error('invalid_or_duplicate_arm');
    seen.add(label);
    if (label === 'stock') return { arm: 'stock-opencode', kind: 'stock' };
    if (label.startsWith('stock+')) return { arm: label.replace('stock+', 'stock-opencode-'), kind: 'stock-rules', ref };
    return { arm: `oc-arkive-${label}`, kind: 'plugin', ref };
  });
}

function spread(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  const n = sorted.length;
  return n
    ? {
        n,
        min: sorted[0],
        median: (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2,
        max: sorted[n - 1],
      }
    : null;
}

function costSummary(rows) {
  const estimates = (coverage) => spread(rows.filter(r => r.coverage === coverage).map(r => r.estimatedUsd));
  const measured = estimates('measured');
  const partial = estimates('partial');
  return { measured, partial, unavailable: rows.length - (measured?.n ?? 0) - (partial?.n ?? 0) };
}

// Planned slots identify missing tails after a cap stop.
export function summarize(rows, slots) {
  const key = (r) => JSON.stringify([r.arm, r.task, r.trial]);
  const byKey = new Map(rows.map((r) => [key(r), r]));
  if (byKey.size !== rows.length) throw new Error('duplicate_trial');
  const arms = [...new Set(slots.map((r) => r.arm))];
  const tasks = [...new Set(slots.map((r) => r.task))];
  const completed = (r) => ['PASS', 'FAIL', 'TIMEOUT'].includes(r?.outcome);
  const metrics = {};
  for (const arm of arms) {
    const armRows = rows.filter(r => r.arm === arm);
    const done = armRows.filter(completed);
    const errors = armRows.filter(r => r.outcome === 'ERROR');
    const groups = tasks.map((task) =>
      slots.filter((r) => r.arm === arm && r.task === task).map((r) => byKey.get(key(r))),
    );
    const full = groups.filter((g) => g.length && g.every(completed));
    metrics[arm] = {
      topSkills: topCounts(armRows, 'skillNames'),
      toolErrors: topCounts(armRows, 'toolErrors'),
      completed: done.length,
      errors: errors.length,
      cost: { completed: costSummary(done), errors: costSummary(errors) },
      timeouts: done.filter((r) => r.outcome === 'TIMEOUT').length,
      fullTasks: full.length,
      passAt1: done.length ? done.filter((r) => r.outcome === 'PASS').length / done.length : null,
      passPowerK: full.length ? full.filter((g) => g.every((r) => r.outcome === 'PASS')).length / full.length : null,
      spread: {
        prodChurn: spread(done.map((r) => r.diffHygiene?.prodChurn)),
        prodFiles: spread(done.map((r) => r.diffHygiene?.prodFiles)),
        ...Object.fromEntries(
          ['turns', 'sessions', 'input', 'cacheRead', 'output', 'estimatedUsd', 'wallMs'].map((f) => [
            f,
            spread(done.map((r) => r[f])),
          ]),
        ),
      },
    };
  }
  const paired = [],
    incomplete = [];
  for (const [i, left] of arms.entries())
    for (const right of arms.slice(i + 1))
      for (const task of tasks) {
        const trials = new Set(slots.filter((r) => r.task === task).map((r) => r.trial));
        const differences = [];
        for (const trial of trials) {
          const pair = [left, right].map((arm) => byKey.get(key({ arm, task, trial })));
          const comparable = pair.every(completed) && ['model', 'base', 'benchmarkTree', 'fixturesImage'].every(f => pair[0][f] === pair[1][f]);
          if (comparable)
            differences.push(Number(pair[1].outcome === 'PASS') - Number(pair[0].outcome === 'PASS'));
          else incomplete.push({ left, right, task, trial, reason: pair.every(completed) ? 'different_inputs' : 'incomplete', outcomes: pair.map((r) => r?.outcome ?? 'MISSING') });
        }
        paired.push({
          left,
          right,
          task,
          n: differences.length,
          delta: differences.length ? differences.reduce((a, b) => a + b, 0) / differences.length : null,
        });
      }
  return { metrics, paired, incomplete };
}
