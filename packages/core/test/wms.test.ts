import { DOMParser } from '@xmldom/xmldom';
import { readFileSync } from 'node:fs';
import { setXmlParser } from '../src/io/index.js';
import { capabilitiesUrl, flattenWmsLayers, parseWmsCapabilities, webMercatorCode } from '../src/wms/capabilities.js';
import { proxiedUrl, wmsTileUrl } from '../src/wms/source.js';

setXmlParser(DOMParser as never);
const xml = readFileSync(new URL('./fixtures/wms-130.xml', import.meta.url), 'utf8');

describe('WMS: GetCapabilities', () => {
  it('lee servicio, formatos, URL de GetMap y el árbol de capas con herencia', () => {
    const c = parseWmsCapabilities(xml);
    expect(c).toMatchObject({ version: '1.3.0', title: 'Servicio de prueba', getMapUrl: 'https://wms.ejemplo.test/wms?map=base&', formats: ['image/png', 'image/jpeg'], featureInfoUrl: 'https://wms.ejemplo.test/wms?' });
    const flat = flattenWmsLayers(c.layers);
    expect(flat.map((f) => [f.depth, f.layer.name, f.layer.title])).toEqual([
      [0, null, 'Raíz'],
      [1, 'carreteras', 'Carreteras'],
      [1, null, 'Grupo'],
      [2, 'solo25830', 'Solo en UTM'],
    ]);
    const roads = flat[1]!.layer;
    expect(roads.crs).toEqual(['EPSG:4326', 'EPSG:25830', 'EPSG:3857']); // heredados + propios
    expect(webMercatorCode(flat[3]!.layer)).toBeNull(); // solo hereda 4326 y 25830
    expect(roads.bbox).toEqual([-10, 35, 5, 44]);
    expect(roads.queryable).toBe(true);
    expect(roads.styles).toEqual([{ name: 'default', title: 'Por defecto', legendUrl: 'https://wms.ejemplo.test/leyenda.png' }]);
    expect(roads.minScale).toBe(1000);
    expect(webMercatorCode(roads)).toBe('EPSG:3857');
  });

  it('WMS 1.1.1 (SRS, LatLonBoundingBox) y errores', () => {
    const v111 = `<?xml version="1.0"?><WMT_MS_Capabilities version="1.1.1"><Service><Title>Viejo</Title></Service><Capability><Request><GetMap><Format>image/png</Format><DCPType><HTTP><Get><OnlineResource xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="http://viejo.test/wms?"/></Get></HTTP></DCPType></GetMap></Request><Layer><Title>R</Title><SRS>EPSG:4326 EPSG:900913</SRS><LatLonBoundingBox minx="-4" miny="40" maxx="-3" maxy="41"/><Layer><Name>a</Name><Title>A</Title></Layer></Layer></Capability></WMT_MS_Capabilities>`;
    const c = parseWmsCapabilities(v111);
    expect(c.version).toBe('1.1.1');
    const a = flattenWmsLayers(c.layers)[1]!.layer;
    expect(a.bbox).toEqual([-4, 40, -3, 41]);
    expect(webMercatorCode(a)).toBe('EPSG:900913');
    expect(() => parseWmsCapabilities('<ServiceExceptionReport><ServiceException>Mal</ServiceException></ServiceExceptionReport>')).toThrow(/error: Mal/);
    expect(() => parseWmsCapabilities('<html><body>no</body></html>')).toThrow(/no es un GetCapabilities/);
  });

  it('URL de GetCapabilities a partir de lo que escribe el usuario', () => {
    expect(capabilitiesUrl('https://www.ign.es/wms-inspire/pnoa-ma')).toBe('https://www.ign.es/wms-inspire/pnoa-ma?SERVICE=WMS&REQUEST=GetCapabilities');
    expect(capabilitiesUrl('https://x.test/wms?map=a&request=GetMap&SERVICE=wms')).toBe('https://x.test/wms?map=a&SERVICE=WMS&REQUEST=GetCapabilities');
  });
});

describe('WMS: URL de las imágenes', () => {
  const base = { url: 'https://wms.ejemplo.test/wms?map=base&', version: '1.3.0' as const, layers: ['a', 'b'], styles: ['', ''], format: 'image/png', transparent: true, crs: 'EPSG:3857', useProxy: false };
  it('GetMap en Web Mercator con la caja de MapLibre', () => {
    const u = wmsTileUrl(base);
    expect(u).toContain('map=base');
    expect(u).toContain('LAYERS=a%2Cb');
    expect(u).toContain('CRS=EPSG%3A3857');
    expect(u.endsWith('&BBOX={bbox-epsg-3857}')).toBe(true);
    expect(wmsTileUrl({ ...base, version: '1.1.1' })).toContain('SRS=EPSG%3A3857');
  });
  it('a través del proxy: el destino codificado y la caja fuera, para que MapLibre la sustituya', () => {
    const u = wmsTileUrl({ ...base, useProxy: true }, 'https://proxy.test/');
    expect(u.startsWith('https://proxy.test/?url=https%3A%2F%2Fwms.ejemplo.test%2Fwms%3Fmap%3Dbase')).toBe(true);
    expect(u.endsWith('&BBOX={bbox-epsg-3857}')).toBe(true);
    expect(proxiedUrl('https://p.test/?k=1', 'https://a.test/x?y=2')).toBe('https://p.test/?k=1&url=https%3A%2F%2Fa.test%2Fx%3Fy%3D2');
  });
});
