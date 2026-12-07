import { DOMParser } from '@xmldom/xmldom';
import { readFileSync } from 'node:fs';
import { setXmlParser } from '../src/io/index.js';
import { alternativeInfoFormats, chooseInfoFormat, isInfoFormatError, orderInfoFormats, parseFeatureInfo, toMercator, wmsFeatureInfoUrl, wmtsFeatureInfoUrl } from '../src/wms/feature-info.js';
import type { WmsRasterInfo, WmtsRasterInfo } from '../src/wms/source.js';
import { layerMercatorGrid, parseWmtsCapabilities, wmtsInfoTemplate } from '../src/wmts/capabilities.js';

setXmlParser(DOMParser as never);

const wms: WmsRasterInfo = { id: 'w1', kind: 'wms', title: 'Parcelas', url: 'https://wms.test/wms?map=a', version: '1.3.0', layers: ['parcelas'], styles: [''], format: 'image/png', transparent: true, crs: 'EPSG:3857', opacity: 1, visible: true, useProxy: false, infoUrl: 'https://wms.test/wms?map=a&REQUEST=GetMap', infoFormat: 'application/json' };

describe('GetFeatureInfo', () => {
  it('elige primero los formatos con datos estructurados', () => {
    expect(chooseInfoFormat(['text/html', 'application/vnd.ogc.gml', 'application/json'])).toBe('application/json');
    expect(chooseInfoFormat(['application/vnd.ogc.gml', 'text/plain', 'text/html'])).toBe('text/html');
    expect(chooseInfoFormat([])).toBeNull();
  });

  it('detecta que el servicio rechaza el formato y propone los demás', () => {
    // ArcGIS
    expect(isInfoFormatError(`<?xml version="1.0" encoding="UTF-8"?><ServiceExceptionReport version="1.3.0"><ServiceException code="InvalidFormat">Parameter 'InfoFormat' contains unacceptable value.</ServiceException></ServiceExceptionReport>`)).toBe(true);
    // GeoServer
    expect(isInfoFormatError(`<ServiceExceptionReport><ServiceException code="InvalidFormat" locator="info_format">Format application/foo not supported</ServiceException></ServiceExceptionReport>`)).toBe(true);
    // Otros errores o datos con la palabra «format»
    expect(isInfoFormatError(`<ServiceExceptionReport><ServiceException code="LayerNotDefined">Capa desconocida</ServiceException></ServiceExceptionReport>`)).toBe(false);
    expect(isInfoFormatError(`{"type":"FeatureCollection","features":[{"properties":{"info_format":"x"}}]}`)).toBe(false);
    expect(orderInfoFormats(['text/xml', 'text/html', ' application/geo+json ', 'text/html'])).toEqual(['application/geo+json', 'text/html', 'text/xml']);
    expect(alternativeInfoFormats('application/geo+json', ['text/xml', 'application/geo+json', 'text/html']).slice(0, 3)).toEqual(['text/html', 'text/xml', 'application/json']);
    expect(alternativeInfoFormats('application/json', undefined)).toContain('text/html');
  });

  it('WMS: ventana de 101 px centrada en el punto, con la resolución del zoom', () => {
    const u = new URL(wmsFeatureInfoUrl(wms, [-3.7, 40.4], 15)!);
    const p = Object.fromEntries(u.searchParams);
    expect(p).toMatchObject({ map: 'a', REQUEST: 'GetFeatureInfo', VERSION: '1.3.0', LAYERS: 'parcelas', QUERY_LAYERS: 'parcelas', INFO_FORMAT: 'application/json', CRS: 'EPSG:3857', WIDTH: '101', HEIGHT: '101', I: '50', J: '50' });
    const [x, y] = toMercator([-3.7, 40.4]);
    const b = p['BBOX']!.split(',').map(Number);
    expect((b[0]! + b[2]!) / 2).toBeCloseTo(x, 1);
    expect((b[1]! + b[3]!) / 2).toBeCloseTo(y, 1);
    // 101 px a ~2,39 m/px en el zoom 15
    expect(b[2]! - b[0]!).toBeCloseTo(101 * ((2 * 20037508.342789244) / (512 * 2 ** 15)), 1);
    // WMS 1.1.1: SRS y X/Y
    const old = new URL(wmsFeatureInfoUrl({ ...wms, version: '1.1.1' }, [-3.7, 40.4], 15)!).searchParams;
    expect([old.get('SRS'), old.get('X'), old.get('Y'), old.get('I')]).toEqual(['EPSG:3857', '50', '50', null]);
    expect(wmsFeatureInfoUrl({ ...wms, infoUrl: undefined }, [0, 0], 5)).toBeNull();
  });

  it('WMTS: tesela y píxel del punto en el nivel que se ve', () => {
    const caps = parseWmtsCapabilities(readFileSync(new URL('./fixtures/wmts-kvp.xml', import.meta.url), 'utf8'));
    const layer = caps.layers[0]!;
    const grid = layerMercatorGrid(caps, layer)!;
    const tpl = wmtsInfoTemplate(caps, layer, grid, 'text/html')!;
    expect(tpl).toContain('REQUEST=GetFeatureInfo');
    expect(tpl).toContain('INFOFORMAT=text%2Fhtml');
    const r: WmtsRasterInfo = { id: 't1', kind: 'wmts', title: 'Orto', template: '', layer: layer.identifier, format: 'image/png', tileSize: 256, minzoom: 0, maxzoom: 20, opacity: 1, visible: true, useProxy: false, infoUrl: tpl };
    // El punto (0, 0) está en la esquina de las teselas del centro
    const p = new URL(wmtsFeatureInfoUrl(r, [0.0001, -0.0001], 1)!).searchParams;
    expect([p.get('TILEMATRIX'), p.get('TILECOL'), p.get('TILEROW'), p.get('I'), p.get('J')]).toEqual(['2', '2', '2', '0', '0']);
    // Sin formato de consulta en la capa no hay plantilla
    expect(wmtsInfoTemplate(caps, layer, grid, 'application/json')).toBeNull();
  });

  it('interpreta JSON, HTML, texto y errores, y detecta las respuestas vacías', () => {
    const geo = parseFeatureInfo('{"type":"FeatureCollection","features":[{"id":"p.1","properties":{"refcat":"123","area":50}}]}', 'application/json; charset=utf-8');
    expect(geo).toEqual({ features: [{ id: 'p.1', properties: { refcat: '123', area: 50 } }], empty: false });
    expect(parseFeatureInfo('{"type":"FeatureCollection","features":[]}', 'application/json').empty).toBe(true);
    expect(parseFeatureInfo('<html><body><table><tr><td>Uso</td><td>Urbano</td></tr></table></body></html>', 'text/html')).toMatchObject({ empty: false });
    expect(parseFeatureInfo('<html><head><style>td{}</style></head><body>  </body></html>', 'text/html').empty).toBe(true);
    expect(parseFeatureInfo('', 'text/plain').empty).toBe(true);
    expect(parseFeatureInfo("GetFeatureInfo results:\n\nLayer 'parcelas'\n  refcat = 123", 'text/plain')).toMatchObject({ empty: false });
    expect(parseFeatureInfo('no features were found', 'text/plain').empty).toBe(true);
    const err = parseFeatureInfo('<?xml version="1.0"?><ServiceExceptionReport><ServiceException>Layer not queryable</ServiceException></ServiceExceptionReport>', 'application/vnd.ogc.se_xml');
    expect(err.error).toContain('Layer not queryable');
  });
});
