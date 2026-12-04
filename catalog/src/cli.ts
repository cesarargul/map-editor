import { DOMParser } from '@xmldom/xmldom';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { setXmlParser } from '../../packages/core/src/io/xml.js';
import { catalogServiceId, type ServiceCatalog } from '../../packages/core/src/catalog.js';
import { buildCatalog, checkSources, httpFetcher, type CatalogSource } from './harvest.js';
import { checkMarkdown, formatCatalog, reportMarkdown } from './format.js';

/**
 * Catálogo de servicios:
 *   tsx src/cli.ts [--report informe.md]          recolecta todos los servicios y escribe catalog.json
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

const { catalog, report } = await buildCatalog(sources, previous, fetcher);
if (!report.ok.length) {
  console.error('No ha respondido ningún servicio: no se modifica el catálogo.');
  process.exit(1);
}
writeFileSync(OUTPUT, formatCatalog(catalog));
write(reportMarkdown(catalog, report));
