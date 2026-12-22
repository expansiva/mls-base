import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertNoDefsImport,
  assertNoDefsOutput,
  assertNotDefs,
  DEFS_EXCEPTIONS,
  isDefsException,
  isDefsFile,
} from './defsRule.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
/** What is on disk today under each row. A row may shrink; it never grows. */
const TODAY = { 'platform-catalogs': 4, molecules: 199, libs: 346 };

test('isDefsFile: o def, o .js e o mapa', () => {
  for (const name of ['a.defs.ts', 'x/a.defs.js', 'a.defs.js.map']) assert.equal(isDefsFile(name), true, name);
  for (const name of ['a.ts', 'defs.ts', 'a.defs.d.ts', 'a.defs.json', 'a.defsx.js']) assert.equal(isDefsFile(name), false, name);
});

test('assertNotDefs: um def de módulo dá erro com o arquivo e a decisão; a exceção passa', () => {
  assert.throws(() => assertNotDefs(['mls-102047/l1/x/a.defs.ts'], 'emit'), /102047\/l1\/x\/a\.defs\.ts[\s\S]*DECISION \(Wagner/u);
  assertNotDefs(['mls-102047/l1/x/a.ts', 'mls-102034/l4/ontology/mdm.defs.ts', '/any/where/mls-102040/l2/molecules/g/index.defs.ts'], 'emit');
});

test('assertNoDefsImport: import de valor dá erro com quem e o quê; o de exceção passa', () => {
  const file = '/r/dist/local/_102047_/l1/x/a.js';
  assert.throws(() => assertNoDefsImport("import { definition } from './a.defs.js';", file), /_102047_\/l1\/x\/a\.js imports a defs file: \.\/a\.defs\.js/u);
  assert.throws(() => assertNoDefsImport("export * from '/_102047_/l4/x/module.defs.js';", file), /module\.defs\.js/u);
  assert.throws(() => assertNoDefsImport("const m = await import('../y/b.defs.js?v=1');", file), /b\.defs\.js/u);
  assert.throws(() => assertNoDefsImport("import { x } from './a.defs';", file), /a\.defs/u);
  assertNoDefsImport("import { mdm } from '../../../_102034_/l4/ontology/mdm.defs.js';", file);
  assertNoDefsImport("import { t } from './a.js';\nconst code = \"import x from './a.defs.js'\";\n// import './b.defs.js'\n", file);
  // The same relative text from another project is not the exception.
  assert.throws(() => assertNoDefsImport("import { mdm } from './l4/ontology/mdm.defs.js';", '/r/dist/local/_102047_/a.js'), /mdm\.defs\.js/u);
});

test('assertNoDefsOutput: nomes de dist e de zip', () => {
  assert.throws(() => assertNoDefsOutput(['_102047_/l2/x/a.js', '_102047_/l2/x/a.defs.js'], 'compiled.zip'), /compiled\.zip carries 1 defs file/u);
  assert.throws(() => assertNoDefsOutput(['_102047_/l1/x/a.defs.js.map'], 'dist/local'), /defs file/u);
  assertNoDefsOutput(['_102034_/l4/ontology/tdm.defs.js', '_102029_/l2/a.defs.js', '_102047_/l2/x/a.js'], 'dist/local');
});

test('a lista fechada: nenhum projeto de cliente, e cada linha não passa do que há hoje no disco', () => {
  for (const id of ['102039', '102043', '102046', '102047', '102048', '102049', '102050', '102051', '102056']) {
    for (const path of [`mls-${id}/l1/m/a.defs.ts`, `mls-${id}/l2/molecules/a.defs.ts`, `mls-${id}/l4/ontology/mdm.defs.ts`, `_${id}_/l2/a.defs.js`]) {
      assert.equal(isDefsException(path), false, path);
    }
  }
  const counts = Object.fromEntries(DEFS_EXCEPTIONS.map((row) => [row.id, 0]));
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.defs.ts')) {
        const rel = relative(ROOT, full).split('\\').join('/');
        for (const row of DEFS_EXCEPTIONS) if (row.pattern.test(rel)) counts[row.id] += 1;
      }
    }
  };
  for (const name of readdirSync(ROOT)) if (/^mls-\d+$/u.test(name) && existsSync(join(ROOT, name))) walk(join(ROOT, name));
  for (const row of DEFS_EXCEPTIONS) {
    assert.ok(row.owner && row.reason && row.leaves, row.id);
    assert.ok(counts[row.id] <= TODAY[row.id], `${row.id}: ${counts[row.id]} defs, it was ${TODAY[row.id]}`);
  }
  for (const path of DEFS_EXCEPTIONS.flatMap((row) => row.paths ?? [])) {
    if (existsSync(join(ROOT, 'mls-102034'))) assert.ok(existsSync(join(ROOT, path)), path);
  }
});
