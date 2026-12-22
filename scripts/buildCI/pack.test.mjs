import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertNoDefsImportOutsideTests, browserJsFromEmit, pack, shipRel, stageShipFromEmit } from './pack.mjs';

const MLS_BASE = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

async function withTree(fn) {
  const root = mkdtempSync(join(tmpdir(), 'rt397pack-'));
  const put = (rel, text) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  try {
    await fn(root, put);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('browserJsFromEmit drops the sourceMappingURL line the cache emits', () => {
  const js = 'export const a = 1;\n//# sourceMappingURL=a.js.map\n';
  assert.equal(browserJsFromEmit(js), 'export const a = 1;\n');
  assert.equal(browserJsFromEmit('export const a = 1;\n'), 'export const a = 1;\n');
});

test('shipRel drops the files the code tsconfig excludes', () => {
  assert.equal(shipRel('monitor/web/shared/process.test.js'), false);
  assert.equal(shipRel('monitor/web/shared/process.js'), true);
  assert.equal(shipRel('nodejsHost/main.js'), false);
  assert.equal(shipRel('fixtures/sample.js'), false);
});

test('assertNoDefsImportOutsideTests: só teste e apoio de teste ainda importam um def', () => {
  const js = "import { a } from './a.defs.js';";
  for (const rel of ['_900001_/l2/m/x.test.js', '_900001_/l2/fixtures/x.js', '_900001_/l1/m/testing/x.js']) {
    assertNoDefsImportOutsideTests(js, rel);
  }
  for (const rel of ['_900001_/l2/m/x.js', '_900001_/l2/m/testing.js', '_900001_/l2/myfixtures/x.js']) {
    assert.throws(() => assertNoDefsImportOutsideTests(js, rel), /imports a defs file: \.\/a\.defs\.js/u, rel);
  }
});

test('stageShipFromEmit: um .ts de módulo que importa um valor de def para, também no l1 que não vai no zip', async () => {
  await withTree(async (root, put) => {
    put('tsconfig.json', '{"compilerOptions":{"target":"ES2022"}}\n');
    symlinkSync(join(MLS_BASE, 'node_modules'), join(root, 'node_modules'));
    put('mls-900001/l1/m/a.defs.ts', 'export const d = 1;\n');
    put('mls-900001/l1/m/a.test.ts', "import { d } from './a.defs.js';\nexport const t = d;\n");
    put('mls-900001/l2/m/b.ts', 'export const b = 1;\n');
    const args = {
      root, stageRoot: join(root, 'stage'), targetId: '900001', shipLevels: ['l2'], emitLevels: ['l1', 'l2'], log: () => {},
    };
    assert.equal((await stageShipFromEmit(args)).files, 1);
    put('mls-900001/l1/m/a.ts', "import { d } from './a.defs.js';\nexport const a = d;\n");
    await assert.rejects(stageShipFromEmit(args), /mls-900001\/l1\/m\/a\.js imports a defs file[\s\S]*DECISION \(Wagner/u);
  });
});

test('pack: um .defs.js a mais no compiled.zip para, e o zip não é gravado', async () => {
  await withTree(async (root, put) => {
    const stageRoot = join(root, 'stage');
    put('stage/preBuild/_900001_/l2/a.js', 'export const a = 1;\n');
    put('stage/preBuild/fileinfos.json', '{}\n');
    put('stage/preBuild/types/importsMap.json', '{}\n');
    put('target/l2/a.ts', 'export const a = 1;\n');
    const args = { stageRoot, targetDir: join(root, 'target'), targetId: '900001', shipLevels: ['l2'], levels: ['l2'], log: () => {} };
    put('stage/preBuild/_900001_/l2/a.defs.js', 'export {};\n');
    await assert.rejects(pack(args), /compiled\.zip carries 1 defs file\(s\): _900001_\/l2\/a\.defs\.js[\s\S]*DECISION \(Wagner/u);
    assert.equal(existsSync(join(stageRoot, 'obj', 'compiled.zip')), false);
    rmSync(join(stageRoot, 'preBuild', '_900001_', 'l2', 'a.defs.js'));
    await pack(args);
    assert.equal(existsSync(join(stageRoot, 'obj', 'compiled.zip')), true);
  });
});
