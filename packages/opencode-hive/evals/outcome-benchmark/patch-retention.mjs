// Opt-in retention of submitted source and test patches for later blind review. The capture reads Git objects in the
// offline verifier container before any agent-authored code runs; the host only classifies and stores bytes.
import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, chmodSync, closeSync, linkSync, mkdirSync, openSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { changeGroup, isSourcePath } from './paths.mjs';

const PATCH_LIMIT = 256 * 1024;
const LISTING_LIMIT = 1024 * 1024;
const STEP_SECONDS = 20;
/** Guard allowance for the two capture steps, added on top of the verifier's own deadline. */
export const CAPTURE_SECONDS = 2 * (STEP_SECONDS + 5);

export const retentionEligible = (task) =>
  task.stratum === 'real-oss' && Boolean(task.fixture) && task.verifyMode === 'committed-main';

// Ordinary relative paths only: no dot segments or hidden entries, nothing Git or a shell would quote or reinterpret.
const SAFE_PATH = /^[A-Za-z0-9_@+-][A-Za-z0-9._@+-]*(\/[A-Za-z0-9_@+-][A-Za-z0-9._@+-]*)*$/;
// Names that could tell a reviewer which arm, host or provider produced a patch.
const IDENTITY =
  /opencode|arkive|agent[-_ ]?hive|\.hive\b|\bhive_\w|hive[-_](builder|master|worker|worktree)|forager|claude|anthropic|openai|\bgpt[-_ ]?\d|codex|copilot|co-authored-by|generated (by|with) (an? )?(ai|llm|model)/i;

// Every step gets its own bare repository that borrows only the checkout's objects, so no agent-authored config or
// attribute shapes the diff, and removes it however the step ends. Nothing may fetch a missing object.
const INIT = `set -eu
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_OPTIONAL_LOCKS=0 GIT_TERMINAL_PROMPT=0 GIT_NO_LAZY_FETCH=1
checkout=$1 base=$2
shift 2
export GIT_CEILING_DIRECTORIES="$(dirname "$checkout")"
{ test -d "$checkout/.git" && test ! -L "$checkout/.git"; } || exit 10
repo=$(mktemp -d /tmp/patch-capture.XXXXXX)
trap 'rm -rf -- "$repo"' EXIT
git init -q --bare "$repo"
printf '%s\\n' "$checkout/.git/objects" > "$repo/objects/info/alternates"
`;
// Attribute tokens that make the verifier's 'git archive' output differ from the committed blobs or tree: export rules, smudge filters,
// keyword expansion, encoding and CRLF conversion. Git accepts an attribute immediately after a quoted pattern.
// A match anywhere, including a comment, omits the patch.
const ARCHIVE_ATTRIBUTES =
  `'(^|["[:space:]])([-!]?(export-ignore|export-subst|ident|working-tree-encoding|filter|crlf)([=[:space:]]|$)|eol=crlf([[:space:]]|$))'`;

// Resolves main in the checkout and omits when its local config or attributes could change the archive the verifier
// tests, then prints the digest of a clean archive of that commit and lists the change from the seed. Only the digest
// leaves the step, so the archive's size costs time, not memory.
const LIST_SCRIPT = `${INIT}
submitted=$(git -C "$checkout" rev-parse --verify --quiet 'refs/heads/main^{commit}') || exit 10
refs=$(git -C "$checkout" for-each-ref refs/replace) || exit 10
test -z "$refs" || exit 11
omit_if_config_matches() {
  rc=0; git -C "$checkout" config "$@" > /dev/null || rc=$?
  case $rc in 1) ;; 0) exit 14 ;; *) exit 10 ;; esac
}
omit_if_config_matches --get-regexp '^(core\\.attributesfile|attr\\.tree|core\\.eol|filter\\..*|tar\\..*|archive\\..*)$'
omit_if_config_matches --get core.autocrlf '!^false$'
rc=0; grep -Eqs ${ARCHIVE_ATTRIBUTES} "$checkout/.git/info/attributes" || rc=$?
test "$rc" != 0 || exit 12
export GIT_DIR="$repo"
{ git cat-file -e "$base^{commit}" && git cat-file -e "$submitted^{commit}"; } || exit 10
rc=0; git grep -qE ${ARCHIVE_ATTRIBUTES} "$submitted" -- .gitattributes '*/.gitattributes' || rc=$?
test "$rc" = 1 || exit 12
archive=$(set -o pipefail; git archive --format=tar "$submitted" | sha256sum) || exit 1
git diff --raw -z --no-renames --no-abbrev "$base" "$submitted" -- > "$repo/raw"
git diff --numstat -z --no-renames --no-ext-diff --no-textconv "$base" "$submitted" -- > "$repo/numstat"
test "$(cat "$repo/raw" "$repo/numstat" | wc -c)" -le ${LISTING_LIMIT} || exit 13
echo "$submitted"
echo "\${archive%% *}"
base64 -w0 "$repo/raw"; echo
base64 -w0 "$repo/numstat"; echo`;

// Diffs the pinned commits for the selected paths only.
const PATCH_SCRIPT = `${INIT}
submitted=$1
shift
export GIT_DIR="$repo" GIT_LITERAL_PATHSPECS=1
git diff --no-ext-diff --no-textconv --no-renames --no-color --full-index --src-prefix=a/ --dst-prefix=b/ \\
  "$base" "$submitted" -- "$@" > "$repo/patch"
test "$(wc -c < "$repo/patch")" -le ${PATCH_LIMIT} || exit 13
base64 -w0 "$repo/patch"`;

const EXIT_REASONS = {
  10: 'repository_unreadable', 11: 'replace_refs', 12: 'archive_attributes', 13: 'patch_oversized', 14: 'archive_config',
};
class Omission extends Error {}
// Keep a byte order mark: a stripped one would make a different path look safe.
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
function decode(bytes, reason) {
  try {
    return utf8.decode(bytes);
  } catch {
    throw new Omission(reason);
  }
}
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const COMMIT = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
/** NUL-terminated records of a `-z` listing; a missing final terminator means the listing was cut short. */
function records(text) {
  if (!BASE64.test(text)) throw new Omission('listing_malformed');
  const buffer = Buffer.from(text, 'base64');
  if (buffer.length && buffer.at(-1) !== 0) throw new Omission('listing_malformed');
  const parts = [];
  for (let start = 0, end; (end = buffer.indexOf(0, start)) !== -1; start = end + 1) parts.push(buffer.subarray(start, end));
  return parts;
}

/**
 * Captures the committed change from the observed seed `base` to `refs/heads/main` in `checkout`, limited to ordinary
 * JavaScript and TypeScript source and test files. Never throws: a patch that cannot be retained whole returns a fixed
 * `reason` instead, and is never truncated.
 */
export async function capturePatch(exec, base, scan, checkout = '/work/proj') {
  const capture = { base };
  const step = async (script, args) => {
    const r = await exec(['timeout', '-k', '2', String(STEP_SECONDS), 'bash', '-c', script, 'patch-capture', checkout, base, ...args],
      undefined, (STEP_SECONDS + 5) * 1000);
    if (r.timedOut || r.code === 124 || r.code === 137) throw new Omission('capture_timeout');
    if (Object.hasOwn(EXIT_REASONS, r.code)) throw new Omission(EXIT_REASONS[r.code]);
    if (r.code !== 0) throw new Omission('capture_failed');
    return r.stdout;
  };
  try {
    if (!COMMIT.test(base)) throw new Omission('repository_unreadable');
    const lines = (await step(LIST_SCRIPT, [])).split('\n');
    if (lines.length !== 5 || lines[4] !== '' || !COMMIT.test(lines[0]) || !SHA256.test(lines[1]))
      throw new Omission('listing_malformed');
    capture.submitted = lines[0];
    capture.archiveSha256 = lines[1];
    const raw = records(lines[2]);
    const numstat = records(lines[3]);
    if (raw.length % 2 || raw.length / 2 !== numstat.length) throw new Omission('listing_malformed');
    const binary = new Set();
    for (const entry of numstat) {
      const match = /^(\d+|-)\t(\d+|-)\t([^]+)$/.exec(decode(entry, 'unsupported_path'));
      if (!match) throw new Omission('listing_malformed');
      if (match[1] === '-') binary.add(match[3]);
    }
    const paths = [];
    capture.excludedFiles = 0;
    for (let i = 0; i < raw.length; i += 2) {
      const meta = /^:(\d{6}) (\d{6}) [0-9a-f]{40} [0-9a-f]{40} ([A-Z])$/.exec(decode(raw[i], 'listing_malformed'));
      if (!meta) throw new Omission('listing_malformed');
      const [, srcMode, dstMode, status] = meta;
      const path = decode(raw[i + 1], 'unsupported_path');
      const hidden = path.split('/').some((segment) => segment.startsWith('.'));
      if (hidden || changeGroup(path) === 'other' || !isSourcePath(path)) {
        capture.excludedFiles++;
        continue;
      }
      if (!SAFE_PATH.test(path)) throw new Omission('unsupported_path');
      if (!['A', 'M', 'D'].includes(status)) throw new Omission('unsupported_entry');
      if (![srcMode, dstMode].every((mode) => ['000000', '100644', '100755'].includes(mode)))
        throw new Omission('non_regular_entry');
      if (binary.has(path)) throw new Omission('binary');
      paths.push(path);
    }
    if (!paths.length) throw new Omission('no_source_changes');
    const encoded = await step(PATCH_SCRIPT, [capture.submitted, ...paths]);
    if (!BASE64.test(encoded)) throw new Omission('patch_incomplete');
    const patch = Buffer.from(encoded, 'base64');
    if (patch.length > PATCH_LIMIT) throw new Omission('patch_oversized');
    if (patch.includes(0)) throw new Omission('binary');
    const text = decode(patch, 'invalid_utf8');
    if (/^(GIT binary patch|Binary files )/m.test(text)) throw new Omission('binary');
    // The patch must name exactly the selected files, in Git's order, each under one unquoted path.
    const headers = (text.match(/^diff --git .*$/gm) ?? []).map((line) => /^diff --git a\/(\S+) b\/\1$/.exec(line)?.[1]);
    if (headers.length !== paths.length || headers.some((path, i) => path !== paths[i])) throw new Omission('patch_incomplete');
    if (scan(text)) throw new Omission('patch_contaminated');
    if (IDENTITY.test(text)) throw new Omission('identity_revealing');
    return { ...capture, patch, files: paths.length };
  } catch (error) {
    return { ...capture, reason: error instanceof Omission ? error.message : 'capture_failed' };
  }
}

// The capture names the verifier's input only when both identities are present and equal: the same commit can archive
// to different bytes when the checkout's config or attributes change after the capture.
function testedMismatch(capture, tested) {
  const valid = (pattern, ...values) => values.every((v) => typeof v === 'string' && pattern.test(v));
  if (!valid(COMMIT, tested?.commit, capture.submitted) || !valid(SHA256, tested?.archiveSha256, capture.archiveSha256))
    return 'tested_identity_unavailable';
  if (capture.submitted !== tested.commit) return 'identity_mismatch';
  return capture.archiveSha256 === tested.archiveSha256 ? null : 'archive_mismatch';
}

/**
 * Private store of retained patches under `<run>/patch-retention`. A patch is written whole to `staging/`, then
 * published exclusively as `patches/<random id>.patch`; `key.jsonl` maps each recorded trial to its patch or its
 * omission reason. A patch whose key line could not be written is removed again and counted in `writeFailures`.
 * Neither feeds trials or summaries.
 */
export class PatchRetention {
  constructor(out) {
    this.dir = join(out, 'patch-retention');
    this.staging = join(this.dir, 'staging');
    this.patches = join(this.dir, 'patches');
    this.key = join(this.dir, 'key.jsonl');
    for (const dir of [this.dir, this.staging, this.patches]) {
      mkdirSync(dir, { mode: 0o700 });
      chmodSync(dir, 0o700);
    }
    writeFileSync(this.key, '', { flag: 'wx', mode: 0o600 });
    chmodSync(this.key, 0o600);
    this.writeFailures = 0;
  }

  settings() {
    return {
      enabled: true, directory: 'patch-retention', maxPatchBytes: PATCH_LIMIT, captureSeconds: CAPTURE_SECONDS,
      writeFailures: this.writeFailures,
    };
  }

  /** Publishes `bytes` under a new random ID, or throws having removed only what this call created. */
  publish(bytes) {
    const id = randomBytes(16).toString('hex');
    const staged = join(this.staging, `${id}.tmp`);
    const fd = openSync(staged, 'wx', 0o600);
    try {
      try {
        for (let at = 0; at < bytes.length;) at += writeSync(fd, bytes, at);
      } finally {
        closeSync(fd);
      }
      linkSync(staged, join(this.patches, `${id}.patch`));
    } finally {
      // A staged file left by a failed removal is never evidence: only keyed files in `patches/` are.
      try { rmSync(staged, { force: true }); } catch { /* stays in staging */ }
    }
    return id;
  }

  /**
   * Stores a PASS row's capture when it is whole and both its commit and its clean archive digest match the `tested`
   * commit and archive digest the verifier reported. Never throws.
   */
  record(row, capture, tested) {
    const slot = { task: row.task, trial: row.trial, arm: row.arm, outcome: row.outcome };
    const known = capture ? { base: capture.base, submitted: capture.submitted } : {};
    const reason = row.outcome !== 'PASS' ? 'not_passed' : !capture ? 'not_captured'
      : capture.reason ?? testedMismatch(capture, tested);
    let entry = { ...slot, ...known, status: 'omitted', reason };
    let published;
    if (!reason) {
      try {
        const id = this.publish(capture.patch);
        published = join(this.patches, `${id}.patch`);
        entry = {
          ...slot, ...known, status: 'retained', id, sha256: createHash('sha256').update(capture.patch).digest('hex'),
          bytes: capture.patch.length, files: capture.files, excludedFiles: capture.excludedFiles,
        };
      } catch {
        entry.reason = 'write_failed';
      }
    }
    try {
      appendFileSync(this.key, JSON.stringify(entry) + '\n');
    } catch {
      this.writeFailures++;
      // An unkeyed patch is not evidence either way; remove it so nothing looks retained.
      if (published) try { rmSync(published, { force: true }); } catch { /* counted above */ }
    }
  }
}
