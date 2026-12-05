import { readOgcItems, readOgcService, serviceBaseUrl } from '../src/ogc/features.js';

const BASE = 'https://api.ejemplo.test/ogc';
const pages = (n: number, per: number) =>
  Array.from({ length: n }, (_, p) => ({
    type: 'FeatureCollection',
    numberMatched: n * per,
    features: Array.from({ length: per }, (_, i) => ({ type: 'Feature', id: p * per + i, geometry: { type: 'Point', coordinates: [-3.7, 40.4, 650] }, properties: { n: p * per + i } })),
    links: p + 1 < n ? [{ rel: 'next', type: 'application/geo+json', href: `items?page=${p + 2}` }] : [],
  }));

function server(routes: Record<string, unknown>) {
  const asked: string[] = [];
  const getJson = async (url: string) => {
    asked.push(url);
    const u = new URL(url);
    const key = u.pathname + (u.searchParams.get('page') ? `?page=${u.searchParams.get('page')}` : '');
    if (!(key in routes)) throw new Error(`404 ${url}`);
    return routes[key];
  };
  return { getJson, asked };
}

describe('OGC API Features', () => {
  it('URL base a partir de lo que pega el usuario', () => {
    expect(serviceBaseUrl('https://a.test/ogc/?f=json')).toBe('https://a.test/ogc');
    expect(serviceBaseUrl('https://a.test/ogc/collections')).toBe('https://a.test/ogc');
    expect(serviceBaseUrl('https://a.test/ogc/collections/vias/items?f=json')).toBe('https://a.test/ogc');
  });

  it('lee el servicio y sus colecciones (extensión, CRS de almacenamiento, enlace a items)', async () => {
    const { getJson } = server({
      '/ogc': { title: 'Datos de prueba', links: [{ rel: 'data', type: 'application/json', href: `${BASE}/collections` }] },
      '/ogc/collections': {
        collections: [
          { id: 'vias', title: 'Vías', extent: { spatial: { bbox: [[-4, 40, -3, 41]] } }, storageCrs: 'http://www.opengis.net/def/crs/EPSG/0/25830', links: [{ rel: 'items', type: 'application/geo+json', href: `${BASE}/collections/vias/items` }] },
          { id: 'raster', itemType: 'coverage' },
          { id: 'pozos', 'x-primaryKey': 'gid', links: [{ rel: 'x-transaction', type: 'application/json', href: `${BASE}/collections/pozos/transaction` }] },
        ],
      },
    });
    const s = await readOgcService(`${BASE}/`, getJson);
    expect(s.title).toBe('Datos de prueba');
    expect(s.collections.map((c) => c.id)).toEqual(['vias', 'pozos']);
    expect(s.collections[0]).toMatchObject({ title: 'Vías', bbox: [-4, 40, -3, 41], storageCrs: 'EPSG:25830', itemsUrl: `${BASE}/collections/vias/items` });
    expect(s.collections[1]).toMatchObject({ title: 'pozos', storageCrs: null, itemsUrl: `${BASE}/collections/pozos/items` });
    // Colecciones que se pueden guardar en origen (conector PostGIS)
    expect(s.collections[0]).toMatchObject({ transactionUrl: null, primaryKey: null });
    expect(s.collections[1]).toMatchObject({ transactionUrl: `${BASE}/collections/pozos/transaction`, primaryKey: 'gid' });
  });

  it('pagina siguiendo «next» hasta el máximo y avisa si se queda corto', async () => {
    const [p1, p2, p3] = pages(3, 2);
    const { getJson, asked } = server({ '/ogc/collections/vias/items': p1, '/ogc/collections/vias/items?page=2': p2, '/ogc/collections/vias/items?page=3': p3 });
    const col = { itemsUrl: `${BASE}/collections/vias/items` };
    const all = await readOgcItems(col, getJson, { max: 100, bbox: [-4, 40, -3, 41] });
    expect(all.features).toHaveLength(6);
    expect(all).toMatchObject({ matched: 6, truncated: false });
    expect(new URL(asked[0]!).searchParams.get('bbox')).toBe('-4,40,-3,41');
    const some = await readOgcItems(col, getJson, { max: 3 });
    expect(some.features).toHaveLength(3);
    expect(some.truncated).toBe(true);
  });

  it('errores claros si no es un servicio OGC API Features', async () => {
    const { getJson } = server({ '/ogc': { hola: 1 } });
    await expect(readOgcService(BASE, getJson)).rejects.toThrow(/no parece un servicio/);
  });
});
