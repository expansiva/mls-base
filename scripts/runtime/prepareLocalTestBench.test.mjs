import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { dispatch } from '../../tools/lima/sessionVm.mjs';
import { withLimaOperation } from '../../tools/lima/session.mjs';
import {
  SSH_ALIAS,
  authoritiesByAlias,
  buildManifest,
  hostMain,
  inspectSlot,
  parseArgs,
  publicSummary,
  remoteShellCommand,
  runOnVm,
  sshArgs,
} from './prepareLocalTestBench.mjs';

const SECRET = 'pg-secret-do-not-print';

function mdmFragment() {
  return {
    organizationKey: 'org-bench',
    companyMdmId: 'company-1',
    cmOrgId: 'runtime-test:102047',
    personas: [
      {
        alias: 'responsavel',
        email: 'responsavel.102047@runtime.test',
        name: 'Bench responsible',
        sub: 'local-test:102047:responsavel',
        personMdmId: 'mdm-r',
      },
      {
        alias: 'membro',
        email: 'membro.102047@runtime.test',
        name: 'Bench member',
        sub: 'local-test:102047:membro',
        personMdmId: 'mdm-m',
      },
      {
        alias: 'semPapel',
        email: 'semPapel.102047@runtime.test',
        name: 'Bench no role',
        sub: 'local-test:102047:semPapel',
        personMdmId: 'mdm-s',
      },
    ],
  };
}

function cmFragment() {
  return {
    storagePrefix: 'desenv_',
    personas: [
      { alias: 'responsavel', email: 'responsavel.102047@runtime.test', sub: 'local-test:102047:responsavel', cmUserId: 'cm-r' },
      { alias: 'membro', email: 'membro.102047@runtime.test', sub: 'local-test:102047:membro', cmUserId: 'cm-m' },
      { alias: 'semPapel', email: 'semPapel.102047@runtime.test', sub: 'local-test:102047:semPapel', cmUserId: 'cm-s' },
    ],
  };
}

function fixture(projectId = '102047', opts = {}) {
  const base = mkdtempSync(path.join(tmpdir(), 'bench-'));
  const release = path.join(base, 'releases', '20261018120000');
  mkdirSync(path.join(release, 'dist', 'local', '_102034_', 'l1', 'scripts'), { recursive: true });
  writeFileSync(path.join(release, 'dist', 'local', '_102034_', 'l1', 'scripts', 'seedLocalTest.js'), '// seed\n');
  writeFileSync(path.join(release, 'config.json'), JSON.stringify({
    defaultProjectId: opts.defaultProjectId ?? projectId,
    projects: { [projectId]: { type: 'client' }, '102034': { type: 'master backend' } },
  }));
  mkdirSync(path.join(base, 'scripts', 'runtime'), { recursive: true });
  writeFileSync(path.join(base, 'scripts', 'runtime', 'seedLocalTestCm.mjs'), '// cm\n');
  writeFileSync(path.join(base, '.env'), `PGUSER=bench\nPGPASSWORD=${SECRET}\nPGHOST=127.0.0.1\nPGPORT=5432\n`);
  const alias = path.join(base, `current-${projectId}`);
  symlinkSync(release, alias);
  const port = 2000 + Number(projectId.slice(-3));
  mkdirSync(path.join(base, 'pm2.apps.d'), { recursive: true });
  const cwd = opts.cwd ?? alias;
  const slotId = opts.slotId ?? projectId;
  writeFileSync(
    path.join(base, 'pm2.apps.d', `app${port}.config.js`),
    `cwd: ${JSON.stringify(cwd)},\nCOLLAB_PROJECT_ID: ${JSON.stringify(slotId)},\n`,
  );
  const cmRoot = path.join(base, 'cm');
  mkdirSync(cmRoot, { recursive: true });
  return { base, release, alias, cmRoot, port };
}

function spawner(calls, failAt) {
  return (bin, args, opts) => {
    calls.push({ bin, args, cwd: opts.cwd, env: opts.env });
    const joined = JSON.stringify(args);
    if (joined.includes(SECRET) || joined.includes('cookieKey')) {
      throw new Error('seed argv contains a secret');
    }
    if (failAt && calls.length === failAt) return { status: 1, stdout: '', stderr: 'cm down' };
    const fragment = String(args[0]).endsWith('seedLocalTest.js') ? mdmFragment() : cmFragment();
    return { status: 0, stdout: `${JSON.stringify(fragment)}\n`, stderr: '' };
  };
}

test('recusa host, publish e projeto incoerente antes de qualquer ssh', () => {
  assert.throws(() => parseArgs(['--project', '102047', '--runtime-root', '/r', '--cm-root', '/c', '--host', 'evil']), /unknown argument --host/);
  assert.throws(() => parseArgs(['--publish', '--project', '102047', '--runtime-root', '/r', '--cm-root', '/c']), /unknown argument --publish/);
  assert.throws(() => parseArgs(['--project', 'x', '--runtime-root', '/r', '--cm-root', '/c']), /project id/);
  const args = sshArgs('102047', "/tmp/o'brien", '/cm');
  assert.equal(args[0], SSH_ALIAS);
  assert.equal(args.length, 2);
  assert.match(args[1], /LOCAL_TEST_BENCH_ROLE=remote/);
  assert.match(args[1], /'\\''/);
  assert.equal(args[1].includes(SECRET), false);
  assert.equal(remoteShellCommand('102047', '/r', '/c').includes('cookieKey'), false);
});

test('recusa slot e projeto incoerentes antes dos seeds', () => {
  const box = fixture();
  const calls = [];
  writeFileSync(path.join(box.release, 'config.json'), JSON.stringify({
    defaultProjectId: '102056',
    projects: { '102047': { type: 'client' } },
  }));
  assert.throws(() => runOnVm({
    argv: ['--project', '102047', '--runtime-root', box.release, '--cm-root', box.cmRoot],
    spawnSync: spawner(calls),
    manifestDir: path.join(box.base, 'manifests'),
  }), /release config is not project/);
  writeFileSync(path.join(box.release, 'config.json'), JSON.stringify({
    defaultProjectId: '102047',
    projects: { '102047': { type: 'client' } },
  }));
  writeFileSync(
    path.join(box.base, 'pm2.apps.d', 'app2047.config.js'),
    `cwd: ${JSON.stringify(box.alias)},\nCOLLAB_PROJECT_ID: ${JSON.stringify('102056')},\n`,
  );
  assert.throws(() => runOnVm({
    argv: ['--project', '102047', '--runtime-root', box.alias, '--cm-root', box.cmRoot],
    spawnSync: spawner(calls),
    manifestDir: path.join(box.base, 'manifests'),
  }), /slot project/);
  assert.equal(calls.length, 0);
  rmSync(box.base, { recursive: true, force: true });
});

test('falha do cm não publica nem apaga o manifesto anterior', () => {
  const box = fixture();
  const dir = path.join(box.base, 'manifests');
  mkdirSync(dir);
  const file = path.join(dir, '102047.json');
  const previous = `${JSON.stringify({ schema: 1, cookieKey: 'k'.repeat(32), keep: true })}\n`;
  writeFileSync(file, previous);
  const calls = [];
  let caught;
  try {
    runOnVm({
      argv: ['--project', '102047', '--runtime-root', box.alias, '--cm-root', box.cmRoot],
      spawnSync: spawner(calls, 2),
      manifestDir: dir,
    });
  } catch (error) {
    caught = error;
  }
  assert.match(caught.message, /cm down/);
  assert.equal(caught.resume, 'cm');
  assert.equal(calls.length, 2);
  assert.equal(readFileSync(file, 'utf8'), previous);
  assert.equal(JSON.stringify(calls.map((call) => call.args)).includes(SECRET), false);
  assert.match(calls[0].env.DATABASE_URL_TEST, /collab_app_test/);
  assert.equal(Object.prototype.hasOwnProperty.call(calls[1].env, 'DATABASE_URL_TEST'), false);
  rmSync(box.base, { recursive: true, force: true });
});

test('102056 usa o seed sem papel de módulo', () => {
  const box = fixture('102056');
  const personas = ['responsavel', 'membro', 'semPapel'].map((alias) => ({
    alias,
    email: `${alias}.102056@runtime.test`,
    name: { responsavel: 'Bench responsible', membro: 'Bench member', semPapel: 'Bench no role' }[alias],
    sub: `local-test:102056:${alias}`,
    personMdmId: `mdm-${alias}`,
  }));
  const spawn = (bin, args) => {
    const script = String(args[0]);
    if (script.endsWith('seedLocalTest.js')) {
      assert.equal(args.includes('--member-role'), false);
      return { status: 0, stdout: `${JSON.stringify({ organizationKey: 'org-102056', companyMdmId: 'company-102056', cmOrgId: 'runtime-test:102056', personas })}\n`, stderr: '' };
    }
    return {
      status: 0,
      stdout: `${JSON.stringify({
        storagePrefix: 'desenv_',
        personas: personas.map((persona) => ({
          alias: persona.alias, email: persona.email, sub: persona.sub, cmUserId: `cm-${persona.alias}`,
        })),
      })}\n`,
      stderr: '',
    };
  };
  const result = runOnVm({
    argv: ['--project', '102056', '--runtime-root', box.release, '--cm-root', box.cmRoot],
    spawnSync: spawn,
    manifestDir: path.join(box.base, 'manifests'),
    randomBytes: () => Buffer.from('c'.repeat(32)),
  });
  assert.equal(result.manifest.companyMdmId, 'company-102056');
  assert.equal(result.manifest.organizationKey, 'org-102056');
  assert.equal(result.manifest.personas.membro.cmUserId, 'cm-membro');
  // A release with onboarding gets no --authority: the three people carry none.
  assert.deepEqual(Object.keys(result.manifest.personas), ['responsavel', 'membro', 'semPapel']);
  for (const alias of ['responsavel', 'membro', 'semPapel']) assert.deepEqual(result.manifest.personas[alias].authorities, []);
  assert.equal(result.manifestFile.endsWith('/102056.json'), true);
  rmSync(box.base, { recursive: true, force: true });
});

test('o manifesto usa o escopo resolvido pelo seed no diretório de projetos do slot', (t) => {
  const box = fixture();
  t.after(() => rmSync(box.base, { recursive: true, force: true }));
  const projectFilesDir = path.join(box.base, 'project-files');
  const app = path.join(box.base, 'pm2.apps.d', 'app2047.config.js');
  writeFileSync(app, `${readFileSync(app, 'utf8')}CBE_PROJECT_FILES_DIR: ${JSON.stringify(projectFilesDir)},\n`);
  const result = runOnVm({
    argv: ['--project', '102047', '--runtime-root', box.release, '--cm-root', box.cmRoot, '--no-alpha'],
    spawnSync: (bin, args, options) => {
      if (String(args[0]).endsWith('seedLocalTest.js')) {
        assert.equal(options.env.CBE_PROJECT_FILES_DIR, projectFilesDir);
        return { status: 0, stdout: JSON.stringify({ ...mdmFragment(), cmOrgId: 'fixture-org' }) };
      }
      return { status: 0, stdout: JSON.stringify(cmFragment()) };
    },
    manifestDir: path.join(box.base, 'manifests'),
  });
  assert.equal(result.manifest.cmOrgId, 'fixture-org');
  assert.equal(result.manifest.organizationKey, 'org-bench');
  assert.equal(result.manifest.noAlpha, true);
  assert.equal(statSync(result.manifestFile).mode & 0o777, 0o600);
});

test('reexecução conserva a chave e a saída não traz cookie nem senha', () => {
  const box = fixture();
  const dir = path.join(box.base, 'manifests');
  const argv = ['--project', '102047', '--runtime-root', box.release, '--cm-root', box.cmRoot];
  const first = runOnVm({ argv, spawnSync: spawner([]), manifestDir: dir, randomBytes: () => Buffer.from('a'.repeat(32)) });
  const saved = JSON.parse(readFileSync(first.manifestFile, 'utf8'));
  assert.equal(saved.schema, 1);
  assert.equal(saved.scope, 'lima');
  assert.equal(saved.cmTarget, 'http://127.0.0.1:8180');
  assert.equal(saved.cmOrgId, 'runtime-test:102047');
  assert.deepEqual(saved.allowedOrigins, [`http://localhost:${box.port}`, `http://127.0.0.1:${box.port}`]);
  assert.equal(saved.personas.responsavel.personMdmId, 'mdm-r');
  assert.equal(saved.personas.membro.cmUserId, 'cm-m');
  assert.ok(Buffer.byteLength(saved.cookieKey) >= 32);
  assert.equal((statSync(first.manifestFile).mode & 0o777), 0o600);
  assert.equal(first.summary.includes(saved.cookieKey), false);
  assert.equal(first.summary.includes(SECRET), false);
  const second = runOnVm({
    argv,
    spawnSync: spawner([]),
    manifestDir: dir,
    randomBytes: () => Buffer.from('b'.repeat(32)),
  });
  const again = JSON.parse(readFileSync(second.manifestFile, 'utf8'));
  assert.equal(again.cookieKey, saved.cookieKey);
  assert.equal(again.personas.responsavel.cmUserId, saved.personas.responsavel.cmUserId);
  assert.throws(() => buildManifest({
    projectId: '102047',
    mdm: mdmFragment(),
    cm: cmFragment(),
    cookieKey: saved.cookieKey,
    origins: ['http://*', `http://127.0.0.1:${box.port}`],
  }), /allowedOrigins/);
  assert.throws(() => publicSummary({ ...saved, organizationKey: 'has-DATABASE_URL' }, first.manifestFile), /leak/);
  rmSync(box.base, { recursive: true, force: true });
});

function sshFakeSource() {
  return `#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const stdin = Buffer.concat(chunks);
const argv = process.argv.slice(2);
const remote = argv[argv.length - 1] || '';
appendFileSync(process.env.LIMA_SSH_LOG, JSON.stringify({ bench: stdin.includes('prepare the lima bench'), remote }) + '\\n');
if (stdin.includes('export async function dispatch')) {
  const quoted = remote.slice('node --input-type=module - '.length);
  const json = quoted.startsWith("'") ? quoted.slice(1, -1).replaceAll("'\\\\''", "'") : quoted;
  const child = spawn(process.execPath, ['--input-type=module', '-', json], { stdio: ['pipe', 'inherit', 'inherit'] });
  child.stdin.end(stdin);
  child.on('close', (code) => process.exit(code ?? 1));
} else if (stdin.includes('prepare the lima bench')) {
  if (process.env.LIMA_BENCH_FAIL === '1') {
    process.stderr.write('ssh-bench-failed\\n');
    process.exit(1);
  }
  const body = process.env.LIMA_BENCH_STDOUT || 'manifest: /etc/collab/local-tests/102047.json\\nprojectId: 102047\\n';
  process.stdout.write(body);
  process.exit(0);
} else {
  process.stderr.write('ssh fake: unknown payload\\n');
  process.exit(1);
}
`;
}

function limaBox(name) {
  const root = mkdtempSync(path.join(tmpdir(), name));
  const sshConfig = path.join(root, 'ssh_config');
  const stateDir = path.join(root, 'state');
  const lockPath = path.join(root, 'lima.lock');
  const sshLog = path.join(root, 'ssh.log');
  const sshBin = path.join(root, 'ssh');
  writeFileSync(sshConfig, 'Host lima-ubuntu24\n  HostName 127.0.0.1\n');
  writeFileSync(sshBin, sshFakeSource(), { mode: 0o755 });
  writeFileSync(path.join(root, '.env'), `PUBLISH_LOCAL_SSH_CONFIG=${sshConfig}\n`);
  const env = {
    ...process.env,
    HOME: root,
    LIMA_PROJECT_ROOT: root,
    LIMA_STATE_DIR: stateDir,
    LIMA_LOCK_PATH: lockPath,
    LIMA_SSH_BIN: sshBin,
    LIMA_SSH_LOG: sshLog,
    LIMA_BENCH_FAIL: '',
    LIMA_SESSION: 'campanha',
  };
  delete env.LOCAL_TEST_BENCH_ROLE;
  return { root, lockPath, sshLog, sshBin, env, stateDir };
}

test('caminho remoto real aguarda o retorno e publica o resumo sem cookie', async () => {
  const box = fixture();
  const dir = path.join(box.base, 'manifests');
  mkdirSync(dir);
  const marker = path.join(box.base, 'seed-ran');
  const seedJs = path.join(box.release, 'dist', 'local', '_102034_', 'l1', 'scripts', 'seedLocalTest.js');
  writeFileSync(seedJs, `require('node:fs').writeFileSync(${JSON.stringify(marker)}, '1');\nprocess.stdout.write(${JSON.stringify(`${JSON.stringify(mdmFragment())}\n`)});\n`);
  writeFileSync(
    path.join(box.base, 'scripts', 'runtime', 'seedLocalTestCm.mjs'),
    `process.stdout.write(${JSON.stringify(`${JSON.stringify(cmFragment())}\n`)});\n`,
  );
  const script = new URL('./prepareLocalTestBench.mjs', import.meta.url).pathname;
  const lockPath = path.join(box.base, 'lima.lock');
  const denied = spawnSync(process.execPath, [
    script, '--project', '102047', '--runtime-root', box.alias, '--cm-root', box.cmRoot,
  ], {
    encoding: 'utf8',
    env: { ...process.env, LOCAL_TEST_BENCH_ROLE: 'remote', LOCAL_TEST_BENCH_MANIFEST_DIR: dir },
  });
  assert.equal(denied.status, 1);
  assert.match(denied.stderr, /lima operation is required before seed/);
  assert.equal(denied.stderr.includes('cookieKey'), false);
  assert.equal(existsSyncMarker(marker), false);
  const acquired = await dispatch({
    op: 'acquire', session: 'campanha', projectId: '102047', origin: 'test', lockPath,
  });
  const begun = await dispatch({
    op: 'beginOperation', ownerId: acquired.ownerId, name: 'prepare-local-bench', phase: 'preparing', lockPath,
  });
  const result = spawnSync(process.execPath, [
    script, '--project', '102047', '--runtime-root', box.alias, '--cm-root', box.cmRoot,
  ], {
    encoding: 'utf8',
    env: {
      ...process.env,
      LOCAL_TEST_BENCH_ROLE: 'remote',
      LOCAL_TEST_BENCH_MANIFEST_DIR: dir,
      LIMA_OWNER_ID: acquired.ownerId,
      LIMA_OPERATION_ID: begun.operationId,
      LIMA_LOCK_PATH: lockPath,
    },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal((result.stderr ?? '').includes('then is not a function'), false);
  assert.equal(result.stdout.includes(acquired.ownerId), false);
  assert.match(result.stdout, /^manifest: /);
  assert.equal(result.stdout.includes('cookieKey'), false);
  assert.equal(result.stdout.includes(SECRET), false);
  const saved = JSON.parse(readFileSync(path.join(dir, '102047.json'), 'utf8'));
  assert.equal(saved.personas.responsavel.personMdmId, 'mdm-r');
  assert.equal(saved.personas.membro.cmUserId, 'cm-m');
  assert.equal((statSync(path.join(dir, '102047.json')).mode & 0o777), 0o600);
  const held = await dispatch({ op: 'status', ownerId: acquired.ownerId, lockPath });
  assert.equal(held.owned, true);
  assert.equal(held.operations.length, 1);
  rmSync(box.base, { recursive: true, force: true });
});

function existsSyncMarker(file) {
  try {
    readFileSync(file);
    return true;
  } catch {
    return false;
  }
}

test('entrada direta do host: exit 0 com o resumo e exit 1 com a falha', () => {
  const script = new URL('./prepareLocalTestBench.mjs', import.meta.url).pathname;
  const argv = [script, '--project', '102047', '--runtime-root', '/rel', '--cm-root', '/cm', '--lima-session', 'campanha'];
  const summary = 'manifest: /etc/collab/local-tests/102047.json\nprojectId: 102047\n';
  const ok = limaBox('rt89-ssh-ok-');
  const fail = limaBox('rt89-ssh-fail-');
  const baseEnv = { ...process.env };
  delete baseEnv.LOCAL_TEST_BENCH_ROLE;
  const okRun = spawnSync(process.execPath, argv, {
    encoding: 'utf8',
    env: { ...baseEnv, ...ok.env, LIMA_BENCH_STDOUT: summary },
  });
  assert.equal(okRun.status, 0, okRun.stderr);
  assert.equal(okRun.stdout, summary);
  assert.equal(okRun.stdout.includes('cookieKey'), false);
  assert.equal(okRun.stdout.includes('ownerId'), false);
  assert.equal(existsSyncMarker(ok.lockPath), false);
  const failRun = spawnSync(process.execPath, argv, {
    encoding: 'utf8',
    env: { ...baseEnv, ...fail.env, LIMA_BENCH_FAIL: '1' },
  });
  assert.equal(failRun.status, 1);
  assert.match(failRun.stderr, /ssh-bench-failed/);
  assert.equal(failRun.stderr.includes('ownerId'), false);
  const retained = JSON.parse(readFileSync(fail.lockPath, 'utf8'));
  assert.equal(retained.phase, 'failed');
  assert.equal(retained.operations.length, 1);
  rmSync(ok.root, { recursive: true, force: true });
  rmSync(fail.root, { recursive: true, force: true });
});

test('--authority vai ao manifesto por persona (não ao seed do mdm) e o inválido recusa no host', () => {
  const box = fixture();
  const calls = [];
  const items = ['responsavel=modA:actor', 'responsavel=modB:other', 'membro=modA:actor'];
  const argv = ['--project', '102047', '--runtime-root', box.alias, '--cm-root', box.cmRoot, ...items.flatMap((item) => ['--authority', item])];
  assert.deepEqual(parseArgs(argv).authorities, items);
  const result = runOnVm({ argv, spawnSync: spawner(calls), manifestDir: path.join(box.base, 'manifests') });
  assert.equal(calls.some((call) => call.args.includes('--authority')), false);
  assert.deepEqual(result.manifest.personas.responsavel.authorities, ['modA:actor', 'modB:other']);
  assert.deepEqual(result.manifest.personas.membro.authorities, ['modA:actor']);
  assert.deepEqual(result.manifest.personas.semPapel.authorities, []);
  assert.match(sshArgs('102047', '/r', '/c', [], undefined, items)[1], /'--authority' 'responsavel=modA:actor' '--authority' 'responsavel=modB:other' '--authority' 'membro=modA:actor'/);
  const plain = runOnVm({
    argv: ['--project', '102047', '--runtime-root', box.alias, '--cm-root', box.cmRoot],
    spawnSync: spawner([]),
    manifestDir: path.join(box.base, 'manifests2'),
  });
  assert.deepEqual(plain.manifest.personas.responsavel.authorities, []);
  assert.deepEqual(plain.manifest.personas.membro.authorities, []);
  assert.deepEqual(plain.manifest.personas.semPapel.authorities, []);
  for (const bad of ['gerente=modA:actor', 'responsavel', 'responsavel=modA', 'responsavel=modA:', '=modA:actor', 'responsavel=modA:actor:x']) {
    assert.throws(
      () => parseArgs(['--project', '102047', '--runtime-root', '/r', '--cm-root', '/c', '--authority', bad]),
      /not <alias>=<moduleId>:<actorId>/,
    );
  }
  assert.throws(() => authoritiesByAlias(['responsavel=modA:actor', 'responsavel=modA:actor']), /repeated/);
  rmSync(box.base, { recursive: true, force: true });
});

test('--member-role válido chega ao seed e o inválido recusa no host', async () => {
  const box = fixture();
  const calls = [];
  const role = 'tarefas.Participante';
  const argv = ['--project', '102047', '--member-role', role, '--runtime-root', box.alias, '--cm-root', box.cmRoot];
  runOnVm({ argv, spawnSync: spawner(calls), manifestDir: path.join(box.base, 'manifests') });
  assert.equal(calls[0].bin, 'node');
  assert.deepEqual(calls[0].args.slice(1), ['--member-role', role]);
  assert.match(sshArgs('102047', '/r', '/c', [role])[1], /'--member-role' 'tarefas\.Participante'/);
  assert.throws(
    () => parseArgs(['--project', '102047', '--runtime-root', '/r', '--cm-root', '/c', '--member-role', 'tarefas.membro']),
    /not <moduleId>\.<Tipo>/,
  );
  let spawned = false;
  await assert.rejects(() => hostMain(
    ['--project', '102047', '--runtime-root', '/r', '--cm-root', '/c', '--member-role', '1bad.Role'],
    () => { spawned = true; return { status: 0, stdout: '', stderr: '' }; },
  ), /not <moduleId>\.<Tipo>/);
  assert.equal(spawned, false);
  rmSync(box.base, { recursive: true, force: true });
});

test('o host só chama ssh lima-ubuntu24 e recusa stdout com cookie', async () => {
  const box = limaBox('rt89-host-');
  let seen;
  await hostMain(
    ['--project', '102047', '--runtime-root', '/rel', '--cm-root', '/cm'],
    (cmd, args) => {
      seen = { cmd, args };
      return { status: 0, stdout: 'manifest: /etc/collab/local-tests/102047.json\nprojectId: 102047\n', stderr: '' };
    },
    { env: box.env, sshBin: box.sshBin, lockPath: box.lockPath },
  );
  assert.equal(seen.cmd, box.sshBin);
  assert.equal(seen.args[0], SSH_ALIAS);
  assert.match(seen.args[1], /LIMA_OPERATION_ID=/);
  assert.equal(seen.args[1].includes('cookieKey'), false);
  const other = limaBox('rt89-cookie-');
  await assert.rejects(() => hostMain(
    ['--project', '102047', '--runtime-root', '/rel', '--cm-root', '/cm'],
    () => ({ status: 0, stdout: 'cookieKey=abc\n', stderr: '' }),
    { env: other.env, sshBin: other.sshBin, lockPath: other.lockPath },
  ), /secret/);
  const retained = JSON.parse(readFileSync(other.lockPath, 'utf8'));
  assert.equal(retained.phase, 'failed');
  rmSync(box.root, { recursive: true, force: true });
  rmSync(other.root, { recursive: true, force: true });
});

test('standalone encerra a reserva temporária e a composição não reabre a operação', async () => {
  const box = limaBox('rt89-compose-');
  const calls = [];
  const profile = await profileOf(box);
  const { beginSession } = await import('../../tools/lima/session.mjs');
  await beginSession(profile, 'campanha', '102047', { sshBin: box.sshBin, lockPath: box.lockPath, env: box.env });
  await withLimaOperation(profile, {
    session: 'campanha', projectId: '102047', name: 'prepare', phase: 'preparing',
  }, async () => {
    await hostMain(
      ['--project', '102047', '--runtime-root', '/rel', '--cm-root', '/cm', '--lima-session', 'campanha'],
      (cmd, args) => {
        calls.push(args[0]);
        return { status: 0, stdout: 'manifest: /etc/collab/local-tests/102047.json\nprojectId: 102047\n', stderr: '' };
      },
      { env: box.env, sshBin: box.sshBin, lockPath: box.lockPath },
    );
  }, { sshBin: box.sshBin, lockPath: box.lockPath, env: box.env });
  const log = readFileSync(box.sshLog, 'utf8');
  assert.equal(log.split('beginOperation').length - 1, 1);
  assert.equal(calls.length, 1);
  const held = JSON.parse(readFileSync(box.lockPath, 'utf8'));
  assert.equal(held.session, 'campanha');
  assert.equal(held.operations.length, 0);
  const stranger = limaBox('rt89-other-');
  stranger.env.LIMA_LOCK_PATH = box.lockPath;
  let seeded = false;
  await assert.rejects(() => hostMain(
    ['--project', '102047', '--runtime-root', '/rel', '--cm-root', '/cm', '--lima-session', 'outra'],
    () => { seeded = true; return { status: 0, stdout: '', stderr: '' }; },
    { env: stranger.env, sshBin: stranger.sshBin, lockPath: box.lockPath },
  ), /session busy/);
  assert.equal(seeded, false);
  assert.equal(JSON.parse(readFileSync(box.lockPath, 'utf8')).ownerId, held.ownerId);
  rmSync(box.root, { recursive: true, force: true });
  rmSync(stranger.root, { recursive: true, force: true });
});

async function profileOf(box) {
  const { resolveLocalProfile } = await import('../../tools/lima/session.mjs');
  return resolveLocalProfile(box.root, box.env);
}

test('--no-alpha vai ao manifesto como noAlpha, sem a opção grava false, e o modo anterior volta no resultado', () => {
  const box = fixture();
  const argv = ['--project', '102047', '--runtime-root', box.alias, '--cm-root', box.cmRoot];
  assert.equal(parseArgs(argv).noAlpha, false);
  assert.equal(parseArgs([...argv, '--no-alpha']).noAlpha, true);
  assert.match(sshArgs('102047', '/r', '/c', [], undefined, [], true)[1], /'--no-alpha'/);
  assert.equal(sshArgs('102047', '/r', '/c')[1].includes('--no-alpha'), false);
  const dir = path.join(box.base, 'manifests');
  const first = runOnVm({ argv, spawnSync: spawner([]), manifestDir: dir });
  assert.equal(first.manifest.noAlpha, false);
  assert.equal(first.previousNoAlpha, false);
  const second = runOnVm({ argv: [...argv, '--no-alpha'], spawnSync: spawner([]), manifestDir: dir });
  assert.equal(second.manifest.noAlpha, true);
  assert.equal(JSON.parse(readFileSync(second.manifestFile, 'utf8')).noAlpha, true);
  assert.equal(second.previousNoAlpha, false);
  const third = runOnVm({ argv, spawnSync: spawner([]), manifestDir: dir });
  assert.equal(third.manifest.noAlpha, false);
  assert.equal(third.previousNoAlpha, true);
  assert.throws(() => buildManifest({ projectId: '102047', mdm: mdmFragment(), cm: cmFragment(), cookieKey: 'k'.repeat(32), origins: [`http://localhost:${box.port}`, `http://127.0.0.1:${box.port}`], noAlpha: 'yes' }), /noAlpha must be a boolean/);
  rmSync(box.base, { recursive: true, force: true });
});

/** Same object as the sample loaded by localTestConfig.test.ts. The two files do not import each other. */
const ROLE_NAMES_SAMPLE = { modA: { title: 'Module A', actors: { actorA: 'Actor A' } } };

test('roleNames is written only when some name exists', () => {
  const box = fixture();
  const argv = ['--project', '102047', '--runtime-root', box.alias, '--cm-root', box.cmRoot];
  const origins = [`http://localhost:${box.port}`, `http://127.0.0.1:${box.port}`];
  const base = { projectId: '102047', mdm: mdmFragment(), cm: cmFragment(), cookieKey: 'k'.repeat(32), origins };
  assert.deepEqual(buildManifest({ ...base, roleNames: ROLE_NAMES_SAMPLE }).roleNames, ROLE_NAMES_SAMPLE);
  assert.equal('roleNames' in buildManifest(base), false);
  assert.equal('roleNames' in buildManifest({ ...base, roleNames: {} }), false);
  assert.equal('roleNames' in buildManifest({ ...base, roleNames: { modA: { actors: {} } } }), false);
  const written = runOnVm({
    argv, spawnSync: spawner([]), manifestDir: path.join(box.base, 'manifests'), roleNames: ROLE_NAMES_SAMPLE,
  });
  assert.deepEqual(JSON.parse(readFileSync(written.manifestFile, 'utf8')).roleNames, ROLE_NAMES_SAMPLE);
  const empty = runOnVm({ argv, spawnSync: spawner([]), manifestDir: path.join(box.base, 'manifests-empty'), roleNames: {} });
  assert.equal(Object.hasOwn(JSON.parse(readFileSync(empty.manifestFile, 'utf8')), 'roleNames'), false);
  rmSync(box.base, { recursive: true, force: true });
});
