import { describe, expect, it } from 'vitest';
import type { Geometry, LineString, Polygon } from 'geojson';
import type { EditorFeature, FeatureRef, LayerInfo } from '../src/types.js';
import type { EditOps } from '../src/edit/ops.js';
import { runDrape, type DrapeHost } from '../src/elevation/run.js';
import { compileWhere, WhereError } from '../src/expr/where.js';
import { parseAsc, sampleGrid } from '../src/elevation/grid.js';
import { chainSources, IgnMdtSource, TerrainTilesSource, type Fetcher } from '../src/elevation/sources.js';
import { Tin } from '../src/elevation/tin.js';
import { drapeGeometries } from '../src/elevation/drape.js';
import { memoryTerrainStorage, normalizeTerrainConfigs, terrainConfigsToJson } from '../src/elevation/configs.js';
import { Frame } from '../src/processing/core.js';

describe('condiciones WHERE', () => {
  const fields = ['tipo', 'altura', 'Nombre', 'activo'];
  const rows = [
    { tipo: 'explanada', altura: 3, Nombre: 'Plaza Mayor', activo: true },
    { tipo: 'edificio', altura: '12', Nombre: 'Torre', activo: false },
    { tipo: 'explanada', altura: null, Nombre: "O'Donnell", activo: true },
    { tipo: null, altura: 7, Nombre: 'sin tipo' },
  ];
  const count = (w: string) => rows.filter(compileWhere(w, fields)).length;

  it('compara, combina y respeta los NULL como SQL', () => {
    expect(count('')).toBe(4);
    expect(count("tipo = 'explanada'")).toBe(2);
    expect(count("TIPO <> 'explanada'")).toBe(1); // el NULL no cuenta
    expect(count('altura > 5')).toBe(2); // '12' se compara como número
    expect(count('altura BETWEEN 3 AND 7')).toBe(2);
    expect(count('altura NOT BETWEEN 3 AND 7')).toBe(1);
    expect(count("tipo IN ('edificio', 'explanada') AND NOT activo")).toBe(1);
    expect(count("tipo NOT IN ('edificio')")).toBe(2);
    expect(count('tipo IS NULL OR altura IS NULL')).toBe(2);
    expect(count('altura IS NOT NULL')).toBe(3);
    expect(count("nombre LIKE 'T%'")).toBe(1);
    expect(count("nombre ILIKE '%mayor'")).toBe(1);
    expect(count("nombre = 'O''Donnell'")).toBe(1);
    expect(count('(altura < 10 OR tipo = \'edificio\') and activo = true')).toBe(1);
    expect(count('"altura" > -3 AND altura < 3.5')).toBe(1);
    expect(count('altura != 3')).toBe(2);
  });

  it('da errores con posición', () => {
    const err = (w: string) => {
      try {
        compileWhere(w, fields);
      } catch (e) {
        return e as WhereError;
      }
      return null;
    };
    expect(err('nada = 1')?.key).toBe('core.where.unknownField');
    expect(err("tipo = 'a")?.key).toBe('core.where.unclosed');
    expect(err('tipo =')?.key).toBe('core.where.incomplete');
    expect(err('tipo = 1 1')?.key).toBe('core.where.unexpected');
    expect(err('(tipo = 1')?.key).toBe('core.where.expected');
    expect(err('tipo ; 1')?.pos).toBe(5);
  });
});

const ASC = `--wcs
Content-Type: application/asc

ncols        4
nrows        3
xllcorner    -3.000000000000
yllcorner    40.000000000000
cellsize     0.001000000000
NODATA_value -9999
 10 20 30 40
 10 20 30 40
 0 0 -9999 0

--wcs
Content-Type: application/octet-stream

<PAMDataset/>
--wcs--`;

describe('rejillas y fuentes de altura', () => {
  it('lee el ASCII Grid del WCS e interpola entre centros de celda', () => {
    const g = parseAsc(ASC);
    expect([g.ncols, g.nrows, g.xll, g.yll, g.cellX]).toEqual([4, 3, -3, 40, 0.001]);
    expect(Number.isNaN(g.values[10]!)).toBe(true);
    // Centro de la celda (0,0) (fila de arriba): 10
    expect(sampleGrid(g, -3 + 0.0005, 40.003 - 0.0005)).toBeCloseTo(10);
    // A medio camino entre las dos primeras columnas: 15
    expect(sampleGrid(g, -3 + 0.001, 40.0025)).toBeCloseTo(15);
    // Junto a la celda sin dato: media de las que tienen
    expect(sampleGrid(g, -2.998, 40.0004)).toBeCloseTo(0);
    expect(sampleGrid(g, -2.5, 40)).toBeNull();
  });

  it('pide al IGN una vez por tesela y devuelve null fuera de cobertura', async () => {
    const urls: string[] = [];
    const fetcher: Fetcher = {
      text: async (url) => {
        urls.push(url);
        return url.includes('Long(-3.000') || url.includes('Long(-3.0005') ? ASC.replace('-3.000000000000', '-3.0005') : '<ExceptionReport/>';
      },
      blob: async () => new Blob(),
    };
    const src = new IgnMdtSource(fetcher, 5);
    const hs = await src.heights([
      [-2.9995, 40.0025],
      [-2.9994, 40.0025],
      [5, 40],
    ]);
    expect(hs[0]).toBeCloseTo(15);
    expect(hs[2]).toBeNull();
    expect(urls).toHaveLength(2);
    expect(urls[0]).toContain('COVERAGEID=Elevacion4258_5');
    await src.heights([[-2.9995, 40.0025]]);
    expect(urls).toHaveLength(2); // caché
  });

  it('decodifica teselas Terrarium', async () => {
    const data = new Uint8Array(4 * 4 * 4);
    for (let i = 0; i < 16; i++) data.set([128, 100, 128, 255], i * 4); // 32768 + 100 + 0.5 - 32768
    const src = new TerrainTilesSource({ text: async () => '', blob: async () => new Blob() }, { url: 'x/{z}/{x}/{y}.png', encoding: 'terrarium', zoom: 10, decode: async () => ({ width: 4, height: 4, data }) });
    const [h] = await src.heights([[-3.7, 40.4]]);
    expect(h).toBeCloseTo(100.5);
  });

  it('encadena fuentes: la segunda solo donde la primera no tiene dato', async () => {
    const a = { heights: async (ps: number[][]) => ps.map((p) => (p[0]! < 0 ? 1 : null)) };
    const seen: number[][] = [];
    const b = { heights: async (ps: number[][]) => (seen.push(...ps), ps.map(() => 2)) };
    expect(await chainSources(a, b).heights([[-1, 0], [1, 0]])).toEqual([1, 2]);
    expect(seen).toEqual([[1, 0]]);
  });
});

describe('triangulación', () => {
  const frame = new Frame(40);
  const d = 0.0001;
  // Cuadrado con cota 100 en las esquinas y una línea de rotura en diagonal a 110
  const square: Polygon = {
    type: 'Polygon',
    coordinates: [
      [
        [0, 40, 100],
        [4 * d, 40, 100],
        [4 * d, 40 + 4 * d, 100],
        [0, 40 + 4 * d, 100],
        [0, 40, 100],
      ],
    ],
  };

  it('interpola en el triángulo y devuelve null fuera', () => {
    const tin = new Tin([{ geometry: square, breaklines: true }], frame);
    expect(tin.stats.points).toBe(4);
    expect(tin.stats.triangles).toBe(2);
    expect(tin.heightAt([2 * d, 40 + 2 * d])).toBeCloseTo(100);
    expect(tin.heightAt([5 * d, 40 + 2 * d])).toBeNull();
    expect(tin.triangles()).toHaveLength(2);
    expect(tin.triangles()[0]!.coordinates[0]![0]).toHaveLength(3);
  });

  it('fuerza las líneas de rotura y quita los lados largos', () => {
    // Puntos a 100 en las esquinas; una línea que cruza de (0,2) a (4,2) a cota 120; sin ella,
    // Delaunay uniría las esquinas por la diagonal y el centro no estaría a 120
    const ridge: LineString = { type: 'LineString', coordinates: [[0, 40 + 2 * d, 120], [4 * d, 40 + 2 * d, 120]] };
    const corners = { type: 'MultiPoint' as const, coordinates: square.coordinates[0]!.slice(0, 4) };
    const free = new Tin([{ geometry: corners, breaklines: false }, { geometry: ridge, breaklines: false }], frame);
    const forced = new Tin([{ geometry: corners, breaklines: false }, { geometry: ridge, breaklines: true }], frame);
    expect(forced.heightAt([2 * d, 40 + 2 * d])).toBeCloseTo(120);
    expect(forced.stats.skippedBreaklines).toBe(0);
    expect(free.stats.triangles).toBe(4);
    const short = new Tin([{ geometry: square, breaklines: false }], frame, { maxEdge: 30 });
    expect(short.stats.triangles).toBe(0); // los lados miden ~34 m y la diagonal ~48 m
    expect(new Tin([{ geometry: square, breaklines: false }], frame, { maxEdge: 40 }).stats.triangles).toBe(0);
    expect(new Tin([{ geometry: square, breaklines: false }], frame, { maxEdge: 60 }).stats.triangles).toBe(2);
  });

  it('cuenta las líneas de rotura que se cruzan', () => {
    const a: LineString = { type: 'LineString', coordinates: [[0, 40, 1], [4 * d, 40 + 4 * d, 1]] };
    const b: LineString = { type: 'LineString', coordinates: [[4 * d, 40, 2], [0, 40 + 4 * d, 2]] };
    const tin = new Tin([{ geometry: a, breaklines: true }, { geometry: b, breaklines: true }], frame);
    expect(tin.stats.skippedBreaklines).toBe(1);
  });
});

describe('subir a cota', () => {
  const flat = { heights: async (ps: number[][]) => ps.map((p) => (p[0]! > 10 ? null : 50 + p[0]!)) };

  it('cambia solo la Z de los vértices, sin añadir ninguno', async () => {
    const line: LineString = { type: 'LineString', coordinates: [[1, 0], [2, 0, 7], [20, 0, 3]] };
    const r = await drapeGeometries([{ geometry: line }], flat, { offset: 0.5 });
    expect(r.geometries[0]).toEqual({ type: 'LineString', coordinates: [[1, 0, 51.5], [2, 0, 52.5], [20, 0, 3]] });
    expect([r.changed, r.missing]).toEqual([2, 1]);
  });

  it('solo los que no tienen cota o tienen la de por defecto', async () => {
    const line: LineString = { type: 'LineString', coordinates: [[1, 0], [2, 0, 7], [3, 0, 0]] };
    const r = await drapeGeometries([{ geometry: line, defaultZ: 0 }], flat, { onlyMissing: true });
    expect(r.geometries[0]).toEqual({ type: 'LineString', coordinates: [[1, 0, 51], [2, 0, 7], [3, 0, 53]] });
    const same = await drapeGeometries([{ geometry: { type: 'Point', coordinates: [1, 0, 51] } }], flat);
    expect(same.geometries[0]).toBeNull();
  });
});

describe('seguir el terreno entre vértices', () => {
  const frame = new Frame(40);
  const d = 0.0001;
  // Dos planos: de 100 en los bordes a 120 en una cumbrera horizontal (línea de rotura) a media altura
  const corners = { type: 'MultiPoint' as const, coordinates: [[0, 40, 100], [4 * d, 40, 100], [4 * d, 40 + 4 * d, 100], [0, 40 + 4 * d, 100]] };
  const ridge: LineString = { type: 'LineString', coordinates: [[0, 40 + 2 * d, 120], [4 * d, 40 + 2 * d, 120]] };
  const tin = new Tin([{ geometry: corners, breaklines: false }, { geometry: ridge, breaklines: true }], frame);
  const line: LineString = { type: 'LineString', coordinates: [[2 * d, 40 + d], [2 * d, 40 + 3 * d]] };

  it('con una triangulación añade solo los vértices donde cambia la pendiente', async () => {
    const off = await drapeGeometries([{ geometry: line }], tin);
    expect(off.added).toBe(0);
    expect((off.geometries[0] as LineString).coordinates.map((c) => c[2])).toEqual([110, 110]);
    const on = await drapeGeometries([{ geometry: line }], tin, { follow: true, offset: 1 });
    const cs = (on.geometries[0] as LineString).coordinates;
    expect(on.added).toBe(1); // los cruces con las diagonales de cada plano no cambian nada y se quitan
    expect(cs.map((c) => c[2])).toEqual([111, 121, 111]);
    expect(cs[1]![1]).toBeCloseTo(40 + 2 * d, 9);
    expect(cs[0]).toEqual([2 * d, 40 + d, 111]);
  });

  it('con un MDT muestrea por celda y conserva los vértices dibujados', async () => {
    // Una vaguada en V a lo largo de un tramo de unos 111 m; celdas de 10 m
    const valley = { resolution: () => 10, heights: async (ps: number[][]) => ps.map((p) => 50 + Math.abs(p[0]! - 0.0005) * 1e5) };
    const seg: LineString = { type: 'LineString', coordinates: [[0, 0, 7], [0.001, 0, 7]] };
    const r = await drapeGeometries([{ geometry: seg }], valley, { follow: true });
    const cs = (r.geometries[0] as LineString).coordinates;
    expect(cs[0]).toEqual([0, 0, 100]);
    expect(cs.at(-1)).toEqual([0.001, 0, 100]);
    expect(r.added).toBeGreaterThan(0);
    expect(r.added).toBeLessThan(4); // en las laderas rectas no hace falta ninguno
    expect(Math.min(...cs.map((c) => c[2]!))).toBeLessThan(56);
    // Sin cambios de pendiente no se añade nada; con «solo sin cota» no se tocan tramos con cota
    const plane = { resolution: () => 10, heights: async (ps: number[][]) => ps.map((p) => 100 + p[0]! * 1e4) };
    expect((await drapeGeometries([{ geometry: seg }], plane, { follow: true })).added).toBe(0);
    expect((await drapeGeometries([{ geometry: seg }], valley, { follow: true, onlyMissing: true })).geometries[0]).toBeNull();
  });

  it('una fuente encadenada junta los cruces del TIN y las celdas del MDT', () => {
    const mdt = { resolution: () => 25, heights: async (ps: number[][]) => ps.map(() => 0) };
    const both = chainSources(tin, mdt);
    expect(both.resolution!(40)).toBe(25);
    expect(both.breaks!(line.coordinates[0]!, line.coordinates[1]!).length).toBeGreaterThanOrEqual(3);
  });
});

describe('configuraciones de terreno', () => {
  it('normaliza, quita repetidas y exporta', () => {
    const list = normalizeTerrainConfigs({
      configs: [
        { name: ' Base ', rows: [{ layer: 'Curvas' }, { layer: '' }, { layer: 'Edificaciones', where: " tipo = 'explanada' ", breaklines: false }], maxEdge: -3, fallback: 'ign5' },
        { name: 'otra', rows: [], fallback: 'x' },
        { name: 'base', rows: [{ layer: 'Cotas' }], maxEdge: 80 },
        { rows: [] },
      ],
    });
    expect(list).toEqual([
      { name: 'base', rows: [{ layer: 'Cotas', breaklines: true }], maxEdge: 80, fallback: 'none' },
      { name: 'otra', rows: [], maxEdge: 0, fallback: 'none' },
    ]);
    expect(normalizeTerrainConfigs(JSON.parse(terrainConfigsToJson(list)))).toEqual(list);
    const st = memoryTerrainStorage(list);
    st.save([]);
    expect(st.load()).toEqual([]);
  });
});

describe('proceso subir a cota', () => {
  const layerInfo = (id: string, name: string, hasZ: boolean, extra: Partial<LayerInfo> = {}): LayerInfo =>
    ({ id, name, geometryKind: 'mixed', fields: [{ name: 'tipo', type: 'string' }], visible: true, editable: true, source: { format: 'memory', crs: 'EPSG:4326', hasZ }, ...extra }) as unknown as LayerInfo;
  const d = 0.0001;
  const feat = (id: string, geometry: Geometry, tipo = '') => ({ id, geometry, properties: { tipo }, status: 'original' }) as unknown as EditorFeature;

  function makeHost(sel: FeatureRef[] = []) {
    const layers = [layerInfo('t', 'Edificaciones', true), layerInfo('v', 'Viales', true), layerInfo('p', 'Plano', false)];
    const feats: Record<string, EditorFeature[]> = {
      t: [
        feat('e1', { type: 'Polygon', coordinates: [[[0, 40, 10], [4 * d, 40, 10], [4 * d, 40 + 4 * d, 10], [0, 40 + 4 * d, 10], [0, 40, 10]]] }, 'explanada'),
        feat('e2', { type: 'Polygon', coordinates: [[[0, 40, 99], [d, 40, 99], [d, 40 + d, 99], [0, 40, 99]]] }, 'edificio'),
      ],
      v: [feat('l1', { type: 'LineString', coordinates: [[d, 40 + d, 0], [3 * d, 40 + 3 * d, 0], [9 * d, 40 + 9 * d, 0]] })],
      p: [feat('x1', { type: 'Point', coordinates: [d, 40 + d] })],
    };
    const edits: EditOps[] = [];
    const added: Array<{ name: string; features: unknown[] }> = [];
    const messages: string[] = [];
    const host: DrapeHost = {
      getLayers: () => layers,
      getFeatures: (id) => feats[id] ?? [],
      getSelection: () => sel,
      terrainConfig: (n) => (n.toLowerCase() === 'base' ? { name: 'Base', rows: [{ layer: 'edificaciones', where: "tipo = 'explanada'", breaklines: true }], maxEdge: 0, fallback: 'none' } : undefined),
      mdt: () => ({ heights: async (ps) => ps.map(() => 500) }),
      applyEdit: (ops) => (edits.push(ops), []),
      addLayer: (input) => (added.push(input), layerInfo(`n${added.length}`, input.name, true)),
      message: (_l, t) => messages.push(t),
    };
    return { host, edits, added, messages };
  }

  it('sube la selección con una configuración guardada, en la propia capa', async () => {
    const { host, edits, messages } = makeHost([{ layerId: 'v', featureId: 'l1' }]);
    const r = await runDrape(host, { target: 'selection', surface: 'config', config: 'base', output: 'edit', offset: 1 });
    expect(r).toMatchObject({ kind: 'drape', features: 1, vertices: 2, missing: 1 });
    const g = edits[0]!.update![0]!.geometry as LineString;
    expect(g.coordinates.map((c) => c[2])).toEqual([11, 11, 0]); // el edificio (99) no entra en el terreno
    expect(g.coordinates).toHaveLength(3);
    expect(messages.at(-1)).toMatch(/1 vértice|1 vertices|quedan fuera|outside/);
  });

  it('con respaldo del MDT, copia 3D y triangulación', async () => {
    const { host, edits, added } = makeHost();
    const r = await runDrape(host, {
      target: 'layers',
      layers: [{ id: 'p', name: 'Plano', crs: 'EPSG:4326', fields: [], features: [{ id: 'x1', geometry: { type: 'Point', coordinates: [d, 40 + d] }, properties: {} }] }, { id: 'v', name: 'Viales', crs: 'EPSG:4326', fields: [], features: [{ id: 'l1', geometry: { type: 'Point', coordinates: [0, 0] }, properties: {} }] }],
      surface: 'rows',
      rows: [{ layer: 'Edificaciones', where: "tipo = 'explanada'" }],
      fallback: 'ign25',
      output: 'copy',
      triangles: true,
    });
    expect(edits).toHaveLength(0);
    expect(r?.missing).toBe(0);
    expect(added.map((a) => a.name)).toEqual(['Plano (cota)', 'Viales (cota)', 'Triangulación']);
    expect((added[1]!.features[0] as { geometry: LineString }).geometry.coordinates.map((c) => c[2])).toEqual([10, 10, 500]);
  });

  it('avisa de capas 2D, condiciones mal escritas y falta de selección', async () => {
    const { host, messages } = makeHost([{ layerId: 'p', featureId: 'x1' }]);
    expect(await runDrape(host, { target: 'selection', surface: 'ign5', output: 'edit' })).toBeNull();
    expect(messages.pop()).toMatch(/2D/);
    expect(await runDrape(host, { target: 'selection', surface: 'rows', rows: [{ layer: 'Edificaciones', where: 'tipo = ' }], output: 'copy' })).toBeNull();
    expect(messages.pop()).toMatch(/Edificaciones/);
    expect(await runDrape(makeHost().host, { target: 'selection', surface: 'ign5', output: 'edit' })).toBeNull();
    expect(await runDrape(host, { target: 'selection', surface: 'rows', rows: [{ layer: 'Nada' }], output: 'copy' })).toBeNull();
    expect(messages.join('\n')).toMatch(/Nada/);
  });
});
