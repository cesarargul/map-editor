import { describeParts, describeVertices, haversine, lengthM } from '../src/geom/vertex-info.js';

describe('haversine / lengthM', () => {
  it('0,001° de longitud en el ecuador son ~111,19 m', () => {
    expect(haversine([0, 0], [0.001, 0])).toBeCloseTo(111.19, 1);
  });

  it('suma los tramos de líneas y el perímetro (incluido el cierre) de polígonos', () => {
    expect(lengthM({ type: 'LineString', coordinates: [[0, 0], [0.001, 0], [0.001, 0.001]] })).toBeCloseTo(222.39, 1);
    const square = { type: 'Polygon' as const, coordinates: [[[0, 0], [0.001, 0], [0.001, 0.001], [0, 0.001], [0, 0]]] };
    expect(lengthM(square)).toBeCloseTo(444.78, 1);
    expect(lengthM({ type: 'Point', coordinates: [0, 0] })).toBe(0);
    expect(lengthM(null)).toBe(0);
  });
});

describe('describeVertices', () => {
  it('línea: índices, extremos y distancias', () => {
    const rows = describeVertices({ type: 'LineString', coordinates: [[0, 0, 10], [0.001, 0, 11], [0.002, 0, 12]] });
    expect(rows.map((r) => [r.index, r.kind, r.hasNext])).toEqual([[1, 'endpoint', true], [2, 'vertex', true], [3, 'endpoint', false]]);
    expect(rows[0]!.dist).toBeNull();
    expect(rows[1]!.dist).toBeCloseTo(111.19, 1);
    expect(rows[2]!.cum).toBeCloseTo(222.39, 1);
    expect(rows[1]!.coord).toEqual([0.001, 0, 11]);
    expect(rows.every((r) => r.part === '')).toBe(true);
  });

  it('polígono con hueco: partes, sin repetir el cierre y se puede insertar tras el último', () => {
    const ring = (o: number) => [[o, o], [o + 3, o], [o + 3, o + 3], [o, o + 3], [o, o]];
    const rows = describeVertices({ type: 'Polygon', coordinates: [ring(0), ring(1).reverse()] });
    expect(rows).toHaveLength(8);
    expect(rows.slice(0, 4).every((r) => r.part === 'Anillo exterior')).toBe(true);
    expect(rows.slice(4).every((r) => r.part === 'Anillo interior 1')).toBe(true);
    expect(rows[4]!.index).toBe(1);
    expect(rows[4]!.dist).toBeNull(); // la distancia se reinicia en cada anillo
    expect(rows.every((r) => r.kind === 'vertex' && r.hasNext)).toBe(true);
  });

  it('polígono simple no etiqueta la parte; multipolígono y multilínea sí', () => {
    const sq = [[0, 0], [1, 0], [1, 1], [0, 0]];
    expect(describeVertices({ type: 'Polygon', coordinates: [sq] }).every((r) => r.part === '')).toBe(true);
    const mp = describeVertices({ type: 'MultiPolygon', coordinates: [[sq], [sq]] });
    expect([...new Set(mp.map((r) => r.part))]).toEqual(['Polígono 1 · Anillo exterior', 'Polígono 2 · Anillo exterior']);
    const ml = describeVertices({ type: 'MultiLineString', coordinates: [[[0, 0], [1, 1]], [[2, 2], [3, 3]]] });
    expect(ml.map((r) => [r.part, r.index, r.kind])).toEqual([['Línea 1', 1, 'endpoint'], ['Línea 1', 2, 'endpoint'], ['Línea 2', 1, 'endpoint'], ['Línea 2', 2, 'endpoint']]);
    expect(ml[2]!.dist).toBeNull();
  });

  it('puntos: sin distancias ni inserción', () => {
    expect(describeVertices({ type: 'Point', coordinates: [1, 2, 3] })).toMatchObject([{ kind: 'point', index: 1, hasNext: false, dist: null }]);
    const mp = describeVertices({ type: 'MultiPoint', coordinates: [[0, 0], [1, 1]] });
    expect(mp.map((r) => r.index)).toEqual([1, 2]);
    expect(mp.every((r) => r.kind === 'point' && !r.hasNext)).toBe(true);
  });

  it('geometría nula: sin filas', () => {
    expect(describeVertices(null)).toEqual([]);
  });
});

describe('describeParts', () => {
  const ring = (o: number, s = 3) => [[o, o], [o + s, o], [o + s, o + s], [o, o + s], [o, o]];
  it('polígono con huecos: exterior y anillos interiores numerados, con vértices y perímetro', () => {
    const parts = describeParts({ type: 'Polygon', coordinates: [ring(0, 10), ring(1, 1).reverse(), ring(4, 2).reverse()] });
    expect(parts.map((p) => [p.key, p.kind, p.ring, p.label, p.vertexCount])).toEqual([
      ['0', 'exterior', 0, 'Anillo exterior', 4],
      ['1', 'interior', 1, 'Anillo interior 1', 4],
      ['2', 'interior', 2, 'Anillo interior 2', 4],
    ]);
    expect(parts[0]!.length).toBeGreaterThan(parts[1]!.length);
  });

  it('multipolígono agrupado por polígono y multilínea por línea; nada si solo hay una parte', () => {
    const mp = describeParts({ type: 'MultiPolygon', coordinates: [[ring(0, 10), ring(1, 1).reverse()], [ring(20)]] });
    expect(mp.map((p) => [p.group, p.label])).toEqual([
      [0, 'Polígono 1 · Anillo exterior'],
      [0, 'Polígono 1 · Anillo interior 1'],
      [1, 'Polígono 2 · Anillo exterior'],
    ]);
    const ml = describeParts({ type: 'MultiLineString', coordinates: [[[0, 0], [1, 1]], [[2, 2], [3, 3], [4, 4]]] });
    expect(ml.map((p) => [p.kind, p.label, p.vertexCount])).toEqual([['line', 'Línea 1', 2], ['line', 'Línea 2', 3]]);
    expect(describeParts({ type: 'Polygon', coordinates: [ring(0)] })).toEqual([]);
    expect(describeParts({ type: 'Point', coordinates: [0, 0] })).toEqual([]);
  });
});
