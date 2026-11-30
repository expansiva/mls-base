import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFileInfo, gitBlobOids } from './fileInfo.mjs';

const LEVELS = ['l2'];
const KEPT = '2020-01-01T00:00:00.000Z';

function project() {
  const targetDir = mkdtempSync(join(tmpdir(), 'fileinfo-'));
  mkdirSync(join(targetDir, 'l2'), { recursive: true });
  writeFileSync(join(targetDir, 'l2', 'a.ts'), 'hello\n');
  return targetDir;
}

function logsOf() {
  const lines = [];
  return { lines, log: (_stage, msg) => lines.push(msg) };
}

function writePreviousZip(targetDir, fileInfos) {
  const obj = join(targetDir, 'obj');
  mkdirSync(obj, { recursive: true });
  const jsonPath = join(obj, 'fileinfos.json');
  writeFileSync(jsonPath, JSON.stringify(fileInfos));
  execFileSync('zip', ['-j', '-q', join(obj, 'compiled.zip'), jsonPath]);
}

test('no previous zip stamps a new lastModified', async () => {
  const targetDir = project();
  try {
    const { lines, log } = logsOf();
    const before = Date.now();
    const { lastModify } = await createFileInfo({ targetDir, levels: LEVELS, log });
    assert.ok(Date.parse(lastModify) >= before);
    assert.ok(lines.some((line) => line.startsWith('fileinfo: changed (')));
  } finally {
    rmSync(targetDir, { recursive: true, force: true });
  }
});

test('identical previous zip keeps lastModified', async () => {
  const targetDir = project();
  try {
    const first = await createFileInfo({ targetDir, levels: LEVELS, log: () => {} });
    writePreviousZip(targetDir, { ...first.result, lastModified: KEPT });
    const { lines, log } = logsOf();
    const { result, lastModify } = await createFileInfo({ targetDir, levels: LEVELS, log });
    assert.equal(lastModify, KEPT);
    assert.equal(result.lastModified, KEPT);
    assert.ok(lines.includes(`fileinfo: unchanged, lastModified kept ${KEPT}`));
    assert.notEqual(result.files[0].update_at, 'keep-me');
  } finally {
    rmSync(targetDir, { recursive: true, force: true });
  }
});

test('one different versionRef stamps a new lastModified', async () => {
  const targetDir = project();
  try {
    const first = await createFileInfo({ targetDir, levels: LEVELS, log: () => {} });
    const files = first.result.files.map((file, i) => i === 0
      ? { ...file, versionRef: 'different', update_at: 'keep-me' }
      : file);
    writePreviousZip(targetDir, { lastModified: KEPT, files });
    const { lines, log } = logsOf();
    const before = Date.now();
    const { result, lastModify } = await createFileInfo({ targetDir, levels: LEVELS, log });
    assert.ok(Date.parse(lastModify) >= before);
    assert.notEqual(lastModify, KEPT);
    assert.ok(lines.includes('fileinfo: changed (1 files differ)'));
    assert.notEqual(result.files[0].update_at, 'keep-me');
  } finally {
    rmSync(targetDir, { recursive: true, force: true });
  }
});

test('unreadable previous zip stamps a new lastModified and warns', async () => {
  const targetDir = project();
  try {
    const obj = join(targetDir, 'obj');
    mkdirSync(obj, { recursive: true });
    writeFileSync(join(obj, 'compiled.zip'), 'not a zip');
    const { lines, log } = logsOf();
    const before = Date.now();
    const { lastModify } = await createFileInfo({ targetDir, levels: LEVELS, log });
    assert.ok(Date.parse(lastModify) >= before);
    assert.ok(lines.some((line) => line.startsWith('fileinfo: previous compiled.zip unreadable (')));
    assert.ok(lines.some((line) => line.startsWith('fileinfo: changed (')));
  } finally {
    rmSync(targetDir, { recursive: true, force: true });
  }
});

function gitProject() {
  const targetDir = project();
  const env = { ...process.env, GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@example.com', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@example.com' };
  const git = (...args) => execFileSync('git', args, { cwd: targetDir, env, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  writeFileSync(join(targetDir, 'l2', 'b.ts'), 'bee\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'one', '--date', '2026-01-01T10:00:00Z');
  return { targetDir, git, env };
}

test('rt193: arquivo com o mesmo blob do inventário anterior reaproveita o update_at; o alterado pergunta ao git', async () => {
  const { targetDir, git, env } = gitProject();
  try {
    const first = await createFileInfo({ targetDir, levels: LEVELS, log: () => {} });
    const sentinel = '2001-01-01T00:00:00.000Z';
    writePreviousZip(targetDir, {
      lastModified: KEPT,
      files: first.result.files.map((file) => ({ ...file, update_at: sentinel })),
    });
    // b.ts muda e é commitado: o blob difere do inventário anterior.
    writeFileSync(join(targetDir, 'l2', 'b.ts'), 'bee two\n');
    execFileSync('git', ['add', '-A'], { cwd: targetDir, env });
    execFileSync('git', ['commit', '-q', '-m', 'two', '--date', '2026-02-02T10:00:00Z'], { cwd: targetDir, env: { ...env, GIT_AUTHOR_DATE: '2026-02-02T10:00:00Z' } });
    const { lines, log } = logsOf();
    const { result } = await createFileInfo({ targetDir, levels: LEVELS, log });
    const byPath = Object.fromEntries(result.files.map((file) => [file.shortPath, file]));
    assert.equal(byPath['l2/a.ts'].update_at, sentinel);
    assert.equal(byPath['l2/b.ts'].update_at, new Date(git('log', '-1', '--format=%aI', '--', 'l2/b.ts')).toISOString());
    assert.notEqual(byPath['l2/b.ts'].update_at, sentinel);
    assert.ok(lines.includes('update_at reused from the previous inventory for 1/2 files'));
  } finally {
    rmSync(targetDir, { recursive: true, force: true });
  }
});

test('rt193: sem inventário anterior, todo update_at vem do git, na ordem dos arquivos', async () => {
  const { targetDir, git } = gitProject();
  try {
    const { result } = await createFileInfo({ targetDir, levels: LEVELS, log: () => {} });
    assert.deepEqual(result.files.map((file) => file.shortPath), ['l2/a.ts', 'l2/b.ts']);
    for (const file of result.files) {
      assert.equal(file.update_at, new Date(git('log', '-1', '--format=%aI', '--', file.shortPath)).toISOString());
    }
  } finally {
    rmSync(targetDir, { recursive: true, force: true });
  }
});

test('rt346: the git listing may pass 1 MiB — the limit is the PROCESS_MAX_BUFFER, not the default of the runtime', async () => {
  const targetDir = mkdtempSync(join(tmpdir(), 'fileinfo-big-'));
  try {
    execFileSync('git', ['init', '-q'], { cwd: targetDir });
    // 4.000 paths of ~300 characters: the `ls-tree -r HEAD` output is over the 1 MiB default
    const dir = join(targetDir, 'l2', 'x'.repeat(120), 'y'.repeat(120));
    mkdirSync(dir, { recursive: true });
    for (let i = 0; i < 4000; i += 1) writeFileSync(join(dir, `file${i}.ts`), `${i}\n`);
    execFileSync('git', ['add', '-A'], { cwd: targetDir });
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'big'], { cwd: targetDir });
    const listed = execFileSync('git', ['ls-tree', '--full-name', '-r', 'HEAD'], { cwd: targetDir, maxBuffer: 64 * 1024 * 1024 }).length;
    assert.ok(listed > 1024 * 1024, `the fixture must pass 1 MiB (was ${listed})`);
    const oids = await gitBlobOids(targetDir);
    assert.equal(oids.size, 4000, 'every file of the listing is read');
  } finally {
    rmSync(targetDir, { recursive: true, force: true });
  }
});

test('rt346: an overflow names the command and the limit', async () => {
  const { bufferOverflowMessage, isBufferOverflow, PROCESS_MAX_BUFFER } = await import('../processLimits.mjs');
  assert.equal(isBufferOverflow({ code: 'ENOBUFS' }), true);
  assert.equal(isBufferOverflow({ code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER', message: 'stdout maxBuffer length exceeded' }), true);
  assert.equal(isBufferOverflow(new Error('boom')), false);
  assert.ok(PROCESS_MAX_BUFFER >= 16 * 1024 * 1024);
  const message = bufferOverflowMessage('git ls-tree --full-name -r HEAD');
  assert.ok(message.includes('git ls-tree --full-name -r HEAD') && message.includes(String(PROCESS_MAX_BUFFER)));
});
