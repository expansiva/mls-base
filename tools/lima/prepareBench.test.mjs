import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { accessDefs, accessDefsActors, moduleDefs, sourceCopy } from './benchRolesFixture.mjs';
import { authoritiesByAlias } from '../../scripts/runtime/prepareLocalTestBench.mjs';
import { dispatch } from './sessionVm.mjs';
import {
  BenchError, PROBE_ACTIVITY_SQL, PROBE_COUNT_SQL, PROBE_DATABASE_SQL, PROBE_DEPENDENTS_SQL, PROBE_SCOPE_SQL, prepareBench, probeWithPg, vmBenchScript,
} from './prepareBench.mjs';

const SECRET_URL = 'postgres://bench_user:bench_secret@127.0.0.1:5432/collab_app_test';

function write(file, body) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, body);
}

/** `options.l4`: { modules, files, at } — a source copy of the app; the release is stamped with its commit `at` (default last). */
function benchTree(options = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'prepare-bench-'));
  const copy = options.l4 ? sourceCopy(options.l4.steps) : null;
  const remote = options.slotPath ? path.join(root, options.slotPath) : path.join(root, 'vm');
  const release = path.join(remote, 'releases', 'rel-a');
  const cm = path.join(root, 'cm');
  write(path.join(remote, '.env'), 'PGUSER=bench_user\nPGPASSWORD=bench_secret\nPGHOST=127.0.0.1\nPGPORT=5432\n');
  write(path.join(remote, 'mls-102047', 'l5', 'project.json'), JSON.stringify({ appEnv: 'development' }));
  write(path.join(remote, 'scripts', 'runtime', 'seedLocalTestCm.mjs'), 'process.exit(0)\n');
  const cwdLine = `  cwd: ${JSON.stringify(release)},\n`;
  const env2047 = options.omitTestUrl
    ? '    COLLAB_PROJECT_ID: "102047"\n'
    : '    COLLAB_PROJECT_ID: "102047",\n    DATABASE_URL_TEST: "(function () { return \'\'; })()"\n';
  write(path.join(remote, 'pm2.apps.d', 'app2047.config.js'), `module.exports = {\n${cwdLine}  env: {\n${env2047}  }\n};\n`);
  const other = options.shared
    ? '    COLLAB_PROJECT_ID: "102043",\n    DATABASE_URL_TEST: "(function () { return \'\'; })()"\n'
    : '    COLLAB_PROJECT_ID: "102043"\n';
  write(path.join(remote, 'pm2.apps.d', 'app2043.config.js'), `module.exports = {\n  cwd: "/data/other",\n  env: {\n${other}  }\n};\n`);
  write(path.join(remote, 'pm2.apps.d', 'app2052.config.js'), 'module.exports = {\n  cwd: "/data/other2",\n  env: {\n    COLLAB_PROJECT_ID: "102052"\n  }\n};\n');
  write(path.join(release, 'config.json'), JSON.stringify({
    defaultProjectId: '102047',
    ...(options.noOnboarding ? {} : { onboarding: { moduleId: 'inicio', entryPath: '/inicio/inicio_pessoa' } }),
    ...(options.organization ? { organization: { source: 'development-project' } } : {}),
    projects: {
      102047: { type: 'client', ...(options.l4 ? { modules: options.l4.modules.map((moduleId) => ({ moduleId })) } : {}) },
      102034: { type: 'master backend' },
    },
  }));
  write(path.join(release, 'release.json'), JSON.stringify({
    id: 'rel-a', client: '102047', versionRef: copy ? copy.shas[options.l4.at ?? copy.shas.length - 1] : 'abc', platformCommit: 'def', libs: 'pin', monaco: '1',
  }));
  write(path.join(release, 'dist', 'local', '_102034_', 'l1', 'scripts', 'migrate.js'), 'process.exit(0)\n');
  const resetLine = '##resetLocalDb {"modules":[{"moduleId":"tarefas","tables":1,"seedRows":1}],"seededTables":["schema_seed"],"database":"collab_app_test"}\\n';
  write(path.join(release, 'dist', 'local', '_102034_', 'l1', 'scripts', 'resetLocalDb.js'), options.resetBody ?? `process.stdout.write('${resetLine}'); process.exit(0);\n`);
  write(path.join(release, 'dist', 'local', '_102034_', 'l1', 'scripts', 'seedLocalTest.js'), 'process.exit(0)\n');
  write(path.join(cm, 'history.txt'), 'cm-history-kept\n');
  return { root, remote, release, cm, appRoot: copy?.root ?? path.join(root, 'no-source-copy') };
}

function recordingSpawn(logFile) {
  return (cmd, args = [], opts = {}) => {
    const record = spawnSync(process.execPath, ['-e', `
      const fs = require('fs');
      const log = process.argv[1];
      const cmd = process.argv[2];
      const args = process.argv.slice(3);
      fs.appendFileSync(log, JSON.stringify({
        cmd, args, cwd: process.cwd(),
        project: process.env.COLLAB_PROJECT_ID || '',
        hasUrl: Boolean(process.env.DATABASE_URL_TEST),
      }) + '\\n');
    `, logFile, cmd, ...args], {
      cwd: opts.cwd,
      env: opts.env,
      encoding: 'utf8',
    });
    if (record.status !== 0) return record;
    if (cmd === process.execPath) {
      return spawnSync(cmd, args, { cwd: opts.cwd, env: opts.env, encoding: 'utf8' });
    }
    const stdout = cmd === 'pm2' && args[0] === 'jlist'
      ? jlistOnline([{ count: '2' }, { count: '2', pid: 4001 }])
      : '';
    return { status: 0, stdout, stderr: '' };
  };
}

function jlistOnline(workers, extraEnv = {}) {
  return JSON.stringify(workers.map((worker, index) => ({
    name: worker.name ?? 'app2047',
    pid: worker.pid ?? 4000 + index,
    pm2_env: {
      status: worker.status ?? 'online',
      COLLAB_WORKER_COUNT: worker.count,
      DATABASE_URL_TEST: SECRET_URL,
      cookieKey: 'super-secret-cookie-value',
      ...extraEnv,
    },
  })));
}

function readLog(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

function manifest() {
  return {
    companyMdmId: 'co-1',
    organizationKey: 'org-1',
    cookieKey: 'super-secret-cookie-value',
    personas: {
      responsavel: { email: 'responsavel.102047@runtime.test', sub: 'local-test:102047:responsavel', personMdmId: 'p-r', cmUserId: 'cm-r' },
      membro: { email: 'membro.102047@runtime.test', sub: 'local-test:102047:membro', personMdmId: 'p-m', cmUserId: 'cm-m' },
      semPapel: { email: 'semPapel.102047@runtime.test', sub: 'local-test:102047:semPapel', personMdmId: 'p-s', cmUserId: 'cm-s' },
    },
  };
}

function harness(tree, logFile, extras = {}) {
  const order = [];
  const seedArgv = [];
  const probe = (call) => {
    order.push(`probe:${call.phase}`);
    if (extras.probe) return extras.probe(call);
    if (call.phase === 'after') {
      return { currentDatabase: 'collab_app_test', scopeCleared: true, seedsOk: true, activity: [], externalDependents: [] };
    }
    return { currentDatabase: 'collab_app_test', activity: [], externalDependents: [] };
  };
  return {
    order,
    seedArgv,
    run(db, more = {}) {
      return prepareBench({
        projectId: '102047',
        db,
        runtimeRoot: tree.release,
        appRoot: tree.appRoot,
        cmRoot: tree.cm,
        fs: undefined,
        spawnSync: recordingSpawn(logFile),
        probe,
        waitHook: () => { order.push('hook'); },
        pm2: undefined,
        runSeed: (info) => {
          order.push('seed');
          seedArgv.push(info.argv);
          const child = spawnSync(process.execPath, ['-e', 'process.exit(0)'], { encoding: 'utf8' });
          assert.equal(child.status, 0);
          return { manifestFile: '/etc/collab/local-tests/102047.json', manifest: manifest() };
        },
        health: () => { order.push('health'); return { ok: true, release: { id: 'rel-a' } }; },
        ...more,
      });
    },
  };
}

test('migrate uses the verified release and restarts only app2047', async () => {
  const tree = benchTree();
  const logFile = path.join(tree.root, 'log.ndjson');
  const envBefore = readFileSync(path.join(tree.remote, '.env'), 'utf8');
  const otherBefore = readFileSync(path.join(tree.remote, 'pm2.apps.d', 'app2043.config.js'), 'utf8');
  const box = harness(tree, logFile);
  const receipt = await box.run('migrate');
  const log = readLog(logFile);
  assert.equal(receipt.ok, true);
  assert.equal(receipt.phase, 'ready');
  assert.equal(receipt.migrate.executed, true);
  assert.equal(receipt.reset, null);
  assert.equal(receipt.database, 'collab_app_test');
  assert.equal(receipt.stoppedOnly, 'app2047');
  const node = log.find((row) => row.cmd === process.execPath);
  assert.equal(node.args[0], realpathSync(path.join(tree.release, 'dist', 'local', '_102034_', 'l1', 'scripts', 'migrate.js')));
  assert.equal(node.cwd, realpathSync(tree.release));
  assert.equal(node.project, '102047');
  assert.equal(node.hasUrl, true);
  assert.equal(JSON.stringify(log).includes('resetLocalDb'), false);
  assert.deepEqual(log.filter((row) => row.cmd === 'pm2').map((row) => row.args[0]), ['stop', 'restart', 'jlist']);
  assert.equal(log.filter((row) => row.cmd === 'pm2' && row.args[0] !== 'jlist').every((row) => row.args.join(' ').includes('app2047') && !row.args.join(' ').includes('2043')), true);
  assert.equal(box.order.indexOf('seed') > box.order.indexOf('probe:before'), true);
  // An onboarding block registers the people: no role is derived (the 102056 path).
  assert.equal(box.seedArgv[0].includes('--member-role'), false);
  assert.equal(box.seedArgv[0].includes('--authority'), false);
  assert.deepEqual(receipt.seed.memberRoles, []);
  assert.equal(receipt.seed.companyMdmId, 'co-1');
  assert.equal(receipt.seed.personas.membro.cmUserId, 'cm-m');
  assert.equal(JSON.stringify(receipt).includes('cookie'), false);
  assert.equal(JSON.stringify(receipt).includes(SECRET_URL), false);
  assert.equal(readFileSync(path.join(tree.cm, 'history.txt'), 'utf8'), 'cm-history-kept\n');
  assert.equal(readFileSync(path.join(tree.remote, '.env'), 'utf8'), envBefore);
  assert.equal(readFileSync(path.join(tree.remote, 'pm2.apps.d', 'app2043.config.js'), 'utf8'), otherBefore);
  assert.equal(receipt.cm.historyPreserved, true);
  assert.deepEqual(receipt.runtimeTopology, { expectedWorkers: 2, onlineWorkers: 2 });
  assert.equal(JSON.stringify(receipt).includes('workflowMemory'), false);
  assert.equal(JSON.stringify(receipt).includes('cmIntegrated'), false);
  assert.equal(receipt.limits.some((line) => line.includes('does not prove durable integration')), true);
  assert.equal(JSON.stringify(receipt).includes('bench_secret'), false);
});

test('a release without an onboarding block is ready without the seed', async () => {
  const tree = benchTree({ noOnboarding: true });
  const logFile = path.join(tree.root, 'log.ndjson');
  const box = harness(tree, logFile);
  const receipt = await box.run('migrate');
  assert.equal(receipt.ok, true);
  assert.equal(receipt.phase, 'ready');
  assert.equal(receipt.migrate.executed, true);
  assert.equal(box.order.includes('seed'), false);
  assert.deepEqual(receipt.seed, {
    ok: true,
    skipped: true,
    reason: 'release config has no onboarding block',
    rolesSkipped: 'the release config lists no module for the project',
    modulesWithoutAccess: [],
    modulesWithoutTitle: [],
    personas: null,
  });
  assert.equal(receipt.limits.includes('no test logins: the project has no onboarding block yet'), true);
  assert.deepEqual(receipt.runtimeTopology, { expectedWorkers: 2, onlineWorkers: 2 });
});

const L4 = (files) => ({ modules: ['modA', 'modB', 'modC'], steps: [files] });
const ORG_FILES = {
  'l4/modA/access.defs.ts': accessDefs(['', 'Alpha']),
  'l4/modC/access.defs.ts': accessDefs(['Gamma', 'Alpha']),
};

test('without onboarding the seed gets every person type of the project from its L4, and says what it skipped', async () => {
  const tree = benchTree({ noOnboarding: true, organization: true, l4: L4(ORG_FILES) });
  const box = harness(tree, path.join(tree.root, 'log.ndjson'));
  const receipt = await box.run('migrate');
  assert.equal(receipt.ok, true);
  const argv = box.seedArgv[0];
  const roles = argv.flatMap((arg, i) => (arg === '--member-role' ? [argv[i + 1]] : []));
  assert.deepEqual(roles, ['modA.Alpha', 'modC.Gamma', 'modC.Alpha']);
  assert.equal(argv.includes('--alias-role'), false);
  assert.deepEqual(receipt.seed.memberRoles, ['modA.Alpha', 'modC.Gamma', 'modC.Alpha']);
  // Every actor goes to the responsible persona, only the person actors to the member, nothing to semPapel.
  const authorities = argv.flatMap((arg, i) => (arg === '--authority' ? [argv[i + 1]] : []));
  assert.deepEqual(authorities, [
    'responsavel=modA:actor0', 'responsavel=modA:actor1', 'responsavel=modC:actor0', 'responsavel=modC:actor1',
    'membro=modA:actor1', 'membro=modC:actor0', 'membro=modC:actor1',
  ]);
  assert.equal(authorities.some((item) => item.startsWith('semPapel=')), false);
  assert.deepEqual(receipt.seed.authorities, { responsavel: 0, membro: 0, semPapel: 0 }); // the stub manifest carries none
  assert.deepEqual(receipt.seed.modulesWithoutAccess, ['modB']);
  assert.deepEqual(receipt.seed.modulesWithoutTitle, ['modA', 'modC']);
  assert.equal(receipt.seed.skipped, undefined);
  assert.equal(receipt.seed.ok, true);
  assert.equal(receipt.seed.companyMdmId, 'co-1');
  assert.deepEqual(Object.keys(receipt.seed.personas), ['responsavel', 'membro', 'semPapel']);
});

const SHARED_BENCH_BASE = '/data/mls-base';
const PROJECT_BENCH_BASE = '/data/app102047/mls-base';

for (const { slotPath, envTree, refInSlot, name } of [
  { slotPath: PROJECT_BENCH_BASE, envTree: '0', refInSlot: true, name: 'project slot with shared environment' },
  { slotPath: SHARED_BENCH_BASE, envTree: '1', refInSlot: true, name: 'shared slot with project environment' },
  { slotPath: PROJECT_BENCH_BASE, envTree: '0', refInSlot: false, name: 'project slot with the ref only in the shared repo' },
]) {
  test(`--no-alpha uses the served slot: ${name}`, async (t) => {
    const tree = benchTree({ slotPath, noOnboarding: true, organization: true, l4: L4(ORG_FILES) });
    const other = sourceCopy([{ 'l4/modA/access.defs.ts': accessDefs(['Other']) }]);
    t.after(() => [tree.root, tree.appRoot, other.root].forEach((dir) => rmSync(dir, { recursive: true, force: true })));

    const slotRepo = path.join(realpathSync(tree.remote), 'mls-102047');
    const neighborBase = slotPath === PROJECT_BENCH_BASE ? SHARED_BENCH_BASE : PROJECT_BENCH_BASE;
    const neighborRepo = path.join(tree.root, neighborBase, 'mls-102047');
    mkdirSync(neighborRepo, { recursive: true });
    cpSync(refInSlot ? tree.appRoot : other.root, slotRepo, { recursive: true });
    cpSync(refInSlot ? other.root : tree.appRoot, neighborRepo, { recursive: true });

    const logFile = path.join(tree.root, 'log.ndjson');
    const box = harness(tree, logFile);
    const gitReads = [];
    const seedArgs = [];
    const run = () => box.run('migrate', {
      appRoot: undefined,
      noAlpha: true,
      env: { LIMA_PROJECT_TREE: envTree },
      runGit(repo, args) {
        gitReads.push({ repo, args });
        // Resolve VM-style paths within the fixture, including any lookup driven by the environment.
        const cwd = repo.startsWith('/data/') ? path.join(tree.root, repo) : repo;
        return spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
      },
      runSeed({ argv }) {
        seedArgs.push(argv);
        return { manifestFile: '/etc/collab/local-tests/102047.json', manifest: { ...manifest(), noAlpha: true } };
      },
    });

    if (refInSlot) {
      const receipt = await run();
      assert.equal(receipt.ready, true);
      assert.deepEqual(receipt.benchMode, { noAlpha: true });
      assert.deepEqual(receipt.seed.memberRoles, ['modA.Alpha', 'modC.Gamma', 'modC.Alpha']);
      assert.equal(seedArgs.flat().includes('--no-alpha'), true);
      assert.equal(seedArgs.flat().includes('modA.Alpha'), true);
    } else {
      await assert.rejects(run, /--no-alpha needs a seeded bench/);
      assert.deepEqual(box.order, []);
      assert.deepEqual(readLog(logFile), []);
      assert.deepEqual(seedArgs, []);
    }

    assert.ok(gitReads.length > 0);
    assert.deepEqual([...new Set(gitReads.map(({ repo }) => repo))], [slotRepo]);
    const { versionRef } = JSON.parse(readFileSync(path.join(tree.release, 'release.json'), 'utf8'));
    assert.deepEqual(gitReads[0].args, ['cat-file', '-e', `${versionRef}^{commit}`]);
  });
}

test('the roles are read at the release versionRef, not at a later commit of the source copy', async () => {
  const later = { 'l4/modA/access.defs.ts': accessDefs(['Changed']), 'l4/modC/access.defs.ts': accessDefs(['Gamma']) };
  const tree = benchTree({ noOnboarding: true, organization: true, l4: { modules: ['modA', 'modC'], steps: [ORG_FILES, later], at: 0 } });
  const box = harness(tree, path.join(tree.root, 'log.ndjson'));
  const receipt = await box.run('migrate');
  assert.deepEqual(receipt.seed.memberRoles, ['modA.Alpha', 'modC.Gamma', 'modC.Alpha']);
});

test('a release whose versionRef the source copy does not have seeds nothing and records why', async () => {
  const tree = benchTree({ noOnboarding: true, organization: true });
  const box = harness(tree, path.join(tree.root, 'log.ndjson'));
  const receipt = await box.run('migrate');
  assert.equal(receipt.ok, true);
  assert.equal(box.order.includes('seed'), false);
  assert.equal(receipt.seed.skipped, true);
  assert.match(receipt.seed.rolesSkipped, /no module|source copy/);
});

test('a broken L4 defs file stops the prepare before any probe, migrate or seed', async () => {
  const tree = benchTree({ noOnboarding: true, organization: true, l4: L4({ 'l4/modA/access.defs.ts': 'export default {{ nope' }) });
  const box = harness(tree, path.join(tree.root, 'log.ndjson'));
  await assert.rejects(() => box.run('migrate'), /l4\/modA\/access\.defs\.ts does not import/);
  assert.deepEqual(box.order, []);
});

test('the bench needs the project: none, a library or an unknown id is refused before anything runs', async () => {
  const tree = benchTree();
  const box = harness(tree, path.join(tree.root, 'log.ndjson'));
  for (const projectId of [undefined, '', '102034', '109999']) {
    await assert.rejects(() => box.run('migrate', { projectId }), /is not a project app/);
  }
  assert.deepEqual(box.order, []);
  assert.throws(() => vmBenchScript(undefined), /is not a project app/);
});

test('an unreadable release config is an error, not a skipped seed', async () => {
  const tree = benchTree();
  writeFileSync(path.join(tree.release, 'config.json'), '{ not json');
  const logFile = path.join(tree.root, 'log.ndjson');
  const box = harness(tree, logFile);
  // inspectSlot already parses the same file before any DDL; the bench never reads it as "no block".
  await assert.rejects(() => box.run('migrate'), SyntaxError);
  assert.equal(existsSync(logFile) && readFileSync(logFile, 'utf8').includes('migrate.js'), false);
});

test('reset is a different script and checks scope after ddl', async () => {
  const tree = benchTree();
  const logFile = path.join(tree.root, 'log.ndjson');
  const box = harness(tree, logFile);
  const receipt = await box.run('reset');
  const log = readLog(logFile);
  const scripts = log.filter((row) => row.cmd === process.execPath).map((row) => row.args[0]);
  assert.equal(scripts.length, 1);
  assert.equal(path.basename(scripts[0]), 'resetLocalDb.js');
  assert.equal(log.find((row) => row.cmd === process.execPath).cwd, realpathSync(tree.release));
  assert.equal(receipt.migrate.executed, false);
  assert.equal(receipt.reset.scopeCleared, true);
  assert.equal(receipt.reset.seedsOk, true);
  assert.equal(box.order.indexOf('seed') > box.order.indexOf('probe:after'), true);
});

test('reuses a proven migrate of the same artifact', async () => {
  const tree = benchTree();
  const logFile = path.join(tree.root, 'log.ndjson');
  const box = harness(tree, logFile);
  const script = path.join(tree.release, 'dist', 'local', '_102034_', 'l1', 'scripts', 'migrate.js');
  const receipt = await box.run('migrate', {
    priorMigrate: { ok: true, script, database: 'collab_app_test', projectId: '102047' },
  });
  assert.equal(receipt.migrate.reused, true);
  assert.equal(receipt.migrate.executed, false);
  const reusedLog = readLog(logFile);
  assert.equal(reusedLog.some((row) => String(row.args?.[0] || '').includes('migrate.js')), false);
  assert.deepEqual(reusedLog.filter((row) => row.cmd === 'pm2').map((row) => row.args[0]), ['jlist']);
  assert.equal(box.order.includes('seed'), true);
});

test('refuses a shared or unknown consumer before ddl', async () => {
  const shared = benchTree({ shared: true });
  const logFile = path.join(shared.root, 'log.ndjson');
  const box = harness(shared, logFile);
  await assert.rejects(() => box.run('reset'), (error) => {
    assert.equal(error instanceof BenchError, true);
    assert.equal(error.receipt.ddlStarted, false);
    assert.equal(error.receipt.reset.refused, true);
    assert.match(error.message, /migrate remains available/);
    return true;
  });
  assert.equal(readLog(logFile).length, 0);

  const unknown = benchTree();
  const logUnknown = path.join(unknown.root, 'log.ndjson');
  const boxUnknown = harness(unknown, logUnknown, {
    probe: () => ({ currentDatabase: 'collab_app_test', activity: [{ datname: 'collab_app_test' }], externalDependents: [] }),
  });
  await assert.rejects(() => boxUnknown.run('reset'), /unknown|migrate remains available/);
  assert.equal(readLog(logUnknown).length, 0);

  const dependents = benchTree();
  const logDeps = path.join(dependents.root, 'log.ndjson');
  const boxDeps = harness(dependents, logDeps, {
    probe: () => ({
      currentDatabase: 'collab_app_test',
      activity: [],
      externalDependents: undefined,
    }),
  });
  await assert.rejects(() => boxDeps.run('reset'), /unknown/);
  assert.equal(readLog(logDeps).length, 0);
});

test('a failed reset after ddl stays failed and does not restart the app', async () => {
  const tree = benchTree({
    resetBody: 'console.error("ddl started"); process.exit(1);\n',
  });
  const logFile = path.join(tree.root, 'log.ndjson');
  const box = harness(tree, logFile);
  await assert.rejects(() => box.run('reset'), (error) => {
    assert.equal(error instanceof BenchError, true);
    assert.equal(error.receipt.phase, 'failed');
    assert.equal(error.receipt.ready, false);
    assert.equal(error.receipt.retainLock, true);
    assert.equal(error.receipt.ddlStarted, true);
    assert.equal(error.receipt.cm.historyPreserved, true);
    return true;
  });
  const log = readLog(logFile);
  assert.equal(log.some((row) => row.args[0] === 'stop'), true);
  assert.equal(log.some((row) => row.args[0] === 'restart'), false);
  assert.equal(box.order.includes('seed'), false);
  assert.equal(readFileSync(path.join(tree.cm, 'history.txt'), 'utf8'), 'cm-history-kept\n');
  assert.equal(JSON.stringify(log).includes('2043'), false);
});

test('vm stdin refuses a missing operation before any ddl', () => {
  const tree = benchTree({
    resetBody: 'require("fs").writeFileSync(process.env.BENCH_DDL_MARKER, "ran\\n"); process.exit(0);\n',
  });
  const marker = path.join(tree.root, 'ddl-ran');
  const child = spawnSync(process.execPath, [fileURLToPath(new URL('./prepareBench.mjs', import.meta.url))], {
    input: JSON.stringify({
      db: 'reset',
      projectId: '102047',
      runtimeRoot: tree.release,
      cmRoot: tree.cm,
    }),
    encoding: 'utf8',
    env: { ...process.env, BENCH_DDL_MARKER: marker },
  });
  assert.notEqual(child.status, 0);
  const body = JSON.parse(child.stdout);
  assert.equal(body.code, 'operation');
  assert.equal(body.ready, false);
  assert.equal(existsSync(marker), false);
});

test('the real session lock is awaited before ddl', async () => {
  const tree = benchTree({
    resetBody: 'require("fs").writeFileSync(process.env.BENCH_DDL_MARKER, "ran\\n"); process.exit(0);\n',
  });
  const lockPath = path.join(tree.root, 'lima.lock');
  const marker = path.join(tree.root, 'ddl-ran');
  const acquired = await dispatch({
    op: 'acquire', session: 'rt89-r3', projectId: '102047', origin: 'test', lockPath,
  });
  const begun = await dispatch({
    op: 'beginOperation', ownerId: acquired.ownerId, name: 'bench', phase: 'preparing', lockPath,
  });
  let probed = false;
  await prepareBench({
    projectId: '102047',
    db: 'migrate',
    runtimeRoot: tree.release,
    cmRoot: tree.cm,
    operation: { ownerId: acquired.ownerId, operationId: begun.operationId, lockPath },
    probe: () => { probed = true; return { currentDatabase: 'collab_app_test', activity: [], externalDependents: [] }; },
    spawnSync: (cmd, args, opts) => {
      if (cmd === 'pm2' && args[0] === 'jlist') return { status: 0, stdout: jlistOnline([{ count: '2' }, { count: '2', pid: 4001 }]), stderr: '' };
      if (cmd === 'pm2') return { status: 0, stdout: '', stderr: '' };
      return spawnSync(cmd, args, opts);
    },
    runSeed: () => ({ manifest: manifest(), manifestFile: 'manifest.json' }),
    health: () => ({ ok: true }),
    waitHook: () => {},
  });
  assert.equal(probed, true);
  assert.equal(existsSync(marker), false);

  let refusedProbe = false;
  await assert.rejects(() => prepareBench({
    projectId: '102047',
    db: 'reset',
    runtimeRoot: tree.release,
    cmRoot: tree.cm,
    operation: { ownerId: 'cd'.repeat(16), operationId: begun.operationId, lockPath },
    probe: () => { refusedProbe = true; },
    spawnSync: () => { throw new Error('ddl'); },
  }), /not registered/);
  assert.equal(refusedProbe, false);

  const bare = path.join(tree.root, 'empty.lock');
  await assert.rejects(() => prepareBench({
    projectId: '102047',
    db: 'reset',
    runtimeRoot: tree.release,
    cmRoot: tree.cm,
    operation: { ownerId: acquired.ownerId, operationId: begun.operationId, lockPath: bare },
    probe: () => { refusedProbe = true; },
    spawnSync: () => { throw new Error('ddl'); },
  }), /not registered/);
  assert.equal(refusedProbe, false);
  assert.equal(existsSync(marker), false);
});

test('a reset without the summary line stays failed after ddl', async () => {
  const tree = benchTree({ resetBody: 'process.stdout.write("done\\n"); process.exit(0);\n' });
  const logFile = path.join(tree.root, 'log.ndjson');
  const box = harness(tree, logFile);
  await assert.rejects(() => box.run('reset'), (error) => {
    assert.equal(error.receipt.phase, 'failed');
    assert.equal(error.receipt.ready, false);
    assert.equal(error.receipt.ddlStarted, true);
    assert.match(error.message, /summary line/);
    return true;
  });
  assert.equal(box.order.includes('seed'), false);
  assert.equal(box.order.includes('probe:after'), false);
});

test('an unregistered operation is refused before the probe', async () => {
  const tree = benchTree();
  let probed = false;
  await assert.rejects(() => prepareBench({
    projectId: '102047',
    db: 'reset',
    runtimeRoot: tree.release,
    cmRoot: tree.cm,
    operation: { ownerId: 'ab'.repeat(16), operationId: 'missing', lockPath: path.join(tree.root, 'lima.lock') },
    probe: () => { probed = true; },
    spawnSync: () => { throw new Error('ddl'); },
  }), /not registered/);
  assert.equal(probed, false);
});

test('seed writes the manifest through the real runOnVm fs', async () => {
  const tree = benchTree();
  const manifestDir = path.join(tree.root, 'manifests');
  const mdm = {
    organizationKey: 'org-bench',
    companyMdmId: 'company-1',
    cmOrgId: 'fixture-org',
    personas: [
      { alias: 'responsavel', email: 'responsavel.102047@runtime.test', name: 'Bench responsible', sub: 'local-test:102047:responsavel', personMdmId: 'mdm-r' },
      { alias: 'membro', email: 'membro.102047@runtime.test', name: 'Bench member', sub: 'local-test:102047:membro', personMdmId: 'mdm-m' },
      { alias: 'semPapel', email: 'semPapel.102047@runtime.test', name: 'Bench no role', sub: 'local-test:102047:semPapel', personMdmId: 'mdm-s' },
    ],
  };
  const cm = {
    storagePrefix: 'desenv_',
    personas: [
      { alias: 'responsavel', email: 'responsavel.102047@runtime.test', sub: 'local-test:102047:responsavel', cmUserId: 'cm-r' },
      { alias: 'membro', email: 'membro.102047@runtime.test', sub: 'local-test:102047:membro', cmUserId: 'cm-m' },
      { alias: 'semPapel', email: 'semPapel.102047@runtime.test', sub: 'local-test:102047:semPapel', cmUserId: 'cm-s' },
    ],
  };
  const receipt = await prepareBench({
    projectId: '102047',
    db: 'migrate',
    runtimeRoot: tree.release,
    cmRoot: tree.cm,
    manifestDir,
    probe: () => ({ currentDatabase: 'collab_app_test', activity: [], externalDependents: [] }),
    waitHook: () => {},
    health: () => ({ ok: true }),
    spawnSync: (cmd, args = [], opts = {}) => {
      if (cmd === 'pm2' && args[0] === 'jlist') return { status: 0, stdout: jlistOnline([{ count: '2' }, { count: '2', pid: 4001 }]), stderr: '' };
      if (cmd === 'pm2') return { status: 0, stdout: '', stderr: '' };
      const script = String(args[0] ?? '');
      if (script.endsWith('seedLocalTest.js')) return { status: 0, stdout: `${JSON.stringify(mdm)}\n`, stderr: '' };
      if (script.endsWith('seedLocalTestCm.mjs')) return { status: 0, stdout: `${JSON.stringify(cm)}\n`, stderr: '' };
      return spawnSync(cmd, args, { ...opts, encoding: 'utf8' });
    },
  });
  const file = path.join(manifestDir, '102047.json');
  assert.equal(existsSync(file), true);
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(saved.companyMdmId, 'company-1');
  assert.equal(saved.cmOrgId, 'fixture-org');
  assert.equal(saved.personas.responsavel.personMdmId, 'mdm-r');
  assert.equal(saved.personas.membro.cmUserId, 'cm-m');
  assert.equal(saved.personas.semPapel.cmUserId, 'cm-s');
  assert.equal(receipt.seed.manifestFile, file);
  assert.equal(JSON.stringify(receipt).includes('cookie'), false);
});

function fakePg(script) {
  const seen = [];
  return {
    seen,
    async query(sql, params) {
      seen.push(sql);
      if (/insert|update|delete|drop|truncate|alter/iu.test(sql)) throw new Error('probe wrote');
      return script(sql, params);
    },
  };
}

test('pg probe reads counts and does not invent a cleared scope', async () => {
  const client = fakePg((sql) => {
    if (sql === PROBE_DATABASE_SQL) return { rows: [{ current_database: 'collab_app_test' }] };
    if (sql === PROBE_ACTIVITY_SQL) return { rows: [{ application_name: 'other', client_addr: '127.0.0.1/32', datname: 'collab_app_test' }] };
    if (sql === PROBE_SCOPE_SQL) return { rows: [{ name: 'tarefas_task' }, { name: 'schema_seed' }] };
    if (sql === PROBE_DEPENDENTS_SQL) return { rows: [{ name: 'outside_view', kind: 'v', on_table: 'tarefas_task' }] };
    if (sql === PROBE_COUNT_SQL) return { rows: [{ name: 'tarefas_task', n: 4 }, { name: 'schema_seed', n: 0 }] };
    throw new Error(`unexpected sql ${sql}`);
  });
  const dirty = await probeWithPg(client, { phase: 'after', seedTables: ['schema_seed'] });
  assert.equal(dirty.currentDatabase, 'collab_app_test');
  assert.equal(dirty.activity[0].applicationName, 'other');
  assert.equal(dirty.activity[0].clientAddr, '127.0.0.1/32');
  assert.equal(dirty.externalDependents[0].name, 'outside_view');
  assert.equal(dirty.scopeCleared, false);
  assert.equal(dirty.seedsOk, false);
  const clean = fakePg((sql) => {
    if (sql === PROBE_DATABASE_SQL) return { rows: [{ current_database: 'collab_app_test' }] };
    if (sql === PROBE_ACTIVITY_SQL) return { rows: [] };
    if (sql === PROBE_SCOPE_SQL) return { rows: [{ name: 'tarefas_task' }, { name: 'schema_seed' }] };
    if (sql === PROBE_DEPENDENTS_SQL) return { rows: [] };
    if (sql === PROBE_COUNT_SQL) return { rows: [{ name: 'tarefas_task', n: 0 }, { name: 'schema_seed', n: 1 }] };
    throw new Error(`unexpected sql ${sql}`);
  });
  const after = await probeWithPg(clean, { phase: 'after', seedTables: ['schema_seed'] });
  assert.equal(after.scopeCleared, true);
  assert.equal(after.seedsOk, true);
  assert.equal(client.seen.some((sql) => /insert|update|delete|drop/iu.test(sql)), false);
});

test('receipt accepts two workers and refuses a broken topology', async () => {
  const refuse = async (workers, logName, onlineWorkers) => {
    const tree = benchTree();
    const box = harness(tree, path.join(tree.root, logName));
    await assert.rejects(() => box.run('migrate', {
      spawnSync: (cmd, args = [], opts = {}) => {
        const recorded = recordingSpawn(path.join(tree.root, logName))(cmd, args, opts);
        if (cmd === 'pm2' && args[0] === 'jlist') {
          return { status: 0, stdout: jlistOnline(workers), stderr: '' };
        }
        return recorded;
      },
    }), (error) => {
      assert.equal(error.receipt.ready, false);
      assert.equal(error.receipt.retainLock, true);
      assert.deepEqual(error.receipt.runtimeTopology, { expectedWorkers: 2, onlineWorkers });
      assert.equal(JSON.stringify(error.receipt).includes('workflowMemory'), false);
      assert.equal(JSON.stringify(error.receipt).includes('cmIntegrated'), false);
      assert.equal(JSON.stringify(error.receipt).includes('durable plan'), false);
      assert.equal(error.receipt.limits.some((line) => line.includes('does not prove durable integration')), true);
      assert.equal(JSON.stringify(error.receipt).includes(SECRET_URL), false);
      assert.equal(JSON.stringify(error.receipt).includes('cookie'), false);
      assert.equal(JSON.stringify(error.receipt).includes('bench_secret'), false);
      return true;
    });
  };

  await refuse([{ count: '2' }], 'one.ndjson', 1);
  await refuse([{ count: '2' }, { count: '1', pid: 4002 }], 'divergent.ndjson', 2);
  await refuse([{ count: undefined }, { count: undefined, pid: 4002 }], 'missing.ndjson', 2);

  const tree = benchTree();
  await assert.rejects(() => harness(tree, path.join(tree.root, 'invalid.ndjson')).run('migrate', {
    spawnSync: (cmd, args = [], opts = {}) => {
      if (cmd === 'pm2' && args[0] === 'jlist') return { status: 0, stdout: 'not-json', stderr: '' };
      if (cmd === 'pm2') return { status: 0, stdout: '', stderr: '' };
      return spawnSync(cmd, args, opts);
    },
  }), (error) => {
    assert.equal(error.receipt.ready, false);
    assert.equal(error.receipt.retainLock, true);
    assert.deepEqual(error.receipt.runtimeTopology, { expectedWorkers: 2, onlineWorkers: null });
    assert.equal(JSON.stringify(error.receipt).includes('workflowMemory'), false);
    return true;
  });

  const thrownTree = benchTree();
  await assert.rejects(() => harness(thrownTree, path.join(thrownTree.root, 'describe-throws.ndjson')).run('migrate', {
    pm2: {
      stop() {},
      restart() {},
      describe() {
        throw new Error('pm2 jlist failed\n    at defaultPm2 (/secret/stack.js:1:1)');
      },
    },
  }), (error) => {
    assert.equal(error.receipt.ready, false);
    assert.equal(error.receipt.retainLock, true);
    assert.deepEqual(error.receipt.runtimeTopology, { expectedWorkers: 2, onlineWorkers: null });
    assert.match(error.receipt.error, /pm2 jlist failed/);
    assert.equal(error.receipt.error.includes('at defaultPm2'), false);
    assert.equal(JSON.stringify(error.receipt).includes('workflowMemory'), false);
    return true;
  });
});

test('receipt stays free of the database url', () => {
  const source = readFileSync(new URL('./prepareBench.mjs', import.meta.url), 'utf8');
  assert.equal(source.includes('DROP DATABASE'), false);
  assert.equal(source.includes('DROP SCHEMA'), false);
  assert.equal(source.includes('TRUNCATE'), false);
});

// --- rt227: the bench mode without the alpha ---------------------------------------------------------------------

function modeRun(noAlpha, previousNoAlpha, tree, logFile) {
  const box = harness(tree, logFile);
  const script = path.join(tree.release, 'dist', 'local', '_102034_', 'l1', 'scripts', 'migrate.js');
  return box.run('migrate', {
    noAlpha,
    priorMigrate: { ok: true, script, database: 'collab_app_test', projectId: '102047' },
    runSeed: (info) => {
      box.seedArgv.push(info.argv);
      return { manifestFile: '/etc/collab/local-tests/102047.json', manifest: { ...manifest(), noAlpha }, previousNoAlpha };
    },
  }).then((receipt) => ({ receipt, box }));
}

const pm2Calls = (logFile) => readLog(logFile).filter((row) => row.cmd === 'pm2').map((row) => row.args[0]);

test('--no-alpha reaches the seed, the receipt says the mode, and the app restarts when the mode was the other', async () => {
  const tree = benchTree();
  const logFile = path.join(tree.root, 'log.ndjson');
  const { receipt, box } = await modeRun(true, false, tree, logFile);
  assert.equal(box.seedArgv[0].includes('--no-alpha'), true);
  assert.deepEqual(receipt.benchMode, { noAlpha: true });
  assert.equal(receipt.modeRestarted, true);
  // No DDL here: the restart is the mode's own.
  assert.equal(receipt.migrate.executed, false);
  assert.deepEqual(pm2Calls(logFile), ['restart', 'jlist']);
});

test('a prepare without the option after one with it goes back to the normal mode and restarts', async () => {
  const tree = benchTree();
  const logFile = path.join(tree.root, 'log.ndjson');
  const { receipt, box } = await modeRun(false, true, tree, logFile);
  assert.equal(box.seedArgv[0].includes('--no-alpha'), false);
  assert.deepEqual(receipt.benchMode, { noAlpha: false });
  assert.equal(receipt.modeRestarted, true);
  assert.deepEqual(pm2Calls(logFile), ['restart', 'jlist']);
});

test('the same mode twice does not restart the app', async () => {
  for (const mode of [true, false]) {
    const tree = benchTree();
    const logFile = path.join(tree.root, 'log.ndjson');
    const { receipt } = await modeRun(mode, mode, tree, logFile);
    assert.deepEqual(receipt.benchMode, { noAlpha: mode });
    assert.equal(receipt.modeRestarted, false);
    assert.deepEqual(pm2Calls(logFile), ['jlist']);
  }
});

test('with a DDL the mode change does not add a second restart', async () => {
  const tree = benchTree();
  const logFile = path.join(tree.root, 'log.ndjson');
  const box = harness(tree, logFile);
  const receipt = await box.run('migrate', {
    noAlpha: true,
    runSeed: () => ({ manifestFile: '/etc/collab/local-tests/102047.json', manifest: { ...manifest(), noAlpha: true }, previousNoAlpha: false }),
  });
  assert.equal(receipt.modeRestarted, true);
  assert.deepEqual(pm2Calls(logFile), ['stop', 'restart', 'jlist']);
});

test('a manifest that does not carry the requested mode fails the prepare', async () => {
  const tree = benchTree();
  const logFile = path.join(tree.root, 'log.ndjson');
  const box = harness(tree, logFile);
  await assert.rejects(() => box.run('migrate', { noAlpha: true }), /did not record the requested mode/);
});

test('--no-alpha on a bench that cannot be seeded is refused before anything is touched', async () => {
  const tree = benchTree({ noOnboarding: true });
  const logFile = path.join(tree.root, 'log.ndjson');
  const box = harness(tree, logFile);
  await assert.rejects(() => box.run('migrate', { noAlpha: true }), /--no-alpha needs a seeded bench/);
  assert.deepEqual(readLog(logFile).filter((row) => row.cmd === 'pm2'), []);
});

test('--authority of the tester reaches the seed on top of the L4 actors', async () => {
  const tree = benchTree();
  const logFile = path.join(tree.root, 'log.ndjson');
  const box = harness(tree, logFile);
  const script = path.join(tree.release, 'dist', 'local', '_102034_', 'l1', 'scripts', 'migrate.js');
  await box.run('migrate', {
    extraAuthorities: ['responsavel=monitor:admin', 'membro=repoHost:admin'],
    priorMigrate: { ok: true, script, database: 'collab_app_test', projectId: '102047' },
    runSeed: (info) => {
      box.seedArgv.push(info.argv);
      return { manifestFile: '/etc/collab/local-tests/102047.json', manifest: manifest(), previousNoAlpha: false };
    },
  });
  const pairs = box.seedArgv[0].flatMap((arg, index, all) => (arg === '--authority' ? [all[index + 1]] : []));
  assert.equal(pairs.includes('responsavel=monitor:admin'), true);
  assert.equal(pairs.includes('membro=repoHost:admin'), true);
});

const NAMED_ACCESS = accessDefsActors([{ actorId: 'actorA', kind: 'internal', personEntity: 'Alpha', title: 'Actor A' }]);
const NAMED_L4 = { modules: ['modA'], steps: [{ 'l4/modA/access.defs.ts': NAMED_ACCESS, 'l4/modA/module.defs.ts': moduleDefs('Module A') }] };
const ROLE_NAMES_SAMPLE = { modA: { title: 'Module A', actors: { actorA: 'Actor A' } } };

function seedMdm() {
  return {
    organizationKey: 'org-bench',
    companyMdmId: 'company-1',
    cmOrgId: 'runtime-test:102047',
    personas: [
      { alias: 'responsavel', email: 'responsavel.102047@runtime.test', name: 'Bench responsible', sub: 'local-test:102047:responsavel', personMdmId: 'mdm-r' },
      { alias: 'membro', email: 'membro.102047@runtime.test', name: 'Bench member', sub: 'local-test:102047:membro', personMdmId: 'mdm-m' },
      { alias: 'semPapel', email: 'semPapel.102047@runtime.test', name: 'Bench no role', sub: 'local-test:102047:semPapel', personMdmId: 'mdm-s' },
    ],
  };
}

function seedCm() {
  return {
    storagePrefix: 'desenv_',
    personas: [
      { alias: 'responsavel', email: 'responsavel.102047@runtime.test', sub: 'local-test:102047:responsavel', cmUserId: 'cm-r' },
      { alias: 'membro', email: 'membro.102047@runtime.test', sub: 'local-test:102047:membro', cmUserId: 'cm-m' },
      { alias: 'semPapel', email: 'semPapel.102047@runtime.test', sub: 'local-test:102047:semPapel', cmUserId: 'cm-s' },
    ],
  };
}

test('an authority the L4 already issued is not stacked, and runSeed receives roleNames', async () => {
  const tree = benchTree({ noOnboarding: true, organization: true, l4: NAMED_L4 });
  const logFile = path.join(tree.root, 'log.ndjson');
  const box = harness(tree, logFile);
  let seen;
  const receipt = await box.run('migrate', {
    extraAuthorities: ['responsavel=modA:actorA', 'semPapel=modB:actorB', 'semPapel=modB:actorB'],
    priorMigrate: {
      ok: true,
      script: path.join(tree.release, 'dist', 'local', '_102034_', 'l1', 'scripts', 'migrate.js'),
      database: 'collab_app_test',
      projectId: '102047',
    },
    runSeed: (info) => {
      seen = info;
      return { manifestFile: '/etc/collab/local-tests/102047.json', manifest: manifest(), previousNoAlpha: false };
    },
  });
  const pairs = seen.argv.flatMap((arg, index, all) => (arg === '--authority' ? [all[index + 1]] : []));
  assert.deepEqual(pairs, [
    'responsavel=modA:actorA', 'membro=modA:actorA', 'semPapel=modB:actorB', 'semPapel=modB:actorB',
  ]);
  assert.throws(() => authoritiesByAlias(pairs), /repeated/);
  assert.deepEqual(seen.roleNames, ROLE_NAMES_SAMPLE);
  assert.equal(receipt.seed.ok, true);
  assert.deepEqual(receipt.seed.modulesWithoutTitle, []);
});

test('runOnVm receives the same roleNames and keeps the L4 authority once', async () => {
  const tree = benchTree({ noOnboarding: true, organization: true, l4: NAMED_L4 });
  const logFile = path.join(tree.root, 'log.ndjson');
  const box = harness(tree, logFile);
  const manifestDir = path.join(tree.root, 'manifests');
  const baseSpawn = recordingSpawn(logFile);
  const receipt = await box.run('migrate', {
    manifestDir,
    extraAuthorities: ['responsavel=modA:actorA'],
    priorMigrate: {
      ok: true,
      script: path.join(tree.release, 'dist', 'local', '_102034_', 'l1', 'scripts', 'migrate.js'),
      database: 'collab_app_test',
      projectId: '102047',
    },
    runSeed: undefined,
    spawnSync: (cmd, args = [], opts = {}) => {
      const text = args.map(String).join(' ');
      if (cmd === 'node' && text.includes('seedLocalTest.js')) return { status: 0, stdout: `${JSON.stringify(seedMdm())}\n`, stderr: '' };
      if (cmd === 'node' && text.includes('seedLocalTestCm.mjs')) return { status: 0, stdout: `${JSON.stringify(seedCm())}\n`, stderr: '' };
      return baseSpawn(cmd, args, opts);
    },
  });
  assert.equal(receipt.ok, true);
  const saved = JSON.parse(readFileSync(path.join(manifestDir, '102047.json'), 'utf8'));
  assert.deepEqual(saved.roleNames, ROLE_NAMES_SAMPLE);
  assert.deepEqual(saved.personas.responsavel.authorities, ['modA:actorA']);
  assert.deepEqual(saved.personas.membro.authorities, ['modA:actorA']);
  assert.deepEqual(receipt.seed.modulesWithoutTitle, []);
});
