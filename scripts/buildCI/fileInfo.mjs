// fileInfo.mjs — gera preBuild/fileinfos.json (port do createFileInfo do mls-ci).
//
// Inventário do projeto ALVO: arquivos dos níveis l1–l7 (todas as extensões)
// + arquivos de raiz relevantes com prefixo `l0/`. Para cada um: OID do blob
// no git (`git ls-tree -r HEAD`), tamanho em bytes e data do último commit
// (`git log -1 --format=%aI -- <arquivo>`).
//
// Os comandos git rodam com cwd = mls-<id>/ (o .git é o do checkout do
// projeto, não o do mls-base). Retorna o lastModify (ISO) usado no callWork.

import AdmZip from 'adm-zip';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { bufferOverflowMessage, isBufferOverflow, PROCESS_MAX_BUFFER } from '../processLimits.mjs';

const execFileAsync = promisify(execFile);

// Arquivos de raiz que entram como l0/ (mesma lista do mls-ci); package.json e
// tsconfig.json são pulados quando existe a versão "lib"/config que os gera.
const ROOT_FILES = ['package.json', 'README.md', 'readme.md'];//'tsconfig.json', 'config.json', 'mlsDep.json', 'packagelib.json', 'tsconfiglib.json'

async function git(cwd, args) {
  try {
    const { stdout } = await execFileAsync('git', args, { cwd, maxBuffer: PROCESS_MAX_BUFFER });
    return stdout.trim();
  } catch (error) {
    if (isBufferOverflow(error)) throw new Error(bufferOverflowMessage(`git ${args.join(' ')}`), { cause: error });
    throw error;
  }
}

// Map<caminho relativo, OID do blob> do HEAD
export async function gitBlobOids(targetDir) {
  const out = await git(targetDir, ['ls-tree', '--full-name', '-r', 'HEAD']);
  const oids = new Map();
  for (const line of out.split('\n')) {
    const m = /^\S+ \S+ (\S+)\t(.+)$/.exec(line);
    if (m) oids.set(m[2], m[1]);
  }
  return oids;
}

const GIT_LOG_CONCURRENCY = 8;

// Results keep the order of `items`; at most `limit` callbacks run at once.
async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next;
      next += 1;
      results[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

async function gitLastCommitDate(targetDir, relPath) {
  try {
    const out = await git(targetDir, ['log', '-1', '--format=%aI', '--', relPath]);
    if (out) return new Date(out).toISOString();
  } catch { /* fora do git -> data atual, como no mls-ci */ }
  return new Date().toISOString();
}

async function walkLevelFiles(targetDir, level) {
  const dir = join(targetDir, level);
  if (!existsSync(dir)) return [];
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    const abs = join(entry.parentPath ?? entry.path, entry.name);
    out.push(abs.slice(targetDir.length + 1).split('\\').join('/'));
  }
  return out.sort();
}

export async function createFileInfo({ targetDir, levels, log }) {
  const rootEntries = (await readdir(targetDir)).sort();
  const hasPackageLib = rootEntries.includes('packagelib.json');
  const hasTsconfigLib = rootEntries.includes('tsconfiglib.json');
  const hasConfig = rootEntries.includes('config.json');
  const hasDep = rootEntries.includes('mlsDep.json');

  // ordem do gabarito: entradas da raiz em ordem alfabética, recursão inline
  const files = []; // {shortPath, dataPath}
  for (const name of rootEntries) {
    if (levels.includes(name)) {
      for (const rel of await walkLevelFiles(targetDir, name)) {
        files.push({ shortPath: rel, dataPath: rel });
      }
    } else if (ROOT_FILES.includes(name)) {
      if (name === 'package.json' && hasPackageLib) continue;
      if (name === 'tsconfig.json' && (hasTsconfigLib || hasConfig || hasDep)) continue;
      files.push({ shortPath: `l0/${name}`, dataPath: name });
    }
  }

  // versionRef: git blob OIDs when the project is a git checkout (CI parity).
  // Projects synced without .git (runtime VM, collab-synced clients) fall back
  // to sha1 of the content + file mtime — same scheme as buildClientObj.mjs.
  const isGitCheckout = existsSync(join(targetDir, '.git'));
  const oids = isGitCheckout ? await gitBlobOids(targetDir) : new Map();
  if (!isGitCheckout) log('fileinfo', 'no .git — versionRef falls back to content sha1, update_at to file mtime');
  // rt193: `git log -1 -- <file>` per file is one process each (2.7k files in
  // 102047 = 30 s on a Mac, worse on the VM). A file whose blob is the same as in
  // the previous inventory keeps its previous update_at; only the others ask git,
  // a few at a time. A bulk `git log --name-only` is NOT equivalent: it sees side
  // branches that a merge discarded and the per-file log does not (measured).
  const previous = await readPreviousFileInfos(targetDir, log);
  const previousByPath = new Map((previous?.files ?? []).map((file) => [file.shortPath, file]));
  let reused = 0;
  const fileInfos = await mapLimit(files, GIT_LOG_CONCURRENCY, async ({ shortPath, dataPath }) => {
    const absPath = join(targetDir, dataPath);
    const { size, mtime } = await stat(absPath);
    let versionRef = oids.get(dataPath);
    if (!versionRef) {
      versionRef = createHash('sha1').update(await readFile(absPath)).digest('hex');
    }
    let updateAt = mtime.toISOString();
    if (isGitCheckout) {
      const before = previousByPath.get(shortPath);
      if (before && before.versionRef === versionRef && typeof before.update_at === 'string' && before.update_at) {
        updateAt = before.update_at;
        reused += 1;
      } else {
        updateAt = await gitLastCommitDate(targetDir, dataPath);
      }
    }
    return { shortPath, versionRef, Length: size, update_at: updateAt };
  });
  if (isGitCheckout) log('fileinfo', `update_at reused from the previous inventory for ${reused}/${fileInfos.length} files`);

  const differ = previous ? diffCount(previous.files, fileInfos) : fileInfos.length;
  const unchanged = differ === 0 && typeof previous?.lastModified === 'string' && previous.lastModified.length > 0;
  const lastModify = unchanged ? previous.lastModified : new Date().toISOString();
  log('fileinfo', unchanged
    ? `fileinfo: unchanged, lastModified kept ${lastModify}`
    : `fileinfo: changed (${differ} files differ)`);
  log('fileinfo', `${fileInfos.length} files inventoried`);
  const result = { lastModified: lastModify, files: fileInfos };
  return { result, lastModify };
}

// Previous inventory lives in the project's obj/compiled.zip (written on the
// prior build). Compared as (shortPath, versionRef, Length) only — update_at
// stays per-file and is not part of the stamp.
async function readPreviousFileInfos(targetDir, log) {
  const zipPath = join(targetDir, 'obj', 'compiled.zip');
  if (!existsSync(zipPath)) return null;
  try {
    const entry = new AdmZip(zipPath).getEntry('fileinfos.json');
    if (!entry) throw new Error('fileinfos.json missing');
    const parsed = JSON.parse(entry.getData().toString('utf8'));
    if (!parsed || !Array.isArray(parsed.files)) throw new Error('fileinfos.json has no files');
    return parsed;
  } catch (err) {
    log('fileinfo', `fileinfo: previous compiled.zip unreadable (${err instanceof Error ? err.message : err})`);
    return null;
  }
}

function diffCount(previousFiles, nextFiles) {
  const prev = new Map(previousFiles.map((file) => [file.shortPath, file]));
  const next = new Map(nextFiles.map((file) => [file.shortPath, file]));
  let n = 0;
  for (const path of new Set([...prev.keys(), ...next.keys()])) {
    const a = prev.get(path);
    const b = next.get(path);
    if (!a || !b || a.versionRef !== b.versionRef || Number(a.Length) !== Number(b.Length)) n++;
  }
  return n;
}

export async function writeFileInfo({ stageRoot, targetDir, levels, log }) {
  const { result, lastModify } = await createFileInfo({ targetDir, levels, log });
  await writeFile(join(stageRoot, 'preBuild', 'fileinfos.json'), JSON.stringify(result, null, 2), 'utf8');
  return lastModify;
}
