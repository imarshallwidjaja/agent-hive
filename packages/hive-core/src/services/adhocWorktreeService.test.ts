import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { spawnSync } from "child_process";
import * as fsSync from "fs";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import simpleGit, { type SimpleGit } from "simple-git";
import type { ResolvedRepository } from "../types";
import { AdhocWorktreeService as CoreAdhocWorktreeService } from "./adhocWorktreeService";
import { RepositoryService } from './repositoryService.js';
import type { AdhocMergeOptions, AdhocMergeResult, AdhocMergeStrategy, AdhocWorktreeConfig } from "./adhocWorktreeService";
import { WorktreeLinkageError, WorktreeOperationRecoveryRequiredError } from "./worktreeOutcome";
import { readWorktreeTargetIdentity } from './worktreeTarget.js';
import { RetainedCheckoutService } from './retainedCheckoutService.js';
import { CheckoutInspector } from './checkoutInspector.js';
import { readSingleWorkspaceMetadata } from './workspaceManifest.js';
import { recordIntegrationReceipt } from './integrationReceipt.js';
import { WorktreeOperationRecoveryService } from './worktreeOperation.js';
import { WorktreeService } from './worktreeService.js';

interface AdhocFixture {
  repoPath: string;
  hiveDir: string;
  service: AdhocWorktreeService;
  repoGit: SimpleGit;
}

const tempDirs: string[] = [];
const mergeMessage = 'feat: integrate ad-hoc work\n\nIntegrate the verified ad-hoc implementation into project history.';
const testCommitMessage = (subject: string): string => `${subject}\n\nCreate test fixture history with a descriptive body.`;
// Parameterized strategy tests declare the intent each strategy requires.
const intentFor = (strategy: AdhocMergeStrategy) => strategy === 'merge' ? 'preserve-source' as const : 'rewrite-private' as const;

// Existing behavior tests supply the inspect result as an operator would. Tests
// for the mandatory expectation and history-intent contracts instantiate
// CoreAdhocWorktreeService. This subclass never supplies a strategy or intent.
class AdhocWorktreeService extends CoreAdhocWorktreeService {
  private readonly testBaseDir: string;
  private readonly testComposite: boolean;

  constructor(config: AdhocWorktreeConfig) {
    super(config);
    this.testBaseDir = config.baseDir;
    this.testComposite = config.repositoryResolver !== undefined;
  }

  override async merge(
    runId: string,
    strategy: AdhocMergeStrategy | undefined,
    message: string | undefined,
    options: AdhocMergeOptions,
  ): Promise<AdhocMergeResult> {
    if (options.expectedTarget === undefined && options.expectedTargets === undefined) {
      if (this.testComposite) {
        const inspected = await this.inspect(runId);
        options = {
          ...options,
          ...(inspected?.repos ? {
            expectedTargets: Object.fromEntries(Object.entries(inspected.repos).map(([id, repo]) => [id, repo.target!])),
          } : {}),
        };
      } else {
        options = { ...options, expectedTarget: await readWorktreeTargetIdentity(this.testBaseDir) };
      }
    }
    return super.merge(runId, strategy, message, options);
  }
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map(async (dir) => {
      await fs.rm(dir, { recursive: true, force: true });
    }),
  );
});

async function createTempRepo(): Promise<{ repoPath: string; repoGit: SimpleGit }> {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), "hive-core-adhoc-worktree-test-"));
  tempDirs.push(parent);
  const repoPath = path.join(parent, 'root');

  const rootGit = simpleGit();
  try {
    await rootGit.raw(["init", "-b", "main", repoPath]);
  } catch {
    await rootGit.raw(["init", repoPath]);
    await simpleGit(repoPath).raw(["branch", "-M", "main"]);
  }

  const repoGit = simpleGit(repoPath);
  await repoGit.raw(["config", "user.email", "test@example.com"]);
  await repoGit.raw(["config", "user.name", "Test User"]);

  // Nested worktrees under .hive/ appear as untracked without this ignore.
  await fs.writeFile(path.join(repoPath, ".gitignore"), ".hive/\n", "utf-8");
  await fs.writeFile(path.join(repoPath, "tracked.txt"), "base\n", "utf-8");
  await repoGit.add([".gitignore", "tracked.txt"]);
  await repoGit.commit("chore: base commit");

  return { repoPath, repoGit };
}

async function createFixture(): Promise<AdhocFixture> {
  const { repoPath, repoGit } = await createTempRepo();
  const hiveDir = path.join(repoPath, ".hive");
  const service = new AdhocWorktreeService({ baseDir: repoPath, hiveDir });
  return { repoPath, hiveDir, service, repoGit };
}

async function commitAdhocChanges(
  service: AdhocWorktreeService,
  runId: string,
  message: string,
): Promise<{ committed: boolean; sha: string; message: string; repos?: Record<string, { committed: boolean; sha: string }> }> {
  const worktree = await service.get(runId);
  if (!worktree) throw new Error('Worktree not found');
  const repositories = worktree.repos
    ? Object.fromEntries(Object.entries(worktree.repos).map(([id, repository]) => [id, repository.path]))
    : { root: worktree.path };
  const results: Record<string, { committed: boolean; sha: string }> = {};
  for (const [id, repositoryPath] of Object.entries(repositories)) {
    const git = simpleGit(repositoryPath);
    const status = await git.status();
    if (status.isClean()) {
      results[id] = { committed: false, sha: (await git.revparse(['HEAD'])).trim() };
      continue;
    }
    await git.add('-A');
    await git.commit(message);
    results[id] = { committed: true, sha: (await git.revparse(['HEAD'])).trim() };
  }
  const first = Object.values(results)[0]!;
  return {
    committed: Object.values(results).some(result => result.committed),
    sha: first.sha,
    message,
    ...(worktree.repos ? { repos: results } : {}),
  };
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function branchExists(git: SimpleGit, branchName: string): Promise<boolean> {
  const branches = await git.branch();
  return branches.all.includes(branchName);
}

// Reads ancestry through Git's own exit status, independently of the service.
function gitIsAncestor(repoPath: string, ancestor: string, descendant: string): boolean {
  const result = spawnSync('git', ['merge-base', '--is-ancestor', ancestor, descendant], { cwd: repoPath });
  if (result.status !== 0 && result.status !== 1) throw new Error(`merge-base failed: ${result.stderr}`);
  return result.status === 0;
}

async function readHeadBody(targetPath: string): Promise<string> {
  const git = simpleGit(targetPath);
  const body = await git.raw(["log", "-1", "--format=%B"]);
  return body.trimEnd();
}

async function installPrepareCommitMessageHook(repoPath: string, body: string): Promise<void> {
  const hookDir = path.join(repoPath, '.git', 'hooks');
  const hookPath = path.join(hookDir, 'prepare-commit-msg');
  await fs.mkdir(hookDir, { recursive: true });
  await fs.writeFile(hookPath, `#!/bin/sh\n${body}\n`, 'utf-8');
  await fs.chmod(hookPath, 0o755);
  await simpleGit(repoPath).raw(['config', 'core.hooksPath', hookDir]);
}

async function waitForPath(targetPath: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await pathExists(targetPath))) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${targetPath}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/**
 * Stall the next commit in a repository inside its hook, so an operation that
 * commits there keeps that repository's operation lock until released.
 */
async function stallNextCommit(repoPath: string): Promise<{ held: Promise<void>; release: () => Promise<void> }> {
  const gate = await fs.mkdtemp(path.join(os.tmpdir(), 'hive-adhoc-commit-gate-'));
  tempDirs.push(gate);
  await installPrepareCommitMessageHook(
    repoPath,
    `touch "${gate}/held"\nwhile [ ! -f "${gate}/release" ]; do sleep 0.05; done`,
  );
  return {
    held: waitForPath(path.join(gate, 'held')),
    release: () => fs.writeFile(path.join(gate, 'release'), ''),
  };
}

describe("AdhocWorktreeService.create", () => {
  it("creates worktree at .hive/.worktrees/adhoc/<runId> and branch hive/adhoc/<runId>", async () => {
    const fixture = await createFixture();

    const result = await fixture.service.create();

    expect(result.runId).toBeTruthy();
    expect(result.path).toBe(
      path.join(fixture.hiveDir, ".worktrees", "adhoc", result.runId),
    );
    expect(result.branch).toBe(`hive/adhoc/${result.runId}`);
    expect(result.commit).toBe((await fixture.repoGit.revparse(['HEAD'])).trim());
    expect(await pathExists(result.path)).toBe(true);
    expect(await branchExists(fixture.repoGit, result.branch)).toBe(true);
    const metadata = JSON.parse(await fs.readFile(`${result.path}.json`, 'utf8'));
    expect(metadata).toMatchObject({
      schemaVersion: 1,
      mode: 'adhoc-single',
      runId: result.runId,
      baseCommit: result.commit,
    });
    expect(metadata.createdAt).toBeUndefined();
  });

  it("does not create .hive/features", async () => {
    const fixture = await createFixture();

    await fixture.service.create();

    expect(await pathExists(path.join(fixture.hiveDir, "features"))).toBe(false);
  });

  it("returns the existing worktree when the same safe explicit runId is provided", async () => {
    const fixture = await createFixture();

    const first = await fixture.service.create({ runId: "safe-run-id" });
    const second = await fixture.service.create({ runId: "safe-run-id" });

    expect(second.runId).toBe("safe-run-id");
    expect(second.path).toBe(first.path);
    expect(second.branch).toBe(first.branch);
  });

  it('refuses a sidecar symlink without modifying its target or leaving a worktree', async () => {
    const fixture = await createFixture();
    const runId = 'metadata-symlink';
    const workspacePath = path.join(fixture.hiveDir, '.worktrees', 'adhoc', runId);
    const external = path.join(fixture.repoPath, 'external.json');
    await fs.mkdir(path.dirname(workspacePath), { recursive: true });
    await fs.writeFile(external, 'preserve me\n');
    await fs.symlink(external, `${workspacePath}.json`);

    // Refused while checking the run for a binding, before Git runs.
    await expect(fixture.service.create({ runId })).rejects.toThrow(/path contains a symlink/);

    expect(await fs.readFile(external, 'utf8')).toBe('preserve me\n');
    expect(await pathExists(workspacePath)).toBe(false);
    expect(await branchExists(fixture.repoGit, `hive/adhoc/${runId}`)).toBe(false);
  });

  it("generates unique runIds across calls with no explicit runId", async () => {
    const fixture = await createFixture();

    const first = await fixture.service.create();
    const second = await fixture.service.create();

    expect(second.runId).not.toBe(first.runId);
    expect(second.path).not.toBe(first.path);
  });

  it("rejects unsafe runId values containing path separators or invalid characters", async () => {
    const fixture = await createFixture();

    await expect(fixture.service.create({ runId: "../escape" })).rejects.toThrow();
    await expect(fixture.service.create({ runId: "with/slash" })).rejects.toThrow();
    await expect(fixture.service.create({ runId: "with space" })).rejects.toThrow();
    await expect(fixture.service.create({ runId: "" })).rejects.toThrow();
  });

  it("returns a structured failure when the branch exists but the worktree path does not", async () => {
    const fixture = await createFixture();

    // Pre-create a branch that would collide with the generated branch.
    const runId = "collide-id";
    await fixture.repoGit.raw(["branch", `hive/adhoc/${runId}`]);

    await expect(fixture.service.create({ runId })).rejects.toThrow(/collision|exists/i);

    // Did not overwrite/create the worktree directory.
    expect(
      await pathExists(path.join(fixture.hiveDir, ".worktrees", "adhoc", runId)),
    ).toBe(false);
  });

  it("rejects an explicit runId when the path is an unrelated git repository", async () => {
    const fixture = await createFixture();
    const runId = "stale-run";
    const stalePath = path.join(fixture.hiveDir, ".worktrees", "adhoc", runId);

    await fs.mkdir(stalePath, { recursive: true });

    await expect(fixture.service.create({ runId })).rejects.toThrow(
      /without matching branch/i,
    );
  });

  it("rejects an explicit runId when path and branch exist but are not the same worktree", async () => {
    const fixture = await createFixture();
    const runId = "wrong-worktree";
    const stalePath = path.join(fixture.hiveDir, ".worktrees", "adhoc", runId);

    await fixture.repoGit.raw(["branch", `hive/adhoc/${runId}`]);
    await fs.mkdir(stalePath, { recursive: true });

    await expect(fixture.service.create({ runId })).rejects.toThrow(
      /do not match the requested ad-hoc worktree/i,
    );
  });

  it("rejects an explicit runId when an unrelated repo has the matching branch name", async () => {
    const fixture = await createFixture();
    const runId = "stale-matching-branch";
    const branchName = `hive/adhoc/${runId}`;
    const stalePath = path.join(fixture.hiveDir, ".worktrees", "adhoc", runId);

    await fixture.repoGit.raw(["branch", branchName]);
    await fs.mkdir(stalePath, { recursive: true });
    const staleGit = simpleGit(stalePath);
    await staleGit.raw(["init"]);
    await staleGit.raw(["config", "user.email", "test@example.com"]);
    await staleGit.raw(["config", "user.name", "Test User"]);
    await fs.writeFile(path.join(stalePath, "stale.txt"), "stale\n", "utf-8");
    await staleGit.add("stale.txt");
    await staleGit.commit("chore: stale repo");
    await staleGit.raw(["branch", "-M", branchName]);

    await expect(fixture.service.create({ runId })).rejects.toThrow(
      /do not match the requested ad-hoc worktree/i,
    );
  });
});

describe("AdhocWorktreeService.merge", () => {
  it('requires an explicit target expectation in the core service', async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: 'missing-target-expectation' });
    const rawService = new CoreAdhocWorktreeService({ baseDir: fixture.repoPath, hiveDir: fixture.hiveDir });

    const result = await rawService.merge(created.runId, 'squash', mergeMessage, { historyIntent: 'rewrite-private', sourceCommit: created.commit });

    expect(result).toMatchObject({
      success: false,
      reasonCode: 'INVALID_ARGUMENTS',
      phase: 'validation',
      mutation: 'none',
      retryable: false,
      action: 'correct_arguments',
    });
  });

  // The core service is used directly: no subclass supplies a strategy or intent.
  for (const { name, strategy, options } of [
    { name: 'a missing intent', strategy: undefined, options: {} },
    { name: 'missing options from an untyped caller', strategy: 'squash', options: undefined },
    { name: 'an unknown intent', strategy: 'merge', options: { historyIntent: 'published' } },
    { name: 'preserve-source with rebase', strategy: 'rebase', options: { historyIntent: 'preserve-source' } },
    { name: 'rewrite-private with merge', strategy: 'merge', options: { historyIntent: 'rewrite-private' } },
  ] as const) {
    it(`rejects ${name} before any Git access or mutation`, async () => {
      const fixture = await createFixture();
      const created = await fixture.service.create({ runId: 'intent-contract' });
      await fs.writeFile(path.join(created.path, 'source.txt'), 'source\n', 'utf-8');
      await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: source change'));
      const core = new CoreAdhocWorktreeService({ baseDir: fixture.repoPath, hiveDir: fixture.hiveDir });
      const expectedTarget = await readWorktreeTargetIdentity(fixture.repoPath);
      const beforeHead = (await fixture.repoGit.revparse(['HEAD'])).trim();
      const gitSpy = spyOn(core as any, 'getGit');

      const untypedMerge = core.merge.bind(core) as (...args: unknown[]) => Promise<AdhocMergeResult>;
      const result = await untypedMerge(
        created.runId,
        strategy,
        mergeMessage,
        options === undefined ? undefined : { ...options, expectedTarget, cleanup: 'worktree+branch' },
      );

      expect(gitSpy).not.toHaveBeenCalled();
      expect(result).toMatchObject({
        success: false,
        merged: false,
        reasonCode: 'INVALID_ARGUMENTS',
        phase: 'validation',
        mutation: 'none',
        action: 'correct_arguments',
      });
      expect('strategy' in result).toBe(false);
      expect((await fixture.repoGit.revparse(['HEAD'])).trim()).toBe(beforeHead);
      expect(await pathExists(created.path)).toBe(true);
      expect(await branchExists(fixture.repoGit, created.branch)).toBe(true);
    });
  }

  it('resolves an omitted strategy from rewrite-private as squash', async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: 'private-default-strategy' });
    await fs.writeFile(path.join(created.path, 'source.txt'), 'source\n', 'utf-8');
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: source change'));
    const core = new CoreAdhocWorktreeService({ baseDir: fixture.repoPath, hiveDir: fixture.hiveDir });

    const result = await core.merge(created.runId, undefined, mergeMessage, {
      historyIntent: 'rewrite-private',
      expectedTarget: await readWorktreeTargetIdentity(fixture.repoPath),
    });

    expect(result).toMatchObject({ success: true, merged: true, strategy: 'squash' });
    expect((await fixture.repoGit.raw(['rev-list', '--parents', '-n', '1', 'HEAD'])).trim().split(' ')).toHaveLength(2);
  });

  it('rejects target movement before no-op cleanup and retains the source', async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: 'target-moved-noop' });
    const inspected = await fixture.service.inspect(created.runId);
    await fs.writeFile(path.join(fixture.repoPath, 'target-only.txt'), 'moved\n');
    await fixture.repoGit.add('target-only.txt');
    await fixture.repoGit.commit('test: move target');
    const movedHead = (await fixture.repoGit.revparse(['HEAD'])).trim();

    const result = await fixture.service.merge(created.runId, 'squash', mergeMessage, {
      historyIntent: 'rewrite-private',
      sourceCommit: created.commit,
      expectedTarget: inspected!.target!,
      cleanup: 'worktree+branch',
    });

    expect(result).toMatchObject({
      success: false,
      reasonCode: 'TARGET_MISMATCH',
      mutation: 'none',
      retryable: false,
      action: 'inspect_state',
      expectedTarget: inspected!.target,
    });
    expect(result.observedTarget?.commit).toBe(movedHead);
    expect((await fixture.repoGit.revparse(['HEAD'])).trim()).toBe(movedHead);
    expect(await pathExists(created.path)).toBe(true);
    expect(await branchExists(fixture.repoGit, created.branch)).toBe(true);
  });

  it('rejects a caller path for another repository with the same ref and commit before no-op cleanup', async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: 'wrong-target-repository' });
    const cloneParent = await fs.mkdtemp(path.join(os.tmpdir(), 'hive-target-clone-'));
    tempDirs.push(cloneParent);
    const clonePath = path.join(cloneParent, 'repo');
    await simpleGit().clone(fixture.repoPath, clonePath);
    const wrongTarget = await readWorktreeTargetIdentity(clonePath);
    const actualTarget = await readWorktreeTargetIdentity(fixture.repoPath);
    expect(wrongTarget).toMatchObject({ ref: actualTarget.ref, commit: actualTarget.commit });
    expect(wrongTarget.path).not.toBe(actualTarget.path);

    const result = await fixture.service.merge(created.runId, 'squash', mergeMessage, {
      historyIntent: 'rewrite-private',
      sourceCommit: created.commit,
      expectedTarget: wrongTarget,
      cleanup: 'worktree+branch',
    });

    expect(result).toMatchObject({
      success: false,
      reasonCode: 'TARGET_MISMATCH',
      mutation: 'none',
      expectedTarget: wrongTarget,
      observedTarget: actualTarget,
    });
    expect((await fixture.repoGit.revparse(['HEAD'])).trim()).toBe(actualTarget.commit);
    expect(await pathExists(created.path)).toBe(true);
    expect(await branchExists(fixture.repoGit, created.branch)).toBe(true);
  });

  it('rejects a same-commit target branch switch', async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: 'target-branch-switch' });
    const inspected = await fixture.service.inspect(created.runId);
    await fixture.repoGit.raw(['branch', 'other-target', inspected!.target!.commit]);
    await fixture.repoGit.checkout('other-target');

    const result = await fixture.service.merge(created.runId, 'squash', mergeMessage, {
      historyIntent: 'rewrite-private',
      sourceCommit: created.commit,
      expectedTarget: inspected!.target!,
    });

    expect(result.reasonCode).toBe('TARGET_MISMATCH');
    expect(result.observedTarget).toEqual({ ...inspected!.target!, ref: 'refs/heads/other-target' });
  });

  it('reconciles a pinned target in the same worktree and squashes with fresh pins', async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: 'same-worktree-reconciliation' });
    await fs.writeFile(path.join(created.path, 'source-change.txt'), 'source\n');
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: source before reconciliation'));
    const oldSource = (await simpleGit(created.path).revparse(['HEAD'])).trim();
    await fs.writeFile(path.join(fixture.repoPath, 'target-change.txt'), 'target\n');
    await fixture.repoGit.add('target-change.txt');
    await fixture.repoGit.commit(testCommitMessage('feat: destination change'));
    const pinnedTarget = (await fixture.repoGit.revparse(['HEAD'])).trim();

    const sourceGit = simpleGit(created.path);
    await sourceGit.merge([pinnedTarget, '--no-edit']);
    const freshSource = (await sourceGit.revparse(['HEAD'])).trim();
    await sourceGit.raw(['merge-base', '--is-ancestor', oldSource, freshSource]);
    await sourceGit.raw(['merge-base', '--is-ancestor', pinnedTarget, freshSource]);
    const reconciled = await fixture.service.inspect(created.runId);

    const result = await fixture.service.merge(created.runId, 'squash', mergeMessage, {
      historyIntent: 'rewrite-private',
      sourceCommit: freshSource,
      expectedTarget: reconciled!.target!,
    });

    expect(result).toMatchObject({ success: true, merged: true, mutation: 'applied' });
    expect(await fs.readFile(path.join(fixture.repoPath, 'source-change.txt'), 'utf8')).toBe('source\n');
    expect(await fs.readFile(path.join(fixture.repoPath, 'target-change.txt'), 'utf8')).toBe('target\n');
  });

  it('preserves a published source tip after same-worktree reconciliation with protected local data', async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: 'published-source-reconciliation' });
    await fs.writeFile(path.join(created.path, 'source-change.txt'), 'source\n');
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: published source change'));
    const sourceGit = simpleGit(created.path);
    const published = (await sourceGit.revparse(['HEAD'])).trim();
    const remotePath = await fs.mkdtemp(path.join(os.tmpdir(), 'hive-published-remote-'));
    tempDirs.push(remotePath);
    await simpleGit().raw(['init', '--bare', remotePath]);
    await sourceGit.raw(['push', remotePath, `${published}:refs/heads/published`]);

    await fs.writeFile(path.join(fixture.repoPath, 'target-change.txt'), 'target\n');
    await fixture.repoGit.add('target-change.txt');
    await fixture.repoGit.commit(testCommitMessage('feat: destination change'));
    await fs.appendFile(path.join(fixture.repoPath, '.git', 'info', 'exclude'), 'build/\n', 'utf-8');
    const ignoredPath = path.join(fixture.repoPath, 'build', 'cache.bin');
    await fs.mkdir(path.dirname(ignoredPath));
    await fs.writeFile(ignoredPath, 'protected\n', 'utf-8');
    const pinnedTarget = (await fixture.repoGit.revparse(['HEAD'])).trim();
    await sourceGit.merge([pinnedTarget, '--no-edit']);
    const freshSource = (await sourceGit.revparse(['HEAD'])).trim();
    const reconciled = await fixture.service.inspect(created.runId);

    const result = await fixture.service.merge(created.runId, undefined, mergeMessage, {
      historyIntent: 'preserve-source',
      sourceCommit: freshSource,
      expectedTarget: reconciled!.target!,
      cleanup: 'worktree+branch',
    });

    const finalHead = (await fixture.repoGit.revparse(['HEAD'])).trim();
    expect(result).toMatchObject({ success: true, merged: true, strategy: 'merge', sha: finalHead, mutation: 'applied' });
    expect(gitIsAncestor(fixture.repoPath, published, finalHead)).toBe(true);
    expect(gitIsAncestor(fixture.repoPath, freshSource, finalHead)).toBe(true);
    expect(await fs.readFile(path.join(fixture.repoPath, 'source-change.txt'), 'utf8')).toBe('source\n');
    expect(await fs.readFile(path.join(fixture.repoPath, 'target-change.txt'), 'utf8')).toBe('target\n');
    expect(await fs.readFile(ignoredPath, 'utf-8')).toBe('protected\n');
    expect((await simpleGit(remotePath).revparse(['refs/heads/published'])).trim()).toBe(published);
  });

  it("defaults to squash merge and returns cleanup flags=false when cleanup is not requested", async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: "merge-run" });
    await fs.writeFile(path.join(created.path, "merge-file.txt"), "hi\n", "utf-8");
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('chore: merge content'));

    await fixture.repoGit.checkout("main");

    const result = await fixture.service.merge(
      created.runId,
      undefined,
      'feat: integrate ad-hoc work\n\nIntegrate the verified ad-hoc implementation as one commit.',
      { historyIntent: 'rewrite-private' },
    );

    expect(result.success).toBe(true);
    expect(result.merged).toBe(true);
    expect(result.strategy).toBe("squash");
    expect(await readHeadBody(fixture.repoPath)).toBe(
      'feat: integrate ad-hoc work\n\nIntegrate the verified ad-hoc implementation as one commit.',
    );
    expect(result.conflictState).toBe("none");
    expect(result.cleanup).toMatchObject({
      requested: 'none',
      outcome: 'not_requested',
      worktreeRemoved: false,
      branchDeleted: false,
      pruned: false,
    });
    expect(await pathExists(created.path)).toBe(true);
    expect(await branchExists(fixture.repoGit, created.branch)).toBe(true);
  });

  it('rejects a moved source branch when an exact source commit is pinned', async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: 'pinned-source-moved' });
    await fs.writeFile(path.join(created.path, 'first.txt'), 'first\n', 'utf-8');
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: first source commit'));
    const pinned = (await fixture.service.get(created.runId))!.commit;
    await fs.writeFile(path.join(created.path, 'second.txt'), 'second\n', 'utf-8');
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: second source commit'));
    const beforeHead = (await fixture.repoGit.revparse(['HEAD'])).trim();

    const result = await fixture.service.merge(created.runId, 'squash', mergeMessage, {
      historyIntent: 'rewrite-private',
      sourceCommit: pinned,
    });

    expect(result).toMatchObject({ success: false, merged: false, mutation: 'none' });
    expect(result.error).toMatch(/moved from pinned commit/);
    expect((await fixture.repoGit.revparse(['HEAD'])).trim()).toBe(beforeHead);
  });

  it('skips same-call cleanup when the source moves after integration', async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: 'source-moves-before-cleanup' });
    await fs.writeFile(path.join(created.path, 'source.txt'), 'source\n', 'utf-8');
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: source change'));
    const targetBefore = (await fixture.repoGit.revparse(['HEAD'])).trim();
    const readMessage = (fixture.service as any).readValidatedCommitMessage.bind(fixture.service);
    const readSpy = spyOn(fixture.service as any, 'readValidatedCommitMessage').mockImplementation(async (...args: any[]) => {
      const result = await readMessage(...args);
      await fixture.repoGit.raw(['update-ref', `refs/heads/${created.branch}`, targetBefore]);
      return result;
    });

    let result;
    try {
      result = await fixture.service.merge(created.runId, 'squash', mergeMessage, {
        historyIntent: 'rewrite-private',
        cleanup: 'worktree+branch',
      });
    } finally {
      readSpy.mockRestore();
    }

    expect(result.success).toBe(true);
    expect(result.cleanup.outcome).toBe('failed');
    expect(result.cleanup.failures).toEqual([
      expect.objectContaining({ step: 'identity-recheck' }),
    ]);
    expect(await pathExists(created.path)).toBe(true);
  });

  it("with cleanup: 'worktree+branch' removes worktree and deletes the ad-hoc branch", async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: "merge-cleanup-run" });
    await fs.writeFile(path.join(created.path, "merge-file.txt"), "hi\n", "utf-8");
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('chore: merge content'));

    await fixture.repoGit.checkout("main");

    const result = await fixture.service.merge(created.runId, "merge", mergeMessage, {
      historyIntent: 'preserve-source',
      cleanup: "worktree+branch",
    });

    expect(result.success).toBe(true);
    expect(result.merged).toBe(true);
    expect(result.cleanup.worktreeRemoved).toBe(true);
    expect(result.cleanup.branchDeleted).toBe(true);
    expect(await pathExists(created.path)).toBe(false);
    expect(await branchExists(fixture.repoGit, created.branch)).toBe(false);
  });

  it('does not delete a branch that advances between cleanup validation and deletion', async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: 'branch-delete-race' });
    await fs.writeFile(path.join(created.path, 'source.txt'), 'source\n');
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: source change'));
    const originalGetGit = (fixture.service as any).getGit.bind(fixture.service);
    let advanced: string | undefined;
    const gitSpy = spyOn(fixture.service as any, 'getGit').mockImplementation((cwd?: string) => {
      const git = originalGetGit(cwd);
      return new Proxy(git, {
        get(target, key) {
          if (key !== 'raw') return Reflect.get(target, key);
          return async (args: string[]) => {
            if (args[0] === 'update-ref' && args[1] === '-d') {
              advanced = (await fixture.repoGit.revparse(['HEAD'])).trim();
              await target.raw(['update-ref', args[2]!, advanced, args[3]!]);
            }
            return target.raw(args);
          };
        },
      });
    });
    let result;
    try {
      result = await fixture.service.merge(created.runId, 'merge', mergeMessage, { historyIntent: 'preserve-source', cleanup: 'worktree+branch' });
    } finally {
      gitSpy.mockRestore();
    }

    expect(result.cleanup.branchDeletion.status).toBe('failed');
    expect((await fixture.repoGit.revparse([created.branch])).trim()).toBe(advanced!);
  });

  it('joins divergent histories with identical endpoint trees under preserve-source before cleanup', async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: 'merge-converged-trees' });
    const worktreeGit = simpleGit(created.path);
    await fs.writeFile(path.join(created.path, 'tracked.txt'), 'branch-path\n', 'utf-8');
    await worktreeGit.add('-A');
    await worktreeGit.commit(testCommitMessage('feat: branch intermediate'));
    await fs.writeFile(path.join(created.path, 'tracked.txt'), 'converged\n', 'utf-8');
    await worktreeGit.add('-A');
    await worktreeGit.commit(testCommitMessage('feat: branch converges'));

    await fixture.repoGit.checkout('main');
    await fs.writeFile(path.join(fixture.repoPath, 'tracked.txt'), 'main-path\n', 'utf-8');
    await fixture.repoGit.add('-A');
    await fixture.repoGit.commit(testCommitMessage('feat: main intermediate'));
    await fs.writeFile(path.join(fixture.repoPath, 'tracked.txt'), 'converged\n', 'utf-8');
    await fixture.repoGit.add('-A');
    await fixture.repoGit.commit(testCommitMessage('feat: main converges'));
    const beforeHead = (await fixture.repoGit.revparse(['HEAD'])).trim();
    const beforeTree = (await fixture.repoGit.revparse(['HEAD^{tree}'])).trim();
    const sourceCommit = (await worktreeGit.revparse(['HEAD'])).trim();

    const result = await fixture.service.merge(created.runId, 'merge', mergeMessage, {
      historyIntent: 'preserve-source',
      cleanup: 'worktree+branch',
    });

    const afterHead = (await fixture.repoGit.revparse(['HEAD'])).trim();
    expect(result).toMatchObject({
      success: true,
      merged: true,
      sha: afterHead,
      filesChanged: [],
      mutation: 'applied',
      cleanup: { outcome: 'complete', worktreeRemoved: true, branchDeleted: true },
    });
    expect((await fixture.repoGit.raw(['rev-list', '--parents', '-n', '1', 'HEAD'])).trim().split(' ').slice(1))
      .toEqual([beforeHead, sourceCommit]);
    expect((await fixture.repoGit.revparse(['HEAD^{tree}'])).trim()).toBe(beforeTree);
    expect(gitIsAncestor(fixture.repoPath, sourceCommit, afterHead)).toBe(true);
  });

  for (const historyIntent of ['preserve-source', 'rewrite-private'] as const) {
    it(`classifies a source equal to the target as ALREADY_INTEGRATED under ${historyIntent}`, async () => {
      const fixture = await createFixture();
      const created = await fixture.service.create({ runId: `already-integrated-${historyIntent}` });
      const beforeHead = (await fixture.repoGit.revparse(['HEAD'])).trim();

      const result = await fixture.service.merge(created.runId, undefined, undefined, {
        historyIntent,
        cleanup: 'worktree+branch',
      });

      expect(result).toEqual({
        success: true,
        merged: false,
        strategy: historyIntent === 'preserve-source' ? 'merge' : 'squash',
        reason: 'already_integrated',
        reasonCode: 'ALREADY_INTEGRATED',
        cleanupEligible: true,
        filesChanged: [],
        conflicts: [],
        conflictState: 'none',
        cleanup: expect.objectContaining({ requested: 'worktree+branch', outcome: 'complete' }),
        phase: 'integration',
        mutation: 'none',
        retryable: false,
        action: 'none',
      });
      expect((await fixture.repoGit.revparse(['HEAD'])).trim()).toBe(beforeHead);
      expect(await pathExists(created.path)).toBe(false);
      expect(await branchExists(fixture.repoGit, created.branch)).toBe(false);
    });
  }

  it('classifies a contained source before local-data eligibility when target trees differ', async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: 'contained-different-trees' });
    await fs.writeFile(path.join(fixture.repoPath, 'target-only.txt'), 'target change\n', 'utf-8');
    await fixture.repoGit.add('-A');
    await fixture.repoGit.commit(testCommitMessage('feat: advance target past the source'));
    await fs.appendFile(path.join(fixture.repoPath, '.git', 'info', 'exclude'), 'build/\n', 'utf-8');
    const ignoredPath = path.join(fixture.repoPath, 'build', 'cache.bin');
    await fs.mkdir(path.dirname(ignoredPath));
    await fs.writeFile(ignoredPath, 'protected\n', 'utf-8');
    const beforeHead = (await fixture.repoGit.revparse(['HEAD'])).trim();

    const result = await fixture.service.merge(created.runId, 'rebase', undefined, { historyIntent: 'rewrite-private' });

    expect(result).toMatchObject({ success: true, merged: false, reasonCode: 'ALREADY_INTEGRATED', mutation: 'none' });
    expect((await fixture.repoGit.revparse(['HEAD'])).trim()).toBe(beforeHead);
    expect(await fs.readFile(ignoredPath, 'utf-8')).toBe('protected\n');
  });

  it('retains a contained source placement when the cleanup ancestry proof cannot be read', async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: 'contained-proof-unreadable' });
    const originalGetGit = (fixture.service as any).getGit.bind(fixture.service);
    let ancestryReads = 0;
    const gitSpy = spyOn(fixture.service as any, 'getGit').mockImplementation((cwd?: string) => {
      const git = originalGetGit(cwd);
      return new Proxy(git, {
        get(target, key) {
          if (key !== 'raw') return Reflect.get(target, key);
          return async (args: string[]) => {
            // The first read classifies the work; the second is the cleanup proof.
            if (args[0] === 'rev-list' && args[1] === '--count' && ++ancestryReads === 2) {
              throw new Error('simulated proof read failure');
            }
            return target.raw(args);
          };
        },
      });
    });
    let result;
    try {
      result = await fixture.service.merge(created.runId, undefined, undefined, {
        historyIntent: 'preserve-source',
        cleanup: 'worktree+branch',
      });
    } finally {
      gitSpy.mockRestore();
    }

    expect(result).toMatchObject({
      success: true,
      merged: false,
      reason: 'already_integrated',
      reasonCode: 'CLEANUP_FAILED',
      action: 'cleanup_only',
      retryable: false,
      mutation: 'none',
      cleanup: { outcome: 'failed' },
    });
    expect(result.cleanup.failures).toEqual([
      expect.objectContaining({ step: 'ancestry-proof', cause: expect.stringMatching(/simulated proof read failure/) }),
    ]);
    expect(await pathExists(created.path)).toBe(true);
    expect(await branchExists(fixture.repoGit, created.branch)).toBe(true);
  });

  it('retains the preservation commit and placement when post-merge ancestry cannot be read', async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: 'post-merge-ancestry-unreadable' });
    await fs.writeFile(path.join(created.path, 'source.txt'), 'source\n', 'utf-8');
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: source change'));
    const beforeHead = (await fixture.repoGit.revparse(['HEAD'])).trim();
    const sourceCommit = (await fixture.repoGit.revparse([created.branch])).trim();
    const originalGetGit = (fixture.service as any).getGit.bind(fixture.service);
    const gitSpy = spyOn(fixture.service as any, 'getGit').mockImplementation((cwd?: string) => {
      const git = originalGetGit(cwd);
      return new Proxy(git, {
        get(target, key) {
          if (key !== 'raw') return Reflect.get(target, key);
          return async (args: string[]) => {
            const left = args[0] === 'rev-list' && args[1] === '--count' ? args[2]!.split('..')[0] : undefined;
            if (left && left !== beforeHead && left !== sourceCommit) throw new Error('simulated ancestry read failure');
            return target.raw(args);
          };
        },
      });
    });
    let result;
    try {
      result = await fixture.service.merge(created.runId, 'merge', mergeMessage, {
        historyIntent: 'preserve-source',
        cleanup: 'worktree+branch',
      });
    } finally {
      gitSpy.mockRestore();
    }

    const afterHead = (await fixture.repoGit.revparse(['HEAD'])).trim();
    expect(afterHead).not.toBe(beforeHead);
    expect(result).toMatchObject({
      success: false,
      reasonCode: 'POST_INTEGRATION_VERIFICATION_FAILED',
      mutation: 'applied',
      action: 'inspect_state',
      observedTarget: { commit: afterHead },
    });
    expect(await pathExists(created.path)).toBe(true);
    expect(await branchExists(fixture.repoGit, created.branch)).toBe(true);
  });

  // The reported delta must describe the integration, not the endpoint
  // comparison: a target that advanced independently after the ad-hoc branch
  // forked contributes its own files to `git diff <start> <branch>`, and those
  // must not appear in `filesChanged`.
  for (const strategy of ["squash", "merge", "rebase"] as const) {
    it(`reports only integration paths in filesChanged for ${strategy} when the target advanced independently`, async () => {
      const fixture = await createFixture();
      const created = await fixture.service.create({ runId: `target-advanced-${strategy}` });
      await fs.writeFile(path.join(created.path, "adhoc-only.txt"), "from ad-hoc branch\n", "utf-8");
      await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: ad-hoc-only change'));

      await fixture.repoGit.checkout("main");
      await fs.writeFile(path.join(fixture.repoPath, "main-only.txt"), "from main after fork\n", "utf-8");
      await fixture.repoGit.add("-A");
      await fixture.repoGit.commit(testCommitMessage("feat: independent target advance"));
      const beforeHead = (await fixture.repoGit.revparse(["HEAD"])).trim();
      const endpointDiff = (
        await fixture.repoGit.diff([beforeHead, created.branch, "--name-only"])
      ).split("\n").map((line) => line.trim()).filter(Boolean);

      // Sanity: the pre-merge endpoint comparison does see the target-only file.
      expect(endpointDiff).toContain("main-only.txt");
      expect(endpointDiff).toContain("adhoc-only.txt");

      const result = await fixture.service.merge(created.runId, strategy, strategy === "rebase" ? undefined : mergeMessage, { historyIntent: intentFor(strategy) });

      expect(result).toMatchObject({
        success: true,
        merged: true,
        strategy,
        mutation: "applied",
        retryable: false,
        action: "none",
      });
      expect(result.sha).toBeTruthy();
      expect(result.filesChanged).toEqual(["adhoc-only.txt"]);
      expect(result.filesChanged).not.toContain("main-only.txt");

      const observed = (
        await fixture.repoGit.diff([beforeHead, result.sha!, "--name-only"])
      ).split("\n").map((line) => line.trim()).filter(Boolean);
      expect(result.filesChanged).toEqual(observed);
      expect(await pathExists(path.join(fixture.repoPath, "adhoc-only.txt"))).toBe(true);
      expect(await pathExists(path.join(fixture.repoPath, "main-only.txt"))).toBe(true);
    });
  }

  it("does not report merged=true when rebase applies no source commits", async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: "rebase-no-applicable-commits" });
    // Source branch carries a commit whose net tracked change already exists on
    // main, so the endpoint trees match and nothing is applicable.
    await fs.writeFile(path.join(created.path, "tracked.txt"), "already on main\n", "utf-8");
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: converges with target'));

    await fixture.repoGit.checkout("main");
    await fs.writeFile(path.join(fixture.repoPath, "tracked.txt"), "already on main\n", "utf-8");
    await fixture.repoGit.add("-A");
    await fixture.repoGit.commit(testCommitMessage('feat: target already contains the change'));
    const beforeHead = (await fixture.repoGit.revparse(["HEAD"])).trim();

    const result = await fixture.service.merge(created.runId, "rebase", undefined, { historyIntent: 'rewrite-private' });

    expect(result).toMatchObject({
      success: true,
      merged: false,
      reasonCode: "NO_TRACKED_CHANGES",
      filesChanged: [],
      mutation: "none",
      retryable: false,
      action: "none",
    });
    expect("sha" in result).toBe(false);
    expect((await fixture.repoGit.revparse(["HEAD"])).trim()).toBe(beforeHead);
    expect((await fixture.repoGit.status()).isClean()).toBe(true);
  });

  it("preserves a disjoint untracked target file during integration", async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: "dirty-target-classification" });
    await fs.writeFile(path.join(created.path, "adhoc-file.txt"), "content\n", "utf-8");
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: ad-hoc change'));

    await fixture.repoGit.checkout("main");
    const dirtyPath = path.join(fixture.repoPath, "user-note.txt");
    await fs.writeFile(dirtyPath, "untracked user content\n", "utf-8");
    const beforeHead = (await fixture.repoGit.revparse(["HEAD"])).trim();

    const result = await fixture.service.merge(created.runId, "squash", mergeMessage, { historyIntent: 'rewrite-private' });

    expect(result).toMatchObject({ success: true, merged: true, filesChanged: ['adhoc-file.txt'] });
    expect((await fixture.repoGit.revparse(["HEAD"])).trim()).not.toBe(beforeHead);
    expect(await fs.readFile(dirtyPath, "utf-8")).toBe("untracked user content\n");
  });

  it('rejects an untracked directory descendant collision without mutation', async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: 'untracked-descendant-collision' });
    await fs.writeFile(path.join(created.path, 'generated'), 'task file\n', 'utf-8');
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: add generated file'));
    const targetPath = path.join(fixture.repoPath, 'generated', 'user-note.txt');
    await fs.mkdir(path.dirname(targetPath), { recursive: true });
    await fs.writeFile(targetPath, 'user content\n', 'utf-8');
    const beforeHead = (await fixture.repoGit.revparse(['HEAD'])).trim();

    const result = await fixture.service.merge(created.runId, 'squash', mergeMessage, { historyIntent: 'rewrite-private' });

    expect(result).toMatchObject({ success: false, reasonCode: 'TARGET_DIRTY', mutation: 'none' });
    expect(result.error).toMatch(/untracked path.*generated\/user-note\.txt.*collides/i);
    expect((await fixture.repoGit.revparse(['HEAD'])).trim()).toBe(beforeHead);
    expect(await fs.readFile(targetPath, 'utf-8')).toBe('user content\n');
  });

  it("classifies an active Git operation as GIT_OPERATION_IN_PROGRESS", async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: "active-state-classification" });
    await fs.writeFile(path.join(created.path, "adhoc-file.txt"), "content\n", "utf-8");
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: ad-hoc change'));

    await fixture.repoGit.checkout("main");
    await fs.writeFile(path.join(fixture.repoPath, ".git", "MERGE_HEAD"), "deadbeef\n", "utf-8");
    const beforeHead = (await fixture.repoGit.revparse(["HEAD"])).trim();

    const result = await fixture.service.merge(created.runId, "squash", mergeMessage, { historyIntent: 'rewrite-private' });

    expect(result).toMatchObject({
      success: false,
      merged: false,
      reasonCode: "GIT_OPERATION_IN_PROGRESS",
      phase: "preflight",
      mutation: "none",
      retryable: false,
      action: "inspect_state",
    });
    expect((await fixture.repoGit.revparse(["HEAD"])).trim()).toBe(beforeHead);
    expect(await branchExists(fixture.repoGit, created.branch)).toBe(true);
  });

  it("returns a cleanup-eligible no-op when an ad-hoc branch has commits but zero tracked diff", async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: "merge-no-change-run" });
    await fs.writeFile(path.join(created.path, "tracked.txt"), "transient ad-hoc change\n", "utf-8");
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('chore: transient ad-hoc change'));
    await fs.writeFile(path.join(created.path, "tracked.txt"), "base\n", "utf-8");
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('revert: transient ad-hoc change'));
    await fixture.repoGit.checkout("main");
    const beforeHead = (await fixture.repoGit.revparse(["HEAD"])).trim();

    const result = await fixture.service.merge(created.runId, "squash", undefined, {
      historyIntent: 'rewrite-private',
      cleanup: "worktree+branch",
    });

    expect(result).toMatchObject({
      success: true,
      merged: false,
      strategy: "squash",
      reason: "nothing_to_merge",
      reasonCode: "NO_TRACKED_CHANGES",
      filesChanged: [],
      conflicts: [],
      conflictState: "none",
      cleanupEligible: true,
      cleanup: {
        worktreeRemoved: true,
        branchDeleted: true,
        pruned: true,
      },
    });
    expect("sha" in result).toBe(false);
    expect((await fixture.repoGit.revparse(["HEAD"])).trim()).toBe(beforeHead);
    expect(await pathExists(created.path)).toBe(false);
    expect(await branchExists(fixture.repoGit, created.branch)).toBe(false);
  });

  // The same Git operation state a rollback must leave behind refuses before anything changes, including the
  // destructive cleanup of a net-zero or already contained source on an otherwise clean target.
  for (const stateName of ["MERGE_HEAD", "rebase-merge", "CHERRY_PICK_HEAD", "REVERT_HEAD", "SQUASH_MSG", "index.lock"] as const) {
    it(`fails safely when a net-zero or contained ad-hoc merge sees active ${stateName} state`, async () => {
      const fixture = await createFixture();
      const netZero = await fixture.service.create({ runId: `merge-active-${stateName.toLowerCase().replace(/[^a-z0-9]/g, "-")}` });
      await fs.writeFile(path.join(netZero.path, "tracked.txt"), "transient ad-hoc change\n", "utf-8");
      await commitAdhocChanges(fixture.service, netZero.runId, testCommitMessage('chore: transient ad-hoc change'));
      await fs.writeFile(path.join(netZero.path, "tracked.txt"), "base\n", "utf-8");
      await commitAdhocChanges(fixture.service, netZero.runId, testCommitMessage('revert: transient ad-hoc change'));
      const contained = await fixture.service.create({ runId: `contained-active-${stateName.toLowerCase().replace(/[^a-z0-9]/g, "-")}` });
      await fixture.repoGit.checkout("main");
      await fs.writeFile(path.join(fixture.repoPath, ".git", stateName), "deadbeef\n", "utf-8");
      expect((await fixture.repoGit.status()).isClean()).toBe(true);

      for (const created of [netZero, contained]) {
        const result = await fixture.service.merge(created.runId, "squash", undefined, {
          historyIntent: 'rewrite-private',
          cleanup: "worktree+branch",
        });

        expect(result).toMatchObject({
          success: false,
          merged: false,
          strategy: "squash",
          reasonCode: "GIT_OPERATION_IN_PROGRESS",
          mutation: "none",
          filesChanged: [],
          conflicts: [],
          conflictState: "none",
          cleanup: {
            worktreeRemoved: false,
            branchDeleted: false,
            pruned: false,
          },
        });
        expect(result.error).toContain(stateName);
        expect(await pathExists(created.path)).toBe(true);
        expect(await branchExists(fixture.repoGit, created.branch)).toBe(true);
      }
      const markers = path.join(fixture.hiveDir, '.locks', 'operations');
      expect(await pathExists(markers) ? await fs.readdir(markers) : []).toEqual([]);
    });
  }

  it("integrates over an AUTO_MERGE that an earlier successful cherry-pick left behind", async () => {
    const fixture = await createFixture();
    const first = await fixture.service.create({ runId: "rebased-first" });
    for (const name of ["one", "two"]) {
      await fs.writeFile(path.join(first.path, `${name}.txt`), `${name}\n`, "utf-8");
      await commitAdhocChanges(fixture.service, first.runId, testCommitMessage(`feat: add ${name}`));
    }
    await fixture.repoGit.checkout("main");
    await fs.writeFile(path.join(fixture.repoPath, "main.txt"), "main\n", "utf-8");
    await fixture.repoGit.add("main.txt");
    await fixture.repoGit.commit(testCommitMessage("feat: advance main"));
    expect(await fixture.service.merge(first.runId, "rebase", undefined, { historyIntent: 'rewrite-private' })).toMatchObject({ success: true, merged: true });
    // Git's sequencer keeps AUTO_MERGE after a clean pick; it marks no open operation.
    expect(await pathExists(path.join(fixture.repoPath, ".git", "AUTO_MERGE"))).toBe(true);

    const next = await fixture.service.create({ runId: "after-rebase" });
    await fs.writeFile(path.join(next.path, "next.txt"), "next\n", "utf-8");
    await commitAdhocChanges(fixture.service, next.runId, testCommitMessage('feat: add next'));
    expect(await fixture.service.merge(next.runId, "squash", mergeMessage, { historyIntent: 'rewrite-private', cleanup: "worktree+branch" })).toMatchObject({ success: true, merged: true, cleanup: { outcome: "complete" } });
  });

  it("returns an error for strategy: 'rebase' with a custom message", async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: "merge-rebase-run" });

    const result = await fixture.service.merge(created.runId, "rebase", "custom rebase msg", { historyIntent: 'rewrite-private' });

    expect(result.success).toBe(false);
    expect(result.merged).toBe(false);
    expect(result.strategy).toBe("rebase");
    expect(result.error).toBeTruthy();
  });

  it('preserves one-line historical source messages verbatim under preserve-source', async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: 'one-line-source-merge' });
    const worktreeGit = simpleGit(created.path);
    await fs.writeFile(path.join(created.path, 'historic-source.txt'), 'historic\n', 'utf-8');
    await worktreeGit.add('-A');
    await worktreeGit.commit('subject only');
    const sourceCommit = (await worktreeGit.revparse(['HEAD'])).trim();
    await fixture.repoGit.checkout('main');

    const result = await fixture.service.merge(
      created.runId,
      'merge',
      'feat: merge structured history\n\nPreserve independently valuable source commits.',
      { historyIntent: 'preserve-source' },
    );

    expect(result).toMatchObject({ success: true, merged: true, filesChanged: ['historic-source.txt'] });
    expect(gitIsAncestor(fixture.repoPath, sourceCommit, result.sha!)).toBe(true);
    expect((await fixture.repoGit.raw(['show', '-s', '--format=%B', sourceCommit])).trim()).toBe('subject only');
  });

  it('still rejects an invalid new aggregate message under preserve-source before mutation', async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: 'invalid-preservation-message' });
    await fs.writeFile(path.join(created.path, 'source.txt'), 'source\n', 'utf-8');
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: source change'));
    const beforeHead = (await fixture.repoGit.revparse(['HEAD'])).trim();

    const result = await fixture.service.merge(created.runId, undefined, 'subject only', { historyIntent: 'preserve-source' });

    expect(result).toMatchObject({ success: false, strategy: 'merge', reasonCode: 'INVALID_MERGE_MESSAGE', mutation: 'none' });
    expect((await fixture.repoGit.revparse(['HEAD'])).trim()).toBe(beforeHead);
  });

  it('rejects a malformed later source commit before rebase mutates the target', async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: 'invalid-later-source-rebase' });
    const worktreeGit = simpleGit(created.path);
    await fs.writeFile(path.join(created.path, 'valid-source.txt'), 'good\n', 'utf-8');
    await worktreeGit.add('-A');
    await worktreeGit.commit(testCommitMessage('feat: valid first ad-hoc source commit'));
    await fs.writeFile(path.join(created.path, 'malformed-source.txt'), 'bad\n', 'utf-8');
    await worktreeGit.add('-A');
    await worktreeGit.raw(['commit', '-m', 'subject line\ncontinued subject\n\nDescriptive body.']);
    const malformedHead = (await worktreeGit.revparse(['HEAD'])).trim();
    await fixture.repoGit.checkout('main');
    const beforeHead = (await fixture.repoGit.revparse(['HEAD'])).trim();

    const result = await fixture.service.merge(created.runId, 'rebase', undefined, { historyIntent: 'rewrite-private' });

    expect(result.success).toBe(false);
    expect(result.error).toContain(malformedHead.slice(0, 7));
    expect(result.error).toMatch(/source commit.*subject.*blank line.*body/i);
    expect((await fixture.repoGit.revparse(['HEAD'])).trim()).toBe(beforeHead);
    expect((await fixture.repoGit.status()).isClean()).toBe(true);
  });

  it('restores the target after a squash conflict', async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: 'squash-conflict' });
    await fs.writeFile(path.join(created.path, 'tracked.txt'), 'task side\n', 'utf-8');
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: conflicting ad-hoc source'));
    await fs.writeFile(path.join(fixture.repoPath, 'tracked.txt'), 'main side\n', 'utf-8');
    await fixture.repoGit.add('-A');
    await fixture.repoGit.commit(testCommitMessage('feat: conflicting ad-hoc target'));
    const beforeHead = (await fixture.repoGit.revparse(['HEAD'])).trim();

    const result = await fixture.service.merge(created.runId, 'squash', mergeMessage, { historyIntent: 'rewrite-private' });

    expect(result).toMatchObject({
      success: false,
      merged: false,
      conflictState: 'aborted',
      conflicts: ['tracked.txt'],
    });
    expect((await fixture.repoGit.revparse(['HEAD'])).trim()).toBe(beforeHead);
    expect((await fixture.repoGit.status()).isClean()).toBe(true);
  });

  it('restores the target when the squash commit hook fails', async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: 'squash-hook-failure' });
    await fs.writeFile(path.join(created.path, 'new-file.txt'), 'new\n', 'utf-8');
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: ad-hoc source change'));
    const hookPath = path.join(fixture.repoPath, '.git', 'hooks', 'prepare-commit-msg');
    await fs.writeFile(hookPath, '#!/bin/sh\nexit 1\n', 'utf-8');
    await fs.chmod(hookPath, 0o755);
    await fixture.repoGit.raw(['config', 'core.hooksPath', path.dirname(hookPath)]);
    const beforeHead = (await fixture.repoGit.revparse(['HEAD'])).trim();

    const result = await fixture.service.merge(created.runId, 'squash', mergeMessage, { historyIntent: 'rewrite-private' });

    expect(result.success).toBe(false);
    expect(result.merged).toBe(false);
    expect((await fixture.repoGit.revparse(['HEAD'])).trim()).toBe(beforeHead);
    expect((await fixture.repoGit.status()).isClean()).toBe(true);
  });

  for (const strategy of ['squash', 'merge'] as const) {
    it(`removes an invalid ${strategy} aggregate commit rewritten by a hook`, async () => {
      const fixture = await createFixture();
      const created = await fixture.service.create({ runId: `hook-rewritten-${strategy}` });
      await fs.writeFile(path.join(created.path, 'new-file.txt'), 'new\n', 'utf-8');
      await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: ad-hoc source change'));
      const hookBody = strategy === 'squash'
        ? `printf '%s\\n' 'subject only' > "$1"`
        : `printf '%s\\n' 'subject line' 'continued subject' '' 'Descriptive body.' > "$1"`;
      await installPrepareCommitMessageHook(fixture.repoPath, hookBody);
      const beforeHead = (await fixture.repoGit.revparse(['HEAD'])).trim();

      const result = await fixture.service.merge(created.runId, strategy, mergeMessage, { historyIntent: intentFor(strategy) });

      expect(result.success).toBe(false);
      expect(result.merged).toBe(false);
      expect(result.error).toMatch(/subject.*blank line.*body/i);
      expect((await fixture.repoGit.revparse(['HEAD'])).trim()).toBe(beforeHead);
      expect((await fixture.repoGit.status()).isClean()).toBe(true);
    });
  }

  it('removes an invalid cherry-picked commit rewritten by a hook', async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: 'hook-rewritten-rebase' });
    await fs.writeFile(path.join(created.path, 'new-file.txt'), 'new\n', 'utf-8');
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: ad-hoc source change'));
    await installPrepareCommitMessageHook(fixture.repoPath, `printf '%s\\n' 'subject only' > "$1"`);
    const beforeHead = (await fixture.repoGit.revparse(['HEAD'])).trim();

    const result = await fixture.service.merge(created.runId, 'rebase', undefined, { historyIntent: 'rewrite-private' });

    expect(result.success).toBe(false);
    expect(result.merged).toBe(false);
    expect(result.error).toMatch(/subject.*blank line.*body/i);
    expect((await fixture.repoGit.revparse(['HEAD'])).trim()).toBe(beforeHead);
    expect((await fixture.repoGit.status()).isClean()).toBe(true);
  });

  it('does not preserve a hook failure merely because its error mentions conflict', async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: 'hook-conflict-sentinel' });
    await fs.writeFile(path.join(created.path, 'new-file.txt'), 'new\n', 'utf-8');
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: ad-hoc source change'));
    await installPrepareCommitMessageHook(fixture.repoPath, `printf '%s\\n' 'hook conflict sentinel' >&2\nexit 1`);
    const beforeHead = (await fixture.repoGit.revparse(['HEAD'])).trim();

    const result = await fixture.service.merge(created.runId, 'squash', mergeMessage, {
      historyIntent: 'rewrite-private',
      preserveConflicts: true,
    });

    expect(result).toMatchObject({ success: false, merged: false, conflictState: 'none', conflicts: [] });
    expect((await fixture.repoGit.revparse(['HEAD'])).trim()).toBe(beforeHead);
    expect((await fixture.repoGit.status()).isClean()).toBe(true);
  });

  it('restores the target when the second cherry-pick fails', async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: 'second-cherry-pick-failure' });
    const worktreeGit = simpleGit(created.path);
    await fs.writeFile(path.join(created.path, 'first.txt'), 'first\n', 'utf-8');
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: first ad-hoc source commit'));
    await fs.writeFile(path.join(created.path, 'tracked.txt'), 'task side\n', 'utf-8');
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: conflicting second ad-hoc source commit'));
    expect((await worktreeGit.log()).total).toBeGreaterThanOrEqual(3);

    await fs.writeFile(path.join(fixture.repoPath, 'tracked.txt'), 'main side\n', 'utf-8');
    await fixture.repoGit.add('-A');
    await fixture.repoGit.commit(testCommitMessage('feat: conflicting ad-hoc target commit'));
    const beforeHead = (await fixture.repoGit.revparse(['HEAD'])).trim();

    const result = await fixture.service.merge(created.runId, 'rebase', undefined, { historyIntent: 'rewrite-private' });

    expect(result).toMatchObject({
      success: false,
      merged: false,
      conflictState: 'aborted',
      reasonCode: 'MERGE_CONFLICT_ABORTED',
      phase: 'integration',
      mutation: 'none',
      retryable: true,
      action: 'retry_same_operation',
      filesChanged: [],
    });
    expect((await fixture.repoGit.revparse(['HEAD'])).trim()).toBe(beforeHead);
    expect((await fixture.repoGit.status()).isClean()).toBe(true);
  });

  it('retains an externally moved target when the second cherry-pick conflicts', async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: 'second-cherry-pick-external-move' });
    const worktreeGit = simpleGit(created.path);
    await fs.writeFile(path.join(created.path, 'first.txt'), 'first\n', 'utf-8');
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: first source commit'));
    await fs.writeFile(path.join(created.path, 'tracked.txt'), 'task side\n', 'utf-8');
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: conflicting second source commit'));
    expect((await worktreeGit.log()).total).toBeGreaterThanOrEqual(3);

    await fs.writeFile(path.join(fixture.repoPath, 'tracked.txt'), 'main side\n', 'utf-8');
    await fixture.repoGit.add('-A');
    await fixture.repoGit.commit(testCommitMessage('feat: conflicting target commit'));
    await fixture.repoGit.checkoutLocalBranch('external-target');
    await fs.writeFile(path.join(fixture.repoPath, 'external.txt'), 'external\n', 'utf-8');
    await fixture.repoGit.add('-A');
    await fixture.repoGit.commit(testCommitMessage('feat: external target move'));
    const externalHead = (await fixture.repoGit.revparse(['HEAD'])).trim();
    await fixture.repoGit.checkout('main');

    const originalGetGit = (fixture.service as any).getGit.bind(fixture.service);
    let cherryPicks = 0;
    const gitSpy = spyOn(fixture.service as any, 'getGit').mockImplementation((cwd?: string) => {
      const git = originalGetGit(cwd);
      if (cwd !== undefined) return git;
      return new Proxy(git, {
        get(target, key) {
          if (key !== 'raw') return Reflect.get(target, key);
          return async (args: string[]) => {
            if (!args.includes('cherry-pick')) return target.raw(args);
            cherryPicks += 1;
            try {
              return await target.raw(args);
            } catch (error) {
              if (cherryPicks === 2) {
                await target.raw(['update-ref', 'refs/heads/main', externalHead]);
              }
              throw error;
            }
          };
        },
      });
    });

    let result;
    try {
      result = await fixture.service.merge(created.runId, 'rebase', undefined, { historyIntent: 'rewrite-private' });
    } finally {
      gitSpy.mockRestore();
    }

    expect(result).toMatchObject({
      success: false,
      reasonCode: 'POST_INTEGRATION_VERIFICATION_FAILED',
      mutation: 'unknown',
      conflictState: 'preserved',
      observedTarget: { commit: externalHead },
    });
    expect((await fixture.repoGit.revparse(['HEAD'])).trim()).toBe(externalHead);
    expect(await pathExists(created.path)).toBe(true);
    expect(await branchExists(fixture.repoGit, created.branch)).toBe(true);
  });

  it('retains an externally moved target after a non-conflict cherry-pick error', async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: 'cherry-pick-error-external-move' });
    await fs.writeFile(path.join(created.path, 'source.txt'), 'source\n', 'utf-8');
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: source commit'));

    await fixture.repoGit.checkoutLocalBranch('external-target');
    await fs.writeFile(path.join(fixture.repoPath, 'external.txt'), 'external\n', 'utf-8');
    await fixture.repoGit.add('-A');
    await fixture.repoGit.commit(testCommitMessage('feat: external target move'));
    const externalHead = (await fixture.repoGit.revparse(['HEAD'])).trim();
    await fixture.repoGit.checkout('main');

    const originalGetGit = (fixture.service as any).getGit.bind(fixture.service);
    const gitSpy = spyOn(fixture.service as any, 'getGit').mockImplementation((cwd?: string) => {
      const git = originalGetGit(cwd);
      if (cwd !== undefined) return git;
      return new Proxy(git, {
        get(target, key) {
          if (key !== 'raw') return Reflect.get(target, key);
          return async (args: string[]) => {
            if (args.includes('cherry-pick')) {
              await target.raw(['update-ref', 'refs/heads/main', externalHead]);
              throw new Error('simulated cherry-pick failure after external movement');
            }
            return target.raw(args);
          };
        },
      });
    });

    let result;
    try {
      result = await fixture.service.merge(created.runId, 'rebase', undefined, { historyIntent: 'rewrite-private' });
    } finally {
      gitSpy.mockRestore();
    }

    expect(result).toMatchObject({
      success: false,
      reasonCode: 'POST_INTEGRATION_VERIFICATION_FAILED',
      mutation: 'unknown',
      conflictState: 'none',
      observedTarget: { commit: externalHead },
    });
    expect(result.error).toContain('simulated cherry-pick failure after external movement');
    expect((await fixture.repoGit.revparse(['HEAD'])).trim()).toBe(externalHead);
    expect(await pathExists(created.path)).toBe(true);
    expect(await branchExists(fixture.repoGit, created.branch)).toBe(true);
  });

  it('classifies rebase plus a non-blank message as MESSAGE_NOT_ALLOWED_FOR_REBASE', async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: 'rebase-message-classification' });
    await fs.writeFile(path.join(created.path, 'adhoc-file.txt'), 'content\n', 'utf-8');
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: ad-hoc change'));
    await fixture.repoGit.checkout('main');
    const beforeHead = (await fixture.repoGit.revparse(['HEAD'])).trim();

    const result = await fixture.service.merge(created.runId, 'rebase', 'feat: custom rebase message\n\nBody.', { historyIntent: 'rewrite-private' });

    expect(result).toMatchObject({
      success: false,
      merged: false,
      reasonCode: 'MESSAGE_NOT_ALLOWED_FOR_REBASE',
      phase: 'validation',
      mutation: 'none',
      retryable: false,
      action: 'correct_arguments',
    });
    expect((await fixture.repoGit.revparse(['HEAD'])).trim()).toBe(beforeHead);
  });

  it('classifies a malformed aggregate message as INVALID_MERGE_MESSAGE before mutation', async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: 'invalid-merge-message' });
    await fs.writeFile(path.join(created.path, 'adhoc-file.txt'), 'content\n', 'utf-8');
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: ad-hoc change'));
    await fixture.repoGit.checkout('main');
    const beforeHead = (await fixture.repoGit.revparse(['HEAD'])).trim();

    const result = await fixture.service.merge(created.runId, 'squash', 'subject only', { historyIntent: 'rewrite-private' });

    expect(result).toMatchObject({
      success: false,
      merged: false,
      reasonCode: 'INVALID_MERGE_MESSAGE',
      phase: 'validation',
      mutation: 'none',
      retryable: false,
      action: 'correct_arguments',
    });
    expect(result.error).toMatch(/subject.*blank line.*body/i);
    expect((await fixture.repoGit.revparse(['HEAD'])).trim()).toBe(beforeHead);
  });

  it('classifies a malformed source commit for private replay as INVALID_COMMIT_MESSAGE before mutation', async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: 'invalid-source-commit-message' });
    const worktreeGit = simpleGit(created.path);
    await fs.writeFile(path.join(created.path, 'bad-source.txt'), 'bad\n', 'utf-8');
    await worktreeGit.add('-A');
    await worktreeGit.commit('subject only');
    await fixture.repoGit.checkout('main');
    const beforeHead = (await fixture.repoGit.revparse(['HEAD'])).trim();

    const result = await fixture.service.merge(created.runId, 'rebase', undefined, { historyIntent: 'rewrite-private' });

    expect(result).toMatchObject({
      success: false,
      merged: false,
      reasonCode: 'INVALID_COMMIT_MESSAGE',
      phase: 'validation',
      mutation: 'none',
      retryable: false,
      action: 'correct_arguments',
    });
    expect(result.error).toMatch(/source commit.*subject.*blank line.*body/i);
    expect((await fixture.repoGit.revparse(['HEAD'])).trim()).toBe(beforeHead);
  });

  it('classifies a preserved conflict as MERGE_CONFLICT_PRESERVED with a resolve-conflicts action', async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: 'preserved-conflict-classification' });
    await fs.writeFile(path.join(created.path, 'tracked.txt'), 'branch side\n', 'utf-8');
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: conflicting ad-hoc change'));
    await fs.writeFile(path.join(fixture.repoPath, 'tracked.txt'), 'main side\n', 'utf-8');
    await fixture.repoGit.add('-A');
    await fixture.repoGit.commit(testCommitMessage('feat: conflicting target change'));

    const result = await fixture.service.merge(created.runId, 'squash', mergeMessage, {
      historyIntent: 'rewrite-private',
      preserveConflicts: true,
    });

    expect(result).toMatchObject({
      success: false,
      merged: false,
      conflictState: 'preserved',
      reasonCode: 'MERGE_CONFLICT_PRESERVED',
      phase: 'integration',
      mutation: 'preserved',
      retryable: false,
      action: 'resolve_conflicts',
      filesChanged: [],
      conflicts: ['tracked.txt'],
    });
    expect((await fixture.repoGit.status()).conflicted).toContain('tracked.txt');
  });

  it("reports CLEANUP_FAILED with cleanup_only when a successful integration's cleanup does not finish", async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: "merge-cleanup-failure" });
    await fs.writeFile(path.join(created.path, "merge-file.txt"), "hi\n", "utf-8");
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('chore: merge content'));
    await fixture.repoGit.checkout("main");

    const getGit = (fixture.service as any).getGit.bind(fixture.service);
    const gitSpy = spyOn(fixture.service as any, 'getGit').mockImplementation((cwd?: string) => {
      const git = getGit(cwd);
      return new Proxy(git, {
        get(target, key) {
          if (key === 'raw') {
            return (args: string[]) => args[0] === 'update-ref' && args[1] === '-d'
              ? Promise.reject(new Error('simulated branch deletion failure'))
              : target.raw(args);
          }
          return Reflect.get(target, key);
        },
      });
    });
    let result;
    try {
      result = await fixture.service.merge(created.runId, "merge", mergeMessage, {
        historyIntent: 'preserve-source',
        cleanup: "worktree+branch",
      });
    } finally {
      gitSpy.mockRestore();
    }

    // The integration succeeded and is durable; only cleanup fell short.
    expect(result).toMatchObject({
      success: true,
      merged: true,
      reasonCode: "CLEANUP_FAILED",
      phase: "cleanup",
      mutation: "applied",
      retryable: false,
      action: "cleanup_only",
      filesChanged: ["merge-file.txt"],
    });
    expect(result.cleanup.outcome).toBe('partial');
    expect(result.cleanup.branchDeletion.status).toBe('failed');
    expect(result.cleanup.failures).toEqual([
      expect.objectContaining({ step: 'branch-deletion' }),
    ]);
    expect(await readHeadBody(fixture.repoPath)).toBe(mergeMessage);
    expect(await branchExists(fixture.repoGit, created.branch)).toBe(true);
  });

  it('does not roll back a completed integration when the requested cleanup throws', async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: 'merge-cleanup-throw' });
    await fs.writeFile(path.join(created.path, 'merge-file.txt'), 'hi\n', 'utf-8');
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('chore: merge content'));
    await fixture.repoGit.checkout('main');
    const beforeHead = (await fixture.repoGit.revparse(['HEAD'])).trim();

    const cleanupSpy = spyOn(fixture.service as any, 'cleanupSingle').mockImplementation(async () => {
      throw new Error('simulated cleanup failure');
    });
    let result;
    try {
      result = await fixture.service.merge(created.runId, 'merge', mergeMessage, {
        historyIntent: 'preserve-source',
        cleanup: 'worktree',
      });
    } finally {
      cleanupSpy.mockRestore();
    }

    // The integration commit is durable: no --hard reset to the starting HEAD.
    const afterHead = (await fixture.repoGit.revparse(['HEAD'])).trim();
    expect(afterHead).not.toBe(beforeHead);
    expect(result).toMatchObject({
      success: true,
      merged: true,
      sha: afterHead,
      filesChanged: ['merge-file.txt'],
      reasonCode: 'CLEANUP_FAILED',
      phase: 'cleanup',
      mutation: 'applied',
      retryable: false,
      action: 'cleanup_only',
    });
    expect(result.cleanup.failures).toContainEqual(expect.objectContaining({
      step: 'cleanup',
      cause: expect.stringMatching(/simulated cleanup failure/),
    }));
    expect(await readHeadBody(fixture.repoPath)).toBe(mergeMessage);
    expect(await pathExists(created.path)).toBe(true);
  });

  it('keeps a completed integration result when same-call cleanup cannot remove run metadata', async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: 'merge-cleanup-metadata' });
    await fs.writeFile(path.join(created.path, 'merge-file.txt'), 'hi\n', 'utf-8');
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('chore: merge content'));
    const metadataPath = `${created.path}.json`;
    const originalUnlink = fs.unlink;
    const unlinkSpy = spyOn(fs, 'unlink').mockImplementation(async (file: any) => {
      if (String(file) === metadataPath) {
        throw Object.assign(new Error('EACCES: simulated metadata unlink failure'), { code: 'EACCES' });
      }
      return originalUnlink(file);
    });
    let result;
    try {
      result = await fixture.service.merge(created.runId, 'merge', mergeMessage, { historyIntent: 'preserve-source', cleanup: 'worktree+branch' });
    } finally {
      unlinkSpy.mockRestore();
    }

    const afterHead = (await fixture.repoGit.revparse(['HEAD'])).trim();
    expect(result).toMatchObject({
      success: true,
      merged: true,
      sha: afterHead,
      reasonCode: 'CLEANUP_FAILED',
      phase: 'cleanup',
      mutation: 'applied',
      retryable: false,
      action: 'cleanup_only',
    });
    // The worktree and branch were removed before metadata removal threw; the
    // reported steps match the repository state.
    expect(await pathExists(created.path)).toBe(false);
    expect(await branchExists(fixture.repoGit, created.branch)).toBe(false);
    expect(await pathExists(metadataPath)).toBe(true);
    expect(result.cleanup).toMatchObject({
      outcome: 'partial',
      worktreeRemoval: { status: 'succeeded' },
      prune: { status: 'succeeded' },
      branchDeletion: { status: 'succeeded' },
      worktreeRemoved: true,
      pruned: true,
      branchDeleted: true,
    });
    expect(result.cleanup.failures).toEqual([{
      step: 'metadata-removal',
      cause: expect.stringMatching(/simulated metadata unlink failure/),
    }]);
  });

  it('classifies a merge-hook verification failure after the commit exists as POST_INTEGRATION_VERIFICATION_FAILED', async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: 'post-integration-verification' });
    await fs.writeFile(path.join(created.path, 'new-file.txt'), 'new\n', 'utf-8');
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: ad-hoc source change'));
    await installPrepareCommitMessageHook(fixture.repoPath, `printf '%s\\n' 'subject only' > "$1"`);
    const beforeHead = (await fixture.repoGit.revparse(['HEAD'])).trim();

    const result = await fixture.service.merge(created.runId, 'squash', mergeMessage, { historyIntent: 'rewrite-private' });

    expect(result).toMatchObject({
      success: false,
      merged: false,
      reasonCode: 'POST_INTEGRATION_VERIFICATION_FAILED',
      phase: 'verification',
      mutation: 'unknown',
      retryable: false,
      action: 'inspect_state',
      filesChanged: [],
    });
    expect(result.error).toMatch(/subject.*blank line.*body/i);
    expect((await fixture.repoGit.revparse(['HEAD'])).trim()).toBe(beforeHead);
    expect((await fixture.repoGit.status()).isClean()).toBe(true);
  });

  it('retains staged state when the target moves after squash staging', async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: 'target-moves-after-staging' });
    await fs.writeFile(path.join(created.path, 'staged-change.txt'), 'new\n');
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: staged source change'));
    const inspected = await fixture.service.inspect(created.runId);
    await fixture.repoGit.raw(['branch', 'external-target', inspected!.target!.commit]);

    const getGit = (fixture.service as any).getGit.bind(fixture.service);
    const gitSpy = spyOn(fixture.service as any, 'getGit').mockImplementation((cwd?: string) => {
      const git = getGit(cwd);
      if (cwd !== undefined) return git;
      return new Proxy(git, {
        get(target, key) {
          if (key !== 'raw') return Reflect.get(target, key);
          return async (...args: unknown[]) => {
            const result = await (target.raw as (...inner: unknown[]) => Promise<unknown>).apply(target, args);
            const command = args[0];
            if (Array.isArray(command) && command[0] === 'merge' && command[1] === '--squash') {
              await fixture.repoGit.raw(['symbolic-ref', 'HEAD', 'refs/heads/external-target']);
            }
            return result;
          };
        },
      });
    });
    let result;
    try {
      result = await fixture.service.merge(created.runId, 'squash', mergeMessage, {
        historyIntent: 'rewrite-private',
        sourceCommit: inspected!.commit,
        expectedTarget: inspected!.target!,
        cleanup: 'worktree+branch',
      });
    } finally {
      gitSpy.mockRestore();
    }

    expect(result).toMatchObject({
      success: false,
      reasonCode: 'POST_INTEGRATION_VERIFICATION_FAILED',
      mutation: 'unknown',
      retryable: false,
      action: 'inspect_state',
      conflictState: 'none',
    });
    expect((await fixture.repoGit.raw(['symbolic-ref', 'HEAD'])).trim()).toBe('refs/heads/external-target');
    expect((await fixture.repoGit.revparse(['HEAD'])).trim()).toBe(inspected!.target!.commit);
    expect((await fixture.repoGit.status()).staged).toContain('staged-change.txt');
    expect(await pathExists(created.path)).toBe(true);
    expect(await branchExists(fixture.repoGit, created.branch)).toBe(true);
  });

  it('classifies a failed restore as ROLLBACK_FAILED with an unconfirmed target state', async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: 'rollback-failure' });
    await fs.writeFile(path.join(created.path, 'new-file.txt'), 'new\n', 'utf-8');
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: ad-hoc source change'));
    await installPrepareCommitMessageHook(fixture.repoPath, `printf '%s\\n' 'subject only' > "$1"`);
    const originalHead = (await fixture.repoGit.revparse(['HEAD'])).trim();

    // Force the operation-owned restore itself to fail.
    const getGit = (fixture.service as any).getGit.bind(fixture.service);
    const gitSpy = spyOn(fixture.service as any, 'getGit').mockImplementation((cwd?: string) => {
      const git = getGit(cwd);
      return new Proxy(git, {
        get(target, key) {
          if (key !== 'raw') return Reflect.get(target, key);
          return (...args: unknown[]) => {
            const command = args[0];
            if (Array.isArray(command) && command[0] === 'reset' && command[1] === '--merge') {
              return Promise.reject(new Error('simulated restore failure'));
            }
            return (target.raw as (...inner: unknown[]) => Promise<unknown>).apply(target, args);
          };
        },
      });
    });
    try {
      const result = await fixture.service.merge(created.runId, 'squash', mergeMessage, { historyIntent: 'rewrite-private' });

      expect(result).toMatchObject({
        success: false,
        merged: false,
        reasonCode: 'ROLLBACK_FAILED',
        phase: 'rollback',
        mutation: 'unknown',
        retryable: false,
        action: 'manual_recovery',
        filesChanged: [],
      });
      expect(result.error).toMatch(/failed to restore target/i);
    } finally {
      gitSpy.mockRestore();
      await fixture.repoGit.raw(['reset', '--hard', originalHead]);
    }
  });

  it('keeps the retryable-implies-no-mutation invariant across failure results', async () => {
    const fixture = await createFixture();
    const responses: AdhocMergeResult[] = [];

    const cleanRun = await fixture.service.create({ runId: 'invariant-clean' });
    await fs.writeFile(path.join(cleanRun.path, 'f.txt'), 'f\n', 'utf-8');
    await commitAdhocChanges(fixture.service, cleanRun.runId, testCommitMessage('feat: ad-hoc change'));
    const trackedPath = path.join(fixture.repoPath, 'tracked.txt');
    const trackedContent = await fs.readFile(trackedPath, 'utf-8');
    await fs.writeFile(trackedPath, 'dirty\n', 'utf-8');
    responses.push(await fixture.service.merge(cleanRun.runId, 'squash', mergeMessage, { historyIntent: 'rewrite-private' }));
    await fs.writeFile(trackedPath, trackedContent, 'utf-8');

    responses.push(await fixture.service.merge(cleanRun.runId, 'rebase', 'feat: with message\n\nBody.', { historyIntent: 'rewrite-private' }));
    responses.push(await fixture.service.merge('missing-run-id', 'squash', mergeMessage, { historyIntent: 'rewrite-private' }));

    const conflictRun = await fixture.service.create({ runId: 'invariant-conflict' });
    await fs.writeFile(path.join(conflictRun.path, 'tracked.txt'), 'branch side\n', 'utf-8');
    await commitAdhocChanges(fixture.service, conflictRun.runId, testCommitMessage('feat: conflicting ad-hoc change'));
    await fs.writeFile(path.join(fixture.repoPath, 'tracked.txt'), 'main side\n', 'utf-8');
    await fixture.repoGit.add('-A');
    await fixture.repoGit.commit(testCommitMessage('feat: conflicting target change'));
    responses.push(await fixture.service.merge(conflictRun.runId, 'squash', mergeMessage, { historyIntent: 'rewrite-private' }));

    expect(responses.length).toBeGreaterThan(0);
    for (const response of responses) {
      if (response.retryable) {
        expect(response.mutation).toBe('none');
      }
    }
    expect(responses.some((response) => response.retryable)).toBe(true);
  });

  it('refuses a rebase that would preserve conflicts before taking any lock', async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: 'rebase-preserve' });
    const result = await fixture.service.merge(created.runId, 'rebase', undefined, {
      historyIntent: 'rewrite-private',
      preserveConflicts: true,
      expectedTarget: await readWorktreeTargetIdentity(fixture.repoPath),
    });
    expect(result).toMatchObject({ success: false, reasonCode: 'INVALID_ARGUMENTS', mutation: 'none', retryable: false, action: 'correct_arguments' });
    expect(await fs.readdir(path.join(fixture.hiveDir, '.locks', 'operations'))).toEqual([]);
  });
});

// ------------------------------ Composite (Task 02) ------------------------------

interface CompositeFixture {
  baseDir: string;
  hiveDir: string;
  repos: ResolvedRepository[];
  apiGit: SimpleGit;
  webGit: SimpleGit;
  service: AdhocWorktreeService;
}

async function createCompositeFixture(): Promise<CompositeFixture> {
  const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), "hive-core-adhoc-composite-base-"));
  tempDirs.push(baseDir);

  const { repoPath: apiPath, repoGit: apiGit } = await createTempRepo();
  const { repoPath: webPath, repoGit: webGit } = await createTempRepo();

  const repos: ResolvedRepository[] = [
    { id: "api", path: apiPath, root: apiPath },
    { id: "web", path: webPath, root: webPath },
  ];

  const hiveDir = path.join(baseDir, ".hive");
  const service = new AdhocWorktreeService({
    baseDir,
    hiveDir,
    repositoryResolver: () => repos,
  });

  return { baseDir, hiveDir, repos, apiGit, webGit, service };
}

describe("AdhocWorktreeService composite create", () => {
  it("creates per-repo worktrees and branches under .hive/.worktrees/adhoc/<runId>", async () => {
    const fixture = await createCompositeFixture();

    const result = await fixture.service.create({
      runId: "composite-run",
      repoIds: ["api", "web"],
    });

    expect(result.runId).toBe("composite-run");
    expect(result.mode).toBe("adhoc-composite");
    expect(result.workspacePath).toBe(
      path.join(fixture.hiveDir, ".worktrees", "adhoc", "composite-run"),
    );
    expect(result.repos).toBeDefined();
    expect(Object.keys(result.repos!).sort()).toEqual(["api", "web"]);

    const apiWt = path.join(fixture.hiveDir, ".worktrees", "adhoc", "composite-run", "repos", "api");
    const webWt = path.join(fixture.hiveDir, ".worktrees", "adhoc", "composite-run", "repos", "web");
    expect(result.repos!.api.path).toBe(apiWt);
    expect(result.repos!.web.path).toBe(webWt);
    expect(result.repos!.api.branch).toBe("hive/adhoc/api/composite-run");
    expect(result.repos!.web.branch).toBe("hive/adhoc/web/composite-run");
    expect(await pathExists(apiWt)).toBe(true);
    expect(await pathExists(webWt)).toBe(true);
    expect(await branchExists(fixture.apiGit, "hive/adhoc/api/composite-run")).toBe(true);
    expect(await branchExists(fixture.webGit, "hive/adhoc/web/composite-run")).toBe(true);
  });

  it("writes an operational workspace.json manifest at the workspace root", async () => {
    const fixture = await createCompositeFixture();

    const result = await fixture.service.create({
      runId: "manifest-run",
      repoIds: ["api", "web"],
    });

    const manifestPath = path.join(result.workspacePath!, "workspace.json");
    expect(await pathExists(manifestPath)).toBe(true);

    const raw = await fs.readFile(manifestPath, "utf-8");
    const manifest = JSON.parse(raw);
    expect(manifest.schemaVersion).toBe(1);
    expect(manifest.mode).toBe("adhoc-composite");
    expect(manifest.runId).toBe("manifest-run");
    expect(Object.keys(manifest.repos).sort()).toEqual(["api", "web"]);
    expect(manifest.repos.api.path).toBe("repos/api");
    expect(manifest.repos.api.branch).toBe("hive/adhoc/api/manifest-run");
    expect(manifest.repos.web.path).toBe("repos/web");
    expect(manifest.repos.web.branch).toBe("hive/adhoc/web/manifest-run");
    expect(Object.keys(manifest.baseCommits).sort()).toEqual(["api", "web"]);
    expect(manifest.baseCommits.api).toBeTruthy();
    expect(manifest.baseCommits.web).toBeTruthy();
    expect(manifest.createdAt).toBeUndefined();
  });

  it('reports the exact manifest path when workspace JSON is malformed', async () => {
    const fixture = await createCompositeFixture();
    const created = await fixture.service.create({ runId: 'malformed-manifest', repoIds: ['api', 'web'] });
    const manifestPath = path.join(created.workspacePath!, 'workspace.json');
    await fs.writeFile(manifestPath, '{bad json');

    await expect(fixture.service.inspect(created.runId)).rejects.toThrow(
      `Invalid JSON in composite workspace manifest ${manifestPath}`,
    );
  });

  it("does not create .hive/features for composite ad-hoc workspaces", async () => {
    const fixture = await createCompositeFixture();

    await fixture.service.create({ runId: "no-features-run", repoIds: ["api", "web"] });

    expect(await pathExists(path.join(fixture.hiveDir, "features"))).toBe(false);
  });

  it("fails loud when a requested repoId is missing from the resolver", async () => {
    const fixture = await createCompositeFixture();

    await expect(
      fixture.service.create({ runId: "missing-repo", repoIds: ["api", "ghost"] }),
    ).rejects.toThrow(/ghost/);

    // Missing repos are rejected before any partial workspace state is created.
    expect(await branchExists(fixture.apiGit, "hive/adhoc/api/missing-repo")).toBe(false);
    expect(
      await pathExists(path.join(fixture.hiveDir, ".worktrees", "adhoc", "missing-repo")),
    ).toBe(false);
  });

  it("returns an existing explicit composite run only when repo worktrees are registered", async () => {
    const fixture = await createCompositeFixture();

    const first = await fixture.service.create({
      runId: "explicit-composite",
      repoIds: ["web", "api"],
    });
    const second = await fixture.service.create({
      runId: "explicit-composite",
      repoIds: ["api", "web"],
    });

    expect(second.workspacePath).toBe(first.workspacePath);
    expect(second.branch).toBe("hive/adhoc/api/explicit-composite");
    expect(second.commit).toBe(first.repos!.api.commit);
  });

  it("does not return a composite workspace when a manifest repo worktree is missing", async () => {
    const fixture = await createCompositeFixture();
    const created = await fixture.service.create({
      runId: "missing-composite-worktree",
      repoIds: ["api", "web"],
    });

    await fixture.apiGit.raw(["worktree", "remove", created.repos!.api.path, "--force"]);

    await expect(fixture.service.get(created.runId)).resolves.toBeNull();
  });

  it('keeps the manifest of a create it cannot fully roll back, reports both failures, and lets ad-hoc cleanup remove the rest', async () => {
    const fixture = await createCompositeFixture();
    const [api, web] = fixture.repos;
    const workspacePath = path.join(fixture.hiveDir, '.worktrees', 'adhoc', 'interrupted-run');
    const manifestPath = path.join(workspacePath, 'workspace.json');
    const manifestAtAdd: boolean[] = [];
    const getGit = (fixture.service as any).getGit.bind(fixture.service);
    const gitSpy = spyOn(fixture.service as any, 'getGit').mockImplementation((cwd?: string) => {
      const git = getGit(cwd);
      return new Proxy(git, {
        get(target, key) {
          if (key !== 'raw') return Reflect.get(target, key);
          return (args: string[]) => {
            if (args[0] === 'worktree' && args[1] === 'add') {
              manifestAtAdd.push(fsSync.existsSync(manifestPath));
              if (cwd === web!.path) return Promise.reject(new Error('simulated web add failure'));
            }
            if (args[0] === 'worktree' && args[1] === 'remove' && cwd === api!.path) return Promise.reject(new Error('simulated api removal failure'));
            return target.raw(args);
          };
        },
      });
    });
    let failure: unknown;
    try {
      failure = await fixture.service.create({ runId: 'interrupted-run', repoIds: ['api', 'web'] }).catch((error) => error);
    } finally {
      gitSpy.mockRestore();
    }

    expect(manifestAtAdd).toEqual([true, true]);
    expect(failure).toBeInstanceOf(WorktreeOperationRecoveryRequiredError);
    expect((failure as Error).message).toMatch(/simulated web add failure; rollback left worktree .*repos\/api/);
    expect(await pathExists(manifestPath)).toBe(true);
    expect(await branchExists(fixture.webGit, 'hive/adhoc/web/interrupted-run')).toBe(false);

    const recovery = new WorktreeOperationRecoveryService({ baseDir: fixture.baseDir, hiveDir: fixture.hiveDir, repositoryResolver: () => fixture.repos });
    const [pending] = await recovery.list();
    await recovery.recover({ operationId: pending!.operationId, markerDigest: pending!.markerDigest, observedStateDigest: pending!.observedStateDigest, mutatorsStopped: true });
    expect((await fixture.service.cleanup('interrupted-run', true)).cleanup.outcome).toBe('complete');
    expect(await pathExists(workspacePath)).toBe(false);
    expect(await branchExists(fixture.apiGit, 'hive/adhoc/api/interrupted-run')).toBe(false);

    // An empty placement, as an interrupted create or root removal leaves, holds nothing to preserve.
    await fs.mkdir(workspacePath, { recursive: true });
    expect((await fixture.service.create({ runId: 'interrupted-run', repoIds: ['api', 'web'] })).mode).toBe('adhoc-composite');
  }, 30_000);
});

describe("AdhocWorktreeService composite create branch ownership", () => {
  it('keeps a run branch another Git client creates mid-create and rolls back only the branches it made', async () => {
    const fixture = await createCompositeFixture();
    const [, web] = fixture.repos;
    const webBranch = 'hive/adhoc/web/raced-run';
    const webBase = (await fixture.webGit.revparse(['HEAD'])).trim();
    let raced = false;
    const getGit = (fixture.service as any).getGit.bind(fixture.service);
    // Git clients outside Hive take no Hive lock, so a branch the preflight saw absent can appear before Hive creates it.
    const gitSpy = spyOn(fixture.service as any, 'getGit').mockImplementation((cwd?: string) => {
      const git = getGit(cwd);
      return new Proxy(git, {
        get(target, key) {
          if (key !== 'raw') return Reflect.get(target, key);
          return (args: string[]) => {
            const creates = (args[0] === 'worktree' && args[1] === 'add') || (args[0] === 'update-ref' && args.includes(`refs/heads/${webBranch}`));
            if (raced || !creates || cwd !== web!.path) return target.raw(args);
            raced = true;
            return target.raw(['branch', webBranch, webBase]).then(() => target.raw(args));
          };
        },
      });
    });
    let failure: unknown;
    try {
      failure = await fixture.service.create({ runId: 'raced-run', repoIds: ['api', 'web'] }).catch((error) => error);
    } finally {
      gitSpy.mockRestore();
    }

    expect(raced).toBe(true);
    expect((await fixture.webGit.raw(['rev-parse', `refs/heads/${webBranch}`])).trim()).toBe(webBase);
    expect(await branchExists(fixture.apiGit, 'hive/adhoc/api/raced-run')).toBe(false);
    expect(failure).toBeInstanceOf(WorktreeOperationRecoveryRequiredError);
    expect((failure as Error).message).toMatch(new RegExp(`branch ${webBranch} in repository web .*was kept`));
  }, 30_000);

  it('keeps a same-branch checkout another Git client attached at a repository placement until it is gone, rolling back the repositories it attached', async () => {
    const fixture = await createCompositeFixture();
    const [, web] = fixture.repos;
    const webBranch = 'hive/adhoc/web/foreign-run';
    let placement: string | undefined;
    const getGit = (fixture.service as any).getGit.bind(fixture.service);
    // Another Git client attaches its own clean checkout of the branch this create just made, with an ignored payload,
    // where this create's add was going: placement, registration and branch all look like the run's own.
    const gitSpy = spyOn(fixture.service as any, 'getGit').mockImplementation((cwd?: string) => {
      const git = getGit(cwd);
      return new Proxy(git, {
        get(target, key) {
          if (key !== 'raw') return Reflect.get(target, key);
          return (args: string[]) => {
            if (placement !== undefined || args[0] !== 'worktree' || args[1] !== 'add' || cwd !== web!.path) return target.raw(args);
            const taken = args[args.indexOf('--') + 1]!;
            placement = taken;
            return target.raw(['worktree', 'add', '--', taken, args[args.indexOf('--') + 2]!])
              .then(async () => {
                await fs.appendFile(path.join(web!.path, '.git', 'info', 'exclude'), 'payload.local\n');
                await fs.writeFile(path.join(taken, 'payload.local'), 'foreign ignored payload\n');
              })
              .then(() => target.raw(args));
          };
        },
      });
    });
    let failure: unknown;
    try {
      failure = await fixture.service.create({ runId: 'foreign-run', repoIds: ['api', 'web'] }).catch((error) => error);
    } finally {
      gitSpy.mockRestore();
    }

    const workspacePath = path.join(fixture.hiveDir, '.worktrees', 'adhoc', 'foreign-run');
    const manifestPath = path.join(workspacePath, 'workspace.json');
    const foreignKept = async () => {
      expect(await fs.readFile(path.join(placement!, 'payload.local'), 'utf-8')).toBe('foreign ignored payload\n');
      expect((await simpleGit(placement!).revparse(['--abbrev-ref', 'HEAD'])).trim()).toBe(webBranch);
      expect(await fixture.webGit.raw(['worktree', 'list', '--porcelain'])).toContain(`worktree ${await fs.realpath(placement!)}\n`);
    };
    expect(placement).toBe(path.join(workspacePath, 'repos', 'web'));
    await foreignKept();
    expect(await pathExists(path.join(workspacePath, 'repos', 'api'))).toBe(false);
    expect(await branchExists(fixture.apiGit, 'hive/adhoc/api/foreign-run')).toBe(false);
    expect(JSON.parse(await fs.readFile(manifestPath, 'utf-8')).createUnconfirmed).toBe(true);
    expect(failure).toBeInstanceOf(WorktreeOperationRecoveryRequiredError);
    expect((failure as Error).message).toMatch(/rollback left worktree .*repos\/web, which this create cannot show it attached, branch hive\/adhoc\/web\/foreign-run/);

    // Acknowledging the operation clears its markers, not the doubt about whose checkout this is.
    const recovery = new WorktreeOperationRecoveryService({ baseDir: fixture.baseDir, hiveDir: fixture.hiveDir, repositoryResolver: () => fixture.repos });
    for (const pending of await recovery.list()) {
      await recovery.recover({ operationId: pending.operationId, markerDigest: pending.markerDigest, observedStateDigest: pending.observedStateDigest, mutatorsStopped: true });
    }
    const destinations = Object.fromEntries(await Promise.all(fixture.repos.map(async (repo) => [repo.id, await readWorktreeTargetIdentity(repo.path)] as const)));
    const refused = await fixture.service.merge('foreign-run', 'merge', mergeMessage, { historyIntent: 'preserve-source', expectedTargets: destinations });
    expect(refused).toMatchObject({ success: false, merged: false, reasonCode: 'CREATE_UNCONFIRMED', mutation: 'none', action: 'manual_recovery' });
    expect(refused.error).toMatch(/workspace\.json\).* is not integrated.*hive_adhoc_worktree_cleanup/);
    for (const repo of fixture.repos) expect(await readWorktreeTargetIdentity(repo.path)).toEqual(destinations[repo.id]);
    const kept = await fixture.service.cleanup('foreign-run', true);
    expect(kept.cleanup.failures).toContainEqual(expect.objectContaining({ repoId: 'web', cause: expect.stringMatching(/Refusing to remove worktree .*repos\/web, which holds changed, untracked or ignored files: .*createUnconfirmed/) }));
    await foreignKept();
    await expect(fixture.service.create({ runId: 'foreign-run', repoIds: ['api', 'web'] })).rejects.toThrow(/never confirmed it \(createUnconfirmed in .*workspace\.json\).*hive_adhoc_worktree_cleanup/);

    // Once its owner removes that checkout, cleanup finishes and the run can be created again.
    await fixture.webGit.raw(['worktree', 'remove', placement!]);
    expect((await fixture.service.cleanup('foreign-run', true)).cleanup.outcome).toBe('complete');
    expect(await pathExists(workspacePath)).toBe(false);
    expect(await branchExists(fixture.webGit, webBranch)).toBe(false);
    await fixture.service.create({ runId: 'foreign-run', repoIds: ['api', 'web'] });
    expect(JSON.parse(await fs.readFile(manifestPath, 'utf-8')).createUnconfirmed).toBeUndefined();
  }, 30_000);

  it('keeps an unconfirmed run root and manifest while its worker branches remain', async () => {
    const fixture = await createCompositeFixture();
    const created = await fixture.service.create({ runId: 'kept-run', repoIds: ['api', 'web'] });
    const manifestPath = path.join(created.path, 'workspace.json');
    const branches = { api: 'hive/adhoc/api/kept-run', web: 'hive/adhoc/web/kept-run' };
    const gits = { api: fixture.apiGit, web: fixture.webGit };
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf-8'));
    await fs.writeFile(manifestPath, JSON.stringify({ ...manifest, createUnconfirmed: true }));

    // Worktree-only cleanup removes the empty checkouts but keeps the root and its unconfirmed manifest beside the
    // branches, and reports the kept root instead of a complete removal.
    const removed = await fixture.service.cleanup('kept-run');
    expect(removed).toMatchObject({ worktreeRemoved: false, reasonCode: 'CLEANUP_FAILED' });
    expect(removed.cleanup.outcome).toBe('partial');
    expect(removed.cleanup.failures).toContainEqual(expect.objectContaining({ step: 'composite-root', cause: expect.stringMatching(/while worker branches remain: hive\/adhoc\/api\/kept-run in repository api, hive\/adhoc\/web\/kept-run in repository web\. .*hive_adhoc_worktree_cleanup/) }));
    expect(JSON.parse(await fs.readFile(manifestPath, 'utf-8')).createUnconfirmed).toBe(true);
    expect([await pathExists(created.repos!.api.path), await pathExists(created.repos!.web.path)]).toEqual([false, false]);
    await expect(fixture.service.create({ runId: 'kept-run', repoIds: ['api', 'web'] })).rejects.toThrow(/never confirmed it \(createUnconfirmed in .*workspace\.json\)/);

    // Another Git client attaches both branches again and leaves an ignored payload in one: the run still reads as
    // unconfirmed, merge refuses it, and cleanup keeps the payload with the manifest.
    for (const repoId of ['api', 'web'] as const) await gits[repoId].raw(['worktree', 'add', '--', created.repos![repoId].path, branches[repoId]]);
    const webRepo = fixture.repos.find((repo) => repo.id === 'web')!;
    await fs.appendFile(path.join(webRepo.path, '.git', 'info', 'exclude'), 'payload.local\n');
    await fs.writeFile(path.join(created.repos!.web.path, 'payload.local'), 'foreign ignored payload\n');
    expect((await fixture.service.inspect('kept-run'))?.createUnconfirmed).toBe(true);
    const destinations = Object.fromEntries(await Promise.all(fixture.repos.map(async (repo) => [repo.id, await readWorktreeTargetIdentity(repo.path)] as const)));
    const refused = await fixture.service.merge('kept-run', 'merge', mergeMessage, { historyIntent: 'preserve-source', expectedTargets: destinations });
    expect(refused).toMatchObject({ success: false, merged: false, reasonCode: 'CREATE_UNCONFIRMED', mutation: 'none' });
    const kept = await fixture.service.cleanup('kept-run', true);
    expect(kept.cleanup.outcome).not.toBe('complete');
    expect(await fs.readFile(path.join(created.repos!.web.path, 'payload.local'), 'utf-8')).toBe('foreign ignored payload\n');
    expect(JSON.parse(await fs.readFile(manifestPath, 'utf-8')).createUnconfirmed).toBe(true);

    // Once that checkout is gone, cleanup with branch deletion retires every branch and removes the run.
    await fixture.webGit.raw(['worktree', 'remove', '--force', created.repos!.web.path]);
    expect((await fixture.service.cleanup('kept-run', true)).cleanup.outcome).toBe('complete');
    expect(await pathExists(created.path)).toBe(false);
    expect([await branchExists(fixture.apiGit, branches.api), await branchExists(fixture.webGit, branches.web)]).toEqual([false, false]);
  }, 30_000);
});

describe("AdhocWorktreeService single create rollback", () => {
  it('keeps an owned placement whose metadata failure rollback would delete ignored files, and removes a clean one', async () => {
    const { repoPath, repoGit } = await createTempRepo();
    const hiveDir = path.join(repoPath, '.hive');
    const service = new AdhocWorktreeService({ baseDir: repoPath, hiveDir });
    const getGit = (service as any).getGit.bind(service);
    const originalRename = fsSync.renameSync;
    const run = async (runId: string, plantIgnored: boolean, afterRename = false): Promise<unknown> => {
      const placement = path.join(hiveDir, '.worktrees', 'adhoc', runId);
      const gitSpy = spyOn(service as any, 'getGit').mockImplementation((cwd?: string) => {
        const git = getGit(cwd);
        return new Proxy(git, {
          get(target, key) {
            if (key !== 'raw') return Reflect.get(target, key);
            return (args: string[]) => args[0] === 'worktree' && args[1] === 'add' && plantIgnored
              ? target.raw(args).then(async () => {
                await fs.mkdir(path.join(placement, '.hive'), { recursive: true });
                await fs.writeFile(path.join(placement, '.hive', 'payload.local'), 'ignored work\n');
              })
              : target.raw(args);
          },
        });
      });
      // Only the write that confirms the create, after its own worktree add, fails: before its rename, or, with
      // `afterRename`, in the directory flush once the rename published the confirmed record.
      let failed = false;
      let flushPending = false;
      const renameSpy = spyOn(fsSync, 'renameSync').mockImplementation(((from: fsSync.PathLike, to: fsSync.PathLike) => {
        if (String(to) === `${placement}.json` && !failed && !fsSync.readFileSync(from, 'utf-8').includes('"createUnconfirmed"')) {
          failed = true;
          if (!afterRename) throw Object.assign(new Error('simulated metadata write failure'), { code: 'EIO' });
          flushPending = true;
        }
        return originalRename(from, to);
      }) as typeof fsSync.renameSync);
      const originalFsync = fsSync.fsyncSync;
      const fsyncSpy = spyOn(fsSync, 'fsyncSync').mockImplementation(((descriptor: number) => {
        if (flushPending) {
          flushPending = false;
          throw Object.assign(new Error('simulated metadata write failure'), { code: 'EIO' });
        }
        return originalFsync(descriptor);
      }) as typeof fsSync.fsyncSync);
      try {
        return await service.create({ runId }).catch((error) => error);
      } finally {
        fsyncSpy.mockRestore();
        renameSpy.mockRestore();
        gitSpy.mockRestore();
      }
    };

    const clean = await run('clean-run', false);
    expect((clean as Error).message).toMatch(/simulated metadata write failure/);
    expect(clean).not.toBeInstanceOf(WorktreeOperationRecoveryRequiredError);
    expect(await pathExists(path.join(hiveDir, '.worktrees', 'adhoc', 'clean-run'))).toBe(false);
    expect(await pathExists(path.join(hiveDir, '.worktrees', 'adhoc', 'clean-run.json'))).toBe(false);
    expect(await branchExists(repoGit, 'hive/adhoc/clean-run')).toBe(false);

    const ignored = await run('ignored-run', true);
    expect(ignored).toBeInstanceOf(WorktreeOperationRecoveryRequiredError);
    expect((ignored as Error).message).toMatch(/simulated metadata write failure; rollback left worktree .*ignored-run, which holds changed, untracked or ignored files/);
    expect(await fs.readFile(path.join(hiveDir, '.worktrees', 'adhoc', 'ignored-run', '.hive', 'payload.local'), 'utf-8')).toBe('ignored work\n');
    expect(await branchExists(repoGit, 'hive/adhoc/ignored-run')).toBe(true);
    // The confirming write failed, so the record still says the create never confirmed the placement.
    expect(JSON.parse(await fs.readFile(path.join(hiveDir, '.worktrees', 'adhoc', 'ignored-run.json'), 'utf-8')).createUnconfirmed).toBe(true);

    // A rename that published the confirmed record before the flush failed is put back too, so after the operation is
    // acknowledged cleanup still keeps the ignored files.
    const recovery = new WorktreeOperationRecoveryService({ baseDir: repoPath, hiveDir });
    const acknowledge = async () => {
      for (const pending of await recovery.list()) {
        await recovery.recover({ operationId: pending.operationId, markerDigest: pending.markerDigest, observedStateDigest: pending.observedStateDigest, mutatorsStopped: true });
      }
    };
    await acknowledge();
    const flushed = await run('flushed-run', true, true);
    expect(flushed).toBeInstanceOf(WorktreeOperationRecoveryRequiredError);
    expect((flushed as Error).message).toMatch(/simulated metadata write failure; rollback left worktree .*flushed-run, which holds changed, untracked or ignored files/);
    expect(JSON.parse(await fs.readFile(path.join(hiveDir, '.worktrees', 'adhoc', 'flushed-run.json'), 'utf-8')).createUnconfirmed).toBe(true);
    await acknowledge();
    const kept = await service.cleanup('flushed-run', true);
    expect(kept.cleanup.worktreeRemoval).toMatchObject({ status: 'failed', error: expect.stringMatching(/createUnconfirmed/) });
    expect(await fs.readFile(path.join(hiveDir, '.worktrees', 'adhoc', 'flushed-run', '.hive', 'payload.local'), 'utf-8')).toBe('ignored work\n');
  }, 30_000);

  it('keeps a same-branch checkout another Git client attached before the run add through recovery, cleanup and create until it is gone', async () => {
    const { repoPath, repoGit } = await createTempRepo();
    const hiveDir = path.join(repoPath, '.hive');
    const service = new AdhocWorktreeService({ baseDir: repoPath, hiveDir });
    const placement = path.join(hiveDir, '.worktrees', 'adhoc', 'raced-run');
    const metadataPath = `${placement}.json`;
    const branch = 'hive/adhoc/raced-run';
    const getGit = (service as any).getGit.bind(service);
    let attached = false;
    // Just before the run's `worktree add -b`, another Git client creates the run branch with its own checkout at the
    // placement and leaves an ignored payload in it.
    const gitSpy = spyOn(service as any, 'getGit').mockImplementation((cwd?: string) => {
      const git = getGit(cwd);
      return new Proxy(git, {
        get(target, key) {
          if (key !== 'raw') return Reflect.get(target, key);
          return (args: string[]) => {
            if (attached || args[0] !== 'worktree' || args[1] !== 'add') return target.raw(args);
            attached = true;
            return target.raw(['worktree', 'add', '-b', branch, '--', placement, 'HEAD'])
              .then(async () => {
                await fs.appendFile(path.join(repoPath, '.git', 'info', 'exclude'), 'payload.local\n');
                await fs.writeFile(path.join(placement, 'payload.local'), 'foreign ignored payload\n');
              })
              .then(() => target.raw(args));
          };
        },
      });
    });
    let failure: unknown;
    try {
      failure = await service.create({ runId: 'raced-run' }).catch((error) => error);
    } finally {
      gitSpy.mockRestore();
    }
    const foreignKept = async () => {
      expect(await fs.readFile(path.join(placement, 'payload.local'), 'utf-8')).toBe('foreign ignored payload\n');
      expect(await repoGit.raw(['worktree', 'list', '--porcelain'])).toContain(`worktree ${await fs.realpath(placement)}\n`);
    };
    expect(attached).toBe(true);
    await foreignKept();
    expect(failure).toBeInstanceOf(WorktreeOperationRecoveryRequiredError);
    expect((failure as Error).message).toMatch(/its metadata .*raced-run\.json is kept unconfirmed/);
    expect(JSON.parse(await fs.readFile(metadataPath, 'utf-8'))).toMatchObject({ branch, createUnconfirmed: true });

    const recovery = new WorktreeOperationRecoveryService({ baseDir: repoPath, hiveDir });
    const pending = await recovery.list();
    expect(pending).toHaveLength(1);
    await recovery.recover({ operationId: pending[0]!.operationId, markerDigest: pending[0]!.markerDigest, observedStateDigest: pending[0]!.observedStateDigest, mutatorsStopped: true });
    // Inspection shows the doubt, and merge with no pin, which would take the inspected source, refuses the foreign
    // client's commit before touching the destination.
    const foreignGit = simpleGit(placement);
    await fs.writeFile(path.join(placement, 'foreign.txt'), 'foreign work\n');
    await foreignGit.add('foreign.txt');
    await foreignGit.commit(testCommitMessage('feat: foreign work'));
    expect(await service.inspect('raced-run')).toMatchObject({ path: placement, branch, createUnconfirmed: true });
    const destination = await readWorktreeTargetIdentity(repoPath);
    const refused = await service.merge('raced-run', 'merge', mergeMessage, { historyIntent: 'preserve-source', expectedTarget: destination });
    expect(refused).toMatchObject({ success: false, merged: false, reasonCode: 'CREATE_UNCONFIRMED', mutation: 'none', retryable: false, action: 'manual_recovery' });
    expect(refused.error).toMatch(/raced-run\.json\).* is not integrated/);
    expect(await readWorktreeTargetIdentity(repoPath)).toEqual(destination);
    expect(await pathExists(path.join(repoPath, 'foreign.txt'))).toBe(false);
    await foreignGit.raw(['reset', '--hard', 'HEAD~1']);
    const kept = await service.cleanup('raced-run', true);
    expect(kept.cleanup.worktreeRemoval).toMatchObject({ status: 'failed', error: expect.stringMatching(/Refusing to remove worktree .*raced-run, which holds changed, untracked or ignored files: .*createUnconfirmed/) });
    await foreignKept();
    await expect(service.create({ runId: 'raced-run' })).rejects.toThrow(/never confirmed it \(createUnconfirmed in .*raced-run\.json\)/);

    // Once its owner removes that checkout, cleanup finishes, the run is created again, and a confirmed run's
    // ignored output is still cleanup's to delete.
    await repoGit.raw(['worktree', 'remove', placement]);
    expect((await service.cleanup('raced-run', true)).cleanup.outcome).toBe('complete');
    expect([await pathExists(metadataPath), await branchExists(repoGit, branch)]).toEqual([false, false]);
    await service.create({ runId: 'raced-run' });
    expect(JSON.parse(await fs.readFile(metadataPath, 'utf-8')).createUnconfirmed).toBeUndefined();
    await fs.writeFile(path.join(placement, 'payload.local'), 'generated output\n');
    expect((await service.cleanup('raced-run', true)).cleanup.outcome).toBe('complete');
    expect(await pathExists(placement)).toBe(false);
  }, 30_000);
});

describe("AdhocWorktreeService unconfirmed single run cleanup", () => {
  it('keeps an unconfirmed record while the run branch remains, so a checkout another client attaches to it later stays protected', async () => {
    const { repoPath, repoGit } = await createTempRepo();
    const hiveDir = path.join(repoPath, '.hive');
    const service = new AdhocWorktreeService({ baseDir: repoPath, hiveDir });
    const created = await service.create({ runId: 'kept-run' });
    const placement = created.path;
    const metadataPath = `${placement}.json`;
    const branch = 'hive/adhoc/kept-run';
    // A create that stopped after its own add and before confirming it leaves the record unconfirmed.
    const record = JSON.parse(await fs.readFile(metadataPath, 'utf-8'));
    await fs.writeFile(metadataPath, JSON.stringify({ ...record, createUnconfirmed: true }));

    // Worktree-only cleanup removes the empty checkout; while the branch remains, so does the unconfirmed record,
    // also when cleanup runs again with the checkout already absent.
    for (const expected of ['succeeded', 'already_absent'] as const) {
      const removed = await service.cleanup('kept-run');
      expect(removed.cleanup.worktreeRemoval.status).toBe(expected);
      expect(await pathExists(placement)).toBe(false);
      expect(await branchExists(repoGit, branch)).toBe(true);
      expect(JSON.parse(await fs.readFile(metadataPath, 'utf-8')).createUnconfirmed).toBe(true);
    }

    // Another Git client attaches the branch at the placement and leaves an ignored payload: the run is still shown as
    // unconfirmed, is not integrated, and cleanup keeps the payload.
    await repoGit.raw(['worktree', 'add', '--', placement, branch]);
    await fs.appendFile(path.join(repoPath, '.git', 'info', 'exclude'), 'payload.local\n');
    await fs.writeFile(path.join(placement, 'payload.local'), 'foreign ignored payload\n');
    expect((await service.inspect('kept-run'))?.createUnconfirmed).toBe(true);
    const refused = await service.merge('kept-run', 'merge', mergeMessage, { historyIntent: 'preserve-source' });
    expect(refused).toMatchObject({ success: false, reasonCode: 'CREATE_UNCONFIRMED', mutation: 'none' });
    const kept = await service.cleanup('kept-run', true);
    expect(kept.cleanup.worktreeRemoval).toMatchObject({ status: 'failed', error: expect.stringMatching(/createUnconfirmed/) });
    expect(await fs.readFile(path.join(placement, 'payload.local'), 'utf-8')).toBe('foreign ignored payload\n');
    expect(await branchExists(repoGit, branch)).toBe(true);
    expect(await pathExists(metadataPath)).toBe(true);

    await repoGit.raw(['worktree', 'remove', '--force', placement]);
    expect((await service.cleanup('kept-run', true)).cleanup.outcome).toBe('complete');
    expect([await pathExists(metadataPath), await branchExists(repoGit, branch)]).toEqual([false, false]);
  }, 30_000);
});

describe("AdhocWorktreeService composite merge", () => {
  async function commitChangeInCompositeRepo(
    service: AdhocWorktreeService,
    runId: string,
    repoPath: string,
    file: string,
    content: string,
  ): Promise<void> {
    await fs.writeFile(path.join(repoPath, file), content, "utf-8");
      const result = await commitAdhocChanges(service, runId, testCommitMessage(`chore: ${file}`));
    expect(result.committed).toBe(true);
  }

  async function commitNetZeroChangeInCompositeRepo(
    service: AdhocWorktreeService,
    runId: string,
    repoPath: string,
  ): Promise<void> {
    await fs.writeFile(path.join(repoPath, "tracked.txt"), "transient composite change\n", "utf-8");
    const transient = await commitAdhocChanges(service, runId, testCommitMessage('chore: transient composite change'));
    expect(transient.committed).toBe(true);
    await fs.writeFile(path.join(repoPath, "tracked.txt"), "base\n", "utf-8");
    const reverted = await commitAdhocChanges(service, runId, testCommitMessage('revert: transient composite change'));
    expect(reverted.committed).toBe(true);
  }

  it('preflights every target before mutating the first repository', async () => {
    const fixture = await createCompositeFixture();
    const created = await fixture.service.create({ runId: 'composite-target-preflight', repoIds: ['api', 'web'] });
    await fs.writeFile(path.join(created.repos!.api.path, 'api-change.txt'), 'api\n');
    await fs.writeFile(path.join(created.repos!.web.path, 'web-change.txt'), 'web\n');
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: composite source'));
    const inspected = await fixture.service.inspect(created.runId);
    const apiBefore = (await fixture.apiGit.revparse(['HEAD'])).trim();
    await fs.writeFile(path.join(fixture.repos[1]!.path, 'target-move.txt'), 'move\n');
    await fixture.webGit.add('target-move.txt');
    await fixture.webGit.commit('test: move web target');
    const webMoved = (await fixture.webGit.revparse(['HEAD'])).trim();

    const result = await fixture.service.merge(created.runId, 'squash', mergeMessage, {
      historyIntent: 'rewrite-private',
      sourceCommits: Object.fromEntries(Object.entries(inspected!.repos!).map(([id, repo]) => [id, repo.commit])),
      expectedTargets: Object.fromEntries(Object.entries(inspected!.repos!).map(([id, repo]) => [id, repo.target!])),
    });

    expect(result).toMatchObject({ success: false, reasonCode: 'TARGET_MISMATCH', partial: false, mutation: 'none' });
    expect((await fixture.apiGit.revparse(['HEAD'])).trim()).toBe(apiBefore);
    expect((await fixture.webGit.revparse(['HEAD'])).trim()).toBe(webMoved);
    expect(await pathExists(created.repos!.api.path)).toBe(true);
    expect(await pathExists(created.repos!.web.path)).toBe(true);
  });

  it('reports partial retention when a later target moves after preflight', async () => {
    const fixture = await createCompositeFixture();
    const created = await fixture.service.create({ runId: 'composite-boundary-move', repoIds: ['api', 'web'] });
    await fs.writeFile(path.join(created.repos!.api.path, 'api-change.txt'), 'api\n');
    await fs.writeFile(path.join(created.repos!.web.path, 'web-change.txt'), 'web\n');
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: boundary source'));
    const inspected = await fixture.service.inspect(created.runId);
    const apiBefore = (await fixture.apiGit.revparse(['HEAD'])).trim();
    const webBefore = (await fixture.webGit.revparse(['HEAD'])).trim();
    await fixture.webGit.raw(['branch', 'other-web-target', webBefore]);
    await installPrepareCommitMessageHook(
      fixture.repos[0]!.path,
      `git -C "${fixture.repos[1]!.path}" symbolic-ref HEAD refs/heads/other-web-target`,
    );

    const result = await fixture.service.merge(created.runId, 'squash', mergeMessage, {
      historyIntent: 'rewrite-private',
      sourceCommits: Object.fromEntries(Object.entries(inspected!.repos!).map(([id, repo]) => [id, repo.commit])),
      expectedTargets: Object.fromEntries(Object.entries(inspected!.repos!).map(([id, repo]) => [id, repo.target!])),
    });

    expect(result).toMatchObject({
      success: false,
      reasonCode: 'COMPOSITE_PARTIAL',
      partial: true,
      mutation: 'partial',
    });
    expect(result.repos!.api).toMatchObject({ success: true, merged: true });
    expect(result.repos!.web).toMatchObject({
      success: false,
      reasonCode: 'TARGET_MISMATCH',
      mutation: 'none',
      observedTarget: { ref: 'refs/heads/other-web-target', commit: webBefore },
    });
    expect((await fixture.apiGit.revparse(['HEAD'])).trim()).not.toBe(apiBefore);
    expect((await fixture.webGit.revparse(['HEAD'])).trim()).toBe(webBefore);
    expect(await pathExists(created.repos!.api.path)).toBe(true);
    expect(await pathExists(created.repos!.web.path)).toBe(true);
  });

  it("merges in stable repo ID order, returns per-repo results, and supports cleanup", async () => {
    const fixture = await createCompositeFixture();
    const created = await fixture.service.create({
      runId: "merge-composite",
      repoIds: ["api", "web"],
    });

    await fs.writeFile(path.join(created.repos!.api.path, "api-new.txt"), "a\n", "utf-8");
    await fs.writeFile(path.join(created.repos!.web.path, "web-new.txt"), "w\n", "utf-8");
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: changes in both repos'));

    // Both source repos already on main and clean.
    const result = await fixture.service.merge(created.runId, "merge", mergeMessage, {
      historyIntent: 'preserve-source',
      cleanup: "worktree+branch",
    });

    expect(result.success).toBe(true);
    expect(result.merged).toBe(true);
    expect(result.repos).toBeDefined();
    expect(Object.keys(result.repos!).sort()).toEqual(["api", "web"]);
    expect(result.repos!.api.success).toBe(true);
    expect(result.repos!.web.success).toBe(true);

    // Cleanup applied
    expect(await pathExists(created.workspacePath!)).toBe(false);
    expect(await branchExists(fixture.apiGit, "hive/adhoc/api/merge-composite")).toBe(false);
    expect(await branchExists(fixture.webGit, "hive/adhoc/web/merge-composite")).toBe(false);
  });

  it('keeps completed composite integration results when deferred cleanup throws', async () => {
    const fixture = await createCompositeFixture();
    const created = await fixture.service.create({ runId: 'composite-cleanup-throw', repoIds: ['api', 'web'] });
    await fs.writeFile(path.join(created.repos!.api.path, 'api.txt'), 'api\n');
    await fs.writeFile(path.join(created.repos!.web.path, 'web.txt'), 'web\n');
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: composite source changes'));
    const originalRemove = (fixture.service as any).removeWorktreeStep.bind(fixture.service);
    const removeSpy = spyOn(fixture.service as any, 'removeWorktreeStep').mockImplementation(async (...args: any[]) => {
      if (String(args[1]) === created.repos!.web.path) {
        throw Object.assign(new Error('EACCES: simulated lstat failure'), { code: 'EACCES' });
      }
      return originalRemove(...args);
    });
    let result;
    try {
      result = await fixture.service.merge(created.runId, 'merge', mergeMessage, { historyIntent: 'preserve-source', cleanup: 'worktree+branch' });
    } finally {
      removeSpy.mockRestore();
    }

    const apiHead = (await fixture.apiGit.revparse(['HEAD'])).trim();
    const webHead = (await fixture.webGit.revparse(['HEAD'])).trim();
    expect(result).toMatchObject({
      success: true,
      merged: true,
      sha: apiHead,
      reasonCode: 'CLEANUP_FAILED',
      phase: 'cleanup',
      mutation: 'applied',
      retryable: false,
      action: 'cleanup_only',
    });
    // Each repository's classification agrees with the cleanup it got.
    expect(result.repos!.api).toMatchObject({ success: true, merged: true, sha: apiHead, phase: 'integration', action: 'none' });
    expect(result.repos!.web).toMatchObject({ success: true, merged: true, sha: webHead, reasonCode: 'CLEANUP_FAILED', phase: 'cleanup', mutation: 'applied', action: 'cleanup_only' });
    expect(result.repos!.web.cleanup.failures).toContainEqual(expect.objectContaining({
      cause: expect.stringMatching(/simulated lstat failure/),
    }));
    expect(await pathExists(created.repos!.web.path)).toBe(true);
  });

  it('skips all deferred cleanup when an earlier composite target moves after integration', async () => {
    const fixture = await createCompositeFixture();
    const created = await fixture.service.create({ runId: 'composite-target-moves', repoIds: ['api', 'web'] });
    await fs.writeFile(path.join(created.repos!.api.path, 'api.txt'), 'api\n');
    await fs.writeFile(path.join(created.repos!.web.path, 'web.txt'), 'web\n');
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: composite source changes'));
    const original = (fixture.service as any).mergeOneRepo.bind(fixture.service);
    let calls = 0;
    const mergeSpy = spyOn(fixture.service as any, 'mergeOneRepo').mockImplementation(async (...args: any[]) => {
      const result = await original(...args);
      calls += 1;
      if (calls === 2) {
        await fs.writeFile(path.join(fixture.repos[0]!.path, 'target-race.txt'), 'race\n');
        await fixture.apiGit.add('-A');
        await fixture.apiGit.commit(testCommitMessage('chore: advance target during cleanup handoff'));
      }
      return result;
    });
    let result;
    try {
      result = await fixture.service.merge(created.runId, 'merge', mergeMessage, { historyIntent: 'preserve-source', cleanup: 'worktree+branch' });
    } finally {
      mergeSpy.mockRestore();
    }

    expect(result.cleanup.outcome).toBe('failed');
    expect(result.cleanup).toMatchObject({
      worktreeRemoval: { status: 'not_attempted' },
      branchDeletion: { status: 'not_attempted' },
      prune: { status: 'not_attempted' },
      worktreeRemoved: false,
      branchDeleted: false,
      pruned: false,
    });
    expect(result.cleanup.failures).toEqual([{
      step: 'identity-recheck',
      repoId: 'api',
      cause: expect.stringMatching(/moved after integration; cleanup was skipped/),
    }]);
    expect(result.repos!.api.cleanup.worktreeRemoval.status).toBe('not_attempted');
    expect(result.repos!.web.cleanup.worktreeRemoval.status).toBe('not_attempted');
    expect(await pathExists(created.repos!.api.path)).toBe(true);
    expect(await pathExists(created.repos!.web.path)).toBe(true);
    expect(await branchExists(fixture.apiGit, created.repos!.api.branch)).toBe(true);
    expect(await branchExists(fixture.webGit, created.repos!.web.branch)).toBe(true);
  });

  it('skips all deferred cleanup when a target switches branches at the same commit after integration', async () => {
    const fixture = await createCompositeFixture();
    const created = await fixture.service.create({ runId: 'composite-target-ref-switch', repoIds: ['api', 'web'] });
    await fs.writeFile(path.join(created.repos!.api.path, 'api.txt'), 'api\n');
    await fs.writeFile(path.join(created.repos!.web.path, 'web.txt'), 'web\n');
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: composite source changes'));
    const original = (fixture.service as any).mergeOneRepo.bind(fixture.service);
    let calls = 0;
    const mergeSpy = spyOn(fixture.service as any, 'mergeOneRepo').mockImplementation(async (...args: any[]) => {
      const result = await original(...args);
      calls += 1;
      if (calls === 2) {
        const integratedApiHead = (await fixture.apiGit.revparse(['HEAD'])).trim();
        await fixture.apiGit.raw(['branch', 'same-target-commit', integratedApiHead]);
        await fixture.apiGit.checkout('same-target-commit');
      }
      return result;
    });
    let result;
    try {
      result = await fixture.service.merge(created.runId, 'merge', mergeMessage, { historyIntent: 'preserve-source', cleanup: 'worktree+branch' });
    } finally {
      mergeSpy.mockRestore();
    }

    expect(result.cleanup.outcome).toBe('failed');
    expect(result.cleanup).toMatchObject({
      worktreeRemoval: { status: 'not_attempted' },
      branchDeletion: { status: 'not_attempted' },
      prune: { status: 'not_attempted' },
      worktreeRemoved: false,
      branchDeleted: false,
      pruned: false,
    });
    expect(result.cleanup.failures).toEqual([{
      step: 'identity-recheck',
      repoId: 'api',
      cause: expect.stringMatching(/moved after integration; cleanup was skipped/),
    }]);
    expect(result.repos!.api.cleanup.worktreeRemoval.status).toBe('not_attempted');
    expect(result.repos!.web.cleanup.worktreeRemoval.status).toBe('not_attempted');
    expect(await pathExists(created.repos!.api.path)).toBe(true);
    expect(await pathExists(created.repos!.web.path)).toBe(true);
    expect(await branchExists(fixture.apiGit, created.repos!.api.branch)).toBe(true);
    expect(await branchExists(fixture.webGit, created.repos!.web.branch)).toBe(true);
  });

  it("returns an all-repo private composite no-op when every ad-hoc repo has zero tracked diff", async () => {
    const fixture = await createCompositeFixture();
    const created = await fixture.service.create({
      runId: "merge-composite-no-change",
      repoIds: ["api", "web"],
    });
    await commitNetZeroChangeInCompositeRepo(fixture.service, created.runId, created.repos!.api.path);
    await commitNetZeroChangeInCompositeRepo(fixture.service, created.runId, created.repos!.web.path);
    const before = {
      api: (await fixture.apiGit.revparse(["HEAD"])).trim(),
      web: (await fixture.webGit.revparse(["HEAD"])).trim(),
    };

    const result = await fixture.service.merge(created.runId, "squash", undefined, {
      historyIntent: 'rewrite-private',
      cleanup: "worktree+branch",
    });

    expect(result).toMatchObject({
      success: true,
      merged: false,
      reason: "nothing_to_merge",
      reasonCode: "NO_TRACKED_CHANGES",
      filesChanged: [],
      conflicts: [],
      conflictState: "none",
      cleanupEligible: true,
      cleanup: {
        worktreeRemoved: true,
        branchDeleted: true,
        pruned: true,
      },
    });
    expect("sha" in result).toBe(false);
    expect(result.repos!.api).toMatchObject({ success: true, merged: false, reasonCode: "NO_TRACKED_CHANGES" });
    expect(result.repos!.web).toMatchObject({ success: true, merged: false, reasonCode: "NO_TRACKED_CHANGES" });
    expect((await fixture.apiGit.revparse(["HEAD"])).trim()).toBe(before.api);
    expect((await fixture.webGit.revparse(["HEAD"])).trim()).toBe(before.web);
    expect(await pathExists(created.workspacePath!)).toBe(false);
    expect(await branchExists(fixture.apiGit, "hive/adhoc/api/merge-composite-no-change")).toBe(false);
    expect(await branchExists(fixture.webGit, "hive/adhoc/web/merge-composite-no-change")).toBe(false);
  });

  it('returns ALREADY_INTEGRATED only when every ad-hoc composite repository is contained', async () => {
    const fixture = await createCompositeFixture();
    const created = await fixture.service.create({ runId: 'composite-all-contained', repoIds: ['api', 'web'] });
    await fs.writeFile(path.join(fixture.repos[1]!.path, 'web-target.txt'), 'target change\n', 'utf-8');
    await fixture.webGit.add('-A');
    await fixture.webGit.commit(testCommitMessage('feat: advance web target past the source'));
    await fs.appendFile(path.join(fixture.repos[1]!.path, '.git', 'info', 'exclude'), 'cache/\n', 'utf-8');
    const ignoredPath = path.join(fixture.repos[1]!.path, 'cache', 'local.bin');
    await fs.mkdir(path.dirname(ignoredPath));
    await fs.writeFile(ignoredPath, 'protected\n', 'utf-8');

    const result = await fixture.service.merge(created.runId, undefined, undefined, {
      historyIntent: 'rewrite-private',
      cleanup: 'worktree+branch',
    });

    expect(result).toMatchObject({
      success: true,
      merged: false,
      strategy: 'squash',
      reason: 'already_integrated',
      reasonCode: 'ALREADY_INTEGRATED',
      mutation: 'none',
      cleanup: { outcome: 'complete' },
    });
    expect(result.repos!.api.reasonCode).toBe('ALREADY_INTEGRATED');
    expect(result.repos!.web.reasonCode).toBe('ALREADY_INTEGRATED');
    expect(await fs.readFile(ignoredPath, 'utf-8')).toBe('protected\n');
    expect(await pathExists(created.workspacePath!)).toBe(false);
  });

  it('aggregates contained and private content no-op ad-hoc repositories as NO_TRACKED_CHANGES', async () => {
    const fixture = await createCompositeFixture();
    const created = await fixture.service.create({ runId: 'composite-contained-and-noop', repoIds: ['api', 'web'] });
    await commitNetZeroChangeInCompositeRepo(fixture.service, created.runId, created.repos!.web.path);

    const result = await fixture.service.merge(created.runId, 'squash', undefined, { historyIntent: 'rewrite-private' });

    expect(result).toMatchObject({ success: true, merged: false, reasonCode: 'NO_TRACKED_CHANGES', mutation: 'none' });
    expect(result.repos!.api.reasonCode).toBe('ALREADY_INTEGRATED');
    expect(result.repos!.web.reasonCode).toBe('NO_TRACKED_CHANGES');
  });

  it("aggregates mixed private ad-hoc composite no-op and changed repos as a successful actual merge", async () => {
    const fixture = await createCompositeFixture();
    const created = await fixture.service.create({
      runId: "merge-composite-mixed-no-change",
      repoIds: ["api", "web"],
    });
    await commitNetZeroChangeInCompositeRepo(fixture.service, created.runId, created.repos!.api.path);
    await commitChangeInCompositeRepo(fixture.service, created.runId, created.repos!.web.path, "web-new.txt", "w\n");

    const result = await fixture.service.merge(created.runId, "squash", mergeMessage, { historyIntent: 'rewrite-private' });

    expect(result.success).toBe(true);
    expect(result.merged).toBe(true);
    expect(result.reasonCode).toBeUndefined();
    expect(typeof result.sha).toBe("string");
    expect(result.filesChanged).toEqual(["web:web-new.txt"]);
    expect(result.repos!.api).toMatchObject({ success: true, merged: false, reasonCode: "NO_TRACKED_CHANGES" });
    expect(result.repos!.web.merged).toBe(true);
  });

  it('reports a later failure after a graph-only ad-hoc preservation merge as partial and defers cleanup', async () => {
    const fixture = await createCompositeFixture();
    const created = await fixture.service.create({ runId: 'composite-graph-only-partial', repoIds: ['api', 'web'] });
    await commitNetZeroChangeInCompositeRepo(fixture.service, created.runId, created.repos!.api.path);
    await fs.writeFile(path.join(created.repos!.web.path, 'tracked.txt'), 'task side\n', 'utf-8');
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: conflicting web source'));
    await fs.writeFile(path.join(fixture.repos[1]!.path, 'tracked.txt'), 'main side\n', 'utf-8');
    await fixture.webGit.add('-A');
    await fixture.webGit.commit(testCommitMessage('feat: conflicting web target'));
    const apiSource = (await fixture.apiGit.revparse([created.repos!.api.branch])).trim();

    const result = await fixture.service.merge(created.runId, 'merge', mergeMessage, {
      historyIntent: 'preserve-source',
      cleanup: 'worktree+branch',
    });

    const apiHead = (await fixture.apiGit.revparse(['HEAD'])).trim();
    expect(result).toMatchObject({
      success: false,
      partial: true,
      reasonCode: 'COMPOSITE_PARTIAL',
      mutation: 'partial',
      cleanup: { requested: 'none', outcome: 'not_requested' },
    });
    expect(result.repos!.api).toMatchObject({ success: true, merged: true, sha: apiHead, filesChanged: [] });
    expect(result.repos!.web).toMatchObject({ success: false, conflictState: 'aborted' });
    expect(gitIsAncestor(fixture.repos[0]!.path, apiSource, apiHead)).toBe(true);
    expect(await pathExists(created.repos!.api.path)).toBe(true);
    expect(await pathExists(created.repos!.web.path)).toBe(true);
  });

  it('rejects an invalid aggregate message in composite preflight before any repository mutates', async () => {
    const fixture = await createCompositeFixture();
    const created = await fixture.service.create({ runId: 'composite-invalid-message', repoIds: ['api', 'web'] });
    await fs.writeFile(path.join(created.repos!.api.path, 'api.txt'), 'api\n');
    await fs.writeFile(path.join(created.repos!.web.path, 'web.txt'), 'web\n');
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: composite source changes'));
    const before = {
      api: (await fixture.apiGit.revparse(['HEAD'])).trim(),
      web: (await fixture.webGit.revparse(['HEAD'])).trim(),
    };

    const result = await fixture.service.merge(created.runId, undefined, 'subject only', { historyIntent: 'preserve-source' });

    expect(result).toMatchObject({ success: false, partial: false, reasonCode: 'INVALID_MERGE_MESSAGE', mutation: 'none' });
    expect(result.error).toMatch(/^api: /);
    expect((await fixture.apiGit.revparse(['HEAD'])).trim()).toBe(before.api);
    expect((await fixture.webGit.revparse(['HEAD'])).trim()).toBe(before.web);
  });

  it("preflights clean target repos and refuses to merge when a source repo is dirty", async () => {
    const fixture = await createCompositeFixture();
    const created = await fixture.service.create({
      runId: "merge-dirty",
      repoIds: ["api", "web"],
    });

    await fs.writeFile(path.join(created.repos!.api.path, "api-new.txt"), "a\n", "utf-8");
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: api change only'));

    // Dirty a tracked file in the api source repo.
    await fs.writeFile(path.join(fixture.repos[0].path, "tracked.txt"), "dirty\n", "utf-8");

    const result = await fixture.service.merge(created.runId, undefined, undefined, { historyIntent: 'rewrite-private' });

    expect(result.success).toBe(false);
    expect(result.merged).toBe(false);
    expect(result.error).toMatch(/api/);
    expect(result.error?.toLowerCase()).toMatch(/dirty|uncommitted/);
  });

  it('allows disjoint untracked files across composite ad-hoc targets', async () => {
    const fixture = await createCompositeFixture();
    const created = await fixture.service.create({
      runId: 'merge-composite-disjoint-untracked',
      repoIds: ['api', 'web'],
    });
    await fs.writeFile(path.join(created.repos!.api.path, 'api-new.txt'), 'a\n', 'utf-8');
    await fs.writeFile(path.join(created.repos!.web.path, 'web-new.txt'), 'w\n', 'utf-8');
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: add composite changes'));
    const apiNote = path.join(fixture.repos[0].path, 'api-note.txt');
    const webNote = path.join(fixture.repos[1].path, 'web-note.txt');
    await fs.writeFile(apiNote, 'api user content\n', 'utf-8');
    await fs.writeFile(webNote, 'web user content\n', 'utf-8');

    const result = await fixture.service.merge(created.runId, 'squash', mergeMessage, { historyIntent: 'rewrite-private' });

    expect(result).toMatchObject({ success: true, merged: true });
    expect(await fs.readFile(apiNote, 'utf-8')).toBe('api user content\n');
    expect(await fs.readFile(webNote, 'utf-8')).toBe('web user content\n');
  });

  it('requires reconciliation for unsafe composite topology with local data before any mutation', async () => {
    const fixture = await createCompositeFixture();
    const created = await fixture.service.create({
      runId: 'merge-composite-divergent-dirty',
      repoIds: ['api', 'web'],
    });
    await fs.writeFile(path.join(created.repos!.api.path, 'api-new.txt'), 'api source\n', 'utf-8');
    await fs.writeFile(path.join(created.repos!.web.path, 'web-new.txt'), 'web source\n', 'utf-8');
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: add composite source changes'));
    await fs.writeFile(path.join(fixture.repos[1].path, 'web-target.txt'), 'target change\n', 'utf-8');
    await fixture.webGit.add('-A');
    await fixture.webGit.commit(testCommitMessage('feat: advance web target'));
    const localPath = path.join(fixture.repos[1].path, 'web-local.txt');
    await fs.writeFile(localPath, 'local content\n', 'utf-8');
    const beforeApi = (await fixture.apiGit.revparse(['HEAD'])).trim();
    const beforeWeb = (await fixture.webGit.revparse(['HEAD'])).trim();

    const result = await fixture.service.merge(created.runId, 'squash', mergeMessage, { historyIntent: 'rewrite-private' });

    expect(result).toMatchObject({
      success: false,
      reasonCode: 'TARGET_RECONCILIATION_REQUIRED',
      phase: 'preflight',
      mutation: 'none',
      retryable: false,
      action: 'reconcile_target',
      partial: false,
    });
    expect(result.error).toMatch(/web.*reconcile the pinned target/i);
    expect((await fixture.apiGit.revparse(['HEAD'])).trim()).toBe(beforeApi);
    expect((await fixture.webGit.revparse(['HEAD'])).trim()).toBe(beforeWeb);
    expect(await pathExists(path.join(fixture.repos[0].path, 'api-new.txt'))).toBe(false);
    expect(await fs.readFile(localPath, 'utf-8')).toBe('local content\n');
  });

  it('rolls back a later repo after its second cherry-pick fails and reports only the earlier repo as partial progress', async () => {
    const fixture = await createCompositeFixture();
    const created = await fixture.service.create({
      runId: 'merge-composite-second-cherry-pick-failure',
      repoIds: ['api', 'web'],
    });
    await fs.writeFile(path.join(created.repos!.api.path, 'api.txt'), 'api\n', 'utf-8');
    await fs.writeFile(path.join(created.repos!.web.path, 'first.txt'), 'first\n', 'utf-8');
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: first composite source commits'));
    await fs.writeFile(path.join(created.repos!.web.path, 'tracked.txt'), 'task side\n', 'utf-8');
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: conflicting second web source commit'));

    await fs.writeFile(path.join(fixture.repos[1].path, 'tracked.txt'), 'main side\n', 'utf-8');
    await fixture.webGit.add('-A');
    await fixture.webGit.commit(testCommitMessage('feat: conflicting web target commit'));
    const before = {
      api: (await fixture.apiGit.revparse(['HEAD'])).trim(),
      web: (await fixture.webGit.revparse(['HEAD'])).trim(),
    };

    const result = await fixture.service.merge(created.runId, 'rebase', undefined, { historyIntent: 'rewrite-private' });

    expect(result).toMatchObject({
      success: false,
      merged: false,
      partial: true,
      reasonCode: 'COMPOSITE_PARTIAL',
      mutation: 'partial',
      retryable: false,
      action: 'inspect_state',
    });
    expect(result.repos!.api).toMatchObject({ success: true, merged: true });
    expect(result.repos!.web).toMatchObject({ success: false, merged: false, conflictState: 'aborted' });
    expect(result.repos!.api.operationStatus).toBe('success');
    expect(result.repos!.web.operationStatus).toBe('failed');
    // The merged repository's SHA is reported only under its repo entry.
    expect('sha' in result).toBe(false);
    expect(result.repos!.api.sha).toBe((await fixture.apiGit.revparse(['HEAD'])).trim());
    expect((await fixture.apiGit.revparse(['HEAD'])).trim()).not.toBe(before.api);
    expect((await fixture.webGit.revparse(['HEAD'])).trim()).toBe(before.web);
    expect((await fixture.webGit.status()).isClean()).toBe(true);
  }, 20000);

  it("classifies a composite preflight failure with its specific reason code and no partial flag", async () => {
    const fixture = await createCompositeFixture();
    const created = await fixture.service.create({
      runId: "merge-composite-preflight-classification",
      repoIds: ["api", "web"],
    });
    await fs.writeFile(path.join(created.repos!.api.path, "api-new.txt"), "a\n", "utf-8");
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: api change only'));
    await fs.writeFile(path.join(fixture.repos[0].path, "tracked.txt"), "dirty\n", "utf-8");

    const result = await fixture.service.merge(created.runId, "squash", mergeMessage, { historyIntent: 'rewrite-private' });

    expect(result).toMatchObject({
      success: false,
      merged: false,
      reasonCode: 'TARGET_DIRTY',
      phase: 'preflight',
      mutation: 'none',
      retryable: true,
      action: 'clean_target',
      partial: false,
    });
  });

  it("classifies a composite stop after an earlier repository merged as COMPOSITE_PARTIAL", async () => {
    const fixture = await createCompositeFixture();
    const created = await fixture.service.create({
      runId: "merge-composite-partial-nonconflict",
      repoIds: ["api", "web"],
    });
    await fs.writeFile(path.join(created.repos!.api.path, "api-new.txt"), "a\n", "utf-8");
    await fs.writeFile(path.join(created.repos!.web.path, "web-new.txt"), "w\n", "utf-8");
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: changes in both repos'));

    // web rejects the merge commit through a pre-merge-commit hook.
    const hookDir = path.join(fixture.repos[1].path, '.git', 'hooks');
    await fs.mkdir(hookDir, { recursive: true });
    const hookPath = path.join(hookDir, 'pre-merge-commit');
    await fs.writeFile(hookPath, '#!/bin/sh\nexit 1\n', 'utf-8');
    await fs.chmod(hookPath, 0o755);

    const result = await fixture.service.merge(created.runId, "merge", mergeMessage, { historyIntent: 'preserve-source' });

    expect(result).toMatchObject({
      success: false,
      merged: false,
      partial: true,
      reasonCode: 'COMPOSITE_PARTIAL',
      mutation: 'partial',
      retryable: false,
      action: 'inspect_state',
    });
    expect(result.repos!.api).toMatchObject({ success: true, merged: true });
    expect(result.repos!.web.success).toBe(false);
    // The api integration is durable, so its observed delta is flattened.
    expect(result.filesChanged).toEqual(['api:api-new.txt']);
  });
});

describe("AdhocWorktreeService cleanup observability", () => {
  it('refuses cleanup when the worktree contains untracked content', async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: 'cleanup-untracked-content' });
    await fs.writeFile(path.join(created.path, 'untracked.log'), 'keep me\n', 'utf-8');

    const inspected = await fixture.service.inspect(created.runId);
    const result = await fixture.service.cleanup(created.runId);

    expect(inspected?.clean).toBe(false);
    expect(result.cleanup.worktreeRemoval).toMatchObject({ status: 'failed' });
    expect(result.cleanup.worktreeRemoval.error).toMatch(/dirty worktree/);
    expect(await pathExists(created.path)).toBe(true);
    expect(await pathExists(path.join(created.path, 'untracked.log'))).toBe(true);
  });

  it('lets native Git cleanup remove ignored-only generated content', async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: 'cleanup-ignored-content' });
    await fs.writeFile(path.join(created.path, '.gitignore'), 'ignored.log\n', 'utf-8');
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('chore: ignore generated log'));
    await fs.writeFile(path.join(created.path, 'ignored.log'), 'generated\n', 'utf-8');

    const result = await fixture.service.cleanup(created.runId);

    expect(result.cleanup.worktreeRemoval).toMatchObject({ status: 'succeeded' });
    expect(await pathExists(created.path)).toBe(false);
    expect(await pathExists(path.join(created.path, 'ignored.log'))).toBe(false);
  });

  it('preserves an unmerged ad-hoc branch during later conservative cleanup', async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: 'cleanup-unmerged-branch' });
    await fs.writeFile(path.join(created.path, 'source-only.txt'), 'source\n', 'utf-8');
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: unmerged source commit'));

    const result = await fixture.service.cleanup(created.runId, true);

    expect(result.cleanup.worktreeRemoval.status).toBe('succeeded');
    expect(result.cleanup.branchDeletion.status).toBe('failed');
    expect(await branchExists(fixture.repoGit, created.branch)).toBe(true);
  });
  it("reports a failed requested branch deletion as partial with the step and cause", async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: "cleanup-branch-failure" });

    const getGit = (fixture.service as any).getGit.bind(fixture.service);
    const gitSpy = spyOn(fixture.service as any, 'getGit').mockImplementation((cwd?: string) => {
      const git = getGit(cwd);
      return new Proxy(git, {
        get(target, key) {
          if (key === 'raw') {
            return (args: string[]) => args[0] === 'update-ref' && args[1] === '-d'
              ? Promise.reject(new Error('simulated branch deletion failure'))
              : target.raw(args);
          }
          return Reflect.get(target, key);
        },
      });
    });
    let result;
    try {
      result = await fixture.service.cleanup(created.runId, true);
    } finally {
      gitSpy.mockRestore();
    }

    expect(result.cleanup.branchDeletion.status).toBe('failed');
    expect(result.cleanup.branchDeletion.error).toMatch(/simulated branch deletion failure/);
    expect(result.cleanup.outcome).toBe('partial');
    expect(result.cleanup.requested).toBe('worktree+branch');
    expect(result.cleanup.failures).toEqual([
      expect.objectContaining({ step: 'branch-deletion' }),
    ]);
    expect(result.branchDeleted).toBe(false);
    expect(result.reasonCode).toBe('CLEANUP_FAILED');
    expect(result.retryable).toBe(false);
    expect(result.action).toBe('cleanup_only');
    expect(await pathExists(created.path)).toBe(false);
  });

  it("reports an already absent branch as already_absent and keeps cleanup complete", async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: "cleanup-branch-absent" });
    await fixture.repoGit.raw(["worktree", "remove", created.path, "--force"]);
    await fixture.repoGit.deleteLocalBranch(created.branch, true);

    const result = await fixture.service.cleanup(created.runId, true);

    expect(result.cleanup.branchDeletion.status).toBe('already_absent');
    expect(result.cleanup.worktreeRemoval.status).toBe('already_absent');
    expect(result.cleanup.outcome).toBe('complete');
    expect(result.branchDeleted).toBe(true);
    expect(result.worktreeRemoved).toBe(true);
    expect(result.reasonCode).toBeUndefined();
    expect(result.action).toBe('none');
  });

  it("reports not_requested for branch deletion when deleteBranch is false while cleanup completes", async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: "cleanup-no-branch" });

    const result = await fixture.service.cleanup(created.runId, false);

    expect(result.cleanup).toMatchObject({
      requested: 'worktree',
      outcome: 'complete',
    });
    expect(result.cleanup.branchDeletion.status).toBe('not_requested');
    expect(result.cleanup.worktreeRemoval.status).toBe('succeeded');
    expect(result.cleanup.prune.status).toBe('succeeded');
    expect(result.branchDeleted).toBe(false);
    expect(result.worktreeRemoved).toBe(true);
    expect(result.reasonCode).toBeUndefined();
    expect(await branchExists(fixture.repoGit, created.branch)).toBe(true);
  });

  it("accepts an already absent composite repo worktree during cleanup", async () => {
    const fixture = await createCompositeFixture();
    const created = await fixture.service.create({ runId: "cleanup-composite-preflight", repoIds: ["api", "web"] });
    await fixture.webGit.raw(["worktree", "remove", created.repos!.web.path, "--force"]);

    const result = await fixture.service.cleanup(created.runId, true);

    expect(result.cleanup).toMatchObject({ requested: 'worktree+branch', outcome: 'complete' });
    expect(result.cleanup.worktreeRemoval.status).toBe('succeeded');
    expect(result.cleanup.branchDeletion.status).toBe('succeeded');
    expect(await pathExists(created.workspacePath!)).toBe(false);
  });

  it('preserves a composite manifest when branch deletion fails, then retries after worktrees are absent', async () => {
    const fixture = await createCompositeFixture();
    const created = await fixture.service.create({ runId: 'cleanup-composite-retry', repoIds: ['api', 'web'] });
    const originalGetGit = (fixture.service as any).getGit.bind(fixture.service);
    let failBranchDeletion = true;
    const gitSpy = spyOn(fixture.service as any, 'getGit').mockImplementation((cwd?: string) => {
      const git = originalGetGit(cwd);
      return new Proxy(git, {
        get(target, key) {
          if (key === 'raw') {
            return (args: string[]) => args[0] === 'update-ref' && args[1] === '-d' && failBranchDeletion
              ? Promise.reject(new Error('simulated branch deletion failure'))
              : target.raw(args);
          }
          return Reflect.get(target, key);
        },
      });
    });

    let first;
    try {
      first = await fixture.service.cleanup(created.runId, true);
    } finally {
      gitSpy.mockRestore();
    }

    expect(first.cleanup.branchDeletion.status).toBe('failed');
    expect(await pathExists(created.workspacePath!)).toBe(true);
    expect(await pathExists(path.join(created.workspacePath!, 'workspace.json'))).toBe(true);
    expect(await pathExists(created.repos!.api.path)).toBe(false);
    expect(await pathExists(created.repos!.web.path)).toBe(false);

    failBranchDeletion = false;
    const retry = await fixture.service.cleanup(created.runId, true);
    expect(retry.cleanup).toMatchObject({ requested: 'worktree+branch', outcome: 'complete' });
    expect(await pathExists(created.workspacePath!)).toBe(false);
    expect(await branchExists(fixture.apiGit, created.repos!.api.branch)).toBe(false);
    expect(await branchExists(fixture.webGit, created.repos!.web.branch)).toBe(false);
  });

  it('keeps the manifest of a composite run whose worker branches outlive a worktree-only cleanup', async () => {
    const fixture = await createCompositeFixture();
    const created = await fixture.service.create({ runId: 'cleanup-composite-kept', repoIds: ['api', 'web'] });
    const branches = [[fixture.apiGit, created.repos!.api.branch], [fixture.webGit, created.repos!.web.branch]] as const;

    expect((await fixture.service.cleanup(created.runId)).cleanup).toMatchObject({ requested: 'worktree', outcome: 'complete' });
    expect(await pathExists(created.repos!.api.path)).toBe(false);
    expect(await pathExists(created.repos!.web.path)).toBe(false);
    expect(await pathExists(path.join(created.workspacePath!, 'workspace.json'))).toBe(true);
    for (const [git, branch] of branches) expect(await branchExists(git, branch)).toBe(true);
    // The root is metadata, not a live checkout: worker reads find none, and a create points to cleanup.
    expect(await fixture.service.get(created.runId)).toBeNull();
    expect(await fixture.service.inspect(created.runId)).toBeNull();
    await expect(fixture.service.create({ runId: created.runId, repoIds: ['api', 'web'] })).rejects.toThrow(`${created.workspacePath} holds only its manifest`);

    expect((await fixture.service.cleanup(created.runId, true)).cleanup).toMatchObject({ requested: 'worktree+branch', outcome: 'complete' });
    for (const [git, branch] of branches) expect(await branchExists(git, branch)).toBe(false);
    expect(await pathExists(created.workspacePath!)).toBe(false);
  });

  it("reports composite cleanup complete across repos when every step succeeds", async () => {
    const fixture = await createCompositeFixture();
    const created = await fixture.service.create({ runId: "cleanup-composite-complete", repoIds: ["api", "web"] });

    const result = await fixture.service.cleanup(created.runId, true);

    expect(result.cleanup).toMatchObject({
      requested: 'worktree+branch',
      outcome: 'complete',
      failures: [],
    });
    expect(result.cleanup.worktreeRemoval.status).toBe('succeeded');
    expect(result.cleanup.branchDeletion.status).toBe('succeeded');
    expect(result.cleanup.prune.status).toBe('succeeded');
    expect(result.worktreeRemoved).toBe(true);
    expect(result.branchDeleted).toBe(true);
    expect(result.reasonCode).toBeUndefined();
    expect(await pathExists(created.workspacePath!)).toBe(false);
  });
});

describe("AdhocWorktreeService linkage preflight", () => {
  it.each([false, true])('reads declared-root legacy placement with a symlinked root: %s', async (symlinked) => {
    const fx = await createFixture();
    const created = await fx.service.create({ runId: 'declared-root' });
    let baseDir = fx.repoPath;
    if (symlinked) {
      const aliases = await fs.mkdtemp(path.join(os.tmpdir(), 'hive-adhoc-root-alias-'));
      tempDirs.push(aliases);
      baseDir = path.join(aliases, 'checkout');
      await fs.symlink(fx.repoPath, baseDir);
    }
    const repositories = new RepositoryService(baseDir).resolveManifest([{ id: 'root', path: '.' }]);
    const service = new AdhocWorktreeService({
      baseDir,
      hiveDir: fx.hiveDir,
      repositoryResolver: () => repositories,
    });
    const inspected = await service.inspect(created.runId);
    expect(inspected).toMatchObject({ path: created.path, mode: 'adhoc-single', clean: true });
    expect(inspected!.target!.path).toBe(fx.repoPath);
  });

  it.each(['omitted', 'empty'])('requires repoIds for manifest-backed creation before Git: %s', async (selection) => {
    const fx = await createCompositeFixture();
    const repoIds = selection === 'empty' ? [] : undefined;
    const gitSpy = spyOn(fx.service as any, 'getGit');
    try {
      await expect(fx.service.create({ runId: 'missing-repos', repoIds })).rejects.toThrow('manifest-backed project requires repoIds');
      expect(gitSpy).not.toHaveBeenCalled();
    } finally {
      gitSpy.mockRestore();
    }
    expect(await pathExists(path.join(fx.hiveDir, '.worktrees', 'adhoc', 'missing-repos'))).toBe(false);
  });

  it('rejects an existing manifestless composite directory before Git and preserves its contents', async () => {
    const fx = await createCompositeFixture();
    const created = await fx.service.create({ runId: 'missing-metadata', repoIds: ['api'] });
    const inspected = await fx.service.inspect(created.runId);
    await fs.unlink(path.join(created.path, 'workspace.json'));
    const pointer = await fs.readFile(path.join(created.repos!.api.path, '.git'));
    const gitSpy = spyOn(fx.service as any, 'getGit');
    try {
      await expect(fx.service.get(created.runId)).rejects.toThrow(`Composite workspace manifest not found at ${path.join(created.path, 'workspace.json')}`);
      await expect(fx.service.inspect(created.runId)).rejects.toThrow('Composite workspace manifest not found');
      await expect(fx.service.cleanup(created.runId, true, { discard: true })).rejects.toThrow('Composite workspace manifest not found');
      await expect(fx.service.merge(created.runId, 'squash', mergeMessage, {
        historyIntent: 'rewrite-private',
        sourceCommits: { api: created.repos!.api.commit },
        expectedTargets: { api: inspected!.repos!.api.target! },
      })).rejects.toThrow('Composite workspace manifest not found');
      expect(gitSpy).not.toHaveBeenCalled();
    } finally {
      gitSpy.mockRestore();
    }
    expect(await fs.readFile(path.join(created.repos!.api.path, '.git'))).toEqual(pointer);
    expect(await branchExists(fx.apiGit, created.repos!.api.branch)).toBe(true);
  });

  it("rejects a copied former-root pointer before use or mutation", async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: "former-root-run" });
    const former = await createTempRepo();
    const formerWorktree = path.join(former.repoPath, "former-worktree");
    await former.repoGit.raw(["worktree", "add", "-b", "former-branch", formerWorktree, "HEAD"]);
    const formerPointer = await fs.readFile(path.join(formerWorktree, ".git"), "utf8");
    const localPointerPath = path.join(created.path, ".git");
    await fs.writeFile(localPointerPath, formerPointer, "utf8");

    const preserved = [
      localPointerPath,
      path.join(created.path, "tracked.txt"),
      path.join(formerWorktree, ".git"),
      path.join(formerWorktree, "tracked.txt"),
    ];
    const before = await Promise.all(preserved.map((file) => fs.readFile(file)));

    const forbiddenAccess: string[] = [];
    const fsSpies = ["access", "stat", "lstat", "readFile", "realpath", "readdir", "open"].map((name) => {
      const original = (fs as any)[name];
      return spyOn(fs as any, name).mockImplementation((file: any, ...args: any[]) => {
        const candidate = String(file);
        if (candidate === former.repoPath || candidate.startsWith(`${former.repoPath}${path.sep}`)) {
          forbiddenAccess.push(`${name}:${candidate}`);
        }
        return original(file, ...args);
      });
    });
    const gitCalls: Array<{ cwd: string | undefined; method: PropertyKey; args: unknown[] }> = [];
    const getGit = (fixture.service as any).getGit.bind(fixture.service);
    const gitSpy = spyOn(fixture.service as any, "getGit").mockImplementation((cwd?: string) => {
      const git = getGit(cwd);
      return new Proxy(git, {
        get(target, key) {
          const value = Reflect.get(target, key);
          if (typeof value !== "function") return value;
          return (...args: unknown[]) => {
            gitCalls.push({ cwd, method: key, args });
            return value.apply(target, args);
          };
        },
      });
    });
    try {
      await expect(fixture.service.get(created.runId)).rejects.toThrow(
        /administration entry is outside the trusted Git common directory/,
      );
      await expect(
        commitAdhocChanges(fixture.service, created.runId, testCommitMessage("feat: should not commit")),
      ).rejects.toThrow(/administration entry is outside the trusted Git common directory/);
      const mergeResult = await fixture.service.merge(created.runId, "squash", mergeMessage, { historyIntent: 'rewrite-private' });
      expect(mergeResult.success).toBe(false);
      expect(mergeResult.merged).toBe(false);
      expect(mergeResult.error).toMatch(
        /administration entry is outside the trusted Git common directory/,
      );
      await expect(fixture.service.cleanup(created.runId, true)).rejects.toThrow(
        /administration entry is outside the trusted Git common directory/,
      );

      expect(forbiddenAccess).toEqual([]);
      expect(gitCalls.length).toBeGreaterThan(0);
      expect(gitCalls.every((call) => call.cwd === fixture.repoPath)).toBe(true);
    } finally {
      fsSpies.forEach((spy) => spy.mockRestore());
      gitSpy.mockRestore();
    }
    expect(await Promise.all(preserved.map((file) => fs.readFile(file)))).toEqual(before);
    expect(await branchExists(fixture.repoGit, created.branch)).toBe(true);
  });

  it("rejects composite topology drift before Git or mutation in any selected repo", async () => {
    const fixture = await createCompositeFixture();
    const created = await fixture.service.create({ runId: "topology-drift", repoIds: ["api", "web"] });
    const manifestPath = path.join(created.workspacePath!, "workspace.json");
    const manifest = JSON.parse(await fs.readFile(manifestPath, "utf-8"));
    const former = path.join(fixture.baseDir, "former");
    manifest.repos.api.repoRoot = former;
    manifest.repos.api.repoPath = former;
    await fs.writeFile(manifestPath, JSON.stringify(manifest));
    const manifestBytes = await fs.readFile(manifestPath);
    const apiBranchHead = (await fixture.apiGit.revparse(["hive/adhoc/api/topology-drift"])).trim();

    const forbidden: string[] = [];
    const spies = ["access", "stat", "lstat", "readFile", "realpath", "readdir", "open"].map((name) => {
      const original = (fs as any)[name];
      return spyOn(fs as any, name).mockImplementation((file: any, ...args: any[]) => {
        if (String(file).startsWith(former)) forbidden.push(`${name}:${file}`);
        return original(file, ...args);
      });
    });
    const gitPaths: string[] = [];
    const getGit = (fixture.service as any).getGit.bind(fixture.service);
    const gitSpy = spyOn(fixture.service as any, "getGit").mockImplementation((cwd: string) => {
      gitPaths.push(cwd);
      return getGit(cwd);
    });
    try {
      await expect(fixture.service.get(created.runId)).rejects.toThrow(
        /workspace topology does not match the trusted repository manifest/,
      );
      await expect(
        commitAdhocChanges(fixture.service, created.runId, testCommitMessage("feat: should not commit")),
      ).rejects.toThrow(/workspace topology does not match the trusted repository manifest/);
      await expect(fixture.service.merge(created.runId, "squash", mergeMessage, { historyIntent: 'rewrite-private' })).rejects.toThrow(
        /workspace topology does not match the trusted repository manifest/,
      );
      await expect(fixture.service.cleanup(created.runId, true)).rejects.toThrow(
        /workspace topology does not match the trusted repository manifest/,
      );

      expect(forbidden).toEqual([]);
      expect(gitPaths).toEqual([]);
    } finally {
      spies.forEach((spy) => spy.mockRestore());
      gitSpy.mockRestore();
    }

    expect(await fs.readFile(manifestPath)).toEqual(manifestBytes);
    expect(await pathExists(created.workspacePath!)).toBe(true);
    expect(await pathExists(created.repos!.api.path)).toBe(true);
    expect(await pathExists(created.repos!.web.path)).toBe(true);
    expect((await fixture.apiGit.revparse(["hive/adhoc/api/topology-drift"])).trim()).toBe(apiBranchHead);
    expect(await branchExists(fixture.apiGit, "hive/adhoc/api/topology-drift")).toBe(true);
    expect(await branchExists(fixture.webGit, "hive/adhoc/web/topology-drift")).toBe(true);
  });

  it("completes cleanup when a composite repo worktree is already absent", async () => {
    const fixture = await createCompositeFixture();
    const created = await fixture.service.create({ runId: "cleanup-preflight", repoIds: ["api", "web"] });
    await fixture.webGit.raw(["worktree", "remove", created.repos!.web.path, "--force"]);

    const result = await fixture.service.cleanup(created.runId, true);

    expect(result).toMatchObject({
      worktreeRemoved: true,
      branchDeleted: true,
      pruned: true,
      phase: 'cleanup',
      mutation: 'none',
      retryable: false,
      action: 'none',
      cleanup: {
        requested: 'worktree+branch',
        outcome: 'complete',
        failures: [],
      },
    });
    expect(await pathExists(created.workspacePath!)).toBe(false);
  });

  it('preserves workspace.json and reports partial cleanup when the composite root has unexpected files', async () => {
    const fixture = await createCompositeFixture();
    const created = await fixture.service.create({ runId: 'cleanup-unexpected-root', repoIds: ['api', 'web'] });
    await fs.writeFile(path.join(created.workspacePath!, 'keep.txt'), 'keep\n');

    const result = await fixture.service.cleanup(created.runId);

    expect(result.cleanup.outcome).toBe('partial');
    expect(result.cleanup.failures).toContainEqual(
      expect.objectContaining({ step: 'composite-root', cause: expect.stringContaining('unexpected entries') }),
    );
    expect(await pathExists(path.join(created.workspacePath!, 'workspace.json'))).toBe(true);
    expect(await pathExists(path.join(created.workspacePath!, 'keep.txt'))).toBe(true);
  });

  it("rejects a copied composite manifest before redirecting to the source run", async () => {
    const fixture = await createCompositeFixture();
    const source = await fixture.service.create({ runId: "copy-source", repoIds: ["api", "web"] });
    const target = await fixture.service.create({ runId: "copy-target", repoIds: ["api", "web"] });
    await fs.writeFile(path.join(source.repos!.api.path, "source-only.txt"), "source-only\n", "utf-8");
    await commitAdhocChanges(fixture.service, source.runId, testCommitMessage("feat: source-only composite change"));

    const sourceManifestPath = path.join(source.workspacePath!, "workspace.json");
    const targetManifestPath = path.join(target.workspacePath!, "workspace.json");
    await fs.writeFile(targetManifestPath, await fs.readFile(sourceManifestPath));

    const sourceRoot = source.workspacePath!;
    const sourceApiHead = (await fixture.apiGit.revparse(["hive/adhoc/api/copy-source"])).trim();
    const sourceWebHead = (await fixture.webGit.revparse(["hive/adhoc/web/copy-source"])).trim();
    const targetApiHead = (await fixture.apiGit.revparse(["hive/adhoc/api/copy-target"])).trim();
    const targetWebHead = (await fixture.webGit.revparse(["hive/adhoc/web/copy-target"])).trim();
    const preserved = [
      sourceManifestPath,
      targetManifestPath,
      path.join(source.repos!.api.path, "source-only.txt"),
      path.join(source.repos!.api.path, "tracked.txt"),
      path.join(target.repos!.api.path, "tracked.txt"),
    ];
    const realReadFile = fs.readFile.bind(fs);
    const readPreserved = () => Promise.all(preserved.map((file) => realReadFile(file)));
    let before = await readPreserved();

    const forbiddenAccess: string[] = [];
    const fsSpies = ["access", "stat", "lstat", "readFile", "realpath", "readdir", "open"].map((name) => {
      const original = (fs as any)[name];
      return spyOn(fs as any, name).mockImplementation((file: any, ...args: any[]) => {
        const candidate = String(file);
        if (candidate === sourceRoot || candidate.startsWith(`${sourceRoot}${path.sep}`)) {
          forbiddenAccess.push(`${name}:${candidate}`);
        }
        return original(file, ...args);
      });
    });
    const gitCalls: string[] = [];
    const getGit = (fixture.service as any).getGit.bind(fixture.service);
    const gitSpy = spyOn(fixture.service as any, "getGit").mockImplementation((cwd?: string) => {
      gitCalls.push(cwd ?? fixture.baseDir);
      return getGit(cwd);
    });
    const runIdentityError = /workspace manifest run identity does not match the requested ad-hoc run/;
    try {
      await expect(fixture.service.get(target.runId)).rejects.toThrow(runIdentityError);
      await expect(
        fixture.service.create({ runId: target.runId, repoIds: ["api", "web"] }),
      ).rejects.toThrow(runIdentityError);
      await expect(
        commitAdhocChanges(fixture.service, target.runId, testCommitMessage("feat: copied manifest must not commit")),
      ).rejects.toThrow(runIdentityError);
      await expect(fixture.service.merge(target.runId, "squash", mergeMessage, { historyIntent: 'rewrite-private' })).rejects.toThrow(
        runIdentityError,
      );
      await expect(fixture.service.cleanup(target.runId, true)).rejects.toThrow(runIdentityError);
      expect(await readPreserved()).toEqual(before);

      // A copied manifest claiming a different workspace kind must still fail run
      // identity before mode classification can fall back to single-worktree handling.
      const foreignModeManifest = JSON.parse(String(await realReadFile(targetManifestPath)));
      foreignModeManifest.mode = "review-composite";
      await fs.writeFile(targetManifestPath, JSON.stringify(foreignModeManifest));
      before = await readPreserved();
      await expect(fixture.service.get(target.runId)).rejects.toThrow(/Invalid composite workspace manifest/);
      await expect(fixture.service.cleanup(target.runId, true)).rejects.toThrow(/Invalid composite workspace manifest/);

      expect(forbiddenAccess).toEqual([]);
      expect(gitCalls).toEqual([]);
    } finally {
      fsSpies.forEach((spy) => spy.mockRestore());
      gitSpy.mockRestore();
    }

    expect(await Promise.all(preserved.map((file) => fs.readFile(file)))).toEqual(before);
    expect(await pathExists(source.workspacePath!)).toBe(true);
    expect(await pathExists(target.workspacePath!)).toBe(true);
    expect((await fixture.apiGit.revparse(["hive/adhoc/api/copy-source"])).trim()).toBe(sourceApiHead);
    expect((await fixture.webGit.revparse(["hive/adhoc/web/copy-source"])).trim()).toBe(sourceWebHead);
    expect((await fixture.apiGit.revparse(["hive/adhoc/api/copy-target"])).trim()).toBe(targetApiHead);
    expect((await fixture.webGit.revparse(["hive/adhoc/web/copy-target"])).trim()).toBe(targetWebHead);
    expect(await branchExists(fixture.apiGit, "hive/adhoc/api/copy-source")).toBe(true);
    expect(await branchExists(fixture.webGit, "hive/adhoc/web/copy-source")).toBe(true);
    expect(await branchExists(fixture.apiGit, "hive/adhoc/api/copy-target")).toBe(true);
    expect(await branchExists(fixture.webGit, "hive/adhoc/web/copy-target")).toBe(true);
  });

  it.each(["workspace", "run-namespace"])(
    "rejects an ad-hoc %s symlink before target access or Git",
    async (kind) => {
      const fixture = await createFixture();
      const created = await fixture.service.create({ runId: "symlink-run" });
      const pointer = await fs.readFile(path.join(created.path, ".git"), "utf8");
      const admin = pointer.trim().slice("gitdir: ".length);
      const linkPath = kind === "workspace" ? created.path : path.dirname(created.path);
      const relocated = path.join(fixture.repoPath, "relocated-workspace");
      const preserved = [
        path.join(created.path, ".git"),
        path.join(created.path, "tracked.txt"),
        ...["HEAD", "index", "commondir", "gitdir"].map((name) => path.join(admin, name)),
      ];
      const bytes = await Promise.all(preserved.map((file) => fs.readFile(file)));
      await fs.rename(linkPath, relocated);
      await fs.symlink(relocated, linkPath);
      const forbidden: string[] = [];
      const spies = ["access", "stat", "lstat", "readFile", "realpath", "readdir", "open"].map((name) => {
        const original = (fs as any)[name];
        return spyOn(fs as any, name).mockImplementation((file: any, ...args: any[]) => {
          const candidate = String(file);
          if (candidate.startsWith(relocated) || candidate.startsWith(`${linkPath}${path.sep}`)
            || (candidate === linkPath && name !== "lstat")) forbidden.push(`${name}:${candidate}`);
          return original(file, ...args);
        });
      });
      const gitSpy = spyOn(fixture.service as any, "getGit");
      try {
        await expect(fixture.service.get(created.runId)).rejects.toThrow(/path contains a symlink/);
        await expect(fixture.service.cleanup(created.runId)).rejects.toThrow(/path contains a symlink/);
        expect(forbidden).toEqual([]);
        expect(gitSpy).not.toHaveBeenCalled();
      } finally {
        spies.forEach((spy) => spy.mockRestore());
        gitSpy.mockRestore();
      }
      expect(await Promise.all(preserved.map((file) => fs.readFile(file)))).toEqual(bytes);
      expect(await fs.readlink(linkPath)).toBe(relocated);
    },
  );

  it("accepts a trusted linked manifest repository with an external common directory", async () => {
    const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), "hive-core-adhoc-linked-base-"));
    tempDirs.push(baseDir);
    const source = await createTempRepo();
    const linkedPath = path.join(baseDir, "linked-api");
    await source.repoGit.raw(["worktree", "add", "-b", "linked-main", linkedPath, "HEAD"]);
    const repos: ResolvedRepository[] = [{ id: "api", path: linkedPath, root: linkedPath }];
    const service = new AdhocWorktreeService({
      baseDir,
      hiveDir: path.join(baseDir, ".hive"),
      repositoryResolver: () => repos,
    });

    const created = await service.create({ runId: "linked-run", repoIds: ["api"] });
    const reloaded = await service.get(created.runId);

    expect(created.mode).toBe("adhoc-composite");
    expect(reloaded?.mode).toBe("adhoc-composite");
    expect(reloaded?.repos?.api.path).toBe(created.repos!.api.path);
    expect((await source.repoGit.raw(["rev-parse", "--git-common-dir"])).trim()).not.toBe("");
  });

  it("classifies an untyped lookup failure as WORKTREE_LOOKUP_FAILED and keeps typed denials on a fresh run", async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: "lookup-failure-classification" });
    await fs.writeFile(path.join(created.path, "adhoc-file.txt"), "content\n", "utf-8");
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage("feat: ad-hoc change"));
    await fixture.repoGit.checkout("main");
    const beforeHead = (await fixture.repoGit.revparse(["HEAD"])).trim();
    const preservedBytes = await fs.readFile(path.join(created.path, "adhoc-file.txt"));

    const untypedSpy = spyOn(fixture.service, "get").mockImplementation(async () => {
      throw new Error("EACCES: permission denied, scandir");
    });
    let untyped: AdhocMergeResult;
    try {
      untyped = await fixture.service.merge(created.runId, "squash", mergeMessage, { historyIntent: 'rewrite-private' });
    } finally {
      untypedSpy.mockRestore();
    }

    expect(untyped).toMatchObject({
      success: false,
      merged: false,
      reasonCode: "WORKTREE_LOOKUP_FAILED",
      phase: "preflight",
      mutation: "none",
      retryable: true,
      action: "inspect_state",
      filesChanged: [],
      conflicts: [],
    });
    expect(untyped.action).not.toBe("start_fresh_run");

    const typedSpy = spyOn(fixture.service, "get").mockImplementation(async () => {
      throw new WorktreeLinkageError(
        "Worktree linkage preflight failed for repository adhoc: administration backlink does not select this exact worktree",
      );
    });
    let typed: AdhocMergeResult;
    try {
      typed = await fixture.service.merge(created.runId, "squash", mergeMessage, { historyIntent: 'rewrite-private' });
    } finally {
      typedSpy.mockRestore();
    }

    expect(typed).toMatchObject({
      success: false,
      merged: false,
      reasonCode: "WORKTREE_LINKAGE_INVALID",
      phase: "preflight",
      mutation: "none",
      retryable: false,
      action: "start_fresh_run",
      filesChanged: [],
      conflicts: [],
    });
    expect((await fixture.repoGit.revparse(["HEAD"])).trim()).toBe(beforeHead);
    expect(await fs.readFile(path.join(created.path, "adhoc-file.txt"))).toEqual(preservedBytes);
    expect(await branchExists(fixture.repoGit, created.branch)).toBe(true);
  });
});

describe("AdhocWorktreeService repository operation locks", () => {
  it("runs an api-only run's operations while another run holds the web repository lock", async () => {
    const fixture = await createCompositeFixture();
    const [apiRepo, webRepo] = fixture.repos;
    const webRun = await fixture.service.create({ runId: 'web-holder', repoIds: ['web'] });
    await fs.writeFile(path.join(webRun.repos!.web.path, 'web.txt'), 'web change\n', 'utf-8');
    await commitAdhocChanges(fixture.service, webRun.runId, testCommitMessage('feat: web change'));
    const webStall = await stallNextCommit(webRepo!.path);
    const webMerge = fixture.service.merge(webRun.runId, 'squash', mergeMessage, { historyIntent: 'rewrite-private' });

    try {
      await webStall.held;
      const apiRun = await fixture.service.create({ runId: 'api-only', repoIds: ['api'] });
      const inspected = await fixture.service.inspect(apiRun.runId);
      expect(Object.keys(inspected!.repos!)).toEqual(['api']);
      expect(inspected!.clean).toBe(true);

      await fs.writeFile(path.join(apiRun.repos!.api.path, 'api.txt'), 'api change\n', 'utf-8');
      await commitAdhocChanges(fixture.service, apiRun.runId, testCommitMessage('feat: api change'));
      const merged = await fixture.service.merge(apiRun.runId, 'squash', mergeMessage, { historyIntent: 'rewrite-private', cleanup: 'worktree+branch' });
      expect(merged).toMatchObject({ success: true, merged: true });
      expect(Object.keys(merged.repos!)).toEqual(['api']);
      expect(merged.cleanup.outcome).toBe('complete');
      expect(await branchExists(fixture.apiGit, 'hive/adhoc/api/api-only')).toBe(false);
      expect(await pathExists(apiRun.workspacePath!)).toBe(false);

      const idleRun = await fixture.service.create({ runId: 'api-idle', repoIds: ['api'] });
      const cleanup = await fixture.service.cleanup(idleRun.runId, true);
      expect(cleanup.cleanup.outcome).toBe('complete');
      expect(await branchExists(fixture.apiGit, 'hive/adhoc/api/api-idle')).toBe(false);
    } finally {
      await webStall.release();
    }

    expect(await webMerge).toMatchObject({ success: true, merged: true });
    expect(await branchExists(fixture.webGit, 'hive/adhoc/web/web-holder')).toBe(true);
    expect(await pathExists(path.join(apiRepo!.path, 'api.txt'))).toBe(true);
  }, 30_000);

  it("refuses an operation whose persisted repository selection changed while it waited for locks", async () => {
    const fixture = await createCompositeFixture();
    const [apiRepo, webRepo] = fixture.repos;
    const run = await fixture.service.create({ runId: 'api-selection', repoIds: ['api'] });
    const holder = await fixture.service.create({ runId: 'api-holder', repoIds: ['api'] });
    await fs.writeFile(path.join(holder.repos!.api.path, 'api.txt'), 'api change\n', 'utf-8');
    await commitAdhocChanges(fixture.service, holder.runId, testCommitMessage('feat: api change'));
    const apiStall = await stallNextCommit(apiRepo!.path);
    const holderMerge = fixture.service.merge(holder.runId, 'squash', mergeMessage, { historyIntent: 'rewrite-private' });

    // A second service instance stands in for another process waiting on the api lock.
    const waiting = new CoreAdhocWorktreeService({
      baseDir: fixture.baseDir,
      hiveDir: fixture.hiveDir,
      repositoryResolver: () => fixture.repos,
    });
    const readManifest = (waiting as any).readCompositeManifest.bind(waiting);
    let selectionRead!: () => void;
    const firstSelectionRead = new Promise<void>((resolve) => { selectionRead = resolve; });
    const manifestSpy = spyOn(waiting as any, 'readCompositeManifest').mockImplementation(async (runId: unknown) => {
      const manifest = await readManifest(runId);
      selectionRead();
      return manifest;
    });
    const gitPaths: string[] = [];
    const getGit = (waiting as any).getGit.bind(waiting);
    const gitSpy = spyOn(waiting as any, 'getGit').mockImplementation((cwd?: string) => {
      gitPaths.push(cwd ?? fixture.baseDir);
      return getGit(cwd);
    });

    let inspection: Promise<unknown> | undefined;
    try {
      await apiStall.held;
      inspection = waiting.inspect(run.runId);
      inspection.catch(() => {});
      await firstSelectionRead;

      const manifestPath = path.join(run.workspacePath!, 'workspace.json');
      const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf-8'));
      manifest.repos.web = {
        path: 'repos/web',
        repoRoot: webRepo!.root,
        repoPath: webRepo!.path,
        branch: 'hive/adhoc/web/api-selection',
        commit: manifest.repos.api.commit,
      };
      manifest.baseCommits.web = manifest.repos.api.commit;
      await fs.writeFile(manifestPath, JSON.stringify(manifest), 'utf-8');
    } finally {
      await apiStall.release();
    }

    try {
      await expect(inspection!).rejects.toThrow(/repository selection changed while waiting for operation locks/);
      expect(gitPaths.some((gitPath) => gitPath.startsWith(webRepo!.path))).toBe(false);
    } finally {
      manifestSpy.mockRestore();
      gitSpy.mockRestore();
    }
    expect(await holderMerge).toMatchObject({ success: true, merged: true });
  }, 30_000);

  it("refuses to reuse an existing run for a different repository selection", async () => {
    const fixture = await createCompositeFixture();
    await fixture.service.create({ runId: 'owned-selection', repoIds: ['api'] });

    await expect(
      fixture.service.create({ runId: 'owned-selection', repoIds: ['api', 'web'] }),
    ).rejects.toThrow(/owns repositories api; requested api, web/);

    expect(await branchExists(fixture.webGit, 'hive/adhoc/web/owned-selection')).toBe(false);
    expect(await pathExists(path.join(fixture.hiveDir, '.worktrees', 'adhoc', 'owned-selection', 'repos', 'web'))).toBe(false);
  });

  it("lets only one of two concurrent creates of a run own it when their repository selections differ", async () => {
    const fixture = await createCompositeFixture();

    const results = await Promise.allSettled([
      fixture.service.create({ runId: 'contested', repoIds: ['api'] }),
      fixture.service.create({ runId: 'contested', repoIds: ['web'] }),
    ]);

    const workspacePath = path.join(fixture.hiveDir, '.worktrees', 'adhoc', 'contested');
    const manifest = JSON.parse(await fs.readFile(path.join(workspacePath, 'workspace.json'), 'utf-8'));
    const owned = Object.keys(manifest.repos);
    expect(owned).toHaveLength(1);
    const fulfilled = results.filter((result) => result.status === 'fulfilled');
    const rejected = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(String(rejected[0]!.reason)).toMatch(new RegExp(`owns repositories ${owned[0]}; requested`));
    expect(await fs.readdir(path.join(workspacePath, 'repos'))).toEqual(owned);
    expect(await branchExists(fixture.apiGit, 'hive/adhoc/api/contested')).toBe(owned.includes('api'));
    expect(await branchExists(fixture.webGit, 'hive/adhoc/web/contested')).toBe(owned.includes('web'));
  }, 30_000);

  it("creates in the repository it selected and locked even when the resolver later answers differently", async () => {
    const fixture = await createCompositeFixture();
    const [apiRepo] = fixture.repos;
    const { repoPath: decoyPath, repoGit: decoyGit } = await createTempRepo();
    const decoy: ResolvedRepository[] = [{ id: 'api', path: decoyPath, root: decoyPath }];
    // The resolver answers the selection before and after locking, then points api elsewhere.
    let resolutions = 0;
    const service = new CoreAdhocWorktreeService({
      baseDir: fixture.baseDir,
      hiveDir: fixture.hiveDir,
      repositoryResolver: () => (++resolutions <= 2 ? fixture.repos : decoy),
    });

    const created = await service.create({ runId: 'resolved-once', repoIds: ['api'] });

    expect(await branchExists(fixture.apiGit, 'hive/adhoc/api/resolved-once')).toBe(true);
    expect(await branchExists(decoyGit, 'hive/adhoc/api/resolved-once')).toBe(false);
    const manifest = JSON.parse(await fs.readFile(path.join(created.workspacePath!, 'workspace.json'), 'utf-8'));
    expect(manifest.repos.api.repoPath).toBe(apiRepo!.path);
  });

  it("refuses an operation whose selected repository path moved to another Git common directory while it waited", async () => {
    const fixture = await createCompositeFixture();
    const { repoPath: originPath, repoGit: originGit } = await createTempRepo();
    const { repoGit: replacementGit } = await createTempRepo();
    const checkoutRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'hive-adhoc-linked-checkout-'));
    tempDirs.push(checkoutRoot);
    // The api repository is a linked checkout, so its lock is its origin's common directory.
    const linkedApiPath = path.join(checkoutRoot, 'api');
    await originGit.raw(['worktree', 'add', '-b', 'api-checkout', '--', linkedApiPath]);
    const repositories: ResolvedRepository[] = [
      { id: 'api', path: linkedApiPath, root: linkedApiPath },
      { id: 'origin', path: originPath, root: originPath },
    ];
    const config = { baseDir: fixture.baseDir, hiveDir: fixture.hiveDir, repositoryResolver: () => repositories };
    const service = new AdhocWorktreeService(config);
    const holder = await service.create({ runId: 'origin-holder', repoIds: ['origin'] });
    await fs.writeFile(path.join(holder.repos!.origin.path, 'origin.txt'), 'origin change\n', 'utf-8');
    await commitAdhocChanges(service, holder.runId, testCommitMessage('feat: origin change'));
    const originStall = await stallNextCommit(originPath);
    const holderMerge = service.merge(holder.runId, 'squash', mergeMessage, { historyIntent: 'rewrite-private' });

    const waiting = new CoreAdhocWorktreeService(config);
    const commonDirectory = (waiting as any).trustedGitCommonDirectory.bind(waiting);
    let lockScopeRead!: () => void;
    const firstLockScopeRead = new Promise<void>((resolve) => { lockScopeRead = resolve; });
    const commonDirectorySpy = spyOn(waiting as any, 'trustedGitCommonDirectory').mockImplementation(async (repositoryPath: unknown) => {
      const resolved = await commonDirectory(repositoryPath);
      lockScopeRead();
      return resolved;
    });

    let creation: Promise<unknown> | undefined;
    try {
      await originStall.held;
      creation = waiting.create({ runId: 'api-run', repoIds: ['api'] });
      creation.catch(() => {});
      await firstLockScopeRead;

      // Replace the checkout at the same path with one of an unrelated repository.
      await originGit.raw(['worktree', 'remove', '--', linkedApiPath]);
      await replacementGit.raw(['worktree', 'add', '-b', 'api-checkout', '--', linkedApiPath]);
    } finally {
      await originStall.release();
    }

    try {
      await expect(creation!).rejects.toThrow(/repository selection changed while waiting for operation locks/);
    } finally {
      commonDirectorySpy.mockRestore();
    }
    expect(await branchExists(replacementGit, 'hive/adhoc/api/api-run')).toBe(false);
    expect(await branchExists(originGit, 'hive/adhoc/api/api-run')).toBe(false);
    expect(await pathExists(path.join(fixture.hiveDir, '.worktrees', 'adhoc', 'api-run'))).toBe(false);
    expect(await holderMerge).toMatchObject({ success: true, merged: true });
  }, 30_000);
});

describe('AdhocWorktreeService targeted runs', () => {
  async function targetedFixture() {
    const fixture = await createFixture();
    const core = new CoreAdhocWorktreeService({ baseDir: fixture.repoPath, hiveDir: fixture.hiveDir });
    const checkouts = new RetainedCheckoutService({ baseDir: fixture.repoPath, hiveDir: fixture.hiveDir });
    const checkoutPath = (slug: string) => path.join(fixture.hiveDir, 'checkouts', 'root', slug);
    const commitIn = async (cwd: string, file: string): Promise<string> => {
      await fs.writeFile(path.join(cwd, file), `${file}\n`, 'utf-8');
      const git = simpleGit(cwd);
      await git.add([file]);
      await git.commit(testCommitMessage(`feat: add ${file}`));
      return (await git.revparse(['HEAD'])).trim();
    };
    return { ...fixture, core, checkouts, checkoutPath, commitIn };
  }

  it('integrates runs into two retained checkouts of one repository independently and leaves the root unchanged', async () => {
    const fx = await targetedFixture();
    const root = await readWorktreeTargetIdentity(fx.repoPath);
    await fx.checkouts.create({ id: 'root/alpha', branch: 'alpha', baseRef: 'main' });
    await fx.checkouts.create({ id: 'root/beta', branch: 'beta', baseRef: 'main' });

    for (const slug of ['alpha', 'beta']) {
      const created = await fx.core.create({ runId: `to-${slug}`, target: `root/${slug}` });
      expect(created).toMatchObject({ mode: 'adhoc-targeted', repoId: 'root', baseCommit: root.commit, targetBinding: { id: `root/${slug}`, path: fx.checkoutPath(slug), ref: `refs/heads/${slug}` } });
      // Hosts that predate targeted runs refuse the sidecar rather than misread it as a root run.
      await expect(readSingleWorkspaceMetadata(path.join(fx.hiveDir, '.worktrees', 'adhoc', `to-${slug}.json`))).rejects.toThrow('Invalid single workspace metadata');
      const sourceCommit = await fx.commitIn(created.path, `${slug}.txt`);
      const inspected = (await fx.core.inspect(`to-${slug}`))!;
      expect(inspected.targetBinding?.status).toBe('ok');
      expect(inspected.target).toEqual({ path: fx.checkoutPath(slug), ref: `refs/heads/${slug}`, commit: root.commit });
      const merged = await fx.core.merge(`to-${slug}`, 'squash', mergeMessage, { historyIntent: 'rewrite-private', sourceCommit, expectedTarget: inspected.target!, cleanup: 'worktree+branch' });
      expect(merged).toMatchObject({ success: true, merged: true, cleanup: { outcome: 'complete' } });
    }

    expect(await pathExists(path.join(fx.checkoutPath('alpha'), 'alpha.txt'))).toBe(true);
    expect(await pathExists(path.join(fx.checkoutPath('alpha'), 'beta.txt'))).toBe(false);
    expect(await pathExists(path.join(fx.checkoutPath('beta'), 'beta.txt'))).toBe(true);
    expect(await readWorktreeTargetIdentity(fx.repoPath)).toEqual(root);
  }, 30_000);

  it('refuses a target that switched branch even when the caller passes a freshly inspected identity', async () => {
    const fx = await targetedFixture();
    await fx.checkouts.create({ id: 'root/alpha', branch: 'alpha', baseRef: 'main' });
    const run = await fx.core.create({ runId: 'drift', target: 'root/alpha' });
    const sourceCommit = await fx.commitIn(run.path, 'drift.txt');
    await simpleGit(fx.checkoutPath('alpha')).raw(['switch', '-c', 'elsewhere']);

    const inspected = (await fx.core.inspect('drift'))!;
    expect(inspected.targetBinding).toMatchObject({ id: 'root/alpha', ref: 'refs/heads/alpha', status: 'ref_changed' });
    expect(inspected.target?.ref).toBe('refs/heads/elsewhere');
    const refused = await fx.core.merge('drift', 'squash', mergeMessage, { historyIntent: 'rewrite-private', sourceCommit, expectedTarget: inspected.target! });
    expect(refused).toMatchObject({ success: false, reasonCode: 'TARGET_MISMATCH', mutation: 'none' });
    // A root-shaped expectation cannot redirect the run either.
    const rootRedirect = await fx.core.merge('drift', 'squash', mergeMessage, { historyIntent: 'rewrite-private', sourceCommit, expectedTarget: await readWorktreeTargetIdentity(fx.repoPath) });
    expect(rootRedirect).toMatchObject({ success: false, reasonCode: 'TARGET_MISMATCH' });

    await simpleGit(fx.checkoutPath('alpha')).raw(['switch', 'alpha']);
    const restored = (await fx.core.inspect('drift'))!;
    expect(restored.targetBinding?.status).toBe('ok');
    // A sidecar its create never confirmed is shown by inspection and never integrated.
    const sidecarPath = `${run.path}.json`;
    const sidecar = await fs.readFile(sidecarPath, 'utf-8');
    await fs.writeFile(sidecarPath, JSON.stringify({ ...JSON.parse(sidecar), createUnconfirmed: true }));
    expect((await fx.core.inspect('drift'))?.createUnconfirmed).toBe(true);
    const unconfirmed = await fx.core.merge('drift', 'squash', mergeMessage, { historyIntent: 'rewrite-private', sourceCommit, expectedTarget: restored.target! });
    expect(unconfirmed).toMatchObject({ success: false, merged: false, reasonCode: 'CREATE_UNCONFIRMED', mutation: 'none', action: 'manual_recovery' });
    expect(unconfirmed.error).toMatch(/is not integrated.*hive_adhoc_worktree_cleanup/);
    expect(await readWorktreeTargetIdentity(fx.checkoutPath('alpha'))).toEqual(restored.target);
    await fs.writeFile(sidecarPath, sidecar);
    expect(await fx.core.merge('drift', 'squash', mergeMessage, { historyIntent: 'rewrite-private', sourceCommit, expectedTarget: restored.target! })).toMatchObject({ success: true, merged: true });
  });

  it('starts at an explicit retained source commit and leaves the retained source branch untouched', async () => {
    const fx = await targetedFixture();
    await fx.checkouts.create({ id: 'root/feature', branch: 'feature', baseRef: 'main' });
    await fx.checkouts.create({ id: 'root/release', branch: 'release', baseRef: 'main' });
    await fx.commitIn(fx.checkoutPath('release'), 'release-only.txt');
    const featureTip = await fx.commitIn(fx.checkoutPath('feature'), 'feature.txt');
    const featureBefore = await readWorktreeTargetIdentity(fx.checkoutPath('feature'));

    // The source pin need not descend from the target.
    const run = await fx.core.create({ runId: 'promote', target: 'root/release', baseRef: featureTip });
    expect(run).toMatchObject({ baseCommit: featureTip, commit: featureTip });
    const inspected = (await fx.core.inspect('promote'))!;
    const merged = await fx.core.merge('promote', 'merge', mergeMessage, { historyIntent: 'preserve-source', sourceCommit: featureTip, expectedTarget: inspected.target!, cleanup: 'worktree+branch' });
    expect(merged).toMatchObject({ success: true, merged: true, cleanup: { outcome: 'complete' } });
    expect(gitIsAncestor(fx.repoPath, featureTip, 'release')).toBe(true);
    expect(await readWorktreeTargetIdentity(fx.checkoutPath('feature'))).toEqual(featureBefore);
    expect((await simpleGit(fx.checkoutPath('feature')).raw(['status', '--porcelain'])).trim()).toBe('');

    await expect(fx.core.create({ runId: 'bad-base', target: 'root/release', baseRef: '--output=x' })).rejects.toThrow('Invalid baseRef');
    await expect(fx.core.create({ runId: 'no-target', baseRef: featureTip })).rejects.toThrow('baseRef applies only to a targeted run');
    await expect(fx.core.create({ runId: 'wrong-repo', target: 'root/release', repoIds: ['api'] })).rejects.toThrow('repoIds must be omitted or exactly [root]');
  }, 30_000);

  it('cleans up a targeted run against its bound target, not the branch the root has checked out', async () => {
    const fx = await targetedFixture();
    await fx.checkouts.create({ id: 'root/alpha', branch: 'alpha', baseRef: 'main' });
    const integrated = await fx.core.create({ runId: 'integrated', target: 'root/alpha' });
    const sourceCommit = await fx.commitIn(integrated.path, 'kept.txt');
    const inspected = (await fx.core.inspect('integrated'))!;
    expect(await fx.core.merge('integrated', 'merge', mergeMessage, { historyIntent: 'preserve-source', sourceCommit, expectedTarget: inspected.target! })).toMatchObject({ success: true, merged: true });
    // The root branch never received the commit; the bound target did, so the branch may go.
    expect(gitIsAncestor(fx.repoPath, sourceCommit, 'main')).toBe(false);
    expect((await fx.core.cleanup('integrated', true)).cleanup).toMatchObject({ outcome: 'complete', branchDeletion: { status: 'succeeded' } });

    const pending = await fx.core.create({ runId: 'pending', target: 'root/alpha' });
    expect(pending.branch).toBe('hive-targeted/adhoc/pending');
    const unmerged = await fx.commitIn(pending.path, 'unmerged.txt');
    await fx.repoGit.raw(['merge', '--ff-only', 'hive-targeted/adhoc/pending']);
    // Containment in the root's branch is not containment in the bound target, however often cleanup is repeated:
    // the binding survives the removed worktree while the branch remains.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const kept = await fx.core.cleanup('pending', true);
      expect(kept.cleanup.branchDeletion).toMatchObject({ status: 'failed' });
      expect(kept.cleanup.branchDeletion.error).toContain('not in its bound target root/alpha');
      expect(await branchExists(fx.repoGit, 'hive-targeted/adhoc/pending')).toBe(true);
      expect(await pathExists(path.join(fx.hiveDir, '.worktrees', 'adhoc', 'pending.json'))).toBe(true);
    }
    expect(await fx.core.get('pending')).toBeNull();
    expect((await fx.core.cleanup('pending', true, { discard: true })).cleanup).toMatchObject({ outcome: 'complete', branchDeletion: { status: 'succeeded' } });
    expect(await pathExists(path.join(fx.hiveDir, '.worktrees', 'adhoc', 'pending.json'))).toBe(false);
    expect(gitIsAncestor(fx.repoPath, unmerged, 'main')).toBe(true);
  }, 30_000);

  it('keeps the binding of a creation Git interrupted, through recovery and repeated cleanup', async () => {
    const fx = await targetedFixture();
    await fx.checkouts.create({ id: 'root/alpha', branch: 'alpha', baseRef: 'main' });
    const hooks = await fs.mkdtemp(path.join(os.tmpdir(), 'hive-targeted-hooks-'));
    tempDirs.push(hooks);
    await fs.writeFile(path.join(hooks, 'post-checkout'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    await fx.repoGit.raw(['config', 'core.hooksPath', hooks]);
    const sidecar = path.join(fx.hiveDir, '.worktrees', 'adhoc', 'hooked.json');

    await expect(fx.core.create({ runId: 'hooked', target: 'root/alpha' })).rejects.toThrow(/Git left a worktree or branch, so its metadata .* is kept/);
    await fx.repoGit.raw(['config', '--unset', 'core.hooksPath']);
    expect(JSON.parse(await fs.readFile(sidecar, 'utf-8'))).toMatchObject({ mode: 'adhoc-targeted', branch: 'hive-targeted/adhoc/hooked', target: { id: 'root/alpha' } });
    expect(await branchExists(fx.repoGit, 'hive-targeted/adhoc/hooked')).toBe(true);
    await expect(fx.core.cleanup('hooked', true)).rejects.toThrow(/interrupted/i);

    const recovery = new WorktreeOperationRecoveryService({ baseDir: fx.repoPath, hiveDir: fx.hiveDir });
    const [pending] = await recovery.list();
    expect(pending).toMatchObject({ marker: { kind: 'create', subject: { type: 'adhoc', runId: 'hooked' } }, recovery: { available: true } });
    await recovery.recover({ operationId: pending!.operationId, markerDigest: pending!.markerDigest, observedStateDigest: pending!.observedStateDigest, mutatorsStopped: true });

    // The interrupted placement is a targeted run, never a legacy one.
    expect(await fx.core.get('hooked')).toMatchObject({ mode: 'adhoc-targeted', targetBinding: { id: 'root/alpha' } });
    expect((await fx.core.cleanup('hooked', true)).cleanup).toMatchObject({ outcome: 'complete', branchDeletion: { status: 'succeeded' } });
    expect(await pathExists(sidecar)).toBe(false);
    expect((await fx.core.cleanup('hooked', true)).cleanup).toMatchObject({ worktreeRemoval: { status: 'already_absent' } });
    expect(await branchExists(fx.repoGit, 'hive-targeted/adhoc/hooked')).toBe(false);
  });

  it('refuses a targeted branch whose sidecar is missing or malformed instead of treating it as a legacy run', async () => {
    const fx = await targetedFixture();
    await fx.checkouts.create({ id: 'root/alpha', branch: 'alpha', baseRef: 'main' });
    const run = await fx.core.create({ runId: 'lost', target: 'root/alpha' });
    const sourceCommit = await fx.commitIn(run.path, 'lost.txt');
    // The root's branch contains the source; the bound target does not.
    await fx.repoGit.raw(['merge', '--ff-only', 'hive-targeted/adhoc/lost']);
    const sidecar = path.join(fx.hiveDir, '.worktrees', 'adhoc', 'lost.json');
    const binding = await fs.readFile(sidecar, 'utf-8');
    const expectedTarget = await readWorktreeTargetIdentity(fx.repoPath);

    for (const damage of [() => fs.rm(sidecar), () => fs.writeFile(sidecar, '{')]) {
      await damage();
      const missing = /its metadata .* is missing|Invalid JSON in workspace metadata/;
      await expect(fx.core.get('lost')).rejects.toThrow(missing);
      await expect(fx.core.inspect('lost')).rejects.toThrow(missing);
      await expect(fx.core.cleanup('lost', true)).rejects.toThrow(missing);
      await expect(fx.core.merge('lost', 'merge', mergeMessage, { historyIntent: 'preserve-source', sourceCommit, expectedTarget })).rejects.toThrow(missing);
      expect(await branchExists(fx.repoGit, 'hive-targeted/adhoc/lost')).toBe(true);
      expect(await pathExists(run.path)).toBe(true);
    }

    await fs.writeFile(sidecar, binding);
    expect(await fx.core.get('lost')).toMatchObject({ mode: 'adhoc-targeted', commit: sourceCommit });

    // A legacy run that never had a sidecar keeps working without one.
    const legacy = await fx.core.create({ runId: 'plain' });
    await fs.rm(path.join(fx.hiveDir, '.worktrees', 'adhoc', 'plain.json'), { force: true });
    expect(await fx.core.get('plain')).toMatchObject({ mode: 'adhoc-single', branch: 'hive/adhoc/plain', path: legacy.path });
    expect((await fx.core.cleanup('plain', true)).cleanup).toMatchObject({ outcome: 'complete' });
  });

  it('reuses a targeted run only for the same starting intent', async () => {
    const fx = await targetedFixture();
    await fx.checkouts.create({ id: 'root/alpha', branch: 'alpha', baseRef: 'main' });
    await fx.checkouts.create({ id: 'root/feature', branch: 'feature', baseRef: 'main' });
    const featureTip = await fx.commitIn(fx.checkoutPath('feature'), 'feature.txt');

    const atHead = await fx.core.create({ runId: 'at-head', target: 'root/alpha' });
    expect(await fx.core.create({ runId: 'at-head', target: 'root/alpha' })).toEqual(atHead);
    await expect(fx.core.create({ runId: 'at-head', target: 'root/alpha', baseRef: featureTip }))
      .rejects.toThrow(`started at its target's HEAD, ${atHead.baseCommit}; baseRef "${featureTip}" now resolves to ${featureTip}`);

    const pinned = await fx.core.create({ runId: 'pinned', target: 'root/alpha', baseRef: 'feature' });
    expect(pinned.baseCommit).toBe(featureTip);
    expect(await fx.core.create({ runId: 'pinned', target: 'root/alpha', baseRef: featureTip })).toEqual(pinned);
    await expect(fx.core.create({ runId: 'pinned', target: 'root/alpha' })).rejects.toThrow('a request without baseRef starts at the target\'s HEAD');
    // The named branch moved since the run was created.
    const moved = await fx.commitIn(fx.checkoutPath('feature'), 'later.txt');
    await expect(fx.core.create({ runId: 'pinned', target: 'root/alpha', baseRef: 'feature' }))
      .rejects.toThrow(`started at baseRef "feature", ${featureTip}; baseRef "feature" now resolves to ${moved}`);
    // A run switched off its branch is not reused either.
    await simpleGit(pinned.path).raw(['switch', '-c', 'elsewhere']);
    await expect(fx.core.create({ runId: 'pinned', target: 'root/alpha', baseRef: featureTip })).rejects.toThrow('current branch does not match');
  });

  it('refuses to reinterpret a retained targeted run as an untargeted one, in a root or a manifest project', async () => {
    const root = await targetedFixture();
    await root.checkouts.create({ id: 'root/alpha', branch: 'alpha', baseRef: 'main' });
    const composite = await createCompositeFixture();
    await new RetainedCheckoutService({ baseDir: composite.baseDir, hiveDir: composite.hiveDir, repositoryResolver: () => composite.repos })
      .create({ id: 'api/release', branch: 'release', baseRef: 'main' });
    const cases = [
      { hiveDir: root.hiveDir, service: root.core, git: root.repoGit, target: 'root/alpha', untargeted: {} },
      { hiveDir: composite.hiveDir, service: composite.service, git: composite.apiGit, target: 'api/release', untargeted: { repoIds: ['api', 'web'] } },
    ];
    for (const { hiveDir, service, git, target, untargeted } of cases) {
      const run = await service.create({ runId: 'kept', target });
      await root.commitIn(run.path, 'kept.txt');
      // Worktree-only cleanup keeps the unmerged branch and with it the binding.
      expect((await service.cleanup('kept', false)).cleanup).toMatchObject({ worktreeRemoval: { status: 'succeeded' } });
      const sidecar = path.join(hiveDir, '.worktrees', 'adhoc', 'kept.json');
      const binding = await fs.readFile(sidecar);
      const tip = (await git.revparse(['refs/heads/hive-targeted/adhoc/kept'])).trim();

      await expect(service.create({ runId: 'kept', ...untargeted })).rejects.toThrow(`Ad-hoc run kept is bound to retained checkout ${target}`);
      expect(await fs.readFile(sidecar)).toEqual(binding);
      expect((await git.revparse(['refs/heads/hive-targeted/adhoc/kept'])).trim()).toBe(tip);
      expect(await pathExists(run.path)).toBe(false);
      expect((await git.raw(['branch', '--list', 'hive/adhoc/*'])).trim()).toBe('');
      expect(await service.get('kept')).toBeNull();
    }
  }, 30_000);

  it('keeps an existing composite run working beside a matching targeted branch name in a repository it does not own', async () => {
    const fx = await createCompositeFixture();
    const created = await fx.service.create({ runId: 'legacy-run', repoIds: ['api'] });
    // A branch that predates targeted runs in a repository the run never selected.
    await fx.webGit.raw(['branch', 'hive-targeted/adhoc/legacy-run']);
    const unrelatedTip = (await fx.webGit.revparse(['refs/heads/hive-targeted/adhoc/legacy-run'])).trim();
    const apiTarget = await readWorktreeTargetIdentity(fx.repos[0]!.path);

    expect(await fx.service.get('legacy-run')).toMatchObject({ mode: 'adhoc-composite', repos: { api: { commit: created.repos!.api.commit } } });
    expect(await fx.service.inspect('legacy-run')).toMatchObject({ mode: 'adhoc-composite', repos: { api: { target: apiTarget } } });
    expect(await fx.service.create({ runId: 'legacy-run', repoIds: ['api'] })).toMatchObject({ mode: 'adhoc-composite' });
    expect((await fx.service.cleanup('legacy-run', true)).cleanup).toMatchObject({ outcome: 'complete' });
    expect((await fx.webGit.revparse(['refs/heads/hive-targeted/adhoc/legacy-run'])).trim()).toBe(unrelatedTip);
    expect(await readWorktreeTargetIdentity(fx.repos[0]!.path)).toEqual(apiTarget);
  });

  it('keeps a sidecarless root run working after the project declares the root and another repository holding a matching targeted branch', async () => {
    const fx = await targetedFixture();
    const old = await fx.core.create({ runId: 'old-run' });
    // A run created before single sidecars existed.
    await fs.rm(path.join(fx.hiveDir, '.worktrees', 'adhoc', 'old-run.json'));
    const sourceCommit = await fx.commitIn(old.path, 'old.txt');
    const { repoPath: libPath, repoGit: libGit } = await createTempRepo();
    await libGit.raw(['branch', 'hive-targeted/adhoc/old-run']);
    const unrelatedTip = (await libGit.revparse(['refs/heads/hive-targeted/adhoc/old-run'])).trim();
    const repositories = [{ id: 'app', path: fx.repoPath, root: fx.repoPath }, { id: 'lib', path: libPath, root: libPath }];
    const service = new CoreAdhocWorktreeService({ baseDir: fx.repoPath, hiveDir: fx.hiveDir, repositoryResolver: () => repositories });

    expect(await service.get('old-run')).toMatchObject({ mode: 'adhoc-single', branch: 'hive/adhoc/old-run', path: old.path, commit: sourceCommit });
    const inspected = (await service.inspect('old-run'))!;
    expect(await service.merge('old-run', 'merge', mergeMessage, { historyIntent: 'preserve-source', sourceCommit, expectedTarget: inspected.target!, cleanup: 'worktree+branch' }))
      .toMatchObject({ success: true, merged: true, cleanup: { outcome: 'complete' } });
    expect(gitIsAncestor(fx.repoPath, sourceCommit, 'main')).toBe(true);
    expect((await libGit.revparse(['refs/heads/hive-targeted/adhoc/old-run'])).trim()).toBe(unrelatedTip);
    // Without a worker of its own at the placement, the run ID still meets that branch as a lost binding.
    await expect(service.create({ runId: 'old-run', repoIds: ['app'] })).rejects.toThrow(/exists in repository lib, but its metadata .* is missing/);
  });

  it('stays out of task listing and cleanup, also beside the task worktrees of a feature named adhoc', async () => {
    const fx = await targetedFixture();
    await fx.checkouts.create({ id: 'root/alpha', branch: 'alpha', baseRef: 'main' });
    const run = await fx.core.create({ runId: 'beside-tasks', target: 'root/alpha' });
    const plain = await fx.core.create({ runId: 'plain-run' });
    // A run created before single sidecars existed, with no task record of that name.
    const sidecarlessRun = await fx.core.create({ runId: 'old-run' });
    await fs.rm(path.join(fx.hiveDir, '.worktrees', 'adhoc', 'old-run.json'));
    const tasks = new WorktreeService({ baseDir: fx.repoPath, hiveDir: fx.hiveDir });
    expect(await tasks.list()).toEqual({ worktrees: [], errors: [] });
    expect((await tasks.cleanup()).removed).toEqual([]);

    // Task worktrees of a feature whose logical name is adhoc share the runs' directory.
    const writeTaskStatus = async (task: string, status: object) => {
      const taskPath = path.join(fx.hiveDir, 'features', 'adhoc', 'tasks', task);
      await fs.mkdir(taskPath, { recursive: true });
      await fs.writeFile(path.join(taskPath, 'status.json'), JSON.stringify({ origin: 'plan', ...status }));
    };
    await writeTaskStatus('01-recorded', { status: 'pending' });
    await writeTaskStatus('02-old-task', { status: 'pending' });
    const recorded = await tasks.create('adhoc', '01-recorded');
    const oldTask = await tasks.create('adhoc', '02-old-task');
    // A task worktree from before single sidecars: those releases recorded its base commit in the task status.
    await fs.rm(path.join(fx.hiveDir, '.worktrees', 'adhoc', '02-old-task.json'));
    await writeTaskStatus('02-old-task', { status: 'in_progress', baseCommit: oldTask.commit });
    // A task worktree from before single sidecars whose status records no base commit. A sidecarless run named 03-ship
    // beside this task record would leave exactly these bytes (path, branch, registration), so nothing on disk says which
    // owns it.
    await writeTaskStatus('03-ship', { status: 'pending' });
    const unbasedTask = await tasks.create('adhoc', '03-ship');
    const unbasedSidecar = path.join(fx.hiveDir, '.worktrees', 'adhoc', '03-ship.json');
    await fs.rm(unbasedSidecar);
    await writeTaskStatus('03-ship', { status: 'in_progress' });
    const unbasedStatusPath = path.join(fx.hiveDir, 'features', 'adhoc', 'tasks', '03-ship', 'status.json');
    const unbasedStatus = await fs.readFile(unbasedStatusPath, 'utf8');
    const ambiguous = { path: unbasedTask.path, reason: expect.stringContaining('could be ad-hoc run 03-ship or the worktree of task adhoc/03-ship') };
    // A sidecarless run whose ID reads as a candidate of the based task 02-old-task. Its path and branch
    // (hive/adhoc/02-old-task--blue) differ from that candidate's (hive/adhoc/02-old-task-blue), so the task's base
    // commit says nothing about it.
    const candidateShapedRun = await fx.core.create({ runId: '02-old-task--blue' });
    await fs.rm(path.join(fx.hiveDir, '.worktrees', 'adhoc', '02-old-task--blue.json'));
    const candidateShaped = { path: candidateShapedRun.path, reason: expect.stringContaining('could be ad-hoc run 02-old-task--blue or the worktree of task adhoc/02-old-task (candidate blue)') };
    // A task candidate whose sidecar names it stays the task's.
    const recordedCandidate = await tasks.create('adhoc', '01-recorded', undefined, 'green');

    // Listings, which nobody pointed at the entry, report its owner as unknown and leave it alone. A listing follows the
    // filesystem's directory order, which differs between hosts, so compare its entries in path order.
    const byPath = (left: { path: string }, right: { path: string }) => left.path.localeCompare(right.path);
    for (const selector of [undefined, 'adhoc']) {
      const listed = await tasks.list(selector);
      expect([...listed.errors].sort(byPath)).toEqual([candidateShaped, ambiguous]);
      expect([...listed.worktrees].sort(byPath).map((worktree) => [worktree.feature, worktree.step, worktree.path])).toEqual([
        ['adhoc', '01-recorded', recorded.path],
        ['adhoc', '01-recorded', recordedCandidate.path],
        ['adhoc', '02-old-task', oldTask.path],
      ]);
      expect((await tasks.cleanup(selector)).removed).toEqual([]);
    }
    // A call that names the task keeps its legacy behavior: Git registration and branch guards, then the placement.
    const legacy = { path: unbasedTask.path, branch: 'hive/adhoc/03-ship', commit: unbasedTask.commit, feature: 'adhoc', step: '03-ship', mode: 'legacy' as const };
    expect(await tasks.get('adhoc', '03-ship')).toEqual(legacy);
    expect(await tasks.inspect('adhoc', '03-ship')).toMatchObject(legacy);
    expect(await tasks.create('adhoc', '03-ship')).toEqual(legacy);
    expect(await fs.readFile(unbasedStatusPath, 'utf8')).toBe(unbasedStatus);
    expect(await pathExists(unbasedSidecar)).toBe(false);
    // Metadata that names a run still refuses a call naming a task.
    const declaredRun = tasks.get('adhoc', 'plain-run');
    await expect(declaredRun).rejects.toBeInstanceOf(WorktreeLinkageError);
    await expect(declaredRun).rejects.toThrow(`${plain.path} is an ad-hoc run, not a worktree of task adhoc/plain-run`);
    for (const [runId, created] of [['beside-tasks', run], ['plain-run', plain], ['old-run', sidecarlessRun], ['02-old-task--blue', candidateShapedRun]] as const) {
      expect(await fx.core.get(runId)).toMatchObject({ path: created.path });
    }
    const { workers, errors } = await new CheckoutInspector({ baseDir: fx.repoPath, hiveDir: fx.hiveDir }).listWorkers();
    expect(workers.map(({ kind, feature, task, candidate, runId }) => ({ kind, feature, task, candidate, runId }))).toEqual([
      { kind: 'task', feature: 'adhoc', task: '01-recorded', candidate: undefined, runId: undefined },
      { kind: 'task', feature: 'adhoc', task: '01-recorded', candidate: 'green', runId: undefined },
      { kind: 'task', feature: 'adhoc', task: '02-old-task', candidate: undefined, runId: undefined },
      { kind: 'adhoc', feature: undefined, task: undefined, candidate: undefined, runId: 'beside-tasks' },
      { kind: 'adhoc', feature: undefined, task: undefined, candidate: undefined, runId: 'old-run' },
      { kind: 'adhoc', feature: undefined, task: undefined, candidate: undefined, runId: 'plain-run' },
    ]);
    expect(workers.every((worker) => worker.error === undefined)).toBe(true);
    expect(errors).toEqual([candidateShaped, ambiguous]);
  }, 30_000);

  it('refuses to clean up a task worker of a feature named adhoc or a run switched off its branch, also once the checkout is gone', async () => {
    const fx = await targetedFixture();
    const tasks = new WorktreeService({ baseDir: fx.repoPath, hiveDir: fx.hiveDir });
    const group = path.join(fx.hiveDir, '.worktrees', 'adhoc');
    const writeTaskStatus = async (task: string, status: object) => {
      const taskPath = path.join(fx.hiveDir, 'features', 'adhoc', 'tasks', task);
      await fs.mkdir(taskPath, { recursive: true });
      await fs.writeFile(path.join(taskPath, 'status.json'), JSON.stringify({ origin: 'plan', ...status }));
    };

    // A task worker whose sidecar names its task: ad-hoc cleanup of the same name leaves it, with or without its checkout.
    await writeTaskStatus('01-recorded', { status: 'in_progress' });
    const recorded = await tasks.create('adhoc', '01-recorded');
    const recordedSidecar = await fs.readFile(path.join(group, '01-recorded.json'), 'utf8');
    for (const removeCheckout of [false, true]) {
      if (removeCheckout) await fx.repoGit.raw(['worktree', 'remove', recorded.path]);
      const refused = fx.core.cleanup('01-recorded', true);
      await expect(refused).rejects.toBeInstanceOf(WorktreeLinkageError);
      await expect(refused).rejects.toThrow('does not match the requested ad-hoc worktree');
      expect(await pathExists(recorded.path)).toBe(!removeCheckout);
      expect(await branchExists(fx.repoGit, recorded.branch)).toBe(true);
      expect(await fs.readFile(path.join(group, '01-recorded.json'), 'utf8')).toBe(recordedSidecar);
    }

    // A sidecarless task worker whose status records its base commit is the task's.
    await writeTaskStatus('02-old-task', { status: 'pending' });
    const oldTask = await tasks.create('adhoc', '02-old-task');
    await fs.rm(path.join(group, '02-old-task.json'));
    await writeTaskStatus('02-old-task', { status: 'in_progress', baseCommit: oldTask.commit });
    await expect(fx.core.cleanup('02-old-task', true)).rejects.toThrow(`${oldTask.path} is the worktree of task adhoc/02-old-task, not an ad-hoc run`);
    expect(await pathExists(oldTask.path)).toBe(true);
    expect(await branchExists(fx.repoGit, oldTask.branch)).toBe(true);

    // A sidecarless run whose owner no record settles stays removable by the call that names it.
    const legacyRun = await fx.core.create({ runId: '02-old-task--blue' });
    await fs.rm(path.join(group, '02-old-task--blue.json'));
    expect((await fx.core.cleanup('02-old-task--blue', true)).cleanup).toMatchObject({ outcome: 'complete' });
    expect(await pathExists(legacyRun.path)).toBe(false);
    expect(await branchExists(fx.repoGit, legacyRun.branch)).toBe(false);

    // A confirmed run whose checkout was switched to another branch is refused before anything is removed.
    const switched = await fx.core.create({ runId: 'off-branch' });
    await simpleGit(switched.path).raw(['switch', '-c', 'fixture-other']);
    const offBranch = await fx.core.cleanup('off-branch', true);
    expect(offBranch).toMatchObject({ reasonCode: 'CLEANUP_FAILED', worktreeRemoved: false, branchDeleted: false });
    expect(offBranch.cleanup.failures).toEqual([expect.objectContaining({ step: 'preflight', cause: expect.stringContaining('is on refs/heads/fixture-other, not hive/adhoc/off-branch') })]);
    expect(await pathExists(switched.path)).toBe(true);
    expect(await pathExists(path.join(group, 'off-branch.json'))).toBe(true);
    expect(await branchExists(fx.repoGit, switched.branch)).toBe(true);
    expect(await branchExists(fx.repoGit, 'fixture-other')).toBe(true);
  }, 30_000);

  it('creates and cleans up runs whose IDs differ only by a doubled hyphen, since their branches differ', async () => {
    const fx = await targetedFixture();
    const plain = await fx.core.create({ runId: 'foo-bar' });
    const dashed = await fx.core.create({ runId: 'foo--bar' });
    expect([plain.branch, dashed.branch]).toEqual(['hive/adhoc/foo-bar', 'hive/adhoc/foo--bar']);
    for (const runId of ['foo-bar', 'foo--bar']) expect((await fx.core.cleanup(runId, true)).cleanup).toMatchObject({ outcome: 'complete' });
    for (const created of [plain, dashed]) {
      expect(await pathExists(created.path)).toBe(false);
      expect(await branchExists(fx.repoGit, created.branch)).toBe(false);
    }
  });

  it('refuses to delete a branch that a record at another placement of the group names, from either service', async () => {
    const fx = await targetedFixture();
    const tasks = new WorktreeService({ baseDir: fx.repoPath, hiveDir: fx.hiveDir });
    const group = path.join(fx.hiveDir, '.worktrees', 'adhoc');
    const writeTaskStatus = async (task: string) => {
      const taskPath = path.join(fx.hiveDir, 'features', 'adhoc', 'tasks', task);
      await fs.mkdir(taskPath, { recursive: true });
      await fs.writeFile(path.join(taskPath, 'status.json'), JSON.stringify({ origin: 'plan', status: 'in_progress' }));
    };
    const kept = async (created: { path: string; branch: string }) => ({
      record: await fs.readFile(`${created.path}.json`, 'utf8'),
      tip: (await fx.repoGit.revparse([created.branch])).trim(),
    });

    // Candidate b of task adhoc/01-a, kept by a worktree-only cleanup, uses branch hive/adhoc/01-a-b, which is also
    // the branch run 01-a-b would use. Run 01-a-b has no record of its own.
    await writeTaskStatus('01-a');
    const candidate = await tasks.create('adhoc', '01-a', undefined, 'b');
    await fx.commitIn(candidate.path, 'candidate.txt');
    expect((await tasks.remove('adhoc', '01-a', false, {}, 'b')).cleanup.outcome).toBe('complete');
    const candidateKept = await kept(candidate);
    await expect(fx.core.cleanup('01-a-b', true, { discard: true })).rejects.toThrow(`${candidate.path}.json records a worker on branch ${candidate.branch}`);
    // Create refuses an existing branch without its checkout and never reattaches it.
    await expect(fx.core.create({ runId: '01-a-b' })).rejects.toThrow(`Branch collision: ${candidate.branch} already exists`);
    expect(await fs.readFile(`${candidate.path}.json`, 'utf8')).toBe(candidateKept.record);
    expect((await fx.repoGit.revparse([candidate.branch])).trim()).toBe(candidateKept.tip);
    expect(await pathExists(path.join(group, '01-a-b'))).toBe(false);
    expect(await pathExists(path.join(group, '01-a-b.json'))).toBe(false);

    // A run made from a linked checkout of the same repository records another repository path, and is refused too.
    const linkedParent = await fs.mkdtemp(path.join(os.tmpdir(), 'hive-adhoc-linked-'));
    tempDirs.push(linkedParent);
    const linkedPath = path.join(linkedParent, 'linked');
    await fx.repoGit.raw(['worktree', 'add', '--detach', linkedPath]);
    const linked = new CoreAdhocWorktreeService({ baseDir: linkedPath, hiveDir: fx.hiveDir });
    await expect(linked.cleanup('01-a-b', true, { discard: true })).rejects.toThrow(`${candidate.path}.json records a worker on branch ${candidate.branch}`);
    expect((await fx.repoGit.revparse([candidate.branch])).trim()).toBe(candidateKept.tip);

    // Once the kept record's branch is gone, a create would make a new branch that record still names; it is refused
    // and makes nothing.
    await fx.repoGit.raw(['branch', '-D', candidate.branch]);
    await expect(fx.core.create({ runId: '01-a-b' })).rejects.toThrow(`${candidate.path}.json records a worker on branch ${candidate.branch}`);
    expect(await fs.readFile(`${candidate.path}.json`, 'utf8')).toBe(candidateKept.record);
    expect(await branchExists(fx.repoGit, candidate.branch)).toBe(false);
    expect([await pathExists(path.join(group, '01-a-b')), await pathExists(path.join(group, '01-a-b.json'))]).toEqual([false, false]);

    // The symmetric task call: run 02-c-d is kept, and candidate d of task adhoc/02-c, which has no record, would delete its branch.
    const run = await fx.core.create({ runId: '02-c-d' });
    await fx.commitIn(run.path, 'run.txt');
    expect((await fx.core.cleanup('02-c-d')).cleanup.outcome).toBe('complete');
    const runKept = await kept(run);
    await writeTaskStatus('02-c');
    await expect(tasks.remove('adhoc', '02-c', true, { discard: true }, 'd')).rejects.toThrow(`${run.path}.json records a worker on branch ${run.branch}`);
    expect(await fs.readFile(`${run.path}.json`, 'utf8')).toBe(runKept.record);
    expect((await fx.repoGit.revparse([run.branch])).trim()).toBe(runKept.tip);
    const markers = path.join(fx.hiveDir, '.locks', 'operations');
    expect(await pathExists(markers) ? await fs.readdir(markers) : []).toEqual([]);
  }, 30_000);

  it('refuses a branch a targeted sidecar of the group names, or whose targeted record it cannot read', async () => {
    const fx = await targetedFixture();
    const group = path.join(fx.hiveDir, '.worktrees', 'adhoc');
    // A sidecarless run whose owner no record settles, so its cleanup must decide the branch from the group's records.
    const run = await fx.core.create({ runId: 'claimless' });
    await fs.rm(`${run.path}.json`);
    const sidecar = path.join(group, 'other.json');
    const targeted = (branch: string) => JSON.stringify({
      schemaVersion: 1, mode: 'targeted', feature: 'adhoc', task: 'other', repoId: 'root', worktreePath: path.join(group, 'other'),
      repositoryPath: fx.repoPath, branch, baseCommit: run.commit, target: { id: 'root/x', path: path.join(fx.hiveDir, 'checkouts', 'root', 'x'), ref: 'refs/heads/x' },
      createdAt: new Date(0).toISOString(),
    });
    for (const [record, refusal] of [
      [JSON.stringify({ schemaVersion: 1, mode: 'targeted' }), `${sidecar} cannot be read`],
      [targeted(run.branch), `${sidecar} records a worker on branch ${run.branch}`],
    ] as const) {
      await fs.writeFile(sidecar, record);
      await expect(fx.core.cleanup('claimless', true, { discard: true })).rejects.toThrow(refusal);
      expect(await pathExists(run.path)).toBe(true);
      expect(await branchExists(fx.repoGit, run.branch)).toBe(true);
    }
    // A readable targeted record of another branch claims nothing.
    await fs.writeFile(sidecar, targeted('hive-targeted/task/adhoc/other'));
    expect((await fx.core.cleanup('claimless', true, { discard: true })).cleanup.outcome).toBe('complete');
    expect(await branchExists(fx.repoGit, run.branch)).toBe(false);
  });

  it('refuses at preflight to integrate a run without a record that sits on a branch another record of the group names', async () => {
    const fx = await targetedFixture();
    const tasks = new WorktreeService({ baseDir: fx.repoPath, hiveDir: fx.hiveDir });
    const group = path.join(fx.hiveDir, '.worktrees', 'adhoc');
    const taskPath = path.join(fx.hiveDir, 'features', 'adhoc', 'tasks', '03-e');
    await fs.mkdir(taskPath, { recursive: true });
    await fs.writeFile(path.join(taskPath, 'status.json'), JSON.stringify({ origin: 'plan', status: 'in_progress' }));
    // Candidate f of task adhoc/03-e is kept with its branch hive/adhoc/03-e-f; another Git client then attaches that
    // branch at run 03-e-f's placement, which has no record.
    const candidate = await tasks.create('adhoc', '03-e', undefined, 'f');
    const tip = await fx.commitIn(candidate.path, 'candidate.txt');
    expect((await tasks.remove('adhoc', '03-e', false, {}, 'f')).cleanup.outcome).toBe('complete');
    const record = await fs.readFile(`${candidate.path}.json`, 'utf8');
    await fx.repoGit.raw(['worktree', 'add', path.join(group, '03-e-f'), candidate.branch]);
    const target = await readWorktreeTargetIdentity(fx.repoPath);

    const result = await fx.core.merge('03-e-f', 'merge', mergeMessage, { historyIntent: 'preserve-source', sourceCommit: tip, expectedTarget: target, cleanup: 'worktree+branch' });
    expect(result).toMatchObject({ success: false, merged: false, reasonCode: 'WORKTREE_LINKAGE_INVALID', mutation: 'none' });
    expect(result.error).toContain(`${candidate.path}.json records a worker on branch ${candidate.branch}`);
    expect(await readWorktreeTargetIdentity(fx.repoPath)).toEqual(target);
    expect((await fx.repoGit.revparse([candidate.branch])).trim()).toBe(tip);
    expect(await fs.readFile(`${candidate.path}.json`, 'utf8')).toBe(record);
    expect(await pathExists(path.join(group, '03-e-f'))).toBe(true);
    const markers = path.join(fx.hiveDir, '.locks', 'operations');
    expect(await pathExists(markers) ? await fs.readdir(markers) : []).toEqual([]);

    // Create does not hand that checkout out as run 03-e-f either.
    await expect(fx.core.create({ runId: '03-e-f' })).rejects.toThrow(`${candidate.path}.json records a worker on branch ${candidate.branch}`);
    expect((await fx.repoGit.revparse([candidate.branch])).trim()).toBe(tip);
    expect(await fs.readFile(`${candidate.path}.json`, 'utf8')).toBe(record);
    expect(await pathExists(path.join(group, '03-e-f.json'))).toBe(false);
    // Once no record claims the branch, the recordless checkout is the run's and create returns it.
    await fs.rm(`${candidate.path}.json`);
    expect(await fx.core.create({ runId: '03-e-f' })).toMatchObject({ path: path.join(group, '03-e-f'), branch: candidate.branch, commit: tip });
  });

  it('reads task records from the Hive root, not the foreign checkout a run was made from', async () => {
    const fx = await targetedFixture();
    // Runs made from a foreign checkout keep their worker metadata under the governing project's Hive root.
    const { repoPath: foreignPath, repoGit: foreignGit } = await createTempRepo();
    const foreign = new CoreAdhocWorktreeService({ baseDir: foreignPath, hiveDir: fx.hiveDir });
    expect(path.dirname(fx.hiveDir)).not.toBe(foreignPath);
    const run = await foreign.create({ runId: '01-shared' });
    await fs.rm(`${run.path}.json`);
    await foreignGit.raw(['worktree', 'remove', run.path]);
    // The governing project has task adhoc/01-shared, in an indexed feature directory only its root resolves, and the
    // task status records a worker base commit.
    const featurePath = path.join(fx.hiveDir, 'features', '01_adhoc');
    const taskPath = path.join(featurePath, 'tasks', '01-shared');
    await fs.mkdir(taskPath, { recursive: true });
    await fs.writeFile(path.join(featurePath, 'feature.json'), JSON.stringify({ name: 'adhoc', status: 'executing' }));
    await fs.writeFile(path.join(taskPath, 'status.json'), JSON.stringify({ origin: 'plan', status: 'in_progress', baseCommit: run.commit }));

    await expect(foreign.cleanup('01-shared', true, { discard: true })).rejects.toThrow(`${run.path} is the worktree of task adhoc/01-shared, not an ad-hoc run`);
    expect(await branchExists(foreignGit, run.branch)).toBe(true);
  });

  it('refuses a composite create that would hide the kept record and branch of a single-root run of the same name', async () => {
    const fx = await targetedFixture();
    const run = await fx.core.create({ runId: 'reused-name' });
    const tip = await fx.commitIn(run.path, 'single.txt');
    expect((await fx.core.cleanup('reused-name')).cleanup.outcome).toBe('complete');
    const sidecarPath = `${run.path}.json`;
    const sidecar = await fs.readFile(sidecarPath, 'utf-8');

    const composite = new CoreAdhocWorktreeService({ baseDir: fx.repoPath, hiveDir: fx.hiveDir, repositoryResolver: () => [{ id: 'root', path: fx.repoPath, root: fx.repoPath }] });
    await expect(composite.create({ runId: 'reused-name', repoIds: ['root'] })).rejects.toThrow(`${sidecarPath} records a single-root worker of this name`);
    expect(await pathExists(run.path)).toBe(false);
    expect(await fs.readFile(sidecarPath, 'utf-8')).toBe(sidecar);
    expect((await fx.repoGit.raw(['rev-parse', `refs/heads/${run.branch}`])).trim()).toBe(tip);
    expect(await branchExists(fx.repoGit, 'hive/adhoc/root/reused-name')).toBe(false);
  });

  it('leaves a sidecarless entry unknown while a feature named adhoc has unreadable or ambiguous metadata', async () => {
    const fx = await targetedFixture();
    const run = await fx.core.create({ runId: 'old-run' });
    await fs.rm(path.join(fx.hiveDir, '.worktrees', 'adhoc', 'old-run.json'));
    const tasks = new WorktreeService({ baseDir: fx.repoPath, hiveDir: fx.hiveDir });
    expect(await tasks.list()).toEqual({ worktrees: [], errors: [] });

    // Either metadata could hide a task record of this name, so listings and cleanup leave the entry alone.
    const featuresPath = path.join(fx.hiveDir, 'features');
    await fs.mkdir(path.join(featuresPath, '01_adhoc'), { recursive: true });
    await fs.writeFile(path.join(featuresPath, '01_adhoc', 'feature.json'), '{broken');
    expect(await tasks.list()).toEqual({ worktrees: [], errors: [{ path: run.path, reason: expect.stringContaining("unreadable metadata in '01_adhoc'") }] });
    expect((await tasks.cleanup()).removed).toEqual([]);

    await fs.writeFile(path.join(featuresPath, '01_adhoc', 'feature.json'), JSON.stringify({ name: 'adhoc', status: 'planning' }));
    await fs.mkdir(path.join(featuresPath, '02_adhoc'));
    await fs.writeFile(path.join(featuresPath, '02_adhoc', 'feature.json'), JSON.stringify({ name: 'adhoc', status: 'planning' }));
    expect((await tasks.list()).errors).toEqual([{ path: run.path, reason: expect.stringContaining("multiple entries named 'adhoc'") }]);
    expect(await fx.core.get('old-run')).toMatchObject({ path: run.path });
  }, 30_000);
});

describe('AdhocWorktreeService integration receipts', () => {
  const receiptsDir = (hiveDir: string) => path.join(hiveDir, 'provenance', 'integrations');
  const readReceipt = async (hiveDir: string, commit: string) => JSON.parse(await fs.readFile(path.join(receiptsDir(hiveDir), `${commit}.json`), 'utf-8'));
  // A file where the store's directory belongs makes every receipt write fail.
  const blockReceiptStore = async (hiveDir: string) => {
    await fs.mkdir(hiveDir, { recursive: true });
    await fs.writeFile(path.join(hiveDir, 'provenance'), 'not a directory\n');
  };
  const sessionLog = (sessionId: string) => ({ kind: 'session' as const, owner: 'opencode-v1' as const, sessionId });

  it('keeps a squash, skips requested cleanup and asks for inspection when the receipt cannot be written', async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: 'receipt-unwritable' });
    await fs.writeFile(path.join(created.path, 'receipt.txt'), 'r\n', 'utf-8');
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: receipt content'));
    await blockReceiptStore(fixture.hiveDir);

    const result = await fixture.service.merge(created.runId, 'squash', mergeMessage, { historyIntent: 'rewrite-private', cleanup: 'worktree+branch' });

    expect(result).toMatchObject({
      success: true,
      merged: true,
      sha: (await fixture.repoGit.revparse(['HEAD'])).trim(),
      mutation: 'applied',
      retryable: false,
      action: 'inspect_state',
      provenance: { status: 'failed' },
      cleanup: { worktreeRemoval: { status: 'not_attempted' }, branchDeletion: { status: 'not_attempted' }, failures: [expect.objectContaining({ step: 'provenance' })] },
    });
    expect(result.reasonCode).toBeUndefined();
    expect(await pathExists(created.path)).toBe(true);
    expect(await pathExists(`${created.path}.json`)).toBe(true);
    expect(await branchExists(fixture.repoGit, created.branch)).toBe(true);
  });

  it('links an upstream receipt from an onward squash without copying its origin, readable after workers and the first checkout are gone', async () => {
    const fixture = await createFixture();
    const core = new CoreAdhocWorktreeService({ baseDir: fixture.repoPath, hiveDir: fixture.hiveDir });
    const checkouts = new RetainedCheckoutService({ baseDir: fixture.repoPath, hiveDir: fixture.hiveDir });
    const checkoutPath = (slug: string) => path.join(fixture.hiveDir, 'checkouts', 'root', slug);
    await checkouts.create({ id: 'root/alpha', branch: 'alpha', baseRef: 'main' });
    await checkouts.create({ id: 'root/beta', branch: 'beta', baseRef: 'main' });
    const commitIn = async (cwd: string, file: string) => {
      await fs.writeFile(path.join(cwd, file), `${file}\n`, 'utf-8');
      await simpleGit(cwd).add([file]);
      await simpleGit(cwd).commit(testCommitMessage(`feat: add ${file}`));
      return (await simpleGit(cwd).revparse(['HEAD'])).trim();
    };

    const upstream = await core.create({ runId: 'upstream', target: 'root/alpha', origin: { worklog: sessionLog('ses_upstream') } });
    const upstreamSource = await commitIn(upstream.path, 'upstream.txt');
    const upstreamMerge = await core.merge('upstream', 'squash', mergeMessage, { historyIntent: 'rewrite-private', sourceCommit: upstreamSource, expectedTarget: (await core.inspect('upstream'))!.target!, cleanup: 'worktree+branch' });
    expect(upstreamMerge).toMatchObject({ success: true, merged: true, cleanup: { outcome: 'complete' }, provenance: { status: 'recorded' } });

    const onward = await core.create({ runId: 'onward', target: 'root/beta', baseRef: upstreamMerge.sha! });
    const onwardSource = await commitIn(onward.path, 'onward.txt');
    const integratedBy = { owner: 'opencode-v1' as const, sessionId: 'ses_primary', agent: 'hive-builder' };
    const onwardMerge = await core.merge('onward', 'squash', mergeMessage, { historyIntent: 'rewrite-private', sourceCommit: onwardSource, expectedTarget: (await core.inspect('onward'))!.target!, cleanup: 'worktree+branch', integratedBy });
    expect(onwardMerge).toMatchObject({ success: true, merged: true, cleanup: { outcome: 'complete' }, provenance: { status: 'recorded' } });
    expect(await checkouts.cleanup('root/alpha', { expected: await readWorktreeTargetIdentity(checkoutPath('alpha')) })).toMatchObject({ recordRemoved: true });

    expect(await readReceipt(fixture.hiveDir, onwardMerge.sha!)).toMatchObject({
      after: onwardMerge.sha,
      source: onwardSource,
      targetRef: 'refs/heads/beta',
      strategy: 'squash',
      integratedBy,
      origin: { kind: 'adhoc', runId: 'onward' },
      replaced: [upstreamMerge.sha],
    });
    expect(await readReceipt(fixture.hiveDir, upstreamMerge.sha!)).toMatchObject({
      origin: { kind: 'adhoc', runId: 'upstream', worklog: sessionLog('ses_upstream') },
      replaced: [],
    });
  }, 30_000);

  it('links a receipted mainline commit that a retained checkout run carries, and copies no origin from it', async () => {
    const fixture = await createFixture();
    const core = new CoreAdhocWorktreeService({ baseDir: fixture.repoPath, hiveDir: fixture.hiveDir });
    const checkouts = new RetainedCheckoutService({ baseDir: fixture.repoPath, hiveDir: fixture.hiveDir });
    await checkouts.create({ id: 'root/beta', branch: 'beta', baseRef: 'main' });
    const mainline = await fixture.service.create({ runId: 'mainline', origin: { worklog: sessionLog('ses_mainline') } });
    await fs.writeFile(path.join(mainline.path, 'mainline.txt'), 'm\n', 'utf-8');
    await commitAdhocChanges(fixture.service, mainline.runId, testCommitMessage('feat: mainline work'));
    const mainlineMerge = await fixture.service.merge(mainline.runId, 'squash', mergeMessage, { historyIntent: 'rewrite-private', cleanup: 'worktree+branch' });
    expect(mainlineMerge).toMatchObject({ success: true, merged: true, provenance: { status: 'recorded' } });

    // The run starts from main, so its source carries the receipted mainline commit into beta.
    const synced = await core.create({ runId: 'synced', target: 'root/beta', baseRef: 'main' });
    await fs.writeFile(path.join(synced.path, 'synced.txt'), 's\n', 'utf-8');
    await simpleGit(synced.path).add(['synced.txt']);
    await simpleGit(synced.path).commit(testCommitMessage('feat: beta work'));
    const syncedSource = (await simpleGit(synced.path).revparse(['HEAD'])).trim();
    const syncedMerge = await core.merge('synced', 'squash', mergeMessage, { historyIntent: 'rewrite-private', sourceCommit: syncedSource, expectedTarget: (await core.inspect('synced'))!.target! });

    expect(syncedMerge).toMatchObject({ success: true, merged: true, provenance: { status: 'recorded' } });
    const receipt = await readReceipt(fixture.hiveDir, syncedMerge.sha!);
    expect(receipt).toMatchObject({ targetRef: 'refs/heads/beta', replaced: [mainlineMerge.sha] });
    expect(receipt.origin).toEqual({ kind: 'adhoc', runId: 'synced' });
  }, 30_000);

  it('records one receipt at the final rebased head and a bare run ID when the stored origin is malformed', async () => {
    const fixture = await createFixture();
    const created = await fixture.service.create({ runId: 'receipt-rebase', origin: { worklog: sessionLog('ses_rebase') } });
    const sidecarPath = `${created.path}.json`;
    const sidecar = JSON.parse(await fs.readFile(sidecarPath, 'utf-8'));
    expect(sidecar.origin).toEqual({ worklog: sessionLog('ses_rebase') });
    await fs.writeFile(sidecarPath, JSON.stringify({ ...sidecar, origin: { worklog: { kind: 'session', owner: 'unknown-host' } } }));
    const runCommits: string[] = [];
    for (const name of ['one', 'two', 'three']) {
      await fs.writeFile(path.join(created.path, `${name}.txt`), `${name}\n`, 'utf-8');
      await commitAdhocChanges(fixture.service, created.runId, testCommitMessage(`feat: add ${name}`));
      runCommits.push((await simpleGit(created.path).revparse(['HEAD'])).trim());
    }
    // An earlier integration already produced the middle commit, so the rebase replaces its receipt.
    const middle = runCommits[1]!;
    expect(await recordIntegrationReceipt(fixture.hiveDir, { git: fixture.repoGit, before: runCommits[0]!, after: middle, source: middle, targetRef: null, strategy: 'merge' }, { kind: 'adhoc', runId: 'earlier' }))
      .toMatchObject({ status: 'recorded' });
    const before = (await fixture.repoGit.revparse(['HEAD'])).trim();
    expect(await fixture.service.inspect(created.runId)).toMatchObject({ runId: 'receipt-rebase', clean: true });

    const result = await fixture.service.merge(created.runId, 'rebase', undefined, { historyIntent: 'rewrite-private' });

    expect(result).toMatchObject({ success: true, merged: true, provenance: { status: 'recorded' } });
    expect((await fs.readdir(receiptsDir(fixture.hiveDir))).sort()).toEqual([`${result.sha}.json`, `${middle}.json`].sort());
    expect(await readReceipt(fixture.hiveDir, result.sha!)).toMatchObject({ before, after: result.sha, strategy: 'rebase', origin: { kind: 'adhoc', runId: 'receipt-rebase' }, replaced: [middle] });
  });

  it('skips composite cleanup for the workspace when a receipt cannot be written', async () => {
    const fixture = await createCompositeFixture();
    const created = await fixture.service.create({ runId: 'receipt-composite', repoIds: ['api', 'web'] });
    await fs.writeFile(path.join(created.repos!.api.path, 'api.txt'), 'a\n', 'utf-8');
    await fs.writeFile(path.join(created.repos!.web.path, 'web.txt'), 'w\n', 'utf-8');
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: composite receipt'));
    await blockReceiptStore(fixture.hiveDir);

    const result = await fixture.service.merge(created.runId, 'squash', mergeMessage, { historyIntent: 'rewrite-private', cleanup: 'worktree+branch' });

    expect(result).toMatchObject({ success: true, merged: true, action: 'inspect_state', retryable: false, provenance: { status: 'failed' } });
    expect(result.repos!.api.provenance?.status).toBe('failed');
    expect(result.cleanup.worktreeRemoval.status).toBe('not_attempted');
    expect(await pathExists(created.repos!.api.path)).toBe(true);
    expect(await pathExists(created.repos!.web.path)).toBe(true);
  });

  it('holds every repository for inspection, not a cleanup-only retry, when one repository of a composite run cannot record its receipt', async () => {
    const fixture = await createCompositeFixture();
    const created = await fixture.service.create({ runId: 'receipt-composite-mixed', repoIds: ['api', 'web'] });
    await fs.writeFile(path.join(created.repos!.api.path, 'api.txt'), 'a\n', 'utf-8');
    await fs.writeFile(path.join(created.repos!.web.path, 'web.txt'), 'w\n', 'utf-8');
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: composite mixed receipts'));
    // api records its receipt; web, integrated second, does not.
    const runRecorder = (fixture.service as any).runRecorder.bind(fixture.service);
    (fixture.service as any).runRecorder = (...args: unknown[]) => {
      const record = runRecorder(...args);
      let calls = 0;
      return async (applied: unknown) => (++calls === 2 ? { status: 'failed', error: 'injected receipt failure' } : record(applied));
    };

    const result = await fixture.service.merge(created.runId, 'squash', mergeMessage, { historyIntent: 'rewrite-private', cleanup: 'worktree+branch' });

    expect(result).toMatchObject({ success: true, merged: true, mutation: 'applied', action: 'inspect_state', provenance: { status: 'failed' } });
    expect(result.repos!.api).toMatchObject({ merged: true, mutation: 'applied', action: 'inspect_state', provenance: { status: 'recorded' }, cleanup: { worktreeRemoval: { status: 'not_attempted' } } });
    expect(result.repos!.web).toMatchObject({ merged: true, mutation: 'applied', action: 'inspect_state', provenance: { status: 'failed' } });
    expect(await pathExists(created.repos!.api.path)).toBe(true);
    expect(await pathExists(created.repos!.web.path)).toBe(true);
  });

  it('still reports an already integrated composite run as already_integrated when its deferred cleanup fails', async () => {
    const fixture = await createCompositeFixture();
    const created = await fixture.service.create({ runId: 'contained-cleanup-failure', repoIds: ['api', 'web'] });
    const originalRemove = (fixture.service as any).removeWorktreeStep.bind(fixture.service);
    const removeSpy = spyOn(fixture.service as any, 'removeWorktreeStep').mockImplementation(async (...args: any[]) => {
      if (String(args[1]) === created.repos!.web.path) throw Object.assign(new Error('EACCES: simulated lstat failure'), { code: 'EACCES' });
      return originalRemove(...args);
    });
    let result: Awaited<ReturnType<typeof fixture.service.merge>>;
    try {
      result = await fixture.service.merge(created.runId, 'squash', undefined, { historyIntent: 'rewrite-private', cleanup: 'worktree+branch' });
    } finally {
      removeSpy.mockRestore();
    }

    // The source histories were contained either way; the cleanup failure is a separate, derived fact.
    expect(result).toMatchObject({ success: true, merged: false, reason: 'already_integrated', reasonCode: 'CLEANUP_FAILED', mutation: 'none', action: 'cleanup_only' });
    expect(result.repos!.api).toMatchObject({ reason: 'already_integrated', reasonCode: 'ALREADY_INTEGRATED', action: 'none' });
    expect(result.repos!.web).toMatchObject({ reason: 'already_integrated', reasonCode: 'CLEANUP_FAILED', mutation: 'none', action: 'cleanup_only' });
  });

  it('keeps an earlier repository\'s failed receipt visible when a later repository stops the composite', async () => {
    const fixture = await createCompositeFixture();
    const created = await fixture.service.create({ runId: 'receipt-composite-partial', repoIds: ['api', 'web'] });
    await fs.writeFile(path.join(created.repos!.api.path, 'api.txt'), 'a\n', 'utf-8');
    await fs.writeFile(path.join(created.repos!.web.path, 'web.txt'), 'w\n', 'utf-8');
    await commitAdhocChanges(fixture.service, created.runId, testCommitMessage('feat: composite partial receipt'));
    await blockReceiptStore(fixture.hiveDir);
    // web rejects the merge commit through a pre-merge-commit hook after api integrated.
    const hookPath = path.join(fixture.repos[1].path, '.git', 'hooks', 'pre-merge-commit');
    await fs.mkdir(path.dirname(hookPath), { recursive: true });
    await fs.writeFile(hookPath, '#!/bin/sh\nexit 1\n', 'utf-8');
    await fs.chmod(hookPath, 0o755);

    const result = await fixture.service.merge(created.runId, 'merge', mergeMessage, { historyIntent: 'preserve-source' });

    expect(result).toMatchObject({ success: false, partial: true, reasonCode: 'COMPOSITE_PARTIAL', mutation: 'partial', action: 'inspect_state', provenance: { status: 'failed' } });
    expect(result.repos!.api).toMatchObject({ merged: true, provenance: { status: 'failed' } });
    expect(result.repos!.web.provenance).toBeUndefined();
  });
});

describe('AdhocWorktreeService run record ownership', () => {
  /** Commit one file in a run's checkout so its branch holds work only it has. */
  async function commitWork(checkout: string): Promise<string> {
    await fs.writeFile(path.join(checkout, 'work.txt'), 'run work\n');
    await simpleGit(checkout).add('work.txt');
    await simpleGit(checkout).commit(testCommitMessage('feat: run work'));
    return (await simpleGit(checkout).revparse(['HEAD'])).trim();
  }

  /**
   * Make `branch` in `repoPath` reappear at its old commit once, right after a ref transaction deletes it, as another
   * Git client would.
   */
  async function recreateBranchAfterDeletion(repoPath: string, branch: string): Promise<void> {
    const marker = path.join(repoPath, '.git', 'hive-test-recreated');
    const zero = '0'.repeat(40);
    await fs.writeFile(path.join(repoPath, '.git', 'hooks', 'reference-transaction'), [
      '#!/bin/sh',
      '[ "$1" = committed ] || exit 0',
      `[ -e '${marker}' ] && exit 0`,
      'while read old new ref; do',
      `  if [ "$ref" = 'refs/heads/${branch}' ] && [ "$new" = ${zero} ] && [ "$old" != ${zero} ]; then : > '${marker}'; git update-ref "$ref" "$old"; fi`,
      'done',
      'exit 0',
      '',
    ].join('\n'), { mode: 0o755 });
  }

  it('refuses a single-root create over a run record another source repository or an unconfirmed create left', async () => {
    const { repoPath } = await createTempRepo();
    const hiveDir = path.join(repoPath, '.hive');
    const first = await createTempRepo();
    const second = await createTempRepo();
    // Two foreign source repositories share the project's Hive root.
    const fromFirst = new AdhocWorktreeService({ baseDir: first.repoPath, hiveDir });
    const run = await fromFirst.create({ runId: 'shared' });
    const tip = await commitWork(run.path);
    expect((await fromFirst.cleanup('shared')).cleanup.outcome).toBe('complete');
    const recordPath = `${run.path}.json`;
    const record = await fs.readFile(recordPath, 'utf8');

    for (const { repoPath: source, repoGit } of [second, { repoPath, repoGit: simpleGit(repoPath) }]) {
      await expect(new AdhocWorktreeService({ baseDir: source, hiveDir }).create({ runId: 'shared' })).rejects.toThrow('does not match the requested ad-hoc worktree');
      expect(await fs.readFile(recordPath, 'utf8')).toBe(record);
      expect(await branchExists(repoGit, run.branch)).toBe(false);
    }
    expect((await first.repoGit.revparse([run.branch])).trim()).toBe(tip);

    // A run's own record whose create was never confirmed is not replaced either, even with its branch gone.
    const service = new AdhocWorktreeService({ baseDir: repoPath, hiveDir });
    const placement = path.join(hiveDir, '.worktrees', 'adhoc', 'unconfirmed');
    const unconfirmed = JSON.stringify({ schemaVersion: 1, mode: 'adhoc-single', runId: 'unconfirmed', worktreePath: placement, repositoryPath: repoPath, branch: 'hive/adhoc/unconfirmed', baseCommit: tip, createUnconfirmed: true });
    await fs.writeFile(`${placement}.json`, unconfirmed);
    await expect(service.create({ runId: 'unconfirmed' })).rejects.toThrow('was left by a create that never confirmed it');
    expect(await fs.readFile(`${placement}.json`, 'utf8')).toBe(unconfirmed);
  });

  it('keeps a single-root or targeted run record and reports cleanup incomplete when its deleted branch exists again', async () => {
    const fixture = await createFixture();
    await new RetainedCheckoutService({ baseDir: fixture.repoPath, hiveDir: fixture.hiveDir }).create({ id: 'root/feature', branch: 'feat/x', baseRef: 'main' });
    const single = await fixture.service.create({ runId: 'again' });
    const targeted = await fixture.service.create({ runId: 'bound', target: 'root/feature' });

    for (const run of [single, targeted]) {
      const recordPath = `${run.path}.json`;
      const record = await fs.readFile(recordPath, 'utf8');
      await recreateBranchAfterDeletion(fixture.repoPath, run.branch);
      const reappeared = await fixture.service.cleanup(run.runId, true);
      expect(reappeared).toMatchObject({ reasonCode: 'CLEANUP_FAILED', branchDeleted: true, cleanup: { outcome: 'partial' } });
      expect(reappeared.cleanup.failures).toEqual([{ step: 'metadata-removal', cause: `Kept ${recordPath}: branch ${run.branch} exists at ${run.commit} after this cleanup deleted it or found it gone` }]);
      expect(await fs.readFile(recordPath, 'utf8')).toBe(record);
      expect((await fixture.repoGit.revparse([run.branch])).trim()).toBe(run.commit);

      // The hook recreates a branch once; the next cleanup deletes it, reads it gone and releases the record.
      expect((await fixture.service.cleanup(run.runId, true)).cleanup.outcome).toBe('complete');
      expect(await pathExists(recordPath)).toBe(false);
      await fs.rm(path.join(fixture.repoPath, '.git', 'hive-test-recreated'));
    }
  });

  it('releases a targeted run record once its exact branch is gone, though a branch below its name exists', async () => {
    const fixture = await createFixture();
    await new RetainedCheckoutService({ baseDir: fixture.repoPath, hiveDir: fixture.hiveDir }).create({ id: 'root/feature', branch: 'feat/x', baseRef: 'main' });
    const run = await fixture.service.create({ runId: 'bound', target: 'root/feature' });
    expect((await fixture.service.cleanup('bound')).cleanup.outcome).toBe('complete');
    expect(await pathExists(`${run.path}.json`)).toBe(true);

    await fixture.repoGit.raw(['branch', '-D', run.branch]);
    await fixture.repoGit.raw(['branch', `${run.branch}/backup`, run.commit]);
    expect((await fixture.service.cleanup('bound')).cleanup.outcome).toBe('complete');
    expect(await pathExists(`${run.path}.json`)).toBe(false);
    expect(await branchExists(fixture.repoGit, `${run.branch}/backup`)).toBe(true);
  });
});
