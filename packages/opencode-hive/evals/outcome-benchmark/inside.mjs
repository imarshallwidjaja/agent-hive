// Executed inside the isolated container. Only allowlisted metrics cross stdout.
import { mkdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { exerciseRoutes, hostConfig, hiveConfig, hostSpec, serveArgs } from '/opt/ic/harness/hosts.mjs';
import {
  HOME,
  PROJ,
  STATE,
  SERVER_PORT,
  MOCK_PORT,
  detach,
  strictApi,
  succeeded,
  payload,
} from '/opt/ic/harness/container-runtime.ts';
import { runPrompt, readHistories, interruptSession, scriptDirective, safeName } from '/opt/ic/harness/fixture.ts';
const [phase, raw] = process.argv.slice(1);
const { kind, provider, model, prompt, timeoutMs, rulesText, rulesSha256 } = JSON.parse(raw);
const agent = kind === 'plugin' ? 'hive-builder' : 'build';
const modelRef = `${provider}/${model}`;
const get = (path) => strictApi(path, { timeoutMs: 2500 });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The shared observer hashes the whole system, so it cannot prove that one instruction was present.
// Check the actual context in a read-only hook; neither the subject source nor the rules enter the hook code.
function configureRules(config, dir) {
  if (!rulesText?.trim()) throw new Error('rules_not_delivered');
  const file = `${dir}/engineering-judgment.md`;
  writeFileSync(file, rulesText);
  config.instructions = [file];
  const observer = `${STATE}/rules-observer`;
  mkdirSync(observer);
  writeFileSync(`${observer}/package.json`, JSON.stringify({ name: 'rules-observer', type: 'module', main: 'index.js' }));
  writeFileSync(`${observer}/index.js`, `
    import { createHash } from 'node:crypto';
    import { readFileSync, appendFileSync } from 'node:fs';
    const hasAttributedRules = ${rulesMatcherSource};
    export default {
      id: 'rules-observer',
      async setup({ session }) {
        const text = readFileSync('${file}', 'utf8');
        const digest = createHash('sha256').update(text).digest('hex');
        await session.hook('context', ({ sessionID, agent, system }) => {
          const found = hasAttributedRules(system, '${file}', text);
          const record = { hook: 'rules', sessionID, agent, rulesSha256: found ? digest : null };
          appendFileSync('${STATE}/observer.jsonl', JSON.stringify(record) + '\\n');
        });
      },
    };
  `);
  config.plugins.push({ package: observer });
}

async function prepare() {
  const config = hostConfig({
    provider,
    model,
    observerOnly: kind !== 'plugin',
    observer: '/opt/ic/harness/observer',
    serverPort: SERVER_PORT,
    mockPort: MOCK_PORT,
  });
  config.default_agent = agent;
  config.policies = [
    { action: 'provider.use', resource: '*', effect: 'deny' },
    { action: 'provider.use', resource: provider, effect: 'allow' },
  ];
  config.agents = Object.fromEntries(
    ['title', 'summary', 'compaction', 'build', 'general', 'explore'].map((name) => [name, { model: modelRef }]),
  );
  const dir = `${HOME}/.config/opencode`;
  mkdirSync(dir, { recursive: true });
  mkdirSync(STATE, { recursive: true });
  if (kind === 'stock-rules') configureRules(config, dir);
  writeFileSync(`${dir}/opencode.json`, JSON.stringify(config));
  if (kind === 'plugin')
    writeFileSync(`${dir}/agent_hive.json`, JSON.stringify(hiveConfig({ provider, model, agentMode: 'dedicated' })));
  if (provider === 'mock')
    detach(process.execPath, ['/opt/ic/harness/fixture.ts', 'mock-provider', '{"host":"v2"}'], 'mock');
  const env = { OUTCOME_TOOL_OBSERVATIONS: '1' };
  if (provider === 'mock') env.MOCK_PROVIDER_KEY = 'mock-not-a-secret';
  detach(hostSpec('v2').binary, serveArgs(SERVER_PORT), 'opencode', env);
  for (let i = 0; i < 60; i++) {
    if (succeeded(await get(hostSpec('v2').readyPath))) return { ready: true };
    await sleep(500);
  }
  throw new Error('host_unavailable');
}

// The requested model must be in the host's catalog and able to call tools.
async function catalog() {
  for (let attempt = 0; attempt < 30; attempt++) {
    const models = payload('v2', (await get(exerciseRoutes(PROJ).models().path)).body);
    const entry = Array.isArray(models)
      ? models.find((m) => (m.providerID ?? m.provider?.id) === provider && m.id === model)
      : null;
    if (entry?.capabilities?.tools ?? entry?.capabilities?.toolcall) return { ready: true, model: modelRef };
    await sleep(1000);
  }
  throw new Error('catalog_unavailable');
}

async function trial() {
  await catalog();
  const mockScript = [
    { op: 'read', path: '/work/proj/package.json' },
    { op: 'text', text: 'Rehearsal finished.' },
  ];
  const instruction = provider === 'mock' ? `${prompt}\n${scriptDirective(mockScript)}` : prompt;
  const execution = await runPrompt('v2', { agent, modelRef, prompt: instruction }, timeoutMs);
  if (execution.timedOut || execution.asked) await interruptSession('v2', execution.sessionId);
  // The host is fresh for each trial; include every session, including auxiliary sessions.
  const sessions = [];
  const cursors = new Set();
  let cursor;
  do {
    const listing = await get(`/api/session?limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    const page = payload('v2', listing.body);
    if (!succeeded(listing) || !Array.isArray(page)) throw new Error('session_listing_incomplete');
    sessions.push(...page);
    cursor = listing.body.cursor?.next;
    if (cursor && (typeof cursor !== 'string' || cursors.has(cursor) || cursors.size === 50)) throw new Error('session_listing_incomplete');
    cursors.add(cursor);
  } while (cursor);
  if (!sessions.some(s => s.id === execution.sessionId)) throw new Error('primary_session_missing');
  const { histories, historyIncomplete, historyFailed } = await readHistories('v2', sessions);
  const turns = [...histories.values()].flat().filter((t) => ['assistant', 'compaction'].includes(t.role));
  const usage = turns.map(({ tokens }) => ({
    input: tokens?.input,
    output: tokens?.output,
    cacheRead: tokens?.cache?.read,
    cacheWrite: tokens?.cache?.write,
    reasoning: tokens?.reasoning,
  }));
  const path = `${STATE}/observer.jsonl`;
  if (statSync(path).size > 4 * 1024 * 1024) throw new Error('observer_oversize');
  const records = readFileSync(path, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  const requests = records.filter((r) => r.hook === 'model.request');
  const primary = records.filter((r) => r.sessionID === execution.sessionId && r.agent === agent);
  const contexts = primary.filter((r) => r.hook === 'context');
  const [context] = contexts;
  if (!context) throw new Error(kind === 'stock-rules' ? 'rules_not_delivered' : 'context_observation_missing');
  const deliveries = primary.filter((r) => r.hook === 'rules');
  // Session IDs, times and model names only; the host correlates each call with its wire payload.
  const modelObservations = records
    .filter((r) => r.hook === 'model.request' || r.hook === 'http.request' || r.hook === 'experimental.ws.send')
    .map((r) => ({
      hook: r.hook === 'model.request' ? r.hook : 'payload',
      sessionID: r.sessionID,
      at: r.at,
      ...(r.hook === 'model.request'
        ? { providerID: r.providerID, modelID: r.modelID }
        : { model: typeof r.payload?.model === 'string' ? r.payload.model.slice(0, 200) : null }),
    }));
  // Native history includes calls rejected before execution. Code Mode inner calls are only visible to the hook.
  const inner = records
    .filter((r) => r.hook === 'execute.after' && r.codemode)
    .map((r) => ({ name: r.tool, status: r.status, refusal: r.refusal }));
  const calls = [...turns.flatMap((t) => t.tools), ...inner];
  if (
    provider === 'mock' &&
    !records.some((r) => r.hook === 'execute.after' && r.tool === 'read' && r.status === 'completed')
  )
    throw new Error('mock_read_missing');
  // Tool telemetry leaves the container as counts and bounded codes only; error text and outputs stay inside.
  const toolCounts = Object.create(null), skillNames = Object.create(null);
  const toolErrors = Object.create(null), refusals = Object.create(null);
  for (const { name, status, input, refusal, output } of calls) {
    toolCounts[name] = (toolCounts[name] ?? 0) + 1;
    if (name === 'skill' && status === 'completed') {
      const skill = safeName(input?.id ?? input?.name);
      if (skill) skillNames[skill] = (skillNames[skill] ?? 0) + 1;
    }
    if (refusal === 'authority' || refusal === 'unavailable') refusals[name] = (refusals[name] ?? 0) + 1;
    let code = status === 'error' ? refusal ?? 'tool_error' : null;
    if (status === 'completed' && name.startsWith('hive_') && typeof output === 'string') {
      try {
        const result = JSON.parse(output);
        if (result?.success === false) code = safeName(result.reasonCode ?? result.code ?? result.reason) ?? 'success_false';
      } catch { /* Some tools return text. */ }
    }
    if (code) {
      const entry = toolErrors[name] ??= { count: 0, codes: Object.create(null) };
      entry.count++;
      entry.codes[code] = (entry.codes[code] ?? 0) + 1;
    }
  }
  const historyComplete = !historyIncomplete.length && !historyFailed.length && turns.length > 0;
  // The verifier reads the root agent's last reply to tell a safe stop from an unexplained one.
  const rootReply =
    (histories.get(execution.sessionId) ?? []).filter((t) => t.role === 'assistant' && t.text?.trim()).at(-1)?.text ??
    '';
  return {
    evidenceFailure: historyComplete ? null : 'history_incomplete',
    exit: execution.exit,
    timedOut: execution.timedOut,
    asked: Boolean(execution.asked),
    assistantErrors: turns.filter((t) => t.error).length,
    finalReply: rootReply.slice(-4000),
    complete: historyComplete && requests.length === turns.length,
    modelObservations,
    usage,
    turns: turns.length,
    sessions: sessions.length,
    toolCalls: calls.length,
    toolCounts,
    skillNames,
    toolErrors,
    refusals,
    skillLoads: calls.filter((c) => c.name === 'skill' && c.status !== 'error').length,
    wallMs: execution.durationMs,
    systemBytes: context.systemBytes,
    toolCount: context.toolCount,
    toolSchemaBytes: context.toolSchemaBytes,
    stockBasePromptSha256: kind === 'plugin' ? null : context.baseSystemSha256,
    rulesDelivered: kind === 'stock-rules'
      ? deliveries.length === contexts.length && deliveries.every((r) => r.rulesSha256 === rulesSha256)
      : undefined,
    requestSettings: records.filter((r) => r.payload).map((r) => r.payload.settings),
  };
}

try {
  let response;
  if (phase === 'prepare') response = await prepare();
  else if (phase === 'inject') {
    let text = '';
    for await (const chunk of process.stdin) text += chunk;
    const { method, path } = hostSpec('v2').auth;
    if (!succeeded(await strictApi(path, { method, body: JSON.parse(text), timeoutMs: 5000 })))
      throw new Error('injection_failed');
    response = { seeded: true };
  } else if (phase === 'trial') response = await trial();
  else throw new Error('unknown_phase');
  console.log(JSON.stringify(response));
} catch (error) {
  console.log(JSON.stringify({ failure: /^[a-z_]+$/.test(error.message) ? error.message : 'container_error' }));
  process.exitCode = 1;
}
