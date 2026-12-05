import { DOMParser } from '@xmldom/xmldom';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { setXmlParser } from '../../packages/core/src/io/xml.js';
import { catalogServiceId, type ServiceCatalog } from '../../packages/core/src/catalog.js';
import { buildCatalog, checkSources, httpFetcher, type CatalogSource } from './harvest.js';
import { checkMarkdown, formatCatalog, reportMarkdown } from './format.js';
import { fetchIdeeSources, mergeSources } from './idee.js';

/**
 * Catálogo de servicios:
 *   tsx src/cli.ts [--report informe.md]          recolecta los servicios de sources.json y del directorio
 *                                                 de la IDEE y escribe catalog.json
 *   tsx src/cli.ts --check [--report informe.md]  comprueba solo los servicios nuevos de sources.json
 *                                                 (los que aún no están en catalog.json); falla si alguno no responde
 */
setXmlParser(DOMParser as never);

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const SOURCES = here('../sources.json');
const OUTPUT = here('../../apps/demo/public/catalog.json');
const args = process.argv.slice(2);
const reportPath = args.includes('--report') ? args[args.indexOf('--report') + 1] : undefined;

const sources = JSON.parse(readFileSync(SOURCES, 'utf8')) as CatalogSource[];
const previous = existsSync(OUTPUT) ? (JSON.parse(readFileSync(OUTPUT, 'utf8')) as ServiceCatalog) : null;
const fetcher = httpFetcher();
const write = (md: string) => {
  if (reportPath) writeFileSync(reportPath, md);
  console.log(md);
};

if (args.includes('--check')) {
  const known = new Set((previous?.services ?? []).map((s) => s.id));
  const fresh = sources.filter((s) => !known.has(catalogServiceId(s.url)));
  const results = await checkSources(fresh, fetcher);
  write(checkMarkdown(results));
  process.exit(results.some((r) => r.error) ? 1 : 0);
}

// Directorio de la IDEE: si no responde, se repiten sus servicios del catálogo anterior
let idee: CatalogSource[];
let ideeError: string | undefined;
try {
  idee = await fetchIdeeSources(httpFetcher(120000));
  console.error(`Directorio de la IDEE: ${idee.length} servicios.`);
} catch (err) {
  ideeError = err instanceof Error ? err.message : String(err);
  idee = (previous?.services ?? []).filter((s) => s.origin === 'idee').map((s) => ({ kind: s.kind, url: s.url, organism: s.organism, title: s.title, ...(s.keywords ? { keywords: s.keywords } : {}), origin: 'idee' as const }));
  console.error(`El directorio de la IDEE no responde (${ideeError}): se usan los ${idee.length} servicios del catálogo anterior.`);
}
const all = mergeSources(sources, idee);
const started = Date.now();
const { catalog, report } = await buildCatalog(all, previous, httpFetcher(20000), {
  onProgress: (done, total) => {
    if (done % 100 === 0 || done === total) console.error(`${done}/${total} servicios (${Math.round((Date.now() - started) / 1000)} s)`);
  },
});
if (!report.ok.length) {
  console.error('No ha respondido ningún servicio: no se modifica el catálogo.');
  process.exit(1);
}
const text = formatCatalog(catalog);
writeFileSync(OUTPUT, text);
write(reportMarkdown(catalog, report, { sources: all.length, idee: all.filter((x) => x.origin === 'idee').length, ideeError, bytes: Buffer.byteLength(text) }));
