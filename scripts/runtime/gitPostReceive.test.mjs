import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  clientIdForRelease,
  compileFecho,
  compileReleaseProjects,
  ensureLibsMatchPin,
  refreshServiceWorker,
  evaluateBuild,
  failureExcerpt,
  fechoCompileVerdict,
  fechoMissingMessage,
  firstTscExcerpt,
  formatErrorOutput,
  formatOkMarker,
  formatReleaseAliasFlip,
  formatReleaseAliasLines,
  gateMessage,
  parseBuildObjSummary,
  planFechoCompile,
  prepareReleaseEnv,
  releaseAliasesToFlip,
  trackedDirtyPaths, authorNote,
  restoreWorktree, shouldDeferPm2Reload, scheduleDetachedPm2Reload, pm2ConfigRel,
  reloadPm2Now, staleClusterWorkers, formatStaleWorkerLog, parsePm2Jlist,
  reportClientConfig,
  ensureTsconfigPaths,
  main,
  runMain,
} from './gitPostReceive.mjs';
import { collectReleaseStamp } from './releaseStamp.mjs';
import { ensureProjectApp } from './vmApps.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { runDownload } = require('../install/runInstallLibs.js');
const LIB_PIN = { libs: '20261021212310', monaco: '20240313204233' };
const LIB_PIN_TEXT = `${LIB_PIN.libs}:${LIB_PIN.monaco}`;

function libRoot() {
  const root = mkdtempSync(join(tmpdir(), 'rt135-pin-'));
  writeFileSync(join(root, 'package.json'), `${JSON.stringify({ name: 'x' })}\n`);
  return root;
}

function pinEnv(root, pin = LIB_PIN_TEXT) {
  return { COLLAB_LIBS_PIN: pin, COLLAB_LIBS_PIN_FILE: join(root, 'no-libs-pin') };
}

const CODE_ERR = 'code.ts(1,1): error TS2307: Cannot find module \'foo\'.';
const CODE_ERR_2 = 'code.ts(2,1): error TS2307: Cannot find module \'bar\'.';
const CODE_ERR_3 = 'code.ts(3,1): error TS2307: Cannot find module \'baz\'.';
const DECL_ERR = 'decl.ts(1,1): error TS2792: Cannot find module \'lit\'.';

function twoPassOutput({ codeErrors, declErrors, codeLines, declLines }) {
  const codeBlock = (codeLines ?? []).join('\n');
  const declBlock = (declLines ?? []).join('\n');
  return [
    '[buildCI:compile] tsc -p tsconfig.json (code)',
    codeBlock && `[buildCI:compile] WARNING: tsc (code) reported type error(s) (exit 2) — best-effort:\n${codeBlock}`,
    `[buildCI:compile] ##buildCI pass=code errors=${codeErrors}##`,
    '[buildCI:compile] tsc -p tsconfig.d.json (declarations)',
    declBlock && `[buildCI:compile] WARNING: tsc (declarations) reported type error(s) (exit 2) — best-effort:\n${declBlock}`,
    `[buildCI:compile] ##buildCI pass=declarations errors=${declErrors}##`,
  ].filter(Boolean).join('\n');
}

test('pass=code errors=0 + declarations errors=208 => build=ok with declWarn=208', () => {
  const out = twoPassOutput({
    codeErrors: 0,
    declErrors: 208,
    declLines: [DECL_ERR],
  });
  const verdict = evaluateBuild(0, out);
  assert.equal(verdict.ok, true);
  assert.equal(verdict.gate, 'pass=code');
  assert.equal(verdict.declWarn, 208);
  const marker = formatOkMarker('mls-102047', '20260902120000', verdict.declWarn);
  assert.equal(marker, '##gitBackend build=ok release=20260902120000 project=mls-102047## declWarn=208');
  assert.match(gateMessage(verdict), /gate=pass=code/);
  // Neighbour: publishGit.mjs MARKER_OK (do not touch that file).
  const MARKER_OK = /##gitBackend build=ok release=(\d{14}) project=mls-\d+##/;
  assert.equal(MARKER_OK.test(marker), true);
  assert.equal(MARKER_OK.exec(marker)[1], '20260902120000');
});

test('pass=code errors=3 => build=error and excerpt is from the code pass', () => {
  const out = twoPassOutput({
    codeErrors: 3,
    declErrors: 208,
    codeLines: [CODE_ERR, CODE_ERR_2, CODE_ERR_3],
    declLines: [DECL_ERR],
  });
  const verdict = evaluateBuild(0, out);
  assert.equal(verdict.ok, false);
  assert.equal(verdict.gate, 'pass=code');
  const printed = formatErrorOutput('mls-102047', verdict);
  assert.match(printed, /##gitBackend build=error project=mls-102047##/);
  assert.match(printed, /error TS2307: Cannot find module 'foo'/);
  assert.doesNotMatch(printed, /error TS2792/);
  assert.doesNotMatch(printed, /Cannot find module 'lit'/);
  const excerpt = firstTscExcerpt(verdict.excerptText);
  assert.match(excerpt, /error TS2307/);
  assert.doesNotMatch(excerpt, /error TS2792/);
});

test('build.code !== 0 => build=error independent of pass markers', () => {
  const out = twoPassOutput({ codeErrors: 0, declErrors: 0 });
  const verdict = evaluateBuild(1, out);
  assert.equal(verdict.ok, false);
  assert.equal(verdict.gate, 'exit');
  const printed = formatErrorOutput('mls-102047', verdict);
  assert.match(printed, /gate=exit \(build\.code!=0\)/);
  assert.match(printed, /##gitBackend build=error project=mls-102047##/);
});

test('output without pass marker falls back to scanning everything and says so', () => {
  const out = [
    '[buildCI:compile] WARNING: tsc (declarations) reported type error(s)',
    DECL_ERR,
  ].join('\n');
  const verdict = evaluateBuild(0, out);
  assert.equal(verdict.ok, false);
  assert.equal(verdict.gate, 'fallback');
  const printed = formatErrorOutput('mls-102047', verdict);
  assert.match(printed, /gate=fallback \(no ##buildCI pass=code## marker\)/);
  assert.match(printed, /##gitBackend build=error project=mls-102047##/);
  assert.match(printed, /error TS2792/);
});

test('fallback with no tsc errors at all is build=ok', () => {
  const verdict = evaluateBuild(0, '[buildProjectsObj] summary: built [102047]');
  assert.equal(verdict.ok, true);
  assert.equal(verdict.gate, 'fallback');
  assert.match(gateMessage(verdict), /gate=fallback/);
});

test('typeCheck marker + type errors + permissive is build=ok even if pass=code counted them', () => {
  const marker = '##typeCheck project=102025 status=permissive l1.type=0 l1.blocking=0 l2.type=1 l2.blocking=0##';
  const out = [
    twoPassOutput({
      codeErrors: 1,
      declErrors: 0,
      codeLines: ['mls-102025/l2/x.ts(1,1): error TS2345: \'"LoadMonaco"\' is not assignable to \'TypeEvent\'.'],
    }),
    marker,
  ].join('\n');
  const verdict = evaluateBuild(0, out);
  assert.equal(verdict.ok, true);
  assert.equal(verdict.gate, 'typeCheck');
  assert.equal(verdict.typeWarn, 1);
  assert.match(gateMessage(verdict), /gate=typeCheck status=permissive/);
});

test('typeCheck marker + strict + type errors is build=error', () => {
  const marker = '##typeCheck project=102025 status=strict l1.type=0 l1.blocking=0 l2.type=1 l2.blocking=0##';
  const verdict = evaluateBuild(0, marker);
  assert.equal(verdict.ok, false);
  assert.equal(verdict.gate, 'typeCheck');
  const printed = formatErrorOutput('mls-102025', verdict);
  assert.match(printed, /##gitBackend build=error project=mls-102025##/);
});

// rt34 (Wagner, 30/09/2026): a broken import no longer blocks in permissive.
test('typeCheck marker + broken import is build=ok when permissive', () => {
  const marker = '##typeCheck project=102025 status=permissive l1.type=0 l1.blocking=0 l2.type=0 l2.blocking=1 emit=0 fatal=0##';
  const verdict = evaluateBuild(0, marker);
  assert.equal(verdict.ok, true);
  assert.equal(verdict.gate, 'typeCheck');
  assert.equal(verdict.typeCheckStatus, 'permissive');
});

test('what permissive tolerated reaches the pusher, with the categories', () => {
  const out = [
    '[buildProjectsObj] typeCheck mls-102047 status=permissive (absent→permissive) l1: type=0 blocking=14 | l2: type=0 blocking=0',
    '[buildProjectsObj] typeCheck: mls-102047 permissive TOLERATED 14 blocking tsc error(s) (syntax=0 import=14); the release is published with this code and the module may fail to load at runtime',
    '##typeCheck project=102047 status=permissive l1.type=0 l1.blocking=14 l2.type=0 l2.blocking=0 emit=0 fatal=0##',
  ].join('\n');
  const verdict = evaluateBuild(0, out);
  assert.equal(verdict.ok, true);
  assert.equal(verdict.tolerated.length, 1);
  assert.match(verdict.tolerated[0], /TOLERATED 14 blocking tsc error\(s\) \(syntax=0 import=14\)/u);
  // A clean release says nothing extra.
  assert.deepEqual(
    evaluateBuild(0, '##typeCheck project=102047 status=permissive l1.type=0 l1.blocking=0 l2.type=0 l2.blocking=0 emit=0 fatal=0##').tolerated,
    [],
  );
});

test('typeCheck marker + emit failure is build=error even when permissive', () => {
  const marker = '##typeCheck project=102025 status=permissive l1.type=0 l1.blocking=0 l2.type=0 l2.blocking=1 emit=1 fatal=0##';
  const verdict = evaluateBuild(0, marker);
  assert.equal(verdict.ok, false);
  assert.equal(verdict.gate, 'typeCheck');
  assert.deepEqual(verdict.blocked, ['102025']);
  const printed = formatErrorOutput('mls-102025', verdict);
  assert.match(printed, /gate=typeCheck blocked projects=102025/);
  assert.doesNotMatch(printed, /status=permissive/);
  assert.match(printed, /##gitBackend build=error project=mls-102025##/);
});

test('typeCheck blocking names every blocked project, never status=permissive', () => {
  const out = [
    '##typeCheck project=102056 status=permissive l1.type=0 l1.blocking=1 l2.type=0 l2.blocking=0 emit=1 fatal=0##',
    '##typeCheck project=102025 status=permissive l1.type=0 l1.blocking=0 l2.type=0 l2.blocking=0 emit=0 fatal=1##',
  ].join('\n');
  const verdict = evaluateBuild(0, out);
  assert.equal(verdict.ok, false);
  assert.deepEqual(verdict.blocked, ['102056', '102025']);
  assert.match(gateMessage(verdict), /blocked projects=102056,102025/);
  assert.doesNotMatch(gateMessage(verdict), /status=permissive/);
});

test('T6: ensureTsconfigPaths roda de novo depois do laço de deps, não só antes', () => {
  const src = readFileSync(join(HERE, 'gitPostReceive.mjs'), 'utf8');
  const report = src.indexOf('reportClientConfig(root, id)');
  const first = src.indexOf('ensureTsconfigPaths(root);', report);
  const call = src.indexOf('await compileReleaseProjects(root, id, deps)');
  assert.ok(first > report && call > first, 'first ensureTsconfigPaths stays in main before the compile');
  const fn = src.slice(
    src.indexOf('export async function compileReleaseProjects'),
    src.indexOf('async function main'),
  );
  const loop = fn.indexOf('for (const depId of deps)');
  const second = fn.indexOf('ensureTsconfigPaths(root);');
  const build = fn.indexOf('const build = await run(');
  assert.ok(loop >= 0 && second > loop, 'second ensureTsconfigPaths must run after the deps loop');
  assert.ok(build > second, 'project typeCheck/build must run after the second rewrite');
});

test('ensureTsconfigPaths gera tsconfig.vm.json e não suja o versionado (T1 T5)', () => {
  const src = readFileSync(join(HERE, 'gitPostReceive.mjs'), 'utf8');
  assert.match(
    src,
    /reportClientConfig\(root, id\);\s*ensureTsconfigPaths\(root\);/,
    'paths sync runs in main() after clientConfig and before the compile loop',
  );
  assert.doesNotMatch(src, /addMissingTsconfigPaths\(/);
  assert.match(src, /writeVmTsconfig/);
  assert.match(
    readFileSync(join(HERE, '..', '..', '.gitignore'), 'utf8'),
    /^tsconfig\.vm\.json$/m,
  );

  const root = mkdtempSync(join(tmpdir(), 'hook-paths-'));
  const git = (args, extra = {}) => {
    const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', ...extra });
    return { code: result.status ?? 1, out: `${result.stdout ?? ''}${result.stderr ?? ''}`.trim() };
  };
  try {
    const versioned = `{
    "compilerOptions": {
        "paths": {
            "/_102039_/*": ["./mls-102039/*"]
        }
    }
}
`;
    writeFileSync(join(root, 'tsconfig.json'), versioned);
    writeFileSync(join(root, '.gitignore'), 'tsconfig.vm.json\nmls-*\n');
    mkdirSync(join(root, 'mls-102056', 'l5'), { recursive: true });
    writeFileSync(join(root, 'mls-102056', 'l5', 'config.json'), '{}\n');
    git(['init', '-q']);
    git(['add', 'tsconfig.json', '.gitignore']);
    const committed = spawnSync(
      'git',
      ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init'],
      { encoding: 'utf8' },
    );
    assert.equal(committed.status, 0, `${committed.stdout ?? ''}${committed.stderr ?? ''}`);

    const lines = [];
    assert.deepEqual(ensureTsconfigPaths(root, (text) => lines.push(text)), ['102056']);
    assert.match(lines.join(''), /tsconfig\.vm\.json/);
    assert.match(lines.join(''), /setup mapping, not an agent error/);
    assert.equal(readFileSync(join(root, 'tsconfig.json'), 'utf8'), versioned);
    assert.match(readFileSync(join(root, 'tsconfig.vm.json'), 'utf8'), /"\/_102056_\/\*"/);
    assert.equal(git(['status', '--short']).out, '');
    assert.equal(git(['ls-files', 'tsconfig.vm.json']).out, '');
    assert.equal(existsSync(join(root, 'tsconfig.vm.json')), true);
    assert.deepEqual(ensureTsconfigPaths(root, (text) => lines.push(text)), []);
    assert.equal(git(['status', '--short']).out, '');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('up-to-date obj (no pass=code dump) still gates from the typeCheck marker', () => {
  const marker = '##typeCheck project=102025 status=permissive l1.type=0 l1.blocking=0 l2.type=1 l2.blocking=0##';
  const out = `[buildProjectsObj] summary: built [-] | up-to-date [102025] | failed [-]\n${marker}`;
  const verdict = evaluateBuild(0, out);
  assert.equal(verdict.ok, true);
  assert.equal(verdict.typeWarn, 1);
});

test('declWarn=0 keeps the exact gb3 ok marker', () => {
  assert.equal(
    formatOkMarker('mls-102047', '20260902120000', 0),
    '##gitBackend build=ok release=20260902120000 project=mls-102047##',
  );
});

test('trackedDirtyPaths: only tracked changes block the next push (D-A2)', () => {
  const porcelain = [
    ' M l5/config.json',
    '?? l5/novo.json',
    'R  antigo.ts -> novo.ts',
    'M  l2/project.ts',
    '',
  ].join('\n');
  assert.deepEqual(trackedDirtyPaths(porcelain), ['l5/config.json', 'novo.ts', 'l2/project.ts']);
  assert.deepEqual(trackedDirtyPaths(''), []);
  assert.deepEqual(trackedDirtyPaths('?? só/untracked'), []);
});

// ── gb15: numa VM com N projetos, quem manda é o projeto EMPURRADO ──────────
function withVm(fn) {
  const root = mkdtempSync(join(tmpdir(), 'hook-vm-'));
  const writeConfig = (path, client) => {
    mkdirSync(join(root, ...path.slice(0, -1)), { recursive: true });
    writeFileSync(
      join(root, ...path),
      JSON.stringify({ projects: { '102033': { type: 'master frontend' }, [client]: { type: 'client' } } }),
    );
  };
  try {
    return fn(root, writeConfig);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('o cliente da release é o projeto empurrado, não o config.json do root', () => {
  withVm((root, writeConfig) => {
    writeConfig(['config.json'], '102043');           // root: do último publish
    writeConfig(['mls-102047', 'l5', 'config.json'], '102047');
    assert.deepEqual(clientIdForRelease(root, '102047'), { clientId: '102047', ownClient: true });
  });
});

test('push de plataforma (sem l5/config próprio) cai no cliente do root', () => {
  withVm((root, writeConfig) => {
    writeConfig(['config.json'], '102043');
    assert.deepEqual(clientIdForRelease(root, '102020'), { clientId: '102043', ownClient: false });
  });
});

test('l5/config.json que declara OUTRO cliente não sequestra a release', () => {
  withVm((root, writeConfig) => {
    writeConfig(['config.json'], '102043');
    // o l5 do 102047 aponta 102043 como client (config copiado) — não vale como "sou eu"
    writeConfig(['mls-102047', 'l5', 'config.json'], '102043');
    assert.deepEqual(clientIdForRelease(root, '102047'), { clientId: '102043', ownClient: false });
  });
});

// ── push de biblioteca vira current-<id>; biblioteca compartilhada vira todos ──

test('T1: push de biblioteca preenche COLLAB_RELEASE_ALIAS do cliente afetado', () => {
  withVm((root, writeConfig) => {
    writeConfig(['config.json'], '102056');
    const { clientId, ownClient } = clientIdForRelease(root, '102025');
    assert.equal(ownClient, false);
    assert.equal(clientId, '102056');
    const { releaseEnv, aliases } = prepareReleaseEnv({
      root, clientId, ownClient, env: {},
    });
    assert.deepEqual(aliases, ['current-102056']);
    assert.equal(releaseEnv.COLLAB_RELEASE_ALIAS, 'current-102056');
    assert.equal(releaseEnv.CBE_BUILD_OBJS, 'false');
    assert.match(
      formatReleaseAliasLines(aliases).join('\n'),
      /gitPostReceive: app app2056 \(porta 2056\) → current-102056/,
    );
  });
});

test('T2: push do próprio app vira só o alias dele, mesmo com vizinho em pm2.apps.d/', () => {
  withVm((root, writeConfig) => {
    writeConfig(['config.json'], '102043');
    writeConfig(['mls-102047', 'l5', 'config.json'], '102047');
    ensureProjectApp({ root, projectId: '102043', remoteBase: root });
    ensureProjectApp({ root, projectId: '102047', remoteBase: root });
    const { clientId, ownClient } = clientIdForRelease(root, '102047');
    assert.deepEqual({ clientId, ownClient }, { clientId: '102047', ownClient: true });
    const { releaseEnv, aliases } = prepareReleaseEnv({
      root, clientId, ownClient, env: {},
    });
    assert.deepEqual(aliases, ['current-102047']);
    assert.equal(releaseEnv.COLLAB_RELEASE_ALIAS, 'current-102047');
    assert.equal(aliases.includes('current-102043'), false);
  });
});

test('T4: biblioteca compartilhada vira o alias de TODOS os clientes em pm2.apps.d/', () => {
  withVm((root, writeConfig) => {
    writeConfig(['config.json'], '102056');
    ensureProjectApp({ root, projectId: '102043', remoteBase: root });
    ensureProjectApp({ root, projectId: '102056', remoteBase: root });
    const { clientId, ownClient } = clientIdForRelease(root, '102034');
    assert.equal(ownClient, false);
    assert.equal(clientId, '102056');
    // não só o clientId do root/config.json — os dois apps da VM.
    const aliases = releaseAliasesToFlip({ root, clientId, ownClient });
    assert.deepEqual(aliases, ['current-102043', 'current-102056']);
    const { releaseEnv } = prepareReleaseEnv({ root, clientId, ownClient, env: {} });
    assert.equal(releaseEnv.COLLAB_RELEASE_ALIAS, 'current-102043,current-102056');
    assert.equal(
      formatReleaseAliasFlip(aliases, '20260910135009'),
      'gitPostReceive: current-102043, current-102056 → releases/20260910135009',
    );
  });
});

test('árvore por projeto: prepareReleaseEnv não cria current-<id>', () => {
  withVm((root, writeConfig) => {
    writeConfig(['config.json'], '102047');
    writeConfig(['mls-102047', 'l5', 'config.json'], '102047');
    const projectRoot = join(root, 'app102047', 'mls-base');
    mkdirSync(projectRoot, { recursive: true });
    writeConfig(['app102047', 'mls-base', 'config.json'], '102047');
    const { clientId, ownClient } = clientIdForRelease(projectRoot, '102047');
    const { releaseEnv, aliases } = prepareReleaseEnv({
      root: projectRoot, clientId, ownClient, env: {},
    });
    assert.deepEqual(aliases, []);
    assert.equal(releaseEnv.COLLAB_RELEASE_ALIAS, undefined);
  });
});

test('gitPostReceive.sh lê COLLAB_MLS_BASE e MLS_BASE_DIR, padrão /data/mls-base', () => {
  const sh = readFileSync(join(HERE, 'gitPostReceive.sh'), 'utf8');
  assert.match(sh, /MLS_BASE="\$\{COLLAB_MLS_BASE:-\$\{MLS_BASE_DIR:-\/data\/mls-base\}\}"/);
});

function gitRepo(dir, args) {
  return spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
}

test('restoreWorktree devolve l5/config.json recomposto para o HEAD (gb85)', () => {
  const root = mkdtempSync(join(tmpdir(), 'gb85-restore-'));
  const repo = join(root, 'mls-102052');
  try {
    mkdirSync(join(repo, 'l5'), { recursive: true });
    writeFileSync(join(repo, 'l5', 'config.json'), '{"ok":1}\n');
    gitRepo(repo, ['init', '-q', '-b', 'main']);
    gitRepo(repo, ['config', 'user.email', 't@t']);
    gitRepo(repo, ['config', 'user.name', 't']);
    gitRepo(repo, ['config', 'commit.gpgsign', 'false']);
    gitRepo(repo, ['add', '-A']);
    const committed = gitRepo(repo, ['commit', '-q', '-m', 'init']);
    assert.equal(committed.status, 0, `${committed.stdout ?? ''}${committed.stderr ?? ''}`);
    writeFileSync(join(repo, 'l5', 'config.json'), '{"dirty":1}\n');
    assert.match(gitRepo(repo, ['status', '--porcelain']).stdout, /l5\/config\.json/);
    restoreWorktree(root, 'mls-102052');
    assert.equal(readFileSync(join(repo, 'l5', 'config.json'), 'utf8'), '{"ok":1}\n');
    assert.equal(gitRepo(repo, ['status', '--porcelain']).stdout.trim(), '');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('shouldDeferPm2Reload: CGI env defers without COLLAB_GIT_HTTP; ssh does not', () => {
  assert.equal(shouldDeferPm2Reload({ GIT_PROJECT_ROOT: '/data/mls-base', REQUEST_METHOD: 'POST' }), true);
  assert.equal(shouldDeferPm2Reload({}), false);
  assert.equal(shouldDeferPm2Reload({ COLLAB_PUSH_ACTOR_EMAIL: 'a@b' }), false);
  assert.equal(shouldDeferPm2Reload({ GIT_PROJECT_ROOT: '/data/mls-base' }), false);
  assert.equal(shouldDeferPm2Reload({ REQUEST_METHOD: 'POST' }), false);
  assert.equal(shouldDeferPm2Reload({ COLLAB_GIT_HTTP: '1' }), true);
});

test('scheduleDetachedPm2Reload dispara o mesmo script --reload-pm2 (detached) e não espera o pm2', () => {
  const root = mkdtempSync(join(tmpdir(), 'gb85-sched-'));
  try {
    writeFileSync(join(root, 'pm2.config.js'), 'module.exports = [];\n');
    const calls = [];
    const spawnFn = (cmd, args, opts) => {
      calls.push({ cmd, args, opts });
      return { unref() {}, pid: 4242 };
    };
    const planned = scheduleDetachedPm2Reload(root, { spawnFn, delaySec: 2, appName: 'app2043' });
    assert.equal(planned.pm2Config, 'pm2.config.js');
    assert.equal(planned.delaySec, 2);
    assert.equal(planned.appName, 'app2043');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].cmd, process.execPath);
    assert.equal(calls[0].opts.detached, true);
    assert.equal(calls[0].opts.stdio[0], 'ignore');
    assert.ok(calls[0].args.includes('--reload-pm2'));
    assert.ok(calls[0].args.includes('--app'));
    assert.ok(calls[0].args.includes('app2043'));
    assert.ok(calls[0].args.includes(root));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function worker(appName, pmId, { uptime, restart }) {
  return { name: appName, pm_id: pmId, pm2_env: { pm_uptime: uptime, restart_time: restart } };
}

test('parsePm2Jlist ignora ruído e devolve o array', () => {
  assert.deepEqual(parsePm2Jlist(''), []);
  assert.deepEqual(parsePm2Jlist('not json'), []);
  const listed = parsePm2Jlist('noise\n[{"name":"app2043","pm_id":0}]\n');
  assert.equal(listed.length, 1);
  assert.equal(listed[0].name, 'app2043');
});

test('staleClusterWorkers: dois novos silenciam; um velho é nomeado', () => {
  const appName = 'app2043';
  const before = { 0: 1, 1: 1 };
  const fresh = [
    worker(appName, 0, { uptime: 5000, restart: 2 }),
    worker(appName, 1, { uptime: 5100, restart: 2 }),
  ];
  assert.deepEqual(staleClusterWorkers(fresh, { appName, reloadStartedAt: 1000, restartTimeBefore: before }), []);
  const mixed = [
    worker(appName, 0, { uptime: 5000, restart: 2 }),
    worker(appName, 1, { uptime: 100, restart: 1 }),
  ];
  const stale = staleClusterWorkers(mixed, { appName, reloadStartedAt: 1000, restartTimeBefore: before });
  assert.equal(stale.length, 1);
  assert.equal(stale[0].pm_id, 1);
  assert.equal(formatStaleWorkerLog(appName, 1), 'app2043 worker 1 still on the previous release');
});

test('detector: dois workers novos ⇒ silêncio; um velho ⇒ log + retry uma vez', async () => {
  const root = mkdtempSync(join(tmpdir(), 'gb94-detect-'));
  try {
    writeFileSync(join(root, 'pm2.config.js'), 'module.exports = [];\n');
    const appName = 'app2043';
    const before = [
      worker(appName, 0, { uptime: 100, restart: 1 }),
      worker(appName, 1, { uptime: 100, restart: 1 }),
    ];
    const fresh = [
      worker(appName, 0, { uptime: 5000, restart: 2 }),
      worker(appName, 1, { uptime: 5100, restart: 2 }),
    ];
    const mixed = [
      worker(appName, 0, { uptime: 5000, restart: 2 }),
      worker(appName, 1, { uptime: 100, restart: 1 }),
    ];
    const afterRetry = [
      worker(appName, 0, { uptime: 6000, restart: 3 }),
      worker(appName, 1, { uptime: 6100, restart: 2 }),
    ];

    const silentLogs = [];
    const silentRuns = [];
    const silentLists = [before, fresh];
    let silentI = 0;
    await reloadPm2Now(root, {
      appName,
      now: () => 1000,
      write: (text) => silentLogs.push(text),
      run: async (cmd, args) => {
        silentRuns.push({ cmd, args });
        return { code: 0, out: '' };
      },
      jlistFn: async () => silentLists[Math.min(silentI++, silentLists.length - 1)],
    });
    assert.equal(silentLogs.some((line) => line.includes('still on the previous release')), false);
    assert.equal(silentRuns.filter((call) => call.args.includes('startOrReload')).length, 1);

    const staleLogs = [];
    const staleRuns = [];
    const staleLists = [before, mixed, afterRetry];
    let staleI = 0;
    await reloadPm2Now(root, {
      appName,
      now: () => 1000,
      write: (text) => staleLogs.push(text),
      run: async (cmd, args) => {
        staleRuns.push({ cmd, args });
        return { code: 0, out: '' };
      },
      jlistFn: async () => staleLists[Math.min(staleI++, staleLists.length - 1)],
    });
    assert.ok(staleLogs.some((line) => line.includes('app2043 worker 1 still on the previous release')));
    assert.ok(staleLogs.some((line) => line.includes('retry pm2 reload (uneven workers)')));
    assert.equal(staleRuns.filter((call) => call.args.includes('startOrReload')).length, 2);
    assert.equal(staleLogs.filter((line) => line.includes('still on the previous release')).length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('leitura padrão usa o helper passivo e falha fechada', async () => {
  const root = mkdtempSync(join(tmpdir(), 'gb94-passive-'));
  const lib = mkdtempSync(join(tmpdir(), 'gb94-lib-'));
  const bin = mkdtempSync(join(tmpdir(), 'gb94-bin-'));
  const trace = join(root, 'trace.txt');
  try {
    writeFileSync(join(root, 'pm2.config.js'), 'module.exports = [];\n');
    writeFileSync(join(bin, 'pm2'), '#!/bin/sh\necho executed >> "$TRACE"\nexit 99\n');
    chmodSync(join(bin, 'pm2'), 0o755);
    writeFileSync(join(lib, 'pm2-readonly.mjs'), `#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
appendFileSync(process.env.TRACE, process.argv.slice(2).join(' ') + '\\n');
if (process.env.FAIL === '1') {
  process.stderr.write('unavailable\\n');
  process.exit(3);
}
process.stdout.write(process.env.PAYLOAD + '\\n');
`);
    const env = {
      PATH: bin,
      TRACE: trace,
      PM2_HOME: join(root, '.pm2'),
      COLLAB_LIB_DIR: lib,
      COLLAB_PM2_BIN: join(bin, 'pm2'),
      FAIL: '1',
      PAYLOAD: '[]',
    };
    const logs = [];
    const runs = [];
    await reloadPm2Now(root, {
      appName: 'app2043',
      now: () => 1000,
      env,
      write: (text) => logs.push(text),
      run: async (cmd, args) => {
        runs.push({ cmd, args });
        return { code: 0, out: '' };
      },
    });
    const traced = readFileSync(trace, 'utf8');
    assert.match(traced, /list /);
    assert.equal(traced.includes('executed'), false);
    assert.ok(logs.some((line) => line.includes('pm2 list unavailable')));
    assert.ok(logs.some((line) => line.includes('worker check failed')));
    assert.equal(logs.some((line) => line.includes('still on the previous release')), false);
    assert.equal(runs.filter((call) => call.args.includes('startOrReload')).length, 1);

    writeFileSync(trace, '');
    env.FAIL = '0';
    env.PAYLOAD = JSON.stringify([
      { name: 'app2043', pm_id: 0, pm2_env: { pm_uptime: 100, restart_time: 1, exec_mode: 'cluster_mode' } },
      { name: 'app2043', pm_id: 1, pm2_env: { pm_uptime: 100, restart_time: 1, exec_mode: 'cluster_mode' } },
    ]);
    const okLogs = [];
    let calls = 0;
    await reloadPm2Now(root, {
      appName: 'app2043',
      now: () => 1000,
      env,
      write: (text) => okLogs.push(text),
      run: async () => {
        calls += 1;
        if (calls === 1) {
          env.PAYLOAD = JSON.stringify([
            { name: 'app2043', pm_id: 0, pm2_env: { pm_uptime: 5000, restart_time: 2, exec_mode: 'cluster_mode' } },
            { name: 'app2043', pm_id: 1, pm2_env: { pm_uptime: 100, restart_time: 1, exec_mode: 'cluster_mode' } },
          ]);
        }
        return { code: 0, out: '' };
      },
    });
    assert.ok(okLogs.some((line) => line.includes('app2043 worker 1 still on the previous release')));
    assert.equal(readFileSync(trace, 'utf8').includes('jlist'), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(lib, { recursive: true, force: true });
    rmSync(bin, { recursive: true, force: true });
  }
});

test('o hook não lê workers por pm2 jlist', () => {
  const src = readFileSync(join(HERE, 'gitPostReceive.mjs'), 'utf8');
  assert.equal(src.includes("['jlist']"), false);
  assert.match(src, /pm2-readonly\.mjs/);
});

test('o hook sempre passa --skip-pm2 e só recarrega depois do restoreWorktree', () => {
  const src = readFileSync(join(HERE, 'gitPostReceive.mjs'), 'utf8');
  assert.match(src, /releaseArgs\.push\('--skip-pm2'\)/);
  const restoreCall = src.indexOf('restoreWorktree(root, projectName);');
  const markerCall = src.indexOf('${formatOkMarker(projectName, ts, verdict.declWarn)}');
  const reloadCall = src.indexOf('shouldDeferPm2Reload(process.env)');
  assert.ok(restoreCall > 0 && markerCall > restoreCall, 'marker after restore');
  assert.ok(reloadCall > markerCall, 'pm2 after marker');
  assert.equal(pm2ConfigRel(tmpdir()), 'servers/pm2.config.js');
});

test('o hook compila o fecho incremental depois do gate e antes da release', () => {
  const src = readFileSync(join(HERE, 'gitPostReceive.mjs'), 'utf8');
  const fn = src.slice(
    src.indexOf('export async function compileReleaseProjects'),
    src.indexOf('async function main'),
  );
  const gate = fn.indexOf("['scripts/runtime/buildProjectsObj.mjs', '--only', id, '--force']");
  const fecho = fn.indexOf('compileFecho(root, clientId,');
  const call = src.indexOf('await compileReleaseProjects(root, id, deps)');
  const release = src.indexOf("releaseArgs = ['scripts/runtime/addNewVersion.mjs']");
  assert.ok(gate > 0 && fecho > gate, 'fecho after pushed-project --force gate');
  assert.ok(release > call, 'release after fecho compile');
  assert.match(src, /CBE_BUILD_OBJS: 'false'/);
});

test('fecho é lido do l5/config.json do cliente e compilado sem --force', async () => {
  const root = mkdtempSync(join(tmpdir(), 'gb92-fecho-'));
  try {
    mkdirSync(join(root, 'mls-900001', 'l5'), { recursive: true });
    mkdirSync(join(root, 'mls-900002'), { recursive: true });
    writeFileSync(
      join(root, 'mls-900001', 'l5', 'config.json'),
      JSON.stringify({
        projects: {
          900001: { type: 'client' },
          900002: { type: 'master frontend' },
          900003: { type: 'lib' },
        },
      }),
    );
    const plan = planFechoCompile(root, '900001');
    assert.deepEqual(plan.ids, ['900001', '900002', '900003']);
    assert.deepEqual(plan.present, ['900001', '900002']);
    assert.deepEqual(plan.missing, ['900003']);
    assert.deepEqual(plan.args, ['scripts/runtime/buildProjectsObj.mjs', '--only', '900001,900002']);
    assert.equal(plan.args.includes('--force'), false);

    const calls = [];
    const notes = [];
    const run = async (cmd, args, opts) => {
      calls.push({ cmd, args, opts });
      return { code: 0, out: '[buildProjectsObj] summary: built [-] | up-to-date [900001, 900002] | failed [-]' };
    };
    const result = await compileFecho(root, '900001', { run, write: (text) => notes.push(text) });
    assert.equal(result.ok, true);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].args, plan.args);
    assert.equal(calls[0].opts.env.BUILDCI_OFFLINE, '1');
    assert.equal(calls[0].args.includes('--force'), false);
    assert.ok(notes.some((line) => line.includes(fechoMissingMessage('900003'))));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('falha de um projeto do fecho aborta nomeando-o', () => {
  const out = [
    '[buildProjectsObj] mls-900002 FAILED (previous obj stays): boom',
    '[buildProjectsObj] summary: built [900001] | up-to-date [-] | failed [900002]',
  ].join('\n');
  const result = fechoCompileVerdict(0, out);
  assert.equal(result.ok, false);
  assert.equal(result.project, 'mls-900002');
  const printed = formatErrorOutput(result.project, result.verdict);
  assert.match(printed, /##gitBackend build=error project=mls-900002##/);
});

test('projeto do fecho ausente na VM só registra, não entra no --only', async () => {
  const root = mkdtempSync(join(tmpdir(), 'gb92-fecho-miss-'));
  try {
    mkdirSync(join(root, 'mls-900001', 'l5'), { recursive: true });
    writeFileSync(
      join(root, 'mls-900001', 'l5', 'config.json'),
      JSON.stringify({ projects: { 900001: { type: 'client' }, 900002: { type: 'lib' } } }),
    );
    const plan = planFechoCompile(root, '900001');
    assert.deepEqual(plan.missing, ['900002']);
    assert.deepEqual(plan.present, ['900001']);
    assert.equal(plan.args[2], '900001');
    const notes = [];
    const run = async () => ({ code: 0, out: '[buildProjectsObj] summary: built [-] | up-to-date [900001] | failed [-]' });
    await compileFecho(root, '900001', { run, write: (text) => notes.push(text) });
    assert.ok(notes.some((line) => line.includes(fechoMissingMessage('900002'))));
    assert.equal(fechoMissingMessage('900002'), 'gitPostReceive: mls-900002 does not exist on the VM — ignored');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('parseBuildObjSummary lê built / up-to-date / failed', () => {
  const parsed = parseBuildObjSummary('[buildProjectsObj] summary: built [900001] | up-to-date [900002] | failed [-]');
  assert.deepEqual(parsed, { built: ['900001'], skipped: ['900002'], failed: [] });
});

test('authorNote anota divergência entre quem empurrou e quem assinou o commit', () => {
  // Igual (inclusive caixa diferente) ⇒ nada a dizer; a nota existe para o caso raro.
  assert.equal(authorNote('w@collab.codes', 'w@collab.codes'), '');
  assert.equal(authorNote('W@Collab.Codes', 'w@collab.codes  '), '');
  // Divergente ⇒ anota, NÃO recusa: duas identidades git é o caso normal de quem trabalha em
  // máquinas diferentes, e recusar o push por isso trocaria auditoria por bloqueio (gb50, alpha).
  assert.match(authorNote('w@collab.codes', 'outro@x.com'), /identidades divergentes/u);
  assert.match(authorNote('w@collab.codes', ''), /autor do commit desconhecido/u);
  // Sem a variável do /git/ (push por ssh na lima) não há nada para comparar.
  assert.equal(authorNote('', 'qualquer@x.com'), '');
});

test('reportClientConfig avisa, grava jsonl e NÃO lança — release segue', () => {
  const root = mkdtempSync(join(tmpdir(), 'client-config-hook-'));
  try {
    mkdirSync(join(root, 'mls-102039', 'l5'), { recursive: true });
    writeFileSync(join(root, 'mls-102039', 'l5', 'config.json'), '{}\n');
    const lines = [];
    const result = reportClientConfig(root, '102039', {
      write: (text) => lines.push(text),
      now: () => '2026-09-06T00:00:00.000Z',
    });
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((row) => row.includes('shellTemplates.spa is required')));
    const printed = lines.join('');
    assert.match(printed, /WARN \(does not block\)/);
    assert.match(printed, /##clientConfig warn n=\d+##/);
    const log = readFileSync(join(root, 'logs', 'git-push.jsonl'), 'utf8');
    const row = JSON.parse(log.trim());
    assert.equal(row.endpoint, 'clientConfig');
    assert.equal(row.ok, false);
    assert.equal(row.projectId, '102039');
    assert.ok(row.errors.includes('shellTemplates.spa is required'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('hook chama reportClientConfig no build do cliente, não no skip-build', () => {
  const src = readFileSync(join(HERE, 'gitPostReceive.mjs'), 'utf8');
  const skip = src.indexOf('if (skipBuild)');
  const report = src.indexOf('reportClientConfig(root, id)');
  const compile = src.indexOf('await compileReleaseProjects(root, id, deps)');
  assert.ok(skip > 0 && report > skip, 'validate after skip-build return');
  assert.ok(compile > report, 'validate before compile — warning even if build is red');
  assert.match(src, /does not block/);
  assert.doesNotMatch(src, /process\.exit\([^)]*result/);
});

test('sem PM2_HOME no ambiente, a leitura usa $HOME/.pm2 como o próprio pm2', async () => {
  const root = mkdtempSync(join(tmpdir(), 'gb94-home-'));
  const lib = mkdtempSync(join(tmpdir(), 'gb94-lib-'));
  const bin = mkdtempSync(join(tmpdir(), 'gb94-bin-'));
  const trace = join(root, 'trace.txt');
  try {
    writeFileSync(join(root, 'pm2.config.js'), 'module.exports = [];\n');
    writeFileSync(join(bin, 'pm2'), '#!/bin/sh\nexit 99\n');
    chmodSync(join(bin, 'pm2'), 0o755);
    writeFileSync(join(lib, 'pm2-readonly.mjs'), `#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
appendFileSync(process.env.TRACE, 'home=' + process.env.PM2_HOME + '\\n');
process.stdout.write('[]\\n');
`);
    const logs = [];
    await reloadPm2Now(root, {
      appName: 'app2043',
      now: () => 1000,
      env: { PATH: bin, TRACE: trace, HOME: root, COLLAB_LIB_DIR: lib, COLLAB_PM2_BIN: join(bin, 'pm2') },
      write: (text) => logs.push(text),
      run: async () => ({ code: 0, out: '' }),
    });
    assert.match(readFileSync(trace, 'utf8'), new RegExp(`home=${join(root, '.pm2').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    assert.equal(logs.some((line) => line.includes('PM2_HOME is not set')), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(lib, { recursive: true, force: true });
    rmSync(bin, { recursive: true, force: true });
  }
});

test('carimbo igual ao pin não baixa a lib', async () => {
  const root = libRoot();
  try {
    mkdirSync(join(root, 'types'), { recursive: true });
    writeFileSync(join(root, 'types', '.libs-pin'), `${LIB_PIN.libs}:${LIB_PIN.monaco}\n`);
    let calls = 0;
    const result = await ensureLibsMatchPin(root, {
      download: async () => { calls += 1; },
      write: () => {},
      env: pinEnv(root),
    });
    assert.equal(result.ok, true);
    assert.equal(calls, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('carimbo ausente ou diferente baixa uma vez com o root', async () => {
  const missing = libRoot();
  const different = libRoot();
  try {
    const seen = [];
    const download = async ({ root }) => { seen.push(root); };
    await ensureLibsMatchPin(missing, { download, write: () => {}, env: pinEnv(missing) });
    mkdirSync(join(different, 'types'), { recursive: true });
    writeFileSync(join(different, 'types', '.libs-pin'), '20260910003715:20240313204233\n');
    const notes = [];
    await ensureLibsMatchPin(different, { download, write: (text) => notes.push(text), env: pinEnv(different) });
    assert.deepEqual(seen, [missing, different]);
    assert.match(notes.join(''), /instalada: 20260910003715:20240313204233/);
    assert.match(notes.join(''), new RegExp(LIB_PIN.libs));
  } finally {
    rmSync(missing, { recursive: true, force: true });
    rmSync(different, { recursive: true, force: true });
  }
});

test('download que lança não chega ao build e cita o pin', async () => {
  const root = libRoot();
  try {
    const calls = [];
    const notes = [];
    const result = await compileReleaseProjects(root, '900001', ['900002'], {
      download: async () => { throw new Error('cdn down'); },
      write: (text) => notes.push(text),
      fetchImpl: async () => ({ status: 404 }),
      env: pinEnv(root),
      run: async (...args) => { calls.push(args); return { code: 0, out: '' }; },
    });
    assert.equal(result.ok, false);
    assert.match(result.message, new RegExp(`lib pin ${LIB_PIN.libs} não instalada: cdn down`));
    assert.match(notes.join(''), new RegExp(LIB_PIN.libs));
    assert.match(notes.join(''), /##gitBackend build=error project=mls-900001##/);
    assert.equal(calls.length, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('runDownload grava types/.libs-pin com o pin', async () => {
  const root = libRoot();
  try {
    await runDownload({
      root,
      log: () => {},
      env: pinEnv(root),
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        arrayBuffer: async () => Buffer.from('pinned'),
      }),
    });
    assert.equal(
      readFileSync(join(root, 'types', '.libs-pin'), 'utf8').trim(),
      `${LIB_PIN.libs}:${LIB_PIN.monaco}`,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('freio ativo resolve pelo COLLAB_LIBS_PIN e não chama o latest', async () => {
  const root = libRoot();
  const brake = '20261030005710:20240313204233';
  try {
    const seen = [];
    const result = await ensureLibsMatchPin(root, {
      env: pinEnv(root, brake),
      download: async ({ env }) => { seen.push(env.COLLAB_LIBS_PIN); },
      write: () => {},
    });
    assert.equal(result.ok, true);
    assert.equal(result.source, 'pin-env');
    assert.deepEqual(seen, [brake]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('selo da release grava a versão instalada e a source', () => {
  const root = libRoot();
  try {
    const notes = [];
    const previous = process.stderr.write;
    process.stderr.write = (text) => { notes.push(String(text)); return true; };
    try {
      const missing = collectReleaseStamp({ root, releaseId: '20261030010000', clientId: '' });
      assert.equal(missing.libs, 'unknown');
      assert.equal(missing.monaco, 'unknown');
      assert.equal(missing.source, undefined);
    } finally {
      process.stderr.write = previous;
    }
    assert.match(notes.join(''), /libs=unknown/);
    mkdirSync(join(root, 'types'), { recursive: true });
    writeFileSync(join(root, 'types', '.libs-pin'), `${LIB_PIN_TEXT}\n`);
    const stamp = collectReleaseStamp({
      root,
      releaseId: '20261030010000',
      clientId: '',
      source: 'latest',
    });
    assert.equal(stamp.libs, LIB_PIN.libs);
    assert.equal(stamp.monaco, LIB_PIN.monaco);
    assert.equal(stamp.source, 'latest');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function validSw(n = 6000) {
  return `MLSSERVICEWORKERVERSION\n${'x'.repeat(n)}`;
}

function swRoot() {
  const root = mkdtempSync(join(tmpdir(), 'rt143-sw-'));
  const staticDir = join(root, 'static');
  mkdirSync(staticDir, { recursive: true });
  return { root, staticDir };
}

test('refreshServiceWorker troca conteúdo diferente e registra bytes', async () => {
  const { root, staticDir } = swRoot();
  const dest = join(staticDir, 'mlsServiceWorker.js');
  const oldBody = validSw(5100);
  const newBody = validSw(6200);
  writeFileSync(dest, oldBody);
  const notes = [];
  const prevDir = process.env.CBE_STATIC_DIR;
  const prevOrigin = process.env.CBE_STATIC_ORIGIN;
  process.env.CBE_STATIC_DIR = staticDir;
  delete process.env.CBE_STATIC_ORIGIN;
  try {
    await refreshServiceWorker(root, {
      fetchImpl: async (url) => {
        assert.equal(url, 'https://on.collab.codes/mlsServiceWorker.js');
        return { status: 200, text: async () => newBody };
      },
      write: (text) => notes.push(text),
    });
    assert.equal(readFileSync(dest, 'utf8'), newBody);
    assert.equal(existsSync(join(staticDir, 'mlsServiceWorker.js.tmp')), false);
    assert.match(notes.join(''), new RegExp(`service worker renovado \\(${Buffer.byteLength(oldBody)} → ${Buffer.byteLength(newBody)}\\)`));
  } finally {
    if (prevDir === undefined) delete process.env.CBE_STATIC_DIR;
    else process.env.CBE_STATIC_DIR = prevDir;
    if (prevOrigin === undefined) delete process.env.CBE_STATIC_ORIGIN;
    else process.env.CBE_STATIC_ORIGIN = prevOrigin;
    rmSync(root, { recursive: true, force: true });
  }
});

test('refreshServiceWorker conteúdo igual não grava nem avisa', async () => {
  const { root, staticDir } = swRoot();
  const dest = join(staticDir, 'mlsServiceWorker.js');
  const body = validSw();
  writeFileSync(dest, body);
  const notes = [];
  const prevDir = process.env.CBE_STATIC_DIR;
  process.env.CBE_STATIC_DIR = staticDir;
  try {
    await refreshServiceWorker(root, {
      fetchImpl: async () => ({ status: 200, text: async () => body }),
      write: (text) => notes.push(text),
    });
    assert.equal(readFileSync(dest, 'utf8'), body);
    assert.equal(notes.join(''), '');
  } finally {
    if (prevDir === undefined) delete process.env.CBE_STATIC_DIR;
    else process.env.CBE_STATIC_DIR = prevDir;
    rmSync(root, { recursive: true, force: true });
  }
});

test('refreshServiceWorker 404 e erro de rede mantêm a cópia', async () => {
  const { root, staticDir } = swRoot();
  const dest = join(staticDir, 'mlsServiceWorker.js');
  const body = validSw();
  writeFileSync(dest, body);
  const prevDir = process.env.CBE_STATIC_DIR;
  process.env.CBE_STATIC_DIR = staticDir;
  try {
    const notes404 = [];
    await refreshServiceWorker(root, {
      fetchImpl: async () => ({ status: 404 }),
      write: (text) => notes404.push(text),
    });
    assert.equal(readFileSync(dest, 'utf8'), body);
    assert.match(notes404.join(''), /service worker não renovado: status 404/);

    const notesNet = [];
    await refreshServiceWorker(root, {
      fetchImpl: async () => { throw new Error('ECONNRESET'); },
      write: (text) => notesNet.push(text),
    });
    assert.equal(readFileSync(dest, 'utf8'), body);
    assert.match(notesNet.join(''), /service worker não renovado: ECONNRESET/);
  } finally {
    if (prevDir === undefined) delete process.env.CBE_STATIC_DIR;
    else process.env.CBE_STATIC_DIR = prevDir;
    rmSync(root, { recursive: true, force: true });
  }
});

test('refreshServiceWorker 200 com HTML não troca', async () => {
  const { root, staticDir } = swRoot();
  const dest = join(staticDir, 'mlsServiceWorker.js');
  const body = validSw();
  writeFileSync(dest, body);
  const html = `<!doctype html>${'error page '.repeat(600)}`;
  assert.ok(html.length > 5000);
  const notes = [];
  const prevDir = process.env.CBE_STATIC_DIR;
  process.env.CBE_STATIC_DIR = staticDir;
  try {
    await refreshServiceWorker(root, {
      fetchImpl: async () => ({ status: 200, text: async () => html }),
      write: (text) => notes.push(text),
    });
    assert.equal(readFileSync(dest, 'utf8'), body);
    assert.match(notes.join(''), /service worker não renovado: resposta inválida/);
  } finally {
    if (prevDir === undefined) delete process.env.CBE_STATIC_DIR;
    else process.env.CBE_STATIC_DIR = prevDir;
    rmSync(root, { recursive: true, force: true });
  }
});

test('refreshServiceWorker troca o arquivo por rename (o inode muda), nunca grava por cima', async () => {
  const { root, staticDir } = swRoot();
  const dest = join(staticDir, 'mlsServiceWorker.js');
  writeFileSync(dest, validSw(5100));
  const before = statSync(dest).ino;
  const prevDir = process.env.CBE_STATIC_DIR;
  process.env.CBE_STATIC_DIR = staticDir;
  try {
    await refreshServiceWorker(root, {
      fetchImpl: async () => ({ status: 200, text: async () => validSw(6200) }),
      write: () => {},
    });
    assert.equal(readFileSync(dest, 'utf8'), validSw(6200));
    assert.notEqual(statSync(dest).ino, before, 'a direct write would keep the inode: a reader could see a half-written service worker');
    assert.equal(existsSync(join(staticDir, 'mlsServiceWorker.js.tmp')), false);
  } finally {
    if (prevDir === undefined) delete process.env.CBE_STATIC_DIR;
    else process.env.CBE_STATIC_DIR = prevDir;
    rmSync(root, { recursive: true, force: true });
  }
});

test('o reload do pm2 do hook entra como passo pm2 no registro da release já fechado', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pm2-record-'));
  try {
    const { openRelease: open, recordsDir: dirOf, readRecordFile: readRecord } = await import('./releaseRecord.mjs');
    const dir = dirOf(root, 'app');
    open({ root, dir, releaseId: '20261105100000', projectId: '102047', requestId: 'req_x' }).close({});
    await reloadPm2Now(root, { run: async () => ({ code: 0, out: '' }), write: () => {} });
    const done = readRecord(dir, '20261105100000');
    assert.equal(done.passos.at(-1).nome, 'pm2');
    assert.equal(done.passos.at(-1).resultado, 'ok');
    assert.equal(done.resultado, 'ok');

    open({ root, dir, releaseId: '20261105100100', projectId: '102047', requestId: 'req_y' }).close({});
    await reloadPm2Now(root, { run: async () => ({ code: 1, out: 'boom' }), write: () => {} });
    const failed = readRecord(dir, '20261105100100');
    assert.equal(failed.resultado, 'falhou');
    assert.equal(failed.falha.passo, 'pm2');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const GATE_EXIT = gateMessage({ ok: false, gate: 'exit' });

function hookRoot(prefix) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  writeFileSync(join(root, 'tsconfig.json'), '{\n  "compilerOptions": {\n    "paths": {}\n  }\n}\n');
  return root;
}

function openDepsRecord(root, requestId) {
  return import('./releaseRecord.mjs').then(({ openRelease, recordsDir }) => {
    const dir = recordsDir(root, 'app');
    const handle = openRelease({
      root, dir, releaseId: '20261119155152', queue: 'libs', requestId, vmId: 'vm-test',
    });
    handle.step('deps', () => {});
    return { dir, releaseId: handle.releaseId };
  });
}

test('build que falha antes do addNewVersion fecha o registro aberto do pedido', async () => {
  const root = hookRoot('rt253-build-');
  const requestId = '4072b489';
  try {
    const { dir, releaseId } = await openDepsRecord(root, requestId);
    await main({
      argv: ['--root', root, '--project', 'mls-102047'],
      env: { COLLAB_RELEASE_REQUEST_ID: requestId },
      compile: async () => ({ ok: false, message: GATE_EXIT }),
      reload: async () => {},
    });
    const { readRecordFile, readPendingNotice } = await import('./releaseRecord.mjs');
    const record = readRecordFile(dir, releaseId);
    assert.equal(record.resultado, 'falhou');
    assert.ok(record.fim);
    assert.equal(record.falha.passo, 'build');
    assert.equal(record.falha.mensagem, GATE_EXIT);
    assert.equal(record.passos[0].nome, 'deps');
    assert.equal(record.passos[0].resultado, 'ok');
    assert.ok(readPendingNotice(dir, releaseId).includes('release.finished'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('erro lançado no main antes do addNewVersion fecha o registro aberto', async () => {
  const root = hookRoot('rt253-throw-');
  const requestId = 'f2ecc941';
  try {
    const { dir, releaseId } = await openDepsRecord(root, requestId);
    const error = await runMain({
      argv: ['--root', root, '--project', 'mls-102047'],
      env: { COLLAB_RELEASE_REQUEST_ID: requestId },
      compile: async () => { throw new Error('boom before addNewVersion'); },
      reload: async () => {},
    });
    assert.equal(error.message, 'boom before addNewVersion');
    const { readRecordFile, readPendingNotice } = await import('./releaseRecord.mjs');
    const record = readRecordFile(dir, releaseId);
    assert.equal(record.resultado, 'falhou');
    assert.ok(record.fim);
    assert.equal(record.falha.passo, 'build');
    assert.match(record.falha.mensagem, /boom before addNewVersion/);
    assert.ok(readPendingNotice(dir, releaseId).includes('release.finished'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('sem COLLAB_RELEASE_REQUEST_ID a falha não cria registro', async () => {
  const root = hookRoot('rt253-nopid-');
  const notes = [];
  const write = (text) => notes.push(String(text));
  try {
    await main({
      argv: ['--root', root, '--project', 'mls-102047'],
      env: {},
      compile: async () => ({ ok: false, message: GATE_EXIT }),
      reload: async () => {},
      write,
    });
    assert.equal(existsSync(join(root, 'releases', 'registro')), false);
    assert.equal(notes.length, 0);

    const requestId = 'sem-registro';
    await main({
      argv: ['--root', root, '--project', 'mls-102047'],
      env: { COLLAB_RELEASE_REQUEST_ID: requestId },
      compile: async () => ({ ok: false, message: GATE_EXIT }),
      reload: async () => {},
      write,
    });
    assert.equal(existsSync(join(root, 'releases', 'registro')), false);
    assert.match(notes.join(''), new RegExp(`no open release record for request ${requestId}`));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('build ok deixa o registro aberto para o addNewVersion', async () => {
  const root = hookRoot('rt253-ok-');
  const requestId = '4072b489';
  try {
    const { dir, releaseId } = await openDepsRecord(root, requestId);
    let ranRelease = false;
    await main({
      argv: ['--root', root, '--project', 'mls-102047'],
      env: { COLLAB_RELEASE_REQUEST_ID: requestId, HOME: root },
      compile: async () => ({
        ok: true,
        verdict: { ok: true, gate: 'typeCheck', declWarn: 0, typeWarn: 0, typeCheckStatus: 'permissive', tolerated: [] },
        clientId: '',
        ownClient: false,
      }),
      run: async () => { ranRelease = true; return { code: 0, out: '' }; },
      reload: async () => {},
    });
    assert.equal(ranRelease, true);
    const { readRecordFile } = await import('./releaseRecord.mjs');
    const record = readRecordFile(dir, releaseId);
    assert.equal(record.resultado, 'andamento');
    assert.equal(record.fim, null);
    assert.equal(record.passos.length, 1);
    assert.equal(record.passos[0].nome, 'deps');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('rt333: a build that fails AFTER the code pass shows the cause: the tail after the last marker, the gate line and the count of tolerated errors', () => {
  const errors = Array.from({ length: 24 }, (_, i) => `mls-102047/l1/x/file${i}.ts(1,1): error TS2307: Cannot find module './y${i}'.`);
  const out = [
    '##typeCheck project=102047 status=permissive l1.type=24 l1.blocking=0 l2.type=0 l2.blocking=0##',
    ...errors,
    '##buildCI pass=code errors=24##',
    '[migrate] running',
    'Error: migrate failed: relation "x" does not exist',
  ].join('\n');
  const verdict = evaluateBuild(1, out);
  assert.equal(verdict.ok, false);
  assert.equal(verdict.gate, 'exit');
  assert.match(verdict.excerptText, /migrate failed: relation "x" does not exist/u, 'the cause is in the excerpt');
  assert.match(verdict.excerptText, /gitPostReceive: gate=exit \(build\.code!=0\)/u);
  assert.match(verdict.excerptText, /code pass: 24 tsc errors \(tolerated in permissive\)/u);
  const lines = verdict.excerptText.split('\n');
  assert.match(lines[0], /^code pass: 24/u, 'the count first');
  assert.match(lines[1], /^gitPostReceive: gate=exit/u, 'then the gate line');
  assert.match(lines.at(-1) ?? '', /migrate failed/u, 'the cause last: whatever keeps the end keeps it');
  assert.equal(/file0\.ts/u.test(verdict.excerptText), false, 'the tolerated errors of the code pass are summarised, not repeated');
});

test('rt333: nothing after the last marker: the excerpt still has the gate line and the count', () => {
  const out = ['##typeCheck project=102047 status=permissive l1.type=3 l1.blocking=0 l2.type=0 l2.blocking=0##', 'x.ts(1,1): error TS1005: x', '##buildCI pass=code errors=3##'].join('\n');
  const verdict = evaluateBuild(2, out);
  assert.equal(verdict.gate, 'exit');
  assert.equal(verdict.excerptText, 'code pass: 3 tsc errors (tolerated in permissive)\ngitPostReceive: gate=exit (build.code!=0)');
});

test('rt333: the tail is capped at 80 lines and 8 KB, keeping the last ones', () => {
  const many = Array.from({ length: 500 }, (_, i) => `line ${i}`).join('\n');
  const capped = failureExcerpt(`##buildCI pass=code errors=0##\n${many}`, 0);
  const lines = capped.split('\n');
  assert.equal(lines.at(-1), 'line 499');
  assert.equal(lines.includes('line 419'), false);
  assert.equal(lines.includes('line 420'), true);
  const wide = failureExcerpt(`##buildCI pass=code errors=0##\n${Array.from({ length: 60 }, (_, i) => `${i}:${'x'.repeat(400)}`).join('\n')}`, 0);
  assert.ok(Buffer.byteLength(wide) <= 8 * 1024 + 200, 'about 8 KB');
  assert.match(wide, /59:x+$/u);
});

test('rt333: a log without any pass marker: the tail of the whole log, no count', () => {
  const out = 'build started\nstep one\nError: boom';
  const verdict = evaluateBuild(1, out);
  assert.equal(verdict.gate, 'exit');
  assert.equal(verdict.excerptText, 'gitPostReceive: gate=exit (build.code!=0)\nbuild started\nstep one\nError: boom');
});
