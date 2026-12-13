import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import simpleGit, { type SimpleGit } from 'simple-git';
import { AdhocWorktreeService } from './adhocWorktreeService';
import { readCheckoutBrief } from './checkoutBrief';
import { CheckoutInspector } from './checkoutInspector';
import { FeatureService } from './featureService';
import { readRetainedCheckoutRecord, RetainedCheckoutError } from './retainedCheckout';
import { RetainedCheckoutService } from './retainedCheckoutService';
import { RepositoryManifestService } from './repositoryManifestService';
import { RepositoryService } from './repositoryService';
import { getFeaturePath } from '../utils/paths';
import { TaskService } from './taskService';
import { WorktreeService } from './worktreeService';
import { trustedGitCommonDirectory } from './worktreeLinkage';
import { repositoryResourceName } from './worktreeOperation';
import { WorktreeOperationRecoveryRequiredError } from './worktreeOutcome';
import { readWorktreeTargetIdentity } from './worktreeTarget';

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

async function commitFile(git: SimpleGit, cwd: string, file: string, content = `${file}\n`): Promise<string> {
  fs.writeFileSync(path.join(cwd, file), content);
  await git.add([file]);
  await git.commit(`feat: add ${file}\n\nAdd a fixture file for retained checkout tests.`);
  return (await git.revparse(['HEAD'])).trim();
}

async function createFixture(name = 'root') {
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hive-retained-checkout-')));
  tempDirs.push(parent);
  const repoPath = path.join(parent, name);
  await simpleGit().raw(['init', '-b', 'main', repoPath]);
  const git = simpleGit(repoPath);
  await git.raw(['config', 'user.email', 'test@example.com']);
  await git.raw(['config', 'user.name', 'Test User']);
  fs.writeFileSync(path.join(repoPath, '.gitignore'), '.hive/\nbuild/\n');
  await git.add(['.gitignore']);
  const base = await commitFile(git, repoPath, 'tracked.txt', 'base\n');
  const hiveDir = path.join(repoPath, '.hive');
  return {
    repoPath,
    hiveDir,
    git,
    base,
    checkouts: new RetainedCheckoutService({ baseDir: repoPath, hiveDir }),
    adhoc: new AdhocWorktreeService({ baseDir: repoPath, hiveDir }),
  };
}

async function rejection(promise: Promise<unknown>): Promise<Error> {
  const error = await promise.then(() => null, (failure: unknown) => failure);
  expect(error).toBeInstanceOf(Error);
  return error as Error;
}

describe('RetainedCheckoutService', () => {
  it('keeps legacy checkout records and worker bindings operational alongside directory-based IDs', async () => {
    const fx = await createFixture('Agent Hive!');
    const config = { baseDir: fx.repoPath, hiveDir: fx.hiveDir };
    const previous = { ...config, repositoryResolver: () => [{ id: 'root', path: fx.repoPath, root: fx.repoPath }] };
    const legacy = new RetainedCheckoutService(previous);
    const request = { id: 'root/feature', branch: 'feature', baseRef: 'main' };
    const feature = await legacy.create(request);
    const main = await legacy.register({ id: 'root/main' });
    const head = await readWorktreeTargetIdentity(feature.path);
    await legacy.setReadiness(feature.id, head, { state: 'ready', nextTarget: main.id });
    await new AdhocWorktreeService(previous).create({ runId: 'old', target: feature.id });

    const inspector = new CheckoutInspector(config);
    const [repo] = (await inspector.inspectProject()).repositories;
    expect(repo).toMatchObject({ id: 'agent-hive', checkouts: [{ id: feature.id, head }, { id: main.id }], workers: [{ target: { id: feature.id } }] });
    expect(await fx.adhoc.inspect('old')).toMatchObject({ repoId: 'root', targetBinding: { id: feature.id, status: 'ok' } });
    expect((await fx.checkouts.create(request)).id).toBe(feature.id);
    expect(await fx.checkouts.register({ id: main.id })).toEqual(main);
    expect(await readCheckoutBrief(config, { id: feature.id })).toMatchObject({ destination: { id: main.id }, comparison: { status: 'resolved' } });
    await expect(fx.checkouts.create({ ...request, id: 'root/new' })).rejects.toThrow('agent-hive/new');
    await expect(fx.checkouts.register({ id: 'root/new' })).rejects.toThrow('agent-hive/new');
    await expect(fx.checkouts.register({ id: 'agent-hive/main' })).rejects.toThrow('already registered as root/main');
    await simpleGit(feature.path).raw(['switch', '--detach']);
    await expect(fx.checkouts.create({ id: 'agent-hive/duplicate', branch: 'feature' })).rejects.toThrow('root/feature');
    await simpleGit(feature.path).raw(['switch', 'feature']);

    const next = await fx.checkouts.create({ id: 'agent-hive/next', branch: 'next', baseRef: 'main' });
    expect(next.path).toBe(path.join(fx.hiveDir, 'checkouts', 'agent-hive', 'next'));
    await fx.checkouts.setReadiness(feature.id, head, { state: 'ready', nextTarget: next.id });
    expect((await readCheckoutBrief(config, { id: feature.id })).destination?.id).toBe(next.id);
    expect(await fx.adhoc.create({ runId: 'new', target: feature.id })).toMatchObject({ repoId: 'root', targetBinding: { id: feature.id } });
    for (const run of ['new', 'old']) expect(await fx.adhoc.cleanup(run, true)).toMatchObject({ cleanup: { outcome: 'complete' } });
    expect(await fx.checkouts.cleanup(feature.id, { expected: head, deleteBranch: { containedIn: next.id } })).toMatchObject({ worktreeRemoved: true, branchDeleted: true, recordRemoved: true });
  });

  it('keeps legacy root and directory-named checkouts resolvable, inspectable, targetable and removable after adopting the discovered manifest', async () => {
    const fx = await createFixture('Agent Hive!');
    const previous = { baseDir: fx.repoPath, hiveDir: fx.hiveDir, repositoryResolver: () => [{ id: 'root', path: fx.repoPath, root: fx.repoPath }] };
    const legacy = await new RetainedCheckoutService(previous).create({ id: 'root/x', branch: 'x', baseRef: 'main' });
    await new RetainedCheckoutService(previous).create({ id: 'root/release', branch: 'release', baseRef: 'main' });
    const named = await fx.checkouts.create({ id: 'agent-hive/y', branch: 'y', baseRef: 'main' });
    // A nested repository named `root` must not take the legacy namespace from the project-root repository.
    execFileSync('git', ['init', '-q', path.join(fx.repoPath, 'root')]);
    fs.appendFileSync(path.join(fx.repoPath, '.git', 'info', 'exclude'), '/root/\n');

    const originalHome = process.env.HOME;
    process.env.HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-retained-home-'));
    tempDirs.push(process.env.HOME);
    try {
      const manifest = new RepositoryManifestService(fx.repoPath);
      const { candidates } = manifest.discover();
      const discovered = candidates.map(({ id, path: repositoryPath }) => ({ id, path: repositoryPath }));
      expect(discovered).toEqual([{ id: 'agent-hive', path: '.' }, { id: 'root-2', path: './root' }]);
      manifest.add(discovered);
      expect(manifest.getStatus()).toMatchObject({ mode: 'manifest', repositories: discovered });

      const config = { baseDir: fx.repoPath, hiveDir: fx.hiveDir, repositoryResolver: manifest };
      const checkouts = new RetainedCheckoutService(config);
      const adhoc = new AdhocWorktreeService(config);
      const legacyHead = await readWorktreeTargetIdentity(legacy.path);
      const namedHead = await readWorktreeTargetIdentity(named.path);
      await checkouts.setReadiness(legacy.id, legacyHead, { state: 'ready', nextTarget: named.id });
      expect((await readCheckoutBrief(config, { id: legacy.id })).destination?.id).toBe(named.id);
      const repo = (await new CheckoutInspector(config).inspectProject()).repositories.find((candidate) => candidate.id === 'agent-hive');
      expect(repo).toMatchObject({ id: 'agent-hive', implicit: false });
      expect(repo!.checkouts.map((checkout) => checkout.id).sort()).toEqual([named.id, 'root/release', legacy.id].sort());

      expect(await adhoc.create({ runId: 'legacy', target: legacy.id, repoIds: ['agent-hive'] })).toMatchObject({ targetBinding: { id: legacy.id } });
      new FeatureService(fx.repoPath).create('demo');
      const task = new TaskService(fx.repoPath).create('demo', 'Release', undefined, { target: 'root/release', repoIds: ['agent-hive'] });
      expect(await new WorktreeService(config).create('demo', task)).toMatchObject({ targetBinding: { id: 'root/release' } });

      expect(await adhoc.cleanup('legacy', true)).toMatchObject({ cleanup: { outcome: 'complete' } });
      expect(await checkouts.cleanup(legacy.id, { expected: legacyHead, deleteBranch: { containedIn: named.id } })).toMatchObject({ worktreeRemoved: true, branchDeleted: true, recordRemoved: true });
      expect(await checkouts.cleanup(named.id, { expected: namedHead })).toMatchObject({ worktreeRemoved: true, recordRemoved: true });
    } finally {
      process.env.HOME = originalHome;
    }
  });

  it.each(['discard', 'containedIn'] as const)('refuses %s for a missing checkout even in a clone with the same branch tip', async (decision) => {
    const fx = await createFixture('app');
    const release = await fx.checkouts.create({ id: 'app/release', branch: 'release', baseRef: 'main' });
    await fx.git.raw(['worktree', 'remove', release.path]);
    const nested = path.join(fx.repoPath, 'nested');
    await fx.git.raw(['clone', '--quiet', fx.repoPath, nested]);
    const clone = simpleGit(nested);
    await clone.raw(['branch', 'release', fx.base]);
    // An already redirected manifest: even perfect containment in this repository proves nothing about the missing checkout.
    const repositories = new RepositoryService(fx.repoPath).resolveManifest([{ id: 'suite', path: '.' }, { id: 'app', path: './nested' }]);
    const checkouts = new RetainedCheckoutService({ baseDir: fx.repoPath, hiveDir: fx.hiveDir, repositoryResolver: () => repositories });
    const main = await checkouts.register({ id: 'app/main' });
    const deleteBranch = decision === 'discard' ? { discard: true as const, commit: fx.base } : { containedIn: main.id };
    await expect(checkouts.cleanup(release.id, { expected: null, deleteBranch })).rejects.toMatchObject({ reason: 'binding_mismatch' });
    expect(await readRetainedCheckoutRecord(fx.hiveDir, release.id)).toEqual(release);
    for (const git of [clone, fx.git]) expect((await git.revparse([release.ref])).trim()).toBe(fx.base);
  });

  it('cleans a missing placement by record only, keeping Git registrations', async () => {
    const fx = await createFixture();
    const release = await fx.checkouts.create({ id: 'root/release', branch: 'release', baseRef: 'main' });
    fs.rmSync(release.path, { recursive: true });
    const registrations = await fx.git.raw(['worktree', 'list', '--porcelain']);
    expect(registrations).toContain('prunable');
    const proposal = await fx.checkouts.inspectCleanup(release.id);
    expect(proposal.identity).toBeNull();
    expect(await fx.checkouts.cleanup(release.id, { expected: proposal.identity })).toEqual({
      id: release.id, ownership: 'managed', worktreeRemoved: false, branchDeleted: false, recordRemoved: true,
    });
    expect(await readRetainedCheckoutRecord(fx.hiveDir, release.id)).toBeNull();
    expect(await fx.git.raw(['worktree', 'list', '--porcelain'])).toBe(registrations);
    expect((await fx.git.revparse([release.ref])).trim()).toBe(fx.base);
  });

  it('refuses both branch decisions even in the original repository when only the record survives', async () => {
    const fx = await createFixture();
    const release = await fx.checkouts.create({ id: 'root/release', branch: 'release', baseRef: 'main' });
    const main = await fx.checkouts.register({ id: 'root/main' });
    await fx.git.raw(['worktree', 'remove', release.path]);
    for (const deleteBranch of [{ discard: true, commit: fx.base }, { containedIn: main.id }] as const) {
      await expect(fx.checkouts.cleanup(release.id, { expected: null, deleteBranch })).rejects.toMatchObject({ reason: 'binding_mismatch' });
      expect(await readRetainedCheckoutRecord(fx.hiveDir, release.id)).toEqual(release);
      expect((await fx.git.revparse([release.ref])).trim()).toBe(fx.base);
    }
  });

  it.each([
    { repositories: [{ id: 'suite', path: './src' }] },
    { repositories: [{ id: 'suite', path: '.' }, { id: 'app', path: './nested' }] },
  ])('refuses first adoption that loses a missing checkout namespace: %j', async (proposal) => {
    const repositories = [...proposal.repositories];
    const fx = await createFixture('App');
    const release = await fx.checkouts.create({ id: 'app/release', branch: 'release', baseRef: 'main' });
    await fx.git.raw(['worktree', 'remove', release.path]);
    fs.mkdirSync(path.join(fx.repoPath, 'src'));
    await fx.git.raw(['init', '--quiet', 'nested']);
    const manifest = new RepositoryManifestService(fx.repoPath);
    expect(() => manifest.add(repositories)).toThrow(/checkout.*app/i);
    expect(fs.existsSync(path.join(fx.hiveDir, 'repositories.json'))).toBe(false);
    expect(await readRetainedCheckoutRecord(fx.hiveDir, release.id)).toEqual(release);
    await fx.checkouts.cleanup(release.id, { expected: null });
    expect(manifest.add(repositories).added).toEqual(repositories.map(repo => repo.id));
  });

  it.each(['app', 'root'])('protects saved %s checkouts when the project Git root becomes unreadable', async (id) => {
    const fx = await createFixture('App');
    const checkouts = new RetainedCheckoutService({
      baseDir: fx.repoPath, hiveDir: fx.hiveDir,
      repositoryResolver: () => [{ id, path: fx.repoPath, root: fx.repoPath }],
    });
    await checkouts.register({ id: `${id}/main` });
    const record = path.join(fx.hiveDir, 'checkouts', id, 'main.json');
    const before = fs.readFileSync(record, 'utf8');
    await fx.git.raw(['init', '--quiet', 'nested']);
    fs.renameSync(path.join(fx.repoPath, '.git'), path.join(fx.repoPath, 'offline'));

    const manifest = new RepositoryManifestService(fx.repoPath);
    expect(manifest.getStatus().mode).toBe('missing-manifest');
    expect(() => manifest.add([{ id, path: './nested' }])).toThrow(`Retained checkouts under ${id}/`);
    expect(fs.existsSync(path.join(fx.hiveDir, 'repositories.json'))).toBe(false);
    expect(fs.readFileSync(record, 'utf8')).toBe(before);
  });

  it('keeps the recorded root namespace through first adoption and later additions', async () => {
    const fx = await createFixture('app');
    const previous = { baseDir: fx.repoPath, hiveDir: fx.hiveDir, repositoryResolver: () => [{ id: 'root', path: fx.repoPath, root: fx.repoPath }] };
    const legacy = await new RetainedCheckoutService(previous).register({ id: 'root/main' });
    fs.mkdirSync(path.join(fx.repoPath, 'src'));
    await fx.git.raw(['init', '--quiet', 'nested']);
    const manifest = new RepositoryManifestService(fx.repoPath);
    const project = { id: 'suite', path: './src' };
    const nested = { id: 'root', path: './nested' };
    expect(() => manifest.add([project, nested])).toThrow(/checkout.*root/i);
    const { configPath } = manifest.add([project]);
    const before = fs.readFileSync(configPath, 'utf8');
    expect(() => manifest.add([nested])).toThrow(/checkout.*root/i);
    expect(fs.readFileSync(configPath, 'utf8')).toBe(before);
    expect(await readRetainedCheckoutRecord(fx.hiveDir, legacy.id)).toEqual(legacy);
  });

  it('does not publish a checkout under a namespace lost while Git was creating it', async () => {
    const fx = await createFixture('app');
    const hook = path.join(fx.repoPath, '.git', 'hooks', 'post-checkout');
    const script = path.join(fx.repoPath, '.git', 'adopt.ts');
    fs.writeFileSync(script, `
      import { RepositoryManifestService } from ${JSON.stringify(new URL('./repositoryManifestService.ts', import.meta.url).href)};
      new RepositoryManifestService(${JSON.stringify(fx.repoPath)}).add([{ id: 'suite', path: '.' }]);
    `);
    fs.writeFileSync(hook, `#!/bin/sh\nunset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE\nexec "${process.execPath}" "${script}"\n`, { mode: 0o755 });
    await expect(fx.checkouts.create({ id: 'app/release', branch: 'release', baseRef: 'main' })).rejects.toThrow(/checkout.*app/i);
    const status = new RepositoryManifestService(fx.repoPath).getStatus();
    expect(status.repositories).toMatchObject([{ id: 'suite' }]);
    expect(await readRetainedCheckoutRecord(fx.hiveDir, 'app/release')).toBeNull();
    expect(await fx.git.raw(['worktree', 'list', '--porcelain'])).not.toContain('refs/heads/release');
    expect(await fx.git.raw(['branch', '--list', 'release'])).toBe('');
  });

  it('keeps existing targeted workers bound when a manifest names the project through a subdirectory', async () => {
    const fx = await createFixture('App');
    const config = { baseDir: fx.repoPath, hiveDir: fx.hiveDir };
    const previous = { ...config, repositoryResolver: () => [{ id: 'root', path: fx.repoPath, root: fx.repoPath }] };
    const legacy = await new RetainedCheckoutService(previous).create({ id: 'root/release', branch: 'release', baseRef: 'main' });
    const named = await fx.checkouts.create({ id: 'app/feature', branch: 'feature', baseRef: 'main' });
    const run = await fx.adhoc.create({ runId: 'old', target: named.id });
    new FeatureService(fx.repoPath).create('demo');
    const task = new TaskService(fx.repoPath).create('demo', 'Ship', undefined, { target: legacy.id });
    const worker = await new WorktreeService(previous).create('demo', task);
    const sourceCommit = await commitFile(simpleGit(worker.path), worker.path, 'shipped.txt');

    fs.mkdirSync(path.join(fx.repoPath, 'src'));
    const manifest = new RepositoryManifestService(fx.repoPath);
    manifest.add([{ id: 'app', path: './src' }]);
    const adopted = { ...config, repositoryResolver: manifest };
    const adhoc = new AdhocWorktreeService(adopted);
    const tasks = new WorktreeService(adopted);
    const inspector = new CheckoutInspector(adopted);
    const inspection = await inspector.listWorkers();
    const heads = inspection.workers.map(view => view.head);
    expect(heads.sort()).toEqual([fx.base, sourceCommit].sort());
    expect(await adhoc.inspect('old')).toMatchObject({ targetBinding: { id: named.id, status: 'ok' } });
    expect(await adhoc.create({ runId: 'old', target: named.id })).toMatchObject({ path: run.path });
    await expect(adhoc.create({ runId: 'old', target: named.id, repoIds: ['root'] })).rejects.toThrow(/repoIds/);

    const inspected = (await tasks.inspect('demo', task))!;
    expect(inspected.targetBinding).toMatchObject({ id: legacy.id, status: 'ok' });
    expect(await tasks.merge('demo', task, 'merge', 'feat: ship\n\nIntegrate the existing worker.', {
      historyIntent: 'preserve-source', sourceCommit, expectedTarget: inspected.target!, cleanup: 'worktree+branch',
    })).toMatchObject({ success: true, merged: true, cleanup: { outcome: 'complete' } });
    expect(fs.readFileSync(path.join(legacy.path, 'shipped.txt'), 'utf8')).toBe('shipped.txt\n');

    // A sibling directory in the very same repository is not the recorded root or the configured path.
    const sidecar = `${run.path}.json`;
    const original = fs.readFileSync(sidecar, 'utf8');
    const metadata = JSON.parse(original);
    const other = path.join(fx.repoPath, 'other');
    fs.mkdirSync(other);
    for (const change of [
      { repositoryPath: other },
      { repoId: 'other', target: { ...metadata.target, id: 'other/feature' } },
    ]) {
      fs.writeFileSync(sidecar, JSON.stringify({ ...metadata, ...change }));
      await expect(adhoc.inspect('old')).rejects.toThrow(/repository/);
      expect((await inspector.listWorkers()).workers[0]).toMatchObject({ head: null, error: expect.any(String) });
    }
    fs.writeFileSync(sidecar, original);
    const pointer = path.join(run.path, '.git');
    const originalPointer = fs.readFileSync(pointer);
    fs.copyFileSync(path.join(legacy.path, '.git'), pointer);
    await expect(adhoc.inspect('old')).rejects.toThrow(/backlink/);
    fs.writeFileSync(pointer, originalPointer);

    await simpleGit(run.path).raw(['switch', '--detach']);
    await expect(adhoc.cleanup('old', true)).rejects.toThrow(/branch/);
    await simpleGit(run.path).raw(['switch', run.branch]);
    expect((await adhoc.cleanup('old', false)).cleanup.outcome).toBe('complete');
    expect((await inspector.listWorkers()).workers).toMatchObject([{ retained: { branchCommit: fx.base } }]);
    expect((await adhoc.cleanup('old', true)).cleanup.outcome).toBe('complete');
  }, 30_000);

  it('creates managed checkouts from an explicit base or an existing branch and registers the configured root', async () => {
    const fx = await createFixture();
    await fx.git.raw(['branch', 'existing']);

    const created = await fx.checkouts.create({ id: 'root/feature', branch: 'feat/x', baseRef: 'main', purpose: 'long-lived feature' });
    const placement = path.join(fx.hiveDir, 'checkouts', 'root', 'feature');
    expect(created).toMatchObject({
      id: 'root/feature',
      ownership: 'managed',
      path: placement,
      ref: 'refs/heads/feat/x',
      purpose: 'long-lived feature',
      created: { commit: fx.base, branch: 'new', baseRef: 'main' },
    });
    expect(JSON.parse(fs.readFileSync(`${placement}.json`, 'utf8'))).toEqual(created);
    expect(await readWorktreeTargetIdentity(placement)).toEqual({ path: placement, ref: 'refs/heads/feat/x', commit: fx.base });
    // Repeating the request converges; a different intent at the same ID is refused, not overwritten.
    expect(await fx.checkouts.create({ id: 'root/feature', branch: 'feat/x', baseRef: 'main' })).toEqual(created);
    expect((await rejection(fx.checkouts.create({ id: 'root/feature', branch: 'other', baseRef: 'main' }))).message).toContain('already exists');

    expect(await fx.checkouts.create({ id: 'root/attached', branch: 'refs/heads/existing' })).toMatchObject({ created: { branch: 'existing' } });
    expect((await rejection(fx.checkouts.create({ id: 'root/new', branch: 'missing' }))).message).toContain('name the baseRef');
    expect((await rejection(fx.checkouts.create({ id: 'root/clash', branch: 'existing', baseRef: 'main' }))).message).toContain('omit baseRef');
    expect((await rejection(fx.checkouts.create({ id: 'root/busy', branch: 'main' }))).message).toContain('already checked out');
    expect((await rejection(fx.checkouts.create({ id: 'other/x', branch: 'y', baseRef: 'main' }))).message).toContain('not configured');

    const registered = await fx.checkouts.register({ id: 'root/main' });
    expect(registered).toMatchObject({ ownership: 'registered', path: fx.repoPath, ref: 'refs/heads/main', created: { commit: fx.base, branch: 'existing' } });
    expect((await rejection(fx.checkouts.register({ id: 'root/again' }))).message).toContain('already registered as root/main');
    // Registration records the configured checkout in place: nothing is created beside the record.
    expect(fs.existsSync(path.join(fx.hiveDir, 'checkouts', 'root', 'main'))).toBe(false);
  });

  it('pins declared readiness to the inspected commit and refuses a stale expectation or a foreign next target', async () => {
    const fx = await createFixture();
    await fx.checkouts.create({ id: 'root/feature', branch: 'feat/x', baseRef: 'main' });
    await fx.checkouts.create({ id: 'root/release', branch: 'release', baseRef: 'main' });
    const placement = path.join(fx.hiveDir, 'checkouts', 'root', 'feature');
    const expected = await readWorktreeTargetIdentity(placement);

    const ready = await fx.checkouts.setReadiness('root/feature', expected, { state: 'ready', nextTarget: 'root/release', waitingFor: 'release window' });
    expect(ready.readiness).toMatchObject({ state: 'ready', commit: fx.base, nextTarget: 'root/release', waitingFor: 'release window' });

    await commitFile(simpleGit(placement), placement, 'feature.txt');
    expect((await rejection(fx.checkouts.setReadiness('root/feature', expected, { state: 'not_ready' }))).message).toContain('inspect it again');
    const fresh = await readWorktreeTargetIdentity(placement);
    expect((await rejection(fx.checkouts.setReadiness('root/feature', fresh, { state: 'ready', nextTarget: 'root/feature' }))).message).toContain('another retained checkout');
    expect((await rejection(fx.checkouts.setReadiness('root/feature', fresh, { state: 'ready', nextTarget: 'api/main' }))).message).toContain('another retained checkout');
    // The first declaration has no declaredBy and was read again above; a host-attested author is stored when given.
    const declaredBy = { owner: 'opencode-v1' as const, sessionId: 'ses_primary', agent: 'hive-builder' };
    await fx.checkouts.setReadiness('root/feature', fresh, { state: 'not_ready' }, declaredBy);
    expect((await readRetainedCheckoutRecord(fx.hiveDir, 'root/feature'))?.readiness).toMatchObject({ state: 'not_ready', declaredBy });
    expect(await fx.checkouts.setReadiness('root/feature', fresh, null)).not.toHaveProperty('readiness');
  });

  it('refuses cleanup while tasks, workers or declarations reference the checkout, and while it holds local work', async () => {
    const fx = await createFixture();
    await fx.checkouts.create({ id: 'root/feature', branch: 'feat/x', baseRef: 'main' });
    await fx.checkouts.create({ id: 'root/release', branch: 'release', baseRef: 'main' });
    const placement = path.join(fx.hiveDir, 'checkouts', 'root', 'feature');

    new FeatureService(fx.repoPath).create('demo');
    const task = new TaskService(fx.repoPath).create('demo', 'Ship it', undefined, { target: 'root/feature' });
    const bound = await fx.adhoc.create({ runId: 'bound', target: 'root/feature' });
    await fx.checkouts.setReadiness('root/release', await readWorktreeTargetIdentity(path.join(fx.hiveDir, 'checkouts', 'root', 'release')), { state: 'ready', nextTarget: 'root/feature' });

    const proposal = await fx.checkouts.inspectCleanup('root/feature');
    // Each reference names the file that holds it.
    expect(proposal.references.sort((left, right) => left.kind.localeCompare(right.kind))).toEqual([
      { kind: 'next_target', from: 'root/release', recordPath: path.join(fx.hiveDir, 'checkouts', 'root', 'release.json') },
      { kind: 'task', feature: 'demo', task, status: 'pending', statusPath: path.join(getFeaturePath(fx.repoPath, 'demo'), 'tasks', task, 'status.json') },
      { kind: 'worker', path: bound.path, sidecarPath: `${bound.path}.json`, runId: 'bound' },
    ]);
    expect(proposal.present).toBe(true);
    expect(proposal.blockers).toHaveLength(3);
    const referenced = await rejection(fx.checkouts.cleanup('root/feature', { expected: proposal.identity }));
    expect(referenced).toBeInstanceOf(RetainedCheckoutError);
    expect((referenced as RetainedCheckoutError).reason).toBe('referenced');

    fs.rmSync(path.join(fx.repoPath, '.hive', 'features'), { recursive: true, force: true });
    await fx.adhoc.cleanup('bound', true);
    const releaseIdentity = await readWorktreeTargetIdentity(path.join(fx.hiveDir, 'checkouts', 'root', 'release'));
    await fx.checkouts.setReadiness('root/release', releaseIdentity, null);

    fs.writeFileSync(path.join(placement, 'scratch.txt'), 'untracked\n');
    const untracked = await fx.checkouts.inspectCleanup('root/feature');
    expect(untracked.blockers).toEqual(['the checkout has modified or untracked files: scratch.txt']);
    expect(((await rejection(fx.checkouts.cleanup('root/feature', { expected: untracked.identity }))) as RetainedCheckoutError).reason).toBe('local_data');
    fs.rmSync(path.join(placement, 'scratch.txt'));

    fs.mkdirSync(path.join(placement, 'build', 'deep'), { recursive: true });
    fs.writeFileSync(path.join(placement, 'build', 'out.bin'), 'generated\n');
    fs.writeFileSync(path.join(placement, 'build', 'deep', 'more.bin'), 'generated\n');
    const ignored = await fx.checkouts.inspectCleanup('root/feature');
    // A wholly ignored tree is one entry, not every file under it.
    expect(ignored.local?.ignored).toEqual(['build/']);
    expect(ignored.blockers).toEqual([]);
    // Cleanup acts on the request as it was when called: authorizing ignored content on the same request object once
    // cleanup has started does not authorize this cleanup.
    const unauthorized = { expected: ignored.identity, removeIgnored: false };
    const ignoredRefusal = rejection(fx.checkouts.cleanup('root/feature', unauthorized));
    unauthorized.removeIgnored = true;
    const refusedIgnored = await ignoredRefusal;
    expect((refusedIgnored as RetainedCheckoutError).reason).toBe('local_data');
    expect(refusedIgnored.message).toContain('ignored content');
    expect(fs.existsSync(path.join(placement, 'build', 'out.bin'))).toBe(true);
    expect(fs.existsSync(path.join(placement, 'build', 'deep', 'more.bin'))).toBe(true);

    // A stale expectation is refused before anything is removed, including when the caller corrects the same
    // expectation object once cleanup has started.
    const record = await readRetainedCheckoutRecord(fx.hiveDir, 'root/feature');
    const stale = { ...ignored.identity!, commit: '0'.repeat(40) };
    const staleRefusal = rejection(fx.checkouts.cleanup('root/feature', { expected: stale, removeIgnored: true }));
    stale.commit = ignored.identity!.commit;
    expect(((await staleRefusal) as RetainedCheckoutError).reason).toBe('binding_mismatch');
    expect(await readWorktreeTargetIdentity(placement)).toEqual(ignored.identity);
    expect(fs.existsSync(path.join(placement, 'build', 'out.bin'))).toBe(true);
    expect(await readRetainedCheckoutRecord(fx.hiveDir, 'root/feature')).toEqual(record);
    expect((await fx.git.raw(['show-ref', '--verify', '--hash', 'refs/heads/feat/x'])).trim()).toBe(fx.base);

    // Worktree-only removal keeps the branch.
    const removed = await fx.checkouts.cleanup('root/feature', { expected: ignored.identity, removeIgnored: true });
    expect(removed).toMatchObject({ worktreeRemoved: true, branchDeleted: false, recordRemoved: true });
    expect(fs.existsSync(placement) || fs.existsSync(`${placement}.json`)).toBe(false);
    expect((await fx.git.raw(['show-ref', '--verify', '--hash', 'refs/heads/feat/x'])).trim()).toBe(fx.base);
  });

  it("deletes a managed branch only when a surviving checkout's intended branch, checked out there, contains it or an explicit discard pins it, and never touches a registered checkout", async () => {
    const fx = await createFixture();
    await fx.checkouts.create({ id: 'root/feature', branch: 'feat/x', baseRef: 'main' });
    await fx.checkouts.create({ id: 'root/release', branch: 'release', baseRef: 'main' });
    await fx.checkouts.create({ id: 'root/spike', branch: 'spike', baseRef: 'main' });
    await fx.checkouts.register({ id: 'root/main' });
    const featurePath = path.join(fx.hiveDir, 'checkouts', 'root', 'feature');
    const releasePath = path.join(fx.hiveDir, 'checkouts', 'root', 'release');
    const spikePath = path.join(fx.hiveDir, 'checkouts', 'root', 'spike');
    const featureTip = await commitFile(simpleGit(featurePath), featurePath, 'feature.txt');
    const spikeTip = await commitFile(simpleGit(spikePath), spikePath, 'spike.txt');

    const notContained = await fx.checkouts.inspectCleanup('root/feature');
    expect(((await rejection(fx.checkouts.cleanup('root/feature', { expected: notContained.identity, deleteBranch: { containedIn: 'root/release' } }))) as RetainedCheckoutError).reason).toBe('not_contained');
    expect(fs.existsSync(featurePath)).toBe(true);
    // The survivor's HEAD contains the tip, but its branch does not.
    const releaseGit = simpleGit(releasePath);
    await releaseGit.raw(['switch', '--detach', featureTip]);
    const detached = await rejection(fx.checkouts.cleanup('root/feature', { expected: notContained.identity, deleteBranch: { containedIn: 'root/release' } }));
    expect((detached as RetainedCheckoutError).reason).toBe('binding_mismatch');
    expect(detached.message).toContain('Surviving checkout root/release is on a detached HEAD');
    await releaseGit.raw(['switch', 'release']);

    await releaseGit.raw(['merge', '--ff-only', featureTip]);
    const contained = await fx.checkouts.cleanup('root/feature', { expected: notContained.identity, deleteBranch: { containedIn: 'root/release' } });
    expect(contained).toMatchObject({ worktreeRemoved: true, branchDeleted: true, recordRemoved: true });
    expect(await fx.git.raw(['branch', '--list', 'feat/x'])).toBe('');

    const spike = await fx.checkouts.inspectCleanup('root/spike');
    // Callers that skip schema validation reach the service directly. A deletion option other than the two declared
    // shapes is refused before the mutation starts, even with the current tip: no lock, and the checkout, its branch
    // and its record stay as they were. A falsy option is not read as "keep the branch".
    const spikeRecord = await readRetainedCheckoutRecord(fx.hiveDir, 'root/spike');
    const mutate = spyOn(fx.checkouts as any, 'mutate');
    for (const deleteBranch of [
      { discard: false, commit: spikeTip },
      { discard: undefined, commit: spikeTip },
      { discard: 'true', commit: spikeTip },
      { containedIn: 'root/release', discard: false, commit: spikeTip },
      { discard: true },
      {},
      false,
      null,
    ]) {
      const refused = await rejection(fx.checkouts.cleanup('root/spike', { expected: spike.identity, deleteBranch: deleteBranch as never }));
      expect(refused.message, JSON.stringify(deleteBranch)).toContain('omit');
    }
    expect(mutate).not.toHaveBeenCalled();
    mutate.mockRestore();
    expect(await readWorktreeTargetIdentity(spikePath)).toEqual(spike.identity);
    expect((await fx.git.raw(['show-ref', '--verify', '--hash', 'refs/heads/spike'])).trim()).toBe(spikeTip);
    expect(await readRetainedCheckoutRecord(fx.hiveDir, 'root/spike')).toEqual(spikeRecord);

    // Cleanup acts on the option as it was when called. A caller that edits the same object once cleanup has started
    // changes neither the chosen shape nor its values: the release branch lacks the spike, so containment still fails,
    // and a discard still compares the commit it was given.
    const shared: Record<string, unknown> = { containedIn: 'root/release' };
    const containment = rejection(fx.checkouts.cleanup('root/spike', { expected: spike.identity, deleteBranch: shared as never }));
    Object.assign(shared, { discard: false, commit: spikeTip });
    expect(((await containment) as RetainedCheckoutError).reason).toBe('not_contained');
    const discard = { discard: true as const, commit: fx.base };
    const staleDiscard = rejection(fx.checkouts.cleanup('root/spike', { expected: spike.identity, deleteBranch: discard }));
    discard.commit = spikeTip;
    expect(((await staleDiscard) as RetainedCheckoutError).reason).toBe('binding_mismatch');
    expect(await readWorktreeTargetIdentity(spikePath)).toEqual(spike.identity);
    expect((await fx.git.raw(['show-ref', '--verify', '--hash', 'refs/heads/spike'])).trim()).toBe(spikeTip);
    expect(await readRetainedCheckoutRecord(fx.hiveDir, 'root/spike')).toEqual(spikeRecord);

    expect(await fx.checkouts.cleanup('root/spike', { expected: spike.identity, deleteBranch: { discard: true, commit: spikeTip } })).toMatchObject({ branchDeleted: true });

    const root = await fx.checkouts.inspectCleanup('root/main');
    expect(root.local).toBeNull();
    expect(((await rejection(fx.checkouts.cleanup('root/main', { expected: root.identity, deleteBranch: { discard: true, commit: fx.base } }))) as RetainedCheckoutError).reason).toBe('user_owned');
    expect(await fx.checkouts.cleanup('root/main', { expected: root.identity })).toMatchObject({ ownership: 'registered', worktreeRemoved: false, branchDeleted: false, recordRemoved: true });
    expect(await readWorktreeTargetIdentity(fx.repoPath)).toEqual({ path: fx.repoPath, ref: 'refs/heads/main', commit: fx.base });
  });

  it('refuses records that name another checkout, an unconfigured repository or a redirected worktree', async () => {
    const fx = await createFixture();
    const created = await fx.checkouts.create({ id: 'root/feature', branch: 'feat/x', baseRef: 'main' });
    const recordPath = path.join(fx.hiveDir, 'checkouts', 'root', 'feature.json');
    const identity = await readWorktreeTargetIdentity(created.path);

    fs.writeFileSync(recordPath, JSON.stringify({ ...created, path: fx.repoPath }));
    expect(((await rejection(fx.checkouts.setReadiness('root/feature', identity, { state: 'ready' }))) as RetainedCheckoutError).reason).toBe('binding_mismatch');
    expect(((await rejection(fx.adhoc.create({ runId: 'spoofed', target: 'root/feature' }))) as RetainedCheckoutError).reason).toBe('binding_mismatch');

    fs.writeFileSync(recordPath, JSON.stringify({ ...created, id: 'root/other' }));
    expect(((await rejection(fx.checkouts.inspectCleanup('root/feature'))) as RetainedCheckoutError).reason).toBe('record_invalid');
    fs.writeFileSync(recordPath, '{');
    expect(((await rejection(fx.checkouts.inspectCleanup('root/feature'))) as RetainedCheckoutError).reason).toBe('record_invalid');

    fs.writeFileSync(recordPath, JSON.stringify(created));
    const foreign = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hive-retained-foreign-')));
    tempDirs.push(foreign);
    await simpleGit().raw(['init', '-b', 'main', foreign]);
    fs.writeFileSync(path.join(created.path, '.git'), `gitdir: ${path.join(foreign, '.git')}\n`);
    expect((await rejection(fx.adhoc.create({ runId: 'redirected', target: 'root/feature' }))).message).toContain('linkage preflight failed');

    const unknownRepo = { ...created, id: 'api/feature', repoId: 'api', path: path.join(fx.hiveDir, 'checkouts', 'api', 'feature') };
    fs.mkdirSync(path.join(fx.hiveDir, 'checkouts', 'api'));
    fs.writeFileSync(path.join(fx.hiveDir, 'checkouts', 'api', 'feature.json'), JSON.stringify(unknownRepo));
    expect(((await rejection(fx.adhoc.create({ runId: 'unknown', target: 'api/feature' }))) as Error).message).toContain('does not configure');
  });

  it('returns an existing checkout only for the same starting intent, branch and purpose', async () => {
    const fx = await createFixture();
    const created = await fx.checkouts.create({ id: 'root/feature', branch: 'feat/x', baseRef: 'main', purpose: 'feature' });
    expect(await fx.checkouts.create({ id: 'root/feature', branch: 'feat/x', baseRef: fx.base })).toEqual(created);

    const refusals = async (input: Parameters<typeof fx.checkouts.create>[0]) => (await rejection(fx.checkouts.create(input))).message;
    expect(await refusals({ id: 'root/feature', branch: 'feat/x' })).toContain(`created refs/heads/feat/x from baseRef "main" at ${fx.base}; this request attaches an existing branch`);
    expect(await refusals({ id: 'root/feature', branch: 'feat/x', baseRef: 'main', purpose: 'other' })).toContain('already exists with purpose "feature"');
    // The base branch moved: the same words now ask for another starting point.
    const moved = await commitFile(fx.git, fx.repoPath, 'moved.txt');
    expect(await refusals({ id: 'root/feature', branch: 'feat/x', baseRef: 'main' })).toContain(`baseRef "main" now resolves to ${moved}`);
    expect(await refusals({ id: 'root/feature', branch: 'feat/x', baseRef: moved })).toContain(`at ${fx.base}; baseRef "${moved}" now resolves to ${moved}`);

    await fx.git.raw(['branch', 'existing']);
    await fx.checkouts.create({ id: 'root/attached', branch: 'existing' });
    expect(await refusals({ id: 'root/attached', branch: 'existing', baseRef: 'main' })).toContain('attached the existing branch refs/heads/existing');
    // A checkout switched away from its branch is not the checkout the request describes.
    await simpleGit(created.path).raw(['switch', '-c', 'elsewhere']);
    expect(await refusals({ id: 'root/feature', branch: 'feat/x', baseRef: fx.base })).toContain('is on refs/heads/elsewhere, not its intended refs/heads/feat/x');
  });

  it('refuses to remove a managed checkout off its branch or inside a stopped Git operation, even with discard', async () => {
    const fx = await createFixture();
    const created = await fx.checkouts.create({ id: 'root/feature', branch: 'feat/x', baseRef: 'main' });
    const git = simpleGit(created.path);
    const refuse = async (deleteBranch?: { discard: true; commit: string }) => {
      const proposal = await fx.checkouts.inspectCleanup('root/feature');
      const error = await rejection(fx.checkouts.cleanup('root/feature', { expected: proposal.identity, ...(deleteBranch ? { deleteBranch } : {}) }));
      expect(fs.existsSync(created.path)).toBe(true);
      return { proposal, error: error as RetainedCheckoutError };
    };

    await git.raw(['switch', '--detach']);
    const unique = await commitFile(git, created.path, 'detached.txt');
    const detached = await refuse({ discard: true, commit: fx.base });
    expect(detached.error.reason).toBe('binding_mismatch');
    expect(detached.proposal.onIntendedRef).toBe(false);
    expect(detached.proposal.blockers).toEqual([`the checkout is on a detached HEAD at ${unique}, not its intended refs/heads/feat/x; switch it back or keep its work on a branch first`]);

    await git.raw(['switch', '-c', 'switched']);
    expect((await refuse()).error.message).toContain('is on refs/heads/switched');

    // A rebase stopped by a failing exec leaves a clean tree but an operation in progress.
    await git.raw(['switch', 'feat/x']);
    await commitFile(git, created.path, 'replayed.txt');
    await git.raw(['rebase', '--exec', 'false', 'main']).catch(() => undefined);
    const rebasing = await refuse();
    expect(rebasing.error.reason).toBe('local_data');
    expect(rebasing.proposal.blockers.some((blocker) => /Git operation in progress or stopped \(.*rebase-merge/.test(blocker))).toBe(true);
    await git.raw(['rebase', '--abort']);
    const clean = await fx.checkouts.inspectCleanup('root/feature');
    expect(clean.blockers).toEqual([]);
  });

  it('removes only the record of a managed checkout deleted outside Hive, and refuses when the record, placement or references are not as inspected', async () => {
    const fx = await createFixture();
    const feature = await fx.checkouts.create({ id: 'root/feature', branch: 'feat/x', baseRef: 'main' });
    const kept = await fx.checkouts.create({ id: 'root/kept', branch: 'kept', baseRef: 'main' });
    await fx.checkouts.register({ id: 'root/main' });
    const recordPath = `${feature.path}.json`;
    const recordBytes = fs.readFileSync(recordPath, 'utf8');
    // An unrelated worktree deleted without Git leaves a prunable registration that must survive too.
    const unrelated = path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hive-retained-unrelated-'))), 'wt');
    tempDirs.push(path.dirname(unrelated));
    await fx.git.raw(['worktree', 'add', '-b', 'unrelated', unrelated]);
    fs.rmSync(unrelated, { recursive: true, force: true });
    // The operator deletes one checkout's directory, and removes the other through Git along with its branch.
    fs.rmSync(feature.path, { recursive: true, force: true });
    await fx.git.raw(['worktree', 'remove', kept.path]);
    await fx.git.raw(['branch', '-D', 'kept']);
    expect(await fx.git.raw(['worktree', 'list', '--porcelain'])).toContain(`worktree ${feature.path}\nHEAD ${fx.base}\nbranch refs/heads/feat/x\nprunable`);

    const proposal = await fx.checkouts.inspectCleanup('root/feature');
    expect(proposal).toMatchObject({ present: false, identity: null, references: [], unreadableReferences: [], pendingOperations: [], blockers: [] });
    const refusal = async () => {
      const before = fs.readFileSync(recordPath, 'utf8');
      const error = await rejection(fx.checkouts.removeMissingRecord('root/feature', proposal.record));
      expect(fs.readFileSync(recordPath, 'utf8')).toBe(before);
      return error;
    };

    // The record changed after inspection, in its purpose or its readiness.
    for (const changed of [{ ...proposal.record, purpose: 'reused' }, { ...proposal.record, readiness: { state: 'ready', commit: fx.base, recordedAt: '2026-11-12T00:00:00.000Z' } }]) {
      fs.writeFileSync(recordPath, JSON.stringify(changed));
      expect(((await refusal()) as RetainedCheckoutError).reason).toBe('binding_mismatch');
      expect(JSON.parse(fs.readFileSync(recordPath, 'utf8'))).toEqual(changed);
    }
    fs.writeFileSync(recordPath, recordBytes);
    // Key order is not part of the record's identity.
    const reordered = Object.fromEntries(Object.entries(proposal.record).reverse()) as typeof proposal.record;

    // Something exists at the placement again: the worktree recreated by Git, a plain directory, or a symlink.
    await fx.git.raw(['worktree', 'add', '-f', feature.path, 'feat/x']);
    expect((await refusal()).message).toContain('it is not missing');
    fs.rmSync(feature.path, { recursive: true, force: true });
    fs.mkdirSync(feature.path);
    await refusal();
    fs.rmdirSync(feature.path);
    fs.symlinkSync(fx.repoPath, feature.path);
    expect((await refusal()).message).toContain('symlink');
    fs.rmSync(feature.path);

    // The record itself is reached through a symlink.
    const copy = path.join(path.dirname(unrelated), 'feature.json');
    fs.writeFileSync(copy, recordBytes);
    fs.rmSync(recordPath);
    fs.symlinkSync(copy, recordPath);
    expect((await refusal()).message).toContain('symlink');
    fs.rmSync(recordPath);
    fs.writeFileSync(recordPath, recordBytes);

    // A registered record is never a stale managed record.
    const main = (await fx.checkouts.inspectCleanup('root/main')).record;
    expect(((await rejection(fx.checkouts.removeMissingRecord('root/main', main))) as RetainedCheckoutError).reason).toBe('user_owned');

    // A reference, or a source that could hold one, appeared after inspection.
    new FeatureService(fx.repoPath).create('demo');
    new TaskService(fx.repoPath).create('demo', 'Ship it', undefined, { target: 'root/feature' });
    expect(((await refusal()) as RetainedCheckoutError).reason).toBe('referenced');
    fs.rmSync(path.join(fx.hiveDir, 'features'), { recursive: true, force: true });
    fs.writeFileSync(path.join(fx.hiveDir, 'checkouts', 'root', 'broken.json'), '{');
    expect(((await refusal()) as RetainedCheckoutError).reason).toBe('references_unknown');
    fs.rmSync(path.join(fx.hiveDir, 'checkouts', 'root', 'broken.json'));

    // An interrupted operation guards the repository.
    const legacyLock = path.join(fx.hiveDir, '.operation-locks', `${repositoryResourceName(await trustedGitCommonDirectory(fx.repoPath))}.lock`);
    fs.mkdirSync(path.dirname(legacyLock), { recursive: true });
    fs.writeFileSync(legacyLock, '{}');
    expect(await refusal()).toBeInstanceOf(WorktreeOperationRecoveryRequiredError);
    fs.rmSync(legacyLock);

    const registrations = await fx.git.raw(['worktree', 'list', '--porcelain']);
    expect(await fx.checkouts.removeMissingRecord('root/feature', reordered)).toEqual({ id: 'root/feature', ownership: 'managed', worktreeRemoved: false, branchDeleted: false, recordRemoved: true });
    expect(fs.existsSync(recordPath)).toBe(false);
    expect((await fx.git.raw(['show-ref', '--verify', '--hash', 'refs/heads/feat/x'])).trim()).toBe(fx.base);
    const keptProposal = await fx.checkouts.inspectCleanup('root/kept');
    expect(keptProposal).toMatchObject({ present: false, blockers: [] });
    expect(await fx.checkouts.removeMissingRecord('root/kept', keptProposal.record)).toMatchObject({ recordRemoved: true, branchDeleted: false });
    // Git was only read and no pending marker was written: every registration, prunable or not, is unchanged.
    expect(await fx.git.raw(['worktree', 'list', '--porcelain'])).toBe(registrations);
    const markers = path.join(fx.hiveDir, '.locks', 'operations');
    expect(fs.existsSync(markers) ? fs.readdirSync(markers) : []).toEqual([]);
    expect(((await rejection(fx.checkouts.removeMissingRecord('root/feature', proposal.record))) as RetainedCheckoutError).reason).toBe('not_found');
  });

  it('keeps a missing checkout record while a sibling record or repository directory that could name it is not a readable entry', async () => {
    const fx = await createFixture();
    const feature = await fx.checkouts.create({ id: 'root/feature', branch: 'feat/x', baseRef: 'main' });
    fs.rmSync(feature.path, { recursive: true, force: true });
    const checkoutsRoot = path.join(fx.hiveDir, 'checkouts');
    const recordPath = `${feature.path}.json`;
    const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hive-retained-hidden-')));
    tempDirs.push(outside);
    const naming = (id: string) => JSON.stringify({
      schemaVersion: 1, id, repoId: id.split('/')[0], slug: id.split('/')[1], ownership: 'managed', path: path.join(checkoutsRoot, id), ref: 'refs/heads/peer',
      created: { at: '2026-11-12T00:00:00.000Z', commit: fx.base, branch: 'existing' },
      readiness: { state: 'ready', commit: fx.base, recordedAt: '2026-11-12T00:00:00.000Z', nextTarget: 'root/feature' },
    });
    fs.writeFileSync(path.join(outside, 'peer.json'), naming('root/peer'));
    fs.mkdirSync(path.join(outside, 'other'));
    fs.writeFileSync(path.join(outside, 'other', 'peer.json'), naming('other/peer'));
    // Unrecorded placements and scratch files cannot hold a record, so they never block.
    fs.mkdirSync(path.join(checkoutsRoot, 'root', 'scratch'));
    fs.writeFileSync(path.join(checkoutsRoot, 'root', 'notes.txt'), 'scratch\n');
    fs.writeFileSync(path.join(checkoutsRoot, 'README.md'), 'scratch\n');
    const proposal = await fx.checkouts.inspectCleanup('root/feature');
    expect(proposal.blockers).toEqual([]);

    const refused = async (hidden: string) => {
      const scan = await fx.checkouts.findReferences('root/feature');
      expect(scan.unreadable.map((source) => source.path)).toEqual([hidden]);
      const error = await rejection(fx.checkouts.removeMissingRecord('root/feature', proposal.record));
      expect((error as RetainedCheckoutError).reason).toBe('references_unknown');
      expect(fs.existsSync(recordPath)).toBe(true);
    };
    // A sibling record reached through a symlink, or one that is not a regular file.
    const sibling = path.join(checkoutsRoot, 'root', 'peer.json');
    fs.symlinkSync(path.join(outside, 'peer.json'), sibling);
    await refused(sibling);
    fs.rmSync(sibling);
    fs.mkdirSync(sibling);
    await refused(sibling);
    fs.rmdirSync(sibling);
    // A repository directory reached through a symlink.
    const repository = path.join(checkoutsRoot, 'other');
    fs.symlinkSync(path.join(outside, 'other'), repository);
    await refused(repository);
    fs.rmSync(repository);
    // The checkouts root itself reached through a symlink is never listed.
    const moved = path.join(outside, 'checkouts');
    fs.renameSync(checkoutsRoot, moved);
    fs.symlinkSync(moved, checkoutsRoot);
    expect((await fx.checkouts.findReferences('root/feature')).unreadable.map((source) => source.path)).toContain(checkoutsRoot);
    fs.rmSync(checkoutsRoot);
    fs.renameSync(moved, checkoutsRoot);

    expect(await fx.checkouts.removeMissingRecord('root/feature', proposal.record)).toMatchObject({ recordRemoved: true });
  });

  it('clears the readiness of missing checkouts that name each other only against their inspected records, so their records can then go', async () => {
    const fx = await createFixture();
    const alpha = await fx.checkouts.create({ id: 'root/alpha', branch: 'alpha', baseRef: 'main' });
    const beta = await fx.checkouts.create({ id: 'root/beta', branch: 'beta', baseRef: 'main' });
    const live = await fx.checkouts.create({ id: 'root/live', branch: 'live', baseRef: 'main' });
    await fx.checkouts.setReadiness('root/alpha', await readWorktreeTargetIdentity(alpha.path), { state: 'ready', nextTarget: 'root/beta' });
    await fx.checkouts.setReadiness('root/beta', await readWorktreeTargetIdentity(beta.path), { state: 'ready', nextTarget: 'root/alpha' });
    await fx.checkouts.setReadiness('root/live', await readWorktreeTargetIdentity(live.path), { state: 'not_ready' });
    fs.rmSync(alpha.path, { recursive: true, force: true });
    fs.rmSync(beta.path, { recursive: true, force: true });
    const alphaRecord = (await fx.checkouts.inspectCleanup('root/alpha')).record;
    expect(((await rejection(fx.checkouts.removeMissingRecord('root/alpha', alphaRecord))) as RetainedCheckoutError).reason).toBe('referenced');

    // A record changed since inspection, and a checkout that is present, keep their readiness.
    const liveRecord = (await fx.checkouts.inspectCleanup('root/live')).record;
    for (const [id, record] of [['root/alpha', { ...alphaRecord, purpose: 'other' }], ['root/live', liveRecord]] as const) {
      expect(((await rejection(fx.checkouts.clearMissingReadiness(id, record))) as RetainedCheckoutError).reason).toBe('binding_mismatch');
    }
    expect((await readRetainedCheckoutRecord(fx.hiveDir, 'root/alpha'))?.readiness?.nextTarget).toBe('root/beta');
    expect((await readRetainedCheckoutRecord(fx.hiveDir, 'root/live'))?.readiness?.state).toBe('not_ready');

    const cleared = await fx.checkouts.clearMissingReadiness('root/alpha', alphaRecord);
    expect(cleared).not.toHaveProperty('readiness');
    expect(await readRetainedCheckoutRecord(fx.hiveDir, 'root/alpha')).toEqual(cleared);
    expect(await fx.checkouts.clearMissingReadiness('root/alpha', cleared)).toEqual(cleared);
    expect(await fx.checkouts.removeMissingRecord('root/beta', (await fx.checkouts.inspectCleanup('root/beta')).record)).toMatchObject({ recordRemoved: true });
    expect(await fx.checkouts.removeMissingRecord('root/alpha', cleared)).toMatchObject({ recordRemoved: true });
  });

  it('refuses a registration while a record path of that repository that could hold one is not a readable entry', async () => {
    const fx = await createFixture();
    const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hive-retained-register-hidden-')));
    tempDirs.push(outside);
    fs.writeFileSync(path.join(outside, 'old.json'), '{}');
    const repositoryDirectory = path.join(fx.hiveDir, 'checkouts', 'root');
    fs.mkdirSync(repositoryDirectory, { recursive: true });
    const hidden = path.join(repositoryDirectory, 'old.json');
    fs.symlinkSync(path.join(outside, 'old.json'), hidden);

    await expect(fx.checkouts.register({ id: 'root/main' })).rejects.toThrow(`Repository root may already be registered in a record that cannot be read: ${hidden}`);
    expect(fs.existsSync(path.join(repositoryDirectory, 'main.json'))).toBe(false);
    fs.rmSync(hidden);
    expect(await fx.checkouts.register({ id: 'root/main' })).toMatchObject({ ownership: 'registered' });
  });

  it('checks the record and placement again after the reference scan, so a change made during the scan is refused', async () => {
    const fx = await createFixture();
    const feature = await fx.checkouts.create({ id: 'root/feature', branch: 'feat/x', baseRef: 'main' });
    fs.rmSync(feature.path, { recursive: true, force: true });
    const recordPath = `${feature.path}.json`;
    const proposal = await fx.checkouts.inspectCleanup('root/feature');
    const scan = fx.checkouts.findReferences.bind(fx.checkouts);
    // Another writer acts while the scan runs, after the first record and placement checks passed.
    const duringScan = async (change: () => Promise<void> | void, remove = () => fx.checkouts.removeMissingRecord('root/feature', proposal.record)) => {
      fx.checkouts.findReferences = async (id: string) => {
        const result = await scan(id);
        await change();
        return result;
      };
      try {
        return await rejection(remove());
      } finally {
        fx.checkouts.findReferences = scan;
      }
    };

    const changed = { ...proposal.record, purpose: 'reused' };
    for (const remove of [undefined, () => fx.checkouts.cleanup(feature.id, { expected: null })]) {
      const replaced = await duringScan(() => fs.writeFileSync(recordPath, JSON.stringify(changed)), remove);
      expect((replaced as RetainedCheckoutError).reason).toBe('binding_mismatch');
      expect(JSON.parse(fs.readFileSync(recordPath, 'utf8'))).toEqual(changed);
      fs.writeFileSync(recordPath, JSON.stringify(proposal.record));
    }

    const recreated = await duringScan(async () => {
      await fx.git.raw(['worktree', 'add', '-f', feature.path, 'feat/x']);
    });
    expect(recreated.message).toContain('it is not missing');
    expect(fs.existsSync(recordPath)).toBe(true);

    // Cleanup of the checkout as missing (expected: null) also refuses one reattached during its scan, and leaves the
    // reattached worktree, its branch and the record as they are.
    fs.rmSync(feature.path, { recursive: true, force: true });
    await fx.git.raw(['worktree', 'prune']);
    const reattached = await duringScan(async () => {
      await fx.git.raw(['worktree', 'add', '-f', feature.path, 'feat/x']);
    }, () => fx.checkouts.cleanup('root/feature', { expected: null }));
    expect((reattached as RetainedCheckoutError).reason).toBe('binding_mismatch');
    expect(fs.readFileSync(recordPath, 'utf8')).toBe(JSON.stringify(proposal.record));
    expect(fs.existsSync(path.join(feature.path, '.git'))).toBe(true);
    expect((await fx.git.raw(['show-ref', '--verify', '--hash', 'refs/heads/feat/x'])).trim()).toBe(fx.base);
  });

  it('counts persisted references and refuses cleanup while any reference source is unreadable or unknown', async () => {
    const fx = await createFixture();
    await fx.checkouts.create({ id: 'root/feature', branch: 'feat/x', baseRef: 'main' });
    const run = await fx.adhoc.create({ runId: 'kept-branch', target: 'root/feature' });
    await commitFile(simpleGit(run.path), run.path, 'unmerged.txt');
    // Worktree-only cleanup keeps the unmerged branch, so the binding and its reference stay.
    expect((await fx.adhoc.cleanup('kept-branch', false)).cleanup).toMatchObject({ outcome: 'complete', worktreeRemoval: { status: 'succeeded' } });
    expect(fs.existsSync(run.path)).toBe(false);
    expect((await fx.checkouts.findReferences('root/feature')).references).toEqual([{ kind: 'worker', path: run.path, sidecarPath: `${run.path}.json`, runId: 'kept-branch' }]);
    expect(await fx.adhoc.cleanup('kept-branch', true, { discard: true })).toMatchObject({ cleanup: { outcome: 'complete' } });
    expect(await fx.checkouts.findReferences('root/feature')).toEqual({ references: [], unreadable: [] });

    const statusPath = path.join(fx.hiveDir, 'features', 'demo', 'tasks', '01-ship', 'status.json');
    fs.mkdirSync(path.dirname(statusPath), { recursive: true });
    fs.writeFileSync(statusPath, '{');
    const foreign = path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hive-retained-outside-'))), 'secret.json');
    tempDirs.push(path.dirname(foreign));
    fs.writeFileSync(foreign, JSON.stringify({ mode: 'adhoc-targeted', target: { id: 'root/feature' } }));
    fs.mkdirSync(path.join(fx.hiveDir, '.worktrees', 'adhoc'), { recursive: true });
    fs.symlinkSync(foreign, path.join(fx.hiveDir, '.worktrees', 'adhoc', 'planted.json'));
    fs.writeFileSync(path.join(fx.hiveDir, 'checkouts', 'root', 'broken.json'), '{');
    // A task without status, and feature or task entries the listings would skip as symlinks.
    fs.mkdirSync(path.join(fx.hiveDir, 'features', 'demo', 'tasks', '02-unrecorded'));
    const elsewhere = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hive-retained-linked-')));
    tempDirs.push(elsewhere);
    fs.symlinkSync(elsewhere, path.join(fx.hiveDir, 'features', 'linked'));
    fs.symlinkSync(elsewhere, path.join(fx.hiveDir, 'features', 'demo', 'tasks', '03-linked'));
    // Targeted work whose sidecar is gone still names a target nobody can read.
    const lost = await fx.adhoc.create({ runId: 'lost', target: 'root/feature' });
    fs.rmSync(path.join(fx.hiveDir, '.worktrees', 'adhoc', 'lost.json'));
    // A stray file that is no worker record, or a temporary file of an atomic sidecar write, is not a reference source.
    fs.writeFileSync(path.join(fx.hiveDir, '.worktrees', 'adhoc', 'notes.txt'), 'scratch\n');
    fs.writeFileSync(path.join(fx.hiveDir, '.worktrees', 'adhoc', 'pending.json.tmp.1.2'), '{');
    // A sidecar whose mode is damaged could be a binding that names this checkout.
    fs.writeFileSync(path.join(fx.hiveDir, '.worktrees', 'adhoc', 'damaged.json'), JSON.stringify({ schemaVersion: 1, mode: 'adhoc-targetted', target: { id: 'root/feature' } }));

    const proposal = await fx.checkouts.inspectCleanup('root/feature');
    expect(proposal.references).toEqual([]);
    expect(proposal.unreadableReferences.map((source) => source.path.replace(`${fx.hiveDir}${path.sep}`, '')).sort()).toEqual([
      path.join('.worktrees', 'adhoc', 'damaged.json'),
      path.join('.worktrees', 'adhoc', 'planted.json'),
      path.join('checkouts', 'root', 'broken.json'),
      path.join('features', 'demo', 'tasks', '01-ship', 'status.json'),
      path.join('features', 'demo', 'tasks', '02-unrecorded', 'status.json'),
      path.join('features', 'demo', 'tasks', '03-linked'),
      path.join('features', 'linked'),
      `${fx.repoPath}:refs/heads/hive-targeted/adhoc/lost`,
    ].sort());
    expect(proposal.unreadableReferences.find((source) => source.path.endsWith('adhoc/lost'))?.reason).toContain('in repository root has no binding metadata');
    expect(proposal.unreadableReferences.find((source) => source.path.endsWith('damaged.json'))?.reason).toBe('worker metadata declares no supported mode ("adhoc-targetted")');
    expect(proposal.blockers).toHaveLength(8);
    expect(fs.existsSync(lost.path)).toBe(true);
    const refused = await rejection(fx.checkouts.cleanup('root/feature', { expected: proposal.identity }));
    expect((refused as RetainedCheckoutError).reason).toBe('references_unknown');
    expect(fs.existsSync(path.join(fx.hiveDir, 'checkouts', 'root', 'feature'))).toBe(true);
    // Registration cannot prove the root is unregistered past an unreadable record either.
    expect((await rejection(fx.checkouts.register({ id: 'root/main' }))).message).toContain('Invalid JSON in retained checkout record');
  });

  it('reads each task status from the file a task worker reads, including the legacy execution layout', async () => {
    const fx = await createFixture();
    await fx.checkouts.create({ id: 'root/feature', branch: 'feat/x', baseRef: 'main' });
    const featurePath = path.join(fx.hiveDir, 'features', 'old');
    const writeStatus = (layout: 'tasks' | 'execution', folder: string, status: unknown) => {
      fs.mkdirSync(path.join(featurePath, layout, folder), { recursive: true });
      fs.writeFileSync(path.join(featurePath, layout, folder, 'status.json'), typeof status === 'string' ? status : JSON.stringify(status));
    };
    const pending = { status: 'pending', origin: 'plan', target: 'root/feature' };
    // Only the legacy layout records this task, and no worker exists for it yet.
    writeStatus('execution', '01-legacy', pending);
    // A modern status wins over a legacy one in either direction, and its task is counted once.
    writeStatus('tasks', '02-both', pending);
    writeStatus('execution', '02-both', pending);
    writeStatus('tasks', '03-finished', { ...pending, status: 'done' });
    writeStatus('execution', '03-finished', pending);
    // A modern folder without a status file falls back to the legacy one.
    fs.mkdirSync(path.join(featurePath, 'tasks', '04-fallback'), { recursive: true });
    writeStatus('execution', '04-fallback', pending);

    const task = (layout: 'tasks' | 'execution', folder: string) => ({ kind: 'task' as const, feature: 'old', task: folder, status: 'pending', statusPath: path.join(featurePath, layout, folder, 'status.json') });
    expect(await fx.checkouts.findReferences('root/feature')).toEqual({ references: [task('execution', '01-legacy'), task('tasks', '02-both'), task('execution', '04-fallback')], unreadable: [] });
    const proposal = await fx.checkouts.inspectCleanup('root/feature');
    expect(((await rejection(fx.checkouts.cleanup('root/feature', { expected: proposal.identity }))) as RetainedCheckoutError).reason).toBe('referenced');
    // The worker reads the same file: it binds the target the fallback status declares.
    expect(await new WorktreeService({ baseDir: fx.repoPath, hiveDir: fx.hiveDir }).create('old', '04-fallback')).toMatchObject({ targetBinding: { id: 'root/feature' } });

    // A legacy status that cannot be read could name the checkout too.
    writeStatus('execution', '05-broken', '{');
    expect((await fx.checkouts.findReferences('root/feature')).unreadable.map((source) => source.path)).toEqual([path.join(featurePath, 'execution', '05-broken', 'status.json')]);
  });

  it('registers a manifest repository configured as a subdirectory by its checkout root and integrates a worker into it', async () => {
    const projectRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hive-retained-subdir-')));
    tempDirs.push(projectRoot);
    const repoRoot = path.join(projectRoot, 'app-repo');
    await simpleGit().raw(['init', '-b', 'main', repoRoot]);
    const git = simpleGit(repoRoot);
    await git.raw(['config', 'user.email', 'test@example.com']);
    await git.raw(['config', 'user.name', 'Test User']);
    fs.mkdirSync(path.join(repoRoot, 'pkg'));
    await commitFile(git, repoRoot, 'pkg/index.txt');
    const repositories = new RepositoryService(projectRoot).resolveManifest([{ id: 'app', path: 'app-repo/pkg' }]);
    expect(repositories).toEqual([{ id: 'app', path: path.join(repoRoot, 'pkg'), root: repoRoot }]);
    const hiveDir = path.join(projectRoot, '.hive');
    const checkouts = new RetainedCheckoutService({ baseDir: projectRoot, hiveDir, repositoryResolver: () => repositories });
    const adhoc = new AdhocWorktreeService({ baseDir: projectRoot, hiveDir, repositoryResolver: () => repositories });

    expect(await checkouts.register({ id: 'app/main' })).toMatchObject({ ownership: 'registered', path: repoRoot, ref: 'refs/heads/main' });
    const run = await adhoc.create({ runId: 'sub', target: 'app/main' });
    const sourceCommit = await commitFile(simpleGit(run.path), run.path, 'pkg/worker.txt');
    const inspected = (await adhoc.inspect('sub'))!;
    expect(inspected).toMatchObject({ targetBinding: { id: 'app/main', path: repoRoot, status: 'ok' }, target: { path: repoRoot } });
    const merged = await adhoc.merge('sub', 'merge', 'feat: integrate the worker\n\nMerge the worker into the registered checkout.', { historyIntent: 'preserve-source', sourceCommit, expectedTarget: inspected.target!, cleanup: 'worktree+branch' });
    expect(merged).toMatchObject({ success: true, merged: true, cleanup: { outcome: 'complete' } });
    expect(fs.readFileSync(path.join(repoRoot, 'pkg', 'worker.txt'), 'utf8')).toBe('pkg/worker.txt\n');
  });
});
