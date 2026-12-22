import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const MLS_BASE = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('rt397: o zip do cliente não sai com .defs.js nem com .js que importa um def', { timeout: 120_000 }, () => {
  // The script takes its root from where it sits, so it runs from a copy.
  const root = mkdtempSync(join(tmpdir(), 'rt397obj-'));
  const put = (rel, text) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  const run = () => spawnSync(process.execPath, ['scripts/buildClientObj.mjs', '--client', '900001'], { cwd: root, encoding: 'utf8' });
  const zip = join(root, 'mls-900001', 'obj', 'compiled.zip');
  try {
    cpSync(join(MLS_BASE, 'scripts'), join(root, 'scripts'), { recursive: true });
    symlinkSync(join(MLS_BASE, 'node_modules'), join(root, 'node_modules'));
    put('mls-900001/l2/a.ts', 'export const a = 1;\n');

    put('dist/local/_900001_/l2/a.js', "import { d } from './a.defs.js';\n");
    const imported = run();
    assert.equal(imported.status, 1, imported.stdout);
    assert.match(imported.stderr, /_900001_\/l2\/a\.js imports a defs file: \.\/a\.defs\.js\nDECISION \(Wagner/u);
    assert.equal(existsSync(zip), false);

    put('dist/local/_900001_/l2/a.js', 'export const a = 1;\n');
    put('dist/local/_900001_/l2/a.defs.js', 'export {};\n');
    const carried = run();
    assert.equal(carried.status, 1, carried.stdout);
    assert.match(carried.stderr, /compiled\.zip carries 1 defs file\(s\): _900001_\/l2\/a\.defs\.js\nDECISION \(Wagner/u);
    assert.equal(existsSync(zip), false);

    rmSync(join(root, 'dist/local/_900001_/l2/a.defs.js'));
    const clean = run();
    assert.equal(clean.status, 0, `${clean.stdout}\n${clean.stderr}`);
    assert.equal(existsSync(zip), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('rt400: um build velho em dist/mls-<id> não monta o zip do cliente', { timeout: 120_000 }, () => {
  const root = mkdtempSync(join(tmpdir(), 'rt400obj-'));
  const put = (rel, text) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  try {
    cpSync(join(MLS_BASE, 'scripts'), join(root, 'scripts'), { recursive: true });
    symlinkSync(join(MLS_BASE, 'node_modules'), join(root, 'node_modules'));
    put('mls-900001/l2/a.ts', 'export const a = 1;\n');
    put('dist/mls-900001/l2/a.js', 'export const a = 1;\n');
    const run = spawnSync(process.execPath, ['scripts/buildClientObj.mjs', '--client', '900001'], { cwd: root, encoding: 'utf8' });
    assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
    assert.match(run.stdout, /compiled\.zip SKIPPED: no local build found \(looked for dist\/local\/_900001_\/l2\)/u);
    assert.equal(existsSync(join(root, 'mls-900001', 'obj', 'compiled.zip')), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

