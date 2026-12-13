/** Whether a path names JavaScript or TypeScript source by its extension. */
export const isSourcePath = (path) => /\.[cm]?[jt]sx?$/.test(path);

/**
 * The change group of a repository path: docs, lockfiles and `dist/` output are `other`; test directories and
 * `*.test.*` or `*.spec.*` files are `test`; remaining JavaScript and TypeScript source is `prod`.
 */
export function changeGroup(path) {
  if (/(^|\/)(dist|docs)\//.test(path) || /\.(md|lock)$|(^|\/)(package-lock\.json|pnpm-lock\.yaml)$/.test(path))
    return 'other';
  if (/\.(test|spec)\.[^/]+$|(^|\/)(tests?|__tests__)\//.test(path)) return 'test';
  return isSourcePath(path) ? 'prod' : 'other';
}
