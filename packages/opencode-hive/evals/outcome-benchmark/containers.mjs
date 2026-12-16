import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { chmodSync, copyFileSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import {
  AGENT_USER,
  GUARD,
  GUARD_USER,
  HARNESS_REL,
  gitOut,
  Docker,
  Resources,
  containerCreateArgs,
  assessContainerIsolation,
  verifyDockerBoundary,
  build,
  runtimeFailures,
} from '../instruction-contracts/runtime.mjs';
import { armGuard } from '../instruction-contracts/run.mjs';
import { authRequest, hostSpec, requiredLifetimeMs, splitModelRef } from '../instruction-contracts/hosts.mjs';
import { readAccessOnly, evidenceScanner, scanValue } from '../instruction-contracts/credentials.mjs';
import { directory, loadTasks, taskDir, verifiedResult } from './tasks.mjs';
import { outcomeOf, trialMeasurements } from './statistics.mjs';
import { CAPTURE_SECONDS, capturePatch } from './patch-retention.mjs';

export function hasAttributedRules(system, file, text) {
  const instruction = `Instructions from: ${file}\n${text}`;
  return Boolean(text.trim()) && system.some(part => part.text.includes(instruction));
}

// Ship the same predicate to the isolated observer. Only harness code goes into the module source.
const inside = `const rulesMatcherSource = ${JSON.stringify(hasAttributedRules.toString())};\n` +
  readFileSync(join(directory, 'inside.mjs'), 'utf8');
const randomId = () => randomBytes(12).toString('hex');
/** The benchmark modules a verifier container needs beside its task files. */
const VERIFIER_FILES = ['verify.mjs', 'fixture.mjs', 'paths.mjs'];
function requireSuccess(result, code) {
  if (result.code !== 0) throw new Error(code);
  return result.stdout;
}
export const errorCode = (error, fallback) => {
  const code = error?.code ?? error?.message;
  return /^[a-z_]+$/.test(code) ? code : fallback;
};

export async function environment(out) {
  const configDir = join(out, 'docker-config');
  mkdirSync(configDir);
  const docker = new Docker({ endpoint: 'unix:///var/run/docker.sock', configDir });
  const boundary = await verifyDockerBoundary(docker, process.env);
  if (!boundary.ok) throw new Error('docker_boundary_unconfirmed');
  const resources = new Resources(docker, join(out, 'resources.jsonl'), `outcome-${randomId()}`, boundary.engineId, {
    strictCreates: true,
  });
  return { docker, resources };
}

function retainedImage(ctx, id) {
  ctx.resources.record({ event: 'image_retained', kind: 'image', id });
  return id;
}

export async function buildImage(ctx, repoRoot, outDir, identities, kind) {
  mkdirSync(outDir);
  if (kind !== 'plugin') {
    const tree = `${identities.harnessCommit}:${HARNESS_REL}`;
    const archive = spawnSync('git', ['archive', tree], { cwd: repoRoot, maxBuffer: 16000000 });
    if (archive.status !== 0) throw new Error('harness_archive_failed');
    writeFileSync(join(outDir, 'harness.tar'), archive.stdout);
    mkdirSync(join(outDir, 'runtime/v2'), { recursive: true, mode: 0o755 });
    chmodSync(join(outDir, 'runtime'), 0o755);
    chmodSync(join(outDir, 'runtime/v2'), 0o755);
    for (const name of ['package.json', 'package-lock.json']) {
      const target = join(outDir, 'runtime/v2', name);
      writeFileSync(target, gitOut(['show', `${tree}/runtime/v2/${name}`], repoRoot), { mode: 0o644 });
      chmodSync(target, 0o644);
    }
    writeFileSync(join(outDir, 'Dockerfile'), readFileSync(join(directory, 'Dockerfile.stock')));
    const iid = join(outDir, 'runtime.iid');
    requireSuccess(
      await ctx.docker.run(['build', '--iidfile', iid, outDir], { timeoutMs: 1800000 }),
      'stock_build_failed',
    );
    return { image: retainedImage(ctx, readFileSync(iid, 'utf8').trim()), pluginSha256: null };
  }
  const { runtime, artifact } = await build(ctx.docker, ctx.resources, { repoRoot, outDir, identities });
  retainedImage(ctx, runtime.imageId);
  if (runtimeFailures(runtime).length || runtime.pluginTarballSha256 !== artifact.sha256)
    throw new Error('runtime_identity_mismatch');
  return { image: runtime.imageId, version: runtime.hosts.v2.version, pluginSha256: artifact.sha256 };
}

export async function buildFixtures(ctx, out) {
  const dir = join(out, 'fixtures-build');
  mkdirSync(dir);
  for (const file of ['Dockerfile.fixtures', 'prepare-fixture.sh'])
    copyFileSync(join(directory, file), join(dir, file));
  for (const { id } of loadTasks('all').filter(t => t.fixture)) {
    const dest = join(dir, 'tasks', id);
    mkdirSync(dest, { recursive: true });
    copyFileSync(join(taskDir(id), 'task.json'), join(dest, 'task.json'));
  }
  const iid = join(out, 'fixtures.iid');
  const built = await ctx.docker.run(['build', '--iidfile', iid, '-f', join(dir, 'Dockerfile.fixtures'), dir], { timeoutMs: 1800000 });
  writeFileSync(join(out, 'fixtures-build.log'), built.stdout + built.stderr);
  requireSuccess(built, 'fixtures_build_failed');
  return retainedImage(ctx, readFileSync(iid, 'utf8').trim());
}

export async function withFixturesImage(ctx, base, fixtures, dir) {
  const tag = async image => {
    const name = `outcome-benchmark:${image.slice('sha256:'.length)}`;
    requireSuccess(await ctx.docker.run(['tag', image, name]), 'fixtures_tag_failed');
    return name;
  };
  const fixtureTag = await tag(fixtures);
  const baseTag = await tag(base);
  const recipe = `FROM ${fixtureTag} AS fixtures\nFROM ${baseTag}\nCOPY --from=fixtures /opt/fixtures /opt/fixtures\nENV PATH=/opt/fixtures/tools/node_modules/.bin:$PATH\n`;
  const iid = join(dir, 'with-fixtures.iid');
  requireSuccess(await ctx.docker.run(['build', '--iidfile', iid, '-'], { input: recipe, timeoutMs: 900000 }), 'fixture_arm_build_failed');
  return retainedImage(ctx, readFileSync(iid, 'utf8').trim());
}

async function setupFixture(ctx, exec, image, task) {
  const tar = `/opt/fixtures-seeds/${task.id}.tar`;
  const id = await ctx.resources.create('container', labels => [
    'create', ...labels, '--network', 'none', '--read-only', '--user', AGENT_USER, '--entrypoint', 'base64', image, '-w0', tar,
  ]);
  let seed;
  try {
    seed = Buffer.from(requireSuccess(await ctx.docker.run(['start', '-a', id]), 'seed_unavailable'), 'base64');
  } finally {
    await ctx.resources.remove(id);
  }
  if (seed.length > task.maxArchiveBytes) throw new Error('verifier_overflow');
  // A checkout that already fails the export policy cannot yield a scored trial.
  if (evidenceScanner(null)(seed.toString('latin1'))) throw new Error('fixture_seed_contaminated');
  requireSuccess(await exec(['mkdir', '-p', '/work/proj']), 'fixture_setup_failed');
  requireSuccess(await exec(['tar', '-xf', '-', '-C', '/work/proj'], seed), 'fixture_setup_failed');
  const link = readFileSync(join(directory, 'fixture.mjs'), 'utf8');
  requireSuccess(await exec(['node', '--input-type=module', '-e',
    `${link}\nlinkDependencies(JSON.parse(process.argv[1]), '/work/proj')`, JSON.stringify(task)]), 'fixture_setup_failed');
}

export async function checkFixtureTasks(ctx, image, tasks) {
  for (const task of tasks) {
    const bundle = spawnSync('tar', ['-cf', '-', ...VERIFIER_FILES, 'tasks.mjs', `tasks/${task.id}`], { cwd: directory });
    if (bundle.status !== 0) throw new Error('control_archive_failed');
    const script = `export PATH=/opt/fixtures/tools/node_modules/.bin:$PATH
mkdir -p /tmp/opencode/check
cd /tmp/opencode/check
tar -xf -
node --input-type=module -e "import {checkTasks,loadTasks} from './tasks.mjs'; checkTasks(loadTasks(process.argv[1]))" "$1"`;
    const id = await ctx.resources.create('container', labels => [
      'create', ...labels, '-i', '--network', 'none', '--user', AGENT_USER, '--read-only', '--cap-drop', 'ALL',
      '--security-opt', 'no-new-privileges', '--memory', '4g', '--memory-swap', '4g', '--pids-limit', '1024',
      '--tmpfs', '/tmp:rw,exec,nosuid,nodev,size=2g', '-e', 'HOME=/tmp', '--entrypoint', 'sh', image, '-ec', script, '--', task.id,
    ]);
    try {
      const result = await ctx.docker.run(['start', '-ai', id], { input: bundle.stdout, timeoutMs: (task.verifierTimeoutSeconds * 2 + 60) * 1000 });
      process.stdout.write(result.stdout);
      if (result.code !== 0) {
        process.stderr.write(result.stderr);
        throw new Error('fixture_control_failed');
      }
    } finally {
      await ctx.resources.remove(id);
    }
  }
}

/**
 * Runs `use(exec)` in a started, isolation-checked and guarded container. The container is removed however `use` or
 * the checks end, before the caller releases the container's network.
 */
export async function withContainer(ctx, image, network, seconds, use) {
  const { docker, resources } = ctx;
  const ceilingSeconds = seconds + 120;
  const id = await resources.create('container', (labels) =>
    containerCreateArgs({ image, labels, network, password: randomId(), ceilingSeconds }),
  );
  try {
    requireSuccess(await docker.run(['start', id]), 'container_start_failed');
    const exec = (args, input, timeoutMs = 30000) =>
      docker.run(['exec', ...(input === undefined ? [] : ['-i']), '--user', AGENT_USER, id, ...args], {
        input,
        timeoutMs,
      });
    const status = await docker.json(['exec', '--user', GUARD_USER, id, 'node', GUARD, 'status']);
    const probe = await exec(['node', '/opt/ic/harness/fixture.ts', 'isolation-probe', '{}']);
    const inspect = await docker.json(['inspect', id]);
    if (
      !status?.ok ||
      status.armed ||
      !assessContainerIsolation(inspect?.[0], JSON.parse(probe.stdout), { network, ceilingSeconds }).ok
    )
      throw new Error('isolation_unconfirmed');
    await armGuard(ctx, id, seconds);
    return await use(exec);
  } finally {
    await resources.remove(id);
  }
}

/** Runs `use(network)` with a fresh bridge network for a live trial, or with no network for a mock one. */
async function withNetwork(ctx, live, use) {
  if (!live) return use('none');
  const network = await ctx.resources.create('network', (labels) => [
    'network',
    'create',
    '--driver',
    'bridge',
    ...labels,
    `outcome-${randomId()}`,
  ]);
  try {
    return await use(network);
  } finally {
    await ctx.resources.remove(network);
  }
}

export function credentialFor(provider, options, seconds) {
  if (provider === 'anthropic') {
    let key;
    if (options['anthropic-op-ref']) {
      const ref = options['anthropic-op-ref'];
      if (!ref.startsWith('op://')) throw new Error('invalid_op_reference');
      const result = spawnSync('/usr/bin/op', ['read', ref], { encoding: 'utf8', timeout: 30000 });
      if (result.status !== 0) throw new Error('op_read_failed');
      key = result.stdout.trim();
    } else key = process.env[options['anthropic-key-env'] ?? 'ANTHROPIC_API_KEY'];
    if (!key?.trim()) throw new Error('anthropic_key_missing');
    return { key };
  }
  const dir = mkdtempSync('/tmp/opencode/outcome-auth-');
  try {
    const file = join(dir, 'access.json');
    const r = spawnSync(
      process.execPath,
      [join(directory, '../instruction-contracts/export-v2-auth.mjs'), '--out', file],
      { timeout: 15000 },
    );
    if (r.status !== 0) throw new Error('oauth_export_failed');
    return readAccessOnly(file, { now: Date.now(), requiredMs: requiredLifetimeMs('v2', seconds * 1000, 60000) })
      .credential;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Shell reads run in a checkout directory. The checkout leaves the agent's container once, as one uncompressed archive,
// so a scan sees file bytes. Git stores objects compressed, so the verifier's container unpacks that same archive and
// reads its object database back decompressed; a missing or unreadable `.git` yields no objects and the verifier
// scores the checkout unreadable. Base64 is transport only.
export const ARCHIVE_LIMIT = 8 * 1024 * 1024;
export const OBJECTS_LIMIT = 32 * 1024 * 1024;
/** A producer interrupted by head has hit the cap. Preserve its bytes so the host can classify the overflow. */
async function scannedRead(read, command, limit, scan) {
  const script = `${command} | head -c ${limit + 1} | base64 -w0
s=( "\${PIPESTATUS[@]}" ); (( (s[0] == 0 || s[0] == 141) && s[1] == 0 && s[2] == 0 ))`;
  const bytes = Buffer.from(await read(script), 'base64');
  if (bytes.length > limit) throw new Error('verifier_overflow');
  if (scan(bytes.toString('latin1'))) throw new Error('checkout_contaminated');
  return bytes;
}
const checkoutReader = (exec) => async (script) =>
  requireSuccess(await exec(['bash', '-o', 'pipefail', '-c', `cd /work/proj && ${script}`]), 'snapshot_failed');
/** The one checkout archive the verifier receives, scanned as file bytes. */
export function exportCheckout(read, scan, task = {}) {
  const retained = task.verifyMode === 'working-tree';
  const setup = retained ? 'set --; if test -d ./.hive/.worktrees; then set -- ./.hive/.worktrees; fi; ' : '';
  const paths = retained ? '"$@" ' : '';
  const exclusions = task.fixture ? '--exclude=node_modules --exclude=.vite --exclude=dist ' : '';
  const command = `${setup}tar ${exclusions}-cf - ${paths}--exclude=./.hive .`;
  return scannedRead(read, command, task.maxArchiveBytes ?? ARCHIVE_LIMIT, scan);
}
/** Scans the decompressed Git objects of an unpacked export; run before any verifier output exists. */
export const scanCheckoutObjects = (read, scan) => scannedRead(read,
  '{ GIT_CEILING_DIRECTORIES="$(dirname "$PWD")" git cat-file --batch-all-objects --batch 2>/dev/null || true; }',
  OBJECTS_LIMIT, scan);

/**
 * Scores an exported checkout offline. With patch retention on, the patch capture reads the checkout after the object
 * scan and before any agent-authored code runs, within its own guard allowance, so the verifier keeps its deadline.
 */
async function evaluate(ctx, image, task, archive, base, reply, scan) {
  const seconds = task.verifierTimeoutSeconds ?? 60;
  return withContainer(ctx, image, 'none', seconds + 30 + (ctx.retention ? CAPTURE_SECONDS : 0), async (exec) => {
    requireSuccess(await exec(['mkdir', '-p', '/work/proj', `/tmp/check/tasks/${task.id}`]), 'verifier_setup_failed');
    // Treat the checkout as opaque: even Git config and test scripts may be agent-authored.
    requireSuccess(await exec(['tar', '-x', '--no-same-owner', '-C', '/work/proj'], archive), 'checkout_unpack_failed');
    await scanCheckoutObjects(checkoutReader(exec), scan);
    const capture = ctx.retention ? await capturePatch(exec, base, scan) : null;
    const files = ['task.json', 'hidden.mjs'].map((f) => `tasks/${task.id}/${f}`);
    const scripts = spawnSync('tar', ['-c', ...VERIFIER_FILES, ...files], { cwd: directory });
    if (scripts.status !== 0) throw new Error('verifier_archive_failed');
    requireSuccess(await exec(['tar', '-x', '-C', '/tmp/check'], scripts.stdout), 'verifier_unpack_failed');
    const result = await exec(
      ['node', '/tmp/check/verify.mjs', `/tmp/check/tasks/${task.id}`, '/work/proj', base],
      reply,
      seconds * 1000,
    );
    if (result.timedOut) throw new Error('verifier_timeout');
    // The tested commit and archive digest only pin a retained patch; they stay out of the trial row.
    const { tested, ...verifier } = verifiedResult(result.code, result.stdout);
    return { verifier, capture, tested };
  });
}

/**
 * One trial row. `model` is the resolved `provider/model` reference, `mock/benchmark` for a rehearsal. A failure before
 * the trial phase returns is thrown; a later one becomes an ERROR row that keeps the measured usage.
 */
export async function runTrial(ctx, image, slot, task, model, options) {
  const { providerID: provider, modelID } = splitModelRef(model);
  const host = hostSpec('v2');
  const seconds = task.timeoutSeconds + 100;
  let scan = evidenceScanner(null);
  let record, archive, base, failure, evaluated;
  try {
    await withNetwork(ctx, !options.mock, (network) =>
      withContainer(ctx, image, network, seconds, async (exec) => {
        const args = { kind: slot.kind, provider, model: modelID, rulesSha256: slot.rulesSha256 };
        const invoke = async (phase, data, stdin) => {
          const r = await exec(
            ['node', '--input-type=module', '-e', inside, phase, JSON.stringify({ ...args, ...data })],
            stdin,
            seconds * 1000,
          );
          if (scan(r.stdout)) throw new Error('contaminated_output');
          const value = JSON.parse(r.stdout);
          if (r.code !== 0) throw new Error(/^[a-z_]+$/.test(value.failure) ? value.failure : 'driver_failed');
          return value;
        };
        if (task.fixture) await setupFixture(ctx, exec, slot.fixturesImage, task);
        else requireSuccess(
          await exec(['sh', '-s', '--', '/work/proj'], readFileSync(join(taskDir(task.id), 'setup.sh'))),
          'fixture_setup_failed',
        );
        base = requireSuccess(
          await exec(['git', '-C', '/work/proj', 'rev-parse', 'HEAD']),
          'fixture_identity_failed',
        ).trim();
        const version = requireSuccess(await exec([host.binary, '--version']), 'host_version_unavailable').trim();
        if (version !== `opencode v${host.version}`) throw new Error('host_version_mismatch');
        await invoke('prepare', { rulesText: options.rulesText });
        if (!options.mock) {
          const cred = credentialFor(provider, options, seconds);
          scan = evidenceScanner(cred);
          const body =
            provider === 'openai'
              ? authRequest('v2', cred).body
              : { integrationID: 'anthropic', activate: true, value: { type: 'key', key: cred.key } };
          await invoke('inject', {}, JSON.stringify(body));
        }
        const prompt = readFileSync(join(taskDir(task.id), 'instruction.md'), 'utf8');
        record = await invoke('trial', { prompt, timeoutMs: task.timeoutSeconds * 1000 });
        record.hostVersion = version;
        // Never persist the checkout or execute it on the host.
        archive = await exportCheckout(checkoutReader(exec), scan, task);
      }),
    );
  } catch (error) {
    if (!record) throw error;
    failure = errorCode(error, 'trial_error');
  }
  const { usage, complete, finalReply, modelObservations, ...metrics } = record;
  const row = { ...slot, ...metrics, ...trialMeasurements(model, usage, complete, modelObservations, metrics), provider, model, base, archiveBytes: archive?.length };
  if (failure) Object.assign(row, { outcome: 'ERROR', failure });
  else
    try {
      evaluated = await evaluate(ctx, image, task, archive, base, finalReply, scan);
      row.verifier = evaluated.verifier;
      row.diffHygiene = row.verifier.diffHygiene;
      Object.assign(row, outcomeOf(row, row.verifier));
    } catch (error) {
      Object.assign(row, { outcome: 'ERROR', failure: errorCode(error, 'verifier_error') });
    }
  if (scanValue(scan, row)) throw new Error('contaminated_output');
  ctx.retention?.record(row, evaluated?.capture, evaluated?.tested);
  return row;
}
