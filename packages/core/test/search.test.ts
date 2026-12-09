import { afterEach, describe, expect, it } from 'vitest';
import { setLocale } from '../src/i18n.js';
import '../src/messages/index.js';
import {
  cartociudadCandidatesUrl,
  cartociudadFindUrl,
  nominatimSearchUrl,
  parseCadastralReference,
  parseCartociudadCandidates,
  parseCartociudadFind,
  parseCoordinates,
  parseNominatim,
  parseWkt,
  titleCase,
} from '../src/search/search.js';

const near = (a: number[] | undefined, b: number[], eps = 1e-4) => {
  expect(a).toBeDefined();
  expect(Math.abs(a![0]! - b[0]!)).toBeLessThan(eps);
  expect(Math.abs(a![1]! - b[1]!)).toBeLessThan(eps);
};

afterEach(() => setLocale('es'));

describe('buscador: coordenadas', () => {
  it('grados decimales con punto o con coma decimal (latitud primero)', () => {
    near(parseCoordinates('40.4168, -3.7038')[0]!.point, [-3.7038, 40.4168]);
    near(parseCoordinates('40,4168 -3,7038')[0]!.point, [-3.7038, 40.4168]);
    near(parseCoordinates('40.4168;-3.7038')[0]!.point, [-3.7038, 40.4168]);
  });

  it('ofrece las dos lecturas y pone delante la que cae en España', () => {
    const r = parseCoordinates('-3.7038, 40.4168');
    expect(r).toHaveLength(2);
    near(r[0]!.point, [-3.7038, 40.4168]);
    expect(r[0]!.id).toBe('coords-lnglat');
    // Una longitud mayor de 90 solo admite una lectura
    const only = parseCoordinates('10.5, 120.25');
    expect(only).toHaveLength(1);
    near(only[0]!.point, [120.25, 10.5]);
  });

  it('grados, minutos y segundos con hemisferios (O de oeste)', () => {
    near(parseCoordinates(`40°24'59"N 3°42'13"W`)[0]!.point, [-(3 + 42 / 60 + 13 / 3600), 40 + 24 / 60 + 59 / 3600]);
    near(parseCoordinates(`40º 24' 59'' N, 3º 42' 13'' O`)[0]!.point, [-(3 + 42 / 60 + 13 / 3600), 40 + 24 / 60 + 59 / 3600]);
    near(parseCoordinates('N 40 24.5 W 3 42.25')[0]!.point, [-(3 + 42.25 / 60), 40 + 24.5 / 60]);
    // La longitud primero, si lo dicen los hemisferios
    near(parseCoordinates('3.5W 40.25N')[0]!.point, [-3.5, 40.25]);
    expect(parseCoordinates(`40°70'00"N 3°00'00"W`)).toEqual([]);
  });

  it('UTM con huso (y letra de banda) delante o detrás', () => {
    const madrid: [number, number] = [-3.7038, 40.4168];
    near(parseCoordinates('30T 440291 4474254')[0]!.point, madrid, 1e-3);
    near(parseCoordinates('UTM 30 440291 4474254')[0]!.point, madrid, 1e-3);
    near(parseCoordinates('huso 30 X: 440291 Y: 4474254')[0]!.point, madrid, 1e-3);
    near(parseCoordinates('440291 4474254 30N')[0]!.point, madrid, 1e-3);
    expect(parseCoordinates('30T 440291 4474254')[0]!.name).toBe('UTM 30T 440291 4474254');
    // Banda del hemisferio sur
    expect(parseCoordinates('33H 300000 6200000')[0]!.point![1]).toBeLessThan(0);
  });

  it('no confunde texto ni números sueltos con coordenadas', () => {
    expect(parseCoordinates('Calle Mayor 5')).toEqual([]);
    expect(parseCoordinates('28001')).toEqual([]);
    expect(parseCoordinates('A-2 272')).toEqual([]);
    expect(parseCoordinates('95, 200')).toEqual([]);
  });
});

describe('buscador: referencia catastral', () => {
  it('urbana y rústica, de parcela o de inmueble, con espacios', () => {
    expect(parseCadastralReference('0636105UF3403N')?.rc).toBe('0636105UF3403N');
    expect(parseCadastralReference('0636105 UF3403N 0001 GW')?.rc).toBe('0636105UF3403N0001GW');
    expect(parseCadastralReference('28079a00100001')?.rc).toBe('28079A00100001');
    expect(parseCadastralReference('Calle Mayor')).toBeNull();
    expect(parseCadastralReference('12345678901234')).toBeNull();
  });
});

describe('buscador: CartoCiudad y NGBE', () => {
  it('URL de candidatos: CartoCiudad sin el NGBE, y el NGBE solo', () => {
    const cc = new URL(cartociudadCandidatesUrl('calle mayor', 'cartociudad'));
    expect(cc.origin + cc.pathname).toBe('https://www.cartociudad.es/geocoder/api/geocoder/candidates');
    expect(cc.searchParams.get('q')).toBe('calle mayor');
    expect(cc.searchParams.get('no_process')).toBe('ngbe');
    const ngbe = new URL(cartociudadCandidatesUrl('peñalara', 'ngbe', 5));
    expect(ngbe.searchParams.get('no_process')).toContain('callejero');
    expect(ngbe.searchParams.get('no_process')).not.toContain('ngbe');
    expect(ngbe.searchParams.get('limit')).toBe('5');
  });

  const candidates = [
    { id: '280790529087', type: 'portal', address: 'IGLESIA', tip_via: 'CALLE', portalNumber: 5, extension: '', muni: 'Madrid', province: 'Madrid', poblacion: 'Madrid', postalCode: '28019', lat: 40.39, lng: -3.71, geom: null, state: 0 },
    { id: '28079', type: 'Municipio', address: 'Madrid', muni: 'Madrid', province: 'Madrid', lat: 0, lng: 0 },
    { id: '123', type: 'callejero', address: 'CALLE DE LA IGLESIA', tip_via: 'CALLE', muni: 'Getafe', province: 'Madrid', poblacion: 'Getafe' },
    { id: '9', type: 'ngbe', address: 'Peñalara', muni: 'Rascafría', province: 'Madrid', lat: 40.85, lng: -3.95 },
  ];

  it('candidatos: nombre, tipo traducido, lugar y posición', () => {
    const r = parseCartociudadCandidates(candidates, 'cartociudad');
    expect(r.map((x) => x.name)).toEqual(['Calle Iglesia 5', 'Madrid', 'Calle de la Iglesia']);
    expect(r[0]).toMatchObject({ source: 'cartociudad', type: 'Portal o punto kilométrico', detail: '28019 Madrid', point: [-3.71, 40.39], ref: { type: 'portal', id: '280790529087', portal: 5 } });
    // Sin coordenadas (0, 0): habrá que pedir la geometría
    expect(r[1]!.point).toBeUndefined();
    expect(r[1]!.type).toBe('Municipio');
    expect(r[2]!.detail).toBe('Getafe, Madrid');
    const n = parseCartociudadCandidates(candidates, 'ngbe');
    expect(n).toHaveLength(1);
    expect(n[0]).toMatchObject({ source: 'ngbe', name: 'Peñalara', type: 'Topónimo (NGBE)', point: [-3.95, 40.85] });
  });

  it('tipos en inglés con el idioma cambiado', () => {
    setLocale('en');
    expect(parseCartociudadCandidates(candidates, 'cartociudad')[1]!.type).toBe('Municipality');
  });

  it('find: URL y geometría en WKT o GeoJSON', () => {
    const [, muni] = parseCartociudadCandidates(candidates, 'cartociudad');
    const u = new URL(cartociudadFindUrl(muni!)!);
    expect(u.pathname).toMatch(/\/find$/);
    expect(u.searchParams.get('type')).toBe('Municipio');
    expect(u.searchParams.get('id')).toBe('28079');
    const wkt = parseCartociudadFind({ id: '28079', type: 'Municipio', geom: 'POLYGON((-3.8 40.3, -3.6 40.3, -3.6 40.5, -3.8 40.5, -3.8 40.3))', lat: 40.4, lng: -3.7 }, muni!);
    expect(wkt.geometry?.type).toBe('Polygon');
    expect(wkt.point).toEqual([-3.7, 40.4]);
    const gj = parseCartociudadFind(
      { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'MultiLineString', coordinates: [[[-3, 40], [-3.1, 40.1], [-3.2, 40.2]]] }, properties: { lat: 0, lng: 0 } }] },
      muni!,
    );
    expect(gj.geometry?.type).toBe('MultiLineString');
    expect(gj.point).toEqual([-3.1, 40.1]);
  });

  it('WKT: puntos, líneas y polígonos múltiples, con SRID y Z', () => {
    expect(parseWkt('SRID=4326;POINT(-3.7 40.4)')).toEqual({ type: 'Point', coordinates: [-3.7, 40.4] });
    expect(parseWkt('LINESTRING Z (1 2 3, 4 5 6)')).toEqual({ type: 'LineString', coordinates: [[1, 2, 3], [4, 5, 6]] });
    expect(parseWkt('MULTIPOLYGON(((0 0,1 0,1 1,0 0)),((2 2,3 2,3 3,2 2)))')?.type).toBe('MultiPolygon');
    expect(parseWkt('MULTIPOINT((1 2),(3 4))')).toEqual({ type: 'MultiPoint', coordinates: [[1, 2], [3, 4]] });
  });

  it('nombres en mayúsculas pasan a tipo título', () => {
    expect(titleCase('CALLE DE LA IGLESIA')).toBe('Calle de la Iglesia');
    expect(titleCase('Getafe')).toBe('Getafe');
  });
});

describe('buscador: Nominatim', () => {
  it('URL con idioma y geometría, y resultados', () => {
    const u = new URL(nominatimSearchUrl('Lisboa', 'en'));
    expect(u.origin).toBe('https://nominatim.openstreetmap.org');
    expect(u.searchParams.get('format')).toBe('jsonv2');
    expect(u.searchParams.get('accept-language')).toBe('en');
    const r = parseNominatim([
      {
        place_id: 1,
        osm_type: 'relation',
        osm_id: 5400890,
        lat: '38.7077507',
        lon: '-9.1365919',
        category: 'boundary',
        type: 'administrative',
        addresstype: 'city',
        name: 'Lisboa',
        display_name: 'Lisboa, Grande Lisboa, Portugal',
        boundingbox: ['38.6913994', '38.7967584', '-9.2298356', '-9.0863328'],
        geojson: { type: 'Polygon', coordinates: [[[-9.2, 38.7], [-9.1, 38.7], [-9.1, 38.8], [-9.2, 38.7]]] },
      },
      { lat: 'x', lon: '1', name: 'Mal' },
    ]);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ id: 'nominatim-relation-5400890', source: 'nominatim', name: 'Lisboa', type: 'city', detail: 'Grande Lisboa, Portugal', point: [-9.1365919, 38.7077507] });
    expect(r[0]!.bbox).toEqual([-9.2298356, 38.6913994, -9.0863328, 38.7967584]);
    expect(r[0]!.geometry?.type).toBe('Polygon');
  });
});
