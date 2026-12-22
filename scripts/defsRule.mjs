// DECISION (Wagner, 22/12/2026): a `.defs.ts` is a planning file, and only the agents read it. It is never compiled nor
// imported, and the running app never opens it, not even as text: the server uses what the generated code exports.
//
// The rule lives here and nowhere else; the emitter, the server build and both browser zips ask it.

import ts from 'typescript';

export const DEFS_MESSAGE = 'DECISION (Wagner, 22/12/2026): a `.defs.ts` is a planning file, and only the agents read it. '
  + 'It is never compiled nor imported, and the running app never opens it, not even as text: the server uses what the generated code exports.';

/**
 * The closed list of defs that are still compiled, by path inside mls-base. A client project is never in it.
 * `paths` are the exact files of a row whose names are fixed (the platform catalogs); the build reads them.
 */
export const DEFS_EXCEPTIONS = [
  {
    id: 'platform-catalogs',
    owner: 'runtime',
    reason: 'the New Release in the browser and the L2 generator (d2Bff, d2SharedDerive) still import these four',
    leaves: 'when L2, What and L1 read them with platformCatalog of mls-102034 (rt398); then emitL4Defs of the build goes too',
    paths: ['mdm', 'tdm', 'ddm', 'platform'].map((name) => `mls-102034/l4/ontology/${name}.defs.ts`),
    pattern: /^mls-102034\/l4\/ontology\/(?:mdm|tdm|ddm|platform)\.defs\./u,
  },
  {
    id: 'molecules',
    owner: 'molecules',
    reason: 'the index.defs of the molecules',
    leaves: "with Wagner's decision about index.defs",
    pattern: /^mls-(?:102040|102020)\/l2\/molecules\/.*\.defs\./u,
  },
  {
    id: 'libs',
    owner: 'gerarApp and collab-workspace',
    reason: 'libMindMap imports them as code',
    leaves: 'when libMindMap reads them as text or goes away',
    pattern: /^mls-(?:102025|102027|102029|102036|100554|100555)\/l2\/.*\.defs\./u,
  },
];

const DEFS_FILE_RE = /\.defs\.(?:ts|js|js\.map)$/u;

export function isDefsFile(path) {
  return DEFS_FILE_RE.test(String(path));
}

/** `mls-<id>/...` of a source path, a dist path (`_<id>_/...`), a zip entry or an absolute path inside a tree. */
function projectPath(path) {
  const posix = String(path).split('\\').join('/');
  const found = /(?:^|\/)(?:mls-(\d+)|_(\d+)_)\/((?:core|l\d|types)\/.*)$/u.exec(posix);
  return found ? `mls-${found[1] ?? found[2]}/${found[3]}` : posix;
}

export function isDefsException(path) {
  const rel = projectPath(path);
  return DEFS_EXCEPTIONS.some((row) => row.pattern.test(rel));
}

function forbidden(path) {
  return isDefsFile(path) && !isDefsException(path);
}

function fail(what) {
  throw new Error(`${what}\n${DEFS_MESSAGE}`);
}

/** The files about to be compiled. */
export function assertNotDefs(files, who) {
  const found = files.filter(forbidden);
  if (found.length > 0) fail(`${who}: asked to compile ${found.length} defs file(s): ${found.slice(0, 5).join(', ')}`);
}

/** The defs imported by value in an emitted `.js` (`import`, `export … from`, `import()` of a fixed text). */
function defsImports(jsText) {
  if (!jsText.includes('.defs')) return [];
  const tree = ts.createSourceFile('emitted.js', jsText, ts.ScriptTarget.Latest, true);
  const found = [];
  const visit = (node) => {
    let specifier;
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      specifier = node.moduleSpecifier.text;
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0]
      && ts.isStringLiteralLike(node.arguments[0])) {
      specifier = node.arguments[0].text;
    }
    if (specifier && /\.defs(?:\.js|\.ts)?$/u.test(specifier.split('?')[0])) found.push(specifier.split('?')[0]);
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}

/** The repo path an import of `file` points to, as `mls-<id>/....defs.js`. */
function targetOf(file, specifier) {
  const named = specifier.endsWith('.js') || specifier.endsWith('.ts') ? specifier : `${specifier}.js`;
  if (named.startsWith('/')) return projectPath(named);
  const parts = projectPath(file).split('/').slice(0, -1);
  for (const part of named.split('/')) {
    if (part === '..') parts.pop();
    else if (part !== '.' && part !== '') parts.push(part);
  }
  return projectPath(parts.join('/'));
}

export function assertNoDefsImport(jsText, file) {
  const found = defsImports(jsText).filter((specifier) => !isDefsException(targetOf(file, specifier)));
  if (found.length > 0) fail(`${file} imports a defs file: ${found.join(', ')}`);
}

/** The names of an output: a dist folder or the entries of a zip. */
export function assertNoDefsOutput(names, where) {
  const found = names.filter(forbidden);
  if (found.length > 0) fail(`${where} carries ${found.length} defs file(s): ${found.slice(0, 5).join(', ')}`);
}
