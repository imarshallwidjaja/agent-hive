import { afterEach, describe, expect, it } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { matchesCheckoutRepository, normalizedRepositoryId, projectRepositories } from './repositoryName';

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('normalizedRepositoryId', () => {
  it.each([
    ['Agent Hive', 'agent-hive'],
    ['MyRepo', 'myrepo'],
    ['.dotfiles', 'dotfiles'],
    ['--tools--', 'tools'],
    ['root', 'root'],
    ['仓库', 'repo'],
    ['x.lock', 'repo'],
    ['a..b', 'repo'],
  ])('normalizes %p to %p', (name, expected) => {
    expect(normalizedRepositoryId(name, 'repo')).toBe(expected);
  });
});

describe('projectRepositories', () => {
  const projectRoot = () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hive-repository-name-')));
    tempDirs.push(root);
    fs.mkdirSync(path.join(root, 'legacy'));
    return root;
  };

  it('gives the legacy root namespace to the project-root repository of a manifest', () => {
    const root = projectRoot();
    const [app, legacy] = projectRepositories(root, [
      { id: 'app', path: root, root },
      { id: 'legacy', path: path.join(root, 'legacy'), root: path.join(root, 'legacy') },
    ]);
    expect([matchesCheckoutRepository(app!, 'app'), matchesCheckoutRepository(app!, 'root')]).toEqual([true, true]);
    expect(matchesCheckoutRepository(legacy!, 'root')).toBe(false);
  });

  it('gives the legacy root namespace to a manifest entry naming a subdirectory of the project-root repository', () => {
    const root = projectRoot();
    fs.mkdirSync(path.join(root, 'src'));
    const [app] = projectRepositories(root, [{ id: 'app', path: path.join(root, 'src'), root }]);
    expect(matchesCheckoutRepository(app!, 'root')).toBe(true);
  });

  it('leaves the root namespace to a repository explicitly configured as root', () => {
    const root = projectRoot();
    const [app, owner] = projectRepositories(root, [
      { id: 'app', path: root, root },
      { id: 'root', path: path.join(root, 'legacy'), root: path.join(root, 'legacy') },
    ]);
    expect(matchesCheckoutRepository(app!, 'root')).toBe(false);
    expect(matchesCheckoutRepository(owner!, 'root')).toBe(true);
  });
});
