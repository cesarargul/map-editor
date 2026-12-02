import type { Geometry, Position } from 'geojson';
import { cutPolygon } from '../src/edit/cut.js';
import { mergeGeometries, mergeLines } from '../src/edit/merge.js';
import { signedArea } from '../src/geom/coords.js';

const sq = (x: number, y: number, s: number, z?: number): Position[] =>
  [[x, y], [x + s, y], [x + s, y + s], [x, y + s], [x, y]].map((p) => (z === undefined ? p : [...p, z]));
const area = (g: Geometry) => (g.type === 'Polygon' ? Math.abs(signedArea(g.coordinates[0]!)) : 0);

describe('Unir', () => {
  it('encadena líneas que se tocan por los extremos, dándoles la vuelta si hace falta', () => {
    const a = { type: 'LineString' as const, coordinates: [[0, 0, 1], [1, 0, 2]] };
    const b = { type: 'LineString' as const, coordinates: [[2, 0, 3], [1, 0, 2]] }; // al revés
    const c = { type: 'LineString' as const, coordinates: [[-1, 0, 0], [0, 0, 1]] }; // antes del inicio
    expect(mergeLines([a, b, c])).toEqual({ type: 'LineString', coordinates: [[-1, 0, 0], [0, 0, 1], [1, 0, 2], [2, 0, 3]] });
    // Las que no se tocan forman una multilínea
    const d = { type: 'LineString' as const, coordinates: [[5, 5], [6, 6]] };
    expect(mergeLines([a, d]).type).toBe('MultiLineString');
  });

  it('fusiona polígonos contiguos en uno solo (sin el borde común) conservando la Z de los vértices', () => {
    const merged = mergeGeometries([
      { type: 'Polygon', coordinates: [sq(0, 0, 0.001, 7)] },
      { type: 'Polygon', coordinates: [sq(0.001, 0, 0.001, 7)] },
    ])!;
    expect(merged.type).toBe('Polygon');
    const ring = (merged as { coordinates: Position[][] }).coordinates[0]!;
    expect(Math.abs(signedArea(ring))).toBeCloseTo(0.000002, 12);
    expect(ring.every((p) => p[2] === 7)).toBe(true);
    expect(ring.some((p) => p[0] === 0 && p[1] === 0)).toBe(true); // vértices originales exactos
    // Separados: multipolígono
    expect(mergeGeometries([{ type: 'Polygon', coordinates: [sq(0, 0, 0.001)] }, { type: 'Polygon', coordinates: [sq(0.01, 0, 0.001)] }])!.type).toBe('MultiPolygon');
  });

  it('puntos en multipunto y nada si se mezclan tipos', () => {
    expect(mergeGeometries([{ type: 'Point', coordinates: [0, 0] }, { type: 'MultiPoint', coordinates: [[1, 1], [2, 2]] }])).toEqual({ type: 'MultiPoint', coordinates: [[0, 0], [1, 1], [2, 2]] });
    expect(mergeGeometries([{ type: 'Point', coordinates: [0, 0] }, { type: 'LineString', coordinates: [[0, 0], [1, 1]] }])).toBeNull();
  });
});

describe('Cortar polígono', () => {
  it('corta un cuadrado con una línea que lo atraviesa en dos mitades, con Z en los vértices nuevos', () => {
    const square = { type: 'Polygon' as const, coordinates: [sq(0, 0, 0.002, 10)] };
    const res = cutPolygon(square, [[0.001, -0.001], [0.001, 0.003]])!;
    expect(res.sideA).toHaveLength(1);
    expect(res.sideB).toHaveLength(1);
    expect(area(res.sideA[0]!)).toBeCloseTo(0.000002, 12);
    expect(area(res.sideB[0]!)).toBeCloseTo(0.000002, 12);
    const cutVertex = (res.sideA[0] as { coordinates: Position[][] }).coordinates[0]!.find((p) => Math.abs(p[0]! - 0.001) < 1e-9 && Math.abs(p[1]!) < 1e-9)!;
    expect(cutVertex[2]).toBeCloseTo(10, 6); // Z interpolada en el borde
  });

  it('una línea en L corta por donde pasa y una línea que no lo cruza no corta', () => {
    const square = { type: 'Polygon' as const, coordinates: [sq(0, 0, 0.002)] };
    const l = cutPolygon(square, [[0.001, -0.001], [0.001, 0.001], [0.003, 0.001]])!;
    const areas = [...l.sideA, ...l.sideB].map(area).sort((x, y) => x - y);
    expect(areas[0]).toBeCloseTo(0.000001, 12); // el cuarto superior derecho
    expect(areas[1]).toBeCloseTo(0.000003, 12);
    expect(cutPolygon(square, [[0.01, 0], [0.01, 0.002]])).toBeNull();
  });

  it('una línea que cruza dos veces un polígono cóncavo da varios trozos en un lado', () => {
    // Forma de U: la línea horizontal corta los dos brazos
    const u = { type: 'Polygon' as const, coordinates: [[[0, 0], [0.003, 0], [0.003, 0.003], [0.002, 0.003], [0.002, 0.001], [0.001, 0.001], [0.001, 0.003], [0, 0.003], [0, 0]]] };
    const res = cutPolygon(u, [[-0.001, 0.002], [0.004, 0.002]])!;
    expect(res.sideA.length + res.sideB.length).toBe(3);
  });
});

describe('Copiar y pegar', () => {
  it('empareja campos por nombre sin mayúsculas ni tildes, y detecta los que no tienen destino', async () => {
    const { planPaste, mapProperties } = await import('../src/edit/clipboard.js');
    const clip = {
      sourceLayerId: 'a',
      sourceLayerName: 'Red',
      fields: [{ name: 'Código', type: 'string' as const }, { name: 'diametro', type: 'integer' as const }, { name: 'material', type: 'string' as const }],
      features: [
        { geometry: { type: 'LineString' as const, coordinates: [[0, 0], [1, 1]] }, properties: { Código: 'T-1', diametro: 300, material: 'PEAD' } },
        { geometry: { type: 'Point' as const, coordinates: [0, 0] }, properties: {} },
      ],
    };
    const target = {
      id: 'b',
      name: 'Tuberías',
      geometryKind: 'LineString' as const,
      fields: [{ name: 'codigo', type: 'string' as const }, { name: 'DIAMETRO', type: 'integer' as const }, { name: 'notas', type: 'string' as const }],
      editable: true,
      visible: true,
    } as unknown as import('../src/types.js').LayerInfo;
    const plan = planPaste(clip, target);
    expect(plan).toMatchObject({ count: 1, rejected: 1, reason: null, mapping: { codigo: 'Código', DIAMETRO: 'diametro', notas: null }, unmatchedSource: ['material'], needsMapping: true });
    expect(mapProperties(clip.features[0]!.properties, plan.mapping, ['material'])).toEqual({ codigo: 'T-1', DIAMETRO: 300, material: 'PEAD' });
    // Motivos
    expect(planPaste(null, target).reason).toMatch(/No hay nada copiado/);
    expect(planPaste(clip, { ...target, editable: false }).reason).toMatch(/bloqueada/);
    expect(planPaste({ ...clip, features: [clip.features[1]!] }, target).reason).toMatch(/Lo copiado son puntos/);
  });
});
