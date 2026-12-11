import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
import { directory, taskDir, verifiedResult } from './tasks.mjs';
import { outcomeOf, trialMeasurements } from './statistics.mjs';

const inside = readFileSync(join(directory, 'inside.mjs'), 'utf8');
const randomId = () => randomBytes(12).toString('hex');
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

export async function buildImage(ctx, repoRoot, outDir, identities, stock) {
  mkdirSync(outDir);
  if (stock) {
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
    return { image: readFileSync(iid, 'utf8').trim(), pluginSha256: null };
  }
  const { runtime, artifact } = await build(ctx.docker, ctx.resources, { repoRoot, outDir, identities });
  if (runtimeFailures(runtime).length || runtime.pluginTarballSha256 !== artifact.sha256)
    throw new Error('runtime_identity_mismatch');
  return { image: runtime.imageId, version: runtime.hosts.v2.version, pluginSha256: artifact.sha256 };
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
export const CHECKOUT_READS = {
  archive: `tar --exclude=./.hive -cf - . | head -c ${ARCHIVE_LIMIT + 1} | base64 -w0`,
  retainedArchive: `set --; if test -d ./.hive/.worktrees; then set -- ./.hive/.worktrees; fi; tar -cf - "$@" --exclude=./.hive . | head -c ${ARCHIVE_LIMIT + 1} | base64 -w0`,
  objects: `{ GIT_CEILING_DIRECTORIES="$(dirname "$PWD")" git cat-file --batch-all-objects --batch 2>/dev/null || true; } | head -c ${OBJECTS_LIMIT + 1} | base64 -w0`,
};

/** Runs one CHECKOUT_READS script through `read(script)` and refuses oversize or credential-bearing output. */
async function scannedRead(read, name, limit, scan) {
  const bytes = Buffer.from(await read(CHECKOUT_READS[name]), 'base64');
  if (bytes.length > limit) throw new Error('snapshot_oversize');
  if (scan(bytes.toString('latin1'))) throw new Error('checkout_contaminated');
  return bytes;
}
const checkoutReader = (exec) => async (script) =>
  requireSuccess(await exec(['bash', '-o', 'pipefail', '-c', `cd /work/proj && ${script}`]), 'snapshot_failed');
/** The one checkout archive the verifier receives, scanned as file bytes. */
export const exportCheckout = (read, scan, retained = false) =>
  scannedRead(read, retained ? 'retainedArchive' : 'archive', ARCHIVE_LIMIT, scan);
/** Scans the decompressed Git objects of an unpacked export; run before any verifier output exists. */
export const scanCheckoutObjects = (read, scan) => scannedRead(read, 'objects', OBJECTS_LIMIT, scan);

async function evaluate(ctx, image, task, archive, base, reply, scan) {
  return withContainer(ctx, image, 'none', 60, async (exec) => {
    requireSuccess(await exec(['mkdir', '-p', '/work/proj', `/tmp/check/tasks/${task.id}`]), 'verifier_setup_failed');
    // Treat the checkout as opaque: even Git config and test scripts may be agent-authored.
    requireSuccess(await exec(['tar', '-x', '--no-same-owner', '-C', '/work/proj'], archive), 'checkout_unpack_failed');
    await scanCheckoutObjects(checkoutReader(exec), scan);
    const files = ['task.json', 'hidden.mjs'].map((f) => `tasks/${task.id}/${f}`);
    const scripts = spawnSync('tar', ['-c', 'verify.mjs', ...files], { cwd: directory });
    if (scripts.status !== 0) throw new Error('verifier_archive_failed');
    requireSuccess(await exec(['tar', '-x', '-C', '/tmp/check'], scripts.stdout), 'verifier_unpack_failed');
    const result = await exec(
      ['node', '/tmp/check/verify.mjs', `/tmp/check/tasks/${task.id}`, '/work/proj', base],
      reply,
    );
    return verifiedResult(result.code, result.stdout);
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
  let record, archive, base, failure;
  try {
    await withNetwork(ctx, !options.mock, (network) =>
      withContainer(ctx, image, network, seconds, async (exec) => {
        const args = { stock: slot.arm === 'stock-opencode', provider, model: modelID };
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
        requireSuccess(
          await exec(['sh', '-s', '--', '/work/proj'], readFileSync(join(taskDir(task.id), 'setup.sh'))),
          'fixture_setup_failed',
        );
        base = requireSuccess(
          await exec(['git', '-C', '/work/proj', 'rev-parse', 'HEAD']),
          'fixture_identity_failed',
        ).trim();
        const version = requireSuccess(await exec([host.binary, '--version']), 'host_version_unavailable').trim();
        if (version !== `opencode v${host.version}`) throw new Error('host_version_mismatch');
        await invoke('prepare');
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
        archive = await exportCheckout(checkoutReader(exec), scan, task.verifyMode === 'working-tree');
      }),
    );
  } catch (error) {
    if (!record) throw error;
    failure = errorCode(error, 'trial_error');
  }
  const { usage, complete, finalReply, modelObservations, ...metrics } = record;
  const row = { ...slot, ...metrics, ...trialMeasurements(model, usage, complete, modelObservations), provider, model, base };
  if (failure) Object.assign(row, { outcome: 'ERROR', failure });
  else
    try {
      row.verifier = await evaluate(ctx, image, task, archive, base, finalReply, scan);
      Object.assign(row, outcomeOf(row, row.verifier));
    } catch (error) {
      Object.assign(row, { outcome: 'ERROR', failure: errorCode(error, 'verifier_error') });
    }
  if (scanValue(scan, row)) throw new Error('contaminated_output');
  return row;
}
