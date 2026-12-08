import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { forEachLimited, type CatalogSource } from '../src/harvest.js';
import { fetchIdeeSources, ideeServiceUrl, ideeSources, ideeTableUrl, IDEE_TABLES, mergeSources } from '../src/idee.js';
import { reportMarkdown } from '../src/format.js';

const table = (id: string) => JSON.parse(readFileSync(new URL(`./fixtures/idee-${id}.json`, import.meta.url), 'utf8')) as unknown;

describe('Directorio de servicios de la IDEE', () => {
  it('lee los WMS estatales, autonómicos, locales y de países vecinos, y los WMTS', async () => {
    const asked: string[] = [];
    const sources = await fetchIdeeSources(async (url) => {
      asked.push(url);
      const id = new URL(url).searchParams.get('_es_igncnig_dirserv72_DirectorioServiciosPortlet_INSTANCE_YZFuNrhnVi4f_id')!;
      return JSON.stringify(table(id));
    });
    expect(asked).toHaveLength(IDEE_TABLES.length);
    expect(asked[0]).toBe(ideeTableUrl('supVisWmsEst'));
    expect(sources.every((s) => s.origin === 'idee')).toBe(true);
    expect(sources.filter((s) => s.kind === 'wmts').length).toBeGreaterThan(0);
    // Estatal: el organismo, de la jerarquía del directorio
    expect(sources).toContainEqual({ kind: 'wms', url: 'https://wms-potencial-solar.idee.es/potencial-solar', organism: 'IDEE', title: 'Potencial solar', origin: 'idee' });
    // Autonómico: el organismo más concreto y la comunidad como palabra clave
    expect(sources).toContainEqual(expect.objectContaining({ url: 'https://idearagon.aragon.es/Visor2D', organism: 'Instituto Geográfico de Aragón', title: 'Cartografía básica', keywords: ['Aragón'] }));
    // Local: «Municipio - X | Título (Ayuntamiento de X)»
    expect(sources).toContainEqual(expect.objectContaining({ organism: 'Ayuntamiento de Roquetas de Mar', title: 'Cartografía básica', keywords: ['Andalucía', 'Roquetas de Mar'] }));
    // Países vecinos, sin mayúsculas sostenidas
    expect(sources).toContainEqual(expect.objectContaining({ kind: 'wmts', organism: 'Principado de Andorra' }));
  });

  it('URL del servicio: corrige erratas, conserva parámetros propios (map=) y quita los OGC', () => {
    expect(ideeServiceUrl({ url: ' https//www.ejemplo.es/wms ' })).toBe('https://www.ejemplo.es/wms');
    expect(ideeServiceUrl({ url: 'terramapas.icv.gva.es/0202/wmts' })).toBe('https://terramapas.icv.gva.es/0202/wmts');
    const map = ideeServiceUrl({ capa: 'https://pcivil.icgc.cat/ogc/geoservei?map=/opt/risc.map&service=wms&version=1.3.0&request=GetCapabilities', url: 'https://pcivil.icgc.cat/ogc/geoservei' })!;
    expect(new URL(map).searchParams.get('map')).toBe('/opt/risc.map');
    expect(new URL(map).searchParams.has('service')).toBe(false);
    expect(ideeServiceUrl({ capa: 'http://a.es/WMTS/1.0.0/WMTSCapabilities.xml?request=GetCapabilities&service=WMTS' })).toBe('http://a.es/WMTS/1.0.0/WMTSCapabilities.xml');
    expect(ideeServiceUrl({ url: 'no es una url' })).toBeNull();
  });

  it('falla si el directorio cambia de formato (y no se pierden los servicios)', async () => {
    expect(() => ideeSources({ otra: 1 }, 'wms')).toThrow('formato esperado');
    await expect(fetchIdeeSources(async () => '<html>mantenimiento</html>')).rejects.toThrow();
  });

  it('sin repetidos: manda la lista propia; un servicio registrado varias veces usa el título de su GetCapabilities', () => {
    const own: CatalogSource[] = [{ kind: 'wms', url: 'https://www.ign.es/wms-inspire/ign-base', organism: 'IGN', title: 'IGN Base', keywords: ['mapa base'] }];
    const idee: CatalogSource[] = [
      { kind: 'wms', url: 'https://www.ign.es/wms-inspire/ign-base?request=GetCapabilities', organism: 'Sistema Cartográfico Nacional', title: 'Mapa base', origin: 'idee' },
      { kind: 'wms', url: 'https://data.geopf.fr/wms-v/ows', organism: 'Francia', title: 'Biotopos', keywords: ['Francia'], origin: 'idee' },
      { kind: 'wms', url: 'https://data.geopf.fr/wms-v/ows', organism: 'Francia', title: 'Bosques', keywords: ['Francia'], origin: 'idee' },
      { kind: 'wmts', url: 'https://data.geopf.fr/wms-v/ows', organism: 'Francia', title: 'Otro tipo', origin: 'idee' },
    ];
    expect(mergeSources(own, idee)).toEqual([
      own[0],
      { kind: 'wms', url: 'https://data.geopf.fr/wms-v/ows', organism: 'Francia', keywords: ['Francia'], origin: 'idee' },
      idee[3],
    ]);
  });

  it('recolección: muchas peticiones a la vez, pero pocas contra el mismo servidor', async () => {
    const items = [...Array.from({ length: 12 }, (_, i) => `https://grande.es/s${i}`), ...Array.from({ length: 6 }, (_, i) => `https://otro${i}.es/wms`)];
    const now = new Map<string, number>();
    let maxHost = 0;
    let maxAll = 0;
    let all = 0;
    const done: number[] = [];
    await forEachLimited(
      items,
      (u) => new URL(u).host,
      async (u, i) => {
        const h = new URL(u).host;
        now.set(h, (now.get(h) ?? 0) + 1);
        all++;
        maxHost = Math.max(maxHost, now.get('grande.es') ?? 0);
        maxAll = Math.max(maxAll, all);
        await new Promise((r) => setTimeout(r, 5));
        now.set(h, now.get(h)! - 1);
        all--;
        done.push(i);
      },
      5,
      2,
    );
    expect(done.sort((a, b) => a - b)).toEqual(items.map((_, i) => i));
    expect(maxHost).toBe(2);
    expect(maxAll).toBe(5);
  });

  it('informe acotado: agrupa los fallos por motivo y no lista miles de servicios', () => {
    const failed = Array.from({ length: 400 }, (_, i) => ({ url: `https://s${i}.es/wms`, error: i % 3 ? 'sin respuesta en 20 s' : 'HTTP 404' }));
    const md = reportMarkdown({ version: 1, services: [] }, { ok: [], failed, empty: [], retired: [], unreachable: [] }, { sources: 2971, idee: 2959, bytes: 5 * 1048576 });
    expect(md).toContain('Revisados 2971 servicios');
    expect(md).toContain('5.0 MB');
    expect(md).toContain('- 266 × sin respuesta en 20 s');
    expect(md).toContain('- … y 250 más');
    expect(md.length).toBeLessThan(20000);
  });
});
