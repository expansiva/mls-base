import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  buildWeb,
  copyContractSources,
  copyL1DefSources,
  copyEmittedProject,
  copyL3Assets,
  emitL4Defs,
  collectProjectTsFiles,
  RES_EXT,
  RES_SEGMENTS,
  assertLocalDistImportsResolve,
  rewriteAbsoluteImportSource,
  rewriteLocalDistAbsoluteImports,
  setProjectRoot,
  withMasterRuntimeManifest,
  assertPlatformPersistence,
  readMasterRuntimeManifest,
  snapshotClientFiles,
  withClientFilesRestored,
} from './build.mjs';

const MLS_BASE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ID = '900001';
const WEB = 'web';

function listFiles(root) {
  if (!existsSync(root)) return [];
  const out = [];
  for (const entry of readdirSync(root, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) out.push(join(entry.parentPath ?? entry.path, entry.name));
  }
  return out;
}

test('buildWeb: dist/web é Lit + shells + css, sem JS do app', { timeout: 120_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'gb91-'));
  const proj = join(root, `mls-${ID}`);
  mkdirSync(join(proj, 'l2', 'spa'), { recursive: true });
  mkdirSync(join(proj, 'l2', 'shared'), { recursive: true });
  writeFileSync(join(proj, 'l2', 'x.ts'), 'export const x = 1;\n');
  writeFileSync(join(proj, 'l2', 'y.css'), 'body { color: red; }\n');
  writeFileSync(join(proj, 'l2', 'shared', 'tailwind.css'), '@import "tailwindcss";\n');
  const sourceShell = [
    '<!doctype html>',
    '<html><head>',
    '    <!-- collab:lit-importmap -->',
    '    <!-- /collab:lit-importmap -->',
    `    <link rel="stylesheet" href="/_${ID}_/l2/shared/tailwind.css" />`,
    '</head><body></body></html>',
    '',
  ].join('\n');
  writeFileSync(join(proj, 'l2', 'spa', 'index.html'), sourceShell);
  setProjectRoot(ID, proj);
  const outdir = join(MLS_BASE, 'dist', WEB);
  const backup = join(MLS_BASE, 'dist', 'web.gb93-test-bak');
  if (existsSync(backup)) rmSync(backup, { recursive: true, force: true });
  if (existsSync(outdir)) renameSync(outdir, backup);
  const localFixture = join(MLS_BASE, 'dist', 'local', `_${ID}_`);
  const localBackup = join(MLS_BASE, 'dist', `local._${ID}_.gb93-test-bak`);
  if (existsSync(localBackup)) rmSync(localBackup, { recursive: true, force: true });
  if (existsSync(localFixture)) renameSync(localFixture, localBackup);
  const fixtureJs = join(localFixture, 'l2', 'comp.js');
  const fixtureBody = 'if(this.loadStyle) this.loadStyle(`collab-rt69-marker { color: #12ab34; }`);\n';
  mkdirSync(dirname(fixtureJs), { recursive: true });
  writeFileSync(fixtureJs, fixtureBody);
  try {
    await buildWeb(
      {
        shellTemplates: { spa: `./_${ID}_/l2/spa/index.html` },
        projects: { [ID]: { type: 'master frontend' } },
      },
      [ID],
    );
    const jsUnderAppL2 = listFiles(join(outdir, `_${ID}_`, 'l2'))
      .filter((f) => f.endsWith('.js'))
      .map((f) => relative(outdir, f));
    assert.deepEqual(jsUnderAppL2, [], `não deve haver JS do app em dist/${WEB}/_${ID}_/l2/`);
    assert.equal(existsSync(join(outdir, '_chunks')), false);
    assert.equal(existsSync(join(outdir, '_libs', 'lit', 'index.js')), true);
    assert.equal(existsSync(join(outdir, `_${ID}_`, 'l2', 'y.css')), true);
    const shell = readFileSync(join(outdir, `_${ID}_`, 'l2', 'spa', 'index.html'), 'utf8');
    assert.match(shell, /<script type="importmap">/);
    assert.match(shell, /"lit": "\/_libs\/lit\/index\.js\?v=[0-9a-f]{12}"/);
    const litBody = readFileSync(join(outdir, '_libs', 'lit', 'index.js'));
    const litHash = createHash('sha256').update(litBody).digest('hex').slice(0, 12);
    assert.match(shell, new RegExp(`"lit": "/_libs/lit/index\\.js\\?v=${litHash}"`));
    const cssBody = readFileSync(join(outdir, `_${ID}_`, 'l2', 'shared', 'tailwind.css'));
    const cssHash = createHash('sha256').update(cssBody).digest('hex').slice(0, 12);
    assert.match(shell, new RegExp(`href="/_${ID}_/l2/shared/tailwind\\.css\\?v=${cssHash}"`));
    assert.equal(readFileSync(join(proj, 'l2', 'spa', 'index.html'), 'utf8'), sourceShell);
    assert.equal(
      listFiles(outdir).some((f) => f.endsWith('component-styles.css')),
      false,
    );
    assert.equal(readFileSync(fixtureJs, 'utf8'), fixtureBody);
  } finally {
    setProjectRoot(ID, undefined);
    rmSync(outdir, { recursive: true, force: true });
    if (existsSync(backup)) renameSync(backup, outdir);
    rmSync(localFixture, { recursive: true, force: true });
    if (existsSync(localBackup)) renameSync(localBackup, localFixture);
    rmSync(root, { recursive: true, force: true });
  }
});

function withLocalDist(files, fn) {
  const root = mkdtempSync(join(tmpdir(), 'gb86-rewrite-'));
  for (const [rel, body] of Object.entries(files)) {
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, body);
  }
  const cleanup = () => rmSync(root, { recursive: true, force: true });
  try {
    const result = fn(root);
    if (result && typeof result.then === 'function') {
      return Promise.resolve(result).finally(cleanup);
    }
    cleanup();
    return result;
  } catch (error) {
    cleanup();
    throw error;
  }
}

const REWRITE_FROM = join(
  '_102052_',
  'l1',
  'controleChamados',
  'layer_1_external',
  'adapters',
  'http',
  'controllers',
  'atendenteCatalogue.js',
);
const REWRITE_USECASE = join(
  '_102052_',
  'l1',
  'controleChamados',
  'layer_2_application',
  'usecases',
  'listAtendente.js',
);
const REWRITE_CONTRACTS = join('_102034_', 'l1', 'server', 'layer_2_controllers', 'contracts.js');

test('rewrite: specifier with .js stays intact', () => {
  withLocalDist({
    [REWRITE_FROM]: "import { ok } from '/_102034_/l1/server/layer_2_controllers/contracts.js';\n",
    [REWRITE_CONTRACTS]: 'export function ok() {}\n',
  }, (localDist) => {
    const fromFile = join(localDist, REWRITE_FROM);
    const { updated, completed } = rewriteAbsoluteImportSource(
      readFileSync(fromFile, 'utf8'),
      fromFile,
      localDist,
    );
    assert.equal(completed, 0);
    assert.match(updated, /from ['"]\.\.\/.+contracts\.js['"]/);
    assert.doesNotMatch(updated, /from ['"]\/_102034_/);
    assert.doesNotMatch(updated, /contracts\.js\.js/);
  });
});

test('rewrite: l4 absolute specifier becomes a relative path', () => {
  const from = join(
    '_102034_',
    'l1',
    'server',
    'layer_1_external',
    'events',
    'moduleEventsIndex.js',
  );
  const target = join('_102034_', 'l4', 'ontology', 'platform.defs.js');
  withLocalDist({
    [from]: "import { platform } from '/_102034_/l4/ontology/platform.defs.js';\n",
    [target]: 'export const platform = {};\n',
  }, (localDist) => {
    const fromFile = join(localDist, from);
    const { updated, completed } = rewriteAbsoluteImportSource(
      readFileSync(fromFile, 'utf8'),
      fromFile,
      localDist,
    );
    assert.equal(completed, 0);
    const match = updated.match(/from ['"]([^'"]+)['"]/);
    assert.ok(match);
    assert.equal(resolve(dirname(fromFile), match[1]), join(localDist, target));
    assert.match(match[1], /^(?:\.\.\/)+l4\/ontology\/platform\.defs\.js$/);
    assert.doesNotMatch(updated, /from ['"]\/_102034_/);
    assert.doesNotMatch(updated, /platform\.defs\.js\.js/);
  });
});

test('rewrite: extensionless + existing .js target gains .js', () => {
  withLocalDist({
    [REWRITE_FROM]: "import { listAtendente } from '/_102052_/l1/controleChamados/layer_2_application/usecases/listAtendente';\n",
    [REWRITE_USECASE]: 'export function listAtendente() {}\n',
  }, (localDist) => {
    const fromFile = join(localDist, REWRITE_FROM);
    const { updated, completed } = rewriteAbsoluteImportSource(
      readFileSync(fromFile, 'utf8'),
      fromFile,
      localDist,
    );
    assert.equal(completed, 1);
    assert.match(updated, /from ['"]\.\.\/.+usecases\/listAtendente\.js['"]/);
    assert.doesNotMatch(updated, /from ['"]\/_102052_/);
  });
});

test('rewrite: extensionless without target stays extensionless', () => {
  withLocalDist({
    [REWRITE_FROM]: "import { ghost } from '/_102052_/l1/controleChamados/layer_2_application/usecases/doesNotExist';\n",
  }, (localDist) => {
    const fromFile = join(localDist, REWRITE_FROM);
    const { updated, completed } = rewriteAbsoluteImportSource(
      readFileSync(fromFile, 'utf8'),
      fromFile,
      localDist,
    );
    assert.equal(completed, 0);
    assert.match(updated, /from ['"][^'"]+usecases\/doesNotExist['"]/);
    assert.doesNotMatch(updated, /doesNotExist\.js/);
  });
});

test('rewrite: from / import / import() / require() all four forms', () => {
  withLocalDist({
    [REWRITE_FROM]: [
      "import { listAtendente } from '/_102052_/l1/controleChamados/layer_2_application/usecases/listAtendente';",
      "import '/_102052_/l1/controleChamados/layer_2_application/usecases/listAtendente';",
      "const lazy = await import('/_102052_/l1/controleChamados/layer_2_application/usecases/listAtendente');",
      "const cjs = require('/_102052_/l1/controleChamados/layer_2_application/usecases/listAtendente');",
    ].join('\n'),
    [REWRITE_USECASE]: 'export function listAtendente() {}\n',
  }, (localDist) => {
    const fromFile = join(localDist, REWRITE_FROM);
    const { updated, completed } = rewriteAbsoluteImportSource(
      readFileSync(fromFile, 'utf8'),
      fromFile,
      localDist,
    );
    assert.equal(completed, 4);
    assert.equal((updated.match(/listAtendente\.js/g) ?? []).length, 4);
    assert.match(updated, /await import\(['"][^'"]+listAtendente\.js['"]\)/);
    assert.match(updated, /require\(['"][^'"]+listAtendente\.js['"]\)/);
  });
});

test('rewrite: log counts completed specifiers', async (t) => {
  const lines = [];
  t.mock.method(console, 'log', (msg) => { lines.push(String(msg)); });
  await withLocalDist({
    [REWRITE_FROM]: [
      "import { ok } from '/_102034_/l1/server/layer_2_controllers/contracts.js';",
      "import { listAtendente } from '/_102052_/l1/controleChamados/layer_2_application/usecases/listAtendente';",
      "import { ghost } from '/_102052_/l1/controleChamados/layer_2_application/usecases/doesNotExist';",
    ].join('\n'),
    [REWRITE_USECASE]: 'export function listAtendente() {}\n',
    [REWRITE_CONTRACTS]: 'export function ok() {}\n',
  }, async (localDist) => {
    const result = await rewriteLocalDistAbsoluteImports(localDist);
    assert.equal(result.completed, 1);
    assert.equal(result.rewritten, 1);
    assert.equal(
      lines.some((l) => l.includes('rewrote absolute imports in 1 file(s); completed .js on 1 specifier(s)')),
      true,
      lines.join('\n'),
    );
    const out = readFileSync(join(localDist, REWRITE_FROM), 'utf8');
    assert.match(out, /listAtendente\.js/);
    assert.match(out, /contracts\.js/);
    assert.match(out, /doesNotExist['"]/);
    assert.doesNotMatch(out, /doesNotExist\.js/);
  });
});

test('unresolved import: leftover absolute l4 import points at moduleEventsIndex.js', async () => {
  const from = join(
    '_102034_',
    'l1',
    'server',
    'layer_1_external',
    'events',
    'moduleEventsIndex.js',
  );
  await withLocalDist({
    [from]: "import { platform } from '/_102034_/l4/ontology/platform.defs.js';\n",
    [join('_102034_', 'l4', 'ontology', 'platform.defs.js')]: 'export const platform = {};\n',
  }, async (localDist) => {
    await assert.rejects(
      () => assertLocalDistImportsResolve(localDist),
      (err) => {
        assert.match(err.message, /moduleEventsIndex\.js → \/_102034_\/l4\/ontology\/platform\.defs\.js/);
        return true;
      },
    );
  });
});

test('RES_SEGMENTS includes l3 and RES_EXT includes servable binary assets', () => {
  assert.equal(RES_SEGMENTS.includes('l3'), true);
  for (const ext of ['.wav', '.mp3', '.ogg', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.ico', '.woff2']) {
    assert.equal(RES_EXT.has(ext), true, ext);
  }
});

test('copyL3Assets still copies module-scoped l3/<app>/assets (registered app)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'not23-mod-'));
  const id = '102051';
  const srcDir = join(root, 'l3', 'cafeFlow', 'assets', 'seed');
  mkdirSync(srcDir, { recursive: true });
  const payload = Buffer.from([0x52, 0x49, 0x46, 0x46, 0x00, 0xff]);
  writeFileSync(join(srcDir, 'espresso.webp'), payload);
  const destRoot = mkdtempSync(join(tmpdir(), 'not23-mod-dist-'));
  setProjectRoot(id, root);
  try {
    const copied = await copyL3Assets([id], destRoot);
    assert.equal(copied, 1);
    const destFile = join(destRoot, `_${id}_`, 'l3', 'cafeFlow', 'assets', 'seed', 'espresso.webp');
    assert.deepEqual(readFileSync(destFile), payload);
  } finally {
    setProjectRoot(id, undefined);
    rmSync(root, { recursive: true, force: true });
    rmSync(destRoot, { recursive: true, force: true });
  }
});

test('T5: copyL3Assets copies l3/assets wav byte-identical (binary, not text)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'not23-l3-'));
  const id = '102025';
  const srcDir = join(root, 'l3', 'assets');
  mkdirSync(srcDir, { recursive: true });
  // Bytes that are invalid UTF-8: a text copy would replace them and change length/content.
  const payload = Buffer.from([0x52, 0x49, 0x46, 0x46, 0xff, 0xfe, 0x00, 0x80, 0xc0, 0x00]);
  const srcFile = join(srcDir, 'collabNotification.wav');
  writeFileSync(srcFile, payload);
  const destRoot = mkdtempSync(join(tmpdir(), 'not23-dist-'));
  setProjectRoot(id, root);
  try {
    const copied = await copyL3Assets([id], destRoot);
    assert.equal(copied, 1);
    const destFile = join(destRoot, `_${id}_`, 'l3', 'assets', 'collabNotification.wav');
    assert.equal(existsSync(destFile), true);
    assert.equal(statSync(destFile).size, payload.length);
    assert.deepEqual(readFileSync(destFile), payload);
  } finally {
    setProjectRoot(id, undefined);
    rmSync(root, { recursive: true, force: true });
    rmSync(destRoot, { recursive: true, force: true });
  }
});

test('T5: real collabNotification.wav copies at 13934 bytes', async () => {
  const wav = resolve(MLS_BASE, 'mls-102025', 'l3', 'assets', 'collabNotification.wav');
  assert.equal(existsSync(wav), true, 'wav must live at mls-102025/l3/assets/');
  assert.equal(statSync(wav).size, 13934);
  const destRoot = mkdtempSync(join(tmpdir(), 'not23-wav-'));
  try {
    const copied = await copyL3Assets(['102025'], destRoot);
    assert.equal(copied >= 1, true);
    const destFile = join(destRoot, '_102025_', 'l3', 'assets', 'collabNotification.wav');
    assert.equal(existsSync(destFile), true);
    assert.equal(statSync(destFile).size, 13934);
    assert.deepEqual(readFileSync(destFile), readFileSync(wav));
  } finally {
    rmSync(destRoot, { recursive: true, force: true });
  }
});

test('withMasterRuntimeManifest: forma 102056 (só root/type) recebe o manifesto', () => {
  const manifest = { modules: [{ moduleId: 'mdm' }], persistenceModules: [{ moduleId: 'platform' }] };
  const base = { projects: { 102056: { type: 'client' }, 102034: { root: '../mls-102034', type: 'master backend' } } };
  const out = withMasterRuntimeManifest(base, (id) => (id === '102034' ? manifest : null));
  assert.deepEqual(out.replaced, ['modules', 'persistenceModules']);
  assert.deepEqual(out.differed, []);
  assert.deepEqual(out.config.projects[102034].modules, manifest.modules);
  assert.deepEqual(out.config.projects[102034].persistenceModules, manifest.persistenceModules);
  assert.equal(base.projects[102034].persistenceModules, undefined);
});

test('withMasterRuntimeManifest: cópia igual à 102047 não marca differed', () => {
  const manifest = { modules: [{ moduleId: 'mdm' }], persistenceModules: [{ moduleId: 'platform' }] };
  const complete = {
    projects: {
      102034: { type: 'master backend', modules: manifest.modules, persistenceModules: manifest.persistenceModules },
    },
  };
  const same = withMasterRuntimeManifest(complete, () => manifest);
  assert.deepEqual(same.replaced, ['modules', 'persistenceModules']);
  assert.deepEqual(same.differed, []);
  assert.deepEqual(same.config.projects[102034].modules, manifest.modules);
});

test('withMasterRuntimeManifest: cópia diferente cede ao manifesto e marca differed', () => {
  const manifest = { modules: [{ moduleId: 'mdm' }], persistenceModules: [{ moduleId: 'platform' }] };
  const stale = {
    projects: {
      102034: {
        type: 'master backend',
        modules: [{ moduleId: 'old' }],
        persistenceModules: [{ moduleId: 'old' }],
      },
    },
  };
  const out = withMasterRuntimeManifest(stale, () => manifest);
  assert.deepEqual(out.replaced, ['modules', 'persistenceModules']);
  assert.deepEqual(out.differed, ['modules', 'persistenceModules']);
  assert.deepEqual(out.config.projects[102034].persistenceModules, manifest.persistenceModules);
});

test('withMasterRuntimeManifest: manifesto ausente ou inválido lança', () => {
  const base = { projects: { 102034: { type: 'master backend' } } };
  assert.throws(
    () => withMasterRuntimeManifest(base, () => null),
    /masterModules.json de 102034 ausente ou inválido/,
  );
  assert.throws(
    () => readMasterRuntimeManifest('000000'),
    /masterModules.json de 000000 ausente ou inválido/,
  );
  assert.deepEqual(
    withMasterRuntimeManifest({ projects: { 1: { type: 'client' } } }, () => ({ modules: [] })).replaced,
    [],
  );
});

test('masterModules lista platform e os três módulos novos e o build os compõe', () => {
  const manifest = readMasterRuntimeManifest('102034');
  const ids = manifest.persistenceModules.map((entry) => entry.moduleId);
  for (const id of ['platform', 'platformExternalSettings', 'platformExternalLog', 'platformModuleEvents']) {
    assert.ok(ids.includes(id), id);
  }
  const out = withMasterRuntimeManifest(
    { projects: { 102034: { type: 'master backend' } } },
    () => manifest,
  );
  assert.deepEqual(out.config.projects[102034].persistenceModules, manifest.persistenceModules);
  assertPlatformPersistence(out.config);
});

test('assertPlatformPersistence: master sem platform lança', () => {
  const manifest = { modules: [{ moduleId: 'mdm' }], persistenceModules: [{ moduleId: 'mdm' }] };
  const out = withMasterRuntimeManifest(
    { projects: { 102034: { type: 'master backend' } } },
    () => manifest,
  );
  assert.throws(() => assertPlatformPersistence(out.config), /platform/);
  assertPlatformPersistence(
    withMasterRuntimeManifest(
      { projects: { 102034: { type: 'master backend' } } },
      () => ({ persistenceModules: [{ moduleId: 'platform' }] }),
    ).config,
  );
});

const CLIENT_FILES = ['l5/config.json', 'mlsDep.json'];

function captureBuildLog(fn) {
  const lines = [];
  const orig = console.log;
  console.log = (...args) => { lines.push(args.join(' ')); };
  return Promise.resolve()
    .then(fn)
    .finally(() => { console.log = orig; })
    .then((value) => ({ value, lines }));
}

test('snapshotClientFiles: compositor altera os dois e a etapa seguinte lança → bytes originais', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rt60-'));
  const config = join(root, 'l5', 'config.json');
  const dep = join(root, 'mlsDep.json');
  mkdirSync(dirname(config), { recursive: true });
  const configBytes = Buffer.from('{"studio":1}\n');
  const depBytes = Buffer.from('{"deps":["102034"]}\n');
  writeFileSync(config, configBytes);
  writeFileSync(dep, depBytes);
  const { lines } = await captureBuildLog(() => assert.rejects(
    withClientFilesRestored(root, CLIENT_FILES, async () => {
      writeFileSync(config, '{"composed":true}\n');
      writeFileSync(dep, '{"composed":true}\n');
      throw new Error('migrate failed');
    }),
    /migrate failed/,
  ));
  assert.deepEqual(readFileSync(config), configBytes);
  assert.deepEqual(readFileSync(dep), depBytes);
  assert.ok(lines.some((line) => line.includes('client files restored after compose: l5/config.json, mlsDep.json')));
  const restore = snapshotClientFiles(root, CLIENT_FILES);
  restore();
  restore();
  assert.deepEqual(readFileSync(config), configBytes);
  rmSync(root, { recursive: true, force: true });
});

test('snapshotClientFiles: restaura os bytes e o mtime (o app não fica "velho" para o buildProjectsObj)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rt192-'));
  const config = join(root, 'l5', 'config.json');
  const dep = join(root, 'mlsDep.json');
  mkdirSync(dirname(config), { recursive: true });
  writeFileSync(config, '{"a":1}\n');
  writeFileSync(dep, '{"b":1}\n');
  const past = new Date('2026-11-01T10:00:00Z');
  utimesSync(config, past, past);
  utimesSync(dep, past, past);
  await captureBuildLog(() => withClientFilesRestored(root, CLIENT_FILES, async () => {
    writeFileSync(config, '{"composed":true}\n');
    writeFileSync(dep, '{"composed":true}\n');
  }));
  assert.equal(readFileSync(config, 'utf8'), '{"a":1}\n');
  assert.equal(statSync(config).mtimeMs, past.getTime());
  assert.equal(statSync(dep).mtimeMs, past.getTime());
  rmSync(root, { recursive: true, force: true });
});

test('snapshotClientFiles: arquivo ausente antes fica ausente depois', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rt60-'));
  const config = join(root, 'l5', 'config.json');
  const dep = join(root, 'mlsDep.json');
  await withClientFilesRestored(root, CLIENT_FILES, async () => {
    mkdirSync(dirname(config), { recursive: true });
    writeFileSync(config, '{"composed":true}\n');
    writeFileSync(dep, '{"composed":true}\n');
  });
  assert.equal(existsSync(config), false);
  assert.equal(existsSync(dep), false);
  rmSync(root, { recursive: true, force: true });
});

test('snapshotClientFiles: caminho sem erro restaura o worktree e o config da release fica composto', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rt60-'));
  const config = join(root, 'l5', 'config.json');
  const dep = join(root, 'mlsDep.json');
  const release = join(root, 'config.json');
  mkdirSync(dirname(config), { recursive: true });
  const configBytes = Buffer.from('{"studio":1}\n');
  const depBytes = Buffer.from('{"deps":[]}\n');
  writeFileSync(config, configBytes);
  writeFileSync(dep, depBytes);
  const composed = { projects: { 900001: { type: 'client' } }, composed: true };
  await withClientFilesRestored(root, CLIENT_FILES, async () => {
    writeFileSync(config, `${JSON.stringify(composed, null, 2)}\n`);
    writeFileSync(dep, '{"deps":["102034"]}\n');
    const inMemory = JSON.parse(readFileSync(config, 'utf8'));
    writeFileSync(release, `${JSON.stringify(inMemory, null, 2)}\n`);
  });
  assert.deepEqual(readFileSync(config), configBytes);
  assert.deepEqual(readFileSync(dep), depBytes);
  assert.deepEqual(JSON.parse(readFileSync(release, 'utf8')), composed);
  rmSync(root, { recursive: true, force: true });
});

test('l5/config.json: alphaAllAuthorities true chega igual ao config gravado na release', () => {
  const l5 = {
    alphaAllAuthorities: true,
    projects: { 102034: { type: 'master backend', modules: [], persistenceModules: [] } },
  };
  const { config } = withMasterRuntimeManifest(l5, () => ({
    modules: [{ moduleId: 'mdm' }],
    persistenceModules: [{ moduleId: 'platform' }],
  }));
  const written = JSON.parse(`${JSON.stringify(config, null, 2)}\n`);
  assert.equal(written.alphaAllAuthorities, true);
  assert.equal(written.alphaAllAuthorities, l5.alphaAllAuthorities);
});

test('withMasterRuntimeManifest: arquivos reais — 102047 sem differed, plataforma presente', () => {
  const real = JSON.parse(readFileSync(join(MLS_BASE, 'mls-102047', 'l5', 'config.json'), 'utf8'));
  const out = withMasterRuntimeManifest(real, readMasterRuntimeManifest);
  assert.deepEqual(out.differed, []);
  assertPlatformPersistence(out.config);
  const shape102056 = { ...real, projects: { ...real.projects, 102034: { root: '../mls-102034', type: 'master backend' } } };
  const filled = withMasterRuntimeManifest(shape102056, readMasterRuntimeManifest);
  assert.deepEqual(filled.config.projects[102034].persistenceModules, out.config.projects[102034].persistenceModules);
  assertPlatformPersistence(filled.config);
});

test('emitL4Defs: só l4/**/*.defs.ts vira .defs.js no dist, e o import type some', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rt230-'));
  const proj = join(root, `mls-${ID}`);
  mkdirSync(join(proj, 'l4', 'modX', 'journeys'), { recursive: true });
  mkdirSync(join(proj, 'l1', 'modX'), { recursive: true });
  writeFileSync(join(proj, 'l4', 'modX', 'journeys', 'flow.defs.ts'), [
    "import type { Journey } from '/_102035_/l2/solution/types.js';",
    'export const flowJourney = { "journeyId": "flow" } as const satisfies Journey;',
    'export default flowJourney;',
    '',
  ].join('\n'));
  writeFileSync(join(proj, 'l4', 'modX', 'journeys', 'notes.json'), '{}');
  writeFileSync(join(proj, 'l4', 'modX', 'module.ts'), 'export const x = 1;\n');
  writeFileSync(join(proj, 'l1', 'modX', 'other.defs.ts'), 'export const y = 1;\n');
  setProjectRoot(ID, proj);
  const dest = join(root, 'dist-local');
  assert.equal(await emitL4Defs([ID], dest), 1);
  assert.deepEqual(listFiles(dest).map((file) => relative(dest, file)), [join(`_${ID}_`, 'l4', 'modX', 'journeys', 'flow.defs.js')]);
  const emitted = readFileSync(join(dest, `_${ID}_`, 'l4', 'modX', 'journeys', 'flow.defs.js'), 'utf8');
  assert.ok(!emitted.includes('import'));
  const loaded = await import(`data:text/javascript;base64,${Buffer.from(emitted).toString('base64')}`);
  assert.equal(loaded.default.journeyId, 'flow');
  rmSync(root, { recursive: true, force: true });
});

test('emitL4Defs: os catálogos de conexão do 102034 (rt234) vão para o dist da release e carregam', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rt234-'));
  try {
    const dest = join(root, 'dist-local');
    await emitL4Defs(['102034'], dest);
    const folder = join(dest, '_102034_', 'l4', 'ontology', 'connections');
    assert.deepEqual(readdirSync(folder).sort(), ['cm.defs.js', 'platform.defs.js', 'types.defs.js']);
    const cm = await import(pathToFileURL(join(folder, 'cm.defs.js')).href);
    assert.equal(cm.default.connectionId, 'cm');
    assert.equal(cm.default.operations.length, 14);
    const platform = await import(pathToFileURL(join(folder, 'platform.defs.js')).href);
    assert.equal(platform.default.operations[0].operationId, 'releaseCatalogChanged');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('o build só leva core, l1 e l2 do projeto: a pasta testing/ (suporte de teste da rt234) fica fora da release', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rt234b-'));
  try {
    const proj = join(root, `mls-${ID}`);
    mkdirSync(join(proj, 'l1'), { recursive: true });
    mkdirSync(join(proj, 'testing', 'connections'), { recursive: true });
    writeFileSync(join(proj, 'l1', 'real.ts'), 'export const a = 1;\n');
    writeFileSync(join(proj, 'testing', 'connections', 'fake.ts'), 'export const b = 2;\n');
    setProjectRoot(ID, proj);
    const files = await collectProjectTsFiles(ID);
    assert.ok(files.some((file) => file.endsWith('l1/real.ts')));
    assert.equal(files.some((file) => file.includes('/testing/')), false);
  } finally {
    setProjectRoot(ID, null);
    rmSync(root, { recursive: true, force: true });
  }
});

test('copyContractSources: só l2/<módulo>/web/contracts/*.defs.ts vai, como texto, ao lado do .defs.js', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rt230c-'));
  const proj = join(root, `mls-${ID}`);
  const contracts = join(proj, 'l2', 'modX', 'web', 'contracts');
  mkdirSync(contracts, { recursive: true });
  mkdirSync(join(proj, 'l2', 'modX', 'web', 'shared'), { recursive: true });
  const text = "export interface PageContracts {\n  'modX.page.cmdGo': { kind: 'cmd'; input: { id: string } };\n}\n";
  writeFileSync(join(contracts, 'page.defs.ts'), text);
  writeFileSync(join(contracts, 'page.defs.js'), 'export {};\n');
  writeFileSync(join(proj, 'l2', 'modX', 'web', 'shared', 'page.defs.ts'), 'export const x = 1;\n');
  setProjectRoot(ID, proj);
  const dest = join(root, 'dist-local');
  assert.equal(await copyContractSources([ID], dest), 1);
  assert.deepEqual(listFiles(dest).map((file) => relative(dest, file)), [join(`_${ID}_`, 'l2', 'modX', 'web', 'contracts', 'page.defs.ts')]);
  assert.equal(readFileSync(join(dest, `_${ID}_`, 'l2', 'modX', 'web', 'contracts', 'page.defs.ts'), 'utf8'), text);
  rmSync(root, { recursive: true, force: true });
});

test('copyL1DefSources: só os defs das seis pastas do l1 vão, como texto', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rt394a-'));
  const proj = join(root, `mls-${ID}`);
  const put = (rel, text) => {
    mkdirSync(dirname(join(proj, rel)), { recursive: true });
    writeFileSync(join(proj, rel), text);
  };
  const wanted = [
    'l1/modX/layer_2_application/requests/a.defs.ts',
    'l1/modX/layer_2_application/usecases/b.defs.ts',
    'l1/modX/layer_2_application/workflows/c.defs.ts',
    'l1/modX/layer_1_external/adapters/http/controllers/d.defs.ts',
    'l1/modX/layer_1_external/auth/authorityMap.defs.ts',
    'l1/modX/layer_1_external/adapters/integration/outbound.defs.ts',
  ];
  for (const rel of wanted) put(rel, `export const definition = {"at":"${rel}"} as const;\n`);
  put('l1/modX/layer_1_external/adapters/persistence/t.defs.ts', 'export const definition = {};\n');
  put('l1/modX/layer_2_application/ports/p.defs.ts', 'export const definition = {};\n');
  put('l1/modX/layer_3_domain/entities/e.defs.ts', 'export const definition = {};\n');
  put('l1/modX/layer_2_application/requests/a.ts', 'export const x = 1;\n');
  put('l2/modX/layer_2_application/requests/z.defs.ts', 'export const definition = {};\n');
  setProjectRoot(ID, proj);
  const dest = join(root, 'dist-local');
  assert.equal(await copyL1DefSources([ID], dest), wanted.length);
  assert.deepEqual(listFiles(dest).map((file) => relative(dest, file)).sort(), wanted.map((rel) => join(`_${ID}_`, rel)).sort());
  for (const rel of wanted) assert.equal(readFileSync(join(dest, `_${ID}_`, rel), 'utf8'), readFileSync(join(proj, rel), 'utf8'));
  rmSync(root, { recursive: true, force: true });
});

test('copyEmittedProject: o .defs.js do l1 não chega ao dist, e a pasta continua existindo', async () => {
  const cache = mkdtempSync(join(tmpdir(), 'rt394d-'));
  const target = join(MLS_BASE, 'dist', 'local', `_${ID}_`);
  const put = (rel) => {
    mkdirSync(dirname(join(cache, `mls-${ID}`, rel)), { recursive: true });
    writeFileSync(join(cache, `mls-${ID}`, rel), rel.endsWith('.map') ? '{"version":3,"sources":[],"mappings":""}' : 'export {};\n');
  };
  const out = ['l1/m/onlyDefs/t.defs.js', 'l1/m/onlyDefs/t.defs.js.map', 'l1/m/mixed/x.defs.js', 'l1/m/mixed/x.defs.js.map'];
  const kept = ['l1/m/mixed/x.js', 'l2/m/x.defs.js', 'l2/gen/fixtures/case/l1/m/x.defs.js'];
  [...out, ...kept].forEach(put);
  try {
    await copyEmittedProject(ID, cache);
    for (const rel of out) assert.equal(existsSync(join(target, rel)), false, rel);
    for (const rel of kept) assert.equal(existsSync(join(target, rel)), true, rel);
    assert.deepEqual(readdirSync(join(target, 'l1/m/onlyDefs')), []);
  } finally {
    rmSync(target, { recursive: true, force: true });
    rmSync(cache, { recursive: true, force: true });
  }
});
