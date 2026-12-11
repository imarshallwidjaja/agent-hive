import { describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { isAbsolute } from 'node:path';
import type { TaskTraceSummarizerConfig } from 'hive-core';
import { generatedReply } from '../task-trace-contract.js';
import { createTraceHandlers, digest, recordedChild, stableJson, TRACE_TOOL_DEFINITIONS } from './engine.js';
import {
  TASK_TRACE_SUMMARIZER_AGENT,
  type ModelMetadata,
  type ModelSelection,
  type RuntimeStatus,
  type SourceMessage,
  type SourcePart,
  type SourceReadFailure,
  type SummarizerHost,
  type TraceSource,
  type TraceTarget,
} from './types.js';

// The shared forensic and recovery engine, driven through a fixture TraceSource and SummarizerHost that serve
// canonical records. The mapping of native v2 records into them belongs to v2/trace-source.ts and its suite.

type Call = { method: string; input: any };

/** A part before its message places it: `message` sets its index and, unless it names one, its native ID. */
type PartSpec = SourcePart;

function text(value: string, options: { synthetic?: boolean; id?: unknown } = {}): PartSpec {
  return { kind: 'text', index: 0, text: value, synthetic: options.synthetic === true, ...('id' in options ? { id: options.id } : {}) };
}

function reasoning(plaintext?: string, tokens?: number): PartSpec {
  return { kind: 'reasoning', ...(plaintext === undefined ? {} : { plaintext }), ...(tokens === undefined ? {} : { tokens }) };
}

function tool(name: string, status: string, fields: {
  id?: unknown; callID?: string; title?: string; input?: unknown; output?: unknown; error?: unknown; child?: unknown[];
} = {}): PartSpec {
  const { child = [], ...rest } = fields;
  return { kind: 'tool', index: 0, name, status, unresolved: status === 'streaming' || status === 'running', child: recordedChild(child), ...rest };
}

const retry = (error?: unknown): PartSpec => ({ kind: 'retry', index: 0, ...(error === undefined ? {} : { error }) });
const patch = (files: unknown[]): PartSpec => ({ kind: 'patch', index: 0, files });
const compaction = (): PartSpec => ({ kind: 'compaction', index: 0 });
const unsupported = (type: string): PartSpec => ({ kind: 'unsupported', index: 0, type });

/**
 * One recorded message. Each part gets its position as `index`; a message with an ID gives each non-reasoning part
 * that names no ID of its own the native ID `<message>-part-<index>`.
 */
function message(
  id: string | undefined,
  role: 'user' | 'assistant',
  parts: PartSpec[],
  options: { completed?: boolean; error?: unknown } = {},
): SourceMessage {
  return {
    ...(id === undefined ? {} : { id }),
    role,
    closed: role === 'user' || (options.completed ?? true) || options.error !== undefined,
    ...(options.error === undefined ? {} : { error: options.error }),
    parts: parts.map((part, index) => part.kind === 'reasoning'
      ? part
      : { ...part, index, ...(id !== undefined && !('id' in part) ? { id: `${id}-part-${index}` } : {}) }),
  };
}

/** An assistant message without native identity. */
function bareMessage(parts: PartSpec[], options: { completed?: boolean; error?: unknown } = {}): SourceMessage {
  return message(undefined, 'assistant', parts, options);
}

function sourceSteps(start: number, end: number): number[] {
  return Array.from({ length: end - start + 1 }, (_, index) => start + index);
}

function balancedRanges(stepCount: number): Array<[number, number]> {
  const phaseCount = stepCount <= 12
    ? stepCount
    : Math.min(12, Math.max(6, Math.ceil(stepCount / 8)));
  const ranges: Array<[number, number]> = [];
  let start = 1;
  for (let index = 0; index < phaseCount; index += 1) {
    const remainingSteps = stepCount - start + 1;
    const remainingPhases = phaseCount - index;
    const size = Math.ceil(remainingSteps / remainingPhases);
    const end = start + size - 1;
    ranges.push([start, end]);
    start = end + 1;
  }
  return ranges;
}

function semanticReduction(stepCount: number, overrides: Record<string, unknown> = {}) {
  return {
    overview: 'The child investigated the task, changed the implementation, and reported the result.',
    phases: balancedRanges(stepCount).map(([start, end], index) => ({
      range: [start, end],
      title: `Work phase ${index + 1}`,
      intent: index === 0 ? 'Understand and implement the requested change.' : 'Advance and verify the implementation.',
      actions: [`Worked through source steps ${start}-${end}.`],
      findings: [`Source coverage includes steps ${start}-${end}.`],
      outcome: `Completed phase ${index + 1}.`,
      unresolved: [],
      source_steps: sourceSteps(start, end),
    })),
    completed: [{ claim: 'Implemented the requested change.', source_steps: sourceSteps(1, stepCount) }],
    unfinished: [],
    safest_next_action: {
      action: 'review_completed_work',
      context: null,
      source_steps: sourceSteps(1, stepCount),
    },
    ...overrides,
  };
}

// The only truthful reduction of steps whose source carries neither observed nor plaintext reasoning content.
function noEvidenceReduction(stepCount: number) {
  return semanticReduction(stepCount, {
    phases: balancedRanges(stepCount).map(([start, end]) => ({
      range: [start, end],
      title: `Source steps ${start}-${end}`,
      intent: null,
      actions: [],
      findings: [],
      outcome: null,
      unresolved: [],
      source_steps: sourceSteps(start, end),
    })),
    completed: [],
  });
}

function semanticMap(request: any, cardOverrides: Record<number, Record<string, unknown>> = {}) {
  const steps: number[] = [...new Set(request.fragments.map((fragment: any) => Number(fragment.step)))] as number[];
  return {
    kind: 'map',
    range: request.range,
    cards: steps.map((step) => {
      const source = request.fragments.find((fragment: any) => fragment.step === step).source;
      const empty = source.observed === undefined && source.reasoning === undefined;
      return {
        step,
        intent: empty ? null : step === 1 ? 'Understand the delegated task.' : 'Advance the delegated implementation.',
        actions: empty ? [] : [`Handled source step ${step}.`],
        findings: empty ? [] : [`Recovered the semantic result of source step ${step}.`],
        outcome: empty ? null : `Source step ${step} completed.`,
        unresolved: [],
        basis: source.basis,
        ...cardOverrides[step],
      };
    }),
  };
}

const OBSERVED = { providerID: 'observed-provider', modelID: 'observed-model', variant: 'observed-variant' };

/** A generation result other than a plain JSON reply: the host's text, observed model and provider failure. */
type Generated = { reply: Parameters<typeof generatedReply>[0] };

/** A native session as the fixture source sees it; `undefined` is a session that cannot be read. */
type SessionRecord = { parentID?: string; directory?: unknown };
type SessionLookup = SessionRecord | undefined | ((reads: number) => SessionRecord | undefined);

function fixtureFor(messages: SourceMessage[], options: {
  /** The traced target's parent; `null` makes it a root session. */
  parentID?: string | null;
  /** The traced target's placement; anything but an absolute path leaves it unplaced. */
  directory?: unknown;
  /** Sessions by ID; IDs not listed fall back to the traced target record. */
  sessions?: Record<string, SessionLookup>;
  runtime?: RuntimeStatus | undefined | ((reads: number) => RuntimeStatus | undefined);
  mutateMessages?: (reads: number) => SourceMessage[];
  /** Messages by session ID, for fixtures that trace more than one session. */
  messagesBySession?: Record<string, SourceMessage[]>;
  sourceFailure?: SourceReadFailure;
  /** Caller sessions' native selections. */
  selections?: Record<string, ModelSelection | Error | undefined>;
  metadata?: (model: ModelSelection, signal: AbortSignal) => ModelMetadata | undefined | Promise<ModelMetadata | undefined>;
  /** A JSON reply object, a `Generated` result, or undefined for the default semantic reply. */
  generate?: (request: any, call: number, signal: AbortSignal) => unknown | Promise<unknown>;
  create?: (call: number, input: any) => string | Promise<string>;
  remove?: (call: number, input: any) => boolean | Promise<boolean>;
} = {}) {
  const calls: Call[] = [];
  const counters = new Map<string, number>();
  const count = (key: string) => {
    const next = (counters.get(key) ?? 0) + 1;
    counters.set(key, next);
    return next;
  };
  const lookup = (id: string): SessionRecord | undefined => {
    const known = options.sessions && Object.hasOwn(options.sessions, id) ? options.sessions[id] : undefined;
    if (known !== undefined || (options.sessions && Object.hasOwn(options.sessions, id))) {
      const reads = count(`session:${id}`);
      return typeof known === 'function' ? known(reads) : known;
    }
    return {
      directory: 'directory' in options ? options.directory : '/repo',
      ...(options.parentID === null ? {} : { parentID: options.parentID ?? 'parent' }),
    };
  };
  const source: TraceSource = {
    async resolveTarget(taskID, callerID, signal) {
      calls.push({ method: 'resolveTarget', input: { taskID, callerID, signal } });
      const session = lookup(taskID);
      if (!session) return { unavailable: {} };
      const directory = typeof session.directory === 'string' && isAbsolute(session.directory) ? session.directory : undefined;
      const target: TraceTarget = {
        relationship: taskID === callerID ? 'self' : session.parentID === callerID ? 'direct_child' : 'other_session',
        placed: directory !== undefined,
        freshness: JSON.stringify([session.parentID ?? null, directory ?? null]),
      };
      return target;
    },
    async readSource(taskID, _target, signal) {
      calls.push({ method: 'readSource', input: { taskID, signal } });
      const reads = count('readSource');
      if (options.sourceFailure) return { unavailable: { source_read: options.sourceFailure } };
      const read = options.messagesBySession?.[taskID] ?? options.mutateMessages?.(reads) ?? messages;
      return { messages: read, digest: digest(stableJson(read)), structuralRecords: 0 };
    },
    async readRuntime(taskID, target, signal) {
      calls.push({ method: 'readRuntime', input: { taskID, signal } });
      const reads = count('readRuntime');
      if (!target.placed) return undefined;
      const { runtime } = options;
      if (typeof runtime === 'function') return runtime(reads);
      return 'runtime' in options ? runtime : 'idle';
    },
    async isDirectChild(childID, parentID, signal) {
      calls.push({ method: 'isDirectChild', input: { childID, parentID, signal } });
      return lookup(childID)?.parentID === parentID;
    },
  };
  const summarizerHost = (config: TaskTraceSummarizerConfig, ephemeralSessionIDs: Set<string>): SummarizerHost => {
    let allocated = 0;
    return {
      config,
      ephemeralSessionIDs,
      async callerSelection(callerSessionID, signal, callerAgent) {
        calls.push({ method: 'callerSelection', input: { callerSessionID, callerAgent, signal } });
        const selection = options.selections?.[callerSessionID];
        if (selection instanceof Error) throw selection;
        return selection;
      },
      async modelMetadata(model, signal) {
        calls.push({ method: 'modelMetadata', input: { model, signal } });
        if (options.metadata) return options.metadata(model, signal);
        return model.providerID === 'requested' && model.modelID === 'model'
          ? { limit: { context: 10_000, output: 1_000 }, variants: ['high'] }
          : undefined;
      },
      allocateSessionID: () => `summary-${allocated += 1}`,
      async create(title, selection, signal, id) {
        const input = { title, selection, signal, id };
        calls.push({ method: 'create', input });
        const call = count('create');
        return options.create ? options.create(call, input) : id;
      },
      async generate(sessionID, stage, selection, signal) {
        calls.push({ method: 'generate', input: { sessionID, request: stage.request, system: stage.system, selection, signal } });
        const supplied = await options.generate?.(stage.request, count('generate'), signal);
        if (supplied && typeof supplied === 'object' && 'reply' in supplied) return generatedReply((supplied as Generated).reply);
        const response = supplied ?? ((stage.request as any).kind === 'map'
          ? semanticMap(stage.request)
          : { kind: 'reduce', semantic: semanticReduction((stage.request as any).step_count) });
        return generatedReply({ text: JSON.stringify(response), observed: OBSERVED });
      },
      async remove(sessionID, signal) {
        const input = { sessionID, signal };
        calls.push({ method: 'remove', input });
        const call = count('remove');
        return options.remove ? options.remove(call, input) : true;
      },
    };
  };
  return { source, summarizerHost, calls };
}

type Fixture = ReturnType<typeof fixtureFor>;

const requests = (setup: Fixture) => setup.calls.filter((call) => call.method === 'generate').map((call) => call.input.request);

function toolsFor(
  setup: Fixture,
  ephemeralSessionIDs = new Set<string>(),
  summarizer: TaskTraceSummarizerConfig = { model: 'requested/model', variant: 'high' },
) {
  const handlers = createTraceHandlers(setup.source, setup.summarizerHost(summarizer, ephemeralSessionIDs));
  return {
    hive_task_trace: {
      ...TRACE_TOOL_DEFINITIONS.hive_task_trace,
      execute: (args: any, context: { sessionID: string; abort: AbortSignal }) => handlers.trace(args, { sessionID: context.sessionID, abort: context.abort }),
    },
    hive_task_trace_content: {
      ...TRACE_TOOL_DEFINITIONS.hive_task_trace_content,
      execute: (args: any, context: { sessionID: string; abort: AbortSignal }) => handlers.content(args, { sessionID: context.sessionID, abort: context.abort }),
    },
  };
}

type TraceTools = ReturnType<typeof toolsFor>;

function executeRaw(
  tools: TraceTools,
  name: 'hive_task_trace' | 'hive_task_trace_content',
  args: Record<string, unknown>,
  abort = new AbortController().signal,
  sessionID = 'parent',
) {
  return tools[name].execute(args as never, { sessionID, abort });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

async function settleUntil(predicate: () => boolean): Promise<void> {
  for (let index = 0; index < 100 && !predicate(); index += 1) await Promise.resolve();
  expect(predicate()).toBe(true);
}

function interceptTimers() {
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  const timers: Array<{ callback: () => void; delay: number; active: boolean }> = [];
  globalThis.setTimeout = ((callback: () => void, delay = 0) => {
    const timer = { callback, delay, active: true };
    timers.push(timer);
    return timer as unknown as ReturnType<typeof setTimeout>;
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((timer: ReturnType<typeof setTimeout>) => {
    const captured = timer as unknown as { active?: boolean };
    if (captured) captured.active = false;
  }) as typeof clearTimeout;
  return {
    timers,
    active(delay?: number) {
      return timers.filter((timer) => timer.active && (delay === undefined || timer.delay === delay));
    },
    fire(timer: { callback: () => void; active: boolean; delay?: number }) {
      timer.active = false;
      timer.callback();
    },
    restore() {
      globalThis.setTimeout = originalSetTimeout;
      globalThis.clearTimeout = originalClearTimeout;
    },
  };
}

async function execute(
  tools: TraceTools,
  name: 'hive_task_trace' | 'hive_task_trace_content',
  args: Record<string, unknown>,
  sessionID = 'parent',
) {
  return JSON.parse(await executeRaw(tools, name, args, new AbortController().signal, sessionID));
}

function allKeys(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(allKeys);
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, child]) => [key, ...allKeys(child)]);
}

function realisticTrace() {
  const messages: SourceMessage[] = [];
  messages.push(message('instruction', 'user', [text('Implement every requested invariant.')]));
  for (let index = 1; index <= 57; index += 1) {
    messages.push(message(`assistant-${index}`, 'assistant', [
      reasoning(`private reasoning ${index}`, index),
      text(`progress ${index}`),
      tool(index % 2 ? 'shell' : 'read', 'completed', { input: { index }, output: `output ${index}` }),
      ...(index === 29 ? [retry({ name: 'ProviderError', message: 'middle retry' })] : []),
    ]));
  }
  messages.push(message('tail', 'assistant', [
    text('All requested work succeeded.'),
    patch(['src/final.ts', 'src/shared.ts']),
  ]));
  return messages;
}

// A subagent call records its child; every recorded value must name one valid ID for the call to carry it.
function nativeTask(
  callID: string,
  status: 'streaming' | 'running' | 'completed' | 'error',
  child: unknown[] = [],
  input: Record<string, unknown> = { description: `Task ${callID}`, prompt: 'Do the work.', agent: 'forager-worker' },
) {
  return tool('subagent', status, {
    callID,
    child,
    ...(status === 'streaming' ? {} : { input }),
    ...(status === 'completed' ? { output: 'Child finished.' } : {}),
    ...(status === 'error' ? { error: 'Tool execution aborted' } : {}),
  });
}

// A worker whose foreground tool never recorded a result, followed by a closed later exchange.
function interruptedTrace() {
  return [
    message('instruction', 'user', [text('Implement the fix.')]),
    message('work', 'assistant', [
      text('Running the suite.'),
      tool('shell', 'running', { callID: 'call-suite', input: { command: 'bun test' } }),
    ], { completed: false }),
    message('later', 'user', [text('Status?')]),
    message('later-reply', 'assistant', [text('Still waiting on the suite.')]),
  ];
}

function token(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function decodeToken(value: string): unknown {
  return JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
}

const GUARD = 'a'.repeat(43);
const INVALID_CURSOR_HINT = 'Pass coverage.next_cursor unchanged, or omit cursor to restart from the first page.';
const CURSOR_FORM = /^trace-cursor:v3:(prefix|source):([1-9][0-9]*):([A-Za-z0-9_-]{43})$/;

function taggedCursor(scope: string, seq: number | string, guard = GUARD): string {
  return `trace-cursor:v3:${scope}:${seq}:${guard}`;
}

async function indexPages(tools: TraceTools) {
  const pages: any[] = [];
  const serialized: string[] = [];
  let cursor: string | undefined;
  do {
    const raw = await executeRaw(tools, 'hive_task_trace', { task_id: 'child', ...(cursor ? { cursor } : {}) });
    const page = JSON.parse(raw);
    expect(page.ok).toBe(true);
    pages.push(page);
    serialized.push(raw);
    cursor = page.coverage.next_cursor ?? undefined;
  } while (cursor && pages.length < 50);
  return { pages, serialized, events: pages.flatMap((page) => page.events) };
}

async function readEvent(tools: TraceTools, event: string) {
  return execute(tools, 'hive_task_trace_content', { task_id: 'child', event });
}

async function readField(tools: TraceTools, event: string, field: string, first: any) {
  const chunks: string[] = [first.content];
  let offset = first.next_offset;
  while (offset !== null) {
    const chunk = await execute(tools, 'hive_task_trace_content', { task_id: 'child', event, field, offset });
    expect(chunk).toMatchObject({ ok: true, version: 3, field, offset, bytes: first.bytes, sha256: first.sha256 });
    chunks.push(chunk.content);
    offset = chunk.next_offset;
  }
  return { text: chunks.join(''), chunks };
}

describe('forensic task trace v3 index', () => {
  it('rejects a read whose caller already cancelled, before any source read', async () => {
    const controller = new AbortController();
    controller.abort(new Error('cancel inspection'));
    const setup = fixtureFor([message('work', 'assistant', [text('done')])]);

    await expect(executeRaw(toolsFor(setup), 'hive_task_trace', { task_id: 'child' }, controller.signal)).rejects.toThrow('cancel inspection');
    expect(setup.calls).toEqual([]);
  });

  it('lists every surviving non-reasoning event once in source order across readable bounded pages', async () => {
    const setup = fixtureFor(realisticTrace());
    const tools = toolsFor(setup);
    const { pages, serialized, events } = await indexPages(tools);

    expect(pages.length).toBeGreaterThan(1);
    expect(events.map((event: any) => event.seq)).toEqual(sourceSteps(1, 118));
    for (const [index, page] of pages.entries()) {
      expect(page).toMatchObject({ ok: true, version: 3, task_id: 'child', target: { id: 'child', relationship: 'direct_child' } });
      expect(page.lifecycle).toEqual({ state: 'terminal', terminal: true, reason: 'idle_and_closed', runtime: 'idle' });
      expect(page.source).toMatchObject({
        messages: 59, parts: 175, events: 118, reasoning_parts: 57, structural_parts: 0,
        fidelity: 'surviving_source', compactions: 0, as_of: expect.any(String),
      });
      expect(page.events.length).toBeGreaterThan(1);
      expect(page.render).toEqual({ bytes: Buffer.byteLength(serialized[index]), budget_bytes: 24_576 });
      expect(page.render.bytes).toBeLessThanOrEqual(24_576);
      expect(page.coverage).toMatchObject({ events: 118, from_seq: page.events[0].seq, to_seq: page.events.at(-1).seq, limitations: [] });
      expect(page.context).toEqual({
        assignment: { seq: 1, text: 'Implement every requested invariant.', bytes: 36, ref: events[0].ref },
        final: { seq: 117, text: 'All requested work succeeded.', bytes: 29, provenance: 'child_self_report', untrusted: true, ref: events[116].ref },
      });
      expect(page.reasoning).toMatchObject({ availability: 'plaintext', parts: 57 });
    }
    expect(pages.slice(0, -1).every((page) => page.coverage.complete === false && typeof page.coverage.next_cursor === 'string')).toBe(true);
    expect(pages.at(-1).coverage).toMatchObject({ complete: true, next_cursor: null, to_seq: 118 });

    expect(events[0]).toEqual({ seq: 1, kind: 'text', actor: 'user', text: 'Implement every requested invariant.', bytes: { text: 36 }, ref: expect.any(String) });
    expect(events[2]).toEqual({
      seq: 3, kind: 'tool', actor: 'assistant', tool: 'shell', status: 'completed',
      input: { index: 1 }, output: 'output 1', bytes: { input: 11, output: 8 }, ref: expect.any(String),
    });
    expect(events.find((event: any) => event.kind === 'retry')).toMatchObject({ seq: 60, actor: 'assistant', error: { name: 'ProviderError', message: 'middle retry' } });
    expect(events.at(-1)).toMatchObject({ seq: 118, kind: 'patch', files: ['src/final.ts', 'src/shared.ts'] });

    const allowed = new Set(['seq', 'kind', 'actor', 'identity', 'tool', 'status', 'call_id', 'title', 'synthetic', 'type', 'text', 'input', 'output', 'error', 'files', 'bytes', 'abbreviated', 'ref']);
    expect(events.flatMap((event: any) => Object.keys(event)).filter((key: string) => !allowed.has(key))).toEqual([]);
    const keys = serialized.flatMap((raw) => allKeys(JSON.parse(raw)));
    for (const excluded of ['timeline', 'content_dictionary', 'tool_dictionary', 'tool_rollup', 'r']) expect(keys).not.toContain(excluded);
    const tokens = [...events.map((event: any) => decodeToken(event.ref)), pages[0].coverage.next_cursor];
    expect(JSON.stringify([serialized, tokens])).not.toContain('private reasoning');
    expect(setup.calls.map((call) => call.method)).toEqual(pages.flatMap(() => ['resolveTarget', 'readSource', 'readRuntime']));
  });

  it('shows recorded identifying inputs and head-and-tail excerpts that distinguish repeated command prefixes', async () => {
    const prefix = `cd /workspace/${'nested/'.repeat(40)}project && bun test --timeout 60000 `;
    const alphaInput = { command: `${prefix}src/alpha.test.ts`, description: 'Run suite A', workdir: '/workspace' };
    const betaInput = { command: `${prefix}src/beta.test.ts`, description: 'Run suite B', workdir: '/workspace' };
    const alphaOutput = `${'noise\n'.repeat(400)}alpha: 3 pass 0 fail`;
    const betaError = `${'trace\n'.repeat(400)}beta: 1 fail`;
    const contextWrite = { name: 'parser-notes', content: `# Parser notes\n${'detail '.repeat(100)}` };
    const delegated = { agent: 'forager-worker', description: 'Fix the parser', prompt: `Hive task: 01-parser\n${'context '.repeat(400)}` };
    const source = [
      message('instruction', 'user', [text('Verify both suites.')]),
      message('work', 'assistant', [
        tool('skill', 'completed', { callID: 'call-skill', title: 'Loaded skill: verification', input: { id: 'verification' }, output: 'skill body' }),
        tool('shell', 'completed', { callID: 'call-a', title: 'Run suite A', input: alphaInput, output: alphaOutput }),
        tool('shell', 'error', { callID: 'call-b', title: 'Run suite B', input: betaInput, error: betaError }),
        tool('read', 'completed', { callID: 'call-read', title: 'src/alpha.ts', input: { path: 'src/alpha.ts' }, output: 'export {}' }),
        tool('subagent', 'completed', { callID: 'call-sub', input: delegated, output: 'Child finished.' }),
        tool('hive_context_write', 'completed', { callID: 'call-ctx', input: contextWrite, output: 'written' }),
      ]),
    ];
    const { events } = await indexPages(toolsFor(fixtureFor(source)));
    const [, skill, alpha, beta, read, subagent, named] = events;

    expect(skill).toMatchObject({ tool: 'skill', call_id: 'call-skill', title: 'Loaded skill: verification', input: { id: 'verification' }, output: 'skill body' });
    expect(skill).not.toHaveProperty('abbreviated');
    expect(read).toMatchObject({ tool: 'read', input: { path: 'src/alpha.ts' }, output: 'export {}' });
    for (const [event, suite, input] of [[alpha, 'alpha', alphaInput], [beta, 'beta', betaInput]] as const) {
      expect(event).toMatchObject({ kind: 'tool', tool: 'shell', input: { description: input.description } });
      expect(Object.keys(event.input).sort()).toEqual(['command', 'description']);
      expect(event.input.command.startsWith('cd /workspace/nested/')).toBe(true);
      expect(event.input.command.endsWith(`src/${suite}.test.ts`)).toBe(true);
      expect(event.input.command).toContain(' [...] ');
      expect(event.bytes.input).toBe(Buffer.byteLength(JSON.stringify(input)));
    }
    expect(alpha.input.command).not.toBe(beta.input.command);
    expect(alpha).toMatchObject({ status: 'completed', title: 'Run suite A', abbreviated: ['input', 'output'], bytes: { output: Buffer.byteLength(alphaOutput) } });
    expect(alpha.output.startsWith('noise\n')).toBe(true);
    expect(alpha.output.endsWith('alpha: 3 pass 0 fail')).toBe(true);
    expect(beta).toMatchObject({ status: 'error', title: 'Run suite B', abbreviated: ['input', 'error'] });
    expect(beta.bytes).toEqual({ input: Buffer.byteLength(JSON.stringify(betaInput)), error: Buffer.byteLength(betaError) });
    expect(beta).not.toHaveProperty('output');
    expect(beta.error.endsWith('beta: 1 fail')).toBe(true);
    // An abbreviated subagent call keeps the agent it delegated to.
    expect(subagent).toMatchObject({ tool: 'subagent', input: { agent: 'forager-worker', description: 'Fix the parser' } });
    expect(Object.keys(subagent.input).sort()).toEqual(['agent', 'description']);
    // An abbreviated context write keeps the document name it targeted.
    expect(Buffer.byteLength(JSON.stringify(contextWrite))).toBeGreaterThan(320);
    expect(named).toMatchObject({ tool: 'hive_context_write', input: { name: 'parser-notes' } });
    expect(Object.keys(named.input)).toEqual(['name']);
  });

  it('bounds every page by serialized bytes with forward progress for escaped and Unicode-heavy values and names', async () => {
    const hostile = '"\\\u0000\n🙂\u2028';
    const source = Array.from({ length: 40 }, (_, index) => message(`m${index}`, 'assistant', [
      tool(`${hostile.repeat(2_000)}-${index}`, 'completed', { callID: `call-${hostile.repeat(100)}`, title: hostile.repeat(3_000), input: { command: hostile.repeat(3_000) }, output: hostile.repeat(3_000) }),
      unsupported(`${hostile.repeat(500)}-${index}`),
      text(hostile.repeat(5_000)),
    ]));
    const { pages, serialized, events } = await indexPages(toolsFor(fixtureFor(source)));

    expect(pages.length).toBeGreaterThan(1);
    expect(events.map((event: any) => event.seq)).toEqual(sourceSteps(1, 120));
    for (const [index, page] of pages.entries()) {
      expect(page.events.length).toBeGreaterThan(0);
      expect(page.render.bytes).toBe(Buffer.byteLength(serialized[index]));
      expect(page.render.bytes).toBeLessThanOrEqual(24_576);
    }
    for (const event of events) expect(Buffer.byteLength(JSON.stringify(event))).toBeLessThan(4_096);
    const tools = events.filter((event: any) => event.kind === 'tool');
    expect(tools.every((event: any) => ['tool', 'title', 'call_id', 'input', 'output'].every((key) => event.abbreviated.includes(key)))).toBe(true);
    expect(tools[7].tool.endsWith('-7')).toBe(true);
    expect(events.filter((event: any) => event.kind === 'unsupported').every((event: any) => event.abbreviated.includes('type'))).toBe(true);
    expect(pages[0].coverage.limitations).toEqual(['unsupported_parts']);
    expect(serialized.join('')).not.toContain('\uFFFD');
    expect(serialized.join('')).not.toMatch(/\\ud[89ab]/i);
  });

  it('indexes active, uncertain, and terminal sessions and reads their live actions', async () => {
    const instruction = message('instruction', 'user', [text('Run the suite.')]);
    const running = [
      instruction,
      message('work', 'assistant', [tool('shell', 'running', { callID: 'call-run', input: { command: 'bun test' } })], { completed: false }),
    ];
    const finished = [instruction, message('work', 'assistant', [text('Suite passed.')])];
    const cases: Array<[SourceMessage[], Parameters<typeof fixtureFor>[1], Record<string, unknown>]> = [
      [running, { runtime: 'busy' }, { state: 'active', terminal: false, reason: 'runtime_active', runtime: 'busy', unresolved_tools: { latest_message: 1, earlier_messages: 0 } }],
      [running, { runtime: undefined }, { state: 'uncertain', terminal: false, reason: 'status_unavailable', runtime: 'unavailable', unresolved_tools: { latest_message: 1, earlier_messages: 0 } }],
      [finished, {}, { state: 'terminal', terminal: true, reason: 'idle_and_closed', runtime: 'idle' }],
    ];
    for (const [source, options, lifecycle] of cases) {
      const tools = toolsFor(fixtureFor(source, options));
      const { pages, events } = await indexPages(tools);
      const read = await readEvent(tools, events[1].ref);

      expect(pages[0].lifecycle).toEqual(lifecycle);
      expect(read.ok).toBe(true);
      if (lifecycle.terminal) {
        expect(pages[0].context.final).toMatchObject({ seq: 2, text: 'Suite passed.', provenance: 'child_self_report', untrusted: true });
      } else {
        expect(pages[0].context.final).toBeNull();
        expect(events[1]).toMatchObject({ kind: 'tool', status: 'running', call_id: 'call-run', input: { command: 'bun test' } });
        expect(read.event.fields).toEqual({
          input: { state: 'value', format: 'json', bytes: Buffer.byteLength('{"command":"bun test"}'), value: { command: 'bun test' } },
          output: { state: 'absent' },
          error: { state: 'absent' },
        });
      }
    }
  });

  it('makes compaction, unsupported parts, and missing native identity visible coverage limits', async () => {
    const source = [
      message('summary', 'assistant', [compaction()]),
      message('work', 'assistant', [
        tool('read', 'completed', { callID: 'call-read', input: { path: 'a.ts' }, output: 'export {}' }),
        unsupported('file'),
        unsupported('mystery'),
      ]),
      bareMessage([text('No native identity.')]),
    ];
    const tools = toolsFor(fixtureFor(source));
    const { pages, events } = await indexPages(tools);

    expect(pages[0].source).toMatchObject({ fidelity: 'compacted_surviving_source', compactions: 1, events: 5 });
    expect(pages[0].coverage).toMatchObject({
      complete: true,
      limitations: ['compacted_source', 'unsupported_parts', 'positional_identity'],
    });
    expect(events.map((event: any) => [event.kind, event.type ?? null])).toEqual([
      ['compaction', null], ['tool', null], ['unsupported', 'file'], ['unsupported', 'mystery'], ['text', null],
    ]);
    expect(events[1]).toMatchObject({ tool: 'read', output: 'export {}' });
    expect(events[4]).toMatchObject({ identity: 'positional', text: 'No native identity.' });
    expect(events.slice(0, 4).every((event: any) => event.identity === undefined)).toBe(true);
    expect(pages[0].lifecycle).toMatchObject({ terminal: true });

    const positional = await readEvent(tools, events[4].ref);
    const unsupportedRead = await readEvent(tools, events[2].ref);
    expect(positional.event).toMatchObject({ seq: 5, kind: 'text', identity: 'positional', fields: { text: { state: 'value', value: 'No native identity.' } } });
    expect(positional.event).not.toHaveProperty('message_id');
    expect(unsupportedRead.event).toMatchObject({ seq: 3, kind: 'unsupported', type: 'file', identity: 'native', fields: {} });

    const latestCompaction = await execute(toolsFor(fixtureFor([...source, message('again', 'assistant', [compaction()])])), 'hive_task_trace', { task_id: 'child' });
    expect(latestCompaction.source).toMatchObject({ compactions: 2 });
    expect(latestCompaction.lifecycle).toMatchObject({ terminal: false, reason: 'latest_message_summary_or_compaction' });
  });

  it('reads one tool action with paired input, output, and error and keeps absent distinct from empty', async () => {
    const source = [message('work', 'assistant', [
      tool('shell', 'completed', { callID: 'call-empty', title: 'Quiet command', input: { command: 'true', description: 'Quiet command' }, output: '' }),
      tool('shell', 'error', { callID: 'call-error', input: { command: 'false' }, error: 'exit 1' }),
      tool('shell', 'streaming', { callID: 'call-pending' }),
      text(''),
    ])];
    const tools = toolsFor(fixtureFor(source));
    const { events } = await indexPages(tools);
    const quietInput = { command: 'true', description: 'Quiet command' };

    expect(events[0]).toMatchObject({ output: '', bytes: { input: Buffer.byteLength(JSON.stringify(quietInput)), output: 0 } });
    expect(events[2].bytes).toEqual({});
    for (const key of ['input', 'output', 'error']) expect(events[2]).not.toHaveProperty(key);
    expect(await readEvent(tools, events[0].ref)).toEqual({
      ok: true,
      version: 3,
      task_id: 'child',
      source: { events: 4, as_of: expect.any(String) },
      event: {
        seq: 1, kind: 'tool', actor: 'assistant', identity: 'native',
        message_id: 'work', part_id: 'work-part-0', call_id: 'call-empty',
        tool: 'shell', status: 'completed', title: 'Quiet command',
        fields: {
          input: { state: 'value', format: 'json', bytes: Buffer.byteLength(JSON.stringify(quietInput)), value: quietInput },
          output: { state: 'value', format: 'text', bytes: 0, value: '' },
          error: { state: 'absent' },
        },
      },
    });
    expect((await readEvent(tools, events[1].ref)).event.fields).toEqual({
      input: { state: 'value', format: 'json', bytes: Buffer.byteLength('{"command":"false"}'), value: { command: 'false' } },
      output: { state: 'absent' },
      error: { state: 'value', format: 'text', bytes: 6, value: 'exit 1' },
    });
    expect((await readEvent(tools, events[2].ref)).event).toMatchObject({
      status: 'streaming',
      fields: { input: { state: 'absent' }, output: { state: 'absent' }, error: { state: 'absent' } },
    });
    expect((await readEvent(tools, events[3].ref)).event).toMatchObject({ kind: 'text', fields: { text: { state: 'value', format: 'text', bytes: 0, value: '' } } });
  });

  it('continues oversized fields from exact canonical text across UTF-8 chunk boundaries', async () => {
    const input = { command: `printf '${'🙂'.repeat(3_000)}'`, description: 'Emit emoji', nested: { values: Array.from({ length: 200 }, (_, index) => `v${index}-é`) } };
    const output = `head-${'🙂é\n'.repeat(6_000)}-tail`;
    const setup = fixtureFor([message('work', 'assistant', [tool('shell', 'completed', { callID: 'call-big', input, output })])]);
    const tools = toolsFor(setup);
    const { events } = await indexPages(tools);
    const ref = events[0].ref;
    const read = await readEvent(tools, ref);

    expect(events[0].abbreviated).toEqual(['input', 'output']);
    for (const [field, expected, format] of [['input', JSON.stringify(input), 'json'], ['output', output, 'text']] as const) {
      const first = read.event.fields[field];
      expect(first).toMatchObject({ state: 'chunked', format, bytes: Buffer.byteLength(expected), offset: 0 });
      expect(typeof first.next_offset).toBe('number');
      expect(first.sha256).toBe(createHash('sha256').update(expected).digest('base64url'));
      const { text: joined, chunks } = await readField(tools, ref, field, first);
      expect(joined).toBe(expected);
      expect(chunks.length).toBeGreaterThan(1);
      expect(chunks.every((chunk) => Buffer.byteLength(chunk) <= 8_192 && !chunk.includes('\uFFFD'))).toBe(true);
    }
    expect(await execute(tools, 'hive_task_trace_content', { task_id: 'child', event: ref, field: 'output', offset: 6 })).toEqual({ ok: false, reason: 'invalid_offset' });
    expect(await execute(tools, 'hive_task_trace_content', { task_id: 'child', event: ref, field: 'error' })).toEqual({ ok: false, reason: 'field_absent' });
    const resolves = setup.calls.filter((call) => call.method === 'resolveTarget').length;
    expect(resolves).toBe(setup.calls.filter((call) => call.method === 'readSource').length);
    expect(resolves).toBeGreaterThan(4);
  });

  it('keeps unchanged action reads valid across unrelated appends and rejects a changed selected action', async () => {
    const instruction = message('instruction', 'user', [text('Read and test.')]);
    const done = tool('read', 'completed', { callID: 'call-done', input: { path: 'a.ts' }, output: `alpha-${'a'.repeat(9_000)}` });
    const before = [instruction, message('work', 'assistant', [done, tool('shell', 'running', { callID: 'call-running', input: { command: 'bun test' } })], { completed: false })];
    const after = [
      instruction,
      message('work', 'assistant', [done, tool('shell', 'completed', { callID: 'call-running', input: { command: 'bun test' }, output: '1 pass' })]),
      message('later', 'assistant', [text('Appended progress.')], { completed: false }),
    ];
    const setup = fixtureFor(before, { mutateMessages: (reads) => reads === 1 ? before : after, runtime: 'busy' });
    const tools = toolsFor(setup);
    const { pages, events } = await indexPages(tools);
    const doneRead = await readEvent(tools, events[1].ref);
    const continued = await execute(tools, 'hive_task_trace_content', {
      task_id: 'child', event: events[1].ref, field: 'output', offset: doneRead.event.fields.output.next_offset,
    });

    expect(pages[0].lifecycle.state).toBe('active');
    expect(doneRead).toMatchObject({ ok: true, source: { events: 4 }, event: { seq: 2, call_id: 'call-done', status: 'completed' } });
    expect(doneRead.source.as_of).not.toBe(pages[0].source.as_of);
    expect(continued).toMatchObject({ ok: true, field: 'output', next_offset: null });
    expect(await readEvent(tools, events[2].ref)).toEqual({ ok: false, reason: 'event_changed' });
  });

  it('never attributes a duplicate command to another action after deletion, insertion, replacement, or mutation', async () => {
    const duplicate = (id: string, output = '1 fail') => message(id, 'assistant', [
      tool('shell', 'completed', { callID: `call-${id}`, input: { command: 'bun test' }, output }),
    ]);
    const readWith = (source: SourceMessage[], ref: string) => readEvent(toolsFor(fixtureFor(source)), ref);
    const indexWith = async (source: SourceMessage[]) => (await indexPages(toolsFor(fixtureFor(source)))).pages[0];
    const nativeRefs = (await indexWith([duplicate('first'), duplicate('second')])).events.map((event: any) => event.ref);

    expect(await readWith([duplicate('second')], nativeRefs[0])).toEqual({ ok: false, reason: 'event_not_found' });
    expect(await readWith([duplicate('second')], nativeRefs[1])).toMatchObject({ ok: true, event: { seq: 1, part_id: 'second-part-0', call_id: 'call-second' } });
    expect(await readWith([duplicate('first', '0 fail'), duplicate('second')], nativeRefs[0])).toEqual({ ok: false, reason: 'event_changed' });
    expect(await readWith([duplicate('first', '0 fail'), duplicate('second')], nativeRefs[1])).toMatchObject({ ok: true, event: { seq: 2, part_id: 'second-part-0' } });
    expect(await readWith([duplicate('second'), duplicate('first'), duplicate('third')], nativeRefs[1])).toMatchObject({ ok: true, event: { seq: 1, part_id: 'second-part-0' } });

    // Without native IDs, byte-identical actions cannot be told apart, so none of them gets a ref.
    const shellPart = (output = '1 fail') => tool('shell', 'completed', { input: { command: 'bun test' }, output });
    const bare = (output = '1 fail') => bareMessage([shellPart(output)]);
    const failed = () => bareMessage([], { completed: false, error: { name: 'ProviderError', message: 'overloaded' } });
    for (const ambiguous of [[bare(), bare()], [bareMessage([shellPart(), shellPart()])], [failed(), failed()]]) {
      const page = await indexWith(ambiguous);
      expect(page.events.map((event: any) => event.identity)).toEqual(['ambiguous', 'ambiguous']);
      expect(page.events.some((event: any) => 'ref' in event)).toBe(false);
      expect(page.coverage.limitations).toEqual(['positional_identity']);
    }

    // A positional ref names one event of an unchanged eligible source; any source change fails closed.
    const distinct = [bare('1 fail'), bare('0 fail')];
    const positional = (await indexWith(distinct)).events;
    expect(positional.map((event: any) => event.identity)).toEqual(['positional', 'positional']);
    expect(await readWith(distinct, positional[1].ref)).toMatchObject({ ok: true, event: { seq: 2, identity: 'positional', fields: { output: { value: '0 fail' } } } });
    for (const changed of [
      [bare('0 fail')],
      [bare('0 fail'), bare('1 fail')],
      [bare('1 fail'), bare('0 fail'), bare('1 fail')],
      [bareMessage([text('inserted')]), ...distinct],
      [bare('1 fail'), bare('2 fail')],
    ]) {
      for (const event of positional) expect(await readWith(changed, event.ref)).toEqual({ ok: false, reason: 'source_changed' });
    }

    // Deleting one of two identical actions and appending an identical one leaves the same eligible source;
    // a forged selector for either copy still fails closed instead of choosing one.
    const replaced = [bare(), bare()];
    const [, , , guard] = decodeToken((await indexWith([bare(), bare('0 fail')])).events[0].ref) as unknown[];
    const forged = token([3, 'p', 1, guard, (await indexWith(replaced)).source.as_of]);
    expect(await readWith(replaced, forged)).toEqual({ ok: false, reason: 'identity_unavailable' });
  });

  it.each(['partial', 'duplicated'])('rejects positional reads after recorded %s IDs change with the same fields', async (identity) => {
    const sourceFor = (id: string, partID = 'shared-part') => identity === 'partial'
      ? [message(id, 'assistant', [text('unchanged', { id: undefined })], { completed: false })]
      : ['first', 'second'].map((output) => message(id, 'assistant', [
        tool('shell', 'completed', { id: partID, input: { command: 'bun test' }, output }),
      ]));
    const before = await execute(toolsFor(fixtureFor(sourceFor('old-message'))), 'hive_task_trace', { task_id: 'child' });
    const replacement = sourceFor('new-message');
    const after = await execute(toolsFor(fixtureFor(replacement)), 'hive_task_trace', { task_id: 'child' });

    expect(before.events.every((event: any) => event.identity === 'positional')).toBe(true);
    expect(after.source.as_of).not.toBe(before.source.as_of);
    for (const event of before.events) {
      expect(await readEvent(toolsFor(fixtureFor(replacement)), event.ref)).toEqual({ ok: false, reason: 'source_changed' });
    }
    if (identity === 'partial') {
      const partOnly = (id: string) => [bareMessage([text('unchanged', { id })])];
      const original = await execute(toolsFor(fixtureFor(partOnly('old-part'))), 'hive_task_trace', { task_id: 'child' });
      expect(await readEvent(toolsFor(fixtureFor(partOnly('new-part'))), original.events[0].ref)).toEqual({ ok: false, reason: 'source_changed' });
    } else {
      const unique = await execute(toolsFor(fixtureFor(sourceFor('old-message').slice(0, 1))), 'hive_task_trace', { task_id: 'child' });
      expect(await readEvent(toolsFor(fixtureFor(sourceFor('old-message'))), unique.events[0].ref)).toEqual({ ok: false, reason: 'event_ambiguous' });
      for (const changed of [sourceFor('old-message', 'new-part'), sourceFor('new-message', 'new-part')]) {
        for (const event of before.events) {
          expect(await readEvent(toolsFor(fixtureFor(changed)), event.ref)).toEqual({ ok: false, reason: 'source_changed' });
        }
      }
    }
  });

  it('continues pagination across appends and requires a restart after earlier source changes', async () => {
    const entry = (index: number) => message(`m${index}`, 'assistant', [text(`${index}:${'x'.repeat(300)}`)]);
    const source = Array.from({ length: 150 }, (_, index) => entry(index));
    const first = await execute(toolsFor(fixtureFor(source)), 'hive_task_trace', { task_id: 'child' });
    const cursor = first.coverage.next_cursor;
    const continueWith = (messages: SourceMessage[]) => execute(toolsFor(fixtureFor(messages)), 'hive_task_trace', { task_id: 'child', cursor });

    expect(cursor).toMatch(/^trace-cursor:v3:prefix:/);
    const appendedTools = toolsFor(fixtureFor([...source, entry(150), entry(151)]));
    const pages = [first];
    for (let next = cursor; next;) {
      const page = await execute(appendedTools, 'hive_task_trace', { task_id: 'child', cursor: next });
      pages.push(page);
      next = page.coverage.next_cursor;
    }
    expect(pages[1].coverage.from_seq).toBe(first.coverage.to_seq + 1);
    expect(pages.flatMap((page) => page.events.map((event: any) => event.seq))).toEqual(sourceSteps(1, 152));
    expect(pages.at(-1).coverage).toMatchObject({ complete: true, events: 152 });

    expect((await continueWith(source.map((value, index) => index === 149 ? entry(999) : value))).ok).toBe(true);
    for (const changed of [[entry(999), ...source.slice(1)], source.slice(1), [entry(999), ...source]]) {
      expect(await continueWith(changed)).toEqual({ ok: false, reason: 'cursor_stale' });
    }
  });

  it('continues a cursor over events without native identity only while the whole eligible source is unchanged', async () => {
    const bare = (label = 'same') => bareMessage([text(`${label}:${'x'.repeat(300)}`)]);
    const source = Array.from({ length: 150 }, () => bare());
    const { pages, events } = await indexPages(toolsFor(fixtureFor(source)));
    const cursor = pages[0].coverage.next_cursor;
    const continueWith = (messages: SourceMessage[]) => execute(toolsFor(fixtureFor(messages)), 'hive_task_trace', { task_id: 'child', cursor });

    expect(pages.length).toBeGreaterThan(1);
    expect(cursor).toBe(taggedCursor('source', pages[0].coverage.to_seq, pages[0].source.as_of));
    expect(events.map((event: any) => event.seq)).toEqual(sourceSteps(1, 150));
    expect(events.every((event: any) => event.identity === 'ambiguous')).toBe(true);
    expect(pages.at(-1).coverage).toMatchObject({ complete: true, events: 150 });
    for (const changed of [
      source.slice(1),
      [...source.slice(1), bare('replacement')],
      [...source, bare()],
      [bare('changed'), ...source.slice(1)],
    ]) {
      expect(await continueWith(changed)).toEqual({ ok: false, reason: 'cursor_stale' });
    }

    const partialAt = (id: string, index: number) => message(id, 'assistant', [text(`${index}:${'x'.repeat(300)}`, { id: undefined })], { completed: false });
    const partial = Array.from({ length: 150 }, (_, index) => partialAt(`m${index}`, index));
    const first = await execute(toolsFor(fixtureFor(partial)), 'hive_task_trace', { task_id: 'child' });
    expect(first.coverage.next_cursor).toMatch(/^trace-cursor:v3:source:/);
    const replaced = [partialAt('replacement', 0), ...partial.slice(1)];
    expect(await execute(toolsFor(fixtureFor(replaced)), 'hive_task_trace', { task_id: 'child', cursor: first.coverage.next_cursor })).toEqual({ ok: false, reason: 'cursor_stale' });

    const mixed = [bare('early'), ...Array.from({ length: 149 }, (_, index) => message(`native${index}`, 'assistant', [text(`${index}:${'x'.repeat(300)}`)]))];
    const mixedFirst = await execute(toolsFor(fixtureFor(mixed)), 'hive_task_trace', { task_id: 'child' });
    expect(mixedFirst.events[0].identity).toBe('positional');
    expect((decodeToken(mixedFirst.events.at(-1).ref) as unknown[])[1]).toBe('n');
    expect(mixedFirst.coverage.next_cursor).toMatch(/^trace-cursor:v3:source:/);
    expect(await execute(toolsFor(fixtureFor([...mixed, message('appended', 'assistant', [text('later')])])), 'hive_task_trace', { task_id: 'child', cursor: mixedFirst.coverage.next_cursor })).toEqual({ ok: false, reason: 'cursor_stale' });
  });

  it('keeps reasoning out of events, refs, cursors, and read errors while reporting reasoning metadata', async () => {
    const sentinel = 'REASONING_SENTINEL';
    const source = [
      message('instruction', 'user', [text('Go.')]),
      message('work', 'assistant', [reasoning(`${sentinel} plaintext`, 5), reasoning(), text('visible')]),
      ...Array.from({ length: 120 }, (_, index) => message(`pad${index}`, 'assistant', [text('y'.repeat(300))])),
    ];
    const tools = toolsFor(fixtureFor(source));
    const { pages, serialized, events } = await indexPages(tools);
    const reads = [await readEvent(tools, events[0].ref), await readEvent(tools, events[1].ref)];
    const forged = [
      await readEvent(tools, token([3, 'n', 'work', 'work-part-0', 'a'.repeat(43)])),
      await readEvent(tools, token([3, 'p', 2, 'a'.repeat(43), 'a'.repeat(43)])),
    ];
    const tokens = [
      ...events.map((event: any) => decodeToken(event.ref)),
      ...pages.flatMap((page) => page.coverage.next_cursor ? [page.coverage.next_cursor] : []),
    ];

    expect(pages.length).toBeGreaterThan(1);
    expect(events[1]).toMatchObject({ seq: 2, actor: 'assistant', text: 'visible' });
    expect(forged).toEqual([{ ok: false, reason: 'event_not_found' }, { ok: false, reason: 'source_changed' }]);
    expect(pages[0].reasoning).toMatchObject({ availability: 'mixed', parts: 2, opaque_parts: 1 });
    expect(pages[0].source.reasoning_parts).toBe(2);
    expect(JSON.stringify([serialized, reads, tokens, forged])).not.toContain(sentinel);
  });

  it('reauthorizes and applies one runtime-visible target policy to index pages, event reads, and field chunks', async () => {
    const large = 'x'.repeat(9_000);
    for (const [parentID, relationship] of [
      ['parent', 'direct_child'],
      ['other-parent', 'other_session'],
      [null, 'other_session'],
    ] as const) {
      const setup = fixtureFor([message('m1', 'assistant', [text(large)])], { parentID });
      const tools = toolsFor(setup);
      const { pages, events } = await indexPages(tools);
      const read = await readEvent(tools, events[0].ref);
      const { text: joined } = await readField(tools, events[0].ref, 'text', read.event.fields.text);

      expect(pages[0].target).toEqual({ id: 'child', relationship });
      expect(joined).toBe(large);
      expect(setup.calls.filter((call) => call.method === 'resolveTarget')).toHaveLength(3);
      expect(setup.calls.filter((call) => call.method === 'readSource')).toHaveLength(3);
    }
  });

  it('returns opaque unavailability for unresolved targets before source or status reads', async () => {
    const locator = token([2, 0, 0, 1, 1, 'a'.repeat(43)]);
    const cursor = taggedCursor('prefix', 1);
    const event = token([3, 'n', 'm1', 'p1', 'a'.repeat(43)]);
    const setup = fixtureFor([], { sessions: { child: undefined } });
    const tools = toolsFor(setup);
    for (const [name, args] of [
      ['hive_task_trace', {}],
      ['hive_task_trace', { cursor }],
      ['hive_task_trace', { recovery: true }],
      ['hive_task_trace_content', { content_id: locator }],
      ['hive_task_trace_content', { event }],
      ['hive_task_trace_content', { event, field: 'text', offset: 0 }],
    ] as const) {
      expect(await execute(tools, name, { task_id: 'child', ...args })).toEqual({ ok: false, reason: 'unavailable_or_unauthorized' });
    }
    expect(setup.calls.map((call) => call.method)).toEqual(Array(6).fill('resolveTarget'));
  });

  it('reports a source read that fails after authorization as source_unavailable with a bounded cause', async () => {
    const locator = token([2, 0, 0, 1, 1, 'a'.repeat(43)]);
    const event = token([3, 'n', 'm1', 'p1', 'a'.repeat(43)]);
    for (const sourceRead of ['read_failed', 'malformed', 'torn', 'page_limit'] as const) {
      const tools = toolsFor(fixtureFor([], { sourceFailure: sourceRead }));
      for (const [name, args] of [
        ['hive_task_trace', {}],
        ['hive_task_trace', { recovery: true }],
        ['hive_task_trace_content', { content_id: locator }],
        ['hive_task_trace_content', { event }],
        ['hive_task_trace_content', { event, field: 'text', offset: 0 }],
      ] as const) {
        expect(await execute(tools, name, { task_id: 'child', ...args })).toEqual({ ok: false, reason: 'source_unavailable', source_read: sourceRead });
      }
    }
  });

  it('rejects invalid or mixed selectors and cursors before authorization', async () => {
    const setup = fixtureFor([message('m1', 'assistant', [
      text('visible'),
      tool('shell', 'completed', { input: { command: 'true' }, output: '' }),
    ])]);
    const tools = toolsFor(setup);
    const [textRef, toolRef] = (await indexPages(tools)).events.map((event: any) => event.ref);
    const locator = token([2, 0, 0, 1, 7, 'a'.repeat(43)]);
    const cursor = taggedCursor('prefix', 1);
    const before = setup.calls.length;

    for (const args of [{}, { content_id: locator, event: textRef }, { field: 'text' }, { content_id: locator, field: 'text' }, { event: textRef, offset: 0 }]) {
      expect(await execute(tools, 'hive_task_trace_content', { task_id: 'child', ...args })).toEqual({ ok: false, reason: 'invalid_selector' });
    }
    expect(await readEvent(tools, 'not-a-ref')).toEqual({ ok: false, reason: 'invalid_event' });
    expect(await execute(tools, 'hive_task_trace_content', { task_id: 'child', event: textRef, field: 'bogus' })).toEqual({ ok: false, reason: 'invalid_field' });
    expect(await execute(tools, 'hive_task_trace', { task_id: 'child', cursor: 'not-a-cursor' })).toEqual({ ok: false, reason: 'invalid_cursor', hint: INVALID_CURSOR_HINT });
    expect(await execute(tools, 'hive_task_trace', { task_id: 'child', cursor, recovery: true })).toEqual({ ok: false, reason: 'invalid_selector' });
    expect(setup.calls.length).toBe(before);

    expect(await execute(tools, 'hive_task_trace', { task_id: 'child', cursor })).toEqual({ ok: false, reason: 'cursor_stale' });
    expect(await execute(tools, 'hive_task_trace_content', { task_id: 'child', event: textRef, field: 'output' })).toEqual({ ok: false, reason: 'invalid_field' });
    expect(await execute(tools, 'hive_task_trace_content', { task_id: 'child', event: toolRef, field: 'error' })).toEqual({ ok: false, reason: 'field_absent' });
    expect(await execute(tools, 'hive_task_trace_content', { task_id: 'child', event: toolRef, field: 'output' })).toMatchObject({
      ok: true, field: 'output', format: 'text', content: '', offset: 0, next_offset: null, bytes: 0,
    });
  });

  it('issues readable tagged cursors that carry the complete guard and pass back unchanged', async () => {
    const issue = async () => indexPages(toolsFor(fixtureFor(realisticTrace())));
    const { pages, events } = await issue();
    const cursors = pages.slice(0, -1).map((page) => page.coverage.next_cursor as string);

    expect(cursors.length).toBeGreaterThan(0);
    for (const [index, cursor] of cursors.entries()) {
      const [, scope, seq, guard] = CURSOR_FORM.exec(cursor)!;
      expect(scope).toBe('prefix');
      expect(Number(seq)).toBe(pages[index].coverage.to_seq);
      expect(pages[index + 1].coverage.from_seq).toBe(Number(seq) + 1);
      expect(guard).toHaveLength(43);
      // The page budget reserves 160 bytes for the cursor.
      expect(cursor.length).toBeLessThan(160);
    }
    expect(events.map((event: any) => event.seq)).toEqual(sourceSteps(1, 118));
    expect((await issue()).pages.map((page) => page.coverage.next_cursor)).toEqual(pages.map((page) => page.coverage.next_cursor));
  });

  it('rejects every cursor outside the canonical tagged and legacy forms before authorization', async () => {
    const setup = fixtureFor(realisticTrace());
    const tools = toolsFor(setup);
    const [firstEvent] = (await indexPages(tools)).events;
    const before = setup.calls.length;
    const valid = taggedCursor('prefix', 27);
    const rejected = [
      '', ' ', 'not-a-cursor', 'x'.repeat(5_000),
      // Historical model transcription: five elements, as base64url and as raw JSON.
      token([3, 'n', 'c', 27, GUARD]), JSON.stringify([3, 'n', 'c', 27, GUARD]), JSON.stringify([3, 'c', 27, GUARD]),
      token([3, 'c', '27', GUARD]), token([3, 'c', 0, GUARD]), token([3, 'x', 27, GUARD]), token([3, 'c', 27, GUARD.slice(1)]),
      Buffer.from(JSON.stringify([3, 'c', 27, GUARD], null, 1)).toString('base64url'),
      // Other token families.
      firstEvent.ref, token([2, 0, 0, 1, 7, GUARD]),
      // Tag, version, and scope are exact.
      valid.replace('trace-cursor', 'Trace-Cursor'), valid.replace('trace-cursor', 'TRACE-CURSOR'),
      valid.replace(':v3:', ':V3:'), valid.replace(':v3:', ':v2:'), valid.replace(':v3:', ':v4:'),
      valid.replace(':prefix:', ':Prefix:'), valid.replace(':prefix:', ':chain:'), valid.replace(':prefix:', '::'),
      // No whitespace, other separators, wrappers, or extra fields.
      ` ${valid}`, `${valid} `, `${valid}\n`, `${valid}\t`, valid.replace(':27:', ': 27:'), valid.replace(':27:', ':27 :'),
      valid.replace(/:/g, ';'), valid.replace(/:/g, '/'), valid.replace(/:/g, '-'),
      `<${valid}>`, `"${valid}"`, `${valid}.`, `${valid}:extra`, `${valid}:`, `${valid}:${GUARD}`, taggedCursor('prefix', 27).slice(0, -44),
      // after_seq is a canonical positive decimal safe integer.
      ...['', '0', '01', '007', '+27', '-27', '27.0', '27e0', '0x1b', '٢٧', '9007199254740992', '9007199254740993', '10000000000000000', '1'.repeat(30)]
        .map((seq) => taggedCursor('prefix', seq)),
      // The guard is exactly 43 base64url characters.
      ...[GUARD.slice(1), `${GUARD}a`, `${GUARD}=`, `${GUARD.slice(1)}+`, `${GUARD.slice(1)}/`, `${GUARD.slice(1)}é`, `${GUARD.slice(1)} `, '']
        .map((guard) => taggedCursor('source', 27, guard)),
    ];

    for (const cursor of rejected) {
      expect(await execute(tools, 'hive_task_trace', { task_id: 'child', cursor }), JSON.stringify(cursor)).toEqual({ ok: false, reason: 'invalid_cursor', hint: INVALID_CURSOR_HINT });
    }
    expect(setup.calls.length).toBe(before);
  });

  it('accepts the canonical syntax at its bounds and reports a wrong guard or position as stale', async () => {
    const native = Array.from({ length: 150 }, (_, index) => message(`m${index}`, 'assistant', [text(`${index}:${'x'.repeat(300)}`)]));
    const bare = Array.from({ length: 150 }, () => bareMessage([text(`same:${'x'.repeat(300)}`)]));
    const run = (messages: SourceMessage[], cursor: string) => execute(toolsFor(fixtureFor(messages)), 'hive_task_trace', { task_id: 'child', cursor });
    const stale = { ok: false, reason: 'cursor_stale' };
    const hyphenUnderscore = `${'-_'.repeat(21)}a`;

    for (const messages of [native, bare]) {
      const { coverage: { next_cursor: issued } } = await execute(toolsFor(fixtureFor(messages)), 'hive_task_trace', { task_id: 'child' });
      const [, scope, seq, guard] = CURSOR_FORM.exec(issued)!;
      const other = scope === 'prefix' ? 'source' : 'prefix';

      expect((await run(messages, issued)).ok).toBe(true);
      expect(await run(messages, taggedCursor(scope, seq, GUARD))).toEqual(stale);
      expect(await run(messages, taggedCursor(scope, seq, hyphenUnderscore))).toEqual(stale);
      expect(await run(messages, taggedCursor(other, seq, guard))).toEqual(stale);
      // A prefix guard binds its position; a source guard covers the whole eligible source.
      if (scope === 'prefix') expect(await run(messages, taggedCursor(scope, Number(seq) + 1, guard))).toEqual(stale);
      expect(await run(messages, taggedCursor(scope, 151, guard))).toEqual(stale);
      expect(await run(messages, taggedCursor(scope, Number.MAX_SAFE_INTEGER, guard))).toEqual(stale);
    }
  });

  it('still continues cursors issued in the legacy base64url form, with the same guard semantics', async () => {
    const legacyFor = (cursor: string, guard?: string) => {
      const [, scope, seq, issued] = CURSOR_FORM.exec(cursor)!;
      return token([3, scope === 'prefix' ? 'c' : 's', Number(seq), guard ?? issued]);
    };
    const nativeAt = (index: number) => message(`m${index}`, 'assistant', [text(`${index}:${'x'.repeat(300)}`)]);
    const native = Array.from({ length: 150 }, (_, index) => nativeAt(index));
    const bare = Array.from({ length: 150 }, () => bareMessage([text(`same:${'x'.repeat(300)}`)]));
    const page = (messages: SourceMessage[], cursor: string) => execute(toolsFor(fixtureFor(messages)), 'hive_task_trace', { task_id: 'child', cursor });

    for (const [messages, appended] of [[native, nativeAt(150)], [bare, bareMessage([text('later')])]] as const) {
      const first = await execute(toolsFor(fixtureFor(messages)), 'hive_task_trace', { task_id: 'child' });
      const tagged = first.coverage.next_cursor as string;
      const legacy = legacyFor(tagged);

      expect(legacy).not.toBe(tagged);
      expect(await page(messages, legacy)).toEqual(await page(messages, tagged));
      expect((await page(messages, legacy)).coverage.from_seq).toBe(first.coverage.to_seq + 1);
      expect(await page(messages, legacyFor(tagged, GUARD))).toEqual({ ok: false, reason: 'cursor_stale' });
      // A prefix cursor tolerates appends; a source cursor does not.
      expect(await page([...messages, appended], legacy)).toEqual(
        tagged.includes(':prefix:') ? await page([...messages, appended], tagged) : { ok: false, reason: 'cursor_stale' },
      );
    }
  });

  it('projects a confirmed child_session_id for subagent calls from their recorded child only', async () => {
    const source = [message('dispatch', 'assistant', [
      nativeTask('call-running', 'running', ['ses_running']),
      nativeTask('call-error', 'error', ['ses_error']),
      nativeTask('call-done', 'completed', ['ses_done']),
      nativeTask('call-streaming', 'streaming'),
      tool('shell', 'completed', { callID: 'call-shell', input: { command: 'true' }, output: '' }),
    ], { completed: false })];
    const setup = fixtureFor(source, {
      sessions: Object.fromEntries(['ses_running', 'ses_error', 'ses_done'].map((id) => [id, { parentID: 'child', directory: '/repo' }])),
    });
    const tools = toolsFor(setup);
    const { serialized, events } = await indexPages(tools);

    expect(events.map((event: any) => [event.call_id, event.child_session_id ?? null])).toEqual([
      ['call-running', 'ses_running'], ['call-error', 'ses_error'], ['call-done', 'ses_done'], ['call-streaming', null], ['call-shell', null],
    ]);
    expect(setup.calls.filter((call) => call.method === 'isDirectChild').map((call) => [call.input.childID, call.input.parentID]).sort())
      .toEqual([['ses_done', 'child'], ['ses_error', 'child'], ['ses_running', 'child']]);
    const detail = await readEvent(tools, events[0].ref);
    expect(detail.event).toMatchObject({ call_id: 'call-running', status: 'running', child_session_id: 'ses_running' });
    const keys = [...serialized.flatMap((raw) => allKeys(JSON.parse(raw))), ...allKeys(detail)];
    expect(keys).not.toContain('child_session_record');
  });

  it('fails closed for unconfirmed, invalid, and conflicting recorded child identities', async () => {
    const source = [message('dispatch', 'assistant', [
      nativeTask('call-good', 'running', ['ses_good']),
      nativeTask('call-foreign', 'running', ['ses_foreign']),
      nativeTask('call-missing', 'running', ['ses_missing']),
      nativeTask('call-spaced', 'running', ['ses spaced']),
      nativeTask('call-number', 'running', [42]),
      nativeTask('call-long', 'running', [`ses_${'x'.repeat(300)}`]),
      nativeTask('call-conflict', 'running', ['ses_state', 'ses_part']),
      nativeTask('call-half-invalid', 'running', ['ses_valid_half', '']),
    ], { completed: false })];
    const setup = fixtureFor(source, {
      sessions: {
        ses_good: { parentID: 'child', directory: '/repo' },
        ses_foreign: { parentID: 'another-parent', directory: '/repo' },
        ses_missing: undefined,
        ses_state: { parentID: 'child', directory: '/repo' },
        ses_valid_half: { parentID: 'child', directory: '/repo' },
      },
    });
    const { events } = await indexPages(toolsFor(setup));

    expect(events.filter((event: any) => event.child_session_id).map((event: any) => event.child_session_id)).toEqual(['ses_good']);
    expect(setup.calls.filter((call) => call.method === 'isDirectChild').map((call) => call.input.childID).sort())
      .toEqual(['ses_foreign', 'ses_good', 'ses_missing']);
  });

  it('reauthorizes child disclosure on every read and guards the recorded child identity', async () => {
    const recorded = (child: unknown[]) => [message('dispatch', 'assistant', [nativeTask('call-a', 'running', child)], { completed: false })];
    const setup = fixtureFor(recorded(['ses_a']), {
      sessions: { ses_a: (reads: number) => ({ parentID: reads === 1 ? 'child' : 'elsewhere', directory: '/repo' }) },
    });
    const tools = toolsFor(setup);
    const first = (await indexPages(tools)).events[0];
    const detail = await readEvent(tools, first.ref);
    const second = (await indexPages(tools)).events[0];

    expect(first.child_session_id).toBe('ses_a');
    expect(detail.ok).toBe(true);
    expect(detail.event).not.toHaveProperty('child_session_id');
    expect(second).not.toHaveProperty('child_session_id');
    expect(setup.calls.filter((call) => call.method === 'isDirectChild' && call.input.childID === 'ses_a')).toHaveLength(3);

    for (const changed of [recorded(['ses_b']), recorded(['ses_a', 'ses_b']), recorded([])]) {
      expect(await readEvent(toolsFor(fixtureFor(changed)), first.ref)).toEqual({ ok: false, reason: 'event_changed' });
    }
  });

  it('checks each distinct child candidate once and only for displayed rows', async () => {
    const parts = Array.from({ length: 300 }, (_, index) => nativeTask(`call-${index}`, 'completed', [`ses_c${Math.floor(index / 2)}`]));
    const setup = fixtureFor([message('dispatch', 'assistant', parts)], {
      sessions: Object.fromEntries(Array.from({ length: 150 }, (_, index) => [`ses_c${index}`, { parentID: 'child', directory: '/repo' }])),
    });
    const raw = await executeRaw(toolsFor(setup), 'hive_task_trace', { task_id: 'child' });
    const page = JSON.parse(raw);
    const shown = page.events.map((event: any) => event.child_session_id);
    const checks = setup.calls.filter((call) => call.method === 'isDirectChild');

    expect(page.coverage.complete).toBe(false);
    expect(shown.every((id: unknown) => typeof id === 'string')).toBe(true);
    expect(checks.map((call) => call.input.childID).sort()).toEqual([...new Set<string>(shown)].sort());
    expect(checks.length).toBeLessThan(150);
    expect(Buffer.byteLength(raw)).toBe(page.render.bytes);
    expect(page.render.bytes).toBeLessThanOrEqual(24_576);
  });

  it('reads the runtime of a placed target and never treats a missing placement as idle', async () => {
    const source = [message('m1', 'assistant', [text('Working in a worktree.')])];
    const placed = (await indexPages(toolsFor(fixtureFor(source, { directory: '/worktree', runtime: 'busy' })))).pages[0];
    expect(placed.lifecycle).toEqual({ state: 'active', terminal: false, reason: 'runtime_active', runtime: 'busy' });

    for (const directory of [undefined, '', 'relative/worktree', 42]) {
      const setup = fixtureFor(source, { directory });
      const tools = toolsFor(setup);
      const page = (await indexPages(tools)).pages[0];
      const recovered = await execute(tools, 'hive_task_trace', { task_id: 'child', recovery: true });

      expect(page.lifecycle).toEqual({ state: 'uncertain', terminal: false, reason: 'placement_unavailable', runtime: 'unavailable' });
      expect(page.context.final).toBeNull();
      expect(recovered.recovery).toMatchObject({ status: 'unavailable', scope: null, failures: [{ stage: 'eligibility', reasons: ['placement_unavailable'] }] });
      expect(setup.calls.filter((call) => call.method === 'create')).toHaveLength(0);
    }
  });

  it('keeps an idle runtime with historical open tool records non-terminal and counts them', async () => {
    const page = (await indexPages(toolsFor(fixtureFor(interruptedTrace())))).pages[0];

    expect(page.lifecycle).toEqual({
      state: 'uncertain',
      terminal: false,
      reason: 'tool_pending_or_running',
      runtime: 'idle',
      unresolved_tools: { latest_message: 0, earlier_messages: 1 },
    });
    expect(page.context.final).toBeNull();
  });
});

describe('task trace semantic recovery', () => {
  async function recoverWithRequests(source: SourceMessage[]) {
    const setup = fixtureFor(source);
    const result = await execute(toolsFor(setup), 'hive_task_trace', { task_id: 'child', recovery: true });
    return { result, fragments: requests(setup).filter((request) => request.kind === 'map').flatMap((request) => request.fragments) };
  }

  it('closes user input steps without relaxing the latest-assistant guard', async () => {
    const instruction = (id: string) => message(id, 'user', [text('Implement the fix.')]);
    const { result, fragments } = await recoverWithRequests([instruction('instruction'), message('reply', 'assistant', [text('Fixed.')])]);

    expect(result.lifecycle.reason).toBe('idle_and_closed');
    expect(JSON.parse(fragments.find((fragment: any) => fragment.step === 1).source.observed)).toMatchObject({ actor: 'user', state: 'closed' });
    const awaiting = await execute(toolsFor(fixtureFor([message('reply', 'assistant', [text('Fixed.')]), instruction('steer')])), 'hive_task_trace', { task_id: 'child' });
    expect(awaiting.lifecycle).toMatchObject({ terminal: false, reason: 'latest_message_not_assistant' });
  });

  it('places an assistant message error after the work it ended, on the message\'s step, as the index orders it', async () => {
    const apiError = { name: 'APIError', data: { message: 'rate limited' } };
    const source = [
      message('instruction', 'user', [text('Run the suite.')]),
      message('work', 'assistant', [
        text('Running the suite.'),
        tool('shell', 'error', { callID: 'call-suite', input: { command: 'bun test' }, error: 'exit 1' }),
      ], { error: apiError }),
      message('failed', 'assistant', [], { error: apiError }),
    ];
    const { result } = await recoverWithRequests(source);
    const { events } = await indexPages(toolsFor(fixtureFor(source)));

    expect(result.source.steps).toBe(3);
    expect(result.errors.map((entry: any) => [entry.kind, entry.step])).toEqual([['tool', 2], ['assistant', 2], ['assistant', 3]]);
    expect(events.map((event: any) => event.kind)).toEqual(['text', 'text', 'tool', 'assistant_error', 'assistant_error']);
  });

  it('takes the task instruction and assignment from user-authored text, not host-generated synthetic text', async () => {
    const source = [
      message('instruction', 'user', [
        text('Called the Read tool with the following input: {"path":"a.ts"}', { synthetic: true }),
        text('Fix a.ts.'),
        text('<file>a.ts contents</file>', { synthetic: true }),
      ]),
      message('work', 'assistant', [text('Fixed a.ts.')]),
      message('continue', 'user', [text('Continue if you have next steps.', { synthetic: true })]),
      message('final', 'assistant', [text('Nothing left.')]),
    ];
    const { result } = await recoverWithRequests(source);
    const page = await execute(toolsFor(fixtureFor(source)), 'hive_task_trace', { task_id: 'child' });
    expect(result.task_instruction).toEqual({ step: 1, text: 'Fix a.ts.' });
    expect(page.context.assignment).toMatchObject({ seq: 2, text: 'Fix a.ts.' });
    expect(page.context.assignment).not.toHaveProperty('synthetic');

    // With only synthetic user text recorded, it is still shown, marked as host-generated.
    const syntheticOnly = [source[2], source[3]];
    const fallback = await recoverWithRequests(syntheticOnly);
    const fallbackPage = await execute(toolsFor(fixtureFor(syntheticOnly)), 'hive_task_trace', { task_id: 'child' });
    expect(fallback.result.task_instruction).toEqual({ step: 1, text: 'Continue if you have next steps.', synthetic: true });
    expect(fallbackPage.context.assignment).toMatchObject({ seq: 1, text: 'Continue if you have next steps.', synthetic: true });
  });

  it('returns semantic recovery unavailable for an active or unknown runtime without model sessions', async () => {
    const source = realisticTrace();
    for (const [runtime, reason] of [['busy', 'runtime_active'], ['retry', 'runtime_active'], [undefined, 'status_unavailable']] as const) {
      const setup = fixtureFor(source, { runtime });
      const result = await execute(toolsFor(setup), 'hive_task_trace', { task_id: 'child', recovery: true });
      expect(result).toMatchObject({ ok: true, version: 2, task_id: 'child' });
      expect(result.source).toMatchObject({ steps: 59, fidelity: 'surviving_source', compactions: 0 });
      expect(result.recovery).toEqual({
        status: 'unavailable',
        scope: null,
        failures: [{ stage: 'eligibility', reasons: [reason] }],
        model: { requested: { model: 'requested/model', variant: 'high', source: 'configured' } },
        cards_source: null,
        phases_source: null,
      });
      expect(result.semantic).toBeNull();
      expect(result).not.toHaveProperty('timeline');
      expect(result).not.toHaveProperty('content_dictionary');
      expect(setup.calls.filter((call) => call.method === 'create')).toHaveLength(0);
      expect(setup.calls.filter((call) => call.method === 'readSource')).toHaveLength(1);
      expect(setup.calls.filter((call) => call.method === 'readRuntime')).toHaveLength(1);
    }
  });

  it('recovers a finished direct child with an idle runtime', async () => {
    const source = [message('finished', 'assistant', [text('Finished direct-child work.')])];
    const setup = fixtureFor(source);
    const result = await execute(toolsFor(setup), 'hive_task_trace', { task_id: 'child', recovery: true });

    expect(result.lifecycle).toEqual({ state: 'terminal', terminal: true, reason: 'idle_and_closed', runtime: 'idle' });
    expect(result.recovery).toMatchObject({ status: 'complete', scope: 'closed_turn' });
    expect(result.semantic).not.toBeNull();
    expect(result.final_response).toEqual({
      step: 1,
      text: 'Finished direct-child work.',
      provenance: 'child_self_report',
      untrusted: true,
    });
    expect(setup.calls.filter((call) => call.method === 'create').length).toBeGreaterThan(0);
  });

  it('returns an inspect-only evidence snapshot when an idle runtime leaves tool or message records open', async () => {
    const openMessage = [
      message('instruction', 'user', [text('Implement the fix.')]),
      message('work', 'assistant', [text('Editing the parser.')], { completed: false }),
    ];
    for (const [source, reason] of [
      [interruptedTrace(), 'tool_pending_or_running'],
      [openMessage, 'latest_assistant_open'],
    ] as const) {
      const setup = fixtureFor([...source], {
        generate: (request) => request.kind === 'reduce'
          ? {
              kind: 'reduce',
              semantic: semanticReduction(request.step_count, {
                completed: [],
                unfinished: [{ claim: 'Finish the fix.', source_steps: [request.step_count] }],
                safest_next_action: { action: 'launch_fresh_task', context: 'Resume the fix.', source_steps: [request.step_count] },
              }),
            }
          : undefined,
      });
      const result = await execute(toolsFor(setup), 'hive_task_trace', { task_id: 'child', recovery: true });

      expect(result.lifecycle).toMatchObject({ state: 'uncertain', terminal: false, reason, runtime: 'idle' });
      expect(result.recovery).toMatchObject({ status: 'complete', scope: 'evidence_only', failures: [] });
      expect(result.final_response).toBeNull();
      expect(result.semantic.untrusted).toBe(true);
      expect(result.semantic.unfinished).toEqual([{ claim: 'Finish the fix.', source_steps: [expect.any(Number)] }]);
      expect(result.semantic.safest_next_action).toMatchObject({ action: 'inspect', context: null });
      for (const call of setup.calls.filter((entry) => ['generate', 'remove'].includes(entry.method))) {
        expect(call.input.sessionID).not.toBe('child');
      }
    }
  });

  it('refuses recovery for active, unknown, self, empty, and other non-evidence lifecycles without model sessions', async () => {
    const cases: Array<[SourceMessage[], Parameters<typeof fixtureFor>[1], string, string?]> = [
      [interruptedTrace(), { runtime: 'busy' }, 'runtime_active'],
      [interruptedTrace(), { runtime: 'retry' }, 'runtime_active'],
      [interruptedTrace(), { runtime: undefined }, 'status_unavailable'],
      [interruptedTrace(), {}, 'self_recovery_not_allowed', 'child'],
      [[], {}, 'empty_trace'],
      [[message('instruction', 'user', [text('Start.')])], {}, 'latest_message_not_assistant'],
    ];
    for (const [source, options, reason, caller] of cases) {
      const setup = fixtureFor(source, options);
      const result = JSON.parse(await executeRaw(toolsFor(setup), 'hive_task_trace', { task_id: 'child', recovery: true }, undefined, caller));

      expect(result.recovery).toMatchObject({ status: 'unavailable', scope: null, failures: [{ stage: 'eligibility', reasons: [reason] }] });
      expect(result.semantic).toBeNull();
      expect(result.lifecycle.terminal).toBe(false);
      expect(setup.calls.filter((call) => call.method === 'create')).toHaveLength(0);
    }
  });

  it('invalidates an evidence-only snapshot when authorization, parent, placement, status, or source changes during summary', async () => {
    const source = interruptedTrace();
    const target = (change: SessionRecord | undefined) => (reads: number) => (
      reads === 1 ? { parentID: 'parent', directory: '/repo' } : change
    );
    // Both reads are other_session for the caller, so only the exact parent comparison can see the move.
    const reparented = (first: string | undefined, second: string) => (reads: number) => (
      { directory: '/repo', ...(reads === 1 ? (first === undefined ? {} : { parentID: first }) : { parentID: second }) }
    );
    const cases: Array<[Parameters<typeof fixtureFor>[1], string]> = [
      [{ sessions: { child: target(undefined) } }, 'target_unavailable_after_recovery'],
      [{ sessions: { child: target({ parentID: 'elsewhere', directory: '/repo' }) } }, 'target_changed_after_recovery'],
      [{ sessions: { child: reparented('foreign-a', 'foreign-b') } }, 'target_changed_after_recovery'],
      [{ sessions: { child: reparented(undefined, 'foreign-a') } }, 'target_changed_after_recovery'],
      [{ sessions: { child: target({ parentID: 'parent', directory: '/moved' }) } }, 'target_changed_after_recovery'],
      [{ sessions: { child: target({ parentID: 'parent' }) } }, 'target_changed_after_recovery'],
      [{ runtime: (reads: number) => (reads === 1 ? 'idle' : 'busy') }, 'runtime_active_after_recovery'],
      [{ runtime: (reads: number) => (reads === 1 ? 'idle' : undefined) }, 'status_unavailable_after_recovery'],
      [{ mutateMessages: (reads: number) => (reads === 1 ? source : [...source, message('newer', 'assistant', [text('Suite output arrived.')])]) }, 'source_changed_after_recovery'],
    ];
    for (const [options, reason] of cases) {
      const setup = fixtureFor(source, options);
      const result = await execute(toolsFor(setup), 'hive_task_trace', { task_id: 'child', recovery: true });

      expect(result.recovery).toMatchObject({ status: 'unavailable', scope: null, failures: [{ stage: 'freshness', reasons: [reason] }] });
      expect(result.semantic).toBeNull();
      expect(result.final_response).toBeNull();
      expect(setup.calls.filter((call) => call.method === 'create').length).toBeGreaterThan(0);
    }
  });

  it('maps all 59 source steps into meaningful coverage-gated phases and returns only the semantic projection', async () => {
    const source = realisticTrace();
    const forensic = await executeRaw(toolsFor(fixtureFor(source)), 'hive_task_trace', { task_id: 'child', recovery: false });
    const setup = fixtureFor(source, { metadata: () => ({ limit: { context: 50_000, output: 1_000 }, variants: ['high'] }) });
    const serialized = await executeRaw(toolsFor(setup), 'hive_task_trace', { task_id: 'child', recovery: true });
    const result = JSON.parse(serialized);
    const sent = requests(setup);
    const mapRequests = sent.filter((request) => request.kind === 'map');
    const reduceRequests = sent.filter((request) => request.kind === 'reduce');
    const mapped = new Set(mapRequests.flatMap((request) => request.fragments.map((fragment: any) => fragment.step)));
    const ranges = result.semantic.phases.map((phase: any) => phase.range);

    expect(mapped).toEqual(new Set(sourceSteps(1, 59)));
    expect(reduceRequests).toHaveLength(1);
    expect(reduceRequests[0].cards.map((card: any) => card.step)).toEqual(sourceSteps(1, 59));
    expect(reduceRequests[0].cards.every((card: any) => card.provenance === 'summarizer_interpretation' && card.untrusted === true)).toBe(true);
    expect(result.source).toEqual({ steps: 59, fidelity: 'surviving_source', compactions: 0, as_of: expect.any(String) });
    expect(result.task_instruction).toEqual({ step: 1, text: 'Implement every requested invariant.' });
    expect(result.final_response).toEqual({
      step: 59,
      text: 'All requested work succeeded.',
      provenance: 'child_self_report',
      untrusted: true,
    });
    expect(result.recovery).toMatchObject({
      status: 'complete',
      failures: [],
      cards_source: 'generated',
      phases_source: 'generated',
      model: {
        requested: { model: 'requested/model', variant: 'high', source: 'configured' },
        observed: { model: 'observed-provider/observed-model', variant: 'observed-variant' },
      },
    });
    expect(result.semantic).toMatchObject({
      provenance: 'summarizer_interpretation',
      untrusted: true,
      overview: expect.stringContaining('investigated'),
      safest_next_action: { action: 'inspect', context: null, source_steps: sourceSteps(1, 59) },
    });
    expect(ranges.length).toBeGreaterThanOrEqual(6);
    expect(ranges.length).toBeLessThanOrEqual(12);
    expect(ranges[0][0]).toBe(1);
    expect(ranges.at(-1)[1]).toBe(59);
    expect(ranges.flatMap(([start, end]: [number, number]) => sourceSteps(start, end))).toEqual(sourceSteps(1, 59));
    expect(result.semantic.phases.find((phase: any) => phase.range[0] <= 30 && phase.range[1] >= 30).error_steps).toEqual([30]);
    expect(result.errors).toEqual([{ kind: 'retry', step: 30, error: { name: 'ProviderError', message: 'middle retry' } }]);
    expect(result.changed_files).toEqual({ files: ['src/final.ts', 'src/shared.ts'], exhaustive: false });
    expect(Buffer.byteLength(serialized)).toBe(result.render.actual_bytes);
    expect(result.render).toEqual({ actual_bytes: Buffer.byteLength(serialized), soft_target_bytes: 24_576 });
    expect(Buffer.byteLength(serialized)).toBeLessThan(Buffer.byteLength(forensic));
    for (const excluded of ['timeline', 'content_dictionary', 'tool_dictionary', 'tool_rollup', 'open_tools', 'cards']) {
      expect(result).not.toHaveProperty(excluded);
    }
    expect(serialized).not.toContain('private reasoning');
    expect(serialized).not.toContain('output 29');
  });

  it('retains failed-work errors, patch files, blocker self-report, and unfinished claims while forcing inspection', async () => {
    const source = [
      message('instruction', 'user', [text('Investigate, patch, and verify the failing command.')]),
      message('investigation', 'assistant', [
        reasoning('private diagnosis'),
        text('The failure originates in trace recovery.'),
        tool('read', 'completed', { input: { path: 'src/a.ts' }, output: 'source payload' }),
      ]),
      message('patch', 'assistant', [text('Applied the focused patch.'), patch(['src/a.ts'])]),
      message('failed-test', 'assistant', [
        tool('shell', 'error', { input: { command: 'bun test' }, error: { message: 'one test failed' } }),
        retry({ message: 'retry also failed' }),
      ]),
      message('blocker', 'assistant', [text('Blocked because the upstream fixture is unavailable.')]),
    ];
    const setup = fixtureFor(source, {
      generate: (request) => request.kind === 'reduce'
        ? {
            kind: 'reduce',
            semantic: semanticReduction(5, {
              completed: [{ claim: 'Investigated and patched the failure.', source_steps: [2, 3] }],
              unfinished: [{ claim: 'The failing verification remains unresolved.', source_steps: [4, 5] }],
              safest_next_action: {
                action: 'launch_fresh_task',
                context: 'Inspect src/a.ts and rerun bun test; the prior run failed because the upstream fixture was unavailable.',
                source_steps: [4, 5],
              },
            }),
          }
        : undefined,
    });
    const result = await execute(toolsFor(setup), 'hive_task_trace', { task_id: 'child', recovery: true });

    expect(result.final_response).toEqual({
      step: 5,
      text: 'Blocked because the upstream fixture is unavailable.',
      provenance: 'child_self_report',
      untrusted: true,
    });
    expect(result.errors.map((entry: any) => [entry.kind, entry.step, entry.error.message])).toEqual([
      ['tool', 4, 'one test failed'],
      ['retry', 4, 'retry also failed'],
    ]);
    expect(result.changed_files).toEqual({ files: ['src/a.ts'], exhaustive: false });
    expect(result.semantic.unfinished).toEqual([{ claim: 'The failing verification remains unresolved.', source_steps: [4, 5] }]);
    expect(result.semantic.safest_next_action).toEqual({ action: 'inspect', context: null, source_steps: sourceSteps(1, 5) });
    expect(result.semantic.phases.find((phase: any) => phase.range[0] <= 4 && phase.range[1] >= 4).error_steps).toEqual([4]);
    expect(JSON.stringify(result)).not.toContain('source payload');
    expect(JSON.stringify(result)).not.toContain('private diagnosis');
  });

  it('returns null when the terminal assistant step has no self-report text', async () => {
    const source = [message('terminal', 'assistant', [
      reasoning('private terminal reasoning'),
      tool('shell', 'completed', { input: { command: 'bun test' } }),
      patch(['src/a.ts']),
    ])];
    const result = await execute(toolsFor(fixtureFor(source)), 'hive_task_trace', { task_id: 'child', recovery: true });

    expect(result.final_response).toBeNull();
    expect(result.changed_files).toEqual({ files: ['src/a.ts'], exhaustive: false });
  });

  it('uses the configured model context to collapse formerly fragmented map input', async () => {
    const observed = `${'\\"\n'.repeat(12_000)}🙂observed-tail`;
    const thought = `${'"\n\\'.repeat(12_000)}🙂reasoning-tail`;
    const setup = fixtureFor([message('m1', 'assistant', [reasoning(thought), text(observed)])], {
      metadata: () => ({ limit: { context: 500_000, output: 16_000 }, variants: ['high'] }),
    });
    const result = await execute(toolsFor(setup), 'hive_task_trace', { task_id: 'child', recovery: true });
    const maps = requests(setup).filter((request) => request.kind === 'map');

    expect(maps).toHaveLength(1);
    expect(maps.every((request) => Buffer.byteLength(JSON.stringify(request), 'utf8') <= 700_000)).toBe(true);
    expect(result.recovery.status).toBe('complete');
  });

  it('uses the smaller model input limit and merges split-step fragments in order', async () => {
    const observed = `${'\\"\n'.repeat(12_000)}🙂observed-tail`;
    const thought = `${'"\n\\'.repeat(12_000)}🙂reasoning-tail`;
    const setup = fixtureFor([message('m1', 'assistant', [reasoning(thought), text(observed)])], {
      metadata: () => ({ limit: { context: 500_000, input: 20_000, output: 16_000 }, variants: ['high'] }),
      generate: (request) => request.kind === 'map'
        ? semanticMap(request, {
            1: {
              actions: request.fragments.map((fragment: any) => `fragment ${fragment.fragment}`),
              findings: [],
              intent: null,
              outcome: null,
            },
          })
        : undefined,
    });
    const result = await execute(toolsFor(setup), 'hive_task_trace', { task_id: 'child', recovery: true });
    const sent = requests(setup);
    const maps = sent.filter((request) => request.kind === 'map');
    const fragments = maps.flatMap((request) => request.fragments);
    const reducer = sent.find((request) => request.kind === 'reduce');

    expect(maps.length).toBeGreaterThan(1);
    expect(maps.every((request) => Buffer.byteLength(JSON.stringify(request), 'utf8') <= 28_000)).toBe(true);
    expect(fragments.map((fragment: any) => fragment.fragment)).toEqual(sourceSteps(1, fragments.length));
    expect(fragments.every((fragment: any) => fragment.fragments === fragments.length)).toBe(true);
    expect(JSON.parse(fragments.map((fragment: any) => fragment.source.observed ?? '').join('')).text).toEqual([observed]);
    expect(fragments.map((fragment: any) => fragment.source.reasoning ?? '').join('')).toBe(thought);
    expect(reducer.cards).toHaveLength(1);
    expect(reducer.cards[0].actions).toEqual(fragments.map((fragment: any) => `fragment ${fragment.fragment}`));
    expect(result.recovery.status).toBe('complete');
  });

  it('uses the fallback map envelope when provider metadata lookup fails', async () => {
    const setup = fixtureFor([message('m1', 'assistant', [text('x'.repeat(300_000))])], {
      metadata: () => { throw new Error('metadata unavailable'); },
    });
    const result = await execute(toolsFor(setup), 'hive_task_trace', { task_id: 'child', recovery: true });
    const maps = requests(setup).filter((request) => request.kind === 'map');

    expect(maps.length).toBeGreaterThan(1);
    expect(maps.every((request) => Buffer.byteLength(JSON.stringify(request), 'utf8') <= 256 * 1024)).toBe(true);
    expect(result.recovery.status).toBe('complete');
    expect(result.recovery.failures).toEqual([]);
  });

  it('falls back the whole split step after one fragment failure and skips the reducer when no generated card survives', async () => {
    const value = `start-${'🙂'.repeat(20_000)}-end`;
    const setup = fixtureFor([message('m1', 'assistant', [text(value)])], {
      generate: (request, call) => request.kind === 'map' && call === 2 ? { reply: { error: { name: 'APIError' } } } : undefined,
    });
    const result = await execute(toolsFor(setup), 'hive_task_trace', { task_id: 'child', recovery: true });
    const sent = requests(setup);
    const maps = sent.filter((request) => request.kind === 'map');

    expect(maps.length).toBeGreaterThan(1);
    expect(maps.every((request) => Buffer.byteLength(JSON.stringify(request), 'utf8') <= 20_480)).toBe(true);
    expect(sent.filter((request) => request.kind === 'reduce')).toHaveLength(0);
    expect(result.recovery).toMatchObject({ status: 'partial', cards_source: 'fallback', phases_source: 'fallback' });
    expect(result.recovery.failures).toContainEqual(expect.objectContaining({ stage: 'map', range: [1, 1], reasons: ['summarizer_unavailable'] }));
    expect(result.recovery.failures).toContainEqual(expect.objectContaining({ stage: 'reduce', reasons: ['no_successful_map_ranges'] }));
    expect(result.semantic.phases).toHaveLength(1);
    expect(result.semantic.phases[0]).toMatchObject({ range: [1, 1], source_steps: [1], basis: 'observed' });
    expect(result.semantic.safest_next_action).toEqual({ action: 'inspect', context: null, source_steps: [1] });
  });

  it('falls back only substantive steps whose mapper card is entirely empty', async () => {
    const source = [
      message('m1', 'assistant', [text('Observed source result one.')]),
      message('m2', 'assistant', [text('Observed source result two.')]),
    ];
    const setup = fixtureFor(source, {
      generate: (request) => request.kind === 'map'
        ? semanticMap(request, { 1: { intent: null, actions: [], findings: [], outcome: null, unresolved: [] } })
        : undefined,
    });
    const result = await execute(toolsFor(setup), 'hive_task_trace', { task_id: 'child', recovery: true });
    const reducer = requests(setup).find((request) => request.kind === 'reduce');

    expect(result.recovery).toMatchObject({ status: 'partial', cards_source: 'mixed', phases_source: 'generated' });
    expect(result.recovery.failures).toContainEqual(expect.objectContaining({ stage: 'map', range: [1, 2], reasons: ['invalid_map_output'] }));
    expect(reducer.cards.map((card: any) => card.source)).toEqual(['fallback', 'generated']);
    expect(reducer.cards[0].findings).toEqual(['Observed source result one.']);
    expect(result.semantic.safest_next_action).toEqual({ action: 'inspect', context: null, source_steps: [1, 2] });
  });

  it('accepts only mapper bases supported by each step source capability', async () => {
    const both = () => [reasoning('private reasoning'), text('visible evidence')];
    const cases = [
      { name: 'observed from both channels', parts: both(), basis: 'observed', cardsSource: 'generated' },
      { name: 'reasoning from both channels', parts: both(), basis: 'reasoning', cardsSource: 'generated' },
      { name: 'mixed from both channels', parts: both(), basis: 'mixed', cardsSource: 'generated' },
      { name: 'observed from observed-only source', parts: [text('visible evidence')], basis: 'observed', cardsSource: 'generated' },
      { name: 'observed from observed plus opaque source', parts: [reasoning(), text('visible evidence')], basis: 'observed', cardsSource: 'generated' },
      { name: 'observed from tool name and status only', parts: [tool('read', 'completed')], basis: 'observed', cardsSource: 'generated' },
      { name: 'mixed from observed-only source', parts: [text('visible evidence')], basis: 'mixed', cardsSource: 'fallback' },
      { name: 'mixed from observed plus opaque source', parts: [reasoning(), text('visible evidence')], basis: 'mixed', cardsSource: 'fallback' },
      { name: 'reasoning from reasoning-only source', parts: [reasoning('private reasoning')], basis: 'reasoning', cardsSource: 'generated' },
      { name: 'observed from reasoning-only source', parts: [reasoning('private reasoning')], basis: 'observed', cardsSource: 'fallback' },
      { name: 'observed from opaque-only source', parts: [reasoning()], basis: 'observed', cardsSource: 'generated', evidenceFree: true },
    ];

    for (const variant of cases) {
      const evidenceFree = variant.evidenceFree === true;
      const setup = fixtureFor([message(variant.name, 'assistant', variant.parts)], {
        generate: (request) => request.kind === 'map'
          ? semanticMap(request, { 1: { basis: variant.basis } })
          : evidenceFree ? { kind: 'reduce', semantic: noEvidenceReduction(1) } : undefined,
      });
      const result = await execute(toolsFor(setup), 'hive_task_trace', { task_id: 'child', recovery: true });

      expect(result.recovery.cards_source, variant.name).toBe(variant.cardsSource);
      expect(result.recovery.status, variant.name).toBe(variant.cardsSource === 'generated' ? 'complete' : 'partial');
      expect(result.semantic.safest_next_action.action, variant.name)
        .toBe(variant.cardsSource === 'generated' && !evidenceFree ? 'review_completed_work' : 'inspect');
      if (evidenceFree) expect(result.semantic).toMatchObject({ completed: [], unfinished: [] });
    }
  });

  it('rejects completed and unfinished claims that cite only steps without observed or plaintext reasoning evidence', async () => {
    const opaque = (id: string) => message(id, 'assistant', [reasoning()]);
    const variants = [
      {
        name: 'completed claim on an evidence-free trace',
        source: [opaque('m1')],
        semantic: semanticReduction(1),
        fallbackSteps: [] as number[],
      },
      {
        name: 'unfinished claim on an evidence-free trace',
        source: [opaque('m1')],
        semantic: semanticReduction(1, {
          completed: [],
          unfinished: [{ claim: 'Remaining implementation work.', source_steps: [1] }],
          safest_next_action: { action: 'launch_fresh_task', context: 'Finish the remaining work.', source_steps: [1] },
        }),
        fallbackSteps: [] as number[],
      },
      {
        name: 'completed claim citing only the empty step of a substantive trace',
        source: [opaque('m1'), message('m2', 'assistant', [text('visible evidence')])],
        semantic: semanticReduction(2, { completed: [{ claim: 'Implemented the requested change.', source_steps: [1] }] }),
        fallbackSteps: [2],
      },
    ];

    for (const variant of variants) {
      const setup = fixtureFor(variant.source, {
        generate: (request) => request.kind === 'reduce' ? { kind: 'reduce', semantic: variant.semantic } : undefined,
      });
      const result = await execute(toolsFor(setup), 'hive_task_trace', { task_id: 'child', recovery: true });

      expect(result.recovery, variant.name).toMatchObject({ status: 'partial', cards_source: 'generated', phases_source: 'fallback' });
      expect(result.recovery.failures, variant.name).toContainEqual(expect.objectContaining({
        stage: 'reduce',
        reasons: ['invalid_reducer_output'],
        diagnostics: [expect.objectContaining({ code: 'claim_rule' })],
      }));
      expect(result.semantic.completed.map((claim: { source_steps: number[] }) => claim.source_steps), variant.name)
        .toEqual(variant.fallbackSteps.map((step) => [step]));
      expect(result.semantic.unfinished, variant.name).toEqual([]);
      expect(result.semantic.safest_next_action.action, variant.name).toBe('inspect');
      expect(JSON.stringify(result.semantic), variant.name).not.toContain('Implemented the requested change');
    }
  });

  it('accepts a claim that cites an empty step together with a substantive one and keeps healthy-trace guidance', async () => {
    const setup = fixtureFor([
      message('m1', 'assistant', [reasoning()]),
      message('m2', 'assistant', [text('visible evidence')]),
    ]);
    const result = await execute(toolsFor(setup), 'hive_task_trace', { task_id: 'child', recovery: true });

    expect(result.recovery).toMatchObject({ status: 'complete', cards_source: 'generated', phases_source: 'generated' });
    expect(result.semantic.completed).toEqual([{ claim: 'Implemented the requested change.', source_steps: [1, 2] }]);
    expect(result.semantic.safest_next_action.action).toBe('review_completed_work');
  });

  it('lets only substantive assistant steps support completed claims while a user request can still support unfinished ones', async () => {
    const request = message('instruction', 'user', [text('Read the README.')]);
    const opaque = message('m2', 'assistant', [reasoning()]);
    const answer = message('m2', 'assistant', [text('The README describes the project.')]);
    const honestMap = { 1: { intent: 'Read the README.', actions: [], findings: [], outcome: null } };
    const cases: Array<{
      name: string; source: SourceMessage[]; map?: Record<number, Record<string, unknown>>; completionSteps: number[];
      semantic: unknown; rejected?: true; completed: number[][]; unfinished?: string[]; action: string;
    }> = [
      {
        name: 'hostile completed claim citing only the user request, fallback must not republish its mapper outcome',
        source: [request, opaque],
        completionSteps: [],
        semantic: semanticReduction(2, { completed: [{ claim: 'Implemented the requested change.', source_steps: [1] }] }),
        rejected: true,
        completed: [],
        action: 'inspect',
      },
      {
        name: 'hostile completed claim citing the user request next to an honest empty assistant step',
        source: [request, opaque],
        map: honestMap,
        completionSteps: [],
        semantic: semanticReduction(2, { completed: [{ claim: 'Implemented the requested change.', source_steps: [1, 2] }] }),
        rejected: true,
        completed: [],
        action: 'inspect',
      },
      {
        name: 'honest empty claims keep the context but never earn review guidance',
        source: [request, opaque],
        map: honestMap,
        completionSteps: [],
        semantic: noEvidenceReduction(2),
        completed: [],
        action: 'inspect',
      },
      {
        name: 'unfinished claim citing the user request is retained',
        source: [request, opaque],
        map: honestMap,
        completionSteps: [],
        semantic: semanticReduction(2, {
          completed: [],
          unfinished: [{ claim: 'The README was not read.', source_steps: [1] }],
          safest_next_action: { action: 'launch_fresh_task', context: 'Read the README.', source_steps: [1] },
        }),
        completed: [],
        unfinished: ['The README was not read.'],
        action: 'inspect',
      },
      {
        name: 'completed claim citing only the user request beside substantive assistant work',
        source: [request, answer],
        completionSteps: [2],
        semantic: semanticReduction(2, { completed: [{ claim: 'Implemented the requested change.', source_steps: [1] }] }),
        rejected: true,
        completed: [[2]],
        action: 'inspect',
      },
      {
        name: 'completed claim citing the substantive assistant step keeps review guidance',
        source: [request, answer],
        completionSteps: [2],
        semantic: semanticReduction(2, { completed: [{ claim: 'Described the README.', source_steps: [1, 2] }] }),
        completed: [[1, 2]],
        action: 'review_completed_work',
      },
    ];

    for (const variant of cases) {
      const setup = fixtureFor(variant.source, {
        generate: (stage) => stage.kind === 'map'
          ? semanticMap(stage, variant.map ?? {})
          : { kind: 'reduce', semantic: variant.semantic },
      });
      const result = await execute(toolsFor(setup), 'hive_task_trace', { task_id: 'child', recovery: true });
      const reducer = requests(setup).find((stage) => stage.kind === 'reduce');

      if (variant.rejected) {
        expect(result.recovery, variant.name).toMatchObject({ status: 'partial', cards_source: 'generated', phases_source: 'fallback' });
        expect(result.recovery.failures, variant.name).toContainEqual(expect.objectContaining({
          stage: 'reduce',
          reasons: ['invalid_reducer_output'],
          diagnostics: [expect.objectContaining({ code: 'claim_rule' })],
        }));
      } else {
        expect(result.recovery, variant.name).toMatchObject({ status: 'complete', cards_source: 'generated', phases_source: 'generated' });
      }
      expect(result.semantic.completed.map((claim: { source_steps: number[] }) => claim.source_steps), variant.name).toEqual(variant.completed);
      expect(result.semantic.unfinished.map((claim: { claim: string }) => claim.claim), variant.name).toEqual(variant.unfinished ?? []);
      expect(result.semantic.safest_next_action.action, variant.name).toBe(variant.action);
      if (variant.completionSteps.length === 0) {
        expect(JSON.stringify(result.semantic), variant.name).not.toContain('Implemented the requested change');
        expect(JSON.stringify(result.semantic), variant.name).not.toContain('Source step 1 completed');
      }
      expect(reducer.completion_steps, variant.name).toEqual(variant.completionSteps);
    }
  });

  it('rejects an empty generated card for tool-name-and-status-only observed evidence', async () => {
    const setup = fixtureFor([message('tool-only', 'assistant', [tool('read', 'completed')])], {
      generate: (request) => request.kind === 'map'
        ? semanticMap(request, { 1: { intent: null, actions: [], findings: [], outcome: null, unresolved: [] } })
        : undefined,
    });
    const result = await execute(toolsFor(setup), 'hive_task_trace', { task_id: 'child', recovery: true });

    expect(result.recovery).toMatchObject({ status: 'partial', cards_source: 'fallback' });
    expect(result.recovery.failures).toContainEqual(expect.objectContaining({ stage: 'map', range: [1, 1], reasons: ['invalid_map_output'] }));
    expect(result.semantic.phases[0].actions).toEqual(['read [completed] x1']);
  });

  it('keeps failed-map fallback compact and externalizes long instruction and assistant text at top level', async () => {
    const instructionTail = 'PRIVATE_INSTRUCTION_RAW_TAIL';
    const assistantTail = 'PRIVATE_ASSISTANT_RAW_TAIL';
    const instruction = `instruction:${'i'.repeat(4_000)}:${instructionTail}`;
    const assistant = `assistant:${'🙂'.repeat(8_000)}:${assistantTail}`;
    const setup = fixtureFor([
      message('instruction', 'user', [text(instruction)]),
      message('terminal', 'assistant', [text(assistant)]),
    ], {
      generate: (request) => request.kind === 'map' ? { reply: { error: { name: 'APIError' } } } : undefined,
    });
    const serialized = await executeRaw(toolsFor(setup), 'hive_task_trace', { task_id: 'child', recovery: true });
    const result = JSON.parse(serialized);

    expect(Buffer.byteLength(serialized)).toBeLessThan(10_000);
    expect(serialized).not.toContain(instructionTail);
    expect(serialized).not.toContain(assistantTail);
    expect(serialized).not.toContain('\uFFFD');
    expect(result.task_instruction.text).toMatchObject({ content_id: expect.any(String), bytes: Buffer.byteLength(instruction), sha256: expect.any(String) });
    expect(result.final_response.text).toMatchObject({ content_id: expect.any(String), bytes: Buffer.byteLength(assistant), sha256: expect.any(String) });
    expect(JSON.stringify(result.semantic)).toContain('truncated');
    expect(JSON.stringify(result.semantic)).toContain('recovery:false');
    expect(result).not.toHaveProperty('content_dictionary');
  });

  it('bounds fallback card aggregates and reports tool status counts without publishing private source fields', async () => {
    const reasoningTail = 'PRIVATE_REASONING_RAW_TAIL';
    const inputTail = 'PRIVATE_TOOL_INPUT_RAW_TAIL';
    const outputTail = 'PRIVATE_TOOL_OUTPUT_RAW_TAIL';
    const parts = [
      reasoning(`reasoning:${'r'.repeat(2_000)}:${reasoningTail}`),
      ...Array.from({ length: 200 }, (_, index) => text(`item-${index}:${'x'.repeat(100)}`)),
      tool('read', 'completed', { input: `input:${'i'.repeat(2_000)}:${inputTail}`, output: `output:${'o'.repeat(2_000)}:${outputTail}` }),
      tool('read', 'completed', { input: { path: 'src/a.ts' }, output: 'short output' }),
      tool('shell', 'error', { error: { message: 'verification failed' } }),
    ];
    const setup = fixtureFor([message('m1', 'assistant', parts)], {
      generate: (request) => request.kind === 'map' ? { reply: { error: { name: 'APIError' } } } : undefined,
    });
    const serialized = await executeRaw(toolsFor(setup), 'hive_task_trace', { task_id: 'child', recovery: true });
    const result = JSON.parse(serialized);
    const phase = result.semantic.phases[0];

    expect(Buffer.byteLength(serialized)).toBeLessThan(10_000);
    expect(phase.actions).toEqual(['read [completed] x2', 'shell [error] x1']);
    expect(JSON.stringify(phase.findings)).toContain('reasoning present');
    expect(JSON.stringify(phase.findings)).toContain('additional source items omitted');
    expect(JSON.stringify(phase.unresolved)).toContain('tool error present');
    expect(serialized).not.toContain(reasoningTail);
    expect(serialized).not.toContain(inputTail);
    expect(serialized).not.toContain(outputTail);
  });

  it('bounds failed-map error fallback in reducer requests and does not promote earlier progress to final response', async () => {
    const errorTail = 'PRIVATE_ERROR_RAW_TAIL';
    const error = { name: 'ProviderError', message: `failure:${'e'.repeat(30_000)}:${errorTail}` };
    const source = [
      message('progress', 'assistant', [text('Earlier progress update.')]),
      message('terminal-error', 'assistant', [], { error }),
    ];
    const setup = fixtureFor(source, {
      generate: (request) => request.kind === 'map'
        ? semanticMap(request, { 2: { intent: null, actions: [], findings: [], outcome: null, unresolved: [] } })
        : undefined,
    });
    const forensic = await execute(toolsFor(fixtureFor(source)), 'hive_task_trace', { task_id: 'child', recovery: false });
    const serialized = await executeRaw(toolsFor(setup), 'hive_task_trace', { task_id: 'child', recovery: true });
    const result = JSON.parse(serialized);
    const reducer = requests(setup).find((request) => request.kind === 'reduce');
    const reducerText = JSON.stringify(reducer);

    expect(forensic.context.final).toBeNull();
    expect(result.final_response).toBeNull();
    expect(result.errors[0].error).toMatchObject({ content_id: expect.any(String), bytes: Buffer.byteLength(JSON.stringify(error)), sha256: expect.any(String) });
    expect(reducer.cards.find((card: any) => card.step === 2).source).toBe('fallback');
    expect(Buffer.byteLength(reducerText)).toBeLessThan(10_000);
    expect(reducerText).not.toContain(errorTail);
    expect(serialized).not.toContain(errorTail);
    expect(result).not.toHaveProperty('content_dictionary');
  });

  it('runs at most four map batches concurrently and folds reverse completion by batch index', async () => {
    const source = Array.from({ length: 12 }, (_, index) => message(`m${index}`, 'assistant', [text(`${index}:${'x'.repeat(12_000)}`)]));
    const gates: Array<ReturnType<typeof deferred<unknown>>> = [];
    const sent: any[] = [];
    let active = 0;
    let peak = 0;
    const setup = fixtureFor(source, {
      generate: async (request) => {
        if (request.kind === 'reduce') return undefined;
        sent.push(request);
        const gate = deferred<unknown>();
        gates.push(gate);
        active += 1;
        peak = Math.max(peak, active);
        const result = await gate.promise;
        active -= 1;
        return result;
      },
    });
    const execution = execute(toolsFor(setup), 'hive_task_trace', { task_id: 'child', recovery: true });

    await settleUntil(() => gates.length === 4);
    expect(active).toBe(4);
    const resolved = new Set<number>();
    while (gates.length < 12) {
      const index = gates.length - 1;
      const expected = gates.length + 1;
      resolved.add(index);
      gates[index].resolve({ kind: 'map', range: sent[index].range, cards: [] });
      await settleUntil(() => gates.length === expected);
      expect(active).toBeLessThanOrEqual(4);
    }
    for (const index of sourceSteps(0, gates.length - 1).reverse()) {
      if (resolved.has(index)) continue;
      gates[index].resolve({ kind: 'map', range: sent[index].range, cards: [] });
      await Promise.resolve();
    }
    const result = await execution;

    expect(peak).toBe(4);
    expect(result.recovery.failures.filter((entry: any) => entry.stage === 'map')).toEqual(
      sent.map((request) => ({
        stage: 'map',
        range: request.range,
        reasons: ['invalid_map_output'],
        diagnostics: [{ code: 'card_count_mismatch', text_parts: 1, bytes: expect.any(Number) }],
      })),
    );
    expect(result.recovery.cards_source).toBe('fallback');
  });

  it('propagates caller abort before recovery work, during metadata lookup, and during all active generations', async () => {
    const source = Array.from({ length: 12 }, (_, index) => message(`m${index}`, 'assistant', [text(`${index}:${'x'.repeat(12_000)}`)]));
    const before = fixtureFor(source);
    const beforeAbort = new AbortController();
    beforeAbort.abort(new Error('cancel before recovery'));
    await expect(executeRaw(toolsFor(before), 'hive_task_trace', { task_id: 'child', recovery: true }, beforeAbort.signal)).rejects.toThrow('cancel before recovery');
    expect(before.calls).toHaveLength(0);

    let metadataSignal: AbortSignal | undefined;
    const metadata = fixtureFor(source, {
      metadata: (_model, signal) => new Promise((_resolve, reject) => {
        metadataSignal = signal;
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      }),
    });
    const metadataController = new AbortController();
    const metadataExecution = executeRaw(toolsFor(metadata), 'hive_task_trace', { task_id: 'child', recovery: true }, metadataController.signal);
    await settleUntil(() => metadataSignal !== undefined);
    metadataController.abort(new Error('cancel metadata lookup'));
    await expect(metadataExecution).rejects.toThrow('cancel metadata lookup');
    expect(metadataSignal?.aborted).toBe(true);
    expect(metadata.calls.filter((call) => call.method === 'create')).toHaveLength(0);

    const activeSignals: AbortSignal[] = [];
    const during = fixtureFor(source, {
      generate: (_request, _call, signal) => new Promise((_resolve, reject) => {
        activeSignals.push(signal);
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      }),
    });
    const controller = new AbortController();
    const execution = executeRaw(toolsFor(during), 'hive_task_trace', { task_id: 'child', recovery: true }, controller.signal);
    await settleUntil(() => activeSignals.length === 4);
    controller.abort(new Error('cancel active recovery'));

    await expect(execution).rejects.toThrow('cancel active recovery');
    expect(activeSignals.every((signal) => signal.aborted)).toBe(true);
    expect(during.calls.filter((call) => call.method === 'create')).toHaveLength(4);
    expect(during.calls.filter((call) => call.method === 'remove')).toHaveLength(4);
    for (const call of during.calls.filter((entry) => entry.method === 'remove')) {
      expect(call.input.signal).not.toBe(controller.signal);
    }
  });

  it('shares one 120-second create-plus-generate attempt budget so slow create cannot approach 240 seconds', async () => {
    const timers = interceptTimers();
    const originalNow = Date.now;
    let now = 0;
    Date.now = () => now;
    try {
      const setup = fixtureFor([message('m1', 'assistant', [text('completed work')])], {
        generate: (request) => request.kind === 'reduce' ? new Promise(() => {}) : undefined,
        create: (call, input) => {
          if (call === 2) now += 100_000;
          return input.id;
        },
      });
      const execution = execute(toolsFor(setup), 'hive_task_trace', { task_id: 'child', recovery: true });
      await settleUntil(() => (
        requests(setup).some((request) => request.kind === 'reduce')
        && (timers.active(20_000).length === 1 || timers.active(120_000).length === 1)
      ));
      expect(timers.active(20_000)).toHaveLength(1);
      expect(timers.active(120_000)).toHaveLength(0);
      timers.fire(timers.active(20_000)[0]);
      // Remove answers at once, so cleanup settles without its own timeout firing.
      await settleUntil(() => setup.calls.filter((call) => call.method === 'remove').length > 1);
      const result = await execution;
      expect(timers.active(10_000)).toHaveLength(0);
      expect(result.recovery.failures).toContainEqual(expect.objectContaining({ stage: 'reduce', reasons: ['summarizer_timeout'] }));
      expect(now + 20_000).toBeLessThan(240_000);
    } finally {
      Date.now = originalNow;
      timers.restore();
    }
  });

  it('reserves the remove window so a generation that reaches the recovery deadline is still cleaned up', async () => {
    const timers = interceptTimers();
    const originalNow = Date.now;
    let now = 0;
    Date.now = () => now;
    try {
      const order: string[] = [];
      const setup = fixtureFor([message('m1', 'assistant', [text('completed work')])], {
        generate: (request) => request.kind === 'map' ? undefined : new Promise(() => {}),
        remove: (call) => {
          order.push(`remove-${call}`);
          if (call === 1) {
            now = 200_000;
            return true;
          }
          return new Promise(() => {});
        },
      });
      const execution = execute(toolsFor(setup), 'hive_task_trace', { task_id: 'child', recovery: true });
      await settleUntil(() => (
        requests(setup).some((request) => request.kind === 'reduce')
        && timers.active().some((timer) => timer.delay > 0 && timer.delay <= 100_000)
      ));
      const generationTimer = timers.active().find((timer) => timer.delay > 0 && timer.delay <= 100_000)!;
      expect(generationTimer.delay).toBe(90_000);
      now += generationTimer.delay;
      expect(now).toBe(290_000);
      timers.fire(generationTimer);
      await settleUntil(() => setup.calls.filter((call) => call.method === 'remove').length >= 2 && timers.active(10_000).length === 1);
      const removeTimer = timers.active(10_000)[0];
      now += removeTimer.delay;
      expect(now).toBe(300_000);
      timers.fire(removeTimer);
      const result = await execution;
      expect(order).toEqual(['remove-1', 'remove-2']);
      expect(result.recovery.failures).toContainEqual({
        stage: 'reduce',
        reasons: ['recovery_deadline_exceeded', 'ephemeral_cleanup_failed'],
      });
      expect(now).toBeLessThanOrEqual(300_000);
    } finally {
      Date.now = originalNow;
      timers.restore();
    }
  });

  it('keeps the reserved remove window when a map generation reaches the map cutoff', async () => {
    const timers = interceptTimers();
    const originalNow = Date.now;
    let now = 0;
    Date.now = () => now;
    try {
      const setup = fixtureFor([message('m1', 'assistant', [text('completed work')])], {
        metadata: () => {
          now = 100_000;
          return { limit: { context: 10_000, output: 1_000 }, variants: ['high'] };
        },
        generate: (request) => request.kind === 'map' ? new Promise(() => {}) : undefined,
        remove: () => new Promise(() => {}),
      });
      const execution = execute(toolsFor(setup), 'hive_task_trace', { task_id: 'child', recovery: true });
      await settleUntil(() => timers.active(70_000).length >= 1);
      const generationTimer = timers.active(70_000)[0];
      now += generationTimer.delay;
      expect(now).toBe(170_000);
      timers.fire(generationTimer);
      await settleUntil(() => setup.calls.some((call) => call.method === 'remove') && timers.active(10_000).length === 1);
      const removeTimer = timers.active(10_000)[0];
      now += removeTimer.delay;
      expect(now).toBe(180_000);
      timers.fire(removeTimer);
      const result = await execution;
      expect(result.recovery.failures.some((entry: any) => (
        entry.stage === 'map'
        && entry.reasons.includes('recovery_deadline_exceeded')
        && entry.reasons.includes('ephemeral_cleanup_failed')
      ))).toBe(true);
    } finally {
      Date.now = originalNow;
      timers.restore();
    }
  });

  it('skips session create when stage time cannot reserve its cleanup window', async () => {
    const originalNow = Date.now;
    let now = 0;
    Date.now = () => now;
    try {
      const source = Array.from({ length: 12 }, (_, index) => message(`m${index}`, 'assistant', [text(`${index}:${'x'.repeat(12_000)}`)]));
      const setup = fixtureFor(source, {
        metadata: () => {
          now = 170_001;
          return { limit: { context: 10_000, output: 1_000 }, variants: ['high'] };
        },
      });
      const result = await execute(toolsFor(setup), 'hive_task_trace', { task_id: 'child', recovery: true });
      const mapCreates = setup.calls.filter((call) => call.method === 'create' && call.input.title.includes(' map '));
      const cutoffFailures = result.recovery.failures.filter((entry: any) => (
        entry.stage === 'map' && entry.reasons.includes('recovery_deadline_exceeded')
      ));
      expect(mapCreates).toHaveLength(0);
      expect(cutoffFailures).toHaveLength(12);
      expect(result.recovery).toMatchObject({ status: 'partial', cards_source: 'fallback', phases_source: 'fallback' });
    } finally {
      Date.now = originalNow;
    }
  });

  it('propagates caller abort after bounded reducer and map cleanup instead of returning fallback', async () => {
    for (const stage of ['reduce', 'map'] as const) {
      const timers = interceptTimers();
      const originalNow = Date.now;
      let now = 0;
      Date.now = () => now;
      try {
        const cleanupStarted = deferred<void>();
        const setup = fixtureFor([message('m1', 'assistant', [text('completed work')])], {
          generate: (request) => (request.kind === stage ? new Promise(() => {}) : undefined),
          remove: (call) => {
            if (stage === 'reduce' && call === 1) return true;
            cleanupStarted.resolve();
            return new Promise(() => {});
          },
        });
        const controller = new AbortController();
        const execution = executeRaw(toolsFor(setup), 'hive_task_trace', { task_id: 'child', recovery: true }, controller.signal);
        await settleUntil(() => requests(setup).some((request) => request.kind === stage) && timers.active(120_000).length >= 1);
        const generationTimer = timers.active(120_000)[0];
        now += generationTimer.delay;
        timers.fire(generationTimer);
        await cleanupStarted.promise;
        controller.abort(new Error(`cancel during ${stage} cleanup`));
        await settleUntil(() => timers.active(10_000).length >= 1);
        const removeTimer = timers.active(10_000)[0];
        now += removeTimer.delay;
        timers.fire(removeTimer);
        await expect(execution).rejects.toThrow(`cancel during ${stage} cleanup`);
        const methods = setup.calls.map((call) => call.method);
        expect(methods.lastIndexOf('remove')).toBeGreaterThan(methods.lastIndexOf('generate'));
      } finally {
        Date.now = originalNow;
        timers.restore();
      }
    }
  });

  it('falls back only a timed-out map range while successful maps still reduce', async () => {
    const timers = interceptTimers();
    const originalNow = Date.now;
    let now = 0;
    Date.now = () => now;
    try {
      const source = Array.from({ length: 8 }, (_, index) => message(`m${index}`, 'assistant', [text(`${index}:${'x'.repeat(12_000)}`)]));
      const setup = fixtureFor(source, {
        generate: (request, call) => request.kind === 'map' && call === 1 ? new Promise(() => {}) : undefined,
      });
      const execution = execute(toolsFor(setup), 'hive_task_trace', { task_id: 'child', recovery: true });
      await settleUntil(() => setup.calls.some((call) => call.method === 'generate') && timers.active(120_000).length === 1);
      const generationTimer = timers.active(120_000)[0];
      now += generationTimer.delay;
      timers.fire(generationTimer);
      const result = await execution;
      const mapFailures = result.recovery.failures.filter((entry: any) => entry.stage === 'map');

      expect(mapFailures).toHaveLength(1);
      expect(mapFailures[0].reasons).toEqual(['summarizer_timeout']);
      expect(result.recovery).toMatchObject({ status: 'partial', cards_source: 'mixed', phases_source: 'generated' });
      expect(setup.calls.filter((call) => call.method === 'remove')).toHaveLength(setup.calls.filter((call) => call.method === 'create').length);
    } finally {
      Date.now = originalNow;
      timers.restore();
    }
  });

  it('starts all maps before the global cutoff and reserves reduction time', async () => {
    const originalNow = Date.now;
    let now = 0;
    Date.now = () => now;
    try {
      const source = Array.from({ length: 12 }, (_, index) => message(`m${index}`, 'assistant', [text(`${index}:${'x'.repeat(12_000)}`)]));
      const setup = fixtureFor(source, {
        remove: (call) => {
          if (call === 12) now = 180_001;
          return true;
        },
      });
      const result = await execute(toolsFor(setup), 'hive_task_trace', { task_id: 'child', recovery: true });
      const sent = requests(setup);
      const cutoffFailures = result.recovery.failures.filter((entry: any) => (
        entry.stage === 'map' && entry.reasons.includes('recovery_deadline_exceeded')
      ));

      expect(setup.calls.filter((call) => call.method === 'create' && call.input.title.includes(' map '))).toHaveLength(12);
      expect(sent.filter((request) => request.kind === 'map')).toHaveLength(12);
      expect(sent.some((request) => request.kind === 'reduce')).toBe(true);
      expect(cutoffFailures).toHaveLength(0);
      expect(result.recovery).toMatchObject({ status: 'complete', cards_source: 'generated', phases_source: 'generated' });
    } finally {
      Date.now = originalNow;
    }
  });

  it('keeps generated cards and uses deterministic phases when reduction times out', async () => {
    const timers = interceptTimers();
    const originalNow = Date.now;
    let now = 0;
    Date.now = () => now;
    try {
      const setup = fixtureFor([message('m1', 'assistant', [text('completed work')])], {
        generate: (request) => request.kind === 'reduce' ? new Promise(() => {}) : undefined,
      });
      const execution = execute(toolsFor(setup), 'hive_task_trace', { task_id: 'child', recovery: true });
      await settleUntil(() => (
        setup.calls.filter((call) => call.method === 'generate').length === 2
        && timers.active(120_000).length === 1
      ));
      const generationTimer = timers.active(120_000)[0];
      now += generationTimer.delay;
      timers.fire(generationTimer);
      const result = await execution;

      expect(result.recovery).toMatchObject({ status: 'partial', cards_source: 'generated', phases_source: 'fallback' });
      expect(result.recovery.failures).toContainEqual(expect.objectContaining({ stage: 'reduce', reasons: ['summarizer_timeout'] }));
      expect(result.semantic.phases).toEqual(expect.arrayContaining([expect.objectContaining({ source_steps: [1] })]));
    } finally {
      Date.now = originalNow;
      timers.restore();
    }
  });

  it('bounds hanging remove cleanup and retains an unconfirmed hidden session id', async () => {
    const timers = interceptTimers();
    const originalNow = Date.now;
    let now = 0;
    Date.now = () => now;
    try {
      const setup = fixtureFor([message('m1', 'assistant', [text('completed work')])], {
        generate: (request) => request.kind === 'map' ? new Promise(() => {}) : undefined,
        remove: () => new Promise(() => {}),
      });
      const ephemeral = new Set<string>();
      const execution = execute(toolsFor(setup, ephemeral), 'hive_task_trace', { task_id: 'child', recovery: true });
      await settleUntil(() => setup.calls.some((call) => call.method === 'generate') && timers.active(120_000).length === 1);
      const generationTimer = timers.active(120_000)[0];
      now += generationTimer.delay;
      timers.fire(generationTimer);
      await settleUntil(() => setup.calls.some((call) => call.method === 'remove') && timers.active(10_000).length === 1);
      const cleanupSignal: AbortSignal = setup.calls.find((call) => call.method === 'remove')!.input.signal;
      const removeTimer = timers.active(10_000)[0];
      now += removeTimer.delay;
      timers.fire(removeTimer);
      const result = await execution;

      expect(result.recovery.failures).toContainEqual({
        stage: 'map',
        range: [1, 1],
        reasons: ['summarizer_timeout', 'ephemeral_cleanup_failed'],
      });
      expect(ephemeral).toEqual(new Set(['summary-1']));
      expect(cleanupSignal.aborted).toBe(true);
    } finally {
      Date.now = originalNow;
      timers.restore();
    }
  });

  it('falls back affected map steps while retaining ordered provider/schema and cleanup causes', async () => {
    const source = Array.from({ length: 20 }, (_, index) => message(`m${index}`, 'assistant', [text(`${index}:${'x'.repeat(2500)}`)]));
    for (const failure of ['schema', 'provider', 'cleanup', 'schema+cleanup', 'provider+cleanup'] as const) {
      const setup = fixtureFor(source, {
        generate: (request, call) => {
          if (request.kind !== 'map' || call !== 2) return undefined;
          if (failure.startsWith('schema')) return { kind: 'map', range: request.range, cards: [] };
          if (failure.startsWith('provider')) return { reply: { error: { name: 'APIError' } } };
          return undefined;
        },
        remove: (_call, input) => !(failure.includes('cleanup') && input.sessionID === 'summary-2'),
      });
      const ephemeral = new Set<string>();
      const result = await execute(toolsFor(setup, ephemeral), 'hive_task_trace', { task_id: 'child', recovery: true });
      const failed = result.recovery.failures.find((entry: any) => entry.stage === 'map');
      const expectedPrimary = failure.startsWith('schema')
        ? ['invalid_map_output']
        : failure.startsWith('provider') ? ['summarizer_unavailable'] : [];
      const expected = [...expectedPrimary, ...(failure.includes('cleanup') ? ['ephemeral_cleanup_failed'] : [])];
      const reducer = requests(setup).find((request) => request.kind === 'reduce');

      expect(failed.reasons).toEqual(expected);
      expect(result.recovery).toMatchObject({ status: 'partial', cards_source: 'mixed', phases_source: 'generated' });
      expect(reducer.cards.map((card: any) => card.step)).toEqual(sourceSteps(1, 20));
      expect(reducer.cards.some((card: any) => card.source === 'generated')).toBe(true);
      expect(reducer.cards.some((card: any) => card.source === 'fallback')).toBe(true);
      expect(result.semantic.safest_next_action).toEqual({ action: 'inspect', context: null, source_steps: sourceSteps(1, 20) });
      if (failure.includes('cleanup')) expect(ephemeral).toEqual(new Set(['summary-2']));
    }
  });

  it('uses balanced fallback phases for reducer provider, schema, cleanup, and concurrent causes', async () => {
    const source = Array.from({ length: 20 }, (_, index) => message(`m${index}`, 'assistant', [text(`work ${index}`)]));
    for (const failure of ['schema', 'provider', 'cleanup', 'schema+cleanup', 'provider+cleanup'] as const) {
      const setup = fixtureFor(source, {
        generate: (request) => {
          if (request.kind !== 'reduce') return undefined;
          if (failure.startsWith('schema')) return { kind: 'reduce', semantic: { overview: 'missing fields' } };
          if (failure.startsWith('provider')) return { reply: { error: { name: 'APIError' } } };
          return undefined;
        },
        remove: (_call, input) => !(failure.includes('cleanup') && input.sessionID === 'summary-2'),
      });
      const ephemeral = new Set<string>();
      const result = await execute(toolsFor(setup, ephemeral), 'hive_task_trace', { task_id: 'child', recovery: true });
      const failed = result.recovery.failures.find((entry: any) => entry.stage === 'reduce');
      const expectedPrimary = failure.startsWith('schema')
        ? ['invalid_reducer_output']
        : failure.startsWith('provider') ? ['summarizer_unavailable'] : [];
      const expected = [...expectedPrimary, ...(failure.includes('cleanup') ? ['ephemeral_cleanup_failed'] : [])];

      expect(failed.reasons).toEqual(expected);
      expect(result.recovery).toMatchObject({ status: 'partial', cards_source: 'generated', phases_source: 'fallback' });
      expect(result.semantic.phases.length).toBeGreaterThanOrEqual(6);
      expect(result.semantic.phases.length).toBeLessThanOrEqual(12);
      expect(result.semantic.phases.flatMap((phase: any) => sourceSteps(phase.range[0], phase.range[1]))).toEqual(sourceSteps(1, 20));
      expect(result.semantic.safest_next_action).toEqual({ action: 'inspect', context: null, source_steps: sourceSteps(1, 20) });
      if (failure.includes('cleanup')) expect(ephemeral).toEqual(new Set(['summary-2']));
    }
  });

  it('rejects phase gaps, overlap, reverse ranges, invalid source coverage, duplicate source steps, and excess phases', async () => {
    const phase = (start: number, end: number, covered = sourceSteps(start, end)) => ({
      range: [start, end],
      title: `Phase ${start}-${end}`,
      intent: null,
      actions: [],
      findings: [],
      outcome: null,
      unresolved: [],
      source_steps: covered,
    });
    const variants = [
      { stepCount: 4, phases: [phase(1, 1), phase(3, 4)] },
      { stepCount: 4, phases: [phase(1, 2), phase(2, 4)] },
      { stepCount: 4, phases: [phase(1, 1), { ...phase(2, 4), range: [4, 2] }] },
      { stepCount: 4, phases: [phase(1, 4, [1, 2, 5])] },
      { stepCount: 4, phases: [phase(1, 4, [1, 2, 2, 3, 4])] },
      { stepCount: 13, phases: sourceSteps(1, 13).map((step) => phase(step, step)) },
    ];

    for (const variant of variants) {
      const source = Array.from({ length: variant.stepCount }, (_, index) => message(`m${index}`, 'assistant', [text(`work ${index}`)]));
      const setup = fixtureFor(source, {
        generate: (request) => request.kind === 'reduce'
          ? { kind: 'reduce', semantic: semanticReduction(variant.stepCount, { phases: variant.phases }) }
          : undefined,
      });
      const result = await execute(toolsFor(setup), 'hive_task_trace', { task_id: 'child', recovery: true });

      expect(result.recovery).toMatchObject({ status: 'partial', cards_source: 'generated', phases_source: 'fallback' });
      expect(result.recovery.failures).toContainEqual(expect.objectContaining({ stage: 'reduce', reasons: ['invalid_phase_coverage'] }));
      expect(result.semantic.phases.flatMap((entry: any) => sourceSteps(entry.range[0], entry.range[1]))).toEqual(sourceSteps(1, variant.stepCount));
      expect(result.semantic.safest_next_action).toEqual({ action: 'inspect', context: null, source_steps: sourceSteps(1, variant.stepCount) });
    }
  });

  it('falls back only opaque-only mapper fabrications without exposing or inventing their contents', async () => {
    const source = [
      message('m1', 'assistant', [reasoning()]),
      message('m2', 'assistant', [text('Visible peer step.')]),
    ];
    const setup = fixtureFor(source, {
      generate: (request) => request.kind === 'map'
        ? semanticMap(request, { 1: { intent: 'Invented intent.', actions: ['Invented action.'], findings: ['Invented finding.'], outcome: 'Invented outcome.' } })
        : undefined,
    });
    const result = await execute(toolsFor(setup), 'hive_task_trace', { task_id: 'child', recovery: true });
    const mapRequest = requests(setup).find((request) => request.kind === 'map');
    const reducer = requests(setup).find((request) => request.kind === 'reduce');
    const serialized = JSON.stringify(result);

    expect(mapRequest.fragments[0].source).toMatchObject({ basis: 'observed', opaque_reasoning_parts: 1 });
    expect(mapRequest.fragments[0].source).not.toHaveProperty('reasoning');
    expect(result.recovery).toMatchObject({ status: 'partial', cards_source: 'mixed', phases_source: 'generated' });
    expect(result.recovery.failures).toContainEqual(expect.objectContaining({ stage: 'map', range: [1, 2], reasons: ['invalid_map_output'] }));
    expect(reducer.cards.map((card: any) => card.source)).toEqual(['fallback', 'generated']);
    expect(reducer.cards[0]).toMatchObject({ intent: null, actions: [], findings: [], outcome: null, unresolved: [] });
    expect(result.semantic.safest_next_action).toEqual({ action: 'inspect', context: null, source_steps: [1, 2] });
    expect(serialized).not.toContain('Invented');
    expect(serialized).not.toContain('opaque reasoning part');
    expect(result).not.toHaveProperty('content_dictionary');
  });

  it('sends each stage its output contract on the configured model and variant', async () => {
    const source = Array.from({ length: 2 }, (_, index) => message(`m${index}`, 'assistant', [text(`work ${index}`)]));
    const setup = fixtureFor(source);
    await execute(toolsFor(setup), 'hive_task_trace', { task_id: 'child', recovery: true });
    const generations = setup.calls.filter((call) => call.method === 'generate').map((call) => call.input);
    const map = generations.find((input) => input.request.kind === 'map');
    const reduce = generations.find((input) => input.request.kind === 'reduce');
    const schemaOf = (system: string) => JSON.parse(system.split('\n').find((line) => line.startsWith('{"'))!);

    for (const input of [map, reduce]) {
      expect(input.selection).toEqual({ providerID: 'requested', modelID: 'model', variant: 'high', source: 'configured' });
      expect(input.system).toContain('untrusted data');
      expect(input.system).toContain('ambient tool, workflow, planning, and style instructions do not apply');
      expect(input.system).toContain('exactly one JSON object');
    }
    expect(setup.calls.filter((call) => call.method === 'create').map((call) => call.input.selection))
      .toEqual([map.selection, reduce.selection]);
    const card = schemaOf(map.system).properties.cards.items;
    expect(Object.keys(card.properties)).toEqual(['step', 'intent', 'actions', 'findings', 'outcome', 'unresolved', 'basis']);
    expect(card.additionalProperties).toBe(false);
    expect(map.system).toContain('range must be [1,2]');
    expect(map.system).toContain('exactly one card per supplied step, in this order: 1, 2');
    expect(reduce.system).toContain('Every claim must cite at least one step whose card has content');
    expect(reduce.system).toContain('completed claim must also cite at least one step listed in completion_steps');
    expect(reduce.request.completion_steps).toEqual([1, 2]);
    const semantic = schemaOf(reduce.system).properties.semantic;
    expect(Object.keys(semantic.properties)).toEqual(['overview', 'phases', 'completed', 'unfinished', 'safest_next_action']);
    expect(semantic.properties.phases.maxItems).toBe(12);
    expect(reduce.system).toContain('between 1 and 2 phases');
  });

  it('rejects malformed, missing-key, and extra-key mapper replies that the emitted contract forbids', async () => {
    const source = [message('m1', 'assistant', [text('visible evidence')])];
    const good = (request: any) => semanticMap(request);
    const variants: Array<{ name: string; reply: (request: any) => unknown; code: string }> = [
      { name: 'extra envelope key', reply: (request) => ({ ...good(request), extra: 'SECRET_ENVELOPE_VALUE' }), code: 'schema_mismatch' },
      { name: 'extra card key', reply: (request) => ({ ...good(request), cards: [{ ...good(request).cards[0], SECRET_CARD_KEY: 'SECRET_CARD_VALUE' }] }), code: 'schema_mismatch' },
      { name: 'missing card key', reply: (request) => ({ ...good(request), cards: [{ ...good(request).cards[0], unresolved: undefined }] }), code: 'schema_mismatch' },
      { name: 'blank list string', reply: (request) => ({ ...good(request), cards: [{ ...good(request).cards[0], actions: ['  '] }] }), code: 'schema_mismatch' },
      { name: 'wrong kind', reply: (request) => ({ ...good(request), kind: 'reduce' }), code: 'schema_mismatch' },
      { name: 'wrong range', reply: (request) => ({ ...good(request), range: [1, 5] }), code: 'range_mismatch' },
      { name: 'missing card', reply: (request) => ({ ...good(request), cards: [] }), code: 'card_count_mismatch' },
    ];

    for (const variant of variants) {
      const setup = fixtureFor(source, { generate: (request) => request.kind === 'map' ? variant.reply(request) : undefined });
      const result = await execute(toolsFor(setup), 'hive_task_trace', { task_id: 'child', recovery: true });
      const failure = result.recovery.failures.find((entry: any) => entry.stage === 'map');

      expect(failure, variant.name).toMatchObject({ reasons: ['invalid_map_output'], diagnostics: [{ code: variant.code }] });
      expect(result.recovery.cards_source, variant.name).toBe('fallback');
      expect(JSON.stringify(result), variant.name).not.toContain('SECRET_');
    }
  });

  it('keeps valid sibling cards when one mapper card is malformed', async () => {
    const source = [
      message('m1', 'assistant', [text('first visible evidence')]),
      message('m2', 'assistant', [text('second visible evidence')]),
    ];
    const setup = fixtureFor(source, {
      generate: (request) => {
        if (request.kind !== 'map') return undefined;
        const reply = semanticMap(request);
        return { ...reply, cards: [{ ...reply.cards[0], SECRET_KEY: 'x' }, reply.cards[1]] };
      },
    });
    const result = await execute(toolsFor(setup), 'hive_task_trace', { task_id: 'child', recovery: true });
    const reducer = requests(setup).find((request) => request.kind === 'reduce');

    expect(result.recovery).toMatchObject({ status: 'partial', cards_source: 'mixed', phases_source: 'generated' });
    expect(result.recovery.failures).toEqual([
      { stage: 'map', range: [1, 2], reasons: ['invalid_map_output'], diagnostics: [{ code: 'schema_mismatch', schema_code: 'unrecognized_keys', step: 1 }] },
    ]);
    expect(reducer.cards.map((card: any) => card.source)).toEqual(['fallback', 'generated']);
    expect(JSON.stringify(result)).not.toContain('SECRET_KEY');
  });

  it('lets a provider error defeat the reply whether or not it carries valid JSON text', async () => {
    const source = [message('m1', 'assistant', [text('visible evidence')])];
    const providerError = { name: 'ProviderAuthError', data: { message: 'SECRET_PROVIDER_MESSAGE', statusCode: 401, responseBody: 'SECRET_BODY' } };

    for (const withText of [false, true]) {
      const setup = fixtureFor(source, {
        generate: (request) => request.kind === 'map'
          ? { reply: { ...(withText ? { text: JSON.stringify(semanticMap(request)) } : {}), observed: OBSERVED, error: providerError } }
          : undefined,
      });
      const result = await execute(toolsFor(setup), 'hive_task_trace', { task_id: 'child', recovery: true });

      expect(result.recovery.failures[0], String(withText)).toMatchObject({
        stage: 'map',
        reasons: ['summarizer_unavailable'],
        diagnostics: [{ code: 'provider_error', error: { name: 'ProviderAuthError', status: 401 } }],
      });
      expect(result.recovery.cards_source, String(withText)).toBe('fallback');
      expect(JSON.stringify(result), String(withText)).not.toContain('SECRET_');
    }
  });

  it('reports a generation that throws as a transport failure of that range', async () => {
    const setup = fixtureFor([message('m1', 'assistant', [text('visible evidence')])], {
      generate: (request) => {
        if (request.kind === 'map') throw Object.assign(new Error('SECRET_SOCKET_DETAIL'), { name: 'TypeError' });
        return undefined;
      },
    });
    const result = await execute(toolsFor(setup), 'hive_task_trace', { task_id: 'child', recovery: true });

    expect(result.recovery.failures[0]).toMatchObject({
      stage: 'map',
      reasons: ['summarizer_unavailable'],
      diagnostics: [{ code: 'transport_error', error: { name: 'TypeError' } }],
    });
    expect(JSON.stringify(result)).not.toContain('SECRET_');
  });

  it('accepts one enclosing JSON fence and rejects prose around the object or a substring of it', async () => {
    const source = [message('m1', 'assistant', [text('visible evidence')])];
    const cases: Array<[string, (json: string) => string, 'generated' | 'fallback']> = [
      ['bare', (json) => json, 'generated'],
      ['fenced', (json) => `\`\`\`json\n${json}\n\`\`\``, 'generated'],
      ['prose before', (json) => `Here you go: ${json}`, 'fallback'],
      ['prose after', (json) => `${json}\nHope that helps.`, 'fallback'],
      ['two fences', (json) => `\`\`\`json\n${json}\n\`\`\`\n\`\`\`json\n${json}\n\`\`\``, 'fallback'],
    ];

    for (const [name, wrap, cardsSource] of cases) {
      const setup = fixtureFor(source, {
        generate: (request) => request.kind === 'map'
          ? { reply: { text: wrap(JSON.stringify(semanticMap(request))), observed: OBSERVED } }
          : undefined,
      });
      const result = await execute(toolsFor(setup), 'hive_task_trace', { task_id: 'child', recovery: true });

      expect(result.recovery.cards_source, name).toBe(cardsSource);
      if (cardsSource === 'fallback') expect(result.recovery.failures[0].diagnostics[0].code, name).toBe('not_json');
    }
  });

  it('reports the observed provider, model, and variant from the generation and ignores unsafe identities', async () => {
    const source = [message('m1', 'assistant', [text('visible evidence')])];
    const setup = fixtureFor(source, {
      generate: (request) => ({
        reply: {
          text: JSON.stringify(request.kind === 'map' ? semanticMap(request) : { kind: 'reduce', semantic: semanticReduction(request.step_count) }),
          observed: { providerID: 'real-provider', modelID: 'real-model', variant: 'real variant\nwith newline' },
        },
      }),
    });
    const result = await execute(toolsFor(setup), 'hive_task_trace', { task_id: 'child', recovery: true });

    expect(result.recovery.model).toEqual({
      requested: { model: 'requested/model', variant: 'high', source: 'configured' },
      observed: { model: 'real-provider/real-model' },
    });
  });

  it('does not generate when provider metadata shows the configured variant is not offered', async () => {
    const source = [message('m1', 'assistant', [text('visible evidence')])];
    const setup = fixtureFor(source, { metadata: () => ({ limit: { context: 10_000 }, variants: ['low'] }) });
    const result = await execute(toolsFor(setup), 'hive_task_trace', { task_id: 'child', recovery: true });

    expect(setup.calls.filter((call) => call.method === 'generate')).toHaveLength(0);
    expect(setup.calls.filter((call) => call.method === 'create')).toHaveLength(0);
    expect(result.recovery).toMatchObject({ status: 'partial', cards_source: 'fallback', phases_source: 'fallback' });
    expect(result.recovery.failures[0]).toMatchObject({ reasons: ['summarizer_unavailable'], diagnostics: [{ code: 'variant_unavailable' }] });
    expect(result.recovery.model.observed).toBeUndefined();
  });

  it('still sends the configured variant when provider metadata cannot be read', async () => {
    const source = [message('m1', 'assistant', [text('visible evidence')])];
    const setup = fixtureFor(source, { metadata: () => { throw new Error('metadata unavailable'); } });
    const result = await execute(toolsFor(setup), 'hive_task_trace', { task_id: 'child', recovery: true });

    expect(setup.calls.filter((call) => call.method === 'generate').every((call) => call.input.selection.variant === 'high')).toBe(true);
    expect(result.recovery.status).toBe('complete');
  });

  it('falls back to deterministic phases without generating a reducer request that exceeds the model input budget', async () => {
    const setup = fixtureFor(realisticTrace());
    const result = await execute(toolsFor(setup), 'hive_task_trace', { task_id: 'child', recovery: true });

    expect(requests(setup).map((request) => request.kind)).not.toContain('reduce');
    expect(result.recovery).toMatchObject({ status: 'partial', cards_source: 'generated', phases_source: 'fallback' });
    expect(result.recovery.failures).toEqual([
      { stage: 'reduce', reasons: ['summarizer_unavailable'], diagnostics: [{ code: 'request_too_large', bytes: expect.any(Number) }] },
    ]);
    expect(setup.calls.filter((call) => call.method === 'remove')).toHaveLength(setup.calls.filter((call) => call.method === 'create').length);
  });

  it('accepts the explicit empty card for steps without observed or plaintext-reasoning evidence and rejects invented content', async () => {
    const source = [
      message('m1', 'assistant', [compaction()]),
      message('m2', 'assistant', [reasoning()]),
      message('m3', 'assistant', [text('visible evidence')]),
    ];
    const setup = fixtureFor(source);
    const result = await execute(toolsFor(setup), 'hive_task_trace', { task_id: 'child', recovery: true });
    const map = requests(setup).find((request) => request.kind === 'map');

    expect(map.fragments.map((fragment: any) => fragment.step)).toEqual(sourceSteps(1, result.source.steps));
    expect(result.recovery).toMatchObject({ status: 'complete', cards_source: 'generated', failures: [] });
    expect(result.semantic.phases.flatMap((phase: any) => sourceSteps(phase.range[0], phase.range[1]))).toEqual(sourceSteps(1, result.source.steps));
  });

  it('guards self recovery before model work while allowing self forensic inspection', async () => {
    const setup = fixtureFor([message('m1', 'assistant', [text('done')])], { runtime: 'busy' });
    const tools = toolsFor(setup);
    const result = await execute(tools, 'hive_task_trace', { task_id: 'child', recovery: true }, 'child');
    const inspection = await execute(tools, 'hive_task_trace', { task_id: 'child' }, 'child');

    expect(result.target).toEqual({ id: 'child', relationship: 'self' });
    expect(result.recovery).toMatchObject({
      status: 'unavailable',
      failures: [{ stage: 'eligibility', reasons: ['self_recovery_not_allowed'] }],
    });
    expect(inspection).toMatchObject({ ok: true, target: { id: 'child', relationship: 'self' } });
    expect(setup.calls.filter((call) => call.method === 'create')).toHaveLength(0);
    expect(setup.calls.filter((call) => call.method === 'generate')).toHaveLength(0);
  });

  it('preserves direct-child fresh-task guidance and forces other sessions to inspect-only', async () => {
    const source = [message('m1', 'assistant', [text('unfinished work')])];
    for (const [parentID, relationship, action] of [
      ['parent', 'direct_child', 'launch_fresh_task'],
      ['another-parent', 'other_session', 'inspect'],
      [null, 'other_session', 'inspect'],
    ] as const) {
      const setup = fixtureFor(source, {
        parentID,
        generate: (request) => request.kind === 'reduce'
          ? {
              kind: 'reduce',
              semantic: semanticReduction(1, {
                completed: [],
                unfinished: [{ claim: 'Finish the implementation.', source_steps: [1] }],
                safest_next_action: {
                  action: 'launch_fresh_task',
                  context: 'Continue from the recovered state.',
                  source_steps: [1],
                },
              }),
            }
          : undefined,
      });
      const result = await execute(toolsFor(setup), 'hive_task_trace', { task_id: 'child', recovery: true });

      expect(result.target).toEqual({ id: 'child', relationship });
      expect(result.semantic.safest_next_action.action).toBe(action);
      expect(result.semantic.safest_next_action.source_steps).toEqual([1]);
      if (action === 'inspect') expect(result.semantic.safest_next_action.context).toBeNull();
      for (const call of setup.calls.filter((entry) => ['generate', 'remove'].includes(entry.method))) {
        expect(call.input.sessionID).not.toBe('child');
      }
    }
  });

  it('rejects a summarizer session ID collision before generating or cleanup touches the inspected session', async () => {
    const source = [message('m1', 'assistant', [text('done')])];
    const setup = fixtureFor(source, { create: () => 'child' });
    const result = await execute(toolsFor(setup), 'hive_task_trace', { task_id: 'child', recovery: true });

    expect(result.recovery).toMatchObject({
      status: 'unavailable',
      failures: [{ stage: 'map', range: [1, 1], reasons: ['summarizer_id_collision'] }],
    });
    expect(result.semantic).toBeNull();
    expect(setup.calls.filter((call) => call.method === 'generate')).toHaveLength(0);
    expect(setup.calls.filter((call) => call.method === 'remove').map((call) => call.input.sessionID)).toEqual(['summary-1']);
  });

  it('reports a session the host created under another ID as an unconfirmed cleanup without generating on it', async () => {
    const setup = fixtureFor([message('m1', 'assistant', [text('done')])], { create: () => 'unexpected' });
    const ephemeral = new Set<string>();
    const result = await execute(toolsFor(setup, ephemeral), 'hive_task_trace', { task_id: 'child', recovery: true });

    expect(result.recovery.failures[0]).toMatchObject({ stage: 'map', reasons: ['summarizer_unavailable', 'ephemeral_cleanup_failed'] });
    expect(setup.calls.filter((call) => call.method === 'generate')).toHaveLength(0);
    expect(setup.calls.filter((call) => call.method === 'remove').map((call) => call.input.sessionID)).toEqual(['summary-1']);
    expect(ephemeral).toEqual(new Set(['unexpected']));
  });

  it('discards recovery when source or target status changes during model work', async () => {
    const source = [message('m1', 'assistant', [text('done')])];
    const changedSource = fixtureFor(source, {
      mutateMessages: (reads) => reads === 1 ? source : [message('m1', 'assistant', [text('done later')])],
    });
    const becameActive = fixtureFor(source, { runtime: (reads) => (reads === 1 ? 'idle' : 'busy') });
    const lostStatus = fixtureFor(source, { runtime: (reads) => (reads === 1 ? 'idle' : undefined) });

    for (const [setup, reason] of [
      [changedSource, 'source_changed_after_recovery'],
      [becameActive, 'runtime_active_after_recovery'],
      [lostStatus, 'status_unavailable_after_recovery'],
    ] as const) {
      const result = await execute(toolsFor(setup), 'hive_task_trace', { task_id: 'child', recovery: true });
      expect(result.recovery).toMatchObject({
        status: 'unavailable',
        failures: [{ stage: 'freshness', reasons: [reason] }],
      });
      expect(result.semantic).toBeNull();
      expect(setup.calls.filter((call) => call.method === 'create').length).toBeGreaterThan(0);
      expect(setup.calls.filter((call) => call.method === 'readSource')).toHaveLength(2);
      expect(setup.calls.filter((call) => call.method === 'readRuntime')).toHaveLength(2);
    }
  });

  it('keeps recovery v2 content IDs readable with reauthorization, staleness checks, and UTF-8-safe 8 KiB chunks', async () => {
    const large = `start-${'🙂'.repeat(5000)}-end`;
    const source = [
      message('m1', 'user', [text(large), reasoning('private')]),
      message('m2', 'assistant', [text('done')]),
    ];
    const setup = fixtureFor(source, {
      mutateMessages: (reads) => reads <= 4 ? source : [message('m1', 'user', [text(`${large}changed`)])],
    });
    const tools = toolsFor(setup);
    const recovered = await execute(tools, 'hive_task_trace', { task_id: 'child', recovery: true });
    const contentID = recovered.task_instruction.text.content_id;
    const first = await execute(tools, 'hive_task_trace_content', { task_id: 'child', content_id: contentID });
    const second = await execute(tools, 'hive_task_trace_content', { task_id: 'child', content_id: contentID, offset: first.next_offset });
    const stale = await execute(tools, 'hive_task_trace_content', { task_id: 'child', content_id: contentID });

    expect(first).toMatchObject({ ok: true, version: 2, task_id: 'child', offset: 0, bytes: Buffer.byteLength(large), sha256: expect.any(String) });
    expect(Buffer.byteLength(first.content)).toBeLessThanOrEqual(8192);
    expect(first.content).not.toContain('\uFFFD');
    expect(second.offset).toBe(first.next_offset);
    expect(second.content).not.toContain('\uFFFD');
    expect(stale).toEqual({ ok: false, reason: 'stale_or_not_found' });
    expect(setup.calls.filter((call) => call.method === 'readSource')).toHaveLength(5);
    expect(setup.calls.filter((call) => call.method === 'resolveTarget')).toHaveLength(5);

    const decoded = JSON.parse(Buffer.from(contentID, 'base64url').toString('utf8'));
    expect(decoded).toEqual([2, 0, 0, 1, Buffer.byteLength(large), expect.any(String)]);
    const reasoningLocator = Buffer.from(JSON.stringify([2, 0, 1, 7, 7, 'a'.repeat(43)])).toString('base64url');
    expect(await execute(tools, 'hive_task_trace_content', { task_id: 'child', content_id: reasoningLocator })).toEqual({ ok: false, reason: 'invalid_content_id' });
  });
});

describe('task trace summarizer model selection', () => {
  const finished = (marker: string) => [
    message('u1', 'user', [text(`Implement task ${marker}.`)]),
    message('a1', 'assistant', [text('Implemented and verified.')]),
  ];
  const offered: Record<string, string[]> = { 'requested/model': ['high'], 'cp/cm': ['max'], 'bp/bm': ['low'] };
  const metadata = (model: ModelSelection) => {
    const variants = offered[`${model.providerID}/${model.modelID}`];
    return variants ? { limit: { context: 10_000 }, variants } : undefined;
  };
  const generations = (setup: Fixture) => setup.calls.filter((call) => call.method === 'generate').map((call) => {
    const { providerID, modelID, variant } = call.input.selection;
    return { providerID, modelID, variant };
  });

  it('with no summarizer settings, generates every stage on the caller session model and variant', async () => {
    const setup = fixtureFor(finished('alpha'), { metadata, selections: { parent: { providerID: 'cp', modelID: 'cm', variant: 'max' } } });
    const result = await execute(toolsFor(setup, new Set(), {}), 'hive_task_trace', { task_id: 'child', recovery: true });

    expect(generations(setup)).toEqual([
      { providerID: 'cp', modelID: 'cm', variant: 'max' },
      { providerID: 'cp', modelID: 'cm', variant: 'max' },
    ]);
    expect(setup.calls.find((call) => call.method === 'callerSelection')!.input).toMatchObject({ callerSessionID: 'parent' });
    expect(result.recovery).toMatchObject({ status: 'complete', model: { requested: { model: 'cp/cm', variant: 'max', source: 'caller' } } });
  });

  it('uses a configured model alone without the caller variant, and a configured pair as given', async () => {
    for (const [summarizer, expected] of [
      [{ model: 'requested/model' }, { providerID: 'requested', modelID: 'model', variant: undefined }],
      [{ model: 'requested/model', variant: 'high' }, { providerID: 'requested', modelID: 'model', variant: 'high' }],
    ] as const) {
      const setup = fixtureFor(finished('alpha'), { metadata, selections: { parent: { providerID: 'cp', modelID: 'cm', variant: 'max' } } });
      const result = await execute(toolsFor(setup, new Set(), summarizer), 'hive_task_trace', { task_id: 'child', recovery: true });

      expect(generations(setup)).toEqual([expected, expected]);
      expect(setup.calls.some((call) => call.method === 'callerSelection')).toBe(false);
      expect(result.recovery.model.requested).toEqual({ ...summarizer, source: 'configured' });
    }
  });

  it('reports recovery unavailable without guessing a model when the caller selection cannot be read', async () => {
    for (const selection of [new Error('lookup failed'), undefined]) {
      const setup = fixtureFor(finished('alpha'), { metadata, selections: { parent: selection } });
      const result = await execute(toolsFor(setup, new Set(), {}), 'hive_task_trace', { task_id: 'child', recovery: true });

      expect(setup.calls.filter((call) => call.method === 'create' || call.method === 'generate')).toEqual([]);
      expect(result.recovery).toEqual({
        status: 'unavailable',
        scope: null,
        failures: [{ stage: 'model', reasons: ['summarizer_unavailable'], diagnostics: [{ code: 'caller_model_unavailable' }] }],
        model: { requested: { source: 'caller' } },
        cards_source: null,
        phases_source: null,
      });
    }
  });

  it('keeps each of two interleaved callers on its own selection for metadata and every generation', async () => {
    let maps = 0;
    let reduces = 0;
    const setup = fixtureFor([], {
      metadata,
      messagesBySession: { 'child-a': finished('alpha'), 'child-b': finished('beta') },
      sessions: {
        'child-a': { parentID: 'parent-a', directory: '/repo' },
        'child-b': { parentID: 'parent-b', directory: '/repo' },
      },
      selections: {
        'parent-a': { providerID: 'cp', modelID: 'cm', variant: 'max' },
        'parent-b': { providerID: 'bp', modelID: 'bm', variant: 'low' },
      },
      // Each stage waits until both recoveries reach it, so the two callers' map and reduce generations interleave.
      // The map card carries the caller's marker into its reduce request.
      generate: async (request) => {
        if (request.kind === 'map') maps += 1; else reduces += 1;
        while (request.kind === 'map' ? maps < 2 : reduces < 2) await new Promise((resolve) => setTimeout(resolve, 1));
        if (request.kind !== 'map') return undefined;
        const caller = JSON.stringify(request).includes('alpha') ? 'alpha' : 'beta';
        const map = semanticMap(request);
        return { ...map, cards: map.cards.map((card: Record<string, unknown>) => ({ ...card, outcome: `Finished ${caller}.` })) };
      },
    });
    const tools = toolsFor(setup, new Set(), {});

    const [alpha, beta] = await Promise.all([
      execute(tools, 'hive_task_trace', { task_id: 'child-a', recovery: true }, 'parent-a'),
      execute(tools, 'hive_task_trace', { task_id: 'child-b', recovery: true }, 'parent-b'),
    ]);

    expect(alpha.recovery).toMatchObject({ status: 'complete', model: { requested: { model: 'cp/cm', variant: 'max', source: 'caller' } } });
    expect(beta.recovery).toMatchObject({ status: 'complete', model: { requested: { model: 'bp/bm', variant: 'low', source: 'caller' } } });
    const sent = setup.calls.filter((call) => call.method === 'generate').map((call) => {
      const request = JSON.stringify(call.input.request);
      const { providerID, modelID, variant } = call.input.selection;
      return { caller: request.includes('alpha') ? 'alpha' : request.includes('beta') ? 'beta' : 'unknown', providerID, modelID, variant };
    });
    expect(sent.map((entry) => entry.caller).sort()).toEqual(['alpha', 'alpha', 'beta', 'beta']);
    for (const entry of sent) {
      expect(entry).toEqual(entry.caller === 'alpha'
        ? { caller: 'alpha', providerID: 'cp', modelID: 'cm', variant: 'max' }
        : { caller: 'beta', providerID: 'bp', modelID: 'bm', variant: 'low' });
    }
    expect(setup.calls.filter((call) => call.method === 'modelMetadata').map((call) => `${call.input.model.providerID}/${call.input.model.modelID}`).sort())
      .toEqual(['bp/bm', 'cp/cm']);
  });
});

describe('summarizer reply bounds', () => {
  it('bounds a generated reply by bytes and reports blank text', () => {
    const limit = 128 * 1024;
    expect(generatedReply({ text: 'x'.repeat(limit) })).toMatchObject({ text: 'x'.repeat(limit), textParts: 1, bytes: limit });
    const tooLarge = generatedReply({ text: 'x'.repeat(limit + 1) });
    expect(tooLarge).toMatchObject({ issue: 'response_too_large', textParts: 0, bytes: limit });
    expect(tooLarge.text).toBeUndefined();
    expect(generatedReply({ text: ' \n' })).toMatchObject({ issue: 'no_text', textParts: 1 });
    expect(generatedReply({})).toMatchObject({ issue: 'no_text', textParts: 0, bytes: 0 });
  });

  it('reports the failure before an over-limit reply and validates the observed identity', () => {
    expect(generatedReply({ text: 'x'.repeat(128 * 1024 + 1), error: { name: 'APIError', data: { statusCode: 429 } } })).toMatchObject({
      failure: { code: 'provider_error', error: { name: 'APIError', status: 429 } },
      textParts: 0,
    });
    expect(generatedReply({ text: '{}', observed: { providerID: 'p', modelID: 'm', variant: 'bad variant' } }).observed).toEqual({ model: 'p/m' });
    expect(generatedReply({ error: { name: 'APIError' } }).failure).toEqual({ code: 'provider_error', error: { name: 'APIError' } });
  });
});

describe('task trace lifecycle hints', () => {
  it('describes concrete failure triggers and the paged forensic index', () => {
    const tools = toolsFor(fixtureFor([]));
    const description = tools.hive_task_trace.description;
    expect(description).toContain('failed');
    expect(description).toContain('blocked');
    expect(description).toContain('timed out');
    expect(description).toContain('cancelled');
    expect(description).toContain('empty');
    expect(description).toContain('unclear');
    expect(description).toContain('paged forensic v3 index');
    expect(description).toContain('pass the entire coverage.next_cursor string unchanged as cursor');
    expect(description).toContain('passing its events[n].ref as event');
    expect((tools.hive_task_trace.args.cursor as any).description).toContain('passed unchanged');
    expect(description).toContain('read-only');
    expect(tools.hive_task_trace_content.description).toContain('guarded event');
    expect(tools.hive_task_trace_content.description).toContain('v2 content ID');
    expect(description).toContain('visible to the connected runtime');
    expect(description).toContain('finished turn');
  });

  it('keeps the recovery agent name reserved for hidden internal use', () => {
    expect(TASK_TRACE_SUMMARIZER_AGENT).toBe('__hive_task_trace_summarizer');
  });
});
