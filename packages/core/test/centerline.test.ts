import type { LineString, MultiLineString, Position } from 'geojson';
import { describe, expect, it } from 'vitest';
import { centerline } from '../src/edit/centerline.js';
import { mercatorScale } from '../src/edit/offset.js';
import { fromMercator, toMercator } from '../src/geom/coords.js';

// Polígonos en metros alrededor de un origen (a 40° de latitud), y vuelta a metros para comprobar
const ORIGIN = toMercator([-3.7, 40]);
const K = mercatorScale(40);
const poly = (...rings: number[][][]) => ({ type: 'Polygon' as const, coordinates: rings.map((r) => r.map(([x, y]) => fromMercator([ORIGIN[0]! + x! * K, ORIGIN[1]! + y! * K]))) });
const meters = (p: Position) => {
  const m = toMercator(p);
  return [Math.round(((m[0]! - ORIGIN[0]!) / K) * 10) / 10, Math.round(((m[1]! - ORIGIN[1]!) / K) * 10) / 10];
};
const lines = (g: LineString | MultiLineString | null) => (g ? (g.type === 'LineString' ? [g.coordinates] : g.coordinates).map((l) => l.map(meters)) : []);
const near = (a: number[], b: number[], tol = 1) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!) <= tol;

describe('Ejes de polígonos', () => {
  it('una franja da una línea por el centro, de borde a borde, sin ramas hacia las esquinas', () => {
    const [l, ...rest] = lines(centerline(poly([[0, 0], [100, 0], [100, 10], [0, 10], [0, 0]])));
    expect(rest).toHaveLength(0);
    expect(l!.every(([, y]) => Math.abs(y! - 5) < 0.5)).toBe(true);
    expect([l![0], l!.at(-1)].map((p) => p![0]).sort((a, b) => a! - b!)).toEqual([0, 100]);
    // Sin prolongar, se queda a medio ancho de los extremos
    const [short] = lines(centerline(poly([[0, 0], [100, 0], [100, 10], [0, 10], [0, 0]]), { extend: false }));
    expect(Math.min(short![0]![0]!, short!.at(-1)![0]!)).toBeGreaterThan(3);
  });

  it('una L sigue el codo; una T da tres tramos desde el cruce, o solo el más largo', () => {
    const [l] = lines(centerline(poly([[0, 0], [100, 0], [100, 100], [90, 100], [90, 10], [0, 10], [0, 0]])));
    expect(near(l![0]!, [0, 5]) || near(l!.at(-1)!, [0, 5])).toBe(true);
    expect(near(l![0]!, [95, 100]) || near(l!.at(-1)!, [95, 100])).toBe(true);
    const T = poly([[0, 0], [200, 0], [200, 10], [105, 10], [105, 100], [95, 100], [95, 10], [0, 10], [0, 0]]);
    const t = lines(centerline(T));
    expect(t).toHaveLength(3);
    const ends = t.map((x) => x.at(-1)!).concat(t.map((x) => x[0]!));
    for (const e of [[0, 5], [200, 5], [100, 100]]) expect(ends.some((p) => near(p, e))).toBe(true);
    const main = lines(centerline(T, { mainOnly: true }));
    expect(main).toHaveLength(1);
    expect(main[0]!.every(([, y]) => Math.abs(y! - 5) < 1.5)).toBe(true);
  });

  it('ramas cortas: con un mínimo pequeño se conservan, y un anillo da un eje cerrado', () => {
    const notch = poly([[0, 0], [100, 0], [100, 10], [55, 10], [55, 16], [45, 16], [45, 10], [0, 10], [0, 0]]);
    expect(lines(centerline(notch))).toHaveLength(1);
    expect(lines(centerline(notch, { minBranch: 1 })).length).toBeGreaterThan(1);
    const [ring] = lines(centerline(poly([[0, 0], [100, 0], [100, 100], [0, 100], [0, 0]], [[10, 10], [10, 90], [90, 90], [90, 10], [10, 10]])));
    expect(near(ring![0]!, ring!.at(-1)!, 0.01)).toBe(true);
    expect(ring!.every(([x, y]) => Math.min(Math.abs(x! - 5), Math.abs(x! - 95), Math.abs(y! - 5), Math.abs(y! - 95)) < 1)).toBe(true);
  });

  it('multipolígonos (un eje por parte) y polígonos muy largos con muchos puntos', () => {
    const a = poly([[0, 0], [100, 0], [100, 10], [0, 10], [0, 0]]).coordinates;
    const b = poly([[0, 50], [100, 50], [100, 60], [0, 60], [0, 50]]).coordinates;
    const g = centerline({ type: 'MultiPolygon', coordinates: [a, b] });
    expect(g?.type).toBe('MultiLineString');
    expect(lines(g)).toHaveLength(2);
    const t0 = Date.now();
    const [long] = lines(centerline(poly([[0, 0], [20000, 0], [20000, 8], [0, 8], [0, 0]])));
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(long!.every(([, y]) => Math.abs(y! - 4) < 0.5)).toBe(true);
  });
});
