import { DOMParser } from '@xmldom/xmldom';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { setXmlParser } from '../../packages/core/src/io/xml.js';
import { buildCatalog, checkSources, httpFetcher, UnreachableError, type CatalogSource, type Fetcher } from '../src/harvest.js';
import { checkMarkdown, formatCatalog, formatSources, reportMarkdown } from '../src/format.js';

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

  it('sin conexión (Asturias corta las de centros de datos) se mantiene sin comprobar; con error del servicio (MITECO) no entra', async () => {
    const srcs: CatalogSource[] = [
      { kind: 'wms', url: 'https://sig.asturias.test/BIC/MapServer/WMSServer', organism: 'Principado de Asturias', title: 'Bienes de Interés Cultural', origin: 'idee' },
      { kind: 'wms', url: 'https://wms.mapama.test/sig/Agua/CuencasCauces', organism: 'MITECO', title: 'Cuencas', origin: 'idee' },
    ];
    const f: Fetcher = async (url) => {
      if (url.includes('asturias')) throw new UnreachableError('fetch failed');
      return '<ServiceExceptionReport version="1.1.1"><ServiceException>Referencia a objeto no establecida</ServiceException></ServiceExceptionReport>';
    };
    const old = { id: 'sig.asturias.test/bic/mapserver/wmsserver', kind: 'wms' as const, url: srcs[0]!.url, title: 'BIC', organism: 'X', layers: [{ name: 'a', title: 'A' }], failingSince: '2026-01-01' };
    // Nunca comprobado: entra sin capas, marcado
    let r = await buildCatalog(srcs, null, f, { now: new Date('2026-12-07T03:00:00Z') });
    expect(r.catalog.services.map((s) => [s.title, s.layers.length, s.unverified])).toEqual([['Bienes de Interés Cultural', 0, true]]);
    expect(r.report.unreachable).toEqual([srcs[0]!.url]);
    expect(reportMarkdown(r.catalog, r.report)).toContain('Sin conexión: 1');
    // Con capas de antes: se conservan y no se retira aunque lleve meses sin conexión
    r = await buildCatalog(srcs, { version: 1, services: [old] }, f, { now: new Date('2026-12-07T03:00:00Z') });
    expect(r.catalog.services).toHaveLength(1);
    expect(r.catalog.services[0]).toMatchObject({ layers: [{ name: 'a' }], error: 'fetch failed' });
    expect(r.report.retired).toEqual([]);
  });

  it('el descargador distingue sin conexión (red, tiempo) de los errores del servicio', async () => {
    const real = globalThis.fetch;
    try {
      globalThis.fetch = (async () => {
        throw new TypeError('fetch failed');
      }) as typeof fetch;
      await expect(httpFetcher(1000)('https://x.test')).rejects.toBeInstanceOf(UnreachableError);
      globalThis.fetch = (async () => new Response('no', { status: 404 })) as typeof fetch;
      const err = await httpFetcher(1000)('https://x.test').catch((e: unknown) => e);
      expect(err).not.toBeInstanceOf(UnreachableError);
      expect((err as Error).message).toBe('HTTP 404');
    } finally {
      globalThis.fetch = real;
    }
  });

  it('retira los que llevan más de 4 semanas sin responder; si vuelven a responder, se quita la marca', async () => {
    const old = { id: 'caido.ejemplo.test/wms', kind: 'wms' as const, url: 'https://caido.ejemplo.test/wms', title: 'Antiguo', organism: 'X', layers: [{ name: 'a', title: 'A' }] };
    // Primer fallo: se anota la fecha
    let r = await buildCatalog(sources, { version: 1, services: [old] }, fetcher, { now: new Date('2026-12-07T03:00:00Z') });
    expect(r.catalog.services.find((s) => s.id === old.id)).toMatchObject({ error: 'HTTP 503', failingSince: '2026-12-07' });
    // Tres semanas después sigue (conserva la fecha del primer fallo)
    r = await buildCatalog(sources, r.catalog, fetcher, { now: new Date('2026-12-28T03:00:00Z') });
    expect(r.catalog.services.find((s) => s.id === old.id)).toMatchObject({ failingSince: '2026-12-07' });
    expect(r.report.retired).toEqual([]);
    // Cinco semanas: se retira y el informe lo dice
    r = await buildCatalog(sources, r.catalog, fetcher, { now: new Date('2027-01-11T03:00:00Z') });
    expect(r.catalog.services.find((s) => s.id === old.id)).toBeUndefined();
    expect(r.report.retired).toEqual([{ url: old.url, since: '2026-12-07' }]);
    expect(reportMarkdown(r.catalog, r.report)).toContain('Retirados: 1');
    // Si responde, vuelve sin marcas de error
    const back = await buildCatalog(sources, { version: 1, services: [{ ...old, error: 'HTTP 503', failingSince: '2026-12-07' }] }, async (u) => (u.startsWith('https://caido.ejemplo.test') ? fixture('wms-130.xml') : fetcher(u)));
    const svc = back.catalog.services.find((s) => s.id === old.id)!;
    expect(svc.error).toBeUndefined();
    expect(svc.failingSince).toBeUndefined();
  });

  it('escribe un servicio por línea (JSON válido) y un informe legible', async () => {
    const { catalog, report } = await buildCatalog(sources, null, fetcher);
    const text = formatCatalog(catalog);
    expect(JSON.parse(text)).toEqual(catalog);
    expect(text.split('\n')).toHaveLength(catalog.services.length + 3);
    expect(JSON.parse(formatSources(sources))).toEqual(sources);
    const md = reportMarkdown(catalog, report);
    expect(md).toContain('2 servicios');
    expect(md).toContain('https://caido.ejemplo.test/wms: HTTP 503');
  });

  it('comprueba servicios nuevos: responden, sin capas visibles o caídos', async () => {
    const results = await checkSources([...sources, { kind: 'wms', url: 'https://utm.ejemplo.test/wms', organism: 'D', origin: 'ia' }], async (url) =>
      url.startsWith('https://utm.ejemplo.test') ? fixture('wms-130.xml').replace(/<CRS>EPSG:3857<\/CRS>/g, '') : fetcher(url),
    );
    expect(results.map((r) => [r.source.organism, r.error ?? `${r.layers}`])).toEqual([
      ['Organismo A', expect.stringMatching(/^\d+$/)],
      ['Organismo B', '1'],
      ['Organismo C', 'HTTP 503'],
      ['D', 'ninguna capa en Web Mercator (EPSG:3857)'],
    ]);
    const md = checkMarkdown(results);
    expect(md).toContain('2 de 4 servicios nuevos no valen');
    expect(md).toContain('| ❌ | WMS https://caido.ejemplo.test/wms | Organismo C | HTTP 503 |');
    expect(checkMarkdown([])).toContain('No hay servicios nuevos');
  });
});
