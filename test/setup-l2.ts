import { readFileSync } from 'node:fs';
import { installMlsStub } from './mlsStub.js';
import { PLATFORM_CATALOG_FILES, primePlatformCatalog, type PlatformCatalogTexts } from '../mls-102034/l2/shared/platformCatalog.js';

if (typeof globalThis.document === 'undefined') {
  (globalThis as typeof globalThis & { document: { documentElement: { lang: string } } }).document = {
    documentElement: { lang: 'en' },
  };
}

installMlsStub();

// The agents read the platform catalog through `platformCatalog()`: the l2 tests get it loaded from disk.
primePlatformCatalog(Object.fromEntries(Object.entries(PLATFORM_CATALOG_FILES).map(
  ([name, file]) => [name, readFileSync(new URL(`../mls-102034/l4/ontology/${file}.defs.ts`, import.meta.url), 'utf8')],
)) as PlatformCatalogTexts);
