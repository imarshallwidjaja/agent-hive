import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import type { RepositoryConfig } from '../types.js';
import type { ResolvedRepository } from '../types.js';
import { assertRepositoryManifestContained, canonicalProjectRoot, isValidRepositoryConfig, parseProjectRepositoryManifest, projectRootsMatch } from '../utils/repositoryConfig.js';
import { acquireLockSync, writeJsonAtomic } from '../utils/paths.js';
import { isValidRepositoryId } from '../utils/repositoryIds.js';
import { ConfigService } from './configService.js';
import type { LegacyRepositoryTopology } from './configService.js';
import { checkoutNamespaces, IMPLICIT_ROOT_REPOSITORY_ID, implicitRepository, matchesCheckoutRepository, normalizedRepositoryId, projectRepositories } from './repositoryName.js';
import { RepositoryService } from './repositoryService.js';
import { hasRetainedCheckoutRecords } from './retainedCheckout.js';
import { parseCompositeWorkspaceManifest } from './workspaceManifest.js';

export type RepositoryManifestMode = 'manifest' | 'legacy-root' | 'missing-manifest';

export interface RepositoryManifestEntry extends RepositoryConfig {
  root?: string;
}

export interface RepositoryManifestStatus {
  mode: RepositoryManifestMode;
  configPath: string;
  repositories: RepositoryManifestEntry[];
  error?: string;
  source?: 'local' | 'legacy-global' | 'generated-workspace' | 'single-root';
}

export interface RepositoryDiscoveryCandidate extends RepositoryConfig {
  root: string;
}

export interface RepositoryDiscoveryResult {
  projectRoot: string;
  maxDepth: number;
  maxCandidates: number;
  truncated: boolean;
  candidates: RepositoryDiscoveryCandidate[];
}

export interface RepositoryManifestUpdateResult {
  configPath: string;
  added: string[];
  skipped: string[];
  repositories: RepositoryManifestEntry[];
  legacyCleanup?: 'removed' | 'skipped' | 'failed';
  legacyCleanupError?: string;
}

const DISCOVERY_MAX_DEPTH = 4;
const DISCOVERY_MAX_CANDIDATES = 50;
const EXCLUDED_DIRS = new Set([
  '.git',
  '.hive',
  '.opencode',
  'node_modules',
  'dist',
  'build',
  'coverage',
  'tmp',
  'temp',
]);

export class RepositoryManifestService {
  private readonly projectRoot: string;
  private readonly configPath: string;
  private readonly configService: ConfigService;
  private readonly repositoryService: RepositoryService;

  constructor(projectRoot: string) {
    this.projectRoot = canonicalProjectRoot(projectRoot);
    this.configService = new ConfigService(this.projectRoot);
    this.configPath = path.join(this.projectRoot, '.hive', 'repositories.json');
    this.repositoryService = new RepositoryService(this.projectRoot, this.configService);
  }

  getStatus(): RepositoryManifestStatus {
    const generated = this.readGeneratedWorkspaceEntries();
    if (generated) {
      return { mode: 'manifest', configPath: path.join(this.projectRoot, 'workspace.json'), repositories: this.resolveManifestEntries(generated), source: 'generated-workspace' };
    }

    const localStatus = this.getLocalManifestStatus();
    if (localStatus) return localStatus;

    const legacy = this.configService.readLegacyRepositoryTopology();
    if (legacy && projectRootsMatch(legacy.repositoryRoot, this.projectRoot)) {
      try {
        return {
          mode: 'manifest',
          configPath: this.configPath,
          repositories: this.resolveManifestEntries(legacy.repositories),
          source: 'legacy-global',
        };
      } catch (error) {
        return {
          mode: 'manifest',
          configPath: this.configPath,
          repositories: legacy.repositories.map((repository) => ({ ...repository })),
          error: error instanceof Error ? error.message : String(error),
          source: 'legacy-global',
        };
      }
    }

    const gitRoot = this.readGitRoot(this.projectRoot);
    if (gitRoot === this.projectRoot) {
      return {
        mode: 'legacy-root',
        configPath: this.configPath,
        repositories: [{ id: implicitRepository(gitRoot).id, path: '.', root: gitRoot }],
        source: 'single-root',
      };
    }

    return {
      mode: 'missing-manifest',
      configPath: this.configPath,
      repositories: [],
      error: `Repository manifest is required because project root is not a git repository: ${this.projectRoot}`,
    };
  }

  getLocalManifestStatus(): RepositoryManifestStatus | null {
    try {
      assertRepositoryManifestContained(this.projectRoot, this.configPath);
      if (!fs.existsSync(this.configPath)) return null;
      const repositories = this.readLocalManifest();
      return { mode: 'manifest', configPath: this.configPath, repositories: this.resolveManifestEntries(repositories), source: 'local' };
    } catch (error) {
      return {
        mode: 'manifest',
        configPath: this.configPath,
        repositories: [],
        error: error instanceof Error ? error.message : String(error),
        source: 'local',
      };
    }
  }

  discover(): RepositoryDiscoveryResult {
    const candidates: RepositoryDiscoveryCandidate[] = [];
    const usedIds = new Set<string>();
    let truncated = false;

    const visit = (dir: string, depth: number): void => {
      if (truncated || depth > DISCOVERY_MAX_DEPTH) {
        return;
      }

      const gitRoot = this.readGitRoot(dir);
      if (gitRoot === canonicalProjectRoot(dir)) {
        const relativePath = this.toProjectRelativePath(dir);
        candidates.push({
          id: this.suggestRepositoryId(dir, usedIds),
          path: relativePath,
          root: gitRoot,
        });
        // The project-root repository keeps its saved `root/<slug>` checkouts, so no nested repository may take that ID.
        if (depth === 0) usedIds.add(IMPLICIT_ROOT_REPOSITORY_ID);
        if (candidates.length >= DISCOVERY_MAX_CANDIDATES) {
          truncated = true;
          return;
        }
      }

      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }

      for (const entry of entries) {
        if (truncated || !entry.isDirectory() || entry.isSymbolicLink() || EXCLUDED_DIRS.has(entry.name)) {
          continue;
        }
        visit(path.join(dir, entry.name), depth + 1);
      }
    };

    visit(this.projectRoot, 0);

    return {
      projectRoot: this.projectRoot,
      maxDepth: DISCOVERY_MAX_DEPTH,
      maxCandidates: DISCOVERY_MAX_CANDIDATES,
      truncated,
      candidates: candidates.sort((left, right) => left.path.localeCompare(right.path)),
    };
  }

  add(repositories: RepositoryConfig[]): RepositoryManifestUpdateResult {
    for (const repository of repositories) {
      if (!isValidRepositoryConfig(repository)) {
        throw new Error(`Invalid repository entry: ${JSON.stringify(repository)}`);
      }
    }

    if (this.readGeneratedWorkspaceEntries()) {
      throw new Error('Repository topology cannot be updated from a generated composite workspace');
    }
    this.assertManifestParentContained();

    let legacy: LegacyRepositoryTopology | undefined;
    let additions: RepositoryConfig[];
    let skipped: string[];
    let resolvedRepositories: RepositoryManifestEntry[];
    const release = acquireLockSync(this.configPath);
    try {
      if (this.readGeneratedWorkspaceEntries()) {
        throw new Error('Repository topology cannot be updated from a generated composite workspace');
      }
      let currentRepositories: RepositoryConfig[];
      if (fs.existsSync(this.configPath)) {
        currentRepositories = this.readLocalManifest();
        legacy = this.migratedLegacyTopology(currentRepositories);
      } else {
        const stored = this.configService.readLegacyRepositoryTopology();
        legacy = stored && projectRootsMatch(stored.repositoryRoot, this.projectRoot) ? stored : undefined;
        currentRepositories = legacy?.repositories ?? [];
      }
      const existingIds = new Set(currentRepositories.map((repository) => repository.id));
      skipped = repositories.filter((repository) => existingIds.has(repository.id)).map((repository) => repository.id);
      additions = repositories.filter((repository) => !existingIds.has(repository.id));
      const nextRepositories = [...currentRepositories, ...additions];
      if (nextRepositories.length === 0) {
        throw new Error('Repository manifest must contain at least one repository');
      }
      const resolved = this.repositoryService.resolveManifest(nextRepositories);
      // Add never replaces an entry. The validated prefix is the current manifest, before an explicit
      // `root` in the additions can take the alias. First adoption can also lose the implicit ID.
      this.assertCheckoutOwners(resolved.slice(0, currentRepositories.length), resolved);
      resolvedRepositories = this.resolveManifestEntries(nextRepositories, resolved);
      writeJsonAtomic(this.configPath, { schemaVersion: 1, repositories: nextRepositories });
    } finally {
      release();
    }
    let legacyCleanup: RepositoryManifestUpdateResult['legacyCleanup'];
    let legacyCleanupError: string | undefined;
    if (legacy) {
      try {
        legacyCleanup = this.configService.removeLegacyRepositoryManifestIfMatches(legacy.repositoryRoot, legacy.repositories);
      } catch (error) {
        legacyCleanup = 'failed';
        legacyCleanupError = error instanceof Error ? error.message : String(error);
      }
    }

    return {
      configPath: this.configPath,
      added: additions.map((repository) => repository.id),
      skipped,
      repositories: resolvedRepositories,
      legacyCleanup,
      legacyCleanupError,
    };
  }

  resolveRepositories(): ResolvedRepository[] {
    const status = this.getStatus();
    if (status.error) throw new Error(status.error);
    if (status.mode === 'legacy-root') return [implicitRepository(this.projectRoot)];
    return this.repositoryService.resolveManifest(status.repositories);
  }

  /**
   * The legacy topology an earlier migration copied into the local manifest
   * but could not remove from the global config, so a later update retries
   * that removal. It qualifies only when the local manifest still begins with
   * exactly the legacy repositories, as the migration wrote it; an unreadable
   * config or a changed manifest leaves the global config untouched.
   */
  private migratedLegacyTopology(localRepositories: RepositoryConfig[]): LegacyRepositoryTopology | undefined {
    let stored: LegacyRepositoryTopology | null;
    try {
      stored = this.configService.readLegacyRepositoryTopology();
    } catch {
      return undefined;
    }
    if (!stored || !projectRootsMatch(stored.repositoryRoot, this.projectRoot)) return undefined;
    const migrated = localRepositories.slice(0, stored.repositories.length);
    return JSON.stringify(migrated) === JSON.stringify(stored.repositories) ? stored : undefined;
  }

  private readLocalManifest(): RepositoryConfig[] {
    assertRepositoryManifestContained(this.projectRoot, this.configPath);
    try {
      return parseProjectRepositoryManifest(JSON.parse(fs.readFileSync(this.configPath, 'utf-8'))).repositories;
    } catch (error) {
      throw new Error(`Invalid project repository manifest at ${this.configPath}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private readGeneratedWorkspaceEntries(): RepositoryConfig[] | null {
    const workspacePath = path.join(this.projectRoot, 'workspace.json');
    if (!fs.existsSync(workspacePath)) return null;
    if (this.readGitRoot(this.projectRoot) === this.projectRoot) return null;
    try {
      const manifest = parseCompositeWorkspaceManifest(JSON.parse(fs.readFileSync(workspacePath, 'utf-8')), workspacePath);
      return Object.entries(manifest.repos).map(([id, entry]) => ({ id, path: entry.path }));
    } catch (error) {
      throw new Error(`Invalid generated composite workspace manifest: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private assertManifestParentContained(): void {
    const hiveDir = path.dirname(this.configPath);
    fs.mkdirSync(hiveDir, { recursive: true });
    assertRepositoryManifestContained(this.projectRoot, this.configPath);
  }

  private assertCheckoutOwners(current: ResolvedRepository[], proposed: ResolvedRepository[]): void {
    const next = projectRepositories(this.projectRoot, proposed);
    for (const repository of projectRepositories(this.projectRoot, current)) {
      for (const namespace of checkoutNamespaces(repository)) {
        const owner = next.find(candidate => matchesCheckoutRepository(candidate, namespace));
        if (owner?.root === repository.root) continue;
        if (hasRetainedCheckoutRecords(path.dirname(this.configPath), namespace)) {
          throw new Error(`Retained checkouts under ${namespace}/ belong to ${repository.root}; the manifest must keep that namespace on the same Git root`);
        }
      }
    }
  }

  private resolveManifestEntries(repositories: RepositoryConfig[], resolved = this.repositoryService.resolveManifest(repositories)): RepositoryManifestEntry[] {
    return resolved.map((repository, index) => ({
      id: repository.id,
      path: repositories[index]!.path,
      root: repository.root,
    }));
  }

  private toProjectRelativePath(repositoryPath: string): string {
    const relativePath = path.relative(this.projectRoot, repositoryPath).split(path.sep).join('/');
    return relativePath === '' ? '.' : `./${relativePath}`;
  }

  private suggestRepositoryId(repositoryPath: string, usedIds: Set<string>): string {
    const base = path.relative(this.projectRoot, repositoryPath).split(path.sep).filter(Boolean).at(-1);
    const fallback = base === undefined ? implicitRepository(this.projectRoot).id : normalizedRepositoryId(base, `repo-${usedIds.size + 1}`);
    let candidate = fallback;
    let suffix = 2;
    while (usedIds.has(candidate) || !isValidRepositoryId(candidate)) {
      candidate = `${fallback}-${suffix}`;
      suffix += 1;
    }
    usedIds.add(candidate);
    return candidate;
  }

  private readGitRoot(repositoryPath: string): string | null {
    try {
      const output = execFileSync('git', ['rev-parse', '--show-toplevel'], {
        cwd: repositoryPath,
        encoding: 'utf-8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      return canonicalProjectRoot(output.trim());
    } catch {
      return null;
    }
  }
}
