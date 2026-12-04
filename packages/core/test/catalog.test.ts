import { DOMParser } from '@xmldom/xmldom';
import { readFileSync } from 'node:fs';
import { setXmlParser } from '../src/io/index.js';
import { catalogServiceId, foldText, searchCatalog, wmsCatalogLayers, wmtsCatalogLayers, type ServiceCatalog } from '../src/catalog.js';
import { parseWmsCapabilities } from '../src/wms/capabilities.js';
import { parseWmtsCapabilities } from '../src/wmts/capabilities.js';

setXmlParser(DOMParser as never);
const fixture = (n: string) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8');

describe('Catálogo de servicios', () => {
  it('identificador estable de la URL, sin protocolo ni parámetros OGC', () => {
    expect(catalogServiceId('https://www.ign.es/wms-inspire/ign-base?SERVICE=WMS&request=GetCapabilities')).toBe('www.ign.es/wms-inspire/ign-base');
    expect(catalogServiceId('http://WWW.ign.es/wmts/pnoa-ma/')).toBe('www.ign.es/wmts/pnoa-ma');
    expect(catalogServiceId('https://servidor.test/wms.aspx?map=base&service=WMS')).toBe('servidor.test/wms.aspx?map=base');
  });

  it('solo guarda las capas que el mapa puede mostrar (Web Mercator)', () => {
    const wms = wmsCatalogLayers(parseWmsCapabilities(fixture('wms-130.xml')));
    expect(wms.map((l) => l.name)).toContain('carreteras');
    expect(wms.map((l) => l.name)).not.toContain('solo25830');
    expect(wms.find((l) => l.name === 'carreteras')).toMatchObject({ title: 'Carreteras', queryable: true });
    const wmts = wmtsCatalogLayers(parseWmtsCapabilities(fixture('wmts-kvp.xml')));
    expect(wmts).toEqual([{ name: 'OI.OrthoimageCoverage', title: 'Ortofoto', queryable: true, ...(wmts[0]!.abstract ? { abstract: wmts[0]!.abstract } : {}) }]);
  });

  const catalog: ServiceCatalog = {
    version: 1,
    services: [
      { id: 'a', kind: 'wms', url: 'https://a.test/wms', title: 'Hidrografía', organism: 'IGN', layers: [{ name: 'rios', title: 'Ríos' }, { name: 'embalses', title: 'Embalses y lagos', abstract: 'Masas de agua' }] },
      { id: 'b', kind: 'wmts', url: 'https://b.test/wmts', title: 'Ortofotos', organism: 'CNIG', keywords: ['PNOA'], layers: [{ name: 'OI', title: 'Ortoimagen' }] },
      { id: 'c', kind: 'wms', url: 'https://c.test/wms', title: 'Catastro', organism: 'Dirección General del Catastro', layers: [{ name: 'CP', title: 'Parcelas catastrales' }, { name: 'rios2', title: 'Cauces junto a ríos' }] },
    ],
  };

  it('busca sin tildes, con todas las palabras, y ordena por relevancia', () => {
    expect(foldText('Ríos  y CAUCES!')).toBe('rios y cauces');
    const r = searchCatalog(catalog, 'rios');
    expect(r.hits.map((h) => h.layer!.name)).toEqual(['rios', 'rios2']);
    // Palabras del servicio también cuentan: «agua» (resumen) + «IGN» (organismo)
    expect(searchCatalog(catalog, 'agua ign').hits.map((h) => h.layer!.name)).toEqual(['embalses']);
    expect(searchCatalog(catalog, 'pnoa').hits.map((h) => h.service.id)).toEqual(['b']);
    expect(searchCatalog(catalog, 'rios catastro').hits.map((h) => h.layer!.name)).toEqual(['rios2']);
    expect(searchCatalog(catalog, 'nada que encontrar').total).toBe(0);
  });

  it('un servicio aún sin capas se encuentra por sus datos', () => {
    const c: ServiceCatalog = { version: 1, services: [{ id: 'g', kind: 'wms', url: 'https://g.test/wms', title: 'Mapa geológico', organism: 'IGME', keywords: ['geología'], layers: [] }] };
    expect(searchCatalog(c, 'geologia igme').hits).toEqual([{ service: c.services[0], layer: null, score: 2 }]);
    expect(searchCatalog(c, 'rios').total).toBe(0);
  });

  it('filtra por tipo, limita y sin texto lista los servicios', () => {
    expect(searchCatalog(catalog, 'o', { kind: 'wmts' }).hits.every((h) => h.service.kind === 'wmts')).toBe(true);
    const all = searchCatalog(catalog, '', {});
    expect(all.hits.map((h) => [h.service.title, h.layer])).toEqual([
      ['Catastro', null],
      ['Hidrografía', null],
      ['Ortofotos', null],
    ]);
    const limited = searchCatalog(catalog, 'a', { limit: 2 });
    expect(limited.hits).toHaveLength(2);
    expect(limited.total).toBeGreaterThan(2);
  });
});
