// Fontes do projeto a partir do Mac. Não migra, não semeia e não marca a reserva como ready.
// Must run on Mac (lima) AND Windows (multipass). Read mls-base/skills/crossPlatform.md first.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { readDepIds, snapshotTree } from '../../scripts/publishGitDeps.mjs';
import {
  isProjectApp, loadOwnerRef, projectApp, projectBuildLock, projectMlsBase, projectTreeMode, shQuote, spawnArgsFor, statusSession,
} from './session.mjs';

const require = createRequire(import.meta.url);
const { resolveLibsVersion } = require('../../scripts/install/libsPin.js');

export const VM_ROOT = '/data/mls-base';
export const BUILD_LOCK = `${VM_ROOT}/.gitbuild.lock`;
const MARKER_ERR = /##gitBackend build=error\b/;

function markerOk(projectId) {
  return new RegExp(`##gitBackend build=ok release=(\\d{14}) project=mls-${projectId}##`);
}
const REBUILD_SUBJECT = /^publish: rebuild after deps \S+(?: \S+)*$/u;

function git(repo, args, env = process.env, raw = false) {
  return new Promise((resolve) => {
    const child = spawn('git', ['-C', repo, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('close', (code) => resolve({
      code: code ?? 1,
      stdout: raw ? stdout : stdout.trim(),
      stderr: stderr.trim(),
    }));
  });
}

export async function captureRepo(repo, env, { fromHead = false } = {}) {
  const head = await git(repo, ['rev-parse', 'HEAD'], env);
  const status = await git(repo, ['status', '--porcelain'], env);
  const subject = await git(repo, ['log', '-1', '--pretty=%s'], env);
  const snap = snapshotTree(repo, env, { fromHead });
  return {
    sha: head.code === 0 ? head.stdout : '',
    dirty: status.code !== 0 || status.stdout.length > 0,
    subject: subject.code === 0 ? subject.stdout : '',
    tree: snap.ok ? snap.tree : '',
    lock: existsSync(join(repo, '.collab-msg.lock')),
  };
}

/**
 * `pin` is the lib version the prepare expects the VM release to carry. It is resolved ONCE per prepare,
 * with the same rule the VM release uses (brake, then latest.json), and every later plan of the same
 * prepare receives it, so a lib published in the middle never fails the prepare: it enters the next one.
 */
export async function planLocalSources(root, projectId, env = process.env, { pin: resolvedPin } = {}) {
  if (!isProjectApp(root, projectId)) {
    throw Object.assign(new Error(`project refused: ${projectId || '(missing)'} is not a project app`), { code: 'project', sent: false });
  }
  let pin = resolvedPin;
  if (!pin) {
    try {
      pin = await resolveLibsVersion({ env });
    } catch (error) {
      throw Object.assign(new Error(`libs version not resolved: ${error.message}`), { code: 'pin', sent: false });
    }
  }
  // The root, the app and the dependencies are all prepared from their HEAD (rt214): uncommitted work is a warning.
  const platform = await captureRepo(root, env, { fromHead: true });
  const appRepo = join(root, `mls-${projectId}`);
  const app = await captureRepo(appRepo, env, { fromHead: true });
  const declared = readDepIds(appRepo, projectId, { fromHead: true, env });
  // In the shared tree a dependency that is itself a project app would change that app's build (rt89).
  const appDeclared = declared.find((id) => isProjectApp(root, id));
  if (appDeclared && !projectTreeMode(env)) {
    throw Object.assign(new Error(`refusing project ${appDeclared}: it is an app, not a dependency`), { code: 'project', sent: false });
  }
  const depIds = declared.filter((id) => existsSync(join(root, `mls-${id}`, '.git')));
  const deps = [];
  // Uncommitted work in another queue's repo is a warning, not a block. Only an in-progress generation
  // (.collab-msg.lock) blocks: its commits may land mid-way and HEAD could be a partial state.
  for (const id of depIds) deps.push({ id, ...(await captureRepo(join(root, `mls-${id}`), env, { fromHead: true })) });
  const blocked = [];
  const warnings = [];
  if (platform.dirty) warnings.push(`mls-base: uncommitted changes left out, prepared from HEAD ${String(platform.sha).slice(0, 7)}`);
  if (platform.lock) blocked.push('mls-base:.collab-msg.lock');
  if (app.dirty) warnings.push(`mls-${projectId}: uncommitted changes left out, prepared from HEAD ${String(app.sha).slice(0, 7)}`);
  if (app.lock) blocked.push(`mls-${projectId}:.collab-msg.lock`);
  for (const dep of deps) {
    if (dep.dirty) warnings.push(`mls-${dep.id}: uncommitted changes left out, prepared from HEAD ${String(dep.sha).slice(0, 7)}`);
    if (dep.lock) blocked.push(`mls-${dep.id}:.collab-msg.lock`);
  }
  return {
    projectId,
    pin,
    rootSha: platform.sha,
    appSha: app.sha,
    appTree: app.tree,
    appSubject: app.subject,
    deps: deps.map((dep) => ({ id: dep.id, sha: dep.sha, tree: dep.tree, subject: dep.subject })),
    blocked,
    warnings,
  };
}

/**
 * What changed in the repos since `plan` was made. A commit that lands in the root, the app or a dependency during the
 * prepare is not a failure (rt215): the publish sends exactly the plan's commits, and the new one is a warning.
 */
export function driftWarnings(plan, fresh, { skipApp = false } = {}) {
  const out = [];
  const note = (name, was, now) => {
    if (now && was !== now) out.push(`${name}: new commit ${String(now).slice(0, 7)} after the plan, left out of this prepare`);
  };
  note('mls-base', plan.rootSha, fresh.rootSha);
  if (!skipApp) note(`mls-${plan.projectId}`, plan.appSha, fresh.appSha);
  for (const dep of fresh.deps) {
    const was = plan.deps.find((entry) => entry.id === dep.id);
    if (was) note(`mls-${dep.id}`, was.sha, dep.sha);
  }
  return out;
}

/** Is `sha` the VM's app commit the plan asked for: the planned commit, or an empty marker built on it. */
async function plannedAppCommit(root, projectId, plan, sha, env) {
  if (sha === plan.appSha) return true;
  const repo = join(root, `mls-${projectId}`);
  const meta = await git(repo, ['log', '-1', '--format=%P%n%s', sha], env, true);
  if (meta.code !== 0 || !meta.stdout) return false;
  const splitAt = meta.stdout.indexOf('\n');
  if (splitAt < 0) return false;
  const parents = meta.stdout.slice(0, splitAt).split(' ').filter(Boolean);
  const subject = meta.stdout.slice(splitAt + 1).replace(/\n$/u, '');
  if (parents.length !== 1 || parents[0] !== plan.appSha || !REBUILD_SUBJECT.test(subject)) return false;
  const own = await git(repo, ['rev-parse', `${sha}^{tree}`], env);
  const planned = await git(repo, ['rev-parse', `${plan.appSha}^{tree}`], env);
  return own.code === 0 && planned.code === 0 && own.stdout === planned.stdout;
}

const BUILD_TIMEOUT_MS = 30 * 60 * 1000;

function ssh(profile, command, options) {
  const sshBin = options.sshBin || process.env.LIMA_SSH_BIN || 'ssh';
  const timeoutMs = options.timeoutMs ?? 120000;
  return new Promise((resolve) => {
    const [bin, binArgs] = spawnArgsFor(sshBin, ['-F', profile.sshConfig, profile.alias, command]);
    const child = spawn(bin, binArgs, {
      env: { ...process.env, ...options.env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish({ code: null, stdout, stderr, uncertain: true });
    }, timeoutMs);
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', (error) => finish({ code: null, stdout, stderr: error.message, uncertain: true }));
    child.on('close', (code) => {
      finish({
        code: code ?? 1,
        stdout: stdout.trim(),
        stderr: stderr.trim(),
        uncertain: code == null || code === 255,
      });
    });
  });
}

// git runs GIT_SSH_COMMAND in sh on every platform: quoted, with `/` (Windows accepts it too).
function shPath(value) {
  return shQuote(String(value).replaceAll('\\', '/'));
}

async function pushRoot(root, profile, capturedSha, remoteSha, options, projectId) {
  const vmRoot = projectMlsBase(projectId, options.env);
  const url = `ssh://${profile.alias}${vmRoot}`;
  const sshBin = options.sshBin || process.env.LIMA_SSH_BIN || 'ssh';
  const env = {
    ...process.env,
    ...options.env,
    GIT_SSH_COMMAND: `${spawnArgsFor(sshBin, []).flat().map(shPath).join(' ')} -F ${shPath(profile.sshConfig)}`,
  };
  return git(root, [
    'push',
    `--force-with-lease=refs/heads/main:${remoteSha}`,
    url,
    `${capturedSha}:refs/heads/main`,
  ], env);
}

/** The commits the publish must send: the ones of the first plan, whatever HEAD has become since (rt215). */
export function pinnedOf(plan) {
  return { appSha: plan.appSha, deps: Object.fromEntries(plan.deps.map((dep) => [dep.id, dep.sha])) };
}

export function publishCommand(root, projectId, env = process.env, pinnedFile = '') {
  if (!projectId) throw Object.assign(new Error('projectId is required'), { code: 'project' });
  const args = [join(root, 'scripts', 'publishGit.mjs'), String(projectId), 'local', '--deps-head'];
  if (pinnedFile) args.push('--pinned', pinnedFile);
  // In the project tree the app and its dependencies live under /data/app<id>/mls-base: the publish profile's
  // REMOTE_BASE (/data/mls-base) would push them into the OLD tree and leave this one stale.
  if (projectTreeMode(env)) args.push(`--remote-base=${projectMlsBase(projectId, env)}`);
  return [process.execPath, args, { cwd: root }];
}

function runPublish(root, projectId, options, plan) {
  const pinned = pinnedOf(plan);
  if (options.spawnPublish) return options.spawnPublish({ projectId, autocommit: false, cwd: root, pinned });
  const dir = mkdtempSync(join(tmpdir(), 'lima-pinned-'));
  const file = join(dir, 'pinned.json');
  writeFileSync(file, JSON.stringify(pinned));
  const spec = publishCommand(root, projectId, options.env, file);
  return new Promise((resolve) => {
    const child = spawn(spec[0], spec[1], {
      cwd: spec[2].cwd,
      env: { ...process.env, ...options.env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('close', (code) => {
      rmSync(dir, { recursive: true, force: true });
      resolve({
        code: code ?? 1,
        stdout,
        stderr,
        text: `${stdout}\n${stderr}`,
        uncertain: code == null || code === 255,
      });
    });
  });
}

function markerOf(text, projectId) {
  if (MARKER_ERR.test(text || '')) return { kind: 'error' };
  const ok = markerOk(projectId).exec(text || '');
  if (ok) return { kind: 'ok', releaseId: ok[1] };
  return { kind: 'absent' };
}

/**
 * Which tree the app of this project runs from on the bench: `project` (/data/app<id>/mls-base), `shared`
 * (/data/mls-base) or `null` when the bench does not say. The tree is a fact of the machine, not a choice of whoever
 * asks for the test: the pm2 cwd of the app decides; with no app in pm2, the existence of the project tree's
 * `current` does. An explicit --tree / LIMA_PROJECT_TREE still wins (the caller does not ask when it is set).
 */
export async function detectProjectTree(profile, projectId, options = {}) {
  const id = String(projectId);
  const listed = await ssh(profile, 'pm2 jlist', options);
  if (!listed.uncertain && listed.code === 0) {
    try {
      const list = JSON.parse(listed.stdout || '[]');
      const row = (Array.isArray(list) ? list : []).find((item) => item.name === projectApp(id));
      const cwd = row?.pm2_env?.pm_cwd || '';
      if (cwd.startsWith(`/data/app${id}/mls-base/`) || cwd === `/data/app${id}/mls-base`) return 'project';
      if (cwd.startsWith('/data/mls-base/') || cwd === '/data/mls-base') return 'shared';
    } catch { /* no usable pm2 list: fall through to the folder check */ }
  }
  const folder = await ssh(profile, `test -e /data/app${id}/mls-base/current && echo project || echo shared`, options);
  if (folder.uncertain || folder.code !== 0) return null;
  return folder.stdout === 'project' ? 'project' : folder.stdout === 'shared' ? 'shared' : null;
}

async function readVm(profile, plan, options) {
  const projectId = plan.projectId;
  const vmRoot = projectMlsBase(projectId, options.env);
  const aliasName = projectTreeMode(options.env) ? 'current' : `current-${projectId}`;
  const rootSha = await ssh(profile, `git -C ${vmRoot} rev-parse HEAD`, options);
  const appSha = await ssh(profile, `git -C ${vmRoot}/mls-${projectId} rev-parse HEAD`, options);
  const alias = await ssh(profile, `readlink ${vmRoot}/${aliasName}`, options);
  const workersRaw = await ssh(profile, 'pm2 jlist', options);
  if ([rootSha, appSha, alias].some((item) => item.uncertain || item.code !== 0)) {
    return { uncertain: true };
  }
  const releasePath = alias.stdout.startsWith('/') ? alias.stdout : `${vmRoot}/${alias.stdout}`;
  const stampRaw = await ssh(profile,
    `node -e 'const fs=require("node:fs"); const j=JSON.parse(fs.readFileSync(process.argv[1],"utf8")); const keep=["id","client","versionRef","platformCommit","libs","monaco","deps"]; const out={}; for (const key of keep) out[key]=j[key]??null; process.stdout.write(JSON.stringify(out));' ${releasePath}/release.json`,
    options);
  let stamp = null;
  try { stamp = JSON.parse(stampRaw.stdout); } catch { stamp = null; }
  let workers = [];
  try {
    const list = JSON.parse(workersRaw.stdout || '[]');
    workers = (Array.isArray(list) ? list : []).map((item) => ({
      name: item.name || '',
      cwd: item.pm2_env?.pm_cwd || '',
    }));
  } catch {
    workers = [];
  }
  const depTrees = {};
  for (const dep of plan.deps) {
    const tree = await ssh(profile, `git -C ${vmRoot}/mls-${dep.id} rev-parse 'HEAD^{tree}'`, options);
    if (tree.uncertain || tree.code !== 0) return { uncertain: Boolean(tree.uncertain), stamp, workers, alias: alias.stdout, depTrees };
    depTrees[dep.id] = tree.stdout;
  }
  return {
    uncertain: Boolean(stampRaw.uncertain),
    rootSha: rootSha.stdout,
    appSha: appSha.stdout,
    alias: alias.stdout,
    stamp,
    workers,
    depTrees,
  };
}

/** Why the VM does not hold exactly what the plan sent, or null when it does. The text goes into the failure detail. */
export function sourcesMismatch(plan, vm, appSha, env) {
  const stamp = vm.stamp;
  if (!stamp) return 'release stamp unreadable (release.json of the active alias)';
  if (stamp.platformCommit !== plan.rootSha) return `platform: release built from ${String(stamp.platformCommit).slice(0, 7)}, sent ${String(plan.rootSha).slice(0, 7)}`;
  if (stamp.versionRef !== appSha) return `app: release built from ${String(stamp.versionRef).slice(0, 7)}, sent ${String(appSha).slice(0, 7)}`;
  if (stamp.libs !== plan.pin.libs || stamp.monaco !== plan.pin.monaco) return `libs pin: release ${stamp.libs}:${stamp.monaco}, plan ${plan.pin.libs}:${plan.pin.monaco}`;
  if (String(stamp.client || '') !== plan.projectId) return `client: release ${stamp.client}, plan ${plan.projectId}`;
  if (!String(vm.alias || '').includes(String(stamp.id || ''))) return `alias ${vm.alias} does not point at the stamped release ${stamp.id}`;
  const app = (vm.workers || []).find((item) => item.name === projectApp(plan.projectId));
  if (!app) return `pm2 has no ${projectApp(plan.projectId)}`;
  const releaseAlias = projectTreeMode(env) ? `${projectMlsBase(plan.projectId, env)}/current` : `current-${plan.projectId}`;
  if (!app.cwd.includes(releaseAlias)) return `pm2 ${app.name} cwd ${app.cwd} is not under ${releaseAlias}`;
  // The active release must have been built from these dependency trees, not only the
  // repos on the VM: another project's prepare can move them without rebuilding this one.
  // A stamp without deps (older release) cannot prove it, so it is not coherent.
  const built = stamp.deps;
  if (!built || typeof built !== 'object') return 'release stamp has no deps';
  for (const dep of plan.deps) {
    if (vm.depTrees[dep.id] !== dep.tree) return `dep ${dep.id}: VM tree ${String(vm.depTrees[dep.id]).slice(0, 7)}, sent ${String(dep.tree).slice(0, 7)}`;
    if (built[dep.id] !== dep.tree) return `dep ${dep.id}: release built from tree ${String(built[dep.id]).slice(0, 7)}, sent ${String(dep.tree).slice(0, 7)}`;
  }
  return null;
}

function sourcesMatch(plan, vm, appSha, env) {
  return sourcesMismatch(plan, vm, appSha, env) === null;
}

const SECRET_LINE = /cookieKey|postgres:\/\/|PGPASSWORD|secretAccess|DATABASE_URL|token|cookie/iu;
const CREDENTIAL = /:\/\/[^\s/@:]+:[^\s/@]+@/g;

function safeLines(raw) {
  const kept = [];
  for (const line of raw.split(/\r?\n/u)) {
    if (!line.trim() || SECRET_LINE.test(line)) continue;
    kept.push(line.replace(CREDENTIAL, '://***@'));
  }
  return kept;
}

// rt333: the lines that say WHY a build is red. A tool that keeps only the tail loses them (the hook prints them before the migrate, the
// activation or the checks that follow); the receipt always carries them, then the last lines.
const KEY_LINE = /gitPostReceive: gate=|##buildCI pass=|##typeCheck|permissive TOLERATED/u;
const ERROR_LINE = /\b(?:Error|ERROR)\b/u;
const TAIL_LINES = 25;

/** The key lines first, then the last lines (no line twice), safe to put on the prepare receipt: same filter of secrets as ever. */
export function failureDetail(text) {
  const raw = String(text ?? '');
  if (!raw.trim()) return '(no build output captured)';
  const kept = safeLines(raw);
  if (kept.length === 0) return '(no build output captured)';
  const tailStart = Math.max(0, kept.length - TAIL_LINES);
  const keys = new Set();
  kept.forEach((line, index) => { if (KEY_LINE.test(line)) keys.add(index); });
  for (let index = kept.length - 1; index >= 0; index -= 1) {
    if (ERROR_LINE.test(kept[index])) { keys.add(index); break; }
  }
  const head = [...keys].filter((index) => index < tailStart).sort((x, y) => x - y).map((index) => kept[index]);
  return [...head, ...kept.slice(tailStart)].join('\n');
}

/** The whole transcript, filtered with the same secret filter, for the file kept next to the receipt. */
export function filterTranscript(text) {
  return safeLines(String(text ?? '')).join('\n');
}

/** Writes the filtered transcript next to the receipts of the session. Returns its path, or null when there is nothing or it cannot be written. */
export function saveTranscript(env, session, text) {
  const body = filterTranscript(text);
  if (body === '') return null;
  try {
    const dir = env.LIMA_RECEIPT_DIR || env.LIMA_STATE_DIR || tmpdir();
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = join(dir, `lima-build-${String(session || 'session').replace(/[^A-Za-z0-9._-]/gu, '_')}.log`);
    writeFileSync(file, `${body}\n`, { mode: 0o600 });
    return file;
  } catch {
    return null;
  }
}

function capturedOutput(result) {
  if (!result) return '';
  if (typeof result.text === 'string' && result.text.trim()) return result.text;
  return `${result.stdout || ''}\n${result.stderr || ''}`;
}

function failed(phase, extra = {}) {
  return { ok: false, ready: false, phase, ...extra };
}

export async function prepareSources({
  root,
  projectId,
  profile,
  session,
  env = process.env,
  sshBin,
  timeoutMs,
  buildTimeoutMs,
  lockPath,
  spawnPublish,
} = {}) {
  const options = { env, sshBin, timeoutMs, buildTimeoutMs, spawnPublish };
  /** The detail of a failure: key lines and the last ones on the receipt, the whole filtered transcript in a file the receipt points at. */
  const detailFields = (text) => {
    const transcript = saveTranscript(env, session, text);
    return { detail: failureDetail(text), ...(transcript ? { transcript } : {}) };
  };
  const sessionOptions = { sshBin, env, timeoutMs, lockPath: lockPath || process.env.LIMA_LOCK_PATH };
  if (!isProjectApp(root, projectId)) return failed('preparing', { code: 'project', sent: false });
  const ref = loadOwnerRef(profile, session);
  if (!ref?.operationId) return failed('preparing', { code: 'operation', sent: false });
  const status = await statusSession(profile, session, sessionOptions);
  if ((status.browsers || []).length > 0) return failed('preparing', { code: 'browser', sent: false });

  let plan;
  try {
    plan = await planLocalSources(root, projectId, env);
  } catch (error) {
    return failed('preparing', { code: error.code || 'plan', sent: false, message: error.message });
  }
  if (plan.blocked.length) return failed('preparing', { code: 'dirty', sent: false, blocked: plan.blocked });
  // rt215: the publish sends the commits of this first plan. A commit that lands later in the root, the app or a
  // dependency is a warning; only a generation lock (.collab-msg.lock) that appears still stops the prepare.
  const warnings = [...plan.warnings];
  const noteDrift = async (fresh) => {
    // The empty marker this prepare cuts on the app is its own commit, not one from another session.
    const own = fresh.appSha !== plan.appSha && await plannedAppCommit(root, projectId, plan, fresh.appSha, env);
    for (const line of driftWarnings(plan, fresh, { skipApp: own })) if (!warnings.includes(line)) warnings.push(line);
  };
  let again;
  try {
    again = await planLocalSources(root, projectId, env, { pin: plan.pin });
  } catch (error) {
    return failed('preparing', { code: error.code || 'plan', sent: false });
  }
  if (again.blocked.length) return failed('preparing', { code: 'dirty', sent: false, blocked: again.blocked });
  await noteDrift(again);

  const vmRoot = projectMlsBase(projectId, env);
  const vmHead = await ssh(profile, `git -C ${vmRoot} rev-parse HEAD`, options);
  if (vmHead.uncertain || vmHead.code !== 0) {
    return failed('failed', { code: 'ssh', sent: false, uncertain: true, ...detailFields(capturedOutput(vmHead)) });
  }

  let sent = false;
  const rootChanged = vmHead.stdout !== plan.rootSha;
  if (rootChanged) {
    const pushed = await pushRoot(root, profile, plan.rootSha, vmHead.stdout, options, projectId);
    sent = true;
    if (pushed.code !== 0) {
      return failed('failed', { code: 'root-push', sent: true, uncertain: true, ...detailFields(capturedOutput(pushed)) });
    }
    const seen = await ssh(profile, `git -C ${vmRoot} rev-parse HEAD`, options);
    if (seen.uncertain || seen.stdout !== plan.rootSha) return failed('failed', { code: 'root-sha', sent: true, uncertain: true });
  }

  let mid;
  try {
    mid = await planLocalSources(root, projectId, env, { pin: plan.pin });
  } catch (error) {
    return failed(sent ? 'failed' : 'preparing', { code: error.code || 'plan', sent, uncertain: sent });
  }
  if (mid.blocked.length) return failed(sent ? 'failed' : 'preparing', { code: 'dirty', sent, uncertain: sent, blocked: mid.blocked });
  await noteDrift(mid);

  const published = await runPublish(root, projectId, options, plan);
  const publishText = published.text || `${published.stdout || ''}\n${published.stderr || ''}`;
  const appPushed = !/Nothing to publish/u.test(publishText);
  if (appPushed || published.uncertain) sent = true;
  if (published.uncertain || published.code == null) {
    return failed('failed', { code: 'publish-disconnect', sent: true, uncertain: true });
  }

  let after;
  try {
    after = await planLocalSources(root, projectId, env, { pin: plan.pin });
  } catch (error) {
    return failed('failed', { code: error.code || 'plan', sent: true, uncertain: true });
  }
  if (after.blocked.length) {
    return failed('failed', { code: 'dirty', sent: true, uncertain: true, blocked: after.blocked, initialAppSha: plan.appSha });
  }
  await noteDrift(after);
  const publishMarker = markerOf(publishText, projectId);
  if (publishMarker.kind === 'error' || (published.code !== 0 && appPushed)) {
    return failed('failed', {
      code: 'build', sent: true, initialAppSha: plan.appSha, finalAppSha: after.appSha, ...detailFields(publishText),
    });
  }

  let observed = await readVm(profile, plan, options);
  if (observed.uncertain) return failed('failed', { code: 'ssh', sent, uncertain: true, detail: failureDetail('') });
  // What the VM holds for the app must be the planned commit or an empty marker built on it, never a commit
  // that another session made after the plan.
  if (!await plannedAppCommit(root, projectId, plan, observed.appSha, env)) {
    return failed('failed', {
      code: 'app-sha', sent: true, uncertain: true, initialAppSha: plan.appSha, finalAppSha: observed.appSha,
    });
  }
  const publishedApp = observed.appSha;
  let buildText = publishText;
  let forcedBuild = false;
  const coherent = sourcesMatch(plan, observed, publishedApp, env);
  if (!coherent) {
    if (appPushed && publishMarker.kind === 'ok') {
      return failed('failed', { code: 'release', sent: true, ...detailFields(`${buildText}\nmismatch: ${sourcesMismatch(plan, observed, publishedApp, env)}`) });
    }
    // The build compiles the closure and may generate obj zips (release s5): minutes, not the 120 s of a read.
    const built = await ssh(profile,
      `flock ${projectBuildLock(projectId, env)} node ${vmRoot}/scripts/runtime/gitPostReceive.mjs --root ${vmRoot} --project ${projectId}`,
      { ...options, timeoutMs: options.buildTimeoutMs ?? BUILD_TIMEOUT_MS });
    forcedBuild = true;
    sent = true;
    const builtText = `${built.stdout}\n${built.stderr}`;
    buildText += `\n${builtText}`;
    if (built.uncertain) return failed('failed', { code: 'build-disconnect', sent: true, uncertain: true });
    if (markerOf(builtText, projectId).kind !== 'ok') {
      return failed('failed', { code: 'build', sent: true, ...detailFields(builtText) });
    }
    observed = await readVm(profile, plan, options);
    if (observed.uncertain) return failed('failed', { code: 'ssh', sent: true, uncertain: true, detail: failureDetail('') });
  }
  if (markerOf(buildText, projectId).kind === 'error') return failed('failed', { code: 'build', sent, ...detailFields(buildText) });
  {
    const mismatch = sourcesMismatch(plan, observed, publishedApp, env);
    if (mismatch) return failed('failed', { code: 'release', sent, ...detailFields(`${buildText}\nmismatch: ${mismatch}`) });
  }
  return {
    ok: true,
    ready: false,
    phase: 'sources',
    sent,
    forcedBuild,
    evidence: {
      projectId,
      pin: plan.pin,
      initialRootSha: plan.rootSha,
      initialAppSha: plan.appSha,
      finalAppSha: publishedApp,
      depTrees: observed.depTrees,
      release: observed.stamp,
      alias: observed.alias,
      workers: (observed.workers || []).filter((item) => item.name === projectApp(projectId)),
      warnings,
    },
  };
}

const entry = process.argv[1];
if (entry && fileURLToPath(import.meta.url) === entry) {
  process.stderr.write('prepareSources is a library; the prepare command arrives in s7\n');
  process.exit(2);
}
