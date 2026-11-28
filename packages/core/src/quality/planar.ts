import type { Position } from 'geojson';

/**
 * Geometría plana en metros para las comprobaciones de calidad: proyección local
 * equirectangular centrada en la entidad (error despreciable a escala de una entidad).
 */
const R = 6371008.8;
const DEG = Math.PI / 180;

export interface LocalFrame {
  lon0: number;
  lat0: number;
  kx: number;
  ky: number;
}

export function localFrame(origin: Position): LocalFrame {
  const lat0 = origin[1]!;
  return { lon0: origin[0]!, lat0, kx: R * DEG * Math.cos(lat0 * DEG), ky: R * DEG };
}

export function toLocal(f: LocalFrame, c: Position): [number, number] {
  return [(c[0]! - f.lon0) * f.kx, (c[1]! - f.lat0) * f.ky];
}

export function fromLocal(f: LocalFrame, x: number, y: number): Position {
  return [f.lon0 + x / f.kx, f.lat0 + y / f.ky];
}

/** Distancia en planta (m) entre dos posiciones geográficas cercanas. */
export function planDistance(f: LocalFrame, a: Position, b: Position): number {
  return Math.hypot((a[0]! - b[0]!) * f.kx, (a[1]! - b[1]!) * f.ky);
}

/** Las dos posiciones tienen Z distinta (más que la tolerancia). Si a alguna le falta, no se compara. */
export function zDiffers(a: Position, b: Position, zTol: number): boolean {
  const za = a[2];
  const zb = b[2];
  if (za === undefined || zb === undefined || !Number.isFinite(za) || !Number.isFinite(zb)) return false;
  return Math.abs(za - zb) > zTol;
}

export interface Seg {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  /** Anillo o parte a la que pertenece. */
  ring: number;
  /** Posición dentro del anillo o parte. */
  idx: number;
  /** Número de segmentos de su anillo o parte (para saber si dos son contiguos). */
  count: number;
  /** El anillo o parte es cerrado (el último segmento es contiguo al primero). */
  closed: boolean;
}

export interface SegHit {
  /** `cross`: se cortan por dentro; `touch`: se tocan en un extremo; `overlap`: tramo común. */
  kind: 'cross' | 'touch' | 'overlap';
  x: number;
  y: number;
}

const cross = (ax: number, ay: number, bx: number, by: number) => ax * by - ay * bx;

/** Intersección de dos segmentos en el plano local, con tolerancia `tol` (m). */
export function intersectSegments(s: Seg, t: Seg, tol: number): SegHit | null {
  const rx = s.bx - s.ax;
  const ry = s.by - s.ay;
  const qx = t.bx - t.ax;
  const qy = t.by - t.ay;
  const lr = Math.hypot(rx, ry);
  const lq = Math.hypot(qx, qy);
  if (lr === 0 || lq === 0) return null;
  const denom = cross(rx, ry, qx, qy);
  const wx = t.ax - s.ax;
  const wy = t.ay - s.ay;
  if (Math.abs(denom) <= 1e-12 * lr * lq) {
    // Paralelos: ¿alineados?
    if (Math.abs(cross(wx, wy, rx, ry)) / lr > tol) return null;
    const r2 = lr * lr;
    const t0 = (wx * rx + wy * ry) / r2;
    const t1 = ((t.bx - s.ax) * rx + (t.by - s.ay) * ry) / r2;
    const lo = Math.max(0, Math.min(t0, t1));
    const hi = Math.min(1, Math.max(t0, t1));
    const len = (hi - lo) * lr;
    if (len < -tol) return null;
    const m = len > tol ? (lo + hi) / 2 : Math.max(0, Math.min(1, lo));
    return { kind: len > tol ? 'overlap' : 'touch', x: s.ax + rx * m, y: s.ay + ry * m };
  }
  const u = cross(wx, wy, qx, qy) / denom; // parámetro en s
  const v = cross(wx, wy, rx, ry) / denom; // parámetro en t
  const es = tol / lr;
  const et = tol / lq;
  if (u < -es || u > 1 + es || v < -et || v > 1 + et) return null;
  const cu = Math.max(0, Math.min(1, u));
  const atEnd = u <= es || u >= 1 - es || v <= et || v >= 1 - et;
  return { kind: atEnd ? 'touch' : 'cross', x: s.ax + rx * cu, y: s.ay + ry * cu };
}

/** Dos segmentos del mismo anillo o parte son contiguos (comparten vértice por construcción). */
export function adjacent(s: Seg, t: Seg): boolean {
  if (s.ring !== t.ring) return false;
  const d = Math.abs(s.idx - t.idx);
  return d <= 1 || (s.closed && d === s.count - 1);
}

/**
 * Recorre los pares de segmentos cuyas cajas se solapan (barrido en X). `visit` devuelve `false`
 * para parar.
 */
export function sweepPairs(segs: Seg[], tol: number, visit: (a: Seg, b: Seg) => boolean | void): void {
  const items = segs.map((s) => ({
    s,
    minX: Math.min(s.ax, s.bx) - tol,
    maxX: Math.max(s.ax, s.bx) + tol,
    minY: Math.min(s.ay, s.by) - tol,
    maxY: Math.max(s.ay, s.by) + tol,
  }));
  items.sort((a, b) => a.minX - b.minX);
  let active: typeof items = [];
  for (const it of items) {
    active = active.filter((a) => a.maxX >= it.minX);
    for (const a of active) {
      if (a.maxY < it.minY || a.minY > it.maxY) continue;
      if (visit(a.s, it.s) === false) return;
    }
    active.push(it);
  }
}

/** Ángulo (grados) en el vértice b entre los tramos b→a y b→c. */
export function vertexAngle(a: [number, number], b: [number, number], c: [number, number]): number {
  const ux = a[0] - b[0];
  const uy = a[1] - b[1];
  const vx = c[0] - b[0];
  const vy = c[1] - b[1];
  const lu = Math.hypot(ux, uy);
  const lv = Math.hypot(vx, vy);
  if (!lu || !lv) return 180;
  const cos = Math.max(-1, Math.min(1, (ux * vx + uy * vy) / (lu * lv)));
  return Math.acos(cos) / DEG;
}

/** Área con signo (m²) de un anillo ya en el plano local (positiva = antihoraria). */
export function localArea(pts: Array<[number, number]>): number {
  let s = 0;
  for (let i = 0, n = pts.length; i < n; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % n]!;
    s += a[0] * b[1] - b[0] * a[1];
  }
  return s / 2;
}
