import { describe, expect, it } from 'vitest';
import type { Geometry, Position } from 'geojson';
import { applyNodeInserts, pointNode, segmentNodes, type NodeSegment } from '../src/topology/noding.js';

// Grados pequeños cerca del ecuador: 0.001° ≈ 111 m
const seg = (key: string, a: Position, b: Position, insertPath = [1]): NodeSegment => ({ key, a, b, insertPath });
const round = (c: Position) => c.map((v) => Math.round(v * 1e7) / 1e7);

describe('nodos en cruces', () => {
  it('cruce en X: un vértice en cada línea, en el mismo punto en planta y con la cota de cada una', () => {
    const r = segmentNodes(seg('a', [0, 0, 10], [0.002, 0, 20]), seg('b', [0.001, -0.001, 5], [0.001, 0.001, 5]), 0.001);
    expect(r.map((x) => x.key)).toEqual(['a', 'b']);
    expect(round(r[0]!.coord)).toEqual([0.001, 0, 15]);
    expect(round(r[1]!.coord)).toEqual([0.001, 0, 5]);
    expect(r[0]!.coord.slice(0, 2)).toEqual(r[1]!.coord.slice(0, 2));
  });

  it('unión en T: solo la línea tocada recibe el vértice, en el extremo exacto de la otra', () => {
    const r = segmentNodes(seg('a', [0.001, 0], [0.001, 0.001]), seg('b', [0, 0], [0.002, 0]), 0.001);
    expect(r).toHaveLength(1);
    expect(r[0]!.key).toBe('b');
    expect(r[0]!.coord).toEqual([0.001, 0]);
  });

  it('cruce en un vértice que ya existe en las dos: no hace falta nada', () => {
    expect(segmentNodes(seg('a', [0, 0], [0.001, 0]), seg('b', [0.001, 0], [0.001, 0.001]), 0.001)).toEqual([]);
  });

  it('tramos que no se tocan o paralelos separados: nada', () => {
    expect(segmentNodes(seg('a', [0, 0], [0.001, 0]), seg('b', [0.002, -0.001], [0.002, 0.001]), 0.001)).toEqual([]);
    expect(segmentNodes(seg('a', [0, 0], [0.002, 0]), seg('b', [0, 0.0001], [0.002, 0.0001]), 0.001)).toEqual([]);
  });

  it('tramos superpuestos: nodos donde empieza y acaba el tramo común', () => {
    const r = segmentNodes(seg('a', [0, 0], [0.003, 0]), seg('b', [0.001, 0], [0.004, 0]), 0.001);
    expect(r.map((x) => [x.key, round(x.coord)]).sort()).toEqual([
      ['a', [0.001, 0]],
      ['b', [0.003, 0]],
    ]);
  });

  it('varios vértices en el mismo tramo quedan en orden y sin repetir', () => {
    const g: Geometry = { type: 'LineString', coordinates: [[0, 0], [0.004, 0], [0.004, 0.001]] };
    const crossings = [0.003, 0.001, 0.001, 0.002].map((x) => segmentNodes(seg('a', [0, 0], [0.004, 0]), seg('b', [x, -0.001], [x, 0.001]), 0.001)[0]!);
    const done = applyNodeInserts(g, crossings, 0.001);
    expect(done).toHaveLength(3);
    expect((g as { coordinates: Position[] }).coordinates.map(round)).toEqual([[0, 0], [0.001, 0], [0.002, 0], [0.003, 0], [0.004, 0], [0.004, 0.001]]);
  });

  it('en un polígono, el tramo de cierre también recibe el nodo', () => {
    const g: Geometry = { type: 'Polygon', coordinates: [[[0, 0], [0.002, 0], [0.002, 0.002], [0, 0.002], [0, 0]]] };
    const r = segmentNodes(seg('p', [0, 0.002], [0, 0], [0, 4]), seg('l', [-0.001, 0.001], [0.001, 0.001]), 0.001);
    applyNodeInserts(g, r.filter((x) => x.key === 'p'), 0.001);
    expect((g as { coordinates: Position[][] }).coordinates[0]!.map(round)).toEqual([[0, 0], [0.002, 0], [0.002, 0.002], [0, 0.002], [0, 0.001], [0, 0]]);
  });
});

describe('pointNode', () => {
  it('un punto en el interior del tramo da el vértice en su posición, con la cota interpolada del tramo', () => {
    const r = pointNode([0.001, 0, 99], seg('a', [0, 0, 10], [0.002, 0, 20]), 0.001)!;
    expect(r.key).toBe('a');
    expect(r.t).toBeCloseTo(0.5);
    expect(r.coord[0]).toBe(0.001);
    expect(r.coord[2]).toBeCloseTo(15);
  });

  it('nada si cae en un extremo o fuera del tramo', () => {
    expect(pointNode([0, 0], seg('a', [0, 0], [0.002, 0]), 0.001)).toBeNull();
    expect(pointNode([0.001, 0.0001], seg('a', [0, 0], [0.002, 0]), 0.001)).toBeNull();
  });
});
