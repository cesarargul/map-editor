import type { Geometry, Polygon, Position } from 'geojson';
import {
  bufferLayer,
  clipLineToPolygon,
  combineFields,
  convexHullLayer,
  dissolveLayer,
  eliminatePolygons,
  intersectLayers,
  maskLayer,
  ProcessCancelled,
  singleParts,
  symDifferenceLayers,
  unionLayers,
  type ProcessLayer,
} from '../src/processing/geoprocessing.js';
import { areaM2 } from '../src/geom/measure.js';
import { bbox } from '../src/geom/coords.js';

const sq = (x0: number, y0: number, x1: number, y1: number, z?: number): Polygon => {
  const p = (x: number, y: number): Position => (z === undefined ? [x, y] : [x, y, z]);
  return { type: 'Polygon', coordinates: [[p(x0, y0), p(x1, y0), p(x1, y1), p(x0, y1), p(x0, y0)]] };
};
const layer = (features: Array<[Geometry, Record<string, unknown>]>, fields = ['nombre']): ProcessLayer => ({
  fields: fields.map((name) => ({ name, type: 'string' })),
  features: features.map(([geometry, properties]) => ({ geometry, properties })),
});
const near = (a: number, b: number, eps = 1e-7) => Math.abs(a - b) < eps;
// Grados a 40° N: áreas relativas (no importa la escala absoluta)
const A = sq(0, 40, 0.02, 40.01);
const B = sq(0.01, 40, 0.03, 40.01);
const unit = areaM2(sq(0, 40, 0.01, 40.01));

describe('geoprocesos', () => {
  it('cortar y diferencia de polígonos', async () => {
    const clip = await maskLayer(layer([[A, { nombre: 'a' }]]), layer([[B, { nombre: 'b' }]]), true);
    expect(clip.features).toHaveLength(1);
    expect(clip.features[0]!.properties).toEqual({ nombre: 'a' });
    expect(areaM2(clip.features[0]!.geometry) / unit).toBeCloseTo(1, 3);
    const diff = await maskLayer(layer([[A, { nombre: 'a' }]]), layer([[B, {}]]), false);
    const b = bbox(diff.features[0]!.geometry)!;
    expect(near(b[0], 0) && near(b[2], 0.01)).toBe(true);
    // Sin solape: la diferencia conserva la entidad tal cual y el corte la descarta
    const far = layer([[sq(1, 40, 1.01, 40.01), {}]]);
    expect((await maskLayer(layer([[A, {}]]), far, true)).features).toHaveLength(0);
    expect((await maskLayer(layer([[A, {}]]), far, false)).features[0]!.geometry).toEqual(A);
  });

  it('cortar líneas y puntos: los cortes caen en el borde y la Z se interpola', () => {
    // En plano (Mercator): un rectángulo de 2,2 × 1 m junto al origen
    const line: Position[] = [
      [-0.00001, 0.000001, 0],
      [0.00003, 0.000001, 40],
    ];
    const merc = [[[[0, 0], [2.2, 0], [2.2, 1], [0, 1], [0, 0]]]] as never;
    const inside = clipLineToPolygon(line, merc, true);
    expect(inside).toHaveLength(1);
    expect(inside[0]![0]![0]).toBeCloseTo(0, 9);
    expect(inside[0]![0]![2]).toBeCloseTo(10, 6);
    const outside = clipLineToPolygon(line, merc, false);
    expect(outside).toHaveLength(2);
  });

  it('cortar capas de líneas y puntos', async () => {
    const lines = layer([[{ type: 'LineString', coordinates: [[-0.01, 40.005], [0.05, 40.005]] }, { nombre: 'l' }]]);
    const clipped = await maskLayer(lines, layer([[A, {}]]), true);
    const g = clipped.features[0]!.geometry as { coordinates: Position[] };
    expect(g.coordinates[0]![0]).toBeCloseTo(0, 9);
    expect(g.coordinates.at(-1)![0]).toBeCloseTo(0.02, 9);
    const pts = layer([
      [{ type: 'MultiPoint', coordinates: [[0.005, 40.005], [0.5, 40.5]] }, { nombre: 'p' }],
      [{ type: 'Point', coordinates: [0.9, 40.9] }, { nombre: 'q' }],
    ]);
    const inPts = await maskLayer(pts, layer([[A, {}]]), true);
    expect(inPts.features.map((f) => f.geometry)).toEqual([{ type: 'Point', coordinates: [0.005, 40.005] }]);
    const outPts = await maskLayer(pts, layer([[A, {}]]), false);
    expect(outPts.features.map((f) => f.properties['nombre'])).toEqual(['p', 'q']);
  });

  it('intersección: un trozo por pareja, con los campos de las dos capas (los repetidos con _2)', async () => {
    expect(combineFields([{ name: 'nombre', type: 'string' }], [{ name: 'Nombre', type: 'string' }, { name: 'uso', type: 'string' }]).fields.map((f) => f.name)).toEqual(['nombre', 'Nombre_2', 'uso']);
    const out = await intersectLayers(
      layer([[A, { nombre: 'a' }]]),
      layer(
        [
          [B, { nombre: 'b', uso: 'x' }],
          [sq(-0.01, 40, 0.005, 40.01), { nombre: 'c', uso: 'y' }],
        ],
        ['nombre', 'uso'],
      ),
    );
    expect(out.fields.map((f) => f.name)).toEqual(['nombre', 'nombre_2', 'uso']);
    expect(out.features.map((f) => f.properties)).toEqual([
      { nombre: 'a', nombre_2: 'b', uso: 'x' },
      { nombre: 'a', nombre_2: 'c', uso: 'y' },
    ]);
    expect(areaM2(out.features[1]!.geometry) / unit).toBeCloseTo(0.5, 3);
  });

  it('unión y diferencia simétrica', async () => {
    const union = await unionLayers(layer([[A, { nombre: 'a' }]]), layer([[B, { nombre: 'b' }]]));
    expect(union.features.map((f) => [f.properties['nombre'], f.properties['nombre_2']])).toEqual([
      ['a', 'b'],
      ['a', null],
      [null, 'b'],
    ]);
    for (const f of union.features) expect(areaM2(f.geometry) / unit).toBeCloseTo(1, 3);
    const sym = await symDifferenceLayers(layer([[A, { nombre: 'a' }]]), layer([[B, { nombre: 'b' }]]));
    expect(sym.features).toHaveLength(2);
    // Sin capa de superposición: trocea los solapes de la propia capa
    const self = await unionLayers(layer([[A, { nombre: 'a' }], [B, { nombre: 'b' }]]), null);
    expect(self.features).toHaveLength(4);
    expect(self.features.reduce((s, f) => s + areaM2(f.geometry), 0) / unit).toBeCloseTo(4, 2);
  });

  it('disolver por un campo, con el número de entidades y partes separadas', async () => {
    const input = layer(
      [
        [sq(0, 40, 0.01, 40.01), { tipo: 'a' }],
        [sq(0.01, 40, 0.02, 40.01), { tipo: 'a' }],
        [sq(0.05, 40, 0.06, 40.01), { tipo: 'a' }],
        [sq(0.1, 40, 0.11, 40.01), { tipo: 'b' }],
      ],
      ['tipo'],
    );
    const out = await dissolveLayer(input, { fields: ['tipo'], countField: 'n' });
    expect(out.fields.map((f) => f.name)).toEqual(['tipo', 'n']); // todos los campos (con los valores de la primera) y el recuento
    expect(out.features.map((f) => [f.properties['tipo'], f.properties['n'], f.geometry.type])).toEqual([
      ['a', 3, 'MultiPolygon'],
      ['b', 1, 'Polygon'],
    ]);
    // Los dos cuadrados contiguos quedan en una sola parte
    expect((out.features[0]!.geometry as { coordinates: unknown[] }).coordinates).toHaveLength(2);
    const sep = await dissolveLayer(input, { fields: ['tipo'], separate: true });
    expect(sep.features).toHaveLength(3);
    const all = await dissolveLayer(input, {});
    expect(all.features).toHaveLength(1);
    expect(all.features[0]!.properties).toEqual({ tipo: 'a' });
    expect(singleParts({ type: 'MultiPoint', coordinates: [[0, 0], [1, 1]] })).toHaveLength(2);
  });

  it('envolvente convexa por entidad o de todas', async () => {
    const L: Polygon = { type: 'Polygon', coordinates: [[[0, 40], [0.02, 40], [0.02, 40.01], [0.01, 40.01], [0.01, 40.02], [0, 40.02], [0, 40]]] };
    const out = await convexHullLayer(layer([[L, { nombre: 'L' }], [{ type: 'Point', coordinates: [1, 41] }, { nombre: 'p' }]]), {});
    expect(out.features).toHaveLength(1);
    expect(areaM2(out.features[0]!.geometry) / areaM2(L)).toBeCloseTo(3.5 / 3, 2);
    const one = await convexHullLayer(layer([[A, {}], [sq(1, 41, 1.01, 41.01), {}]]), { all: true });
    expect(one.features).toHaveLength(1);
    expect(bbox(one.features[0]!.geometry)).toEqual([0, 40, 1.01, 41.01]);
  });

  it('zona de influencia de cada entidad o fundida', async () => {
    const pts = layer([[{ type: 'Point', coordinates: [0, 40] }, { nombre: 'a' }], [{ type: 'Point', coordinates: [0.00001, 40] }, { nombre: 'b' }]]);
    expect((await bufferLayer(pts, { distance: 10 })).features).toHaveLength(2);
    const one = await bufferLayer(pts, { distance: 10, dissolve: true });
    expect(one.features).toHaveLength(1);
    expect(one.fields.map((f) => f.name)).toEqual(['nombre']);
    expect(one.features[0]!.properties).toEqual({ nombre: 'a' });
    // Extremos planos: una línea de 100 m con 10 m a cada lado da un rectángulo de 100 × 20 m
    const line = layer([[{ type: 'LineString', coordinates: [[0, 40], [0.001174, 40]] }, {}]]);
    const flat = await bufferLayer(line, { distance: 10, endCap: 'flat' });
    const round = await bufferLayer(line, { distance: 10 });
    const len = 0.001174 * 111320 * Math.cos((40 * Math.PI) / 180);
    expect(areaM2(flat.features[0]!.geometry) / (len * 20)).toBeCloseTo(1, 2);
    expect(areaM2(round.features[0]!.geometry)).toBeGreaterThan(areaM2(flat.features[0]!.geometry) + 300);
    // Distancia de un campo y polígono encogido con distancia negativa
    const byField = await bufferLayer(layer([[A, { d: 20 }]], ['d']), { distance: 1, distanceField: 'd' });
    const shrunk = await bufferLayer(layer([[A, {}]]), { distance: -50 });
    expect(areaM2(byField.features[0]!.geometry)).toBeGreaterThan(areaM2(A));
    expect(areaM2(shrunk.features[0]!.geometry)).toBeLessThan(areaM2(A));
  });

  it('intersección de polígonos con líneas y puntos: el resultado tiene la dimensión menor', async () => {
    const lines = layer([[{ type: 'LineString', coordinates: [[-0.01, 40.005], [0.05, 40.005]] }, { nombre: 'l' }]]);
    const out = await intersectLayers(layer([[A, { nombre: 'a' }]]), lines);
    expect(out.features).toHaveLength(1);
    expect(out.features[0]!.geometry.type).toBe('LineString');
    const pts = await intersectLayers(layer([[A, { nombre: 'a' }]]), layer([[{ type: 'Point', coordinates: [0.005, 40.005] }, { nombre: 'p' }]]));
    expect(pts.features.map((f) => f.geometry.type)).toEqual(['Point']);
    // Diferencia: las líneas no restan área a los polígonos
    const diff = await maskLayer(layer([[A, {}]]), lines, false);
    expect(areaM2(diff.features[0]!.geometry)).toBeCloseTo(areaM2(A), 0);
  });

  it('eliminar: funde la astilla con el vecino del borde común más largo (o el de mayor área)', async () => {
    const big1 = { id: 'g1', geometry: sq(0, 40, 0.05, 40.05) };
    const big2 = { id: 'g2', geometry: sq(0.051, 40, 0.06, 40.05) };
    // Astilla entre los dos: toca a g1 en toda su altura y a g2 solo en la mitad
    const sliver = { id: 's', geometry: sq(0.05, 40, 0.051, 40.05) };
    const half = { ...big2, geometry: sq(0.051, 40, 0.06, 40.025) };
    const r = await eliminatePolygons([big1, half], [sliver], 'boundary');
    expect(r.merged).toEqual(['s']);
    expect([...r.updated.keys()]).toEqual(['g1']);
    expect(areaM2(r.updated.get('g1')!)).toBeCloseTo(areaM2(big1.geometry) + areaM2(sliver.geometry), -1);
    const smallest = await eliminatePolygons([big1, half], [sliver], 'smallest');
    expect([...smallest.updated.keys()]).toEqual(['g2']);
    const largest = await eliminatePolygons([big1, big2], [sliver], 'largest');
    expect([...largest.updated.keys()]).toEqual(['g1']);
    const alone = await eliminatePolygons([big1], [{ id: 'x', geometry: sq(1, 41, 1.01, 41.01) }], 'boundary');
    expect(alone).toMatchObject({ merged: [], left: ['x'] });
  });

  it('conserva la Z de los vértices originales', async () => {
    const out = await maskLayer(layer([[sq(0, 40, 0.02, 40.01, 7), {}]]), layer([[B, {}]]), true);
    const ring = (out.features[0]!.geometry as Polygon).coordinates[0]!;
    expect(ring.some((p) => p[2] === 7)).toBe(true);
  });

  it('se puede cancelar', async () => {
    const many = layer(Array.from({ length: 2000 }, (_, i) => [sq(i * 0.001, 40, i * 0.001 + 0.0005, 40.0005), {}] as [Geometry, Record<string, unknown>]));
    const ctrl = new AbortController();
    const p = maskLayer(many, layer([[sq(0, 40, 3, 41), {}]]), true, { signal: ctrl.signal, onProgress: () => ctrl.abort() });
    await expect(p).rejects.toBeInstanceOf(ProcessCancelled);
  });
});
