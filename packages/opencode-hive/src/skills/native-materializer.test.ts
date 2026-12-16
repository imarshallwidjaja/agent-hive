import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  parseNativeSkillMarkdown,
  prepareNativeHiveSkills,
  resolvePackagedSkillsDir,
} from './native-materializer.js';

const VALID_SKILL = `---
name: sample-skill
description: Sample description
---
# Sample Skill

Body content.
`;

const FALLBACK_SKILL = `---
name: fallback-skill
description: Value: with colon
---
# Fallback Skill
`;

const FALLBACK_TYPE_MISMATCH_SKILL = `---
name: fallback-type-mismatch-skill
description: {value: with colon}
---
# Fallback Type Mismatch Skill
`;

const INVALID_SKILL = `---
name:
  - broken
description:
---
# Broken
`;

let tempDirs: string[] = [];
let originalOpenCodeConfigDir: string | undefined;
let originalXdgConfigHome: string | undefined;

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'native-materializer-test-'));
  tempDirs.push(dir);
  return dir;
}

function createSkillFile(baseDir: string, relativePath: string, content: string): string {
  const fullPath = path.join(baseDir, relativePath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content, 'utf8');
  return fullPath;
}

function createBundledSkillDir(
  bundledSkillsDir: string,
  directoryName: string,
  frontmatterName = directoryName,
  description = `${frontmatterName} description`,
): string {
  const skillDir = path.join(bundledSkillsDir, directoryName);
  fs.mkdirSync(skillDir, { recursive: true });
  fs.writeFileSync(
    path.join(skillDir, 'SKILL.md'),
    `---
name: ${frontmatterName}
description: ${description}
---
# ${frontmatterName}

Template for ${frontmatterName}.
`,
    'utf8',
  );
  return skillDir;
}

function createNativeSkill(rootDir: string, relativePath: string, frontmatterName: string): string {
  return createSkillFile(
    rootDir,
    relativePath,
    `---
name: ${frontmatterName}
description: Native ${frontmatterName}
---
# ${frontmatterName}
`,
  );
}

function listRelativeFiles(rootDir: string): string[] {
  const results: string[] = [];

  function walk(currentDir: string): void {
    for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
        continue;
      }
      results.push(path.relative(rootDir, fullPath));
    }
  }

  if (fs.existsSync(rootDir)) {
    walk(rootDir);
  }

  return results.sort();
}

type WarningRecorder = {
  logger: { warn: (message: string) => void };
  warnings: string[];
};

function createWarningRecorder(): WarningRecorder {
  const warnings: string[] = [];
  return {
    warnings,
    logger: {
      warn(message: string) {
        warnings.push(message);
      },
    },
  };
}

beforeEach(() => {
  tempDirs = [];
  originalOpenCodeConfigDir = process.env.OPENCODE_CONFIG_DIR;
  originalXdgConfigHome = process.env.XDG_CONFIG_HOME;
  delete process.env.OPENCODE_CONFIG_DIR;
  delete process.env.XDG_CONFIG_HOME;
});

afterEach(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  tempDirs = [];
  if (originalOpenCodeConfigDir === undefined) {
    delete process.env.OPENCODE_CONFIG_DIR;
  } else {
    process.env.OPENCODE_CONFIG_DIR = originalOpenCodeConfigDir;
  }
  if (originalXdgConfigHome === undefined) {
    delete process.env.XDG_CONFIG_HOME;
  } else {
    process.env.XDG_CONFIG_HOME = originalXdgConfigHome;
  }
});

describe('parseNativeSkillMarkdown', () => {
  it('returns name, description, and body for valid frontmatter', () => {
    const parsed = parseNativeSkillMarkdown('/tmp/sample/SKILL.md', VALID_SKILL);

    expect(parsed).toBeDefined();
    expect(parsed!.name).toBe('sample-skill');
    expect(parsed!.description).toBe('Sample description');
    expect(parsed!.content).toContain('# Sample Skill');
    expect(parsed!.content).toContain('Body content.');
  });

  it('accepts an unquoted colon value through fallback sanitization', () => {
    const parsed = parseNativeSkillMarkdown('/tmp/fallback/SKILL.md', FALLBACK_SKILL);

    expect(parsed).toBeDefined();
    expect(parsed!.name).toBe('fallback-skill');
    expect(parsed!.description).toBe('Value: with colon');
  });

  it('retries fallback sanitization when initial parsing returns non-string metadata', () => {
    const parsed = parseNativeSkillMarkdown('/tmp/fallback-type-mismatch/SKILL.md', FALLBACK_TYPE_MISMATCH_SKILL);

    expect(parsed).toBeDefined();
    expect(parsed!.name).toBe('fallback-type-mismatch-skill');
    expect(parsed!.description).toBe('{value: with colon}');
  });

  it('returns undefined and warns when frontmatter is invalid', () => {
    const recorder = createWarningRecorder();
    const parsed = parseNativeSkillMarkdown('/tmp/broken/SKILL.md', INVALID_SKILL, recorder.logger);

    expect(parsed).toBeUndefined();
    expect(recorder.warnings).toHaveLength(1);
    expect(recorder.warnings[0]).toContain('Skipping native skill');
    expect(recorder.warnings[0]).toContain('/tmp/broken/SKILL.md');
  });

  it('uses the parsed frontmatter name instead of the directory name', () => {
    const parsed = parseNativeSkillMarkdown(
      '/tmp/directory-name/SKILL.md',
      `---
name: parsed-name
description: Parsed description
---
# Parsed
`,
    );

    expect(parsed).toBeDefined();
    expect(parsed!.name).toBe('parsed-name');
  });

  it('parses the packaged context-engineering skill name and on-demand description', () => {
    const skillPath = path.join(resolvePackagedSkillsDir(), 'context-engineering', 'SKILL.md');
    const content = fs.readFileSync(skillPath, 'utf8');
    const parsed = parseNativeSkillMarkdown(skillPath, content);

    expect(parsed).toBeDefined();
    expect(parsed!.name).toBe('context-engineering');
    expect(parsed!.description.startsWith('Use when ')).toBe(true);
    expect(parsed!.description).toContain('Agent Hive');
    expect(parsed!.content).toContain('untrusted knowledge');
    expect(parsed!.content).toContain('Foragers and reviewers write feature and project context through that hash check');
  });
});

describe('resolvePackagedSkillsDir', () => {
  it('finds packages/opencode-hive/skills from a source module URL', () => {
    const root = createTempDir();
    const modulePath = path.join(root, 'packages', 'opencode-hive', 'src', 'skills', 'native-materializer.ts');
    const skillsDir = path.join(root, 'packages', 'opencode-hive', 'skills');

    fs.mkdirSync(path.dirname(modulePath), { recursive: true });
    fs.writeFileSync(modulePath, '', 'utf8');
    fs.mkdirSync(skillsDir, { recursive: true });

    expect(resolvePackagedSkillsDir(new URL(`file://${modulePath}`))).toBe(skillsDir);
  });

  it('finds sibling skills from a bundled dist index.js URL', () => {
    const root = createTempDir();
    const modulePath = path.join(root, 'packages', 'opencode-hive', 'dist', 'index.js');
    const skillsDir = path.join(root, 'packages', 'opencode-hive', 'skills');

    fs.mkdirSync(path.dirname(modulePath), { recursive: true });
    fs.writeFileSync(modulePath, '', 'utf8');
    fs.mkdirSync(skillsDir, { recursive: true });

    expect(resolvePackagedSkillsDir(new URL(`file://${modulePath}`))).toBe(skillsDir);
  });
});

describe('prepareNativeHiveSkills - materialization behavior', () => {
  it('copies each complete packaged writing and visual skill', async () => {
    const worktree = createTempDir();
    const home = path.join(worktree, 'home');
    const names = ['unslop', 'stop-design-slop', 'writing-for-humans', 'stop-slop', 'humanizer'];
    const options = {
      packagedSkillsDir: resolvePackagedSkillsDir(),
      env: { HOME: home, OPENCODE_CONFIG_DIR: path.join(home, '.config/opencode'), OPENCODE_DISABLE_EXTERNAL_SKILLS: '0' },
    };
    const after = await prepareNativeHiveSkills(options);
    expect(after.materializedPath).toBeDefined();
    // The retired router is neither discovered nor materialized.
    expect(after.skillsByName.has('writing-policy')).toBe(false);
    expect(fs.existsSync(path.join(after.materializedPath!, 'writing-policy'))).toBe(false);
    for (const name of [...names, 'code-design-principles', 'how', 'why']) {
      expect(after.skillsByName.has(name)).toBe(true);
      const source = path.join(options.packagedSkillsDir, name);
      const installed = path.join(after.materializedPath!, name);
      const files = listRelativeFiles(source);
      expect(listRelativeFiles(installed)).toEqual(files);
      for (const file of files) {
        expect(fs.readFileSync(path.join(installed, file))).toEqual(fs.readFileSync(path.join(source, file)));
      }
    }
  });

  it('delivers each pointed reference inside its materialized skill directory', async () => {
    // Presence and pointer resolution only: that a consumer selects and reads the reference is shown by the
    // installed-package wiring run and judged qualitatively, not by this materialization check.
    const pointed = [
      ['dispatching-parallel-agents', 'launch-examples.md'],
      ['parallel-exploration', 'research-examples.md'],
      ['executing-plans', 'task-milestones.md'],
      ['writing-plans', 'verification-planning.md'],
      ['context-engineering', 'mutation-and-recovery.md'],
      ['systematic-debugging', 'diagnostic-techniques.md'],
      ['project-verification', 'formal-verification.md'],
      ['test-quality', 'suite-audit.md'],
      ['writing-for-humans', 'examples.md'],
      ['test-quality', 'prune.md'],
      ['complexity-review', 'codebase-audit.md'],
      ['security-audit', 'vuln-classes.md'],
      ['security-audit', 'local-pentest.md'],
      ['black-box-testing', 'adoption.md'],
      ['black-box-testing', 'migration.md'],
      ['black-box-testing', 'expected-file-example.md'],
      ['grilling', 'question-turn-example.md'],
    ];
    const worktree = createTempDir();
    const result = await prepareNativeHiveSkills({ packagedSkillsDir: resolvePackagedSkillsDir(), env: { HOME: worktree } });
    for (const [skill, file] of pointed) {
      const dir = path.join(result.materializedPath!, skill);
      expect(fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8'), `${skill}`).toContain(`](references/${file})`);
      const resolved = path.resolve(dir, 'references', file);
      expect(resolved.startsWith(dir + path.sep), `${skill}`).toBe(true);
      expect(fs.readFileSync(resolved, 'utf8'), `${skill}/${file}`).not.toContain('hive-host');
    }
  });

  it('copies whole eligible skill directories, including support files', async () => {
    const worktree = createTempDir();
    const bundledSkillsDir = path.join(worktree, 'fixtures', 'bundled-skills');
    const skillDir = createBundledSkillDir(bundledSkillsDir, 'copy-me');

    createSkillFile(skillDir, 'reference/example.md', '# Reference\n');

    const result = await prepareNativeHiveSkills({
      packagedSkillsDir: bundledSkillsDir,
      env: { HOME: worktree },
    });

    expect(result.materializedPath).toBeDefined();
    expect(result.skillsByName.has('copy-me')).toBe(true);
    expect(listRelativeFiles(result.materializedPath!)).toEqual([
      'copy-me/SKILL.md',
      'copy-me/reference/example.md',
    ]);
  });

  it('uses nested support-file bytes in the materialized cache identity', async () => {
    const worktree = createTempDir();
    const bundledSkillsDir = path.join(worktree, 'fixtures', 'bundled-skills');
    const skillDir = createBundledSkillDir(bundledSkillsDir, 'cache-me');
    const supportFile = createSkillFile(skillDir, 'reference/nested/example.md', '# First version\n');

    const firstResult = await prepareNativeHiveSkills({
      packagedSkillsDir: bundledSkillsDir,
      env: { HOME: worktree },
    });

    fs.writeFileSync(supportFile, '# Second version\n', 'utf8');

    const secondResult = await prepareNativeHiveSkills({
      packagedSkillsDir: bundledSkillsDir,
      env: { HOME: worktree },
    });

    expect(secondResult.materializedPath).not.toBe(firstResult.materializedPath);
    expect(
      fs.readFileSync(path.join(secondResult.materializedPath!, 'cache-me', 'reference', 'nested', 'example.md'), 'utf8'),
    ).toBe('# Second version\n');
  });

  it('publishes copied bytes under their own cache identity when the source changes at the copy boundary', async () => {
    const worktree = createTempDir();
    const bundledSkillsDir = path.join(worktree, 'fixtures', 'bundled-skills');
    const skillDir = createBundledSkillDir(bundledSkillsDir, 'cache-me');
    const supportFile = createSkillFile(skillDir, 'reference/example.md', 'before\n');
    const originalCp = fsp.cp;
    let mutated = false;
    const cpSpy = spyOn(fsp, 'cp').mockImplementation(async (...args: Parameters<typeof fsp.cp>) => {
      if (!mutated) {
        mutated = true;
        fs.writeFileSync(supportFile, 'after\n', 'utf8');
      }
      return originalCp(...args);
    });

    let firstResult: Awaited<ReturnType<typeof prepareNativeHiveSkills>>;
    try {
      firstResult = await prepareNativeHiveSkills({
        packagedSkillsDir: bundledSkillsDir,
        env: { HOME: worktree },
      });
    } finally {
      cpSpy.mockRestore();
    }

    const secondResult = await prepareNativeHiveSkills({
      packagedSkillsDir: bundledSkillsDir,
      env: { HOME: worktree },
    });

    expect(
      fs.readFileSync(path.join(firstResult.materializedPath!, 'cache-me', 'reference', 'example.md'), 'utf8'),
    ).toBe('after\n');
    expect(firstResult.materializedPath).toBe(secondResult.materializedPath);
  });

  it('uses staged SKILL.md metadata and body when they change at the copy boundary', async () => {
    const worktree = createTempDir();
    const bundledSkillsDir = path.join(worktree, 'fixtures', 'bundled-skills');
    const skillDir = createBundledSkillDir(bundledSkillsDir, 'metadata-skill', 'metadata-skill', 'Before description');
    const skillPath = path.join(skillDir, 'SKILL.md');
    const stagedContent = `---
name: metadata-skill
description: After description
---
# After body
`;
    const originalCp = fsp.cp;
    const cpSpy = spyOn(fsp, 'cp').mockImplementation(async (...args: Parameters<typeof fsp.cp>) => {
      fs.writeFileSync(skillPath, stagedContent, 'utf8');
      return originalCp(...args);
    });

    let firstResult: Awaited<ReturnType<typeof prepareNativeHiveSkills>>;
    try {
      firstResult = await prepareNativeHiveSkills({
        packagedSkillsDir: bundledSkillsDir,
        env: { HOME: worktree },
      });
    } finally {
      cpSpy.mockRestore();
    }

    const secondResult = await prepareNativeHiveSkills({
      packagedSkillsDir: bundledSkillsDir,
      env: { HOME: worktree },
    });
    const firstSkill = firstResult.skillsByName.get('metadata-skill');
    const secondSkill = secondResult.skillsByName.get('metadata-skill');

    expect(fs.readFileSync(path.join(firstResult.materializedPath!, 'metadata-skill', 'SKILL.md'), 'utf8'))
      .toBe(stagedContent);
    expect(firstSkill).toMatchObject({
      name: 'metadata-skill',
      description: 'After description',
      content: '# After body\n',
    });
    expect(firstSkill).toEqual(secondSkill);
    expect(firstResult.materializedPath).toBe(secondResult.materializedPath);
  });

  it('rejects a staged skill name changed to a native conflict before publication', async () => {
    const homeDir = createTempDir();
    const bundledSkillsDir = path.join(homeDir, 'fixtures', 'bundled-skills');
    const nativeSkillsDir = path.join(homeDir, 'native-skills');
    const opencodeConfigDir = path.join(homeDir, 'opencode-config');
    const generatedRoot = path.join(opencodeConfigDir, 'agent-hive', 'generated', 'opencode-skills');
    const foreignTempPath = path.join(generatedRoot, 'foreign.tmp-owner');
    const skillDir = createBundledSkillDir(bundledSkillsDir, 'renamed-skill', 'renamed-skill');
    const skillPath = path.join(skillDir, 'SKILL.md');
    createNativeSkill(nativeSkillsDir, 'native-conflict/SKILL.md', 'native-conflict');
    fs.mkdirSync(foreignTempPath, { recursive: true });

    const originalCp = fsp.cp;
    const cpSpy = spyOn(fsp, 'cp').mockImplementation(async (...args: Parameters<typeof fsp.cp>) => {
      fs.writeFileSync(skillPath, `---
name: native-conflict
description: Changed to a native conflict
---
# Changed name
`, 'utf8');
      return originalCp(...args);
    });

    try {
      await expect(
        prepareNativeHiveSkills({
          packagedSkillsDir: bundledSkillsDir,
          env: { HOME: homeDir, OPENCODE_CONFIG_DIR: opencodeConfigDir },
        }),
      ).rejects.toThrow(
        'Bundled skill source changed during materialization: expected name "renamed-skill" in folder "renamed-skill", staged name was "native-conflict".',
      );
    } finally {
      cpSpy.mockRestore();
    }

    expect(fs.readdirSync(generatedRoot)).toEqual(['foreign.tmp-owner']);
  });

  it('uses symlink targets in the materialized cache identity', async () => {
    const worktree = createTempDir();
    const bundledSkillsDir = path.join(worktree, 'fixtures', 'bundled-skills');
    const skillDir = createBundledSkillDir(bundledSkillsDir, 'linked-skill');
    const linkPath = path.join(skillDir, 'current-reference');

    createSkillFile(skillDir, 'references/first.md', '# Same content\n');
    createSkillFile(skillDir, 'references/second.md', '# Same content\n');
    fs.symlinkSync(path.join('references', 'first.md'), linkPath);

    const firstResult = await prepareNativeHiveSkills({
      packagedSkillsDir: bundledSkillsDir,
      env: { HOME: worktree },
    });

    fs.unlinkSync(linkPath);
    fs.symlinkSync(path.join('references', 'second.md'), linkPath);

    const secondResult = await prepareNativeHiveSkills({
      packagedSkillsDir: bundledSkillsDir,
      env: { HOME: worktree },
    });

    expect(secondResult.materializedPath).not.toBe(firstResult.materializedPath);
    expect(fs.readlinkSync(path.join(secondResult.materializedPath!, 'linked-skill', 'current-reference'))).toBe(
      path.join('references', 'second.md'),
    );
  });

  it('uses copied file mode bits in the materialized cache identity', async () => {
    const worktree = createTempDir();
    const bundledSkillsDir = path.join(worktree, 'fixtures', 'bundled-skills');
    const skillDir = createBundledSkillDir(bundledSkillsDir, 'executable-skill');
    const executablePath = createSkillFile(skillDir, 'scripts/run.sh', '#!/bin/sh\n');

    fs.chmodSync(executablePath, 0o644);
    const firstResult = await prepareNativeHiveSkills({
      packagedSkillsDir: bundledSkillsDir,
      env: { HOME: worktree },
    });

    fs.chmodSync(executablePath, 0o755);
    const secondResult = await prepareNativeHiveSkills({
      packagedSkillsDir: bundledSkillsDir,
      env: { HOME: worktree },
    });

    expect(secondResult.materializedPath).not.toBe(firstResult.materializedPath);
    expect(fs.statSync(path.join(secondResult.materializedPath!, 'executable-skill', 'scripts', 'run.sh')).mode & 0o777)
      .toBe(0o755);
  });

  it('uses empty directories in the materialized cache identity', async () => {
    const worktree = createTempDir();
    const bundledSkillsDir = path.join(worktree, 'fixtures', 'bundled-skills');
    const skillDir = createBundledSkillDir(bundledSkillsDir, 'empty-directory-skill');

    const firstResult = await prepareNativeHiveSkills({
      packagedSkillsDir: bundledSkillsDir,
      env: { HOME: worktree },
    });

    fs.mkdirSync(path.join(skillDir, 'empty-reference'));
    const secondResult = await prepareNativeHiveSkills({
      packagedSkillsDir: bundledSkillsDir,
      env: { HOME: worktree },
    });

    expect(secondResult.materializedPath).not.toBe(firstResult.materializedPath);
    expect(fs.statSync(path.join(secondResult.materializedPath!, 'empty-directory-skill', 'empty-reference')).isDirectory())
      .toBe(true);
  });

  it('rejects unsupported staged entries and removes its temporary directory', async () => {
    const homeDir = createTempDir();
    const bundledSkillsDir = path.join(homeDir, 'fixtures', 'bundled-skills');
    const opencodeConfigDir = path.join(homeDir, 'opencode-config');
    const generatedRoot = path.join(opencodeConfigDir, 'agent-hive', 'generated', 'opencode-skills');
    createBundledSkillDir(bundledSkillsDir, 'special-entry-skill');

    const originalCp = fsp.cp;
    const server = net.createServer();
    const cpSpy = spyOn(fsp, 'cp').mockImplementation(async (...args: Parameters<typeof fsp.cp>) => {
      await originalCp(...args);
      const destinationDir = String(args[1]);
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(path.join(destinationDir, 'local.socket'), resolve);
      });
    });

    try {
      await expect(
        prepareNativeHiveSkills({
          packagedSkillsDir: bundledSkillsDir,
          env: { HOME: homeDir, OPENCODE_CONFIG_DIR: opencodeConfigDir },
        }),
      ).rejects.toThrow('Unsupported bundled skill filesystem entry: special-entry-skill/local.socket');
    } finally {
      cpSpy.mockRestore();
      if (server.listening) {
        await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      }
    }

    expect(fs.readdirSync(generatedRoot).filter((entry) => entry.includes('.tmp-'))).toEqual([]);
  });

  it('removes only its temporary directory when staging fails', async () => {
    const homeDir = createTempDir();
    const bundledSkillsDir = path.join(homeDir, 'fixtures', 'bundled-skills');
    const opencodeConfigDir = path.join(homeDir, 'opencode-config');
    const generatedRoot = path.join(opencodeConfigDir, 'agent-hive', 'generated', 'opencode-skills');
    const foreignTempPath = path.join(generatedRoot, 'foreign.tmp-owner');
    createBundledSkillDir(bundledSkillsDir, 'copy-failure-skill');
    fs.mkdirSync(foreignTempPath, { recursive: true });

    const cpSpy = spyOn(fsp, 'cp').mockRejectedValue(new Error('injected copy failure'));
    try {
      await expect(
        prepareNativeHiveSkills({
          packagedSkillsDir: bundledSkillsDir,
          env: { HOME: homeDir, OPENCODE_CONFIG_DIR: opencodeConfigDir },
        }),
      ).rejects.toThrow('injected copy failure');
    } finally {
      cpSpy.mockRestore();
    }

    expect(fs.readdirSync(generatedRoot)).toEqual(['foreign.tmp-owner']);
  });

  it('excludes disabled Hive skills without affecting native path permissions', async () => {
    const worktree = createTempDir();
    const bundledSkillsDir = path.join(worktree, 'fixtures', 'bundled-skills');

    createBundledSkillDir(bundledSkillsDir, 'disabled-skill');
    createBundledSkillDir(bundledSkillsDir, 'enabled-skill');

    const result = await prepareNativeHiveSkills({
      packagedSkillsDir: bundledSkillsDir,
      disableSkills: ['disabled-skill'],
      env: { HOME: worktree },
    });

    expect(result.materializedPath).toBeDefined();
    expect(result.skillsByName.has('enabled-skill')).toBe(true);
    expect(result.skillsByName.has('disabled-skill')).toBe(false);
    expect(result.skipped).toContainEqual({ name: 'disabled-skill', reason: 'disabled' });
    expect(fs.readdirSync(result.materializedPath!)).toEqual(['enabled-skill']);
  });

  it('keeps old generated hash directories available for already-running sessions', async () => {
    const worktree = createTempDir();
    const bundledSkillsDir = path.join(worktree, 'fixtures', 'bundled-skills');
    const oldHashPath = path.join(worktree, '.config', 'opencode', 'agent-hive', 'generated', 'opencode-skills', 'old-hash');

    createBundledSkillDir(bundledSkillsDir, 'current-skill');
    createSkillFile(oldHashPath, 'old-skill/SKILL.md', `---
name: old-skill
description: Old generated skill
---
# Old Skill
`);

    const result = await prepareNativeHiveSkills({
      packagedSkillsDir: bundledSkillsDir,
      env: { HOME: worktree },
    });

    expect(result.materializedPath).toBeDefined();
    expect(fs.existsSync(path.join(oldHashPath, 'old-skill', 'SKILL.md'))).toBe(true);
  });

  it('reuses an existing generated hash directory without replacing it', async () => {
    const worktree = createTempDir();
    const bundledSkillsDir = path.join(worktree, 'fixtures', 'bundled-skills');

    createBundledSkillDir(bundledSkillsDir, 'current-skill');

    const firstResult = await prepareNativeHiveSkills({
      packagedSkillsDir: bundledSkillsDir,
      env: { HOME: worktree },
    });
    const sessionMarker = path.join(firstResult.materializedPath!, 'session-marker');
    fs.writeFileSync(sessionMarker, 'still in use', 'utf8');

    const secondResult = await prepareNativeHiveSkills({
      packagedSkillsDir: bundledSkillsDir,
      env: { HOME: worktree },
    });

    expect(secondResult.materializedPath).toBe(firstResult.materializedPath);
    expect(fs.existsSync(sessionMarker)).toBe(true);
  });

  it('uses the OpenCode config directory for an ordinary worktree', async () => {
    const homeDir = createTempDir();
    const worktree = path.join(homeDir, 'project');
    const bundledSkillsDir = path.join(homeDir, 'fixtures', 'bundled-skills');
    const opencodeConfigDir = path.join(homeDir, 'opencode-config');
    const expectedRoot = path.join(opencodeConfigDir, 'agent-hive', 'generated', 'opencode-skills');

    fs.mkdirSync(worktree, { recursive: true });
    createBundledSkillDir(bundledSkillsDir, 'safe-skill');

    const result = await prepareNativeHiveSkills({
      packagedSkillsDir: bundledSkillsDir,
      env: { HOME: homeDir, OPENCODE_CONFIG_DIR: opencodeConfigDir },
    });

    expect(result.materializedPath).toBeDefined();
    expect(result.materializedPath!.startsWith(`${expectedRoot}${path.sep}`)).toBe(true);
  });

  it('does not remove temporary materializations owned by another process', async () => {
    const homeDir = createTempDir();
    const bundledSkillsDir = path.join(homeDir, 'fixtures', 'bundled-skills');
    const opencodeConfigDir = path.join(homeDir, 'opencode-config');
    const generatedRoot = path.join(opencodeConfigDir, 'agent-hive', 'generated', 'opencode-skills');
    const foreignTempPath = path.join(generatedRoot, 'foreign-hash.tmp-999999-1');

    createBundledSkillDir(bundledSkillsDir, 'safe-skill');
    fs.mkdirSync(foreignTempPath, { recursive: true });

    await prepareNativeHiveSkills({
      directory: path.parse(process.cwd()).root,
      worktree: path.parse(process.cwd()).root,
      packagedSkillsDir: bundledSkillsDir,
      env: { HOME: homeDir, OPENCODE_CONFIG_DIR: opencodeConfigDir },
    });

    expect(fs.existsSync(foreignTempPath)).toBe(true);
  });

  it('converges concurrent same-hash materializations without owned temporary directories', async () => {
    const homeDir = createTempDir();
    const bundledSkillsDir = path.join(homeDir, 'fixtures', 'bundled-skills');
    const opencodeConfigDir = path.join(homeDir, 'opencode-config');
    const generatedRoot = path.join(opencodeConfigDir, 'agent-hive', 'generated', 'opencode-skills');
    const skillDir = createBundledSkillDir(bundledSkillsDir, 'concurrent-skill');
    createSkillFile(skillDir, 'reference/nested/example.md', '# Complete support file\n');
    const input = {
      packagedSkillsDir: bundledSkillsDir,
      env: { HOME: homeDir, OPENCODE_CONFIG_DIR: opencodeConfigDir },
    };

    const [firstResult, secondResult] = await Promise.all([
      prepareNativeHiveSkills(input),
      prepareNativeHiveSkills(input),
    ]);

    expect(secondResult.materializedPath).toBe(firstResult.materializedPath);
    expect(listRelativeFiles(firstResult.materializedPath!)).toEqual([
      'concurrent-skill/SKILL.md',
      'concurrent-skill/reference/nested/example.md',
    ]);
    expect(fs.readdirSync(generatedRoot).filter((entry) => entry.includes('.tmp-'))).toEqual([]);
  });

  it('accepts EPERM from rename when the destination directory exists', async () => {
    const homeDir = createTempDir();
    const bundledSkillsDir = path.join(homeDir, 'fixtures', 'bundled-skills');
    const opencodeConfigDir = path.join(homeDir, 'opencode-config');
    const generatedRoot = path.join(opencodeConfigDir, 'agent-hive', 'generated', 'opencode-skills');

    createBundledSkillDir(bundledSkillsDir, 'eperm-resilient-skill');

    // First call: determine the content-addressed hash path
    const firstResult = await prepareNativeHiveSkills({
      packagedSkillsDir: bundledSkillsDir,
      env: { HOME: homeDir, OPENCODE_CONFIG_DIR: opencodeConfigDir },
    });

    const materializedPath = firstResult.materializedPath!;
    expect(materializedPath.startsWith(generatedRoot)).toBe(true);

    // Delete hash dir so the second call tries to publish again
    fs.rmSync(materializedPath, { recursive: true });

    // Spy on rename: simulate a concurrent winner creating the destination
    // and the OS returning EPERM instead of EEXIST (Windows behavior)
    const originalRename = fsp.rename;
    const renameSpy = spyOn(fsp, 'rename').mockImplementation(
      async (src: string, dest: string) => {
        if (dest === materializedPath) {
          fs.mkdirSync(materializedPath, { recursive: true });
          const winnerMarker = path.join(materializedPath, 'winner-marker');
          fs.writeFileSync(winnerMarker, 'placed by concurrent winner', 'utf8');
          const err = new Error('permission denied') as NodeJS.ErrnoException;
          err.code = 'EPERM';
          throw err;
        }
        return originalRename(src, dest);
      },
    );

    try {
      const secondResult = await prepareNativeHiveSkills({
        packagedSkillsDir: bundledSkillsDir,
        env: { HOME: homeDir, OPENCODE_CONFIG_DIR: opencodeConfigDir },
      });

      // Must accept the race loss and reuse the winner's directory
      expect(secondResult.materializedPath).toBe(materializedPath);
      expect(fs.existsSync(path.join(materializedPath, 'winner-marker'))).toBe(true);
    } finally {
      renameSpy.mockRestore();
    }
  });

  it('rejects EPERM from rename when the destination directory does not exist and removes the temporary directory', async () => {
    const homeDir = createTempDir();
    const bundledSkillsDir = path.join(homeDir, 'fixtures', 'bundled-skills');
    const opencodeConfigDir = path.join(homeDir, 'opencode-config');
    const generatedRoot = path.join(opencodeConfigDir, 'agent-hive', 'generated', 'opencode-skills');

    createBundledSkillDir(bundledSkillsDir, 'eperm-reject-skill');

    const firstResult = await prepareNativeHiveSkills({
      packagedSkillsDir: bundledSkillsDir,
      env: { HOME: homeDir, OPENCODE_CONFIG_DIR: opencodeConfigDir },
    });

    const materializedPath = firstResult.materializedPath!;
    expect(materializedPath.startsWith(generatedRoot)).toBe(true);

    fs.rmSync(materializedPath, { recursive: true });

    const epermError = Object.assign(new Error('permission denied'), { code: 'EPERM' });
    const renameSpy = spyOn(fsp, 'rename').mockRejectedValue(epermError);

    try {
      await expect(
        prepareNativeHiveSkills({
          packagedSkillsDir: bundledSkillsDir,
          env: { HOME: homeDir, OPENCODE_CONFIG_DIR: opencodeConfigDir },
        }),
      ).rejects.toThrow(epermError);
    } finally {
      renameSpy.mockRestore();
    }

    expect(fs.readdirSync(generatedRoot).filter((entry) => entry.includes('.tmp-'))).toEqual([]);
  });
});

describe('prepareNativeHiveSkills - warm cache', () => {
  type PreparedResult = Awaited<ReturnType<typeof prepareNativeHiveSkills>>;

  function setupRichSkill() {
    const worktree = createTempDir();
    const bundledSkillsDir = path.join(worktree, 'fixtures', 'bundled-skills');
    const skillDir = createBundledSkillDir(bundledSkillsDir, 'host-skill');
    const nestedGuide = createSkillFile(
      skillDir,
      'guides/css/layout.md',
      'Layout\n',
    );
    const script = createSkillFile(skillDir, 'scripts/run.sh', '#!/bin/sh\necho run\n');
    fs.chmodSync(script, 0o755);
    fs.mkdirSync(path.join(skillDir, 'empty-reference'));
    createSkillFile(skillDir, 'references/first.md', '# First\n');
    createSkillFile(skillDir, 'references/second.md', '# Second\n');
    const link = path.join(skillDir, 'current-reference');
    fs.symlinkSync(path.join('references', 'first.md'), link);
    createBundledSkillDir(bundledSkillsDir, 'plain-skill');
    return { worktree, bundledSkillsDir, skillDir, nestedGuide, script, link };
  }

  const prepare = (worktree: string, bundledSkillsDir: string) =>
    prepareNativeHiveSkills({ packagedSkillsDir: bundledSkillsDir, env: { HOME: worktree } });

  function generatedRootOf(worktree: string): string {
    return path.join(worktree, '.config', 'opencode', 'agent-hive', 'generated', 'opencode-skills');
  }

  async function prepareWithStagingSpies(run: () => Promise<PreparedResult>) {
    const cpSpy = spyOn(fsp, 'cp');
    const rmSpy = spyOn(fsp, 'rm');
    const mkdirSpy = spyOn(fsp, 'mkdir');
    try {
      const result = await run();
      return {
        result,
        cpCalls: cpSpy.mock.calls.length,
        rmCalls: rmSpy.mock.calls.length,
        tempMkdirs: mkdirSpy.mock.calls.filter((call) => String(call[0]).includes('.tmp-')).length,
      };
    } finally {
      cpSpy.mockRestore();
      rmSpy.mockRestore();
      mkdirSpy.mockRestore();
    }
  }

  it('reuses a warm cache directory without staging, copying or removing anything', async () => {
    const { worktree, bundledSkillsDir } = setupRichSkill();

    const cold = await prepareWithStagingSpies(() => prepare(worktree, bundledSkillsDir));
    expect(cold.cpCalls).toBeGreaterThan(0);
    const sessionMarker = path.join(cold.result.materializedPath!, 'session-marker');
    fs.writeFileSync(sessionMarker, 'still in use', 'utf8');

    const warm = await prepareWithStagingSpies(() => prepare(worktree, bundledSkillsDir));

    expect(warm.cpCalls).toBe(0);
    expect(warm.rmCalls).toBe(0);
    expect(warm.tempMkdirs).toBe(0);
    expect(warm.result.materializedPath).toBe(cold.result.materializedPath);
    expect(warm.result.skillsByName).toEqual(cold.result.skillsByName);
    expect(fs.readFileSync(sessionMarker, 'utf8')).toBe('still in use');
    expect(fs.readdirSync(generatedRootOf(worktree)).filter((entry) => entry.includes('.tmp-'))).toEqual([]);
  });

  it('predicts the staged hash of every packaged skill', async () => {
    const homeDir = createTempDir();
    const opencodeConfigDir = path.join(homeDir, 'opencode-config');
    const generatedRoot = path.join(opencodeConfigDir, 'agent-hive', 'generated', 'opencode-skills');
    const input = {
      packagedSkillsDir: resolvePackagedSkillsDir(),
      env: { HOME: homeDir, OPENCODE_CONFIG_DIR: opencodeConfigDir },
    };

    const cold = await prepareWithStagingSpies(() => prepareNativeHiveSkills(input));
    const warm = await prepareWithStagingSpies(() => prepareNativeHiveSkills(input));

    expect(cold.cpCalls).toBeGreaterThan(0);
    expect(cold.result.skillsByName.size).toBeGreaterThan(0);
    // A warm hit means the in-memory prediction matched the hash of the staged copy.
    expect(warm.cpCalls).toBe(0);
    expect(warm.tempMkdirs).toBe(0);
    expect(warm.result.materializedPath).toBe(cold.result.materializedPath);
    expect(warm.result.skillsByName).toEqual(cold.result.skillsByName);
    expect(fs.readdirSync(generatedRoot).filter((entry) => entry.includes('.tmp-'))).toEqual([]);
  });

  it('stages a skill whose SKILL.md links to a sibling file', async () => {
    const worktree = createTempDir();
    const bundledSkillsDir = path.join(worktree, 'fixtures', 'bundled-skills');
    const skillDir = createBundledSkillDir(bundledSkillsDir, 'host-skill');
    fs.renameSync(path.join(skillDir, 'SKILL.md'), path.join(skillDir, 'body.md'));
    fs.symlinkSync('body.md', path.join(skillDir, 'SKILL.md'));

    const first = await prepareWithStagingSpies(() => prepare(worktree, bundledSkillsDir));
    // The prediction does not model a linked SKILL.md, so every run stages a copy and lands on the same hash.
    const second = await prepareWithStagingSpies(() => prepare(worktree, bundledSkillsDir));
    expect(first.cpCalls).toBeGreaterThan(0);
    expect(second.cpCalls).toBeGreaterThan(0);
    expect(second.result.materializedPath).toBe(first.result.materializedPath);

    const staged = path.join(second.result.materializedPath!, 'host-skill');
    expect(fs.lstatSync(path.join(staged, 'SKILL.md')).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(path.join(staged, 'SKILL.md'), 'utf8')).toContain('Template for host-skill.');
    expect(second.result.skillsByName.get('host-skill')?.content).toContain('Template for host-skill.');
    expect(second.result.skillsByName.get('host-skill')?.content).not.toContain('hive-host');
    expect(fs.readdirSync(generatedRootOf(worktree)).filter((entry) => entry.includes('.tmp-'))).toEqual([]);
  });

  it.each([
    ['a nested Markdown edit', ({ nestedGuide }: ReturnType<typeof setupRichSkill>) => fs.appendFileSync(nestedGuide, 'More layout\n')],
    ['a mode change', ({ script }: ReturnType<typeof setupRichSkill>) => fs.chmodSync(script, 0o700)],
    ['a symlink retarget', ({ link }: ReturnType<typeof setupRichSkill>) => {
      fs.unlinkSync(link);
      fs.symlinkSync(path.join('references', 'second.md'), link);
    }],
    ['a new empty directory', ({ skillDir }: ReturnType<typeof setupRichSkill>) => fs.mkdirSync(path.join(skillDir, 'another-empty'))],
  ])('misses the warm cache and stages a new copy after %s', async (_name, mutate) => {
    const fixture = setupRichSkill();
    const first = await prepare(fixture.worktree, fixture.bundledSkillsDir);

    mutate(fixture);
    const second = await prepareWithStagingSpies(() => prepare(fixture.worktree, fixture.bundledSkillsDir));

    expect(second.cpCalls).toBeGreaterThan(0);
    expect(second.result.materializedPath).not.toBe(first.materializedPath);
    expect(fs.existsSync(path.join(first.materializedPath!, 'host-skill', 'SKILL.md'))).toBe(true);
    expect(fs.readdirSync(generatedRootOf(fixture.worktree)).filter((entry) => entry.includes('.tmp-'))).toEqual([]);

    const third = await prepareWithStagingSpies(() => prepare(fixture.worktree, fixture.bundledSkillsDir));
    expect(third.cpCalls).toBe(0);
    expect(third.result.materializedPath).toBe(second.result.materializedPath);
  });
});
