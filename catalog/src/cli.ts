import { DOMParser } from '@xmldom/xmldom';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { setXmlParser } from '../../packages/core/src/io/xml.js';
import { catalogServiceId, type ServiceCatalog } from '../../packages/core/src/catalog.js';
import { discoverServices } from './discover.js';
import { buildCatalog, harvestService, httpFetcher, type CatalogSource } from './harvest.js';
import { formatCatalog, formatSources, reportMarkdown, type DiscoveryResult } from './format.js';

/**
 * Recolecta el catálogo de servicios:
 *   tsx src/cli.ts [--discover] [--report informe.md]
 * Con --discover (y credenciales de la API de Claude), busca servicios nuevos y añade a
 * `sources.json` los que responden a GetCapabilities.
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

let discovery: DiscoveryResult | null = null;
if (args.includes('--discover')) {
  if (!process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN) {
    console.warn('Sin ANTHROPIC_API_KEY: se omite la búsqueda de servicios nuevos.');
  } else {
    discovery = { added: [], rejected: [] };
    try {
      const known = new Set(sources.map((s) => catalogServiceId(s.url)));
      for (const p of await discoverServices(sources)) {
        const id = catalogServiceId(p.url);
        if (known.has(id)) continue;
        known.add(id);
        const src: CatalogSource = { kind: p.tipo, url: p.url, organism: p.organismo, keywords: p.temas, origin: 'ia' };
        try {
          const svc = await harvestService(src, fetcher);
          if (!svc.layers.length) throw new Error('ninguna capa en Web Mercator');
          sources.push(src);
          discovery.added.push(src);
        } catch (err) {
          discovery.rejected.push({ url: p.url, error: err instanceof Error ? err.message : String(err) });
        }
      }
    } catch (err) {
      discovery.error = err instanceof Error ? err.message : String(err);
      console.error(`Búsqueda con IA: ${discovery.error}`);
    }
  }
}

const { catalog, report } = await buildCatalog(sources, previous, fetcher);
if (!report.ok.length) {
  console.error('No ha respondido ningún servicio: no se modifica el catálogo.');
  process.exit(1);
}
writeFileSync(OUTPUT, formatCatalog(catalog));
writeFileSync(SOURCES, formatSources(sources));
const md = reportMarkdown(catalog, report, discovery);
if (reportPath) writeFileSync(reportPath, md);
console.log(md);
