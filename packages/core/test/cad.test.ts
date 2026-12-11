import { describe, expect, it } from 'vitest';
import type { Position } from 'geojson';
import {
  CadError,
  circleRing,
  constrainAngle,
  densifyGeometry,
  extendLine,
  filletCoords,
  lineCuts,
  mirrorGeometry,
  orthogonalize,
  perpendicularFoot,
  pointsAlong,
  rectangleFrom,
  simplifyGeometry,
  trimLine,
  vertexCount,
} from '../src/edit/cad.js';
import { azimuth, destination } from '../src/geom/geodesy.js';
import { haversine } from '../src/geom/vertex-info.js';

// Puntos a una distancia (m) y rumbo de un origen, para trabajar en metros
const O: Position = [-3.7, 40.4];
const at = (east: number, north: number): Position => {
  const d = Math.hypot(east, north);
  return d ? destination(O, d, (Math.atan2(east, north) * 180) / Math.PI) : [...O];
};
const angleAt = (a: Position, v: Position, b: Position) => {
  let d = Math.abs(azimuth(v, a) - azimuth(v, b)) % 360;
  if (d > 180) d = 360 - d;
  return d;
};

describe('herramientas CAD', () => {
  it('restringe la dirección a múltiplos de 90° respecto a una referencia', () => {
    const r = constrainAngle(O, at(10, 1), 0, 90)!;
    expect(haversine(O, r.coord)).toBeCloseTo(10, 0);
    expect(azimuth(O, r.coord)).toBeCloseTo(90, 1); // al este
    const up = constrainAngle(O, at(-1, 12), 0, 90)!;
    expect(Math.min(azimuth(O, up.coord), 360 - azimuth(O, up.coord))).toBeCloseTo(0, 1);
  });

  it('pie de la perpendicular sobre un segmento', () => {
    const f = perpendicularFoot(at(5, 7), at(0, 0), at(10, 0))!;
    expect(haversine(f, at(5, 0))).toBeLessThan(0.01);
    expect(perpendicularFoot(at(15, 7), at(0, 0), at(10, 0))).toBeNull();
  });

  it('ortogonaliza un polígono casi rectangular y conserva su orientación', () => {
    const ring = [at(0, 0), at(20, 0.8), at(19.5, 10.4), at(4, 10), at(-0.5, 9.6), at(0, 0)];
    const g = orthogonalize({ type: 'Polygon', coordinates: [ring] });
    const out = (g as { coordinates: Position[][] }).coordinates[0]!;
    expect(out.length).toBe(5); // el vértice intermedio del lado superior sobra
    for (let i = 1; i < 4; i++) expect(angleAt(out[i - 1]!, out[i]!, out[i + 1]!)).toBeCloseTo(90, 3);
    expect(angleAt(out[3]!, out[0]!, out[1]!)).toBeCloseTo(90, 3);
    // Formas que no son casi rectangulares: error
    const tri = [at(0, 0), at(10, 0), at(5, 8), at(0, 0)];
    expect(() => orthogonalize({ type: 'Polygon', coordinates: [tri] })).toThrow(CadError);
    // Líneas abiertas: esquinas rectas y extremos en su lado
    const line = orthogonalize({ type: 'LineString', coordinates: [at(0, 0), at(10, 0.5), at(10.4, 10)] }) as { coordinates: Position[] };
    expect(angleAt(line.coordinates[0]!, line.coordinates[1]!, line.coordinates[2]!)).toBeCloseTo(90, 3);
  });

  it('empalme: arco tangente con el radio pedido', () => {
    const coords = [at(0, 0), at(20, 0), at(20, 20)];
    const out = filletCoords(coords, 1, 5);
    expect(out.length).toBeGreaterThan(5);
    // Tangentes a 5 m de la esquina y puntos del arco a 5 m del centro (15, 5)
    expect(haversine(out[1]!, at(15, 0))).toBeLessThan(0.02);
    expect(haversine(out[out.length - 2]!, at(20, 5))).toBeLessThan(0.02);
    for (const p of out.slice(1, -1)) expect(haversine(p, at(15, 5))).toBeCloseTo(5, 1);
    expect(() => filletCoords(coords, 1, 50)).toThrow(CadError); // no cabe
    expect(() => filletCoords(coords, 0, 5)).toThrow(CadError); // extremo
  });

  it('simplifica y densifica', () => {
    const line: Position[] = [at(0, 0), at(10, 0.05), at(20, -0.04), at(30, 0), at(30, 10)];
    const s = simplifyGeometry({ type: 'LineString', coordinates: line }, 0.5) as { coordinates: Position[] };
    expect(s.coordinates.length).toBe(3);
    const d = densifyGeometry({ type: 'LineString', coordinates: [at(0, 0), at(10, 0)] }, 3) as { coordinates: Position[] };
    expect(d.coordinates.length).toBe(5); // 4 tramos de 2,5 m
    expect(vertexCount({ type: 'Polygon', coordinates: [[at(0, 0), at(1, 0), at(1, 1), at(0, 0)]] })).toBe(4);
    // Un anillo no se simplifica hasta degenerar
    const small = [[at(0, 0), at(1, 0), at(1, 1), at(0, 0)]];
    expect(simplifyGeometry({ type: 'Polygon', coordinates: small }, 100)).toEqual({ type: 'Polygon', coordinates: small });
  });

  it('simetría respecto a un eje y conservación de la Z', () => {
    const p = mirrorGeometry({ type: 'Point', coordinates: [...at(3, 5), 7] }, at(0, 0), at(0, 10)) as { coordinates: Position };
    expect(haversine(p.coordinates, at(-3, 5))).toBeLessThan(0.01);
    expect(p.coordinates[2]).toBe(7);
  });

  it('rectángulo por tres puntos o con ancho, y círculo', () => {
    const r = rectangleFrom(at(0, 0), at(10, 0), at(3, 4));
    expect(r.length).toBe(5);
    expect(haversine(r[2]!, at(10, 4))).toBeLessThan(0.01);
    const w = rectangleFrom(at(0, 0), at(10, 0), null, -2); // a la derecha
    expect(haversine(w[3]!, at(0, -2))).toBeLessThan(0.01);
    const c = circleRing(O, 10, 32);
    expect(c.length).toBe(33);
    for (const p of c) expect(haversine(O, p)).toBeCloseTo(10, 1);
  });

  it('puntos equidistantes sobre una línea', () => {
    const line = [at(0, 0), at(100, 0)];
    const every = pointsAlong(line, { spacing: 30, endpoints: true });
    expect(every.map((p) => Math.round(p.distance))).toEqual([0, 30, 60, 90, 100]);
    const parts = pointsAlong(line, { count: 4 });
    expect(parts.map((p) => Math.round(p.distance))).toEqual([25, 50, 75]);
    expect(haversine(parts[1]!.coord, at(50, 0))).toBeLessThan(0.05);
  });

  it('extiende hasta el primer elemento que corta o una distancia', () => {
    const line = [at(0, 0), at(10, 0)];
    const walls: Array<[Position, Position]> = [
      [at(30, -5), at(30, 5)],
      [at(20, -5), at(20, 5)],
      [at(-10, -5), at(-10, 5)],
    ];
    const e = extendLine(line, 'end', walls)!;
    expect(haversine(e[1]!, at(20, 0))).toBeLessThan(0.01);
    const s = extendLine(line, 'start', walls)!;
    expect(haversine(s[0]!, at(-10, 0))).toBeLessThan(0.01);
    expect(extendLine(line, 'end', [[at(5, 5), at(15, 5)]])).toBeNull();
    const d = extendLine(line, 'end', [], 4)!;
    expect(haversine(d[1]!, at(14, 0))).toBeLessThan(0.01);
  });

  it('recorta el trozo entre los cortes más cercanos', () => {
    const line = [at(0, 0), at(30, 0)];
    const cuts = lineCuts(line, [
      [at(10, -5), at(10, 5)],
      [at(20, -5), at(20, 5)],
    ]);
    expect(cuts.length).toBe(2);
    // En medio: quedan dos trozos
    const mid = trimLine(line, cuts, 0.5);
    expect(mid.length).toBe(2);
    expect(haversine(mid[0]![1]!, at(10, 0))).toBeLessThan(0.01);
    expect(haversine(mid[1]![0]!, at(20, 0))).toBeLessThan(0.01);
    // En un extremo: uno
    const end = trimLine(line, cuts, 0.9);
    expect(end.length).toBe(1);
    expect(haversine(end[0]![1]!, at(20, 0))).toBeLessThan(0.01);
    expect(() => trimLine(line, [], 0.5)).toThrow(CadError);
  });
});
