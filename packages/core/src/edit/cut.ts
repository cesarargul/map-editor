import type { Geometry, Position } from 'geojson';
import { toMercator } from '../geom/coords.js';
import { clipping, PlanarRestorer, type Pair, type PcMultiPolygon } from './planar.js';

/** Punto donde un rayo desde `p` con dirección `d` sale de la caja `[minX, minY, maxX, maxY]`. */
function exitBox(p: Pair, d: Pair, b: [number, number, number, number]): Pair {
  let t = Infinity;
  if (d[0] > 0) t = Math.min(t, (b[2] - p[0]) / d[0]);
  if (d[0] < 0) t = Math.min(t, (b[0] - p[0]) / d[0]);
  if (d[1] > 0) t = Math.min(t, (b[3] - p[1]) / d[1]);
  if (d[1] < 0) t = Math.min(t, (b[1] - p[1]) / d[1]);
  return [p[0] + d[0] * t, p[1] + d[1] * t];
}

/** Posición de un punto del borde de la caja recorriéndolo en sentido antihorario desde la esquina inferior izquierda. */
function perimeterPos(p: Pair, b: [number, number, number, number]): number {
  const [x0, y0, x1, y1] = b;
  const w = x1 - x0;
  const h = y1 - y0;
  const e = 1e-6 * Math.max(w, h);
  if (Math.abs(p[1] - y0) < e) return p[0] - x0; // abajo
  if (Math.abs(p[0] - x1) < e) return w + (p[1] - y0); // derecha
  if (Math.abs(p[1] - y1) < e) return w + h + (x1 - p[0]); // arriba
  return 2 * w + h + (y1 - p[1]); // izquierda
}

/**
 * Corta un polígono (o multipolígono) con una línea que lo atraviese. La línea se prolonga por sus
 * extremos y se cierra con un gran rectángulo por uno de sus lados: la intersección y la diferencia
 * con esa región son los dos lados del corte. Devuelve los trozos (polígonos) de cada lado, o `null`
 * si la línea no corta el polígono.
 */
export function cutPolygon(g: Geometry, line: Position[]): { sideA: Geometry[]; sideB: Geometry[] } | null {
  if ((g.type !== 'Polygon' && g.type !== 'MultiPolygon') || line.length < 2) return null;
  const r = new PlanarRestorer();
  r.addGeometry(g);
  r.addSequences([line]);
  const poly = r.toPlanar(g);
  const pts: Pair[] = line.map((p) => {
    const m = toMercator(p);
    return [m[0]!, m[1]!];
  });
  // Caja que contiene polígono y línea, muy ampliada
  let box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of [...poly.flat(2), ...pts]) box = [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x), Math.max(box[3], y)];
  const span = Math.max(box[2] - box[0], box[3] - box[1], 1);
  box = [box[0] - span * 2, box[1] - span * 2, box[2] + span * 2, box[3] + span * 2];
  // Prolongar los extremos hasta el borde de la caja
  const dir = (a: Pair, b: Pair): Pair => {
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
  };
  const start = exitBox(pts[0]!, dir(pts[1]!, pts[0]!), box);
  const end = exitBox(pts[pts.length - 1]!, dir(pts[pts.length - 2]!, pts[pts.length - 1]!), box);
  // Cerrar por el borde de la caja, en sentido antihorario, desde el final hasta el principio
  const [x0, y0, x1, y1] = box;
  const corners: Array<[number, Pair]> = [
    [x1 - x0, [x1, y0]],
    [x1 - x0 + (y1 - y0), [x1, y1]],
    [2 * (x1 - x0) + (y1 - y0), [x0, y1]],
    [2 * (x1 - x0) + 2 * (y1 - y0), [x0, y0]],
  ];
  const total = 2 * (x1 - x0) + 2 * (y1 - y0);
  const pe = perimeterPos(end, box);
  let ps = perimeterPos(start, box);
  if (ps <= pe) ps += total;
  const walk: Pair[] = [];
  for (const k of [0, 1]) {
    for (const [pos, c] of corners) {
      const p = pos + k * total;
      if (p > pe && p < ps) walk.push(c);
    }
  }
  const region: PcMultiPolygon = [[[start, ...pts, end, ...walk, start]]];
  const a = clipping.intersection(poly, region);
  const b = clipping.difference(poly, region);
  if (!a.length || !b.length) return null;
  const split = (mp: PcMultiPolygon) => mp.map((p) => r.fromPlanar([p])!).filter(Boolean);
  return { sideA: split(a), sideB: split(b) };
}
