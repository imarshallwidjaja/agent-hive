import * as path from 'path';
import type { ResolvedRepository } from '../types.js';
import { canonicalProjectRoot, projectRootsMatch } from '../utils/repositoryConfig.js';
import { isValidRepositoryId } from '../utils/repositoryIds.js';

/** A repository as checkout records name it: `legacyRoot` marks the one that also owns saved `root/<slug>` checkouts. */
export type CheckoutRepository = ResolvedRepository & { implicit?: true; legacyRoot?: true };
/** Historical checkout namespace of the project-root repository, from before checkouts were named after it. */
export const IMPLICIT_ROOT_REPOSITORY_ID = 'root';

export function normalizedRepositoryId(name: string, fallback: string): string {
  const normalized = name.toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .replace(/[^a-z0-9]+$/, '');
  return isValidRepositoryId(normalized) ? normalized : fallback;
}

export function implicitRepository(baseDir: string): ResolvedRepository & { implicit: true } {
  const root = canonicalProjectRoot(baseDir);
  return { id: normalizedRepositoryId(path.basename(root), 'repo'), path: root, root, implicit: true };
}

/**
 * The configured repositories, or the implicit repository for a project without a manifest. The repository whose Git
 * root is the project root, whatever subdirectory its manifest path names, keeps the historical `root` namespace
 * unless its ID already is `root` or another configured repository explicitly owns that ID, so saved `root/<slug>`
 * checkouts survive adopting a manifest.
 */
export function projectRepositories(baseDir: string, resolved: ResolvedRepository[] | undefined): CheckoutRepository[] {
  const repositories: CheckoutRepository[] = resolved?.length ? resolved : [implicitRepository(baseDir)];
  if (repositories.some((repository) => repository.id === IMPLICIT_ROOT_REPOSITORY_ID)) return repositories;
  return repositories.map((repository) => projectRootsMatch(repository.root, baseDir) ? { ...repository, legacyRoot: true } : repository);
}

/** Every checkout namespace `repository` owns: its ID, then `root` when it holds the legacy alias. */
export function checkoutNamespaces(repository: CheckoutRepository): string[] {
  return repository.legacyRoot ? [repository.id, IMPLICIT_ROOT_REPOSITORY_ID] : [repository.id];
}

export function matchesCheckoutRepository(repository: CheckoutRepository, id: string): boolean {
  return checkoutNamespaces(repository).includes(id);
}
