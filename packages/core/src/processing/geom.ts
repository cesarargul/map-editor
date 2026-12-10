import type { Geometry, Position } from 'geojson';
import { clipping, type PcMultiPolygon } from '../edit/planar.js';
import type { Frame, XY } from './core.js';

/**
 * Geometría plana para los procesos: las geometrías se pasan a metros con un `Frame` y aquí se
 * calculan distancias, puntos más cercanos, solapes de líneas y los predicados espaciales de QGIS
 * (interseca, contiene, dentro de, igual, toca, solapa, cruza).
 */

export type Family = 'point' | 'line' | 'polygon';

export function familyOf(g: Geometry | null | undefined): Family | null {
  switch (g?.type) {
    case 'Point':
    case 'MultiPoint':
      return 'point';
    case 'LineString':
    case 'MultiLineString':
      return 'line';
    case 'Polygon':
    case 'MultiPolygon':
      return 'polygon';
    default:
      return null;
  }
}
export const DIM: Record<Family, number> = { point: 0, line: 1, polygon: 2 };

/** Partes de una geometría en lon/lat. */
export const pointsOf = (g: Geometry): Position[] => (g.type === 'Point' ? [g.coordinates] : g.type === 'MultiPoint' ? g.coordinates : g.type === 'GeometryCollection' ? g.geometries.flatMap(pointsOf) : []);
export const linesOf = (g: Geometry): Position[][] => (g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : g.type === 'GeometryCollection' ? g.geometries.flatMap(linesOf) : []);
export const polygonsOf = (g: Geometry): Position[][][] => (g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : g.type === 'GeometryCollection' ? g.geometries.flatMap(polygonsOf) : []);
/** Todos los vértices. */
export const positionsOf = (g: Geometry): Position[] => [...pointsOf(g), ...linesOf(g).flat(), ...polygonsOf(g).flat(2)];

export function pointsGeometry(points: Position[]): Geometry | null {
  if (!points.length) return null;
  return points.length === 1 ? { type: 'Point', coordinates: points[0]! } : { type: 'MultiPoint', coordinates: points };
}
export function linesGeometry(parts: Position[][]): Geometry | null {
  const ok = parts.filter((p) => p.length >= 2);
  if (!ok.length) return null;
  return ok.length === 1 ? { type: 'LineString', coordinates: ok[0]! } : { type: 'MultiLineString', coordinates: ok };
}
export function polygonsGeometry(polys: Position[][][]): Geometry | null {
  const ok = polys.filter((p) => p[0] && p[0].length >= 4);
  if (!ok.length) return null;
  return ok.length === 1 ? { type: 'Polygon', coordinates: ok[0]! } : { type: 'MultiPolygon', coordinates: ok };
}

/** Partes sueltas de una geometría múltiple. */
export function singleParts(g: Geometry): Geometry[] {
  if (g.type === 'MultiPolygon') return g.coordinates.map((c) => ({ type: 'Polygon', coordinates: c }));
  if (g.type === 'MultiLineString') return g.coordinates.map((c) => ({ type: 'LineString', coordinates: c }));
  if (g.type === 'MultiPoint') return g.coordinates.map((c) => ({ type: 'Point', coordinates: c }));
  if (g.type === 'GeometryCollection') return g.geometries.flatMap(singleParts);
  return [g];
}

// --- Forma plana ---------------------------------------------------------------------------------

/** Geometría en metros: puntos, líneas y polígonos (anillos cerrados). */
export interface Shape {
  pts: XY[];
  lines: XY[][];
  polys: XY[][][];
  box: [number, number, number, number];
}

export function shapeOf(g: Geometry, frame: Frame): Shape {
  const pts = pointsOf(g).map((p) => frame.fwd(p));
  const lines = linesOf(g).map((l) => l.map((p) => frame.fwd(p)));
  const polys = polygonsOf(g).map((p) => p.map((r) => r.map((q) => frame.fwd(q))));
  const box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  const add = (p: XY) => {
    if (p[0] < box[0]) box[0] = p[0];
    if (p[1] < box[1]) box[1] = p[1];
    if (p[0] > box[2]) box[2] = p[0];
    if (p[1] > box[3]) box[3] = p[1];
  };
  pts.forEach(add);
  lines.forEach((l) => l.forEach(add));
  polys.forEach((p) => p.forEach((r) => r.forEach(add)));
  return { pts, lines, polys, box };
}

export const shapeFamily = (s: Shape): Family | null => (s.polys.length ? 'polygon' : s.lines.length ? 'line' : s.pts.length ? 'point' : null);

/** Tramos de la forma (líneas y bordes de polígonos). */
export function segmentsOf(s: Shape): Array<[XY, XY]> {
  const out: Array<[XY, XY]> = [];
  for (const l of s.lines) for (let i = 0; i + 1 < l.length; i++) out.push([l[i]!, l[i + 1]!]);
  for (const p of s.polys) for (const r of p) for (let i = 0; i + 1 < r.length; i++) out.push([r[i]!, r[i + 1]!]);
  return out;
}

export const EPS = 1e-6;

const boxesTouch = (a: Shape['box'], b: Shape['box'], d = 0) => a[0] - d <= b[2] && b[0] - d <= a[2] && a[1] - d <= b[3] && b[1] - d <= a[3];

// --- Primitivas ----------------------------------------------------------------------------------

export function closestOnSegment(p: XY, a: XY, b: XY): { q: XY; t: number; d: number } {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  let t = len2 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  const q: XY = [a[0] + dx * t, a[1] + dy * t];
  return { q, t, d: Math.hypot(p[0] - q[0], p[1] - q[1]) };
}

/** Punto en anillo (par/impar). */
export function inRing(p: XY, ring: XY[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]!;
    const [xj, yj] = ring[j]!;
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Dónde cae un punto respecto a unos polígonos: dentro, en el borde o fuera. */
export function locate(p: XY, polys: XY[][][], eps = EPS): 'in' | 'on' | 'out' {
  for (const poly of polys) {
    for (const r of poly) for (let i = 0; i + 1 < r.length; i++) if (closestOnSegment(p, r[i]!, r[i + 1]!).d <= eps) return 'on';
  }
  for (const poly of polys) {
    if (!poly[0] || !inRing(p, poly[0])) continue;
    if (!poly.slice(1).some((h) => inRing(p, h))) return 'in';
  }
  return 'out';
}

/** Intersección de dos tramos: puntos de cruce (uno, o los extremos del solape si son colineales). */
export function segmentIntersections(a: XY, b: XY, c: XY, d: XY, eps = EPS): XY[] {
  const rx = b[0] - a[0];
  const ry = b[1] - a[1];
  const sx = d[0] - c[0];
  const sy = d[1] - c[1];
  const den = rx * sy - ry * sx;
  const lr = Math.hypot(rx, ry);
  const ls = Math.hypot(sx, sy);
  if (Math.abs(den) <= 1e-12 * Math.max(1, lr * ls)) {
    // Paralelos: ¿colineales?
    if (closestOnSegment(c, a, b).d > eps && closestOnSegment(d, a, b).d > eps && closestOnSegment(a, c, d).d > eps && closestOnSegment(b, c, d).d > eps) return [];
    const out: XY[] = [];
    for (const p of [a, b]) if (closestOnSegment(p, c, d).d <= eps) out.push(p);
    for (const p of [c, d]) if (closestOnSegment(p, a, b).d <= eps) out.push(p);
    return dedupe(out, eps);
  }
  const t = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / den;
  const u = ((c[0] - a[0]) * ry - (c[1] - a[1]) * rx) / den;
  const tt = eps / Math.max(lr, 1e-12);
  const uu = eps / Math.max(ls, 1e-12);
  if (t < -tt || t > 1 + tt || u < -uu || u > 1 + uu) return [];
  return [[a[0] + rx * t, a[1] + ry * t]];
}

function dedupe(ps: XY[], eps: number): XY[] {
  const out: XY[] = [];
  for (const p of ps) if (!out.some((q) => Math.hypot(p[0] - q[0], p[1] - q[1]) <= eps)) out.push(p);
  return out;
}

/** Distancia entre dos tramos. */
export function segmentDistance(a: XY, b: XY, c: XY, d: XY): { d: number; p: XY; q: XY } {
  const x = segmentIntersections(a, b, c, d, 0);
  if (x.length) return { d: 0, p: x[0]!, q: x[0]! };
  let best = { d: Infinity, p: a, q: c };
  for (const [p, s0, s1, flip] of [
    [a, c, d, false],
    [b, c, d, false],
    [c, a, b, true],
    [d, a, b, true],
  ] as Array<[XY, XY, XY, boolean]>) {
    const r = closestOnSegment(p, s0, s1);
    if (r.d < best.d) best = flip ? { d: r.d, p: r.q, q: p } : { d: r.d, p, q: r.q };
  }
  return best;
}

// --- Distancia y puntos más cercanos -------------------------------------------------------------

/** Puntos más cercanos entre dos formas (`p` en A, `q` en B) y su distancia (0 si se tocan). */
export function nearestPoints(A: Shape, B: Shape): { d: number; p: XY; q: XY } {
  // Dentro de un polígono: distancia 0
  for (const v of [...A.pts, ...A.lines.map((l) => l[0]!), ...A.polys.map((p) => p[0]![0]!)]) if (B.polys.length && locate(v, B.polys, 0) !== 'out') return { d: 0, p: v, q: v };
  for (const v of [...B.pts, ...B.lines.map((l) => l[0]!), ...B.polys.map((p) => p[0]![0]!)]) if (A.polys.length && locate(v, A.polys, 0) !== 'out') return { d: 0, p: v, q: v };
  let best = { d: Infinity, p: [0, 0] as XY, q: [0, 0] as XY };
  const sa = segmentsOf(A);
  const sb = segmentsOf(B);
  for (const p of A.pts) {
    for (const q of B.pts) {
      const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
      if (d < best.d) best = { d, p, q };
    }
    for (const [c, e] of sb) {
      const r = closestOnSegment(p, c, e);
      if (r.d < best.d) best = { d: r.d, p, q: r.q };
    }
  }
  for (const q of B.pts) {
    for (const [c, e] of sa) {
      const r = closestOnSegment(q, c, e);
      if (r.d < best.d) best = { d: r.d, p: r.q, q };
    }
  }
  for (const [a, b] of sa) {
    for (const [c, e] of sb) {
      const r = segmentDistance(a, b, c, e);
      if (r.d < best.d) best = r;
      if (best.d === 0) return best;
    }
  }
  return best;
}

export const shapeDistance = (A: Shape, B: Shape): number => nearestPoints(A, B).d;

// --- Áreas y longitudes --------------------------------------------------------------------------

export function ringArea(r: XY[]): number {
  let s = 0;
  for (let i = 0; i + 1 < r.length; i++) s += r[i]![0] * r[i + 1]![1] - r[i + 1]![0] * r[i]![1];
  return s / 2;
}
export const polysArea = (polys: XY[][][]): number => polys.reduce((s, p) => s + p.reduce((t, r, k) => t + (k ? -1 : 1) * Math.abs(ringArea(r)), 0), 0);
export const pathLength = (l: XY[]): number => l.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - l[i]![0], p[1] - l[i]![1]), 0);
export const polysPerimeter = (polys: XY[][][]): number => polys.reduce((s, p) => s + p.reduce((t, r) => t + pathLength(r), 0), 0);

/** Operación booleana segura (polygon-clipping puede fallar con geometrías degeneradas). */
export function boolOp(op: 'union' | 'intersection' | 'difference' | 'xor', a: XY[][][], ...b: XY[][][][]): XY[][][] {
  if (!a.length && op !== 'union') return [];
  try {
    return clipping[op](a as PcMultiPolygon, ...(b as PcMultiPolygon[])) as XY[][][];
  } catch {
    return op === 'intersection' ? [] : a;
  }
}

/** Longitud de una línea dentro, en el borde y fuera de unos polígonos. */
export function lineVsPolygons(line: XY[], polys: XY[][][]): { inside: number; boundary: number; outside: number } {
  const res = { inside: 0, boundary: 0, outside: 0 };
  const edges = polys.flatMap((p) => p.flatMap((r) => r.slice(1).map((b, i) => [r[i]!, b] as [XY, XY])));
  for (let i = 0; i + 1 < line.length; i++) {
    const a = line[i]!;
    const b = line[i + 1]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (!len) continue;
    const ts = [0, 1];
    for (const [c, d] of edges) for (const x of segmentIntersections(a, b, c, d)) ts.push(((x[0] - a[0]) * (b[0] - a[0]) + (x[1] - a[1]) * (b[1] - a[1])) / (len * len));
    ts.sort((x, y) => x - y);
    for (let k = 0; k + 1 < ts.length; k++) {
      const t0 = Math.max(0, ts[k]!);
      const t1 = Math.min(1, ts[k + 1]!);
      if (t1 - t0 <= 1e-12) continue;
      const tm = (t0 + t1) / 2;
      const where = locate([a[0] + (b[0] - a[0]) * tm, a[1] + (b[1] - a[1]) * tm], polys);
      res[where === 'in' ? 'inside' : where === 'on' ? 'boundary' : 'outside'] += (t1 - t0) * len;
    }
  }
  return res;
}

/**
 * Intervalos (0–1) de un tramo a→b que coinciden con alguno de los tramos dados (solape colineal),
 * fundidos y ordenados.
 */
export function overlapIntervals(a: XY, b: XY, segs: Array<[XY, XY]>, eps = EPS): Array<[number, number]> {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  if (!len2) return [];
  const raw: Array<[number, number]> = [];
  for (const [c, d] of segs) {
    if (closestOnSegment(c, a, b).d > eps && closestOnSegment(d, a, b).d > eps && closestOnSegment(a, c, d).d > eps && closestOnSegment(b, c, d).d > eps) continue;
    // Colineal: los dos extremos del otro tramo sobre la recta a→b
    const lineDist = (p: XY) => Math.abs((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / Math.sqrt(len2);
    if (lineDist(c) > eps || lineDist(d) > eps) continue;
    const tc = ((c[0] - a[0]) * dx + (c[1] - a[1]) * dy) / len2;
    const td = ((d[0] - a[0]) * dx + (d[1] - a[1]) * dy) / len2;
    const t0 = Math.max(0, Math.min(tc, td));
    const t1 = Math.min(1, Math.max(tc, td));
    if (t1 - t0 > 1e-9) raw.push([t0, t1]);
  }
  raw.sort((x, y) => x[0] - y[0]);
  const out: Array<[number, number]> = [];
  for (const iv of raw) {
    const last = out[out.length - 1];
    if (last && iv[0] <= last[1] + 1e-9) last[1] = Math.max(last[1], iv[1]);
    else out.push([...iv]);
  }
  return out;
}

/** Longitud de una línea que coincide con otras líneas. */
export function overlapLength(line: XY[], segs: Array<[XY, XY]>): number {
  let s = 0;
  for (let i = 0; i + 1 < line.length; i++) {
    const a = line[i]!;
    const b = line[i + 1]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    for (const [t0, t1] of overlapIntervals(a, b, segs)) s += (t1 - t0) * len;
  }
  return s;
}

// --- Predicados espaciales -----------------------------------------------------------------------

export type Predicate = 'intersects' | 'contains' | 'equals' | 'touches' | 'overlaps' | 'within' | 'crosses' | 'disjoint';
export const PREDICATES: readonly Predicate[] = ['intersects', 'contains', 'equals', 'touches', 'overlaps', 'within', 'crosses', 'disjoint'];

const onAnySegment = (p: XY, segs: Array<[XY, XY]>, eps = EPS) => segs.some(([a, b]) => closestOnSegment(p, a, b).d <= eps);
const samePt = (p: XY, q: XY, eps = EPS) => Math.hypot(p[0] - q[0], p[1] - q[1]) <= eps;

/** ¿Cubre la forma el punto (dentro o en el borde)? */
function covers(s: Shape, p: XY): boolean {
  if (s.pts.some((q) => samePt(p, q))) return true;
  if (s.lines.some((l) => onAnySegment(p, l.slice(1).map((b, i) => [l[i]!, b] as [XY, XY])))) return true;
  return s.polys.length > 0 && locate(p, s.polys) !== 'out';
}

/** Extremos (borde) de las líneas abiertas. */
const lineEnds = (s: Shape): XY[] => s.lines.flatMap((l) => (l.length >= 2 && !samePt(l[0]!, l[l.length - 1]!) ? [l[0]!, l[l.length - 1]!] : []));
const lineSegs = (s: Shape): Array<[XY, XY]> => s.lines.flatMap((l) => l.slice(1).map((b, i) => [l[i]!, b] as [XY, XY]));
const ringSegs = (s: Shape): Array<[XY, XY]> => s.polys.flatMap((p) => p.flatMap((r) => r.slice(1).map((b, i) => [r[i]!, b] as [XY, XY])));

export function intersects(A: Shape, B: Shape): boolean {
  if (!boxesTouch(A.box, B.box, EPS)) return false;
  for (const p of A.pts) if (covers(B, p)) return true;
  for (const p of B.pts) if (covers(A, p)) return true;
  const sa = segmentsOf(A);
  const sb = segmentsOf(B);
  for (const [a, b] of sa) {
    const minX = Math.min(a[0], b[0]) - EPS;
    const maxX = Math.max(a[0], b[0]) + EPS;
    const minY = Math.min(a[1], b[1]) - EPS;
    const maxY = Math.max(a[1], b[1]) + EPS;
    for (const [c, d] of sb) {
      if (Math.max(c[0], d[0]) < minX || Math.min(c[0], d[0]) > maxX || Math.max(c[1], d[1]) < minY || Math.min(c[1], d[1]) > maxY) continue;
      if (segmentIntersections(a, b, c, d).length) return true;
    }
  }
  // Una forma entera dentro de un polígono de la otra
  if (B.polys.length) for (const v of [...A.lines.map((l) => l[0]!), ...A.polys.map((p) => p[0]![0]!)]) if (locate(v, B.polys) !== 'out') return true;
  if (A.polys.length) for (const v of [...B.lines.map((l) => l[0]!), ...B.polys.map((p) => p[0]![0]!)]) if (locate(v, A.polys) !== 'out') return true;
  return false;
}

/** ¿Está A dentro de B (sin salirse y con algo en su interior)? */
export function within(A: Shape, B: Shape): boolean {
  const fa = shapeFamily(A);
  const fb = shapeFamily(B);
  if (!fa || !fb || DIM[fa] > DIM[fb] || !boxesTouch(A.box, B.box, EPS)) return false;
  if (fb === 'polygon') {
    if (fa === 'point') return A.pts.every((p) => locate(p, B.polys) !== 'out') && A.pts.some((p) => locate(p, B.polys) === 'in');
    if (fa === 'line') {
      let inside = 0;
      for (const l of A.lines) {
        const r = lineVsPolygons(l, B.polys);
        if (r.outside > EPS) return false;
        inside += r.inside;
      }
      return inside > EPS;
    }
    const outside = polysArea(boolOp('difference', A.polys, B.polys));
    return outside <= Math.max(EPS, 1e-9 * polysArea(A.polys)) && polysArea(A.polys) > 0;
  }
  if (fb === 'line') {
    const segs = lineSegs(B);
    const ends = lineEnds(B);
    if (fa === 'point') return A.pts.every((p) => onAnySegment(p, segs)) && A.pts.some((p) => !ends.some((e) => samePt(p, e)));
    // Línea dentro de línea: todo su recorrido sobre B
    return A.lines.every((l) => Math.abs(overlapLength(l, segs) - pathLength(l)) <= 1e-6 * Math.max(1, pathLength(l)));
  }
  return A.pts.every((p) => B.pts.some((q) => samePt(p, q)));
}

/** ¿Se cortan los interiores? */
function interiorsMeet(A: Shape, B: Shape): boolean {
  const fa = shapeFamily(A)!;
  const fb = shapeFamily(B)!;
  if (fa === 'polygon' && fb === 'polygon') return polysArea(boolOp('intersection', A.polys, B.polys)) > EPS;
  if (fa === 'polygon' || fb === 'polygon') {
    const [P, O] = fa === 'polygon' ? [A, B] : [B, A];
    if (shapeFamily(O) === 'point') return O.pts.some((p) => locate(p, P.polys) === 'in');
    return O.lines.some((l) => lineVsPolygons(l, P.polys).inside > EPS);
  }
  if (fa === 'line' && fb === 'line') {
    const endsA = lineEnds(A);
    const endsB = lineEnds(B);
    const sa = lineSegs(A);
    const sb = lineSegs(B);
    if (A.lines.some((l) => overlapLength(l, sb) > EPS)) return true;
    for (const [a, b] of sa) for (const [c, d] of sb) for (const x of segmentIntersections(a, b, c, d)) if (!endsA.some((e) => samePt(e, x)) && !endsB.some((e) => samePt(e, x))) return true;
    return false;
  }
  if (fa === 'point' && fb === 'point') return A.pts.some((p) => B.pts.some((q) => samePt(p, q)));
  const [L, P] = fa === 'line' ? [A, B] : [B, A];
  const ends = lineEnds(L);
  return P.pts.some((p) => onAnySegment(p, lineSegs(L)) && !ends.some((e) => samePt(e, p)));
}

export function touches(A: Shape, B: Shape): boolean {
  const fa = shapeFamily(A);
  const fb = shapeFamily(B);
  if (!fa || !fb || (fa === 'point' && fb === 'point')) return false;
  return intersects(A, B) && !interiorsMeet(A, B);
}

export function overlaps(A: Shape, B: Shape): boolean {
  const fa = shapeFamily(A);
  const fb = shapeFamily(B);
  if (!fa || fa !== fb || !intersects(A, B)) return false;
  if (fa === 'line' && !A.lines.some((l) => overlapLength(l, lineSegs(B)) > EPS)) return false;
  if (!interiorsMeet(A, B)) return false;
  return !within(A, B) && !within(B, A);
}

export function crosses(A: Shape, B: Shape): boolean {
  const fa = shapeFamily(A);
  const fb = shapeFamily(B);
  if (!fa || !fb || !intersects(A, B)) return false;
  if (fa === 'line' && fb === 'line') return interiorsMeet(A, B) && !A.lines.some((l) => overlapLength(l, lineSegs(B)) > EPS);
  if (DIM[fa] < DIM[fb]) {
    if (fa === 'point') {
      const inside = A.pts.filter((p) => (fb === 'polygon' ? locate(p, B.polys) === 'in' : onAnySegment(p, lineSegs(B))));
      return inside.length > 0 && inside.length < A.pts.length;
    }
    // Línea y polígono: una parte dentro y otra fuera
    let inside = 0;
    let outside = 0;
    for (const l of A.lines) {
      const r = lineVsPolygons(l, B.polys);
      inside += r.inside;
      outside += r.outside;
    }
    return inside > EPS && outside > EPS;
  }
  if (DIM[fa] > DIM[fb]) return crosses(B, A);
  return false;
}

export function equals(A: Shape, B: Shape): boolean {
  const fa = shapeFamily(A);
  if (!fa || fa !== shapeFamily(B)) return false;
  if (fa === 'polygon') return polysArea(boolOp('xor', A.polys, B.polys)) <= Math.max(EPS, 1e-9 * polysArea(A.polys));
  return within(A, B) && within(B, A);
}

export function testPredicate(pred: Predicate, A: Shape, B: Shape): boolean {
  switch (pred) {
    case 'intersects':
      return intersects(A, B);
    case 'disjoint':
      return !intersects(A, B);
    case 'within':
      return within(A, B);
    case 'contains':
      return within(B, A);
    case 'equals':
      return equals(A, B);
    case 'touches':
      return touches(A, B);
    case 'overlaps':
      return overlaps(A, B);
    case 'crosses':
      return crosses(A, B);
  }
}

/** ¿Cumple A alguno de los predicados con B? */
export const anyPredicate = (preds: readonly Predicate[], A: Shape, B: Shape): boolean => preds.some((p) => testPredicate(p, A, B));

/** Área (m²) o longitud (m) de la parte común, para «mayor solape». */
export function overlapMeasure(A: Shape, B: Shape): number {
  const fa = shapeFamily(A);
  const fb = shapeFamily(B);
  if (fa === 'polygon' && fb === 'polygon') return polysArea(boolOp('intersection', A.polys, B.polys));
  if (fa === 'line' && fb === 'polygon') return A.lines.reduce((s, l) => s + lineVsPolygons(l, B.polys).inside, 0);
  if (fa === 'polygon' && fb === 'line') return B.lines.reduce((s, l) => s + lineVsPolygons(l, A.polys).inside, 0);
  if (fa === 'line' && fb === 'line') return A.lines.reduce((s, l) => s + overlapLength(l, lineSegs(B)), 0);
  return intersects(A, B) ? 1 : 0;
}

export { ringSegs, lineSegs };
