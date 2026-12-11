import type { Geometry, LineString, Polygon, Position } from 'geojson';
import { ALGORITHMS, getAlgorithm, paramLabel, type AlgorithmResult, type ResolvedParams } from '../src/processing/algorithms.js';
import * as A from '../src/processing/analysis.js';
import * as G from '../src/processing/geometry.js';
import type { ProcessLayer } from '../src/processing/core.js';
import { familyOf, PREDICATES, shapeOf, testPredicate, type Predicate } from '../src/processing/geom.js';
import { frameFor } from '../src/processing/core.js';
import { computeStats } from '../src/processing/stats.js';
import { areaM2, lengthOf } from '../src/geom/measure.js';
import { hasMessage } from '../src/i18n.js';
import '../src/messages/index.js';

const sq = (x0: number, y0: number, x1: number, y1: number): Polygon => ({ type: 'Polygon', coordinates: [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]] });
const ln = (...pts: Position[]): LineString => ({ type: 'LineString', coordinates: pts });
const pt = (x: number, y: number): Geometry => ({ type: 'Point', coordinates: [x, y] });
const layer = (name: string, features: Array<[Geometry, Record<string, unknown>]>, fields: Array<[string, 'string' | 'number' | 'integer']> = []): ProcessLayer => ({
  id: name,
  name,
  crs: 'EPSG:4326',
  fields: fields.map(([n, type]) => ({ name: n, type })),
  features: features.map(([geometry, properties], i) => ({ id: `${name}${i}`, geometry, properties })),
});

// Unos 100 m por cada 0,001° a 40° N
const d = 0.001;
const polys = layer(
  'parcelas',
  [
    [sq(0, 40, 2 * d, 40 + 2 * d), { tipo: 'a', valor: 1 }],
    [sq(2 * d, 40, 4 * d, 40 + 2 * d), { tipo: 'a', valor: 2 }],
    [sq(0, 40 + 2 * d, 2 * d, 40 + 4 * d), { tipo: 'b', valor: 3 }],
    [sq(3 * d, 40 + d, 5 * d, 40 + 3 * d), { tipo: 'c', valor: 4 }],
  ],
  [['tipo', 'string'], ['valor', 'number']],
);
const lines = layer(
  'calles',
  [
    [ln([-d, 40 + d], [6 * d, 40 + d]), { nombre: 'Mayor', carriles: 2 }],
    [ln([d, 40 - d], [d, 40 + 5 * d]), { nombre: 'Real', carriles: 1 }],
    [ln([4.5 * d, 40 - d], [4.5 * d, 40 + 0.5 * d], [5.5 * d, 40 + 0.5 * d]), { nombre: 'Ronda', carriles: 1 }],
  ],
  [['nombre', 'string'], ['carriles', 'integer']],
);
const points = layer(
  'hidrantes',
  Array.from({ length: 12 }, (_, i) => [pt(((i % 4) + 0.5) * d, 40 + (Math.floor(i / 4) + 0.5) * d), { n: i, tipo: i % 3 ? 'x' : 'y' }] as [Geometry, Record<string, unknown>]),
  [['n', 'integer'], ['tipo', 'string']],
);
const all = [polys, lines, points];

/** Valores por defecto razonables para cada parámetro (la capa que encaja, el primer campo…). */
function defaults(id: string): ResolvedParams {
  const alg = getAlgorithm(id)!;
  const p: ResolvedParams = {};
  let used = 0;
  for (const def of alg.params) {
    switch (def.type) {
      case 'layer': {
        const ok = all.filter((l) => !def.geometry || l.features.some((f) => def.geometry!.includes(familyOf(f.geometry)!)));
        p[def.name] = def.optional ? null : ok[used++ % ok.length];
        break;
      }
      case 'layers':
        p[def.name] = all;
        break;
      case 'field': {
        const parent = p[def.parent ?? 'INPUT'] as ProcessLayer;
        const f = parent.fields.find((x) => !def.numeric || x.type !== 'string');
        p[def.name] = def.optional ? null : f?.name;
        break;
      }
      case 'fields': {
        const parent = p[def.parent ?? 'INPUT'] as ProcessLayer;
        p[def.name] = def.optional === false ? [parent.fields[0]!.name] : [];
        break;
      }
      case 'extent':
        p[def.name] = [0, 40, 5 * d, 40 + 4 * d];
        break;
      default:
        p[def.name] = def.default ?? null;
    }
  }
  if ('SEED' in p) p['SEED'] = 7;
  return p;
}

describe('caja de procesos', () => {
  it('todos los algoritmos tienen nombre, descripción y textos de sus parámetros y opciones', () => {
    for (const a of ALGORITHMS) {
      expect(hasMessage(`core.alg.${a.id}`), a.id).toBe(true);
      expect(hasMessage(`core.alg.${a.id}.desc`), a.id).toBe(true);
      for (const p of a.params) {
        expect(paramLabel(a.id, p.name), `${a.id}.${p.name}`).not.toBe(p.name);
        for (const o of p.options ?? []) expect(hasMessage(`core.enum.${p.enumKey ?? p.name.toLowerCase()}.${o}`), `${a.id}.${p.name}.${o}`).toBe(true);
      }
    }
    expect(new Set(ALGORITHMS.map((a) => a.id)).size).toBe(ALGORITHMS.length);
  });

  for (const a of ALGORITHMS.filter((x) => x.run)) {
    it(`${a.id} funciona con los valores por defecto`, async () => {
      const res: AlgorithmResult = await a.run!(defaults(a.id), {});
      if (res.kind === 'layer') {
        for (const f of res.output.features) {
          expect(familyOf(f.geometry)).not.toBeNull();
          for (const k of Object.keys(f.properties)) expect(res.output.fields.some((fd) => fd.name === k), `${a.id}: campo ${k}`).toBe(true);
        }
        expect(JSON.stringify(res.output)).not.toMatch(/NaN|null,null\]/);
      } else if (res.kind === 'report') expect(res.report.columns.length).toBeGreaterThan(0);
      else if (res.kind === 'layers') expect(res.layers.length).toBeGreaterThan(0);
      else expect(Array.isArray(res.indices)).toBe(true);
    });
  }

  it('relaciones espaciales entre polígonos, líneas y puntos', () => {
    const frame = frameFor([sq(0, 40, 1, 41)]);
    const s = (g: Geometry) => shapeOf(g, frame);
    const big = s(sq(0, 40, 4 * d, 40 + 4 * d));
    const inner = s(sq(d, 40 + d, 2 * d, 40 + 2 * d));
    const side = s(sq(4 * d, 40, 5 * d, 40 + d));
    const over = s(sq(3 * d, 40 + 3 * d, 5 * d, 40 + 5 * d));
    const holds = (p: Predicate, a: ReturnType<typeof s>, b: ReturnType<typeof s>) => testPredicate(p, a, b);
    expect(PREDICATES.filter((p) => holds(p, inner, big))).toEqual(['intersects', 'within']);
    expect(PREDICATES.filter((p) => holds(p, big, inner))).toEqual(['intersects', 'contains']);
    expect(PREDICATES.filter((p) => holds(p, side, big))).toEqual(['intersects', 'touches']);
    expect(PREDICATES.filter((p) => holds(p, over, big))).toEqual(['intersects', 'overlaps']);
    expect(PREDICATES.filter((p) => holds(p, big, big))).toEqual(['intersects', 'contains', 'equals', 'within']);
    const cross = s(ln([-d, 40 + d], [5 * d, 40 + d]));
    expect(holds('crosses', cross, big)).toBe(true);
    expect(holds('crosses', s(ln([0, 40], [0, 40 + 2 * d])), big)).toBe(false); // por el borde: toca
    expect(holds('touches', s(ln([0, 40], [0, 40 + 2 * d])), big)).toBe(true);
    expect(holds('within', s(pt(d, 40 + d)), big)).toBe(true);
    expect(holds('touches', s(pt(0, 40 + d)), big)).toBe(true);
    expect(holds('disjoint', s(pt(9 * d, 40)), big)).toBe(true);
    expect(holds('crosses', s(ln([0, 0], [1, 1])), s(ln([0, 1], [1, 0])))).toBe(true);
  });

  it('unir atributos por localización: uno a varios, el primero o el de mayor solape', async () => {
    const many = await A.joinByLocation(points, polys, { predicates: ['within'] });
    expect(many.features).toHaveLength(13); // uno cae en el solape de dos parcelas y otro en ninguna (se queda sin datos)
    const first = await A.joinByLocation(points, polys, { predicates: ['intersects'], method: 'first', fields: ['valor'], prefix: 'p_' });
    expect(first.fields.map((f) => f.name)).toEqual(['n', 'tipo', 'p_valor']);
    expect(first.features).toHaveLength(12);
    const largest = await A.joinByLocation(layer('x', [[sq(2.5 * d, 40 + 0.5 * d, 3.5 * d, 40 + 1.2 * d), {}]]), polys, { predicates: ['intersects'], method: 'largest' });
    expect(largest.features[0]!.properties['valor']).toBe(2);
    const discard = await A.joinByLocation(lines, polys, { predicates: ['within'], discard: true });
    expect(discard.features).toHaveLength(0);
  });

  it('resumen por localización y recuento de puntos', async () => {
    const sum = await A.joinByLocationSummary(polys, points, { predicates: ['intersects'], fields: ['n'], summaries: ['count', 'sum', 'max'] });
    expect(sum.fields.map((f) => f.name)).toEqual(['tipo', 'valor', 'n_count', 'n_sum', 'n_max']);
    expect(sum.features[0]!.properties).toMatchObject({ n_count: 4, n_sum: 0 + 1 + 4 + 5, n_max: 5 });
    const count = await A.countPointsInPolygon(polys, points, { fieldName: 'NUMPOINTS' });
    expect(count.features.map((f) => f.properties['NUMPOINTS'])).toEqual([4, 4, 2, 2]);
    const classes = await A.countPointsInPolygon(polys, points, { classField: 'tipo' });
    expect(classes.features[0]!.properties['NUMPOINTS']).toBe(2);
  });

  it('el más cercano, la línea más corta y el centro más cercano', async () => {
    const hubs = layer('hubs', [[pt(10 * d, 40), { nombre: 'H1' }], [pt(0, 40), { nombre: 'H0' }]], [['nombre', 'string']]);
    const near = await A.joinByNearest(points, hubs, { neighbors: 1 });
    expect(near.features[0]!.properties['nombre']).toBe('H0');
    expect(near.features[0]!.properties['distance'] as number).toBeGreaterThan(40);
    expect(near.features[0]!.properties['distance'] as number).toBeLessThan(80);
    const two = await A.joinByNearest(points, hubs, { neighbors: 2, maxDistance: 300 });
    expect(two.features.length).toBeLessThan(24);
    const short = await A.shortestLine(points, hubs, { neighbors: 1 });
    expect(short.features[0]!.geometry.type).toBe('LineString');
    const hub = await A.distanceToNearestHub(points, hubs, { hubField: 'nombre', output: 'lines', unit: 'km' });
    expect(hub.features[3]!.properties['HubName']).toBe('H0');
    expect(hub.features[3]!.properties['HubDist'] as number).toBeLessThan(1);
  });

  it('intersecciones de líneas y longitud de líneas en polígonos', async () => {
    const x = await A.lineIntersections(lines, lines, {});
    expect(x.features.length).toBeGreaterThanOrEqual(2);
    const sums = await A.sumLineLengths(polys, lines, {});
    const first = sums.features[0]!.properties;
    expect(first['COUNT']).toBe(2);
    expect(first['LENGTH'] as number).toBeGreaterThan(300);
    expect(first['LENGTH'] as number).toBeLessThan(400);
  });

  it('selección por atributo sin distinguir mayúsculas ni tildes', () => {
    expect(A.attributeTest('Camión', 'eq', 'camion')).toBe(true);
    expect(A.attributeTest('10', 'gt', '9')).toBe(true);
    expect(A.attributeTest('abc', 'begins', 'AB')).toBe(true);
    expect(A.attributeTest(null, 'null', '')).toBe(true);
    expect(A.byAttribute(points, { field: 'n', operator: 'ge', value: '10' })).toEqual([10, 11]);
  });

  it('selección y extracción por localización y distancia', async () => {
    expect(await A.byLocation(points, layer('q', [[sq(0, 40, 2 * d, 40 + d), {}]]), { predicates: ['within'] })).toEqual([0, 1]);
    expect(await A.byLocation(points, layer('q', [[sq(0, 40, 2 * d, 40 + d), {}]]), { predicates: ['disjoint'] })).toHaveLength(10);
    expect(await A.withinDistance(points, layer('p', [[pt(0, 40), {}]]), { distance: 80 })).toEqual([0]);
  });

  it('agrupamientos K-medias y DBSCAN', async () => {
    const two = layer('g', [...Array.from({ length: 5 }, (_, i) => [pt(i * 0.00001, 40), {}]), ...Array.from({ length: 5 }, (_, i) => [pt(1 + i * 0.00001, 40), {}])] as Array<[Geometry, Record<string, unknown>]>);
    const km = await A.kmeans(two, { clusters: 2 });
    const ids = km.features.map((f) => f.properties['CLUSTER_ID']);
    expect(new Set(ids.slice(0, 5)).size).toBe(1);
    expect(ids[0]).not.toBe(ids[5]);
    expect(km.features[0]!.properties['CLUSTER_SIZE']).toBe(5);
    const db = await A.dbscan(layer('g', [...two.features.map((f) => [f.geometry, {}] as [Geometry, Record<string, unknown>]), [pt(0.5, 40), {}]]), { minSize: 3, eps: 10 });
    expect(db.features.at(-1)!.properties['CLUSTER_ID']).toBeNull();
    expect(db.features[0]!.properties['CLUSTER_ID']).toBe(1);
    expect(db.features[5]!.properties['CLUSTER_ID']).toBe(2);
  });

  it('estadísticas', () => {
    const st = computeStats([1, 2, 3, 4, null]);
    expect(st).toMatchObject({ count: 5, filled: 4, empty: 1, sum: 10, mean: 2.5, median: 2.5, min: 1, max: 4, range: 3 });
    expect(computeStats(['a', 'bb', 'bb'], false)).toMatchObject({ majority: 'bb', minority: 'a', max_length: 2, unique: 2 });
  });

  it('cuadrícula de rectángulos y hexágonos en metros', async () => {
    const ext: [number, number, number, number] = [-3.7, 40.4, -3.69, 40.41];
    const rect = await A.createGrid({ type: 'rectangle', extent: ext, crs: 'EPSG:25830', hSpacing: 100, vSpacing: 100 });
    expect(rect.features.length).toBeGreaterThan(80);
    expect(rect.features.length).toBeLessThan(160);
    expect(areaM2(rect.features[0]!.geometry)).toBeGreaterThan(9500);
    expect(areaM2(rect.features[0]!.geometry)).toBeLessThan(10500);
    const hex = await A.createGrid({ type: 'hexagon', extent: ext, crs: 'EPSG:25830', hSpacing: 100, vSpacing: 100 });
    expect((hex.features[0]!.geometry as Polygon).coordinates[0]).toHaveLength(7);
    await expect(A.createGrid({ type: 'point', extent: [-10, 35, 5, 44], crs: 'EPSG:25830', hSpacing: 1, vSpacing: 1 })).rejects.toThrow();
  });

  it('puntos aleatorios reproducibles con semilla y separados', async () => {
    const a = await A.randomPointsInPolygons(polys, { count: 20, seed: 3, minDistance: 10 });
    const b = await A.randomPointsInPolygons(polys, { count: 20, seed: 3, minDistance: 10 });
    expect(a).toEqual(b);
    expect(a.features).toHaveLength(80);
    const line = await A.randomPointsOnLines(lines, { count: 5, seed: 1 });
    expect(line.features).toHaveLength(15);
  });

  it('de puntos a ruta, por grupos y en orden', async () => {
    const path = await A.pointsToPath(points, { orderField: 'n', groupField: 'tipo' });
    expect(path.features).toHaveLength(2);
    expect((path.features.find((f) => f.properties['tipo'] === 'y')!.geometry as LineString).coordinates).toHaveLength(4);
  });

  it('gestión de capas: combinar, dividir, numerar, ordenar y campos', () => {
    const merged = A.mergeLayers([polys, points]);
    expect(merged.fields.map((f) => f.name)).toEqual(['tipo', 'valor', 'n', 'layer']);
    expect(merged.features).toHaveLength(16);
    expect(A.splitLayer(polys, { field: 'tipo' }).map((g) => [g.value, g.output.features.length])).toEqual([['a', 2], ['b', 1], ['c', 1]]);
    const auto = A.addAutoincrementField(polys, { name: 'id', start: 1, groupFields: ['tipo'], sortField: 'valor', ascending: false });
    expect(auto.features.map((f) => f.properties['id'])).toEqual([2, 1, 1, 1]);
    expect(A.orderByField(polys, { field: 'valor', ascending: false }).features.map((f) => f.properties['valor'])).toEqual([4, 3, 2, 1]);
    expect(A.pickColumns(polys, { fields: ['valor'], keep: true }).features[0]!.properties).toEqual({ valor: 1 });
    expect(A.deleteDuplicateGeometries(layer('d', [[pt(0, 0), {}], [pt(0, 0), {}]])).features).toHaveLength(1);
  });

  it('informes de estadísticas, valores únicos y vecino más próximo', async () => {
    const basic = await A.basicStatistics(polys, { field: 'valor' });
    expect(basic.rows.find((r) => r[0] === 'Suma' || r[0] === 'Sum')![1]).toBe(10);
    const cats = await A.statisticsByCategories(polys, { valuesField: 'valor', categories: ['tipo'] });
    expect(cats.rows.map((r) => r[0])).toEqual(['a', 'b', 'c']);
    const uniq = await A.listUniqueValues(points, { fields: ['tipo'] });
    expect(uniq.rows).toEqual([['x', 8], ['y', 4]]);
    const nn = await A.nearestNeighbourAnalysis(points, {});
    expect(nn.rows[0]![1] as number).toBeCloseTo(85, -1); // la rejilla de 0,001° en X a 40° N
  });

  it('geometría: centroides, vértices, simplificar, densificar, Voronoi y poligonizar', async () => {
    const c = await G.centroids(polys, {});
    expect(c.features[0]!.geometry).toEqual({ type: 'Point', coordinates: [expect.closeTo(d, 7), expect.closeTo(40 + d, 7)] });
    const v = await G.extractVertices(layer('l', [[ln([0, 40], [d, 40], [d, 40 + d]), {}]]), {});
    expect(v.features.map((f) => f.properties['vertex_index'])).toEqual([0, 1, 2]);
    const spec = await G.extractSpecificVertices(layer('l', [[ln([0, 40], [d, 40], [d, 40 + d]), {}]]), { vertices: '0,-1' });
    expect(spec.features).toHaveLength(2);
    const zig = layer('z', [[ln([0, 40], [d, 40 + 0.000001], [2 * d, 40]), {}]]);
    expect(((await G.simplify(zig, { tolerance: 1 })).features[0]!.geometry as LineString).coordinates).toHaveLength(2);
    const dense = await G.densify(layer('l', [[ln([0, 40], [d, 40]), {}]]), { interval: 10 });
    expect((dense.features[0]!.geometry as LineString).coordinates.length).toBeGreaterThanOrEqual(10);
    const vor = await G.voronoi(points, {});
    expect(vor.features).toHaveLength(12);
    const grid = layer('g', [
      [ln([0, 40], [2 * d, 40]), {}],
      [ln([2 * d, 40], [2 * d, 40 + d]), {}],
      [ln([2 * d, 40 + d], [0, 40 + d]), {}],
      [ln([0, 40 + d], [0, 40]), {}],
      [ln([d, 40], [d, 40 + d]), {}],
    ]);
    const faces = await G.polygonize(grid, {});
    expect(faces.features).toHaveLength(2);
    const split = await G.splitWithLines(layer('p', [[sq(0, 40, 2 * d, 40 + d), {}]]), layer('c', [[ln([d, 40 - d], [d, 40 + 2 * d]), {}]]), {});
    expect(split.features).toHaveLength(2);
    expect(split.features.reduce((s, f) => s + areaM2(f.geometry), 0)).toBeCloseTo(areaM2(sq(0, 40, 2 * d, 40 + d)), -1);
    const cut = await G.splitWithLines(lines, lines, {});
    expect(cut.features.length).toBeGreaterThan(3);
    const sub = await G.lineSubstring(layer('l', [[ln([0, 40], [d, 40]), {}]]), { start: 10, end: 30 });
    expect(lengthOf(sub.features[0]!.geometry)).toBeCloseTo(20, 0);
  });
});
