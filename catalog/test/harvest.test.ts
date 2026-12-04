import { DOMParser } from '@xmldom/xmldom';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { setXmlParser } from '../../packages/core/src/io/xml.js';
import { buildCatalog, type CatalogSource, type Fetcher } from '../src/harvest.js';
import { formatCatalog, formatSources, reportMarkdown } from '../src/format.js';

setXmlParser(DOMParser as never);
const fixture = (n: string) => readFileSync(new URL(`../../packages/core/test/fixtures/${n}`, import.meta.url), 'utf8');

const sources: CatalogSource[] = [
  { kind: 'wms', url: 'https://wms.ejemplo.test/wms', organism: 'Organismo A', keywords: ['carreteras'] },
  { kind: 'wmts', url: 'https://wmts.ejemplo.test/pnoa', organism: 'Organismo B' },
  { kind: 'wms', url: 'https://caido.ejemplo.test/wms', organism: 'Organismo C' },
];

const fetcher: Fetcher = async (url) => {
  if (url.startsWith('https://wms.ejemplo.test')) return fixture('wms-130.xml');
  if (url.startsWith('https://wmts.ejemplo.test')) return fixture('wmts-kvp.xml');
  throw new Error('HTTP 503');
};

describe('Recolección del catálogo', () => {
  it('lee cada servicio, guarda sus capas visibles y ordena el resultado', async () => {
    const { catalog, report } = await buildCatalog(sources, null, fetcher);
    expect(catalog.services.map((s) => [s.kind, s.id, s.organism])).toEqual([
      ['wms', 'wms.ejemplo.test/wms', 'Organismo A'],
      ['wmts', 'wmts.ejemplo.test/pnoa', 'Organismo B'],
    ]);
    const wms = catalog.services[0]!;
    expect(wms).toMatchObject({ title: 'Servicio de prueba', keywords: ['carreteras'], origin: 'manual' });
    expect(wms.layers.map((l) => l.name)).toContain('carreteras');
    expect(report.ok).toHaveLength(2);
    expect(report.failed).toEqual([{ url: 'https://caido.ejemplo.test/wms', error: 'HTTP 503' }]);
  });

  it('si un servicio no responde, conserva su entrada anterior con el error', async () => {
    const previous = { version: 1 as const, services: [{ id: 'caido.ejemplo.test/wms', kind: 'wms' as const, url: 'https://caido.ejemplo.test/wms', title: 'Antiguo', organism: 'X', layers: [{ name: 'a', title: 'A' }] }] };
    const { catalog } = await buildCatalog(sources, previous, fetcher);
    const kept = catalog.services.find((s) => s.id === 'caido.ejemplo.test/wms');
    expect(kept).toMatchObject({ title: 'Antiguo', organism: 'Organismo C', error: 'HTTP 503', layers: [{ name: 'a' }] });
  });

  it('escribe un servicio por línea (JSON válido) y un informe legible', async () => {
    const { catalog, report } = await buildCatalog(sources, null, fetcher);
    const text = formatCatalog(catalog);
    expect(JSON.parse(text)).toEqual(catalog);
    expect(text.split('\n')).toHaveLength(catalog.services.length + 3);
    expect(JSON.parse(formatSources(sources))).toEqual(sources);
    const md = reportMarkdown(catalog, report, { added: [sources[1]!], rejected: [{ url: 'https://x.test', error: 'HTTP 404' }] });
    expect(md).toContain('2 servicios');
    expect(md).toContain('Servicios nuevos');
    expect(md).toContain('https://caido.ejemplo.test/wms: HTTP 503');
  });
});
