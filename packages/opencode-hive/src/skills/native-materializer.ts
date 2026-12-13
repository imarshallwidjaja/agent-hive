import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import matter from 'gray-matter';

export interface ParsedNativeSkill {
  name: string;
  description: string;
  content: string;
}

export interface PreparedHiveSkill {
  name: string;
  description: string;
  content: string;
  sourceDir: string;
  materializedDir: string;
}

export interface PreparedNativeHiveSkills {
  materializedPath?: string;
  skillsByName: Map<string, PreparedHiveSkill>;
  skipped: Array<{ name: string; reason: 'disabled' }>;
}

export interface PrepareNativeHiveSkillsInput {
  packagedSkillsDir?: string;
  moduleUrl?: string | URL;
  disableSkills?: string[];
  env?: Record<string, string | undefined>;
  homeDir?: string;
  logger?: Logger;
}

type Logger = {
  warn: (message: string) => void;
};

function hasNativeSkillMetadata(parsed: matter.GrayMatterFile<string>): boolean {
  return typeof parsed.data?.name === 'string' && typeof parsed.data?.description === 'string';
}

type BundledSkillSource = {
  directoryName: string;
  sourceDir: string;
  skillPath: string;
  parsed: ParsedNativeSkill;
};

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function fallbackSanitization(content: string): string {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) {
    return content;
  }

  const frontmatter = match[1];
  const lines = frontmatter.split(/\r?\n/);
  const result: string[] = [];

  for (const line of lines) {
    if (line.trim().startsWith('#') || line.trim() === '') {
      result.push(line);
      continue;
    }

    if (/^\s+/.test(line)) {
      result.push(line);
      continue;
    }

    const kvMatch = line.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\s*:\s*(.*)$/);
    if (!kvMatch) {
      result.push(line);
      continue;
    }

    const key = kvMatch[1];
    const value = kvMatch[2].trim();

    if (
      value === '' ||
      value === '>' ||
      value === '|' ||
      value.startsWith('"') ||
      value.startsWith("'")
    ) {
      result.push(line);
      continue;
    }

    if (value.includes(':')) {
      result.push(`${key}: |-`);
      result.push(`  ${value}`);
      continue;
    }

    result.push(line);
  }

  const processed = result.join('\n');
  return content.replace(frontmatter, () => processed);
}

export function parseNativeSkillMarkdown(
  filePath: string,
  content: string,
  logger: Logger = console,
): ParsedNativeSkill | undefined {
  let parsed: matter.GrayMatterFile<string>;

  try {
    parsed = matter(content);
  } catch {
    try {
      parsed = matter(fallbackSanitization(content));
    } catch (error) {
      logger.warn(
        `[hive] Skipping native skill ${filePath}: failed to parse YAML frontmatter: ${error instanceof Error ? error.message : String(error)}`,
      );
      return undefined;
    }
  }

  if (!hasNativeSkillMetadata(parsed)) {
    try {
      parsed = matter(fallbackSanitization(content));
    } catch (error) {
      logger.warn(
        `[hive] Skipping native skill ${filePath}: failed to parse YAML frontmatter: ${error instanceof Error ? error.message : String(error)}`,
      );
      return undefined;
    }
  }

  if (!hasNativeSkillMetadata(parsed)) {
    logger.warn(`[hive] Skipping native skill ${filePath}: missing string name/description frontmatter.`);
    return undefined;
  }

  return {
    name: parsed.data.name,
    description: parsed.data.description,
    content: parsed.content,
  };
}

export function resolvePackagedSkillsDir(moduleUrl: string | URL = import.meta.url): string {
  const resolvedUrl = typeof moduleUrl === 'string' ? moduleUrl : moduleUrl.href;
  const modulePath = resolvedUrl.startsWith('file:') ? fileURLToPath(resolvedUrl) : path.resolve(resolvedUrl);
  const baseDir = path.dirname(modulePath);
  const candidates = [
    path.resolve(baseDir, '..', '..', 'skills'),
    path.resolve(baseDir, '..', 'skills'),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
      return candidate;
    }
  }

  throw new Error(`Unable to resolve packaged Hive skills directory from ${resolvedUrl}`);
}

function getHomeDir(input: PrepareNativeHiveSkillsInput): string {
  return input.homeDir ?? input.env?.HOME ?? process.env.HOME ?? os.homedir();
}

async function isDirectory(dirPath: string): Promise<boolean> {
  try {
    return (await fsp.stat(dirPath)).isDirectory();
  } catch {
    return false;
  }
}

async function readBundledSkills(packagedSkillsDir: string, logger: Logger): Promise<BundledSkillSource[]> {
  const entries = await fsp.readdir(packagedSkillsDir, { withFileTypes: true });
  const skills: BundledSkillSource[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }

    const sourceDir = path.join(packagedSkillsDir, entry.name);
    const skillPath = path.join(sourceDir, 'SKILL.md');

    try {
      const content = await fsp.readFile(skillPath, 'utf8');
      const parsed = parseNativeSkillMarkdown(skillPath, content, logger);
      if (!parsed) {
        continue;
      }
      skills.push({
        directoryName: entry.name,
        sourceDir,
        skillPath,
        parsed,
      });
    } catch (error) {
      logger.warn(
        `[hive] Skipping native skill ${skillPath}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  return skills.sort((left, right) => compareCodeUnits(left.directoryName, right.directoryName));
}

function getGlobalOpenCodeConfigDir(env: Record<string, string | undefined>, homeDir: string): string {
  if (env.OPENCODE_CONFIG_DIR) {
    return path.resolve(env.OPENCODE_CONFIG_DIR);
  }

  if (env.XDG_CONFIG_HOME) {
    return path.resolve(env.XDG_CONFIG_HOME, 'opencode');
  }

  return path.resolve(homeDir, '.config', 'opencode');
}

type HashRoot = { sourcePath: string; outputPath: string };

/**
 * Hashes a tree of skill directories by output path, entry type, mode bits, file bytes and symlink targets,
 * without following symlinks. `readFileBytes` supplies the bytes a regular file contributes, so the staged
 * tree and the in-memory prediction of it share one walk and one framing and cannot drift apart.
 */
async function hashSkillTree(
  roots: HashRoot[],
  readFileBytes: (sourcePath: string, outputPath: string) => Promise<Buffer>,
): Promise<string> {
  const hash = createHash('sha256');
  const entriesToHash: Array<HashRoot & { type: 'directory' | 'file' | 'symlink'; mode?: number }> = [];
  const queue = [...roots];

  while (queue.length > 0) {
    const current = queue.pop()!;
    const stats = await fsp.lstat(current.sourcePath);

    if (stats.isDirectory()) {
      entriesToHash.push({ ...current, type: 'directory', mode: stats.mode & 0o7777 });
      for (const childName of await fsp.readdir(current.sourcePath)) {
        queue.push({
          sourcePath: path.join(current.sourcePath, childName),
          outputPath: path.posix.join(current.outputPath, childName),
        });
      }
      continue;
    }

    if (stats.isFile()) {
      entriesToHash.push({ ...current, type: 'file', mode: stats.mode & 0o7777 });
      continue;
    }

    if (stats.isSymbolicLink()) {
      entriesToHash.push({ ...current, type: 'symlink' });
      continue;
    }

    throw new Error(`Unsupported bundled skill filesystem entry: ${current.outputPath}`);
  }

  entriesToHash.sort((left, right) => compareCodeUnits(left.outputPath, right.outputPath));
  const updateField = (value: string | Buffer): void => {
    const bytes = typeof value === 'string' ? Buffer.from(value) : value;
    hash.update(`${bytes.byteLength}:`);
    hash.update(bytes);
  };

  for (const entry of entriesToHash) {
    updateField(entry.outputPath);
    updateField(entry.type);
    if (entry.mode !== undefined) {
      updateField(entry.mode.toString(8));
    }
    if (entry.type === 'file') {
      updateField(await readFileBytes(entry.sourcePath, entry.outputPath));
    } else if (entry.type === 'symlink') {
      updateField(await fsp.readlink(entry.sourcePath));
    }
  }

  return hash.digest('hex').slice(0, 16);
}

async function buildGeneratedHash(stagedRoot: string): Promise<string> {
  const roots = (await fsp.readdir(stagedRoot)).map((childName) => ({
    sourcePath: path.join(stagedRoot, childName),
    outputPath: childName,
  }));
  return hashSkillTree(roots, (sourcePath) => fsp.readFile(sourcePath));
}

function parseStagedSkill(skill: BundledSkillSource, filePath: string, content: string, logger: Logger): ParsedNativeSkill {
  const parsed = parseNativeSkillMarkdown(filePath, content, logger);
  if (!parsed) {
    throw new Error(
      `Bundled skill source changed during materialization: staged SKILL.md for expected name "${skill.parsed.name}" in folder "${skill.directoryName}" is invalid.`,
    );
  }
  if (parsed.name !== skill.parsed.name) {
    throw new Error(
      `Bundled skill source changed during materialization: expected name "${skill.parsed.name}" in folder "${skill.directoryName}", staged name was "${parsed.name}".`,
    );
  }
  return parsed;
}

type PredictedMaterialization = {
  hash: string;
  stagedSkills: Array<{ source: BundledSkillSource; parsed: ParsedNativeSkill }>;
};

async function predictMaterialization(
  bundledSkills: BundledSkillSource[],
  logger: Logger,
): Promise<PredictedMaterialization | undefined> {
  const skillFiles = new Map<string, string>();
  const hash = await hashSkillTree(
    bundledSkills.map((skill) => ({ sourcePath: skill.sourceDir, outputPath: skill.directoryName })),
    async (sourcePath, outputPath) => {
      const raw = await fsp.readFile(sourcePath);
      if (/^[^/]+\/SKILL\.md$/.test(outputPath)) {
        skillFiles.set(outputPath, raw.toString('utf8'));
      }
      return raw;
    },
  );

  const stagedSkills: PredictedMaterialization['stagedSkills'] = [];
  for (const skill of bundledSkills) {
    const content = skillFiles.get(path.posix.join(skill.directoryName, 'SKILL.md'));
    if (content === undefined) {
      // A symlinked SKILL.md must be read relative to the staged directory.
      return undefined;
    }
    stagedSkills.push({ source: skill, parsed: parseStagedSkill(skill, skill.skillPath, content, logger) });
  }

  return { hash, stagedSkills };
}

function buildPreparedSkills(
  materializedPath: string,
  stagedSkills: Array<{ source: BundledSkillSource; parsed: ParsedNativeSkill }>,
): Map<string, PreparedHiveSkill> {
  const skillsByName = new Map<string, PreparedHiveSkill>();
  for (const skill of stagedSkills) {
    skillsByName.set(skill.parsed.name, {
      name: skill.parsed.name,
      description: skill.parsed.description,
      content: skill.parsed.content,
      sourceDir: skill.source.sourceDir,
      materializedDir: path.join(materializedPath, skill.source.directoryName),
    });
  }
  return skillsByName;
}

async function materializeSkills(
  generatedRoot: string,
  bundledSkills: BundledSkillSource[],
  logger: Logger,
): Promise<{ materializedPath: string; skillsByName: Map<string, PreparedHiveSkill> }> {
  await fsp.mkdir(generatedRoot, { recursive: true });

  // A warm cache already holds a directory for this exact content, so reuse it without staging a copy.
  const predicted = await predictMaterialization(bundledSkills, logger);
  if (predicted) {
    const predictedMaterializedPath = path.join(generatedRoot, predicted.hash);
    if (await isDirectory(predictedMaterializedPath)) {
      return {
        materializedPath: predictedMaterializedPath,
        skillsByName: buildPreparedSkills(predictedMaterializedPath, predicted.stagedSkills),
      };
    }
  }

  // On a miss, publish the staged copy under its own hash: the source can change between the prediction and
  // the copy, and the published directory must match the bytes actually copied.
  const tempPath = path.join(generatedRoot, `.tmp-${randomUUID()}`);
  await fsp.mkdir(tempPath);

  try {
    for (const skill of bundledSkills) {
      const destinationDir = path.join(tempPath, skill.directoryName);
      await fsp.cp(skill.sourceDir, destinationDir, { recursive: true, verbatimSymlinks: true });
    }

    const stagedSkills: Array<{ source: BundledSkillSource; parsed: ParsedNativeSkill }> = [];
    for (const skill of bundledSkills) {
      const stagedSkillPath = path.join(tempPath, skill.directoryName, 'SKILL.md');
      const content = await fsp.readFile(stagedSkillPath, 'utf8');
      stagedSkills.push({ source: skill, parsed: parseStagedSkill(skill, stagedSkillPath, content, logger) });
    }

    const hash = await buildGeneratedHash(tempPath);
    const materializedPath = path.join(generatedRoot, hash);
    if (!(await isDirectory(materializedPath))) {
      try {
        await fsp.rename(tempPath, materializedPath);
      } catch (error) {
        if (!(await isDirectory(materializedPath))) {
          throw error;
        }
      }
    }

    return {
      materializedPath,
      skillsByName: buildPreparedSkills(materializedPath, stagedSkills),
    };
  } finally {
    await fsp.rm(tempPath, { recursive: true, force: true });
  }
}

export async function prepareNativeHiveSkills(
  input: PrepareNativeHiveSkillsInput,
): Promise<PreparedNativeHiveSkills> {
  const logger = input.logger ?? console;
  const homeDir = getHomeDir(input);
  const env = { ...process.env, ...input.env };
  const generatedRoot = path.join(
    getGlobalOpenCodeConfigDir(env, homeDir),
    'agent-hive',
    'generated',
    'opencode-skills',
  );
  const packagedSkillsDir = input.packagedSkillsDir ?? resolvePackagedSkillsDir(input.moduleUrl);
  const bundledSkills = await readBundledSkills(packagedSkillsDir, logger);
  const disabledSkills = new Set(input.disableSkills);
  const eligibleSkills: BundledSkillSource[] = [];
  const skipped: PreparedNativeHiveSkills['skipped'] = [];

  for (const skill of bundledSkills) {
    if (disabledSkills.has(skill.parsed.name)) {
      skipped.push({ name: skill.parsed.name, reason: 'disabled' });
      continue;
    }

    eligibleSkills.push(skill);
  }
  if (!eligibleSkills.length) return { skillsByName: new Map(), skipped };
  return { ...await materializeSkills(generatedRoot, eligibleSkills, logger), skipped };
}
