import { afterEach, describe, expect, it } from 'bun:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { Effect, Scope, Stream } from 'effect';
import type { Plugin } from '@opencode/plugin/effect';
import plugin from '../index.js';

const roots: string[] = [];
const accept = () => Effect.succeed({ dispose: Effect.void });

type Caller = { sessionID?: string; agent?: string };

/**
 * Activates the published plugin entry against a minimal host that keeps the tools it registers, then calls each
 * tool through its own executor. A call that names no session runs in a primary Hive session.
 */
async function fixture() {
  const root = fs.realpathSync(fs.mkdtempSync(`/tmp/hive-plugin-smoke-${process.pid}-`));
  const home = fs.mkdtempSync(`/tmp/hive-plugin-smoke-home-${process.pid}-`);
  roots.push(root, home);
  fs.mkdirSync(path.join(root, '.hive'), { recursive: true });
  const registered = new Map<string, any>();
  const context = {
    location: { directory: root, project: { id: 'plugin-smoke', directory: root, canonical: root } },
    options: {},
    agent: { transform: accept, list: () => Effect.succeed({ data: [] }) },
    skill: { transform: accept, list: () => Effect.succeed({ data: [] }) },
    command: { transform: accept },
    tool: {
      transform: (cb: any) => Effect.sync(() => {
        cb({
          namespace: () => {},
          add: (info: any) => registered.set(info.options?.namespace ? `${info.options.namespace}_${info.name}` : info.name, info),
          update: () => {},
        });
        return { dispose: Effect.void };
      }),
      hook: accept,
    },
    session: { hook: accept, get: ({ sessionID }: { sessionID: string }) => Effect.succeed({ id: sessionID }) },
    event: { subscribe: () => Stream.empty },
    rpc: { register: () => Effect.succeed({ dispose: Effect.void, events: { emit: () => Effect.void } }) },
  } as unknown as Plugin.Context;
  const saved = { HOME: process.env.HOME, XDG_STATE_HOME: process.env.XDG_STATE_HOME, OPENCODE_CONFIG_DIR: process.env.OPENCODE_CONFIG_DIR };
  process.env.HOME = home;
  process.env.XDG_STATE_HOME = path.join(home, '.local', 'state');
  process.env.OPENCODE_CONFIG_DIR = path.join(home, '.config', 'opencode');
  try {
    await Effect.runPromise(plugin.effect(context).pipe(Scope.provide(Effect.runSync(Scope.make()))));
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  const execute = async (name: string, args: Record<string, unknown>, caller: Caller = {}): Promise<string> => {
    const info = registered.get(name);
    if (!info) throw new Error(`${name} is not registered`);
    const result = await Effect.runPromise(info.execute(args, {
      sessionID: caller.sessionID ?? 'primary', agent: caller.agent ?? 'hive-master', messageID: 'message', id: 'call', progress: () => Effect.void,
    }));
    return (result as { content: string }).content;
  };
  const tool = new Proxy({}, { get: (_target, name: string) => ({ execute: (args: Record<string, unknown>, caller?: Caller) => execute(name, args, caller) }) }) as
    Record<string, { execute: (args: Record<string, unknown>, caller?: Caller) => Promise<string> }>;
  return { root, hooks: { tool }, context: { sessionID: 'primary', agent: 'hive-master' } };
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('plugin smoke through the v2 entry', () => {
  it('persists worker-authored reports without changing status and appends the primary closure report', async () => {
    const { hooks, context } = await fixture();
    const update = async (args: Record<string, unknown>) => JSON.parse(await hooks.tool!.hive_task_update.execute({ feature: 'reports', ...args }, context));
    await hooks.tool!.hive_feature_create.execute({ name: 'reports' }, context);
    const task = await hooks.tool!.hive_task_create.execute({ feature: 'reports', name: 'Report task' }, context);
    expect((await update({ task, status: 'in_progress', summary: 'Dispatched' })).status).toBe('in_progress');

    const workerReport = 'Author: forager-worker; basis: direct implementation\n\n# Report\n\nPassed.';
    const authored = await update({ task, report: workerReport, handoff: 'Next task reads the new contract.' });
    expect(authored).toMatchObject({ status: 'in_progress', summary: 'Dispatched' });
    expect(authored.reportPath).toMatch(/reports\/1\.md$/);
    const taskPath = path.dirname(path.dirname(authored.reportPath));
    expect(fs.readFileSync(authored.reportPath, 'utf8')).toBe(workerReport);
    expect(fs.readFileSync(path.join(taskPath, 'report.md'), 'utf8')).toBe(workerReport);
    expect(fs.readFileSync(authored.handoffPath, 'utf8')).toBe('Next task reads the new contract.');
    expect(fs.readFileSync(path.join(taskPath, 'status.json'), 'utf8')).not.toContain('Passed.');

    const closed = await update({ task, status: 'done', summary: 'Merged', report: 'Author: swarm-orchestrator; basis: merge and integrated checks\n\nClosure cites reports/1.md.' });
    expect(closed.status).toBe('done');
    expect(closed.reportPath).toMatch(/reports\/2\.md$/);
    expect(fs.readdirSync(path.join(taskPath, 'reports')).sort()).toEqual(['1.md', '2.md']);
    expect(fs.readFileSync(authored.reportPath, 'utf8')).toBe(workerReport);
    expect(fs.readFileSync(authored.handoffPath, 'utf8')).toBe('Next task reads the new contract.');
  });

  it('keeps explicit null selection from falling back to the sole live feature', async () => {
    const { hooks, context } = await fixture();
    await hooks.tool!.hive_feature_create.execute({ name: 'sole' }, context);
    await hooks.tool!.hive_feature_select.execute({ feature: null }, context);
    await expect(hooks.tool!.hive_plan_read.execute({}, context)).rejects.toThrow(/Feature is required/);
  });

  it('returns a success response when approving the selected plan', async () => {
    const { hooks, context } = await fixture();
    await hooks.tool!.hive_feature_create.execute({ name: 'approval-response' }, context);
    await hooks.tool!.hive_feature_select.execute({ feature: 'approval-response' }, context);
    await hooks.tool!.hive_plan_write.execute({ content: '# Plan\n' }, context);

    const approval = await hooks.tool!.hive_plan_approve.execute({}, context);
    expect(approval).not.toBeUndefined();
    const plan = JSON.parse(await hooks.tool!.hive_plan_read.execute({}, context));
    expect(JSON.parse(approval)).toEqual({ success: true, feature: 'approval-response', approvalPersisted: true, revision: plan.revision, contentHash: plan.contentHash, planSync: plan.planSync });
    expect(plan.status).toBe('approved');
  });

  it('uses sourceDirectory on every foreign ad-hoc call and rejects mixed repository selection', async () => {
    const { root, hooks } = await fixture();
    const source = fs.mkdtempSync(`/tmp/hive-plugin-foreign-${process.pid}-`);
    roots.push(source);
    execFileSync('git', ['init'], { cwd: source });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: source });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: source });
    fs.writeFileSync(path.join(source, 'tracked.txt'), 'base\n');
    execFileSync('git', ['add', '.'], { cwd: source });
    execFileSync('git', ['commit', '-m', 'test: base'], { cwd: source });

    const created = JSON.parse(await hooks.tool!.hive_adhoc_worktree_create.execute({ runId: 'foreign', sourceDirectory: source }, {}));
    expect(created.path).toContain(path.join(root, '.hive', '.worktrees', 'adhoc', 'foreign'));
    const inspected = JSON.parse(await hooks.tool!.hive_adhoc_worktree_inspect.execute({ runId: 'foreign', sourceDirectory: source }, {}));
    expect(inspected.commit).toBe(created.commit);
    await expect(hooks.tool!.hive_adhoc_worktree_create.execute({ runId: 'foreign-mixed', sourceDirectory: source, repoIds: ['root'] }, {})).rejects.toThrow(/cannot be combined/);
    await expect(hooks.tool!.hive_adhoc_worktree_inspect.execute({ runId: 'foreign', sourceDirectory: source, repoIds: ['root'] }, {})).rejects.toThrow(/cannot be combined/);
    fs.writeFileSync(path.join(created.path, 'tracked.txt'), 'changed\n');
    execFileSync('git', ['add', '.'], { cwd: created.path });
    execFileSync('git', ['commit', '-m', 'test: move source', '-m', 'Exercise caller-supplied source pin validation.'], { cwd: created.path });
    await expect(hooks.tool!.hive_adhoc_worktree_merge.execute({ runId: 'foreign', sourceDirectory: source, historyIntent: 'rewrite-private', sourceCommit: created.commit, message: 'test: merge\n\nMerge candidate.' }, {})).rejects.toThrow(/does not match/);
    const cleaned = JSON.parse(await hooks.tool!.hive_adhoc_worktree_cleanup.execute({ runId: 'foreign', sourceDirectory: source, discard: true, deleteBranch: true }, {}));
    expect(cleaned.cleanup.outcome).toBe('complete');
    await expect(hooks.tool!.hive_adhoc_worktree_inspect.execute({ runId: 'foreign', sourceDirectory: '.' }, {})).rejects.toThrow(/must be absolute/);
    await expect(hooks.tool!.hive_adhoc_worktree_create.execute({ runId: 'relative-create', sourceDirectory: '.' }, {})).rejects.toThrow(/must be absolute/);
    await expect(hooks.tool!.hive_adhoc_worktree_create.execute({ runId: 'missing-create', sourceDirectory: path.join(source, 'missing') }, {})).rejects.toThrow();
  });

  it('creates a native single-root worktree from the repository status selection', async () => {
    const { root, hooks } = await fixture();
    execFileSync('git', ['init'], { cwd: root });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root });
    fs.writeFileSync(path.join(root, 'tracked.txt'), 'base\n');
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync('git', ['commit', '-m', 'test: base'], { cwd: root });

    const status = JSON.parse(await hooks.tool!.hive_repositories_status.execute({}, {}));
    const alias = path.join('/tmp', `hive-plugin-root-alias-${process.pid}-${Date.now()}`);
    fs.symlinkSync(root, alias, 'dir');
    roots.push(alias);
    const created = JSON.parse(await hooks.tool!.hive_adhoc_worktree_create.execute({
      runId: 'status-root',
      repoIds: status.repositories.map(({ id }: { id: string }) => id),
      sourceDirectory: alias,
    }, {}));

    expect(status.mode).toBe('legacy-root');
    expect(created.mode).toBe('adhoc-single');
    expect(created.path).toBe(path.join(root, '.hive', '.worktrees', 'adhoc', 'status-root'));
  });

  it('captures an explicit foreign-directory snapshot without consuming project topology', async () => {
    const { hooks } = await fixture();
    const source = fs.mkdtempSync(`/tmp/hive-plugin-snapshot-${process.pid}-`);
    roots.push(source);
    execFileSync('git', ['init'], { cwd: source });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: source });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: source });
    fs.writeFileSync(path.join(source, 'tracked.txt'), 'base\n');
    execFileSync('git', ['add', '.'], { cwd: source });
    execFileSync('git', ['commit', '-m', 'test: base'], { cwd: source });
    const snapshot = JSON.parse(await hooks.tool!.hive_git_snapshot.execute({ directory: source }, {}));
    expect(snapshot.snapshots[0].snapshot.repository.root).toBe(fs.realpathSync(source));
    const mixed = JSON.parse(await hooks.tool!.hive_git_snapshot.execute({ directory: source, repositoryIds: ['root'] }, {}));
    expect(mixed).toMatchObject({ schema: 'hive-git-snapshot/v1', status: 'failed' });
    const relative = JSON.parse(await hooks.tool!.hive_git_snapshot.execute({ directory: '.' }, {}));
    expect(relative).toMatchObject({ schema: 'hive-git-snapshot/v1', status: 'failed' });
  });

  it('refuses worktree mutations behind a pre-native operation lock until a primary acknowledges it', async () => {
    const { root, hooks, context } = await fixture();
    execFileSync('git', ['init', '-b', 'main'], { cwd: root });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root });
    fs.writeFileSync(path.join(root, '.gitignore'), '.hive/\n');
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync('git', ['commit', '-m', 'test: base'], { cwd: root });
    await hooks.tool!.hive_adhoc_worktree_create.execute({ runId: 'guarded' }, context);
    // The name a pre-native host gave the lock of this repository's Git common directory.
    const name = createHash('sha256').update(fs.realpathSync(path.join(root, '.git'))).digest('hex');
    const legacyLock = path.join(root, '.hive', '.operation-locks', `${name}.lock`);
    fs.mkdirSync(path.dirname(legacyLock), { recursive: true });
    fs.writeFileSync(legacyLock, JSON.stringify({ pid: 3858212 }));

    const inspected = JSON.parse(await hooks.tool!.hive_adhoc_worktree_inspect.execute({ runId: 'guarded' }, context));
    expect(inspected.pendingOperations).toEqual([expect.objectContaining({ operationId: `legacy:${name}`, state: 'legacy_lock' })]);
    await expect(hooks.tool!.hive_adhoc_worktree_cleanup.execute({ runId: 'guarded', deleteBranch: true }, context)).rejects.toThrow(/refused before any effect/);

    const listed = JSON.parse(await hooks.tool!.hive_worktree_recover.execute({}, context));
    expect(listed.pendingOperations.map((entry: any) => entry.operationId)).toEqual([`legacy:${name}`]);
    const [entry] = listed.pendingOperations;
    const unattested = JSON.parse(await hooks.tool!.hive_worktree_recover.execute({ operationId: entry.operationId, markerDigest: entry.markerDigest, observedStateDigest: entry.observedStateDigest }, context));
    expect(unattested).toMatchObject({ success: false, reason: 'attestation_required' });
    const recovered = JSON.parse(await hooks.tool!.hive_worktree_recover.execute({
      operationId: entry.operationId, markerDigest: entry.markerDigest, observedStateDigest: entry.observedStateDigest, mutatorsStopped: true,
    }, context));
    expect(recovered).toEqual({ success: true, operationId: entry.operationId, state: 'legacy_lock', cleared: [legacyLock], replayed: false });
    const cleaned = JSON.parse(await hooks.tool!.hive_adhoc_worktree_cleanup.execute({ runId: 'guarded', deleteBranch: true }, context));
    expect(cleaned.cleanup.outcome).toBe('complete');
  });

  it('validates manifest repository selections and snapshots all repositories by default', async () => {
    const { root, hooks } = await fixture();
    for (const id of ['api', 'web']) {
      const repository = path.join(root, id);
      fs.mkdirSync(repository);
      execFileSync('git', ['init'], { cwd: repository });
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repository });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repository });
      fs.writeFileSync(path.join(repository, 'tracked.txt'), `${id}\n`);
      execFileSync('git', ['add', '.'], { cwd: repository });
      execFileSync('git', ['commit', '-m', `test: ${id}`], { cwd: repository });
    }
    fs.writeFileSync(path.join(root, '.hive', 'repositories.json'), JSON.stringify({
      schemaVersion: 1,
      repositories: [{ id: 'api', path: 'api' }, { id: 'web', path: 'web' }],
    }));

    const alias = path.join('/tmp', `hive-plugin-manifest-root-alias-${process.pid}-${Date.now()}`);
    fs.symlinkSync(root, alias, 'dir');
    roots.push(alias);
    const created = JSON.parse(await hooks.tool!.hive_adhoc_worktree_create.execute({
      runId: 'manifest-root',
      repoIds: ['api'],
      sourceDirectory: alias,
    }, {}));
    expect(created.mode).toBe('adhoc-composite');
    expect(created.repos.api).toBeDefined();
    const cleaned = JSON.parse(await hooks.tool!.hive_adhoc_worktree_cleanup.execute({ runId: 'manifest-root', discard: true, deleteBranch: true }, {}));
    expect(cleaned.cleanup.outcome).toBe('complete');
    await expect(hooks.tool!.hive_adhoc_worktree_create.execute({
      runId: 'manifest-member',
      repoIds: ['api'],
      sourceDirectory: path.join(root, 'api'),
    }, {})).rejects.toThrow(/cannot be combined/);

    const all = JSON.parse(await hooks.tool!.hive_git_snapshot.execute({}, {}));
    expect(all.status).toBe('ready');
    expect(all.snapshots.map((entry: any) => entry.repositoryId).sort()).toEqual(['api', 'web']);
    for (const repositoryIds of [[], ['api', 'api'], ['missing']]) {
      const failed = JSON.parse(await hooks.tool!.hive_git_snapshot.execute({ repositoryIds }, {}));
      expect(failed.status).toBe('failed');
      expect(failed.snapshots).toBeUndefined();
    }
  });
});
