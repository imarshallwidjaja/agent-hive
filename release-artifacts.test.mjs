import assert from 'node:assert/strict';
import fs from 'node:fs';
import { builtinModules, findPackageJSON } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { describe, it } from 'node:test';
import ts from 'typescript';

const workspaceRoot = path.resolve(import.meta.dirname);
const releaseVersion = readJson('package.json').version;
const hiveCoreRoot = path.join(workspaceRoot, 'packages', 'hive-core');
const opencodeHiveRoot = path.join(workspaceRoot, 'packages', 'opencode-hive');
const bunBinary = resolveBunBinary();

function readJson(relativePath) {
  return JSON.parse(fs.readFileSync(path.join(workspaceRoot, relativePath), 'utf8'));
}

function readText(relativePath) {
  return fs.readFileSync(path.join(workspaceRoot, relativePath), 'utf8');
}

function resolveBunBinary() {
  const homeDirectory = os.homedir();
  const candidates = [
    process.env.BUN_BINARY,
    process.env.BUN_INSTALL ? path.join(process.env.BUN_INSTALL, 'bin', process.platform === 'win32' ? 'bun.exe' : 'bun') : null,
    homeDirectory ? path.join(homeDirectory, '.bun', 'bin', process.platform === 'win32' ? 'bun.exe' : 'bun') : null,
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }

  try {
    const command = process.platform === 'win32' ? 'where' : 'which';
    return execFileSync(command, ['bun'], {
      encoding: 'utf8',
    }).trim().split(/\r?\n/, 1)[0];
  } catch {
    return null;
  }
}

function getCommandEnv() {
  if (!bunBinary) {
    return process.env;
  }

  return {
    ...process.env,
    PATH: `${path.dirname(bunBinary)}${path.delimiter}${process.env.PATH ?? ''}`,
  };
}

function runPackageCommand(packageRoot, command, args) {
  return execFileSync(command, args, {
    cwd: packageRoot,
    encoding: 'utf8',
    env: getCommandEnv(),
  });
}

function ensurePackageBuilt(packageRoot) {
  runPackageCommand(packageRoot, 'npm', ['run', 'build']);
}

function withPackedPackage(packageRoot, inspect) {
  ensurePackageBuilt(hiveCoreRoot);
  ensurePackageBuilt(packageRoot);
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-arkive-pack-'));
  const extractedRoot = path.join(temporaryRoot, 'extracted');
  fs.mkdirSync(extractedRoot);

  try {
    const stdout = runPackageCommand(packageRoot, 'npm', ['pack', '--json', '--pack-destination', temporaryRoot]);
    const packed = JSON.parse(stdout);
    // npm 12 keys pack results by package name; older npm returns an array.
    const results = Array.isArray(packed) ? packed : Object.values(packed);
    assert.equal(results.length, 1, 'Expected exactly one packed package');
    const [packResult] = results;
    const tarballPath = path.join(temporaryRoot, packResult.filename);
    execFileSync('tar', ['-xzf', tarballPath, '-C', extractedRoot]);
    return inspect(path.join(extractedRoot, 'package'), new Set(packResult.files.map((file) => file.path)), tarballPath);
  } finally {
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
  }
}

function assertPackedFile(fileSet, relativePath, packageName) {
  assert.equal(
    fileSet.has(relativePath),
    true,
    `${packageName} asset missing from npm pack dry run: ${relativePath}`
  );
}

const artifactTreeSkippedDirectories = new Set([
  '.claude',
  '.git',
  '.hive',
  '.hive2',
  '.idea',
  '.opencode',
  '.sisyphus',
  '.tmp',
  '.vscode',
  'coverage',
  'dist',
  'gistpad',
  'node_modules',
  'opencode-antigravity-auth',
  'out',
  'tmp',
]);

function copyReleaseArtifactTree(sourceRoot, targetRoot) {
  fs.cpSync(sourceRoot, targetRoot, {
    recursive: true,
    filter: (sourcePath) => !artifactTreeSkippedDirectories.has(path.basename(sourcePath)),
  });
}

const localityIgnoredRoots = ['.tmp', 'gistpad', 'opencode-antigravity-auth'];

const obsoleteReferenceMarkdown =
  '# Obsolete references\n\nGETTING-STARTED.md, HOOK_CADENCE.md, and .github/agents/.\n';

const preexistingReferenceMarkdown =
  '# Operator-authored obsolete references\n\nGETTING-STARTED.md\n';

function plantLocalityFixtures(sourceRoot) {
  const fixtures = [];

  for (const location of localityIgnoredRoots) {
    const ownedRoot = path.join(sourceRoot, location);
    fs.mkdirSync(ownedRoot, { recursive: true });
    const ownedDirectory = fs.mkdtempSync(path.join(ownedRoot, 'oc-arkive-fixture-'));
    const markdownPath = path.join(ownedDirectory, 'obsolete-references.md');
    fs.writeFileSync(markdownPath, obsoleteReferenceMarkdown);
    fixtures.push({ location, markdownPath });
  }

  return fixtures;
}

function childTestEnv() {
  // A nested Node test runner must not inherit the parent runner's child-test
  // context: NODE_TEST_CONTEXT makes it suppress its own report.
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return env;
}

function isHiveCoreSpecifier(specifier) {
  return specifier === 'hive-core' || specifier.startsWith('hive-core/');
}

function staticModuleSpecifiers(source, fileName) {
  const sourceFile = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    fileName.endsWith('.js') ? ts.ScriptKind.JS : ts.ScriptKind.TS
  );
  const specifiers = new Set(sourceFile.typeReferenceDirectives.map((reference) => reference.fileName));
  const addStringLiteral = (node) => {
    if (ts.isStringLiteralLike(node)) specifiers.add(node.text);
  };

  const visit = (node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      addStringLiteral(node.moduleSpecifier);
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      if (node.moduleReference.expression) addStringLiteral(node.moduleReference.expression);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      addStringLiteral(node.argument.literal);
    } else if (ts.isCallExpression(node)) {
      const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === 'require';
      if ((isDynamicImport || isRequire) && node.arguments[0]) addStringLiteral(node.arguments[0]);
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return specifiers;
}

function assertNoHiveCoreModuleReference(source, fileName) {
  const references = [...staticModuleSpecifiers(source, fileName)].filter(isHiveCoreSpecifier);
  assert.deepEqual(references, [], `${fileName} should not reference unpacked hive-core modules`);
}

// The v2 host supplies exactly these modules at runtime and requires one shared Effect instance, so they are
// the only non-builtin bare specifiers a packed runtime file may import. Everything else must be bundled.
const hostProvidedModules = ['effect', '@opencode/plugin'];

function isNodeBuiltin(specifier) {
  const name = specifier.replace(/^node:/, '').split('/')[0];
  return specifier.startsWith('node:') || builtinModules.includes(name);
}

function isHostProvided(specifier) {
  return hostProvidedModules.some((moduleName) => specifier === moduleName || specifier.startsWith(`${moduleName}/`));
}

function unbundledBareSpecifiers(source, fileName) {
  return [...staticModuleSpecifiers(source, fileName)].filter(
    (specifier) => !specifier.startsWith('.') && !isNodeBuiltin(specifier)
  );
}

function declarationEntrypoints(packageJson) {
  const entrypoints = new Set();
  if (typeof packageJson.types === 'string') entrypoints.add(packageJson.types);
  if (typeof packageJson.typings === 'string') entrypoints.add(packageJson.typings);

  const visitExports = (value) => {
    if (!value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      if (key === 'types' && typeof child === 'string') entrypoints.add(child);
      else visitExports(child);
    }
  };
  visitExports(packageJson.exports);
  return [...entrypoints];
}

// A relative import in a declaration names the runtime file, which TypeScript maps to its declaration; only
// declaration files are candidates, so the walk never reads a runtime file that sits beside one.
function resolveDeclarationReference(filePath, specifier) {
  const unresolved = path.resolve(path.dirname(filePath), specifier);
  const runtimeExtension = unresolved.match(/\.(m|c)?js$/);
  const candidates = /\.d\.(?:m|c)?ts$/.test(unresolved)
    ? [unresolved]
    : runtimeExtension
      ? [`${unresolved.slice(0, -runtimeExtension[0].length)}.d.${runtimeExtension[1] ?? ''}ts`]
      : [`${unresolved}.d.ts`, path.join(unresolved, 'index.d.ts')];
  return candidates.find((candidate) => fs.existsSync(candidate) && fs.statSync(candidate).isFile());
}

function assertPackedDeclarationGraph(packageRoot, packageJson) {
  const entrypoints = [...declarationEntrypoints(packageJson), 'dist/v2/client.d.ts'];
  assert.ok(entrypoints.length > 0, 'packed oc-arkive manifest should declare a public type entrypoint');

  const pending = entrypoints.map((entrypoint) => path.resolve(packageRoot, entrypoint));
  const visited = new Set();
  const barePackages = new Set();
  while (pending.length > 0) {
    const filePath = pending.pop();
    assert.ok(filePath.startsWith(`${packageRoot}${path.sep}`), `declaration path escapes package: ${filePath}`);
    assert.ok(fs.existsSync(filePath), `packed declaration entrypoint or dependency is missing: ${path.relative(packageRoot, filePath)}`);
    if (visited.has(filePath)) continue;
    visited.add(filePath);

    const source = fs.readFileSync(filePath, 'utf8');
    assertNoHiveCoreModuleReference(source, path.relative(packageRoot, filePath));
    for (const specifier of staticModuleSpecifiers(source, filePath)) {
      if (!specifier.startsWith('.')) {
        if (!isNodeBuiltin(specifier)) barePackages.add(packageName(specifier));
        continue;
      }
      const resolved = resolveDeclarationReference(filePath, specifier);
      assert.ok(resolved, `packed declaration dependency is missing: ${specifier} from ${path.relative(packageRoot, filePath)}`);
      pending.push(resolved);
    }
  }

  // A bare declaration import resolves for an installed consumer only through the packed manifest, never through
  // the host runtime or the workspace.
  const declared = new Set(
    ['dependencies', 'optionalDependencies', 'peerDependencies'].flatMap((type) => Object.keys(packageJson[type] ?? {}))
  );
  assert.deepEqual(
    [...barePackages].filter((name) => !declared.has(name)),
    [],
    'every package imported by the public declaration closure should be declared by the packed manifest'
  );
}

function packageName(specifier) {
  const [scopeOrName, scopedName] = specifier.split('/');
  return scopeOrName.startsWith('@') ? `${scopeOrName}/${scopedName}` : scopeOrName;
}

// Installs only the packed tarball plus the compiler and Node typings into an empty project outside the workspace,
// then type-checks the public entry with library checking on in each module-resolution mode a consumer can use. A
// declaration import that only the workspace, or a hand-installed extra package, can resolve fails here.
const consumerModes = [
  { name: 'NodeNext native ESM', module: 'NodeNext', moduleResolution: 'NodeNext' },
  { name: 'Bundler', module: 'ESNext', moduleResolution: 'bundler' },
];

function typeCheckPackedConsumer(tarballPath) {
  const { devDependencies } = readJson('packages/opencode-hive/package.json');
  const consumerRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-arkive-consumer-'));

  try {
    fs.writeFileSync(path.join(consumerRoot, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
    execFileSync(
      'npm',
      [
        'install', '--no-audit', '--no-fund', '--ignore-scripts', '--prefer-offline',
        tarballPath, `typescript@${ts.version}`, `@types/node@${devDependencies['@types/node']}`,
      ],
      { cwd: consumerRoot, encoding: 'utf8', stdio: 'pipe', env: getCommandEnv() }
    );
    // The plain import is what an installed consumer compiles. Equal<> then fails when a
    // declaration import was erased to any or resolves to a different type than the host's own.
    fs.writeFileSync(
      path.join(consumerRoot, 'consumer.ts'),
      [
        "import type { Plugin as V2Plugin } from '@opencode/plugin/effect';",
        "import type { Effect, Scope } from 'effect';",
        "import plugin from 'oc-arkive';",
        "import { createVerifiedReadAccess, ReadAccessError, type ChildSettlement, type TargetCheck, type VerifiedReadAccess } from 'oc-arkive/dist/v2/client.js';",
        "import type { OpenCode } from '@opencode/client';",
        'type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;',
        'export const v2Context: Equal<Parameters<typeof plugin.effect>[0], V2Plugin.Context> = true;',
        'export const v2Result: Equal<ReturnType<typeof plugin.effect>, Effect.Effect<void, never, Scope.Scope>> = true;',
        'export const id: string = plugin.id;',
        'const reader = createVerifiedReadAccess({ server: { url: "http://localhost:4096", username: "opencode" }, identity: { nonce: "activation" }, directory: "/project" });',
        'type Client = ReturnType<typeof OpenCode.make>;',
        'export const active: Equal<ReturnType<typeof reader.sessionActive>, ReturnType<Client["session"]["active"]>> = true;',
        'export const messages: Equal<ReturnType<typeof reader.messageList>, ReturnType<Client["message"]["list"]>> = true;',
        'export const relationship: Equal<Awaited<ReturnType<typeof reader.checkTarget>>["relationship"], "self" | "child" | "descendant" | "other"> = true;',
        '// The returned reader carries the observed lineage and the settlement read as required members.',
        'export const observed: Equal<Awaited<ReturnType<typeof reader.checkTarget>>["observed"], { parentID?: string; directory?: string }> = true;',
        'export const settlement: Equal<typeof reader.childSettlement, (input: { parentID: string; childID: string }, signal?: AbortSignal) => Promise<ChildSettlement>> = true;',
        '// The 5.3.0 shapes still construct and implement: a two-field check and a four-method reader.',
        'export const legacyCheck: TargetCheck = { relationship: "child", placement: "this-location" };',
        'export const legacyReader: VerifiedReadAccess = { sessionActive: reader.sessionActive, sessionGet: reader.sessionGet, messageList: reader.messageList, checkTarget: async () => legacyCheck };',
        'export const widened: VerifiedReadAccess = reader;',
        'export const error = new ReadAccessError("wrong_instance", "replaced");',
        '// @ts-expect-error The connection remains typed, rather than erased to any.',
        'createVerifiedReadAccess({ server: { url: 42, username: "opencode" }, identity: { nonce: "n" }, directory: "/project" });',
        '',
      ].join('\n')
    );
    for (const mode of consumerModes) {
      fs.writeFileSync(
        path.join(consumerRoot, 'tsconfig.json'),
        JSON.stringify({
          compilerOptions: {
            module: mode.module, moduleResolution: mode.moduleResolution, target: 'ESNext',
            strict: true, skipLibCheck: false, noEmit: true, types: ['node'],
          },
          files: ['consumer.ts'],
        })
      );
      try {
        execFileSync(process.execPath, [path.join(consumerRoot, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', consumerRoot], {
          cwd: consumerRoot, encoding: 'utf8', stdio: 'pipe',
        });
      } catch (error) {
        assert.fail(`packed consumer should type-check the public entry with library checks under ${mode.name}:\n${error.stdout}${error.stderr}`);
      }
    }
    assertPackedNativeLock(consumerRoot);
    assertPackedV2AdapterEvaluates(consumerRoot);
  } finally {
    fs.rmSync(consumerRoot, { recursive: true, force: true });
  }
}

// Evaluates the installed v2 adapter, whose bundled @opencode/client and @opencode/schema code runs against the external
// Effect, under the Effect release the installed @opencode/plugin depends on, which is the one the qualified host ships.
function assertPackedV2AdapterEvaluates(consumerRoot) {
  fs.writeFileSync(path.join(consumerRoot, 'v2-adapter.mjs'), [
    "import { readFileSync } from 'node:fs';",
    "import { createRequire, findPackageJSON } from 'node:module';",
    "import { pathToFileURL } from 'node:url';",
    "const entry = pathToFileURL(createRequire(import.meta.url).resolve('oc-arkive/dist/v2/plugin.js'));",
    "const adapter = await import(entry);",
    '// The manifests of the packages the adapter itself resolves.',
    "const manifest = (name) => JSON.parse(readFileSync(findPackageJSON(name, entry), 'utf8'));",
    "const sdk = manifest('@opencode/plugin');",
    "const effect = manifest('effect');",
    "process.stdout.write(JSON.stringify({ activate: typeof adapter.activate, effect: effect.version, sdkEffect: sdk.dependencies.effect }));",
    '',
  ].join('\n'));
  let output;
  try {
    output = execFileSync(process.execPath, [path.join(consumerRoot, 'v2-adapter.mjs')], { cwd: consumerRoot, encoding: 'utf8', stdio: 'pipe', env: { ...process.env, NODE_PATH: '' } });
  } catch (error) {
    assert.fail(`the installed v2 adapter should evaluate under the host's Effect release:\n${error.stdout}${error.stderr}`);
  }
  const observed = JSON.parse(output);
  assert.equal(observed.activate, 'function', 'the installed v2 adapter should export activate');
  assert.equal(observed.effect, observed.sdkEffect, 'the installed Effect should be the release @opencode/plugin depends on');
}

// Runs the installed plugin outside the workspace and takes a real Hive lock: a project context write. The Koffi
// binary that loads must come from the consumer's own install, so a workspace or source-tree copy cannot satisfy it.
function assertPackedNativeLock(consumerRoot) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-arkive-native-lock-'));
  try {
    const project = path.join(scratch, 'project');
    const home = path.join(scratch, 'home');
    fs.mkdirSync(path.join(project, '.hive'), { recursive: true });
    fs.mkdirSync(home);
    fs.writeFileSync(path.join(consumerRoot, 'native-lock.mjs'), [
      "import { createRequire } from 'node:module';",
      "import { Effect, Stream } from 'effect';",
      "import plugin from 'oc-arkive';",
      'const [project] = process.argv.slice(2);',
      "const accept = () => Effect.succeed({ dispose: Effect.void });",
      "const tools = new Map();",
      "const transform = (register) => Effect.sync(() => { register({ add: (tool) => tools.set(tool.name, tool), update() {}, namespace() {} }); return { dispose: Effect.void }; });",
      "const host = { location: { directory: project, project: { id: 'packed', directory: project } }, options: {},",
      "  rpc: { register: accept }, agent: { transform: accept }, command: { transform: accept }, skill: { transform: accept },",
      "  session: { hook: accept }, tool: { transform, hook: accept }, event: { subscribe: () => Stream.empty } };",
      "const context = { sessionID: 'primary', messageID: 'message', agent: 'hive-master', id: 'call', progress: () => Effect.void };",
      "const content = '---\\ndescription: Packed lock check\\nread_when: Never.\\nowner: release\\nreview_after: 2099-01-01\\n---\\nbody\\n';",
      "await Effect.runPromise(Effect.scoped(Effect.gen(function* () {",
      "  yield* plugin.effect(host);",
      "  yield* tools.get('hive_context_write').execute({ scope: 'project', name: 'packed-lock', content }, context);",
      "})));",
      "const loaded = Object.keys(createRequire(import.meta.url).cache).filter((file) => file.endsWith('koffi.node'));",
      'process.stdout.write(JSON.stringify({ loaded }));',
      '',
    ].join('\n'));
    let output;
    try {
      output = execFileSync(process.execPath, [path.join(consumerRoot, 'native-lock.mjs'), project], {
        cwd: consumerRoot, encoding: 'utf8', stdio: 'pipe', env: { ...process.env, HOME: home, NODE_PATH: '' },
      });
    } catch (error) {
      assert.fail(`installed oc-arkive should take a native Hive lock:\n${error.stdout}${error.stderr}`);
    }
    const { loaded } = JSON.parse(output);
    assert.equal(loaded.length, 1, `exactly one koffi binary should load: ${loaded.join(', ')}`);
    assert.ok(
      fs.realpathSync(loaded[0]).startsWith(`${fs.realpathSync(path.join(consumerRoot, 'node_modules', 'koffi'))}${path.sep}`),
      `koffi should load from the installed dependency, not ${loaded[0]}`,
    );
    assert.ok(fs.readdirSync(path.join(project, '.hive', '.locks')).some((name) => name.endsWith('.lock')), 'the context write should leave its lock anchor');
    assert.ok(fs.existsSync(path.join(project, '.hive', 'context', 'packed-lock.md')), 'the locked context write should complete');
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

describe(`release ${releaseVersion} artifact contract on main`, () => {
  it(`bumps root and OpenCode runtime manifests to ${releaseVersion}`, () => {
    for (const file of [
      'package.json',
      'packages/hive-core/package.json',
      'packages/opencode-hive/package.json',
      'packages/vscode-hive/package.json',
    ]) {
      assert.equal(readJson(file).version, releaseVersion, `${file} should be ${releaseVersion}`);
    }
  });

  it('declares canonical repository metadata in every package manifest', () => {
    const canonicalRepository = {
      url: 'https://github.com/imarshallwidjaja/agent-hive.git',
      homepage: 'https://github.com/imarshallwidjaja/agent-hive#readme',
      bugs: 'https://github.com/imarshallwidjaja/agent-hive/issues',
    };
    for (const file of [
      'packages/hive-core/package.json',
      'packages/opencode-hive/package.json',
      'packages/vscode-hive/package.json',
    ]) {
      const manifest = readJson(file);
      assert.deepEqual(
        { url: manifest.repository?.url, homepage: manifest.homepage, bugs: manifest.bugs?.url },
        canonicalRepository,
        `${file} should declare the canonical repository metadata`
      );
    }
  });

  it('declares MIT in every manifest and ships the MIT text beside each package, keeping the copyright lines', () => {
    const packageLock = readJson('package-lock.json');
    const expectedLicenses = [
      ['LICENSE', 'package.json', 'Copyright (c) 2024 tctinh'],
      ['packages/hive-core/LICENSE', 'packages/hive-core/package.json', 'Copyright (c) 2024 tctinh'],
      ['packages/opencode-hive/LICENSE', 'packages/opencode-hive/package.json', 'Copyright (c) 2024 tctinh'],
      ['packages/vscode-hive/LICENSE', 'packages/vscode-hive/package.json', 'Copyright (c) 2025 tctinh'],
    ];

    for (const [licensePath, manifestPath, copyright] of expectedLicenses) {
      const text = readText(licensePath);
      assert.equal(readJson(manifestPath).license, 'MIT', `${manifestPath} should declare MIT`);
      assert.ok(text.startsWith(`MIT License\n\n${copyright}\n\nPermission is hereby granted`), `${licensePath} should be the MIT text with its copyright line`);
      assert.doesNotMatch(text, /Commons Clause|Creative Commons|NonCommercial/i, `${licensePath} should carry no non-commercial restriction`);
      assert.equal(text, readText('LICENSE').replace('Copyright (c) 2024 tctinh', copyright), `${licensePath} should differ from the root MIT text only in its copyright year`);
    }
    for (const workspacePath of ['packages/hive-core', 'packages/opencode-hive', 'packages/vscode-hive']) {
      assert.equal(packageLock.packages[workspacePath].license, 'MIT', `package-lock.json should record MIT for ${workspacePath}`);
    }
  });

  it(`refreshes tracked OpenCode lockfile markers to ${releaseVersion}`, () => {
    const packageLock = readJson('package-lock.json');
    const bunLock = readText('bun.lock');
    const coreVersion = readJson('packages/hive-core/package.json').version;
    const opencodeManifest = readJson('packages/opencode-hive/package.json');
    const vscodeManifest = readJson('packages/vscode-hive/package.json');
    const escapedReleaseVersion = releaseVersion.replaceAll('.', '\\.');

    assert.equal(opencodeManifest.devDependencies['hive-core'], coreVersion, 'oc-arkive should pin its hive-core devDependency to the exact workspace version');
    assert.equal(vscodeManifest.dependencies['hive-core'], coreVersion, 'vscode-arkive should pin its hive-core dependency to the exact workspace version');
    assert.equal(opencodeManifest.dependencies?.['hive-core'], undefined, 'oc-arkive should not ship hive-core as a runtime dependency');
    assert.equal(opencodeManifest.optionalDependencies?.['hive-core'], undefined, 'oc-arkive should not ship hive-core as an optional dependency');
    assert.equal(opencodeManifest.peerDependencies?.['hive-core'], undefined, 'oc-arkive should not expose hive-core as a peer dependency');

    assert.equal(packageLock.version, releaseVersion, `package-lock.json root version should be ${releaseVersion}`);
    assert.equal(packageLock.packages[''].version, releaseVersion, `package-lock.json workspace root should be ${releaseVersion}`);
    assert.equal(packageLock.packages['packages/hive-core'].version, releaseVersion, `package-lock.json hive-core version should be ${releaseVersion}`);
    assert.equal(packageLock.packages['packages/opencode-hive'].version, releaseVersion, `package-lock.json oc-arkive version should be ${releaseVersion}`);
    assert.equal(packageLock.packages['node_modules/oc-arkive']?.resolved, 'packages/opencode-hive', 'package-lock.json should link oc-arkive to packages/opencode-hive');
    assert.equal(packageLock.packages['node_modules/opencode-hive'], undefined, 'package-lock.json should not keep the old opencode-hive workspace link');
    assert.equal(packageLock.packages['packages/vscode-hive'].version, releaseVersion, `package-lock.json vscode-arkive version should be ${releaseVersion}`);
    assert.equal(packageLock.packages['node_modules/vscode-arkive']?.resolved, 'packages/vscode-hive', 'package-lock.json should link vscode-arkive to packages/vscode-hive');
    assert.equal(packageLock.packages['node_modules/vscode-hive'], undefined, 'package-lock.json should not keep the old vscode-hive workspace link');
    assert.deepEqual(
      packageLock.packages['node_modules/hive-core'],
      { resolved: 'packages/hive-core', link: true },
      'package-lock.json should link hive-core to the local workspace'
    );

    assert.match(bunLock, new RegExp(`"name": "hive-core",\\s+"version": "${escapedReleaseVersion}"`, 's'));
    assert.match(bunLock, new RegExp(`"name": "oc-arkive",\\s+"version": "${escapedReleaseVersion}"`, 's'));
    assert.match(bunLock, new RegExp(`"name": "vscode-arkive",\\s+"version": "${escapedReleaseVersion}"`, 's'));
    assert.match(bunLock, /"oc-arkive": \["oc-arkive@workspace:packages\/opencode-hive"\]/);
    assert.match(bunLock, /"vscode-arkive": \["vscode-arkive@workspace:packages\/vscode-hive"\]/);
    assert.doesNotMatch(bunLock, /"opencode-hive": \["opencode-hive@workspace:packages\/opencode-hive"\]/);
    assert.doesNotMatch(bunLock, /"vscode-hive": \["vscode-hive@workspace:packages\/vscode-hive"\]/);
  });

  it('pins the v2 host-facing libraries to the qualified host release', () => {
    const { dependencies, devDependencies } = readJson('packages/opencode-hive/package.json');
    assert.deepEqual(
      {
        '@opencode/client': dependencies['@opencode/client'],
        '@opencode/plugin': dependencies['@opencode/plugin'],
        '@opencode/schema': devDependencies['@opencode/schema'],
        '@types/json-schema': dependencies['@types/json-schema'],
        effect: devDependencies.effect,
        zod: devDependencies.zod,
      },
      {
        '@opencode/client': '2.5.1',
        '@opencode/plugin': '2.5.1',
        '@opencode/schema': '2.5.1',
        '@types/json-schema': '7.0.15',
        effect: '4.1.0',
        zod: '4.1.8',
      },
      'oc-arkive should build against the exact v2 host libraries and the Zod version that matches tool.schema'
    );
    assert.equal(devDependencies['@opencode/plugin'], undefined, '@opencode/plugin is a dependency, not a duplicate dev dependency');
    assert.equal(devDependencies['@opencode/client'], undefined, '@opencode/client is a dependency, not a duplicate dev dependency');
    // The bundle inlines @opencode/client and @opencode/schema code that calls the host's external Effect, so all three
    // must be the releases the host's own plugin SDK depends on. A skew here is what failed v2 activation before.
    // Resolve from the package that depends on it: npm ci can nest it under packages/opencode-hive instead of hoisting
    // it, and its exports do not publish ./package.json, so find the manifest of the entry it resolves to.
    const sdkManifest = findPackageJSON('@opencode/plugin', pathToFileURL(path.join(opencodeHiveRoot, 'package.json')));
    const sdk = JSON.parse(fs.readFileSync(sdkManifest, 'utf8'));
    assert.equal(sdk.version, dependencies['@opencode/plugin'], 'the installed @opencode/plugin should be the pinned release');
    assert.deepEqual(
      { effect: devDependencies.effect, '@opencode/client': dependencies['@opencode/client'], '@opencode/schema': devDependencies['@opencode/schema'] },
      { effect: sdk.dependencies.effect, '@opencode/client': sdk.dependencies['@opencode/client'], '@opencode/schema': sdk.dependencies['@opencode/schema'] },
      'Effect, client and schema should match the published @opencode/plugin manifest of the qualified host release'
    );
  });

  it('distinguishes real hive-core module references from comments and ordinary strings', () => {
    assert.doesNotThrow(() => assertNoHiveCoreModuleReference(
      "// import 'hive-core'\nconst packageName = 'hive-core';",
      'allowed.js'
    ));

    for (const source of [
      "import value from 'hive-core';",
      "export { value } from 'hive-core/subpath';",
      "const value = import('hive-core');",
      "const value = require('hive-core/subpath');",
      "type Value = import('hive-core').Value;",
      "/// <reference types=\"hive-core\" />",
    ]) {
      assert.throws(() => assertNoHiveCoreModuleReference(source, 'rejected.ts'), /unpacked hive-core modules/);
    }
  });

  it('walks the declaration closure through declaration files, never the runtime files beside them', () => {
    const packageRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-arkive-declarations-'));
    try {
      const write = (relativePath, text) => {
        fs.mkdirSync(path.dirname(path.join(packageRoot, relativePath)), { recursive: true });
        fs.writeFileSync(path.join(packageRoot, relativePath), text);
      };
      // Each runtime file imports a package the manifest does not declare; only its declaration counts.
      write('dist/index.d.ts', "export * from './tool.js';\nexport type { Reader } from './v2/client.js';\n");
      write('dist/tool.js', "import 'runtime-only-package';\n");
      write('dist/tool.d.ts', "export declare const tool: string;\n");
      write('dist/v2/client.js', "import 'runtime-only-package';\n");
      write('dist/v2/client.d.ts', "export type Reader = string;\n");
      const manifest = { name: 'fixture', types: 'dist/index.d.ts', dependencies: {} };
      const realRoot = fs.realpathSync(packageRoot);
      assert.equal(resolveDeclarationReference(path.join(realRoot, 'dist/index.d.ts'), './tool.js'), path.join(realRoot, 'dist/tool.d.ts'));
      assert.doesNotThrow(() => assertPackedDeclarationGraph(realRoot, manifest));
      // A runtime file with no declaration beside it is a missing declaration, not a resolved one.
      fs.rmSync(path.join(realRoot, 'dist/tool.d.ts'));
      assert.throws(() => assertPackedDeclarationGraph(realRoot, manifest), /packed declaration dependency is missing: \.\/tool\.js/);
    } finally {
      fs.rmSync(packageRoot, { recursive: true, force: true });
    }
  });

  it(`refreshes the OpenCode plugin manifest to ${releaseVersion}`, () => {
    const opencodePluginJson = readJson('packages/opencode-hive/plugin.json');

    assert.equal(opencodePluginJson.version, releaseVersion, `packages/opencode-hive/plugin.json should be ${releaseVersion}`);
  });

  it(`publishes ${releaseVersion} release notes and changelog entries in descending order`, () => {
    assert.equal(
      fs.existsSync(path.join(workspaceRoot, `docs/releases/v${releaseVersion}.md`)),
      true,
      `docs/releases/v${releaseVersion}.md should exist`
    );

    const changelog = readText('CHANGELOG.md');
    const changelogCurrentHeader = `## [${releaseVersion}]`;
    const previousVersionMatch = changelog.match(/^## \[(?!Unreleased\])([^\]]+)\]/m);
    const previousVersionHeader = previousVersionMatch ? `## [${previousVersionMatch[1]}]` : null;

    assert.notEqual(
      changelog.indexOf(changelogCurrentHeader),
      -1,
      `CHANGELOG.md should include a ${releaseVersion} entry`
    );

    if (previousVersionHeader !== null && previousVersionHeader !== changelogCurrentHeader) {
      assert.notEqual(
        changelog.indexOf(previousVersionHeader),
        -1,
        `CHANGELOG.md should include a ${previousVersionHeader} entry`
      );
      assert.ok(
        changelog.indexOf(changelogCurrentHeader) < changelog.indexOf(previousVersionHeader),
        `CHANGELOG.md should list ${releaseVersion} before ${previousVersionHeader.replace('## [', '').replace(']', '')}`
      );
    }
  });

  it('removes the broken release:prepare helper and runs the release artifact contract from release:check', () => {
    const packageJson = readJson('package.json');

    assert.equal(packageJson.scripts['release:prepare'], undefined, 'package.json should not advertise release:prepare');
    assert.equal(typeof packageJson.scripts['release:check'], 'string', 'package.json should keep release:check');
    assert.match(
      packageJson.scripts['release:check'],
      /node --test release-artifacts\.test\.mjs/,
      'package.json should run the release artifact contract from release:check'
    );
    const hiveCoreBuildIndex = packageJson.scripts['release:check'].indexOf('bun run --filter hive-core build');
    const vscodeBuildIndex = packageJson.scripts['release:check'].indexOf('bun run --filter vscode-arkive build');
    const vscodeBundleTestIndex = packageJson.scripts['release:check'].indexOf('node --test release-vscode-bundle.test.mjs');

    assert.notEqual(hiveCoreBuildIndex, -1, 'package.json should build hive-core from release:check');
    assert.notEqual(vscodeBuildIndex, -1, 'package.json should build vscode-arkive from release:check');
    assert.notEqual(vscodeBundleTestIndex, -1, 'package.json should run release-vscode-bundle.test.mjs from release:check');
    assert.ok(
      hiveCoreBuildIndex < vscodeBundleTestIndex,
      'package.json should build hive-core before release-vscode-bundle.test.mjs'
    );
    assert.ok(
      vscodeBuildIndex < vscodeBundleTestIndex,
      'package.json should build vscode-arkive before release-vscode-bundle.test.mjs'
    );
  });

  it('packs every oc-arkive asset and type-checks the tarball in a clean consumer', () => {
    withPackedPackage(opencodeHiveRoot, (packageRoot, packedFiles, tarballPath) => {
      assertPackedFile(packedFiles, 'dist/index.js', 'oc-arkive');
      assertPackedFile(packedFiles, 'LICENSE', 'oc-arkive');
      assert.equal(fs.readFileSync(path.join(packageRoot, 'LICENSE'), 'utf8'), readText('LICENSE'), 'packed oc-arkive LICENSE should be the root MIT text');
      assertPackedFile(packedFiles, 'schema/agent_hive.schema.json', 'oc-arkive');
      assertPackedFile(packedFiles, 'schema/agent_hive.override.schema.json', 'oc-arkive');
      assert.ok(
        [...packedFiles].some((filePath) => filePath.startsWith('skills/')),
        'README-promised oc-arkive asset missing from npm pack: skills/'
      );
      // Disclosed skill references ship inside their skill directory, and the repository-only evaluation harness does not.
      for (const reference of [
        'dispatching-parallel-agents/references/launch-examples.md',
        'parallel-exploration/references/research-examples.md',
        'executing-plans/references/task-milestones.md',
        'writing-plans/references/verification-planning.md',
        'context-engineering/references/mutation-and-recovery.md',
        'systematic-debugging/references/diagnostic-techniques.md',
        'security-audit/references/vuln-classes.md',
        'security-audit/references/local-pentest.md',
      ]) {
        assertPackedFile(packedFiles, `skills/${reference}`, 'oc-arkive');
        assert.ok(fs.statSync(path.join(packageRoot, 'skills', reference)).size > 0, `packed ${reference} should not be empty`);
      }
      // The vendored web-platform corpus ships with both license texts; its repository-only sync script does not.
      // Every guide an index links to must be in the tarball, so a skill that reaches it through the index never hits a missing file.
      const webGuidance = 'skills/modern-web-guidance';
      const indexCategories = [
        'accessibility', 'built-in-ai', 'css', 'forms', 'html', 'js', 'performance', 'privacy', 'pwa', 'security',
        'ui-atoms', 'ui-behaviors', 'ui-components', 'user-experience', 'visual-design', 'wasm', 'webmcp',
      ];
      const indexedGuides = new Set();
      for (const category of indexCategories) {
        const index = `${webGuidance}/references/index/${category}.md`;
        assertPackedFile(packedFiles, index, 'oc-arkive');
        const text = fs.readFileSync(path.join(packageRoot, index), 'utf8');
        for (const match of text.matchAll(/\]\(\.\.\/\.\.\/(guides\/[a-z0-9-]+\/[a-z0-9-]+\.md)\)/g)) indexedGuides.add(match[1]);
      }
      assert.equal(
        [...packedFiles].filter((filePath) => filePath.startsWith(`${webGuidance}/references/index/`)).length,
        indexCategories.length,
        'packed modern-web-guidance should ship exactly the 17 category indexes'
      );
      assert.equal(indexedGuides.size, 208, 'packed modern-web-guidance indexes should link 208 unique guides');
      for (const vendored of [
        `${webGuidance}/SKILL.md`,
        `${webGuidance}/UPSTREAM.md`,
        `${webGuidance}/LICENSE.apache-2.0`,
        `${webGuidance}/LICENSE.cc-by-4.0`,
        `${webGuidance}/references/legacy-patterns.md`,
        ...[...indexedGuides].map((guide) => `${webGuidance}/${guide}`),
      ]) {
        assertPackedFile(packedFiles, vendored, 'oc-arkive');
        assert.ok(fs.statSync(path.join(packageRoot, vendored)).size > 0, `packed ${vendored} should not be empty`);
      }
      assert.equal(
        [...packedFiles].filter((filePath) => filePath.startsWith('scripts/') || filePath.includes('sync-modern-web-guidance')).length,
        0,
        'the modern-web-guidance sync script should not ship in the oc-arkive tarball'
      );
      assert.equal(
        [...packedFiles].filter((filePath) => filePath.startsWith('evals/') || /(^|\/)(credentials|auth)[^/]*\.(json|mjs)$|(^|\/)\.env/.test(filePath)).length,
        0,
        'the evaluation harness and credential-shaped files should not ship in the oc-arkive tarball'
      );
      const packedManifest = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));
      // The public declarations import @opencode/plugin and, through it, JSON Schema types, so an installed consumer
      // can only resolve them if the tarball's required dependencies bring them.
      // Koffi is the one intentional runtime dependency the bundle leaves external: its loader selects the prebuilt
      // binary for the platform from the installed package, so the exact pin comes with every install.
      assert.deepEqual(packedManifest.dependencies, {
        '@opencode/client': '2.5.1',
        '@opencode/plugin': '2.5.1',
        '@types/json-schema': '7.0.15',
        'gray-matter': '^4.0.3',
        koffi: '2.16.3',
      });
      assert.equal(packedManifest.dependencies.koffi, readJson('packages/hive-core/package.json').dependencies.koffi, 'oc-arkive and hive-core should pin the same koffi');
      assert.deepEqual(packedManifest.peerDependencies, {
        effect: '>=4.1.0 <5',
      });
      assert.equal(packedManifest.peerDependenciesMeta, undefined, 'no peer dependency should be optional');
      const removedDirectDependencies = ['simple-git'];
      for (const dependencyType of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
        assert.equal(
          packedManifest[dependencyType]?.['hive-core'],
          undefined,
          `packed oc-arkive manifest should not include hive-core in ${dependencyType}`
        );
        for (const dependency of removedDirectDependencies) {
          assert.equal(
            packedManifest[dependencyType]?.[dependency],
            undefined,
            `packed oc-arkive manifest should not include ${dependency} in ${dependencyType}`
          );
        }
      }

      const executablePath = path.resolve(packageRoot, packedManifest.main);
      assert.ok(executablePath.startsWith(`${packageRoot}${path.sep}`), 'packed executable path should stay inside the package');
      assert.ok(fs.existsSync(executablePath), `packed executable is missing: ${packedManifest.main}`);
      assertPackedFile(packedFiles, 'dist/v2/plugin.js', 'oc-arkive');
      assertPackedFile(packedFiles, 'dist/v2/client.js', 'oc-arkive');
      for (const relativePath of [...packedFiles].filter((file) => file.startsWith('dist/') && file.endsWith('.js'))) {
        const unexpected = unbundledBareSpecifiers(fs.readFileSync(path.join(packageRoot, relativePath), 'utf8'), relativePath).filter(
          (specifier) => !isHostProvided(specifier)
        );
        assert.deepEqual(unexpected, [], `${relativePath} should bundle everything except host-provided modules`);
      }
      // Tool errors, model references and provider IDs come from the host through @opencode/plugin/effect. A bundled copy
      // would define a second Tool.Error class, which the host does not recognize as its own tool failure.
      for (const relativePath of [...packedFiles].filter((file) => file.startsWith('dist/') && file.endsWith('.js'))) {
        assert.doesNotMatch(
          fs.readFileSync(path.join(packageRoot, relativePath), 'utf8'),
          /TaggedError\(\)\(["']Tool\.Error["']|identifier: ["']Model\.Ref["']|brand\(["']Provider\.ID["']\)/,
          `${relativePath} should not bundle the host's Tool, Model or Provider schema`
        );
      }
      const nativeLoaders = [...packedFiles]
        .filter((file) => file.startsWith('dist/') && file.endsWith('.js'))
        .filter((file) => fs.readFileSync(path.join(packageRoot, file), 'utf8').includes('typeof __HIVE_KOFFI_MODULE__'));
      assert.equal(nativeLoaders.length, 1, 'one packed chunk should load koffi from the installed dependency at run time');
      assertPackedDeclarationGraph(packageRoot, packedManifest);
      typeCheckPackedConsumer(tarballPath);
    });
  });
});

describe('release documentation artifact locality', () => {
  it('runs the documentation contract in an isolated staging tree without Git metadata', () => {
    const scratchRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-arkive-docs-staging-'));
    const fixtureSource = path.join(scratchRoot, 'source');
    const stagingRoot = path.join(scratchRoot, 'staging');

    try {
      copyReleaseArtifactTree(workspaceRoot, fixtureSource);
      const preexistingPaths = localityIgnoredRoots.map((location) => {
        const directory = path.join(fixtureSource, location);
        fs.mkdirSync(directory, { recursive: true });
        const markdownPath = path.join(directory, 'obsolete-references.md');
        fs.writeFileSync(markdownPath, preexistingReferenceMarkdown);
        return markdownPath;
      });
      const plantedFixtures = plantLocalityFixtures(fixtureSource);

      copyReleaseArtifactTree(fixtureSource, stagingRoot);
      assert.equal(
        fs.existsSync(path.join(stagingRoot, '.git')),
        false,
        'isolated staging tree should not contain Git metadata'
      );
      for (const [index, location] of localityIgnoredRoots.entries()) {
        assert.equal(
          fs.readFileSync(preexistingPaths[index], 'utf8'),
          preexistingReferenceMarkdown,
          `pre-existing ${location}/obsolete-references.md should survive staging byte-for-byte`
        );
        assert.equal(
          fs.existsSync(path.join(stagingRoot, location)),
          false,
          `isolated staging tree should exclude ${location}`
        );
      }
      for (const fixture of plantedFixtures) {
        assert.equal(
          fs.readFileSync(fixture.markdownPath, 'utf8'),
          obsoleteReferenceMarkdown,
          `source fixture should hold the planted obsolete references: ${fixture.location}`
        );
      }

      const output = execFileSync(process.execPath, ['--test', '--test-reporter=tap', 'release-docs.test.mjs'], {
        cwd: stagingRoot,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: childTestEnv(),
      });

      assert.match(output, /# tests \d+/);
      assert.match(output, /# fail 0/);
      assert.match(output, /ok \d+ - keeps canonical documentation artifacts present/);

      for (const [index, location] of localityIgnoredRoots.entries()) {
        assert.equal(
          fs.readFileSync(preexistingPaths[index], 'utf8'),
          preexistingReferenceMarkdown,
          `staging should neither modify nor delete pre-existing ${location}/obsolete-references.md`
        );
      }
      for (const fixture of plantedFixtures) {
        assert.equal(
          fs.readFileSync(fixture.markdownPath, 'utf8'),
          obsoleteReferenceMarkdown,
          `staging should neither modify nor delete its source fixture: ${fixture.location}`
        );
      }
    } finally {
      fs.rmSync(scratchRoot, { recursive: true, force: true });
    }
  });
});
