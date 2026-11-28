import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { beginSession, withLimaOperation } from './session.mjs';
import { failureDetail, filterTranscript, planLocalSources, prepareSources, publishCommand, saveTranscript, sourcesMismatch } from './prepareSources.mjs';

const PROJECT_ID = '102047';
import { snapshotTree } from '../../scripts/publishGitDeps.mjs';

// The expected lib version is resolved from the environment (the brake), never from a file in the repo.
// The libs id must be newer than the first lib without Firebase (the resolver refuses older ones).
const PIN = { libs: '20261030005710', monaco: '20240313204233' };
const RELEASE_ID = '20261018120000';
const gitEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: 'bench',
  GIT_AUTHOR_EMAIL: 'bench@collab.local',
  GIT_COMMITTER_NAME: 'bench',
  GIT_COMMITTER_EMAIL: 'bench@collab.local',
};

function git(repo, args) {
  const result = spawnSync('git', ['-C', repo, ...args], { env: gitEnv, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(result.stderr || result.stdout);
  return (result.stdout || '').trim();
}

function commitFile(repo, name, body, message) {
  writeFileSync(join(repo, name), body);
  git(repo, ['add', name]);
  git(repo, ['commit', '-m', message]);
  return git(repo, ['rev-parse', 'HEAD']);
}

function initRepo(dir) {
  mkdirSync(dir, { recursive: true });
  git(dir, ['init', '-b', 'main']);
  git(dir, ['config', 'user.email', 'bench@collab.local']);
  git(dir, ['config', 'user.name', 'bench']);
  return dir;
}

function sshSource() {
  return `#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const argv = process.argv.slice(2);
const remote = argv[argv.length - 1] || '';
appendFileSync(process.env.PREPARE_SSH_LOG, (process.env.PREPARE_TOUCH || '-') + ' ' + remote + '\\n');
const vm = process.env.PREPARE_VM;
// Commands below go through sh, which eats the backslashes of a Windows path.
const vmSh = vm.replaceAll('\\\\', '/');
const mac = process.env.PREPARE_MAC;
if (remote.startsWith('node --input-type=module')) {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const quoted = remote.slice('node --input-type=module - '.length);
  const json = quoted.startsWith("'") ? quoted.slice(1, -1).replaceAll("'\\\\''", "'") : quoted;
  const child = spawn(process.execPath, ['--input-type=module', '-', json], { stdio: ['pipe', 'inherit', 'inherit'] });
  child.stdin.end(Buffer.concat(chunks));
  child.on('close', (code) => process.exit(code ?? 1));
} else if (remote.includes('git-receive-pack') || remote.includes('git-upload-pack')) {
  const service = remote.includes('git-upload-pack') ? 'upload-pack' : 'receive-pack';
  const quoted = remote.match(/'([^']+)'/);
  const raw = quoted ? quoted[1] : (remote.trim().split(/\\s+/).pop() || '');
  const name = raw.replaceAll('\\\\', '/').split('/').pop();
  const target = name && /^mls-\\d+$/.test(name) ? join(vm, name) : vm;
  const touch = process.env.PREPARE_TOUCH;
  const raceHere = (touch === 'source-race' && service === 'receive-pack' && name === 'mls-102047')
    || (['app-before', 'root-before', 'lock-before'].includes(touch) && service === 'upload-pack' && name === 'mls-102047')
    || (touch === 'dep-before' && service === 'upload-pack' && name === 'mls-102034');
  if (raceHere) {
    const flag = process.env.PREPARE_RACE_FILE;
    if (!flag || !readFileSync(flag, 'utf8')) {
      const raceEnv = { ...process.env, GIT_AUTHOR_NAME: 'bench', GIT_AUTHOR_EMAIL: 'bench@collab.local', GIT_COMMITTER_NAME: 'bench', GIT_COMMITTER_EMAIL: 'bench@collab.local' };
      const commitIn = (repo, file, message) => {
        writeFileSync(join(repo, file), '{"raced":true}\\n');
        spawnSync('git', ['-C', repo, 'add', '--', file], { encoding: 'utf8', env: raceEnv });
        spawnSync('git', ['-C', repo, 'commit', '-m', message], { encoding: 'utf8', env: raceEnv });
      };
      if (touch === 'root-before') commitIn(mac, 'root-raced.json', 'raced root');
      else if (touch === 'dep-before') commitIn(join(mac, 'mls-102034'), 'raced.json', 'raced dep');
      else if (touch === 'lock-before') writeFileSync(join(mac, 'mls-102047', '.collab-msg.lock'), 'agent');
      else commitIn(join(mac, 'mls-102047'), 'l5/raced.json', 'raced source');
      if (flag) writeFileSync(flag, 'done');
    }
  }
  const child = spawn('git', [service, target], { stdio: 'inherit' });
  child.on('close', (code) => process.exit(code ?? 1));
} else if (remote === 'pm2 jlist') {
  process.stdout.write(readFileSync(process.env.PREPARE_PM2, 'utf8'));
} else if (remote.includes('gitPostReceive.mjs')) {
  if (process.env.PREPARE_BUILD === 'error') {
    process.stdout.write('##gitBackend build=error project=mls-102047##\\n');
    process.exit(0);
  }
  if (process.env.PREPARE_BUILD === 'lines') {
    const lines = [];
    for (let i = 1; i <= 30; i += 1) lines.push('build-line-' + i);
    lines.push('fetch https://u:segredo@host/repo');
    lines.push('cookie=secret-value');
    process.stdout.write(lines.join('\\n') + '\\n');
    process.exit(1);
  }
  if (process.env.PREPARE_BUILD === 'empty') {
    process.exit(1);
  }
  if (process.env.PREPARE_BUILD === 'slow') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 700);
  const rootSha = spawnSync('git', ['-C', vm, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
  const appSha = spawnSync('git', ['-C', join(vm, 'mls-102047'), 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
  const pin = JSON.parse(readFileSync(process.env.PREPARE_PIN, 'utf8'));
  const release = join(vm, 'releases', ${JSON.stringify(RELEASE_ID)});
  const declared = JSON.parse(readFileSync(join(vm, 'mls-102047', 'l5', 'config.json'), 'utf8')).workspaceDependencies || [];
  const deps = {};
  for (const id of declared) deps[id] = spawnSync('git', ['-C', join(vm, 'mls-' + id), 'rev-parse', 'HEAD^{tree}'], { encoding: 'utf8' }).stdout.trim();
  const stamp = { id: ${JSON.stringify(RELEASE_ID)}, client: '102047', versionRef: appSha, platformCommit: rootSha, libs: pin.libs, monaco: pin.monaco, deps, secret: 'no' };
  writeFileSync(join(release, 'release.json'), JSON.stringify(stamp));
  process.stdout.write('##gitBackend build=ok release=${RELEASE_ID} project=mls-102047##\\n');
} else if (remote === 'git -C /data/mls-base rev-parse HEAD' && process.env.PREPARE_TOUCH === 'lease') {
  const before = spawnSync('git', ['-C', vm, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
  if (!process.env.PREPARE_LEASE_DONE) {
    writeFileSync(join(vm, 'other.txt'), 'moved');
    spawnSync('git', ['-C', vm, 'add', 'other.txt'], { encoding: 'utf8' });
    spawnSync('git', ['-C', vm, 'commit', '-m', 'race'], {
      encoding: 'utf8',
      env: { ...process.env, GIT_AUTHOR_NAME: 'bench', GIT_AUTHOR_EMAIL: 'bench@collab.local', GIT_COMMITTER_NAME: 'bench', GIT_COMMITTER_EMAIL: 'bench@collab.local' },
    });
  }
  process.stdout.write(before + '\\n');
} else if (process.env.PREPARE_TOUCH === 'dirty' && remote === 'git -C /data/mls-base rev-parse HEAD') {
  writeFileSync(join(mac, 'raced.txt'), 'x');
  const cmd = remote.replaceAll('/data/mls-base', vmSh);
  const child = spawn('sh', ['-c', cmd], { stdio: 'inherit' });
  child.on('close', (code) => process.exit(code ?? 1));
} else {
  const cmd = remote.replaceAll('/data/mls-base', vmSh);
  const child = spawn('sh', ['-c', cmd], { stdio: 'inherit' });
  child.on('close', (code) => process.exit(code ?? 1));
}
`;
}

function writePm2(path) {
  writeFileSync(path, JSON.stringify([
    { name: 'app2047', pm2_env: { pm_cwd: '/data/mls-base/current-102047', DATABASE_URL_TEST: 'hidden' } },
    { name: 'app2043', pm2_env: { pm_cwd: '/data/mls-base/current-102043' } },
  ]));
}

function bench(mode = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'lima-s5-')));
  const mac = join(root, 'mac');
  const vm = join(root, 'vm');
  const stateDir = join(root, 'state');
  const sshConfig = join(root, 'ssh_config');
  const sshLog = join(root, 'ssh.log');
  // A .mjs runs under node (session.mjs spawnArgsFor): no sh wrapper, so Windows runs it too.
  const sshBin = join(root, 'ssh.mjs');
  const pm2 = join(root, 'pm2.json');
  const pinPath = join(root, 'pin.json');
  const lockPath = join(root, 'lima.lock');
  writeFileSync(sshConfig, 'Host lima-ubuntu24\n  HostName 127.0.0.1\n');
  writeFileSync(sshBin, sshSource());
  writeFileSync(sshLog, '');
  writePm2(pm2);
  writeFileSync(pinPath, JSON.stringify(PIN));
  initRepo(mac);
  writeFileSync(join(mac, '.gitignore'), 'mls-*\n.env\nscripts/\ntools/\n');
  // `legacyPin`: only the test that imports a HISTORICAL prepareSources (it still reads package.json collabLibs).
  writeFileSync(join(mac, 'package.json'), `${JSON.stringify({ name: 'mls-base', ...(mode.legacyPin ? { collabLibs: PIN } : {}) }, null, 2)}\n`);
  writeFileSync(join(mac, 'README'), 'platform\n');
  git(mac, ['add', '.gitignore', 'package.json', 'README']);
  git(mac, ['commit', '-m', 'platform']);
  const rootSha = git(mac, ['rev-parse', 'HEAD']);
  const app = initRepo(join(mac, 'mls-102047'));
  mkdirSync(join(app, 'l5'), { recursive: true });
  const appBody = `${JSON.stringify({ projects: { 102047: {} }, workspaceDependencies: ['102034'] })}\n`;
  const appSha = commitFile(app, 'l5/config.json', appBody, 'app');
  const dep = initRepo(join(mac, 'mls-102034'));
  commitFile(dep, 'README', 'dep\n', 'dep');
  spawnSync('git', ['clone', '--local', mac, vm], { encoding: 'utf8' });
  git(vm, ['config', 'receive.denyCurrentBranch', 'updateInstead']);
  spawnSync('git', ['clone', '--local', app, join(vm, 'mls-102047')], { encoding: 'utf8' });
  spawnSync('git', ['clone', '--local', dep, join(vm, 'mls-102034')], { encoding: 'utf8' });
  const release = join(vm, 'releases', RELEASE_ID);
  mkdirSync(release, { recursive: true });
  const stamp = {
    id: RELEASE_ID, client: '102047', versionRef: appSha, platformCommit: rootSha, libs: PIN.libs, monaco: PIN.monaco,
  };
  if (mode.stampDeps !== false) stamp.deps = { 102034: git(dep, ['rev-parse', 'HEAD^{tree}']) };
  writeFileSync(join(release, 'release.json'), JSON.stringify(stamp));
  // Windows needs admin/Developer Mode for a symlink; a junction (absolute target) needs neither.
  if (process.platform === 'win32') symlinkSync(release, join(vm, 'current-102047'), 'junction');
  else symlinkSync(join('releases', RELEASE_ID), join(vm, 'current-102047'));
  const env = {
    ...gitEnv,
    LIMA_SSH_BIN: sshBin,
    LIMA_LOCK_PATH: lockPath,
    LIMA_STATE_DIR: stateDir,
    LIMA_PROJECT_ROOT: root,
    PREPARE_VM: vm,
    PREPARE_MAC: mac,
    PREPARE_SSH_LOG: sshLog,
    PREPARE_PM2: pm2,
    PREPARE_PIN: pinPath,
    COLLAB_LIBS_PIN: `${PIN.libs}:${PIN.monaco}`,
    PREPARE_BUILD: mode.build || '',
    PREPARE_TOUCH: mode.touch || '',
  };
  const profile = { sshConfig, alias: 'lima-ubuntu24', root, stateDir };
  const options = { sshBin, lockPath, env };
  return { root, mac, vm, sshLog, pm2, env, profile, options, rootSha, appSha, dep };
}

function logText(sshLog) {
  return readFileSync(sshLog, 'utf8');
}

async function held(box, fn) {
  await beginSession(box.profile, 'codex-s5', PROJECT_ID, box.options);
  return withLimaOperation(box.profile, {
    session: 'codex-s5', projectId: PROJECT_ID, name: 'prepare-sources', phase: 'preparing',
  }, fn, box.options);
}

test('the plan resolves the lib version once and later plans reuse it without resolving again', async () => {
  const box = bench();
  // No brake and no reachable latest.json: resolving here would fail, so a plan that gets the pin must not resolve.
  const offline = {
    ...box.env,
    COLLAB_LIBS_PIN: '',
    COLLAB_LIBS_PIN_FILE: '/nonexistent/libs-pin',
    CBE_LATEST_URL: 'https://latest.invalid/latest.json',
  };
  const given = { ...PIN, source: 'latest' };
  const reused = await planLocalSources(box.mac, PROJECT_ID, offline, { pin: given });
  assert.deepEqual(reused.pin, given);
  await assert.rejects(
    () => planLocalSources(box.mac, PROJECT_ID, offline),
    (error) => error.code === 'pin' && error.sent === false && /libs version not resolved/.test(error.message),
  );
});

test('plan is stable and records the pin', async () => {
  const box = bench();
  const first = await planLocalSources(box.mac, PROJECT_ID, box.env);
  const second = await planLocalSources(box.mac, PROJECT_ID, box.env);
  assert.deepEqual(first, second);
  assert.equal(first.blocked.length, 0);
  assert.deepEqual(first.pin, { ...PIN, source: 'pin-env' });
  assert.equal(first.deps.length, 1);
  assert.equal(first.deps[0].id, '102034');
});

test('a dirty app or root is a warning, and only a generation lock blocks before any send', async () => {
  const dirty = bench();
  writeFileSync(join(dirty.mac, 'mls-102047', 'wip.txt'), 'x');
  writeFileSync(join(dirty.mac, 'README'), 'platform edited\n');
  const plan = await planLocalSources(dirty.mac, PROJECT_ID, dirty.env);
  assert.deepEqual(plan.blocked, []);
  assert.equal(plan.warnings.length, 2);
  assert.match(plan.warnings.find((line) => line.startsWith('mls-102047:')), /^mls-102047: uncommitted changes left out, prepared from HEAD [0-9a-f]{7}$/u);
  assert.match(plan.warnings.find((line) => line.startsWith('mls-base:')), /^mls-base: uncommitted changes left out, prepared from HEAD [0-9a-f]{7}$/u);
  assert.equal(plan.rootSha, dirty.rootSha);
  assert.equal(plan.appSha, dirty.appSha);
  for (const lockedRepo of ['mls-102047', 'mls-102034', '']) {
    const box = bench();
    writeFileSync(join(box.mac, lockedRepo, '.collab-msg.lock'), 'agent');
    const blocked = await planLocalSources(box.mac, PROJECT_ID, box.env);
    assert.equal(blocked.blocked.length, 1, lockedRepo);
    assert.match(blocked.blocked[0], /\.collab-msg\.lock$/u);
  }

  const locked = bench();
  writeFileSync(join(locked.mac, 'mls-102034', '.collab-msg.lock'), 'agent');
  await held(locked, async () => {
    const result = await prepareSources({
      projectId: PROJECT_ID,
      root: locked.mac, profile: locked.profile, session: 'codex-s5', env: locked.env, sshBin: locked.options.sshBin,
      lockPath: locked.options.lockPath,
      spawnPublish: () => { throw new Error('publish ran'); },
    });
    assert.equal(result.sent, false);
    assert.equal(result.code, 'dirty');
    assert.ok(result.blocked.some((item) => item.includes('.collab-msg.lock')));
  });
});

test('coherent tree is a no-op and a root change forces the official build', async () => {
  const quiet = bench();
  let published = 0;
  await held(quiet, async () => {
    const result = await prepareSources({
      projectId: PROJECT_ID,
      root: quiet.mac, profile: quiet.profile, session: 'codex-s5', env: quiet.env, sshBin: quiet.options.sshBin,
      lockPath: quiet.options.lockPath,
      spawnPublish: (spec) => {
        published += 1;
        assert.equal(spec.projectId, '102047');
        assert.equal(spec.autocommit, false);
        return { code: 0, text: '[publishGit] Nothing to publish\n', uncertain: false };
      },
    });
    assert.equal(result.ok, true);
    assert.equal(result.ready, false);
    assert.equal(result.phase, 'sources');
    assert.equal(result.forcedBuild, false);
    assert.equal(result.sent, false);
    assert.deepEqual(result.evidence.pin, { ...PIN, source: 'pin-env' });
    assert.equal(result.evidence.release.versionRef, quiet.appSha);
    assert.equal(result.evidence.workers[0].cwd.includes('current-102047'), true);
    assert.equal(JSON.stringify(result.evidence).includes('hidden'), false);
  });
  assert.equal(published, 1);
  assert.equal(logText(quiet.sshLog).includes('gitPostReceive'), false);
  assert.equal(logText(quiet.sshLog).includes('current-102043'), false);

  const moved = bench();
  const before = readFileSync(moved.pm2, 'utf8');
  commitFile(moved.mac, 'again.txt', 'root\n', 'root again');
  await held(moved, async () => {
    const result = await prepareSources({
      projectId: PROJECT_ID,
      root: moved.mac, profile: moved.profile, session: 'codex-s5', env: moved.env, sshBin: moved.options.sshBin,
      lockPath: moved.options.lockPath,
      spawnPublish: () => ({ code: 0, text: 'Nothing to publish\n', uncertain: false }),
    });
    assert.equal(result.ok, true);
    assert.equal(result.ready, false);
    assert.equal(result.forcedBuild, true);
    assert.equal(result.evidence.initialAppSha, result.evidence.finalAppSha);
    assert.equal(result.evidence.release.platformCommit, result.evidence.initialRootSha);
  });
  assert.equal(logText(moved.sshLog).includes('git-receive-pack'), true);
  assert.equal(logText(moved.sshLog).includes('gitPostReceive.mjs --root /data/mls-base --project 102047'), true);
  assert.equal(readFileSync(moved.pm2, 'utf8'), before);
  assert.equal(logText(moved.sshLog).includes('102056'), false);
});

function quietPrepare(box) {
  return held(box, () => prepareSources({
    projectId: PROJECT_ID,
    root: box.mac, profile: box.profile, session: 'codex-s5', env: box.env, sshBin: box.options.sshBin,
    lockPath: box.options.lockPath,
    spawnPublish: () => ({ code: 0, text: '[publishGit] Nothing to publish\n', uncertain: false }),
  }));
}

test('release built from the planned dependency trees is a no-op', async () => {
  const same = bench();
  const sameResult = await quietPrepare(same);
  assert.equal(sameResult.ok, true);
  assert.equal(sameResult.forcedBuild, false);
  assert.deepEqual(sameResult.evidence.release.deps, { 102034: git(same.dep, ['rev-parse', 'HEAD^{tree}']) });
  assert.equal(logText(same.sshLog).includes('gitPostReceive'), false);
});

test('dependency repos updated on the VM by another prepare still force this release to rebuild', async () => {
  // Another project's prepare already moved the dependency repo on the VM, but this
  // project's release was built before: the VM repo matches, the release does not.
  const moved = bench();
  const oldTree = git(moved.dep, ['rev-parse', 'HEAD^{tree}']);
  commitFile(moved.dep, 'NEW', 'dep v2\n', 'dep v2');
  const newTree = git(moved.dep, ['rev-parse', 'HEAD^{tree}']);
  git(join(moved.vm, 'mls-102034'), ['pull', '-q', '--ff-only']);
  assert.equal(git(join(moved.vm, 'mls-102034'), ['rev-parse', 'HEAD^{tree}']), newTree);
  const movedResult = await quietPrepare(moved);
  assert.equal(movedResult.ok, true);
  assert.equal(movedResult.forcedBuild, true);
  assert.equal(Object.hasOwn(movedResult, 'detail'), false);
  assert.notEqual(oldTree, newTree);
  assert.deepEqual(movedResult.evidence.release.deps, { 102034: newTree });
  assert.equal(logText(moved.sshLog).includes('gitPostReceive.mjs --root /data/mls-base --project 102047'), true);
});

test('a release stamp without deps forces the rebuild', async () => {
  // A release stamped before deps were recorded cannot prove its dependencies.
  const legacy = bench({ stampDeps: false });
  const legacyResult = await quietPrepare(legacy);
  assert.equal(legacyResult.ok, true);
  assert.equal(legacyResult.forcedBuild, true);
  assert.deepEqual(legacyResult.evidence.release.deps, { 102034: git(legacy.dep, ['rev-parse', 'HEAD^{tree}']) });
});

test('build error is not ready and a disconnect keeps the worktree', async () => {
  const broken = bench({ build: 'error' });
  commitFile(broken.mac, 'again.txt', 'root\n', 'root again');
  await held(broken, async () => {
    const result = await prepareSources({
      projectId: PROJECT_ID,
      root: broken.mac, profile: broken.profile, session: 'codex-s5', env: broken.env, sshBin: broken.options.sshBin,
      lockPath: broken.options.lockPath,
      spawnPublish: () => ({ code: 0, text: 'Nothing to publish\n', uncertain: false }),
    });
    assert.equal(result.ok, false);
    assert.equal(result.ready, false);
    assert.equal(result.phase, 'failed');
    assert.equal(result.code, 'build');
    assert.match(result.detail, /build=error/u);
  });

  const lost = bench();
  await held(lost, async () => {
    const result = await prepareSources({
      projectId: PROJECT_ID,
      root: lost.mac, profile: lost.profile, session: 'codex-s5', env: lost.env, sshBin: lost.options.sshBin,
      lockPath: lost.options.lockPath,
      spawnPublish: () => ({ code: null, uncertain: true, text: '' }),
    });
    assert.equal(result.uncertain, true);
    assert.equal(result.ready, false);
    assert.equal(result.phase, 'failed');
  });
  assert.equal(readFileSync(join(lost.mac, '.git', 'HEAD'), 'utf8').includes('ref:'), true);
});

test('a forced build failure reports the last lines with credentials masked', async () => {
  const broken = bench({ build: 'lines' });
  commitFile(broken.mac, 'again.txt', 'root\n', 'root again');
  await held(broken, async () => {
    const result = await prepareSources({
      projectId: PROJECT_ID,
      root: broken.mac, profile: broken.profile, session: 'codex-s5', env: broken.env, sshBin: broken.options.sshBin,
      lockPath: broken.options.lockPath,
      spawnPublish: () => ({ code: 0, text: 'Nothing to publish\n', uncertain: false }),
    });
    assert.equal(result.code, 'build');
    const lines = result.detail.split('\n');
    assert.equal(lines.length, 25);
    assert.match(lines.at(-1), /:\/\/\*\*\*@host\/repo/u);
    assert.equal(result.detail.includes('segredo'), false);
    assert.equal(result.detail.includes('cookie'), false);
    assert.match(result.detail, /build-line-30/u);
    assert.equal(result.detail.includes('build-line-6'), false);
    // rt333 s2: the whole filtered transcript is in a file and the result points at it
    assert.equal(typeof result.transcript, 'string');
    const kept = readFileSync(result.transcript, 'utf8');
    assert.match(kept, /build-line-6\b/u, 'the file has the whole transcript, not only the tail');
    assert.equal(/segredo|cookie/u.test(kept), false);
  });

  const empty = bench({ build: 'empty' });
  commitFile(empty.mac, 'again.txt', 'root\n', 'root again');
  await held(empty, async () => {
    const result = await prepareSources({
      projectId: PROJECT_ID,
      root: empty.mac, profile: empty.profile, session: 'codex-s5', env: empty.env, sshBin: empty.options.sshBin,
      lockPath: empty.options.lockPath,
      spawnPublish: () => ({ code: 0, text: 'Nothing to publish\n', uncertain: false }),
    });
    assert.equal(result.code, 'build');
    assert.equal(result.detail, '(no build output captured)');
  });
});

test('an uncommitted edit that appears mid-prepare does not abort, and a refused lease stays uncertain', async () => {
  const raced = bench({ touch: 'dirty' });
  await held(raced, async () => {
    const result = await prepareSources({
      projectId: PROJECT_ID,
      root: raced.mac, profile: raced.profile, session: 'codex-s5', env: raced.env, sshBin: raced.options.sshBin,
      lockPath: raced.options.lockPath,
      spawnPublish: () => ({ code: 0, text: 'Nothing to publish\n', uncertain: false }),
    });
    assert.notEqual(result.code, 'concurrent', JSON.stringify(result));
    assert.equal(result.ok, true, JSON.stringify(result));
  });
  assert.equal(existsSync(join(raced.mac, 'raced.txt')), true, 'the edit made by the other session is still there');

  const lease = bench({ touch: 'lease' });
  commitFile(lease.mac, 'again.txt', 'root\n', 'root again');
  await held(lease, async () => {
    const result = await prepareSources({
      projectId: PROJECT_ID,
      root: lease.mac, profile: lease.profile, session: 'codex-s5', env: lease.env, sshBin: lease.options.sshBin,
      lockPath: lease.options.lockPath,
      spawnPublish: () => ({ code: 0, text: 'Nothing to publish\n', uncertain: false }),
    });
    assert.equal(result.code, 'root-push');
    assert.equal(result.uncertain, true);
    assert.equal(result.sent, true);
  });
  assert.equal(readFileSync(join(lease.mac, '.git', 'HEAD'), 'utf8').length > 0, true);
});

const REBUILD_SUBJECT = 'publish: rebuild after deps 102034';

function appOf(box) {
  return join(box.mac, 'mls-102047');
}

function rememberRelease(box, sha) {
  const release = join(box.vm, 'releases', RELEASE_ID, 'release.json');
  const stamp = JSON.parse(readFileSync(release, 'utf8'));
  stamp.versionRef = sha;
  writeFileSync(release, JSON.stringify(stamp));
}

function publishResult(box, sha) {
  rememberRelease(box, sha);
  return {
    code: 0,
    text: `##gitBackend build=ok release=${RELEASE_ID} project=mls-102047##\n`,
    uncertain: false,
  };
}

function trackObj(repo, gitignore) {
  mkdirSync(join(repo, 'obj'), { recursive: true });
  writeFileSync(join(repo, 'obj', 'compiled.zip'), 'compiled');
  writeFileSync(join(repo, 'obj', 'source.zip'), 'source');
  if (gitignore === undefined) writeFileSync(join(repo, '.gitignore'), '/obj/\n');
  else if (gitignore !== null) writeFileSync(join(repo, '.gitignore'), gitignore);
  const add = ['.gitignore', 'obj/compiled.zip', 'obj/source.zip'].filter((name) => name !== '.gitignore' || gitignore !== null);
  git(repo, ['add', '-f', '--', ...add]);
  git(repo, ['commit', '-m', 'ci obj']);
  return git(repo, ['rev-parse', 'HEAD']);
}

const HERE = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const MLS_SCRIPTS = join(HERE, 'scripts');
const PUBLISHER_FILES = [
  'publishGit.mjs',
  'publishGitDeps.mjs',
  'publishGitAuth.mjs',
  'publishGitLogin.mjs',
  'publishGitLocalLock.mjs',
  'syncTsconfigPaths.mjs',
  'validateClientConfig.mjs',
];

function armPublisher(box) {
  const scripts = join(box.mac, 'scripts');
  mkdirSync(join(box.mac, 'tools', 'lima'), { recursive: true });
  mkdirSync(scripts, { recursive: true });
  for (const name of PUBLISHER_FILES) copyFileSync(join(MLS_SCRIPTS, name), join(scripts, name));
  const limaDir = dirname(fileURLToPath(import.meta.url));
  copyFileSync(join(limaDir, 'session.mjs'), join(box.mac, 'tools', 'lima', 'session.mjs'));
  copyFileSync(join(limaDir, 'sessionVm.mjs'), join(box.mac, 'tools', 'lima', 'sessionVm.mjs'));
  writeFileSync(join(box.mac, '.env'), [
    'PUBLISH_LOCAL_SSH_HOST=lima-ubuntu24',
    `PUBLISH_LOCAL_SSH_CONFIG=${box.profile.sshConfig}`,
    'PUBLISH_LOCAL_REMOTE_BASE=/data/mls-base',
    '',
  ].join('\n'));
  const bin = join(box.root, 'bin');
  mkdirSync(bin, { recursive: true });
  copyFileSync(box.options.sshBin, join(bin, 'ssh'));
  chmodSync(join(bin, 'ssh'), 0o755);
  box.env.PATH = `${bin}:${process.env.PATH}`;
  for (const id of ['102047', '102034']) {
    const repo = join(box.vm, `mls-${id}`);
    git(repo, ['config', 'receive.denyCurrentBranch', 'updateInstead']);
    git(repo, ['config', 'receive.advertisePushOptions', 'true']);
  }
  const release = join(box.vm, 'releases', RELEASE_ID, 'release.json');
  const hook = join(box.vm, 'mls-102047', '.git', 'hooks', 'post-receive');
  mkdirSync(join(hook, '..'), { recursive: true });
  writeFileSync(hook, `#!/bin/sh
# simulated hook/build/release — not a live VM
input=$(cat)
newrev=$(printf '%s\\n' "$input" | awk '$3=="refs/heads/main" { print $2; exit }')
"${process.execPath}" -e 'const fs=require("node:fs"); const file=process.argv[1]; const stamp=JSON.parse(fs.readFileSync(file,"utf8")); stamp.versionRef=process.argv[2]; const env={...process.env}; for (const key of Object.keys(env)) if (key.startsWith("GIT_")) delete env[key]; stamp.deps={102034: require("node:child_process").spawnSync("git", ["-C", process.argv[3], "rev-parse", "HEAD^{tree}"], {encoding: "utf8", env}).stdout.trim()}; fs.writeFileSync(file, JSON.stringify(stamp));' ${JSON.stringify(release)} "$newrev" ${JSON.stringify(join(box.vm, 'mls-102034'))}
printf 'simulated-hook %s\\n' "$newrev" >> ${JSON.stringify(box.sshLog)}
echo "##gitBackend build=ok release=${RELEASE_ID} project=mls-102047##"
`);
  chmodSync(hook, 0o755);
}

function callPrepare(box) {
  return prepareSources({
    projectId: PROJECT_ID,
    root: box.mac,
    profile: box.profile,
    session: 'codex-s5',
    env: box.env,
    sshBin: box.options.sshBin,
    lockPath: box.options.lockPath,
  });
}

function reservationHeld(box, operationId) {
  const lock = JSON.parse(readFileSync(box.options.lockPath, 'utf8'));
  assert.equal(lock.operations.length, 1);
  assert.equal(lock.operations[0].id, operationId);
  assert.notEqual(lock.phase, 'ready');
  const log = logText(box.sshLog);
  assert.equal(log.includes('finishOperation'), false);
  assert.equal(log.includes('"op":"end"'), false);
  assert.equal(log.includes('migrate'), false);
  assert.equal(log.includes('seed'), false);
}

test('an obj/ tracked in the app HEAD is refused by the HEAD publish and nothing is touched', { timeout: 60000 }, async () => {
  const box = bench();
  armPublisher(box);
  trackObj(appOf(box));
  const before = { head: git(appOf(box), ['rev-parse', 'HEAD']), index: git(appOf(box), ['ls-files', '--', 'obj']) };
  await held(box, async () => {
    const result = await callPrepare(box);
    assert.equal(result.ok, false);
    assert.match(result.detail, /obj\/ is tracked in HEAD and would be published/u);
  });
  assert.equal(git(appOf(box), ['rev-parse', 'HEAD']), before.head);
  assert.equal(git(appOf(box), ['ls-files', '--', 'obj']), before.index);
  assert.equal(existsSync(join(appOf(box), 'obj')), true, 'nothing was deleted from the app');
  assert.equal(logText(box.sshLog).includes('git-receive-pack'), false);
});

function moveDep(box) {
  writeFileSync(join(box.mac, 'mls-102034', 'README'), 'dep moved\n');
  git(join(box.mac, 'mls-102034'), ['add', '--', 'README']);
  git(join(box.mac, 'mls-102034'), ['commit', '-m', 'dep']);
}

test('a dep rebuild is cut with an empty marker commit', { timeout: 60000 }, async () => {
  const rebuilt = bench();
  armPublisher(rebuilt);
  const initial = git(appOf(rebuilt), ['rev-parse', 'HEAD']);
  moveDep(rebuilt);
  await held(rebuilt, async ({ operationId }) => {
    const result = await callPrepare(rebuilt);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.notEqual(result.evidence.finalAppSha, initial);
    assert.equal(result.evidence.release.versionRef, result.evidence.finalAppSha);
    assert.deepEqual(result.evidence.warnings, [], 'the marker this prepare cuts is not a commit of another session');
    assert.equal(git(appOf(rebuilt), ['log', '-1', '--format=%s']), 'publish: rebuild after deps 102034');
    assert.equal(git(appOf(rebuilt), ['rev-parse', 'HEAD^{tree}']), git(appOf(rebuilt), ['rev-parse', 'HEAD~1^{tree}']));
    assert.equal(result.ready, false);
    reservationHeld(rebuilt, operationId);
  });
});

function raceBench(touch) {
  const box = bench({ touch });
  armPublisher(box);
  const flag = join(box.root, 'race-done');
  writeFileSync(flag, '');
  box.env.PREPARE_RACE_FILE = flag;
  return box;
}

const NEW_COMMIT = /^mls-(?:base|102047|102034): new commit [0-9a-f]{7} after the plan, left out of this prepare$/u;

test('a commit in a dependency between the plan and the publish is a warning, and the lima gets the planned tree', { timeout: 60000 }, async () => {
  const box = raceBench('dep-before');
  moveDep(box);
  const dep = join(box.mac, 'mls-102034');
  const planned = git(dep, ['rev-parse', 'HEAD']);
  const plannedTree = git(dep, ['rev-parse', 'HEAD^{tree}']);
  await held(box, async () => {
    const result = await callPrepare(box);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.notEqual(git(dep, ['rev-parse', 'HEAD']), planned, 'the other queue did commit during the prepare');
    assert.equal(git(join(box.vm, 'mls-102034'), ['rev-parse', 'HEAD^{tree}']), plannedTree, 'the lima holds the planned dependency tree');
    assert.equal(result.evidence.depTrees['102034'], plannedTree);
    const drift = result.evidence.warnings.filter((line) => NEW_COMMIT.test(line));
    assert.equal(drift.length, 1, JSON.stringify(result.evidence.warnings));
    assert.match(drift[0], /^mls-102034: /u);
  });
});

test('a commit in the root between the plan and the publish is a warning, and the lima keeps the planned root', { timeout: 60000 }, async () => {
  const box = raceBench('root-before');
  commitFile(box.mac, 'again.txt', 'root\n', 'root again');
  const planned = git(box.mac, ['rev-parse', 'HEAD']);
  await held(box, async () => {
    const result = await callPrepare(box);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.notEqual(git(box.mac, ['rev-parse', 'HEAD']), planned);
    assert.equal(git(box.vm, ['rev-parse', 'HEAD']), planned, 'the lima holds the planned root commit');
    assert.equal(result.evidence.initialRootSha, planned);
    assert.ok(result.evidence.warnings.some((line) => /^mls-base: new commit /u.test(line) && NEW_COMMIT.test(line)), JSON.stringify(result.evidence.warnings));
  });
});

test('a commit in the app after the marker is cut keeps main on the other session and the lima on the marker', { timeout: 60000 }, async () => {
  const box = raceBench('source-race');
  moveDep(box);
  const app = appOf(box);
  const planned = git(app, ['rev-parse', 'HEAD']);
  await held(box, async () => {
    const result = await callPrepare(box);
    assert.equal(result.ok, true, JSON.stringify(result));
    const vmApp = git(join(box.vm, 'mls-102047'), ['rev-parse', 'HEAD']);
    assert.equal(git(app, ['log', '-1', '--format=%s']), 'raced source', 'main keeps the commit of the other session');
    assert.equal(git(app, ['rev-parse', 'HEAD~1']), vmApp, 'the marker is under the raced commit');
    assert.equal(git(app, ['log', '-1', '--format=%s', vmApp]), REBUILD_SUBJECT);
    assert.equal(git(app, ['rev-parse', `${vmApp}^`]), planned);
    assert.equal(result.evidence.initialAppSha, planned);
    assert.equal(result.evidence.finalAppSha, vmApp);
    assert.equal(result.evidence.release.versionRef, vmApp);
    assert.ok(result.evidence.warnings.some((line) => /^mls-102047: new commit /u.test(line)), JSON.stringify(result.evidence.warnings));
  });
});

test('a commit in the app before the marker leaves main alone, the marker goes only to the lima, and the next prepare aligns by itself', { timeout: 90000 }, async () => {
  const box = raceBench('app-before');
  moveDep(box);
  const app = appOf(box);
  const planned = git(app, ['rev-parse', 'HEAD']);
  await held(box, async ({ operationId }) => {
    const first = await callPrepare(box);
    assert.equal(first.ok, true, JSON.stringify(first));
    const raced = git(app, ['rev-parse', 'HEAD']);
    assert.equal(git(app, ['log', '-1', '--format=%s']), 'raced source');
    assert.equal(git(app, ['rev-parse', 'HEAD~1']), planned, 'main was not moved onto the marker');
    const marker = git(join(box.vm, 'mls-102047'), ['rev-parse', 'HEAD']);
    assert.notEqual(marker, raced);
    assert.equal(git(app, ['rev-parse', `${marker}^`]), planned);
    assert.equal(git(app, ['log', '-1', '--format=%s', marker]), REBUILD_SUBJECT);
    assert.equal(first.evidence.finalAppSha, marker);
    assert.ok(first.evidence.warnings.some((line) => /^mls-102047: new commit /u.test(line)));
    reservationHeld(box, operationId);

    // the lima and main now diverge: the local profile aligns with --force-with-lease, with no question
    const second = await callPrepare(box);
    assert.equal(second.ok, true, JSON.stringify(second));
    assert.equal(second.evidence.initialAppSha, raced);
    assert.equal(git(join(box.vm, 'mls-102047'), ['rev-parse', 'HEAD']), raced, 'the lima now holds the commit of the other session');
    assert.equal(second.evidence.release.versionRef, raced);
    assert.match(logText(box.sshLog), /simulated-hook/);
    reservationHeld(box, operationId);
  });
});

test('a generation lock that appears during the publish still stops the prepare', { timeout: 60000 }, async () => {
  const box = raceBench('lock-before');
  await held(box, async () => {
    const result = await callPrepare(box);
    assert.equal(result.ok, false);
    assert.equal(result.code, 'dirty');
    assert.ok(result.blocked.some((item) => item.endsWith('.collab-msg.lock')), JSON.stringify(result));
  });
});

function vmTakes(box, sha) {
  const vmApp = join(box.vm, 'mls-102047');
  git(vmApp, ['fetch', appOf(box), sha]);
  git(vmApp, ['reset', '--hard', sha]);
  rememberRelease(box, sha);
}

test('the publish step is given the commits of the plan, and the lima must hold exactly them or an empty marker on the app', { timeout: 60000 }, async () => {
  const run = async (sender) => {
    const box = bench();
    const plan = await planLocalSources(box.mac, PROJECT_ID, box.env);
    let given = null;
    let outcome;
    await held(box, async () => {
      outcome = await prepareSources({
        projectId: PROJECT_ID,
        root: box.mac, profile: box.profile, session: 'codex-s5', env: box.env, sshBin: box.options.sshBin,
        lockPath: box.options.lockPath,
        spawnPublish: (args) => {
          given = args.pinned;
          return sender(box, plan);
        },
      });
    });
    return { box, plan, given, outcome };
  };
  const ok = ({ box }, sha) => {
    vmTakes(box, sha);
    return publishResult(box, sha);
  };
  const marker = (box, plan, subject = REBUILD_SUBJECT, tree = `${plan.appSha}^{tree}`) => {
    const sha = git(appOf(box), ['commit-tree', tree, '-p', plan.appSha, '-m', subject]);
    return sha;
  };

  const quiet = await run((box) => ({ code: 0, text: '[publishGit] Nothing to publish\n', uncertain: false }));
  assert.equal(quiet.outcome.ok, true, JSON.stringify(quiet.outcome));
  assert.deepEqual(quiet.given, { appSha: quiet.plan.appSha, deps: { 102034: quiet.plan.deps[0].sha } });

  const good = await run((box, plan) => ok({ box }, marker(box, plan)));
  assert.equal(good.outcome.ok, true, JSON.stringify(good.outcome));
  assert.equal(good.outcome.evidence.initialAppSha, good.plan.appSha);
  assert.notEqual(good.outcome.evidence.finalAppSha, good.plan.appSha);

  const refusals = {
    'a commit of another session that came after the plan': (box) => ok({ box }, commitFile(appOf(box), 'l5/other.json', '{}\n', 'other session')),
    'a marker with another subject': (box, plan) => ok({ box }, marker(box, plan, 'publish: something else')),
    'a marker that changes the tree': (box, plan) => {
      writeFileSync(join(appOf(box), 'l5', 'changed.json'), '{}\n');
      git(appOf(box), ['add', '--', 'l5/changed.json']);
      const tree = git(appOf(box), ['write-tree']);
      git(appOf(box), ['reset', '-q', '--', 'l5/changed.json']);
      return ok({ box }, marker(box, plan, REBUILD_SUBJECT, tree));
    },
    'two commits on top of the plan': (box, plan) => {
      const first = marker(box, plan);
      const second = git(appOf(box), ['commit-tree', `${plan.appSha}^{tree}`, '-p', first, '-m', REBUILD_SUBJECT]);
      return ok({ box }, second);
    },
  };
  for (const [name, sender] of Object.entries(refusals)) {
    const refused = await run(sender);
    assert.equal(refused.outcome.ok, false, name);
    assert.equal(refused.outcome.code, 'app-sha', name);
    assert.equal(refused.outcome.uncertain, true, name);
  }
});

test('--pinned only works with --deps-head, and reads a file with all the commits', { timeout: 60000 }, async () => {
  const box = bench();
  armPublisher(box);
  const file = join(box.root, 'pinned.json');
  const sha = 'a'.repeat(40);
  const run = (args) => spawnSync(process.execPath, [join(box.mac, 'scripts', 'publishGit.mjs'), '102047', 'local', ...args], {
    cwd: box.mac, env: box.env, encoding: 'utf8',
  });
  writeFileSync(file, JSON.stringify({ appSha: sha, deps: { 102034: sha } }));
  const lone = run(['--pinned', file]);
  assert.notEqual(lone.status, 0);
  assert.match(lone.stderr, /--pinned only works with --deps-head/u);
  await held(box, async () => {
    writeFileSync(file, JSON.stringify({ appSha: 'nope', deps: {} }));
    const bad = run(['--deps-head', '--pinned', file]);
    assert.notEqual(bad.status, 0);
    assert.match(bad.stderr, /--pinned file must be/u);
    writeFileSync(file, JSON.stringify({ appSha: sha, deps: { 102034: sha } }));
    const unknown = run(['--deps-head', '--pinned', file]);
    assert.notEqual(unknown.status, 0);
    assert.match(unknown.stderr, /is not a commit of mls-102047/u);
  });
});
test('the pre-s1 prepare rejects the same official obj cleanup as concurrent', { timeout: 60000 }, async () => {
  const priorDir = mkdtempSync(join(tmpdir(), 'rt99-prior-'));
  mkdirSync(join(priorDir, 'tools', 'lima'), { recursive: true });
  mkdirSync(join(priorDir, 'scripts'), { recursive: true });
  symlinkSync(join(dirname(fileURLToPath(import.meta.url)), 'session.mjs'), join(priorDir, 'tools', 'lima', 'session.mjs'));
  symlinkSync(join(MLS_SCRIPTS, 'publishGitDeps.mjs'), join(priorDir, 'scripts', 'publishGitDeps.mjs'));
  // The commit that ADDED the function (the oldest one that touches it): the newest also matches the one that removed it (rt215).
  const intro = git(HERE, ['log', '-S', 'async function allowedAfterPublish', '--reverse', '--format=%H', '--', 'tools/lima/prepareSources.mjs']).split('\n')[0];
  const shown = spawnSync('git', ['-C', HERE, 'show', `${intro}^:tools/lima/prepareSources.mjs`], { encoding: 'utf8' });
  if (shown.status !== 0) throw new Error(shown.stderr || shown.stdout);
  const priorPath = join(priorDir, 'tools', 'lima', 'prepareSources.mjs');
  writeFileSync(priorPath, shown.stdout);
  const prior = await import(pathToFileURL(priorPath).href);
  const box = bench({ legacyPin: true });
  armPublisher(box);
  trackObj(appOf(box));
  await held(box, async () => {
    const result = await prior.prepareSources({
      projectId: PROJECT_ID,
      root: box.mac,
      profile: box.profile,
      session: 'codex-s5',
      env: box.env,
      sshBin: box.options.sshBin,
      lockPath: box.options.lockPath,
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'concurrent');
    assert.equal(result.sent, true);
    assert.equal(result.uncertain, true);
    assert.equal(result.ready, false);
  });
  rmSync(priorDir, { recursive: true, force: true });
});

test('a forced build slower than the read timeout is not cut as a disconnect', async () => {
  const slow = bench({ build: 'slow' });
  commitFile(slow.mac, 'again.txt', 'root\n', 'root again');
  await held(slow, async () => {
    const result = await prepareSources({
      projectId: PROJECT_ID,
      root: slow.mac, profile: slow.profile, session: 'codex-s5', env: slow.env, sshBin: slow.options.sshBin,
      lockPath: slow.options.lockPath, timeoutMs: 400,
      spawnPublish: () => ({ code: 0, text: 'Nothing to publish\n', uncertain: false }),
    });
    assert.notEqual(result.code, 'build-disconnect');
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.forcedBuild, true);
  });
});

test('a dirty dependency of another queue is a warning and is prepared from its HEAD', async () => {
  const dirty = bench();
  const dep = join(dirty.mac, 'mls-102034');
  const headTree = git(dep, ['rev-parse', 'HEAD^{tree}']);
  writeFileSync(join(dep, 'wip.txt'), 'work in progress of another queue');
  const plan = await planLocalSources(dirty.mac, PROJECT_ID, dirty.env);
  assert.equal(plan.blocked.includes('mls-102034'), false);
  assert.equal(plan.warnings.length, 1);
  assert.match(plan.warnings[0], /^mls-102034: uncommitted changes left out, prepared from HEAD [0-9a-f]{7}$/u);
  const planned = plan.deps.find((entry) => entry.id === '102034');
  assert.equal(planned.tree, headTree, 'the dependency tree is the HEAD tree, without wip.txt');
  assert.equal(snapshotTree(dep, dirty.env).tree === headTree, false, 'the working tree snapshot would have included wip.txt');
  // the publish step is told to send dependencies from HEAD
  assert.ok(publishCommand(dirty.mac, PROJECT_ID)[1].includes('--deps-head'));
});

test('the dependency list of the plan is the one in HEAD, not the one on disk', async () => {
  const box = bench();
  initRepo(join(box.mac, 'mls-102035'));
  commitFile(join(box.mac, 'mls-102035'), 'README', 'other dep\n', 'other');
  const plain = await planLocalSources(box.mac, PROJECT_ID, box.env);
  assert.deepEqual(plain.deps.map((entry) => entry.id), ['102034']);
  writeFileSync(join(appOf(box), 'l5', 'config.json'), `${JSON.stringify({ projects: { 102047: {} }, workspaceDependencies: ['102034', '102035'] })}\n`);
  const edited = await planLocalSources(box.mac, PROJECT_ID, box.env);
  assert.deepEqual(edited.deps.map((entry) => entry.id), ['102034'], 'the edited config.json is not read');
  assert.equal(edited.appTree, plain.appTree);
  assert.equal(edited.warnings.length, 1);
});

test('the app and the root are prepared from HEAD with work left staged and untracked by another session, and the receipt carries the warnings', { timeout: 60000 }, async () => {
  const box = bench();
  armPublisher(box);
  moveDep(box);
  const app = appOf(box);
  const initial = git(app, ['rev-parse', 'HEAD']);
  // another session's work: a modified tracked file, a new file, and a file already staged
  writeFileSync(join(app, 'l5', 'config.json'), `${JSON.stringify({ projects: { 102047: {} }, workspaceDependencies: ['102034'], wip: true })}\n`);
  writeFileSync(join(app, 'new.txt'), 'new\n');
  writeFileSync(join(app, 'staged.txt'), 'staged\n');
  git(app, ['add', '--', 'staged.txt']);
  writeFileSync(join(box.mac, 'README'), 'platform edited\n');
  const snapshot = (repo) => ({
    status: git(repo, ['status', '--porcelain']),
    cached: git(repo, ['diff', '--cached']),
    worktree: git(repo, ['diff']),
    config: readFileSync(join(app, 'l5', 'config.json'), 'utf8'),
    staged: readFileSync(join(app, 'staged.txt'), 'utf8'),
    fresh: readFileSync(join(app, 'new.txt'), 'utf8'),
  });
  const before = snapshot(app);
  const beforeRoot = git(box.mac, ['status', '--porcelain']);
  await held(box, async ({ operationId }) => {
    const result = await callPrepare(box);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.phase, 'sources');
    assert.ok(result.evidence.warnings.some((line) => /^mls-102047: uncommitted changes left out, prepared from HEAD [0-9a-f]{7}$/u.test(line)), JSON.stringify(result.evidence.warnings));
    assert.ok(result.evidence.warnings.some((line) => /^mls-base: uncommitted changes left out, prepared from HEAD [0-9a-f]{7}$/u.test(line)));
    // what went to the VM is the HEAD plus an empty marker: the same tree, nothing of the other session in it
    const marker = git(app, ['rev-parse', 'HEAD']);
    assert.notEqual(marker, initial);
    assert.equal(git(app, ['rev-parse', 'HEAD~1']), initial);
    assert.equal(git(app, ['log', '-1', '--format=%s']), REBUILD_SUBJECT);
    assert.equal(git(app, ['rev-parse', 'HEAD^{tree}']), git(app, ['rev-parse', `${initial}^{tree}`]));
    const files = git(app, ['ls-tree', '-r', '--name-only', 'HEAD']).split('\n');
    assert.equal(files.includes('staged.txt'), false);
    assert.equal(files.includes('new.txt'), false);
    assert.equal(git(join(box.vm, 'mls-102047'), ['rev-parse', 'HEAD']), marker);
    assert.equal(result.evidence.release.versionRef, marker);
    assert.equal(result.evidence.initialRootSha, box.rootSha);
    reservationHeld(box, operationId);
  });
  assert.deepEqual(snapshot(app), before, 'index and worktree of the app are exactly as the other session left them');
  assert.equal(git(box.mac, ['status', '--porcelain']), beforeRoot);
  assert.equal(readFileSync(join(box.mac, 'README'), 'utf8'), 'platform edited\n');
});

test('publishGit without --deps-head still refuses a dirty app', { timeout: 60000 }, async () => {
  const box = bench();
  armPublisher(box);
  writeFileSync(join(appOf(box), 'wip.txt'), 'x');
  await held(box, async () => {
    const run = (args) => spawnSync(process.execPath, [join(box.mac, 'scripts', 'publishGit.mjs'), '102047', 'local', ...args], {
      cwd: box.mac, env: box.env, encoding: 'utf8',
    });
    const plain = run([]);
    assert.notEqual(plain.status, 0);
    assert.match(plain.stderr, /dirty local worktree: commit before publishing/u);
    const head = run(['--deps-head']);
    assert.match(head.stderr, /mls-102047: uncommitted changes left out, prepared from HEAD [0-9a-f]{7}/u);
    assert.doesNotMatch(head.stderr, /dirty local worktree/u);
  });
});

test('a dependency lock still blocks even when its changes are only a warning', async () => {
  const locked = bench();
  writeFileSync(join(locked.mac, 'mls-102034', '.collab-msg.lock'), 'agent');
  const plan = await planLocalSources(locked.mac, PROJECT_ID, locked.env);
  assert.ok(plan.blocked.includes('mls-102034:.collab-msg.lock'));
});

test('sourcesMismatch names the first check that fails, and is null when the VM holds what was sent', () => {
  const plan = { projectId: '102047', rootSha: 'a'.repeat(40), pin: { libs: '1', monaco: '2' }, deps: [{ id: '102034', tree: 't1' }] };
  const vm = {
    stamp: { id: 'R1', client: '102047', platformCommit: plan.rootSha, versionRef: 'b'.repeat(40), libs: '1', monaco: '2', deps: { 102034: 't1' } },
    alias: '/data/mls-base/releases/R1',
    workers: [{ name: 'app2047', cwd: '/data/mls-base/current-102047' }],
    depTrees: { 102034: 't1' },
  };
  const appSha = 'b'.repeat(40);
  assert.equal(sourcesMismatch(plan, vm, appSha, {}), null);
  assert.match(sourcesMismatch(plan, { ...vm, stamp: { ...vm.stamp, libs: 'unknown' } }, appSha, {}), /^libs pin: release unknown:2, plan 1:2$/u);
  assert.match(sourcesMismatch(plan, { ...vm, depTrees: { 102034: 't9' } }, appSha, {}), /^dep 102034: VM tree t9, sent t1$/u);
  assert.match(sourcesMismatch(plan, { ...vm, stamp: { ...vm.stamp, deps: { 102034: 't0' } } }, appSha, {}), /^dep 102034: release built from tree t0, sent t1$/u);
  assert.match(sourcesMismatch(plan, { ...vm, workers: [{ name: 'app2047', cwd: '/data/app102047/mls-base/current' }] }, appSha, {}), /cwd \/data\/app102047\/mls-base\/current is not under current-102047$/u);
  assert.match(sourcesMismatch(plan, { ...vm, stamp: null }, appSha, {}), /unreadable/u);
});

test('the publish step pushes into the project tree in tree mode and keeps the profile base in the old tree', () => {
  const old = publishCommand('/mac/mls-base', '102047', {})[1];
  assert.equal(old.some((arg) => String(arg).startsWith('--remote-base')), false);
  const tree = publishCommand('/mac/mls-base', '102047', { LIMA_PROJECT_TREE: '1' })[1];
  assert.ok(tree.includes('--remote-base=/data/app102047/mls-base'));
  assert.ok(tree.includes('--deps-head'));
});

test('rt333 s2: the receipt always has the key lines and then the last 25, with the same secret filter, no line twice', () => {
  const lines = Array.from({ length: 200 }, (_, i) => `build line ${i}`);
  lines[40] = 'gitPostReceive: gate=exit (build.code!=0)';
  lines[41] = '##buildCI pass=code errors=24##';
  lines[42] = '##typeCheck project=102047 status=permissive l1.type=24 l1.blocking=0 l2.type=0 l2.blocking=0##';
  lines[43] = '[build] permissive TOLERATED 24 type errors (imports)';
  lines[44] = 'Error: first error in the middle';
  lines[150] = 'DATABASE_URL=postgres://user:segredo@host/db';
  lines[190] = 'Error: migrate failed near the end';
  lines[199] = 'last line https://u:pw@host/repo';
  const detail = failureDetail(lines.join('\n'));
  const out = detail.split('\n');
  assert.deepEqual(out.slice(0, 4), [
    'gitPostReceive: gate=exit (build.code!=0)',
    '##buildCI pass=code errors=24##',
    '##typeCheck project=102047 status=permissive l1.type=24 l1.blocking=0 l2.type=0 l2.blocking=0##',
    '[build] permissive TOLERATED 24 type errors (imports)',
  ], 'the key lines come first');
  assert.equal(out.includes('Error: first error in the middle'), false, 'only the LAST Error line is a key line');
  assert.equal(out.includes('Error: migrate failed near the end'), true, 'the last Error line, which is also inside the tail, shows once');
  assert.equal(out.filter((line) => line === 'Error: migrate failed near the end').length, 1, 'no line twice');
  assert.equal(out.length, 4 + 25 - 0 - 0 > 0 ? 29 : 0, 'four key lines and the last 25');
  assert.match(out.at(-1) ?? '', /:\/\/\*\*\*@host\/repo/u, 'credentials masked');
  assert.equal(/segredo|DATABASE_URL/u.test(detail), false, 'a secret line never gets in');
});

test('rt333 s2: the Error line before the tail is kept when it is the last one, and a log without key lines is the last 25 as before', () => {
  const lines = Array.from({ length: 100 }, (_, i) => `ordinary ${i}`);
  lines[10] = 'ERROR: the only error, far before the tail';
  const withError = failureDetail(lines.join('\n')).split('\n');
  assert.equal(withError[0], 'ERROR: the only error, far before the tail');
  assert.equal(withError.length, 26);
  const plain = failureDetail(Array.from({ length: 100 }, (_, i) => `ordinary ${i}`).join('\n')).split('\n');
  assert.equal(plain.length, 25);
  assert.equal(plain[0], 'ordinary 75');
  assert.equal(failureDetail(''), '(no build output captured)');
});

test('rt333 s2: the whole transcript, filtered, is saved next to the receipt and the path comes back; a secret never reaches the file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lima-transcript-'));
  try {
    const text = ['build start', 'gitPostReceive: gate=exit (build.code!=0)', 'cookieKey=abc', 'url https://u:pw@host/x', 'Error: boom', ''].join('\n');
    assert.equal(filterTranscript(text), ['build start', 'gitPostReceive: gate=exit (build.code!=0)', 'url ://***@host/x'.replace('url ://', 'url https://'), 'Error: boom'].join('\n').replace('https://***@host/x', 'https://***@host/x'));
    const file = saveTranscript({ LIMA_RECEIPT_DIR: dir }, 'codex-s9', text);
    assert.equal(file, join(dir, 'lima-build-codex-s9.log'));
    const saved = readFileSync(file, 'utf8');
    assert.match(saved, /gitPostReceive: gate=exit/u);
    assert.match(saved, /Error: boom/u);
    assert.equal(/cookieKey|pw@/u.test(saved), false, 'no secret and no credential in the file');
    assert.equal(saveTranscript({ LIMA_RECEIPT_DIR: dir }, 'codex-s9', ''), null, 'nothing to save');
    assert.equal(saveTranscript({ LIMA_RECEIPT_DIR: dir }, '../escape', 'x'), join(dir, 'lima-build-.._escape.log'), 'the session name cannot leave the folder');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
