import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { emitProject, rebaseSourceMap, runEmit } from './emitProject.mjs';

const LEVELS = ['core', 'l1', 'l2'];
const MLS_BASE = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function writeBin(root, name, body) {
  const binDir = join(root, 'node_modules', '.bin');
  mkdirSync(binDir, { recursive: true });
  const file = join(binDir, name);
  writeFileSync(file, `#!/usr/bin/env node\n${body}\n`);
  chmodSync(file, 0o755);
}

function compilerBin(logPath, versionLine) {
  return `
    const fs = require('fs');
    if (process.argv[2] === '-v') { console.log(${JSON.stringify(versionLine)}); process.exit(0); }
    if (process.argv.includes('-p')) fs.appendFileSync(${JSON.stringify(logPath)}, 'emit\\n');
    process.exit(0);
  `;
}

function seed(root) {
  writeFileSync(join(root, 'tsconfig.json'), '{"compilerOptions":{"target":"ES2022"}}\n');
  mkdirSync(join(root, 'node_modules', 'typescript'), { recursive: true });
  writeFileSync(join(root, 'node_modules', 'typescript', 'package.json'), '{"version":"5.9.0"}\n');
  for (const [level, body] of [
    ['l1', 'export const a = 1;\n'],
    ['l2', 'export const b = 2;\n'],
    ['l3', 'export const c = 3;\n'],
    ['l5', 'export const e = 5;\n'],
    ['l6', 'export const f = 6;\n'],
    ['l7', 'export const g = 7;\n'],
  ]) {
    const dir = join(root, 'mls-9', level);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'mod.ts'), body);
  }
}

function emitCount(logPath) {
  try {
    return readFileSync(logPath, 'utf8').split('\n').filter((line) => line === 'emit').length;
  } catch {
    return 0;
  }
}

test('same tree hits without emitting; l1 or l2 misses; other levels, compiler and version miss only when they are part of the key', async () => {
  const root = mkdtempSync(join(tmpdir(), 'emit-project-'));
  const logPath = join(root, 'emit.log');
  const lines = [];
  const prev = console.log;
  console.log = (line) => { lines.push(String(line)); };
  try {
    seed(root);
    writeBin(root, 'tsrs', compilerBin(logPath, 'tsrs 1.0.0'));
    writeBin(root, 'tsc', compilerBin(logPath, 'tsc 5.9.0'));
    const env = {};

    const first = await emitProject(root, '9', { levels: LEVELS, env });
    assert.equal(first.hit, false);
    assert.equal(emitCount(logPath), 1);

    const second = await emitProject(root, '9', { levels: LEVELS, env });
    assert.equal(second.hit, true);
    assert.equal(second.dir, first.dir);
    assert.equal(emitCount(logPath), 1);

    writeFileSync(join(root, 'mls-9', 'l1', 'mod.ts'), 'export const a = 2;\n');
    const l1 = await emitProject(root, '9', { levels: LEVELS, env });
    assert.equal(l1.hit, false);
    assert.notEqual(l1.dir, second.dir);
    assert.equal(emitCount(logPath), 2);

    writeFileSync(join(root, 'mls-9', 'l2', 'mod.ts'), 'export const b = 3;\n');
    const l2 = await emitProject(root, '9', { levels: LEVELS, env });
    assert.equal(l2.hit, false);
    assert.equal(emitCount(logPath), 3);

    for (const level of ['l3', 'l5', 'l6', 'l7']) {
      writeFileSync(join(root, 'mls-9', level, 'mod.ts'), `export const changed = '${level}';\n`);
    }
    const untouched = await emitProject(root, '9', { levels: LEVELS, env });
    assert.equal(untouched.hit, true);
    assert.equal(untouched.dir, l2.dir);
    assert.equal(emitCount(logPath), 3);

    writeBin(root, 'tsrs', compilerBin(logPath, 'tsrs 2.0.0'));
    const version = await emitProject(root, '9', { levels: LEVELS, env });
    assert.equal(version.hit, false);
    assert.notEqual(version.dir, l2.dir);
    assert.equal(emitCount(logPath), 4);

    const other = await emitProject(root, '9', { levels: LEVELS, env: { COLLAB_TS_COMPILER: 'tsc' } });
    assert.equal(other.hit, false);
    assert.notEqual(other.dir, version.dir);
    assert.equal(emitCount(logPath), 5);

    assert.deepEqual(lines.filter((line) => line.startsWith('emit mls-')), [
      'emit mls-9: miss (tsrs)',
      'emit mls-9: hit (tsrs)',
      'emit mls-9: miss (tsrs)',
      'emit mls-9: miss (tsrs)',
      'emit mls-9: hit (tsrs)',
      'emit mls-9: miss (tsrs)',
      'emit mls-9: miss (tsc)',
    ]);
  } finally {
    console.log = prev;
    rmSync(root, { recursive: true, force: true });
  }
});

test('rebaseSourceMap re-points sources from the cache folder to the folder the map was copied to', () => {
  const root = '/r';
  const fromDir = join(root, '.buildCache', 'emit', '9', 'k', 'mls-9', 'l2');
  const toDir = join(root, 'dist', 'local', '_9_', 'l2');
  const text = JSON.stringify({ version: 3, file: 'a.js', sources: ['../../../../../../mls-9/l2/a.ts'], mappings: 'AAAA' });
  const out = JSON.parse(rebaseSourceMap(text, fromDir, toDir));
  assert.deepEqual(out.sources, ['../../../../mls-9/l2/a.ts']);
  assert.equal(out.mappings, 'AAAA');
});

function put(root, rel, text) {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
}

function emitted(dir) {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath ?? entry.path, entry.name)))
    .sort();
}

// Real compilers: the default of the build and tsc.
for (const [label, env] of [['default compiler', {}], ['tsc', { COLLAB_TS_COMPILER: 'tsc' }]]) {
  test(`a def is not compiled and is not part of the key; a type-only import of it goes away (${label})`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'emit-defs-'));
    const lines = [];
    const prev = console.log;
    console.log = (line) => { lines.push(String(line)); };
    try {
      writeFileSync(join(root, 'tsconfig.json'), '{"compilerOptions":{"target":"ES2022"}}\n');
      symlinkSync(join(MLS_BASE, 'node_modules'), join(root, 'node_modules'));
      const def = 'export interface Shape { n: number }\nexport interface Other { m: number }\n';
      put(root, 'mls-9/l2/a.defs.ts', def);
      put(root, 'mls-9/l2/a.ts', [
        "import { Shape } from './a.defs.js';",
        "import type { Other } from './a.defs.js';",
        'export const b: Shape & Other = { n: 1, m: 2 };',
        '',
      ].join('\n'));

      const first = await emitProject(root, '9', { levels: LEVELS, env });
      assert.deepEqual(emitted(first.dir), ['mls-9/l2/a.js', 'mls-9/l2/a.js.map', 'ok']);
      assert.doesNotMatch(readFileSync(join(first.dir, 'mls-9', 'l2', 'a.js'), 'utf8'), /defs/u);
      assert.ok(lines.includes('emit mls-9: 1 defs are data, not compiled'));

      // The key is made of the compiled list: a cache written with the def in the list has another key.
      writeFileSync(join(root, 'mls-9', 'l2', 'a.defs.ts'), `${def}export const changed = 1;\n`);
      assert.deepEqual(await emitProject(root, '9', { levels: LEVELS, env }), { hit: true, dir: first.dir });
      rmSync(join(root, 'mls-9', 'l2', 'a.defs.ts'));
      assert.deepEqual(await emitProject(root, '9', { levels: LEVELS, env }), { hit: true, dir: first.dir });

      put(root, 'mls-102025/l2/x.defs.ts', 'export const x = 1;\n');
      const exception = await emitProject(root, '102025', { levels: LEVELS, env });
      assert.deepEqual(emitted(exception.dir), ['mls-102025/l2/x.defs.js', 'mls-102025/l2/x.defs.js.map', 'ok']);
    } finally {
      console.log = prev;
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test('a def put in the list of the compiler is an error, and the compiler does not run', async () => {
  const root = mkdtempSync(join(tmpdir(), 'emit-defs-list-'));
  const logPath = join(root, 'emit.log');
  try {
    seed(root);
    writeBin(root, 'tsc', compilerBin(logPath, 'tsc 5.9.0'));
    put(root, 'mls-9/l2/a.defs.ts', 'export const a = 1;\n');
    const files = [join(root, 'mls-9', 'l2', 'mod.ts'), join(root, 'mls-9', 'l2', 'a.defs.ts')];
    await assert.rejects(
      runEmit(root, '9', files, join(root, 'out'), LEVELS, '', { COLLAB_TS_COMPILER: 'tsc' }, undefined),
      /emit mls-9: asked to compile 1 defs file\(s\): mls-9\/l2\/a\.defs\.ts\n.*never compiled nor imported/u,
    );
    assert.equal(emitCount(logPath), 0);
    assert.equal(existsSync(join(root, '.tsconfig.emit.9.json')), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
