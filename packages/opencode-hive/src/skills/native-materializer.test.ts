import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { OPENCODE_V1_PROFILE, createHostProfile, type HostProfile } from '../runtime/host-profile.js';
import { renderHostMarkdown } from './host-renderer.js';
import {
  parseNativeSkillMarkdown,
  prepareNativeHiveSkills as prepareNativeHiveSkillsForHost,
  resolvePackagedSkillsDir,
  type PrepareNativeHiveSkillsInput,
} from './native-materializer.js';

// Most cases exercise discovery, conflicts and caching, which do not depend on the host; they run as OpenCode v1.
const prepareNativeHiveSkills = (input: Omit<PrepareNativeHiveSkillsInput, 'host'> & { host?: HostProfile }) =>
  prepareNativeHiveSkillsForHost({ host: OPENCODE_V1_PROFILE, ...input });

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
  it('supports the writing and visual family cutover without overriding native copies and copies the complete packaged families', async () => {
    const worktree = createTempDir();
    const home = path.join(worktree, 'home');
    const names = ['unslop', 'stop-design-slop', 'writing-for-humans', 'stop-slop', 'humanizer'];
    const localFiles = names.map((name) => createNativeSkill(home, `.agents/skills/${name}/SKILL.md`, name));
    const options = {
      directory: worktree,
      worktree,
      packagedSkillsDir: resolvePackagedSkillsDir(),
      env: { HOME: home, OPENCODE_CONFIG_DIR: path.join(home, '.config/opencode'), OPENCODE_DISABLE_EXTERNAL_SKILLS: '0' },
    };
    const before = await prepareNativeHiveSkills(options);
    for (const [index, name] of names.entries()) {
      expect(before.nativeSkillsByName.has(name)).toBe(true);
      expect(before.skillsByName.has(name)).toBe(false);
      expect(fs.readFileSync(localFiles[index], 'utf8')).toContain(`description: Native ${name}`);
      fs.rmSync(path.dirname(localFiles[index]), { recursive: true });
    }
    const after = await prepareNativeHiveSkills(options);
    expect(after.materializedPath).toBeDefined();
    // The retired router is neither discovered nor materialized.
    expect(after.skillsByName.has('writing-policy')).toBe(false);
    expect(after.nativeSkillsByName.has('writing-policy')).toBe(false);
    expect(fs.existsSync(path.join(after.materializedPath!, 'writing-policy'))).toBe(false);
    for (const name of [...names, 'code-design-principles', 'how', 'why']) {
      expect(after.nativeSkillsByName.has(name)).toBe(false);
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

  it('does not require bundled reviewer support files from a minimal override or disabled skill', async () => {
    const worktree = createTempDir();
    const home = path.join(worktree, 'home');
    const auditGuidance = 'Audit the named suite against product outcomes and independent oracles. Report duplicate failure modes with source and test anchors, preserve unique coverage, and recommend keep, rewrite, fold, or remove without editing tests.';
    const native = createSkillFile(home, '.agents/skills/test-quality/SKILL.md', `---\nname: test-quality\ndescription: Audit suite outcomes and duplicate coverage.\n---\n\n${auditGuidance}\n`);
    const result = await prepareNativeHiveSkills({
      directory: worktree,
      worktree,
      packagedSkillsDir: resolvePackagedSkillsDir(),
      disableSkills: ['adversarial-review'],
      env: { HOME: home, OPENCODE_CONFIG_DIR: path.join(home, '.config/opencode'), OPENCODE_DISABLE_EXTERNAL_SKILLS: '0' },
    });
    expect(result.nativeSkillsByName.get('test-quality')).toMatchObject({ source: native });
    expect(result.nativeSkillsByName.get('test-quality')!.content).toContain(auditGuidance);
    expect(result.skillsByName.has('test-quality')).toBe(false);
    expect(result.skillsByName.has('adversarial-review')).toBe(false);
    expect(fs.existsSync(path.join(path.dirname(native), 'references/suite-audit.md'))).toBe(false);
    expect(listRelativeFiles(result.materializedPath!).some((file) => file.startsWith('test-quality/') || file.startsWith('adversarial-review/'))).toBe(false);
  });

  it('delivers each pointed reference inside its materialized skill directory on both hosts', async () => {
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
      ['security-audit', 'vuln-classes.md'],
      ['security-audit', 'local-pentest.md'],
      ['black-box-testing', 'adoption.md'],
      ['black-box-testing', 'migration.md'],
      ['black-box-testing', 'expected-file-example.md'],
      ['grilling', 'question-turn-example.md'],
    ];
    for (const host of [OPENCODE_V1_PROFILE, createHostProfile('opencode-v2')]) {
      const worktree = createTempDir();
      const result = await prepareNativeHiveSkills({ directory: worktree, worktree, packagedSkillsDir: resolvePackagedSkillsDir(), env: { HOME: worktree }, host });
      for (const [skill, file] of pointed) {
        const dir = path.join(result.materializedPath!, skill);
        expect(fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8'), `${host.host}/${skill}`).toContain(`](references/${file})`);
        const resolved = path.resolve(dir, 'references', file);
        expect(resolved.startsWith(dir + path.sep), `${host.host}/${skill}`).toBe(true);
        expect(fs.readFileSync(resolved, 'utf8'), `${host.host}/${skill}/${file}`).not.toContain('hive-host');
      }
    }
  });

  it('leaves no packaged reference behind a same-name override and never selects a stale generated copy', async () => {
    const worktree = createTempDir();
    const home = path.join(worktree, 'home');
    const configDir = path.join(home, '.config/opencode');
    const native = createNativeSkill(home, '.agents/skills/executing-plans/SKILL.md', 'executing-plans');
    const staleDir = path.join(configDir, 'agent-hive', 'generated', 'opencode-skills', 'stale-hash');
    const staleReference = createSkillFile(staleDir, 'executing-plans/references/task-milestones.md', '# Stale copy\n');
    createSkillFile(staleDir, 'executing-plans/SKILL.md', '---\nname: executing-plans\ndescription: Stale copy\n---\n# Stale\n');

    const result = await prepareNativeHiveSkills({
      directory: worktree,
      worktree,
      packagedSkillsDir: resolvePackagedSkillsDir(),
      env: { HOME: home, OPENCODE_CONFIG_DIR: configDir, OPENCODE_DISABLE_EXTERNAL_SKILLS: '0' },
    });

    // The user's skill is the only executing-plans in play, and it carries no reference.
    expect(result.nativeSkillsByName.has('executing-plans')).toBe(true);
    expect(result.skillsByName.has('executing-plans')).toBe(false);
    expect(fs.existsSync(path.join(path.dirname(native), 'references'))).toBe(false);
    expect(listRelativeFiles(result.materializedPath!).some((file) => file.startsWith('executing-plans/'))).toBe(false);
    // Other packaged skills still ship their references, so the override affects only the overridden name.
    expect(fs.existsSync(path.join(result.materializedPath!, 'context-engineering', 'references', 'mutation-and-recovery.md'))).toBe(true);
    // The stale generated copy is neither a skill path nor modified or pruned.
    expect(result.skillPaths).not.toContain(staleDir);
    expect(result.skillPaths.every((skillPath) => !skillPath.startsWith(staleDir))).toBe(true);
    expect(fs.readFileSync(staleReference, 'utf8')).toBe('# Stale copy\n');
  });

  it('copies whole eligible skill directories, including support files', async () => {
    const worktree = createTempDir();
    const directory = worktree;
    const bundledSkillsDir = path.join(worktree, 'fixtures', 'bundled-skills');
    const skillDir = createBundledSkillDir(bundledSkillsDir, 'copy-me');

    createSkillFile(skillDir, 'reference/example.md', '# Reference\n');

    const result = await prepareNativeHiveSkills({
      directory,
      worktree,
      packagedSkillsDir: bundledSkillsDir,
      env: { HOME: worktree },
    });

    expect(result.urlScanComplete).toBe(true);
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
      directory: worktree,
      worktree,
      packagedSkillsDir: bundledSkillsDir,
      env: { HOME: worktree },
    });

    fs.writeFileSync(supportFile, '# Second version\n', 'utf8');

    const secondResult = await prepareNativeHiveSkills({
      directory: worktree,
      worktree,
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
        directory: worktree,
        worktree,
        packagedSkillsDir: bundledSkillsDir,
        env: { HOME: worktree },
      });
    } finally {
      cpSpy.mockRestore();
    }

    const secondResult = await prepareNativeHiveSkills({
      directory: worktree,
      worktree,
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
        directory: worktree,
        worktree,
        packagedSkillsDir: bundledSkillsDir,
        env: { HOME: worktree },
      });
    } finally {
      cpSpy.mockRestore();
    }

    const secondResult = await prepareNativeHiveSkills({
      directory: worktree,
      worktree,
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
          directory: homeDir,
          worktree: homeDir,
          packagedSkillsDir: bundledSkillsDir,
          env: { HOME: homeDir, OPENCODE_CONFIG_DIR: opencodeConfigDir },
          opencodeConfig: { skills: { paths: [nativeSkillsDir] } },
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
      directory: worktree,
      worktree,
      packagedSkillsDir: bundledSkillsDir,
      env: { HOME: worktree },
    });

    fs.unlinkSync(linkPath);
    fs.symlinkSync(path.join('references', 'second.md'), linkPath);

    const secondResult = await prepareNativeHiveSkills({
      directory: worktree,
      worktree,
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
      directory: worktree,
      worktree,
      packagedSkillsDir: bundledSkillsDir,
      env: { HOME: worktree },
    });

    fs.chmodSync(executablePath, 0o755);
    const secondResult = await prepareNativeHiveSkills({
      directory: worktree,
      worktree,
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
      directory: worktree,
      worktree,
      packagedSkillsDir: bundledSkillsDir,
      env: { HOME: worktree },
    });

    fs.mkdirSync(path.join(skillDir, 'empty-reference'));
    const secondResult = await prepareNativeHiveSkills({
      directory: worktree,
      worktree,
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
          directory: homeDir,
          worktree: homeDir,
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
          directory: homeDir,
          worktree: homeDir,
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
    const userSkillRoot = path.join(worktree, 'user-skills');

    createBundledSkillDir(bundledSkillsDir, 'disabled-skill');
    createBundledSkillDir(bundledSkillsDir, 'enabled-skill');
    createNativeSkill(userSkillRoot, 'native-skill/SKILL.md', 'native-skill');

    const result = await prepareNativeHiveSkills({
      directory: worktree,
      worktree,
      packagedSkillsDir: bundledSkillsDir,
      disableSkills: ['disabled-skill'],
      env: { HOME: worktree },
      opencodeConfig: {
        skills: {
          paths: [userSkillRoot],
        },
      },
    });

    expect(result.materializedPath).toBeDefined();
    expect(result.skillsByName.has('enabled-skill')).toBe(true);
    expect(result.skillsByName.has('disabled-skill')).toBe(false);
    expect(result.skipped).toContainEqual({ name: 'disabled-skill', reason: 'disabled' });
    expect(result.skillPaths).toContain(userSkillRoot);
    expect(fs.readdirSync(result.materializedPath!)).toEqual(['enabled-skill']);
  });

  it('reuses output identity when only exclusion reporting changes', async () => {
    const worktree = createTempDir();
    const bundledSkillsDir = path.join(worktree, 'fixtures', 'bundled-skills');
    const userSkillRoot = path.join(worktree, 'user-skills');

    createBundledSkillDir(bundledSkillsDir, 'included-skill');
    createBundledSkillDir(bundledSkillsDir, 'excluded-skill');
    const conflictSource = createNativeSkill(userSkillRoot, 'excluded-skill/SKILL.md', 'excluded-skill');

    const firstResult = await prepareNativeHiveSkills({
      directory: worktree,
      worktree,
      packagedSkillsDir: bundledSkillsDir,
      env: { HOME: worktree },
      opencodeConfig: { skills: { paths: [userSkillRoot] } },
    });
    const secondResult = await prepareNativeHiveSkills({
      directory: worktree,
      worktree,
      packagedSkillsDir: bundledSkillsDir,
      disableSkills: ['excluded-skill'],
      env: { HOME: worktree },
      opencodeConfig: { skills: { paths: [userSkillRoot] } },
    });

    expect(secondResult.materializedPath).toBe(firstResult.materializedPath);
    expect(firstResult.skipped).toContainEqual({
      name: 'excluded-skill',
      reason: 'conflict',
      source: conflictSource,
    });
    expect(secondResult.skipped).toContainEqual({ name: 'excluded-skill', reason: 'disabled' });
  });

  it('preserves user skill paths, removes stale Hive paths from config, and prepends the current generated path', async () => {
    const worktree = createTempDir();
    const bundledSkillsDir = path.join(worktree, 'fixtures', 'bundled-skills');
    const userPathOne = path.join(worktree, 'user-path-one');
    const userPathTwo = path.join(worktree, 'user-path-two');
    const staleHivePath = path.join(worktree, '.hive', 'generated', 'opencode-skills', 'old-hash');
    const nearbyHivePath = path.join(worktree, '.hive', 'generated', 'user-skills');

    createBundledSkillDir(bundledSkillsDir, 'new-skill');
    fs.mkdirSync(userPathOne, { recursive: true });
    fs.mkdirSync(userPathTwo, { recursive: true });
    fs.mkdirSync(staleHivePath, { recursive: true });
    fs.mkdirSync(nearbyHivePath, { recursive: true });

    const result = await prepareNativeHiveSkills({
      directory: worktree,
      worktree,
      packagedSkillsDir: bundledSkillsDir,
      env: { HOME: worktree },
      opencodeConfig: {
        skills: {
          paths: [staleHivePath, nearbyHivePath, userPathOne, userPathTwo],
        },
      },
    });

    expect(result.materializedPath).toBeDefined();
    expect(result.skillPaths).toEqual([result.materializedPath!, nearbyHivePath, userPathOne, userPathTwo]);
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
      directory: worktree,
      worktree,
      packagedSkillsDir: bundledSkillsDir,
      env: { HOME: worktree },
      opencodeConfig: {
        skills: {
          paths: [oldHashPath],
        },
      },
    });

    expect(result.materializedPath).toBeDefined();
    expect(result.skillPaths).toEqual([result.materializedPath!]);
    expect(fs.existsSync(path.join(oldHashPath, 'old-skill', 'SKILL.md'))).toBe(true);
  });

  it('reuses an existing generated hash directory without replacing it', async () => {
    const worktree = createTempDir();
    const bundledSkillsDir = path.join(worktree, 'fixtures', 'bundled-skills');

    createBundledSkillDir(bundledSkillsDir, 'current-skill');

    const firstResult = await prepareNativeHiveSkills({
      directory: worktree,
      worktree,
      packagedSkillsDir: bundledSkillsDir,
      env: { HOME: worktree },
    });
    const sessionMarker = path.join(firstResult.materializedPath!, 'session-marker');
    fs.writeFileSync(sessionMarker, 'still in use', 'utf8');

    const secondResult = await prepareNativeHiveSkills({
      directory: worktree,
      worktree,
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
      directory: worktree,
      worktree,
      packagedSkillsDir: bundledSkillsDir,
      env: { HOME: homeDir, OPENCODE_CONFIG_DIR: opencodeConfigDir },
    });

    expect(result.materializedPath).toBeDefined();
    expect(result.materializedPath!.startsWith(`${expectedRoot}${path.sep}`)).toBe(true);
    expect(result.skillPaths[0]).toBe(result.materializedPath!);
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
      directory: homeDir,
      worktree: homeDir,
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
      directory: homeDir,
      worktree: homeDir,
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
        directory: homeDir,
        worktree: homeDir,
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
      directory: homeDir,
      worktree: homeDir,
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
          directory: homeDir,
          worktree: homeDir,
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

describe('prepareNativeHiveSkills - native discovery parity', () => {
  it('detects conflicts in project .opencode/skills and .opencode/skill using parsed skill names', async () => {
    const worktree = createTempDir();
    const directory = path.join(worktree, 'apps', 'nested');
    const bundledSkillsDir = path.join(worktree, 'fixtures', 'bundled-skills');

    fs.mkdirSync(directory, { recursive: true });
    createBundledSkillDir(bundledSkillsDir, 'bundled-directory', 'frontmatter-conflict');
    createNativeSkill(worktree, '.opencode/skills/alpha/SKILL.md', 'frontmatter-conflict');
    createNativeSkill(worktree, '.opencode/skill/beta/SKILL.md', 'other-conflict');

    const result = await prepareNativeHiveSkills({
      directory,
      worktree,
      packagedSkillsDir: bundledSkillsDir,
      env: { HOME: worktree },
    });

    expect(result.skillsByName.has('frontmatter-conflict')).toBe(false);
    expect(result.nativeSkillsByName.get('frontmatter-conflict')).toMatchObject({
      name: 'frontmatter-conflict',
      source: path.join(worktree, '.opencode', 'skills', 'alpha', 'SKILL.md'),
    });
    expect(result.nativeSkillsByName.get('frontmatter-conflict')!.content).toContain('# frontmatter-conflict');
    expect(result.skipped).toContainEqual({
      name: 'frontmatter-conflict',
      reason: 'conflict',
      source: path.join(worktree, '.opencode', 'skills', 'alpha', 'SKILL.md'),
    });
  });

  it('withholds no bundled skill for a same-named file on disk when the host catalog resolves shadows', async () => {
    const worktree = createTempDir();
    const bundledSkillsDir = path.join(worktree, 'fixtures', 'bundled-skills');
    createBundledSkillDir(bundledSkillsDir, 'shadowed');
    createNativeSkill(worktree, '.claude/skills/shadowed/SKILL.md', 'shadowed');
    let fetches = 0;

    const result = await prepareNativeHiveSkills({
      directory: worktree,
      worktree,
      packagedSkillsDir: bundledSkillsDir,
      env: { HOME: worktree },
      host: createHostProfile('opencode-v2'),
      hostResolvesShadows: true,
      opencodeConfig: { skills: { urls: ['https://skills.example.test/'] } },
      fetchImpl: async () => { fetches += 1; throw new Error('not reachable'); },
    });

    expect(result.skillsByName.has('shadowed')).toBe(true);
    expect(result.skipped).toEqual([]);
    expect(result.urlScanComplete).toBe(true);
    expect(fetches).toBe(0);
  });

  it('scans the OpenCode config directory from OPENCODE_CONFIG_DIR', async () => {
    const worktree = createTempDir();
    const bundledSkillsDir = path.join(worktree, 'fixtures', 'bundled-skills');
    const configDir = path.join(worktree, 'config-dir');

    createBundledSkillDir(bundledSkillsDir, 'config-conflict');
    createNativeSkill(configDir, 'skills/config-conflict/SKILL.md', 'config-conflict');

    const result = await prepareNativeHiveSkills({
      directory: worktree,
      worktree,
      packagedSkillsDir: bundledSkillsDir,
      env: {
        HOME: worktree,
        OPENCODE_CONFIG_DIR: configDir,
      },
    });

    expect(result.skillsByName.has('config-conflict')).toBe(false);
    expect(result.skipped).toContainEqual({
      name: 'config-conflict',
      reason: 'conflict',
      source: path.join(configDir, 'skills', 'config-conflict', 'SKILL.md'),
    });
  });

  it('uses later OpenCode discovery entries when native skill names collide', async () => {
    const worktree = createTempDir();
    const homeDir = path.join(worktree, 'home');
    const bundledSkillsDir = path.join(worktree, 'fixtures', 'bundled-skills');

    createBundledSkillDir(bundledSkillsDir, 'same-name');
    createNativeSkill(homeDir, '.claude/skills/same-name/SKILL.md', 'same-name');
    const projectSkillPath = createSkillFile(
      worktree,
      '.opencode/skills/same-name/SKILL.md',
      `---
name: same-name
description: Project native skill
---
# Project Same Name
`,
    );

    const result = await prepareNativeHiveSkills({
      directory: worktree,
      worktree,
      packagedSkillsDir: bundledSkillsDir,
      env: { HOME: homeDir },
    });

    expect(result.nativeSkillsByName.get('same-name')).toMatchObject({
      source: projectSkillPath,
      content: '# Project Same Name\n',
    });
    expect(result.skipped).toContainEqual({
      name: 'same-name',
      reason: 'conflict',
      source: projectSkillPath,
    });
  });

  it('scans the XDG or default global OpenCode config directory', async () => {
    const worktree = createTempDir();
    const bundledSkillsDir = path.join(worktree, 'fixtures', 'bundled-skills');
    const xdgRoot = path.join(worktree, 'xdg-home');
    const configRoot = path.join(xdgRoot, 'opencode');

    createBundledSkillDir(bundledSkillsDir, 'xdg-conflict');
    createNativeSkill(configRoot, 'skills/xdg-conflict/SKILL.md', 'xdg-conflict');

    const result = await prepareNativeHiveSkills({
      directory: worktree,
      worktree,
      packagedSkillsDir: bundledSkillsDir,
      env: {
        HOME: path.join(worktree, 'home'),
        XDG_CONFIG_HOME: xdgRoot,
      },
    });

    expect(result.skillsByName.has('xdg-conflict')).toBe(false);
  });

  it('walks project .claude and .agents skill directories from directory to worktree', async () => {
    const worktree = createTempDir();
    const directory = path.join(worktree, 'packages', 'feature', 'src');
    const bundledSkillsDir = path.join(worktree, 'fixtures', 'bundled-skills');

    fs.mkdirSync(directory, { recursive: true });
    createBundledSkillDir(bundledSkillsDir, 'claude-conflict');
    createBundledSkillDir(bundledSkillsDir, 'agents-conflict');
    createNativeSkill(path.join(worktree, 'packages', 'feature', '.claude'), 'skills/claude-conflict/SKILL.md', 'claude-conflict');
    createNativeSkill(path.join(worktree, '.agents'), 'skills/agents-conflict/SKILL.md', 'agents-conflict');

    const result = await prepareNativeHiveSkills({
      directory,
      worktree,
      packagedSkillsDir: bundledSkillsDir,
      env: { HOME: worktree },
    });

    expect(result.skillsByName.has('claude-conflict')).toBe(false);
    expect(result.skillsByName.has('agents-conflict')).toBe(false);
    expect(result.nativeSkillsByName.has('claude-conflict')).toBe(true);
    expect(result.nativeSkillsByName.has('agents-conflict')).toBe(true);
  });

  it('scans global ~/.claude and ~/.agents skill directories', async () => {
    const worktree = createTempDir();
    const homeDir = path.join(worktree, 'home');
    const bundledSkillsDir = path.join(worktree, 'fixtures', 'bundled-skills');

    createBundledSkillDir(bundledSkillsDir, 'global-claude');
    createBundledSkillDir(bundledSkillsDir, 'global-agents');
    createNativeSkill(homeDir, '.claude/skills/global-claude/SKILL.md', 'global-claude');
    createNativeSkill(homeDir, '.agents/skills/global-agents/SKILL.md', 'global-agents');

    const result = await prepareNativeHiveSkills({
      directory: worktree,
      worktree,
      packagedSkillsDir: bundledSkillsDir,
      env: { HOME: homeDir },
    });

    expect(result.skillsByName.has('global-claude')).toBe(false);
    expect(result.skillsByName.has('global-agents')).toBe(false);
  });

  it('disables both .claude and .agents scans with OPENCODE_DISABLE_EXTERNAL_SKILLS', async () => {
    const worktree = createTempDir();
    const homeDir = path.join(worktree, 'home');
    const bundledSkillsDir = path.join(worktree, 'fixtures', 'bundled-skills');

    createBundledSkillDir(bundledSkillsDir, 'external-conflict');
    createNativeSkill(homeDir, '.claude/skills/external-conflict/SKILL.md', 'external-conflict');
    createNativeSkill(homeDir, '.agents/skills/external-conflict/SKILL.md', 'external-conflict');

    const result = await prepareNativeHiveSkills({
      directory: worktree,
      worktree,
      packagedSkillsDir: bundledSkillsDir,
      env: {
        HOME: homeDir,
        OPENCODE_DISABLE_EXTERNAL_SKILLS: '1',
      },
    });

    expect(result.skillsByName.has('external-conflict')).toBe(true);
  });

  it('disables only .claude scans when the Claude external flags are set', async () => {
    const worktree = createTempDir();
    const homeDir = path.join(worktree, 'home');
    const bundledSkillsDir = path.join(worktree, 'fixtures', 'bundled-skills');

    createBundledSkillDir(bundledSkillsDir, 'claude-only-conflict');
    createBundledSkillDir(bundledSkillsDir, 'agents-only-conflict');
    createNativeSkill(homeDir, '.claude/skills/claude-only-conflict/SKILL.md', 'claude-only-conflict');
    createNativeSkill(homeDir, '.agents/skills/agents-only-conflict/SKILL.md', 'agents-only-conflict');

    const result = await prepareNativeHiveSkills({
      directory: worktree,
      worktree,
      packagedSkillsDir: bundledSkillsDir,
      env: {
        HOME: homeDir,
        OPENCODE_DISABLE_CLAUDE_CODE_SKILLS: '1',
      },
    });

    expect(result.skillsByName.has('claude-only-conflict')).toBe(true);
    expect(result.skillsByName.has('agents-only-conflict')).toBe(false);
  });

  it('expands ~/ paths and resolves relative config skill paths from directory', async () => {
    const worktree = createTempDir();
    const directory = path.join(worktree, 'packages', 'app');
    const homeDir = path.join(worktree, 'home');
    const bundledSkillsDir = path.join(worktree, 'fixtures', 'bundled-skills');

    fs.mkdirSync(directory, { recursive: true });
    createBundledSkillDir(bundledSkillsDir, 'home-conflict');
    createBundledSkillDir(bundledSkillsDir, 'relative-conflict');
    createNativeSkill(homeDir, 'custom-skills/home-conflict/SKILL.md', 'home-conflict');
    createNativeSkill(directory, 'relative-skills/relative-conflict/SKILL.md', 'relative-conflict');

    const result = await prepareNativeHiveSkills({
      directory,
      worktree,
      packagedSkillsDir: bundledSkillsDir,
      env: { HOME: homeDir },
      opencodeConfig: {
        skills: {
          paths: ['~/custom-skills', './relative-skills'],
        },
      },
    });

    expect(result.skillsByName.has('home-conflict')).toBe(false);
    expect(result.skillsByName.has('relative-conflict')).toBe(false);
    expect(result.nativeSkillsByName.get('home-conflict')!.source).toBe(path.join(homeDir, 'custom-skills', 'home-conflict', 'SKILL.md'));
    expect(result.nativeSkillsByName.get('relative-conflict')!.source).toBe(path.join(directory, 'relative-skills', 'relative-conflict', 'SKILL.md'));
    expect(result.skillPaths).toContain(path.join(homeDir, 'custom-skills'));
    expect(result.skillPaths).toContain(path.join(directory, 'relative-skills'));
  });

  it('ignores stale Hive generated paths during conflict scanning and removes them from returned paths', async () => {
    const worktree = createTempDir();
    const bundledSkillsDir = path.join(worktree, 'fixtures', 'bundled-skills');
    const staleHivePath = path.join(worktree, '.config', 'opencode', 'agent-hive', 'generated', 'opencode-skills', 'stale-hash');

    createBundledSkillDir(bundledSkillsDir, 'stale-conflict');
    createNativeSkill(staleHivePath, 'stale-conflict/SKILL.md', 'stale-conflict');

    const result = await prepareNativeHiveSkills({
      directory: worktree,
      worktree,
      packagedSkillsDir: bundledSkillsDir,
      env: { HOME: worktree },
      opencodeConfig: {
        skills: {
          paths: [staleHivePath],
        },
      },
    });

    expect(result.skillsByName.has('stale-conflict')).toBe(true);
    expect(result.skillPaths).not.toContain(staleHivePath);
  });
});

describe('prepareNativeHiveSkills - skills.urls parity', () => {
  it('scans URL skills via index.json and uses parsed SKILL.md frontmatter names for conflicts', async () => {
    const worktree = createTempDir();
    const bundledSkillsDir = path.join(worktree, 'fixtures', 'bundled-skills');
    const fetchCalls: string[] = [];

    createBundledSkillDir(bundledSkillsDir, 'url-conflict');

    const result = await prepareNativeHiveSkills({
      directory: worktree,
      worktree,
      packagedSkillsDir: bundledSkillsDir,
      opencodeConfig: {
        skills: {
          urls: ['https://example.test/skills'],
        },
      },
      env: { HOME: worktree },
      fetchImpl: async (input: string | URL | Request) => {
        const url = String(input);
        fetchCalls.push(url);

        if (url === 'https://example.test/skills/index.json') {
          return new Response(
            JSON.stringify({
              skills: [{ name: 'index-name-only', files: ['SKILL.md'] }],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }

        if (url === 'https://example.test/skills/index-name-only/SKILL.md') {
          return new Response(
            `---
name: url-conflict
description: URL conflict
---
# URL conflict
`,
            { status: 200 },
          );
        }

        return new Response('not found', { status: 404 });
      },
    });

    expect(result.urlScanComplete).toBe(true);
    expect(result.skillsByName.has('url-conflict')).toBe(false);
    expect(result.nativeSkillsByName.get('url-conflict')).toMatchObject({
      name: 'url-conflict',
      source: 'https://example.test/skills/index-name-only/SKILL.md',
    });
    expect(result.nativeSkillsByName.get('url-conflict')!.content).toContain('# URL conflict');
    expect(result.skipped).toContainEqual({
      name: 'url-conflict',
      reason: 'conflict',
      source: 'https://example.test/skills/index-name-only/SKILL.md',
    });
    expect(fetchCalls).toEqual([
      'https://example.test/skills/index.json',
      'https://example.test/skills/index-name-only/SKILL.md',
    ]);
  });

  it('warns and ignores URL index entries that do not list SKILL.md', async () => {
    const worktree = createTempDir();
    const bundledSkillsDir = path.join(worktree, 'fixtures', 'bundled-skills');
    const recorder = createWarningRecorder();

    createBundledSkillDir(bundledSkillsDir, 'url-skill');

    const result = await prepareNativeHiveSkills({
      directory: worktree,
      worktree,
      packagedSkillsDir: bundledSkillsDir,
      logger: recorder.logger,
      env: { HOME: worktree },
      opencodeConfig: {
        skills: {
          urls: ['https://example.test/skills'],
        },
      },
      fetchImpl: async (input: string | URL | Request) => {
        const url = String(input);
        if (url === 'https://example.test/skills/index.json') {
          return new Response(
            JSON.stringify({
              skills: [{ name: 'missing-md', files: ['README.md'] }],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response('not found', { status: 404 });
      },
    });

    expect(result.urlScanComplete).toBe(true);
    expect(result.skillsByName.has('url-skill')).toBe(true);
    expect(recorder.warnings.some((message) => message.includes('missing SKILL.md'))).toBe(true);
  });

  it('uses URL skills after configured paths when native skill names collide', async () => {
    const worktree = createTempDir();
    const bundledSkillsDir = path.join(worktree, 'fixtures', 'bundled-skills');
    const userPath = path.join(worktree, 'user-skill-path');

    createBundledSkillDir(bundledSkillsDir, 'same-name');
    createNativeSkill(userPath, 'same-name/SKILL.md', 'same-name');

    const result = await prepareNativeHiveSkills({
      directory: worktree,
      worktree,
      packagedSkillsDir: bundledSkillsDir,
      env: { HOME: worktree },
      opencodeConfig: {
        skills: {
          paths: [userPath],
          urls: ['https://example.test/skills'],
        },
      },
      fetchImpl: async (input: string | URL | Request) => {
        const url = String(input);
        if (url === 'https://example.test/skills/index.json') {
          return new Response(
            JSON.stringify({
              skills: [{ name: 'same-name-url-dir', files: ['SKILL.md'] }],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (url === 'https://example.test/skills/same-name-url-dir/SKILL.md') {
          return new Response(
            `---
name: same-name
description: URL native skill
---
# URL Same Name
`,
            { status: 200 },
          );
        }
        return new Response('not found', { status: 404 });
      },
    });

    expect(result.nativeSkillsByName.get('same-name')).toMatchObject({
      source: 'https://example.test/skills/same-name-url-dir/SKILL.md',
      content: '# URL Same Name\n',
    });
    expect(result.skipped).toContainEqual({
      name: 'same-name',
      reason: 'conflict',
      source: 'https://example.test/skills/same-name-url-dir/SKILL.md',
    });
  });

  it('skips Hive materialization when a configured skills URL cannot be scanned', async () => {
    const worktree = createTempDir();
    const bundledSkillsDir = path.join(worktree, 'fixtures', 'bundled-skills');
    const userPath = path.join(worktree, 'user-skill-path');
    const recorder = createWarningRecorder();
    const originalConfig = {
      skills: {
        paths: [userPath],
        urls: ['https://example.test/skills'],
      },
    };

    createBundledSkillDir(bundledSkillsDir, 'would-be-skipped');
    fs.mkdirSync(userPath, { recursive: true });
    createNativeSkill(userPath, 'local-native/SKILL.md', 'local-native');

    const result = await prepareNativeHiveSkills({
      directory: worktree,
      worktree,
      packagedSkillsDir: bundledSkillsDir,
      logger: recorder.logger,
      env: { HOME: worktree },
      opencodeConfig: originalConfig,
      fetchImpl: async () => {
        throw new Error('network down');
      },
    });

    expect(result.urlScanComplete).toBe(false);
    expect(result.materializedPath).toBeUndefined();
    expect(result.skillsByName.size).toBe(0);
    expect(result.nativeSkillsByName.get('local-native')!.content).toContain('# local-native');
    expect(result.skillPaths).toEqual([userPath]);
    expect(recorder.warnings).toHaveLength(1);
    expect(recorder.warnings[0]).toContain(
      '[hive] Skipping Hive bundled native skill materialization because configured skills URL could not be scanned for conflicts:',
    );
    expect(originalConfig.skills.paths).toEqual([userPath]);
    expect(originalConfig.skills.urls).toEqual(['https://example.test/skills']);
  });

  it('times out never-resolving URL requests with an injected per-request timeout', async () => {
    const worktree = createTempDir();
    const bundledSkillsDir = path.join(worktree, 'fixtures', 'bundled-skills');
    const userPath = path.join(worktree, 'user-skill-path');
    const recorder = createWarningRecorder();
    const originalConfig = {
      skills: {
        paths: [userPath],
        urls: ['https://example.test/skills'],
      },
    };

    createBundledSkillDir(bundledSkillsDir, 'would-time-out');
    fs.mkdirSync(userPath, { recursive: true });

    let result:
      | Awaited<ReturnType<typeof prepareNativeHiveSkills>>
      | undefined;
    const resultPromise = prepareNativeHiveSkills({
      directory: worktree,
      worktree,
      packagedSkillsDir: bundledSkillsDir,
      logger: recorder.logger,
      env: { HOME: worktree },
      opencodeConfig: originalConfig,
      urlFetchTimeoutMs: 10,
      fetchImpl: async (_input: string | URL | Request, init?: RequestInit) => {
        return await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => {
              reject(new Error('request timed out'));
            },
            { once: true },
          );
        });
      },
    });

    const outcome = await Promise.race([
      resultPromise.then((value) => {
        result = value;
        return 'resolved' as const;
      }),
      new Promise<'timed-out'>((resolve) => {
        setTimeout(() => resolve('timed-out'), 100);
      }),
    ]);

    expect(outcome).toBe('resolved');
    expect(result).toBeDefined();
    expect(result!.urlScanComplete).toBe(false);
    expect(result!.materializedPath).toBeUndefined();
    expect(result!.skillsByName.size).toBe(0);
    expect(result!.skillPaths).toEqual([userPath]);
    expect(recorder.warnings).toHaveLength(1);
    expect(recorder.warnings[0]).toContain(
      '[hive] Skipping Hive bundled native skill materialization because configured skills URL could not be scanned for conflicts:',
    );
    expect(originalConfig.skills.paths).toEqual([userPath]);
    expect(originalConfig.skills.urls).toEqual(['https://example.test/skills']);
  });
});

const V2_PROFILE = createHostProfile('opencode-v2');

const HOST_SECTIONED_SKILL = `---
name: host-skill
description: Skill with host sections
---
# Host Skill

Shared opening.

<!-- hive-host opencode-v1 -->
Dispatch with \`task()\`.
<!-- /hive-host -->
<!-- hive-host opencode-v2 -->
Dispatch with \`subagent()\`.
<!-- /hive-host -->

Shared closing.
`;

describe('host-renderer - renderHostMarkdown', () => {
  it('keeps only the selected host sections and one blank line where a section was removed', () => {
    const source = 'a\n\n<!-- hive-host opencode-v1 -->\nv1\n<!-- /hive-host -->\n\n<!-- hive-host opencode-v2 -->\nv2\n<!-- /hive-host -->\n\nz\n';
    expect(renderHostMarkdown(source, OPENCODE_V1_PROFILE, 'x.md')).toBe('a\n\nv1\n\nz\n');
    expect(renderHostMarkdown(source, V2_PROFILE, 'x.md')).toBe('a\n\nv2\n\nz\n');
  });

  it('leaves Markdown without host sections byte for byte unchanged', () => {
    const source = '# Title\n\n<!-- ordinary comment -->\ntext\n';
    expect(renderHostMarkdown(source, V2_PROFILE, 'x.md')).toBe(source);
  });

  it('honors a section that changes lines inside a code fence', () => {
    const source = '```ts\n<!-- hive-host opencode-v1 -->\ntask({})\n<!-- /hive-host -->\n<!-- hive-host opencode-v2 -->\nsubagent({})\n<!-- /hive-host -->\n```\n';
    expect(renderHostMarkdown(source, V2_PROFILE, 'x.md')).toBe('```ts\nsubagent({})\n```\n');
  });

  it.each([
    ['an unknown host', '<!-- hive-host opencode-v9 -->\nx\n<!-- /hive-host -->\n', 'unknown host section "opencode-v9"'],
    ['a section that is never closed', '<!-- hive-host opencode-v1 -->\nx\n', 'is never closed'],
    ['a nested section', '<!-- hive-host opencode-v1 -->\n<!-- hive-host opencode-v2 -->\nx\n<!-- /hive-host -->\n<!-- /hive-host -->\n', 'opened inside the section from line 1'],
    ['a closing marker without an opening marker', 'x\n<!-- /hive-host -->\n', 'closed without an opening marker'],
  ])('throws for %s', (_name, source, message) => {
    expect(() => renderHostMarkdown(source, V2_PROFILE, 'bad.md')).toThrow(message);
    expect(() => renderHostMarkdown(source, V2_PROFILE, 'bad.md')).toThrow('bad.md:');
  });
});

describe('prepareNativeHiveSkills - host rendering', () => {
  function setup() {
    const worktree = createTempDir();
    const bundledSkillsDir = path.join(worktree, 'fixtures', 'bundled-skills');
    const skillDir = createBundledSkillDir(bundledSkillsDir, 'host-skill');
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), HOST_SECTIONED_SKILL);
    createSkillFile(skillDir, 'references/guide.md', 'Guide\n<!-- hive-host opencode-v1 -->\nv1 guide\n<!-- /hive-host -->\n<!-- hive-host opencode-v2 -->\nv2 guide\n<!-- /hive-host -->\n');
    fs.chmodSync(path.join(skillDir, 'references', 'guide.md'), 0o640);
    fs.writeFileSync(path.join(skillDir, 'references', 'asset.bin'), Buffer.from([0, 1, 2, 255]));
    createSkillFile(skillDir, 'UPSTREAM.md', '# Upstream\nImported from elsewhere.\n');
    createSkillFile(skillDir, 'LICENSE', 'Permission is hereby granted.\n');
    return { worktree, bundledSkillsDir, skillDir };
  }
  const prepare = (worktree: string, bundledSkillsDir: string, host: HostProfile, extra: Partial<PrepareNativeHiveSkillsInput> = {}) =>
    prepareNativeHiveSkillsForHost({ host, directory: worktree, worktree, packagedSkillsDir: bundledSkillsDir, env: { HOME: worktree }, ...extra });

  it('renders SKILL.md and nested Markdown for the selected host and leaves other files untouched', async () => {
    const { worktree, bundledSkillsDir, skillDir } = setup();
    const v1 = await prepare(worktree, bundledSkillsDir, OPENCODE_V1_PROFILE);
    const v2 = await prepare(worktree, bundledSkillsDir, V2_PROFILE);

    const read = (result: typeof v1, file: string) => fs.readFileSync(path.join(result.materializedPath!, 'host-skill', file), 'utf8');
    expect(read(v1, 'SKILL.md')).toContain('Dispatch with `task()`.');
    expect(read(v1, 'SKILL.md')).not.toContain('subagent()');
    expect(read(v2, 'SKILL.md')).toContain('Dispatch with `subagent()`.');
    expect(read(v2, 'SKILL.md')).not.toContain('task()');
    expect(read(v2, 'references/guide.md')).toBe('Guide\nv2 guide\n');
    expect(read(v1, 'references/guide.md')).toBe('Guide\nv1 guide\n');
    for (const result of [v1, v2]) {
      expect(read(result, 'SKILL.md')).not.toContain('hive-host');
      expect(fs.readFileSync(path.join(result.materializedPath!, 'host-skill', 'references/asset.bin'))).toEqual(Buffer.from([0, 1, 2, 255]));
      expect(read(result, 'UPSTREAM.md')).toBe('# Upstream\nImported from elsewhere.\n');
      expect(read(result, 'LICENSE')).toBe('Permission is hereby granted.\n');
      expect(fs.statSync(path.join(result.materializedPath!, 'host-skill', 'references/guide.md')).mode & 0o777).toBe(0o640);
    }
    // Prepared content is the rendered body, and the packaged source keeps both hosts' sections.
    expect(v2.skillsByName.get('host-skill')?.content).toContain('Dispatch with `subagent()`.');
    expect(v2.skillsByName.get('host-skill')?.content).not.toContain('task()');
    expect(fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf8')).toBe(HOST_SECTIONED_SKILL);
  });

  it('hashes the rendered Markdown so each host has its own cache and neither prunes the other', async () => {
    const { worktree, bundledSkillsDir } = setup();
    const v1 = await prepare(worktree, bundledSkillsDir, OPENCODE_V1_PROFILE);
    const v2 = await prepare(worktree, bundledSkillsDir, V2_PROFILE);
    expect(v2.materializedPath).not.toBe(v1.materializedPath);
    expect(path.dirname(v2.materializedPath!)).toBe(path.dirname(v1.materializedPath!));

    // A later run for either host reuses its own directory and removes nothing.
    expect((await prepare(worktree, bundledSkillsDir, V2_PROFILE)).materializedPath).toBe(v2.materializedPath);
    expect((await prepare(worktree, bundledSkillsDir, OPENCODE_V1_PROFILE)).materializedPath).toBe(v1.materializedPath);
    expect(fs.existsSync(path.join(v1.materializedPath!, 'host-skill', 'SKILL.md'))).toBe(true);
    expect(fs.existsSync(path.join(v2.materializedPath!, 'host-skill', 'SKILL.md'))).toBe(true);
    // The other host's generated directory is never offered as a user skill path.
    expect(v2.skillPaths).toEqual([v2.materializedPath!]);
    const withOtherHostPath = await prepare(worktree, bundledSkillsDir, V2_PROFILE, { opencodeConfig: { skills: { paths: [v1.materializedPath!] } } });
    expect(withOtherHostPath.skillPaths).toEqual([v2.materializedPath!]);
    expect(withOtherHostPath.nativeSkillsByName.has('host-skill')).toBe(false);
  });

  it('shares one cache directory for a skill without host sections', async () => {
    const worktree = createTempDir();
    const bundledSkillsDir = path.join(worktree, 'fixtures', 'bundled-skills');
    createBundledSkillDir(bundledSkillsDir, 'plain-skill');
    const v1 = await prepare(worktree, bundledSkillsDir, OPENCODE_V1_PROFILE);
    const v2 = await prepare(worktree, bundledSkillsDir, V2_PROFILE);
    expect(v2.materializedPath).toBe(v1.materializedPath);
  });

  it('renders through regular files only: symbolic links keep their target and nothing is written through them', async () => {
    const { worktree, bundledSkillsDir, skillDir } = setup();
    // A link to Markdown inside the skill, a link to Markdown outside it, and a link to a directory.
    const outside = path.join(worktree, 'outside.md');
    const outsideText = 'Outside\n<!-- hive-host opencode-v1 -->\nouter v1\n<!-- /hive-host -->\n<!-- hive-host opencode-v2 -->\nouter v2\n<!-- /hive-host -->\n';
    fs.writeFileSync(outside, outsideText);
    fs.symlinkSync(path.join('references', 'guide.md'), path.join(skillDir, 'current-guide.md'));
    fs.symlinkSync(outside, path.join(skillDir, 'external-guide.md'));
    fs.symlinkSync('references', path.join(skillDir, 'reference-link'));

    const v2 = await prepare(worktree, bundledSkillsDir, V2_PROFILE);
    const staged = path.join(v2.materializedPath!, 'host-skill');

    expect(fs.lstatSync(path.join(staged, 'current-guide.md')).isSymbolicLink()).toBe(true);
    expect(fs.readlinkSync(path.join(staged, 'current-guide.md'))).toBe(path.join('references', 'guide.md'));
    expect(fs.readFileSync(path.join(staged, 'current-guide.md'), 'utf8')).toBe('Guide\nv2 guide\n');
    expect(fs.lstatSync(path.join(staged, 'external-guide.md')).isSymbolicLink()).toBe(true);
    expect(fs.readlinkSync(path.join(staged, 'external-guide.md'))).toBe(outside);
    expect(fs.lstatSync(path.join(staged, 'reference-link')).isSymbolicLink()).toBe(true);
    // The external target is the user's file: it keeps both sections.
    expect(fs.readFileSync(outside, 'utf8')).toBe(outsideText);
    expect(fs.readFileSync(path.join(skillDir, 'references/guide.md'), 'utf8')).toContain('v1 guide');
  });

  it('rejects malformed host sections before publishing anything and leaves no temporary directory', async () => {
    const { worktree, bundledSkillsDir, skillDir } = setup();
    fs.writeFileSync(path.join(skillDir, 'references/guide.md'), '<!-- hive-host opencode-v1 -->\nunclosed\n');
    const generatedRoot = path.join(worktree, '.config', 'opencode', 'agent-hive', 'generated', 'opencode-skills');

    await expect(prepare(worktree, bundledSkillsDir, V2_PROFILE)).rejects.toThrow('guide.md:1: host section "opencode-v1" is never closed');
    expect(fs.readdirSync(generatedRoot)).toEqual([]);
  });

  it('keeps disable, conflict and URL-scan outcomes the same for the selected host', async () => {
    const { worktree, bundledSkillsDir } = setup();
    createBundledSkillDir(bundledSkillsDir, 'disabled-skill');
    createBundledSkillDir(bundledSkillsDir, 'conflict-skill');
    createNativeSkill(worktree, '.opencode/skills/conflict-skill/SKILL.md', 'conflict-skill');

    for (const host of [OPENCODE_V1_PROFILE, V2_PROFILE]) {
      const result = await prepare(worktree, bundledSkillsDir, host, { disableSkills: ['disabled-skill'] });
      expect(result.skipped).toEqual([
        { name: 'conflict-skill', reason: 'conflict', source: path.join(worktree, '.opencode/skills/conflict-skill/SKILL.md') },
        { name: 'disabled-skill', reason: 'disabled' },
      ]);
      expect([...result.skillsByName.keys()]).toEqual(['host-skill']);
    }

    const failed = await prepare(worktree, bundledSkillsDir, V2_PROFILE, {
      opencodeConfig: { skills: { urls: ['https://skills.example.test/'] } },
      fetchImpl: async () => { throw new Error('network down'); },
      logger: createWarningRecorder().logger,
    });
    expect(failed.materializedPath).toBeUndefined();
    expect(failed.urlScanComplete).toBe(false);
    expect(failed.skipped.every((entry) => entry.reason === 'url-scan-incomplete')).toBe(true);
  });
});

describe('prepareNativeHiveSkills - warm cache', () => {
  type PreparedResult = Awaited<ReturnType<typeof prepareNativeHiveSkillsForHost>>;

  function setupRichSkill() {
    const worktree = createTempDir();
    const bundledSkillsDir = path.join(worktree, 'fixtures', 'bundled-skills');
    const skillDir = createBundledSkillDir(bundledSkillsDir, 'host-skill');
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), HOST_SECTIONED_SKILL);
    const nestedGuide = createSkillFile(
      skillDir,
      'guides/css/layout.md',
      'Layout\n<!-- hive-host opencode-v1 -->\nv1 layout\n<!-- /hive-host -->\n<!-- hive-host opencode-v2 -->\nv2 layout\n<!-- /hive-host -->\n',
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

  const prepare = (worktree: string, bundledSkillsDir: string, host: HostProfile) =>
    prepareNativeHiveSkillsForHost({ host, directory: worktree, worktree, packagedSkillsDir: bundledSkillsDir, env: { HOME: worktree } });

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

    for (const host of [OPENCODE_V1_PROFILE, V2_PROFILE]) {
      const cold = await prepareWithStagingSpies(() => prepare(worktree, bundledSkillsDir, host));
      expect(cold.cpCalls).toBeGreaterThan(0);
      const sessionMarker = path.join(cold.result.materializedPath!, 'session-marker');
      fs.writeFileSync(sessionMarker, 'still in use', 'utf8');

      const warm = await prepareWithStagingSpies(() => prepare(worktree, bundledSkillsDir, host));

      expect(warm.cpCalls).toBe(0);
      expect(warm.rmCalls).toBe(0);
      expect(warm.tempMkdirs).toBe(0);
      expect(warm.result.materializedPath).toBe(cold.result.materializedPath);
      expect(warm.result.skillsByName).toEqual(cold.result.skillsByName);
      expect(warm.result.skillPaths).toEqual(cold.result.skillPaths);
      expect(fs.readFileSync(sessionMarker, 'utf8')).toBe('still in use');
      expect(fs.readdirSync(generatedRootOf(worktree)).filter((entry) => entry.includes('.tmp-'))).toEqual([]);
    }
  });

  it('predicts the staged hash of every packaged skill on both hosts', async () => {
    const homeDir = createTempDir();
    const opencodeConfigDir = path.join(homeDir, 'opencode-config');
    const generatedRoot = path.join(opencodeConfigDir, 'agent-hive', 'generated', 'opencode-skills');
    const input = {
      directory: homeDir,
      worktree: homeDir,
      packagedSkillsDir: resolvePackagedSkillsDir(),
      env: { HOME: homeDir, OPENCODE_CONFIG_DIR: opencodeConfigDir },
    };

    for (const host of [OPENCODE_V1_PROFILE, V2_PROFILE]) {
      const cold = await prepareWithStagingSpies(() => prepareNativeHiveSkillsForHost({ host, ...input }));
      const warm = await prepareWithStagingSpies(() => prepareNativeHiveSkillsForHost({ host, ...input }));

      expect(cold.cpCalls).toBeGreaterThan(0);
      expect(cold.result.skillsByName.size).toBeGreaterThan(0);
      // A warm hit means the in-memory prediction matched the hash of the staged copy.
      expect(warm.cpCalls).toBe(0);
      expect(warm.tempMkdirs).toBe(0);
      expect(warm.result.materializedPath).toBe(cold.result.materializedPath);
      expect(warm.result.skillsByName).toEqual(cold.result.skillsByName);
    }
    expect(fs.readdirSync(generatedRoot).filter((entry) => entry.includes('.tmp-'))).toEqual([]);
  });

  it('stages a skill whose SKILL.md links to a host-sectioned sibling and renders it for the selected host', async () => {
    const worktree = createTempDir();
    const bundledSkillsDir = path.join(worktree, 'fixtures', 'bundled-skills');
    const skillDir = createBundledSkillDir(bundledSkillsDir, 'host-skill');
    fs.rmSync(path.join(skillDir, 'SKILL.md'));
    fs.writeFileSync(path.join(skillDir, 'body.md'), HOST_SECTIONED_SKILL);
    fs.symlinkSync('body.md', path.join(skillDir, 'SKILL.md'));

    for (const [host, kept, dropped] of [
      [OPENCODE_V1_PROFILE, 'Dispatch with `task()`.', 'subagent()'],
      [V2_PROFILE, 'Dispatch with `subagent()`.', 'task()'],
    ] as const) {
      const first = await prepareWithStagingSpies(() => prepare(worktree, bundledSkillsDir, host));
      // The prediction does not model a linked SKILL.md, so every run stages a copy and lands on the same hash.
      const second = await prepareWithStagingSpies(() => prepare(worktree, bundledSkillsDir, host));
      expect(first.cpCalls).toBeGreaterThan(0);
      expect(second.cpCalls).toBeGreaterThan(0);
      expect(second.result.materializedPath).toBe(first.result.materializedPath);

      const staged = path.join(second.result.materializedPath!, 'host-skill');
      expect(fs.lstatSync(path.join(staged, 'SKILL.md')).isSymbolicLink()).toBe(true);
      expect(fs.readFileSync(path.join(staged, 'SKILL.md'), 'utf8')).toContain(kept);
      expect(second.result.skillsByName.get('host-skill')?.content).toContain(kept);
      expect(second.result.skillsByName.get('host-skill')?.content).not.toContain(dropped);
      expect(second.result.skillsByName.get('host-skill')?.content).not.toContain('hive-host');
    }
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
    const first = await prepare(fixture.worktree, fixture.bundledSkillsDir, V2_PROFILE);

    mutate(fixture);
    const second = await prepareWithStagingSpies(() => prepare(fixture.worktree, fixture.bundledSkillsDir, V2_PROFILE));

    expect(second.cpCalls).toBeGreaterThan(0);
    expect(second.result.materializedPath).not.toBe(first.materializedPath);
    expect(fs.existsSync(path.join(first.materializedPath!, 'host-skill', 'SKILL.md'))).toBe(true);
    expect(fs.readdirSync(generatedRootOf(fixture.worktree)).filter((entry) => entry.includes('.tmp-'))).toEqual([]);

    const third = await prepareWithStagingSpies(() => prepare(fixture.worktree, fixture.bundledSkillsDir, V2_PROFILE));
    expect(third.cpCalls).toBe(0);
    expect(third.result.materializedPath).toBe(second.result.materializedPath);
  });
});
