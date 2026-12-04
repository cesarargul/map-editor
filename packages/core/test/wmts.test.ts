import { DOMParser } from '@xmldom/xmldom';
import { readFileSync } from 'node:fs';
import { setXmlParser } from '../src/io/index.js';
import { crsCode, layerMercatorGrid, parseWmtsCapabilities, wmtsCapabilitiesUrl, wmtsTemplate } from '../src/wmts/capabilities.js';
import { parseWmsCapabilities } from '../src/wms/capabilities.js';
import { wmtsTileUrl } from '../src/wms/source.js';

setXmlParser(DOMParser as never);
const kvp = readFileSync(new URL('./fixtures/wmts-kvp.xml', import.meta.url), 'utf8');
const rest = readFileSync(new URL('./fixtures/wmts-rest.xml', import.meta.url), 'utf8');

describe('WMTS: GetCapabilities', () => {
  it('lee servicio, capas, estilos, formatos, matrices y la URL de GetTile', () => {
    const c = parseWmtsCapabilities(kvp);
    expect(c).toMatchObject({ title: 'Servicio WMTS de ortofotos', getTileUrl: 'https://wmts.ejemplo.test/pnoa?', featureInfoUrl: 'https://wmts.ejemplo.test/pnoa?' });
    expect(c.layers.map((l) => l.identifier)).toEqual(['OI.OrthoimageCoverage', 'solo_utm']);
    const l = c.layers[0]!;
    expect(l).toMatchObject({ title: 'Ortofoto', bbox: [-18.5, 27.5, 4.6, 44], formats: ['image/jpeg', 'image/png'], tileMatrixSets: ['GoogleMapsCompatible', 'EPSG:25830'] });
    expect(l.styles[0]).toEqual({ identifier: 'default', title: 'Por defecto', isDefault: true, legendUrl: 'https://wmts.ejemplo.test/leyenda.png' });
    expect(c.tileMatrixSets.map((s) => [s.identifier, s.crs, s.matrices.length])).toEqual([
      ['GoogleMapsCompatible', 'EPSG:3857', 21],
      ['EPSG:25830', 'EPSG:25830', 4],
    ]);
  });

  it('elige la rejilla de Web Mercator y descarta la que no lo es', () => {
    const c = parseWmtsCapabilities(kvp);
    expect(layerMercatorGrid(c, c.layers[0]!)).toEqual({ tileMatrixSet: 'GoogleMapsCompatible', matrixPrefix: '', minzoom: 0, maxzoom: 20, tileSize: 256 });
    expect(layerMercatorGrid(c, c.layers[1]!)).toBeNull();
    // Identificadores con prefijo y niveles que no empiezan en 0
    const r = parseWmtsCapabilities(rest);
    expect(layerMercatorGrid(r, r.layers[0]!)).toEqual({ tileMatrixSet: 'EPSG:900913', matrixPrefix: 'EPSG:900913:', minzoom: 2, maxzoom: 15, tileSize: 256 });
  });

  it('plantilla de teselas: GetTile en KVP o la plantilla REST con estilo y dimensiones', () => {
    const c = parseWmtsCapabilities(kvp);
    const l = c.layers[0]!;
    const t = wmtsTemplate(c, l, layerMercatorGrid(c, l)!, { format: 'image/jpeg' });
    expect(t).toBe('https://wmts.ejemplo.test/pnoa?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=OI.OrthoimageCoverage&STYLE=default&FORMAT=image%2Fjpeg&TILEMATRIXSET=GoogleMapsCompatible&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}');
    const r = parseWmtsCapabilities(rest);
    const rl = r.layers[0]!;
    expect(wmtsTemplate(r, rl, layerMercatorGrid(r, rl)!, { format: 'image/png' })).toBe('https://rest.ejemplo.test/gwc/rest/wmts/red:carreteras/lineas/EPSG:900913/EPSG:900913:{z}/{y}/{x}?format=image/png&time=2024');
  });

  it('a través del proxy, MapLibre sigue sustituyendo {z}, {x} e {y}', () => {
    const tpl = 'https://rest.ejemplo.test/t/{z}/{y}/{x}.png';
    const u = wmtsTileUrl({ template: tpl, useProxy: true }, 'https://proxy.ejemplo.test/');
    expect(u).toBe('https://proxy.ejemplo.test/?url=https%3A%2F%2Frest.ejemplo.test%2Ft%2F{z}%2F{y}%2F{x}.png');
    const real = u.replace('{z}', '5').replace('{y}', '12').replace('{x}', '15');
    expect(new URL(real).searchParams.get('url')).toBe('https://rest.ejemplo.test/t/5/12/15.png');
    expect(wmtsTileUrl({ template: tpl, useProxy: false }, 'https://proxy.ejemplo.test/')).toBe(tpl);
  });

  it('URL de GetCapabilities, CRS y errores claros', () => {
    expect(wmtsCapabilitiesUrl('https://www.ign.es/wmts/pnoa-ma')).toBe('https://www.ign.es/wmts/pnoa-ma?SERVICE=WMTS&REQUEST=GetCapabilities');
    expect(wmtsCapabilitiesUrl('https://x.test/wmts/1.0.0/WMTSCapabilities.xml')).toBe('https://x.test/wmts/1.0.0/WMTSCapabilities.xml');
    expect(crsCode('urn:ogc:def:crs:EPSG::3857')).toBe('EPSG:3857');
    expect(crsCode('http://www.opengis.net/def/crs/EPSG/0/25830')).toBe('EPSG:25830');
    const wms = readFileSync(new URL('./fixtures/wms-130.xml', import.meta.url), 'utf8');
    expect(() => parseWmtsCapabilities(wms)).toThrow(/Es un servicio WMS/);
    expect(() => parseWmsCapabilities(kvp)).toThrow(/no es un GetCapabilities de WMS/);
  });
});
