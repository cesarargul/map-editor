import type { Geometry, Position } from 'geojson';
import RBush from 'rbush';
import { unionAll } from '../edit/buffer.js';
import { clipping, PlanarRestorer, type Pair, type PcMultiPolygon } from '../edit/planar.js';
import { bbox, fromMercator, geometryFamily, pointInRing, toMercator } from '../geom/coords.js';
import type { FieldDef } from '../types.js';
import { combined, copyFields, eachTicked, type Frame, frameFor, freeName, numeric, pickFields, type ProcessContext, type ProcessFeature, type ProcessLayer, type ProcessOutput, Ticker, type XY } from './core.js';
import { boolOp, closestOnSegment, EPS, familyOf, linesGeometry, linesOf, overlapIntervals, pathLength, pointsGeometry, pointsOf, polysArea, polysPerimeter, positionsOf, shapeOf, singleParts } from './geom.js';

/**
 * Geoprocesos sobre capas enteras (como el menú «Vectorial › Herramientas de geoproceso» de QGIS):
 * zona de influencia, cortar, diferencia, intersección, unión, diferencia simétrica, disolver,
 * envolvente convexa y eliminar polígonos seleccionados.
 *
 * Son funciones puras sobre entidades GeoJSON (lon/lat). Las operaciones entre polígonos se hacen
 * en Web Mercator (plano) y los vértices originales se recuperan exactamente, con su Z; las
 * distancias, en un sistema local en metros. Trabajan por entidades y ceden el hilo cada pocos
 * milisegundos para informar del progreso y poder cancelarse.
 */

export { combineFields, ProcessCancelled } from './core.js';
export type { ProcessContext, ProcessFeature, ProcessLayer, ProcessOutput } from './core.js';
export { singleParts } from './geom.js';

// --- Geometría plana -----------------------------------------------------------------------------

const isPolygon = (g: Geometry) => g.type === 'Polygon' || g.type === 'MultiPolygon';

/** Punto (plano) dentro de un multipolígono plano: dentro del exterior de alguna parte y fuera de sus huecos. */
function insidePlanar(pt: Pair, mp: PcMultiPolygon): boolean {
  for (const poly of mp) {
    if (!poly[0] || !pointInRing(pt, poly[0])) continue;
    if (!poly.slice(1).some((h) => pointInRing(pt, h))) return true;
  }
  return false;
}

interface Edge {
  ax: number;
  ay: number;
  bx: number;
  by: number;
}
const edgesOf = (mp: PcMultiPolygon): Edge[] => mp.flatMap((poly) => poly.flatMap((r) => r.slice(1).map((b, i) => ({ ax: r[i]![0], ay: r[i]![1], bx: b[0], by: b[1] }))));

/** Parámetro `t` (0–1) del tramo p→q donde corta al borde, o `null`. */
function crossing(px: number, py: number, qx: number, qy: number, e: Edge): number | null {
  const rx = qx - px;
  const ry = qy - py;
  const sx = e.bx - e.ax;
  const sy = e.by - e.ay;
  const den = rx * sy - ry * sx;
  if (Math.abs(den) < 1e-12) return null;
  const t = ((e.ax - px) * sy - (e.ay - py) * sx) / den;
  const u = ((e.ax - px) * ry - (e.ay - py) * rx) / den;
  return t > 1e-12 && t < 1 - 1e-12 && u >= -1e-12 && u <= 1 + 1e-12 ? t : null;
}

/** Punto a una fracción `t` del tramo a→b (lon/lat), con la Z interpolada. */
function along(a: Position, b: Position, ma: Position, mb: Position, t: number): Position {
  if (t <= 0) return [...a];
  if (t >= 1) return [...b];
  const p = fromMercator([ma[0]! + (mb[0]! - ma[0]!) * t, ma[1]! + (mb[1]! - ma[1]!) * t]);
  return a[2] !== undefined && b[2] !== undefined ? [p[0]!, p[1]!, a[2] + (b[2] - a[2]) * t] : p;
}

/** Partes de una línea dentro (o fuera) de un multipolígono plano. Los cortes caen exactamente en el borde. */
export function clipLineToPolygon(line: Position[], mp: PcMultiPolygon, keepInside: boolean): Position[][] {
  const edges = edgesOf(mp);
  const out: Position[][] = [];
  let current: Position[] | null = null;
  const m = line.map(toMercator);
  for (let i = 0; i + 1 < line.length; i++) {
    const [ma, mb] = [m[i]!, m[i + 1]!];
    const minX = Math.min(ma[0]!, mb[0]!);
    const maxX = Math.max(ma[0]!, mb[0]!);
    const minY = Math.min(ma[1]!, mb[1]!);
    const maxY = Math.max(ma[1]!, mb[1]!);
    const ts = [0, 1];
    for (const e of edges) {
      if (Math.max(e.ax, e.bx) < minX || Math.min(e.ax, e.bx) > maxX || Math.max(e.ay, e.by) < minY || Math.min(e.ay, e.by) > maxY) continue;
      const t = crossing(ma[0]!, ma[1]!, mb[0]!, mb[1]!, e);
      if (t !== null) ts.push(t);
    }
    ts.sort((x, y) => x - y);
    for (let k = 0; k + 1 < ts.length; k++) {
      const t0 = ts[k]!;
      const t1 = ts[k + 1]!;
      if (t1 - t0 < 1e-12) continue;
      const tm = (t0 + t1) / 2;
      const mid: Pair = [ma[0]! + (mb[0]! - ma[0]!) * tm, ma[1]! + (mb[1]! - ma[1]!) * tm];
      if (insidePlanar(mid, mp) !== keepInside) {
        current = null;
        continue;
      }
      const p0 = along(line[i]!, line[i + 1]!, ma, mb, t0);
      const p1 = along(line[i]!, line[i + 1]!, ma, mb, t1);
      if (!current) {
        current = [p0];
        out.push(current);
      }
      current.push(p1);
    }
  }
  return out.filter((p) => p.length >= 2);
}

/** Índice espacial (por caja en lon/lat) de las entidades de una capa. */
export class Index {
  private readonly tree = new RBush<{ minX: number; minY: number; maxX: number; maxY: number; i: number }>();
  constructor(features: Array<{ geometry: Geometry }>) {
    this.tree.load(
      features.flatMap((f, i) => {
        const b = bbox(f.geometry);
        return b ? [{ minX: b[0], minY: b[1], maxX: b[2], maxY: b[3], i }] : [];
      }),
    );
  }
  /** Entidades cuya caja toca la de `g` (ampliada `pad` grados). */
  near(g: Geometry, pad = 1e-9): number[] {
    const b = bbox(g);
    if (!b) return [];
    return this.box(b[0] - pad, b[1] - pad, b[2] + pad, b[3] + pad);
  }
  box(minX: number, minY: number, maxX: number, maxY: number): number[] {
    return this.tree
      .search({ minX, minY, maxX, maxY })
      .map((x) => x.i)
      .sort((a, c) => a - c);
  }
}

/** Geometrías planas en caché y recuperación de los vértices originales (con Z). */
export class Planar {
  readonly restorer = new PlanarRestorer();
  private readonly cache = new Map<Geometry, PcMultiPolygon>();
  constructor(...layers: Array<Array<{ geometry: Geometry }>>) {
    for (const l of layers) for (const f of l) this.restorer.addGeometry(f.geometry);
  }
  of(g: Geometry): PcMultiPolygon {
    let p = this.cache.get(g);
    if (!p) this.cache.set(g, (p = this.restorer.toPlanar(g)));
    return p;
  }
  union(gs: Geometry[]): PcMultiPolygon {
    if (!gs.length) return [];
    if (gs.length === 1) return this.of(gs[0]!);
    return unionAll(gs.map((g) => this.of(g)));
  }
  back(mp: PcMultiPolygon): Geometry | null {
    return this.restorer.fromPlanar(dropSlivers(mp));
  }
}

/** Quita anillos degenerados (menos de 4 vértices o sin área) que pueden salir de cortes casi tangentes. */
function dropSlivers(mp: PcMultiPolygon): PcMultiPolygon {
  const area = (r: Pair[]) => Math.abs(r.reduce((s, p, i) => (i ? s + r[i - 1]![0] * p[1] - p[0] * r[i - 1]![1] : s), 0) / 2);
  return mp.filter((poly) => poly[0] && poly[0].length >= 4 && area(poly[0]) > 1e-6).map((poly) => poly.filter((r, i) => i === 0 || (r.length >= 4 && area(r) > 1e-6)));
}

/** Parte de una geometría dentro (o fuera) de una máscara poligonal plana, conservando su tipo. */
function maskGeometry(g: Geometry, mask: PcMultiPolygon, keepInside: boolean, planar: Planar): Geometry | null {
  if (!mask.length) return keepInside ? null : g;
  if (isPolygon(g)) {
    try {
      return planar.back(keepInside ? clipping.intersection(planar.of(g), mask) : clipping.difference(planar.of(g), mask));
    } catch {
      return keepInside ? null : g;
    }
  }
  if (g.type === 'LineString' || g.type === 'MultiLineString') return linesGeometry(linesOf(g).flatMap((l) => clipLineToPolygon(l, mask, keepInside)));
  if (g.type === 'Point' || g.type === 'MultiPoint') {
    return pointsGeometry(
      pointsOf(g).filter((p) => {
        const m = toMercator(p);
        return insidePlanar([m[0]!, m[1]!], mask) === keepInside;
      }),
    );
  }
  return null;
}

// --- Superposición con capas de puntos o líneas --------------------------------------------------

/** Tramos (en metros) de las líneas de una geometría y de los bordes de sus polígonos. */
function segsOf(g: Geometry, frame: Frame): Array<[XY, XY]> {
  const s = shapeOf(g, frame);
  return [...s.lines, ...s.polys.flat()].flatMap((l) => l.slice(1).map((b, i) => [l[i]!, b] as [XY, XY]));
}

/** Partes de una línea que coinciden (o no) con otros tramos, cortadas exactamente y con la Z interpolada. */
function lineOverlapParts(line: Position[], segs: Array<[XY, XY]>, keepOverlap: boolean, frame: Frame): Position[][] {
  const out: Position[][] = [];
  let current: Position[] | null = null;
  const xy = line.map((p) => frame.fwd(p));
  const at = (i: number, t: number): Position => {
    if (t <= 0) return [...line[i]!];
    if (t >= 1) return [...line[i + 1]!];
    const a = xy[i]!;
    const b = xy[i + 1]!;
    const za = line[i]![2];
    const zb = line[i + 1]![2];
    return frame.invZ(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, za !== undefined && zb !== undefined ? za + (zb - za) * t : undefined);
  };
  for (let i = 0; i + 1 < line.length; i++) {
    const ivs = overlapIntervals(xy[i]!, xy[i + 1]!, segs);
    const pieces: Array<[number, number]> = [];
    if (keepOverlap) pieces.push(...ivs);
    else {
      let t = 0;
      for (const [a, b] of ivs) {
        if (a > t) pieces.push([t, a]);
        t = Math.max(t, b);
      }
      if (t < 1) pieces.push([t, 1]);
    }
    let cursor = current ? 0 : -1;
    for (const [t0, t1] of pieces) {
      if (t1 - t0 < 1e-12) continue;
      if (!current || t0 > cursor + 1e-12) {
        current = [at(i, t0)];
        out.push(current);
      }
      current.push(at(i, t1));
      cursor = t1;
    }
    if (cursor < 1 - 1e-12) current = null;
  }
  return out.filter((p) => p.length >= 2);
}

const onSegs = (p: Position, segs: Array<[XY, XY]>, frame: Frame) => {
  const q = frame.fwd(p);
  return segs.some(([a, b]) => closestOnSegment(q, a, b).d <= EPS);
};
const samePlace = (p: Position, q: Position, frame: Frame) => {
  const a = frame.fwd(p);
  const b = frame.fwd(q);
  return Math.hypot(a[0] - b[0], a[1] - b[1]) <= EPS;
};

/**
 * Parte común de `g` con una geometría de cualquier tipo. El resultado es del tipo de menor
 * dimensión: polígono ∩ línea = líneas, línea ∩ línea = tramos comunes, cualquier cosa ∩ punto = puntos.
 */
export function intersectGeometry(g: Geometry, o: Geometry, planar: Planar, frame: Frame): Geometry | null {
  const fa = familyOf(g);
  const fo = familyOf(o);
  if (!fa || !fo) return null;
  if (fo === 'polygon') return maskGeometry(g, planar.of(o), true, planar);
  if (fo === 'line') {
    if (fa === 'polygon') return linesGeometry(linesOf(o).flatMap((l) => clipLineToPolygon(l, planar.of(g), true)));
    const segs = segsOf(o, frame);
    if (fa === 'line') return linesGeometry(linesOf(g).flatMap((l) => lineOverlapParts(l, segs, true, frame)));
    return pointsGeometry(pointsOf(g).filter((p) => onSegs(p, segs, frame)));
  }
  const ops = pointsOf(o);
  if (fa === 'point') return pointsGeometry(pointsOf(g).filter((p) => ops.some((q) => samePlace(p, q, frame))));
  const segs = segsOf(g, frame);
  if (fa === 'line') return pointsGeometry(ops.filter((q) => onSegs(q, segs, frame)));
  return pointsGeometry(ops.filter((q) => maskGeometry({ type: 'Point', coordinates: q }, planar.of(g), true, planar) !== null || onSegs(q, segs, frame)));
}

/**
 * `g` menos unas geometrías de cualquier tipo. Solo se resta lo que tiene la misma dimensión o
 * más: a un polígono no le quitan nada las líneas ni los puntos (como en QGIS).
 */
export function differenceGeometry(g: Geometry, others: Geometry[], planar: Planar, frame: Frame): Geometry | null {
  const fa = familyOf(g);
  if (!fa) return null;
  let out: Geometry | null = g;
  const polys = others.filter((o) => familyOf(o) === 'polygon');
  if (polys.length) out = maskGeometry(out, planar.union(polys), false, planar);
  if (!out) return null;
  const lines = others.filter((o) => familyOf(o) === 'line');
  if (lines.length && fa !== 'polygon') {
    const segs = lines.flatMap((l) => segsOf(l, frame));
    out = fa === 'line' ? linesGeometry(linesOf(out).flatMap((l) => lineOverlapParts(l, segs, false, frame))) : pointsGeometry(pointsOf(out).filter((p) => !onSegs(p, segs, frame)));
    if (!out) return null;
  }
  const pts = others.filter((o) => familyOf(o) === 'point').flatMap(pointsOf);
  if (pts.length && fa === 'point') out = pointsGeometry(pointsOf(out).filter((p) => !pts.some((q) => samePlace(p, q, frame))));
  return out;
}

// --- Zona de influencia --------------------------------------------------------------------------

export type EndCapStyle = 'round' | 'flat' | 'square';
export type JoinStyle = 'round' | 'miter' | 'bevel';

export interface BufferOptions {
  /** Distancia en metros (negativa encoge los polígonos). */
  distance: number;
  /** Campo con la distancia de cada entidad (si no tiene valor, se usa `distance`). */
  distanceField?: string | null;
  /** Segmentos por cuarto de círculo (como QGIS; por defecto 8). */
  segments?: number;
  endCap?: EndCapStyle;
  join?: JoinStyle;
  /** Límite de inglete (múltiplo de la distancia) para uniones `miter`. */
  miterLimit?: number;
  dissolve?: boolean;
  /** Con `dissolve`, deja separadas las partes que no se tocan. */
  separate?: boolean;
}

function circleXY(c: XY, r: number, n: number): XY[][] {
  const ring: XY[] = [];
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n;
    ring.push([c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)]);
  }
  ring.push([...ring[0]!]);
  return [ring];
}

const square = (c: XY, r: number): XY[][] => [
  [
    [c[0] - r, c[1] - r],
    [c[0] + r, c[1] - r],
    [c[0] + r, c[1] + r],
    [c[0] - r, c[1] + r],
    [c[0] - r, c[1] - r],
  ],
];

/** Piezas cuya unión es el trazo de anchura 2r de una línea (o anillo cerrado) con los extremos y uniones elegidos. */
function strokePieces(path: XY[], r: number, cap: EndCapStyle, join: JoinStyle, miterLimit: number, quarter: number, closed: boolean): XY[][][] {
  const pts = path.filter((p, i) => i === 0 || Math.hypot(p[0] - path[i - 1]![0], p[1] - path[i - 1]![1]) > 1e-9);
  if (closed && pts.length > 1 && Math.hypot(pts[0]![0] - pts[pts.length - 1]![0], pts[0]![1] - pts[pts.length - 1]![1]) <= 1e-9) pts.pop();
  const n = 4 * quarter;
  if (pts.length === 1) return cap === 'round' ? [circleXY(pts[0]!, r, n)] : cap === 'square' ? [square(pts[0]!, r)] : [];
  const out: XY[][][] = [];
  const segCount = closed ? pts.length : pts.length - 1;
  const dir = (i: number): XY => {
    const a = pts[i % pts.length]!;
    const b = pts[(i + 1) % pts.length]!;
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
  };
  for (let i = 0; i < segCount; i++) {
    let a = pts[i]!;
    let b = pts[(i + 1) % pts.length]!;
    const [dx, dy] = dir(i);
    if (!closed && cap === 'square') {
      if (i === 0) a = [a[0] - dx * r, a[1] - dy * r];
      if (i === segCount - 1) b = [b[0] + dx * r, b[1] + dy * r];
    }
    const nx = -dy * r;
    const ny = dx * r;
    out.push([[[a[0] + nx, a[1] + ny], [b[0] + nx, b[1] + ny], [b[0] - nx, b[1] - ny], [a[0] - nx, a[1] - ny], [a[0] + nx, a[1] + ny]]]);
  }
  if (!closed && cap === 'round') out.push(circleXY(pts[0]!, r, n), circleXY(pts[pts.length - 1]!, r, n));
  const joints = closed ? pts.map((_, i) => i) : pts.slice(1, -1).map((_, i) => i + 1);
  for (const i of joints) {
    const v = pts[i]!;
    if (join === 'round') {
      out.push(circleXY(v, r, n));
      continue;
    }
    const d1 = dir((i - 1 + segCount) % segCount);
    const d2 = dir(i % segCount);
    const cross = d1[0] * d2[1] - d1[1] * d2[0];
    if (Math.abs(cross) < 1e-12) continue;
    // Lado exterior del giro: a la derecha si gira a la izquierda
    const s = cross > 0 ? -1 : 1;
    const n1: XY = [-d1[1] * s, d1[0] * s];
    const n2: XY = [-d2[1] * s, d2[0] * s];
    const c1: XY = [v[0] + n1[0] * r, v[1] + n1[1] * r];
    const c2: XY = [v[0] + n2[0] * r, v[1] + n2[1] * r];
    const bis: XY = [n1[0] + n2[0], n1[1] + n2[1]];
    const bl = Math.hypot(bis[0], bis[1]);
    const ratio = bl > 1e-12 ? 2 / bl : Infinity; // 1 / cos(θ/2)
    if (join === 'miter' && ratio <= miterLimit) {
      const m: XY = [v[0] + (bis[0] / bl) * r * ratio, v[1] + (bis[1] / bl) * r * ratio];
      out.push([[v, c1, m, c2, v]]);
    } else out.push([[v, c1, c2, v]]);
  }
  return out;
}

const unionXY = (pieces: XY[][][]): XY[][][] => (pieces.length ? (unionAll(pieces as unknown as PcMultiPolygon[]) as unknown as XY[][][]) : []);

/** Zona de influencia en metros de una geometría (multipolígono plano). */
export function bufferXY(g: Geometry, frame: Frame, distance: number, opts: { segments?: number; endCap?: EndCapStyle; join?: JoinStyle; miterLimit?: number } = {}): XY[][][] {
  const s = shapeOf(g, frame);
  const r = Math.abs(distance);
  const quarter = Math.max(1, Math.min(64, Math.round(opts.segments ?? 8)));
  const cap = opts.endCap ?? 'round';
  const join = opts.join ?? 'round';
  const limit = Math.max(1, opts.miterLimit ?? 2);
  if (!r) return s.polys.length ? s.polys : [];
  const pieces: XY[][][] = [];
  if (distance > 0) {
    for (const p of s.pts) {
      if (cap === 'round') pieces.push(circleXY(p, r, 4 * quarter));
      else if (cap === 'square') pieces.push(square(p, r));
    }
    for (const l of s.lines) pieces.push(...strokePieces(l, r, cap, join, limit, quarter, false));
  }
  if (s.polys.length) {
    const edges = unionXY(s.polys.flat().flatMap((ring) => strokePieces(ring, r, cap, join, limit, quarter, true)));
    if (distance > 0) pieces.push(...s.polys, ...edges);
    else return boolOp('difference', s.polys, edges);
  }
  return unionXY(pieces);
}

/** Multipolígono en metros → Polygon o MultiPolygon en lon/lat. */
export function xyToGeometry(mp: XY[][][], frame: Frame): Geometry | null {
  const polys = mp.filter((p) => p[0] && p[0].length >= 4 && Math.abs(polysArea([p])) > 1e-9).map((p) => p.map((r) => r.map(([x, y]) => frame.inv(x, y))));
  if (!polys.length) return null;
  return polys.length === 1 ? { type: 'Polygon', coordinates: polys[0]! } : { type: 'MultiPolygon', coordinates: polys };
}

/** Zona de influencia de cada entidad, o de todas fundidas (con los atributos de la primera, como QGIS). */
export async function bufferLayer(input: ProcessLayer, opts: BufferOptions, ctx: ProcessContext = {}): Promise<ProcessOutput> {
  const frame = frameFor(input.features.map((f) => f.geometry));
  const style = { segments: opts.segments ?? 8, endCap: opts.endCap ?? 'round', join: opts.join ?? 'round', miterLimit: opts.miterLimit ?? 2 } as const;
  const distOf = (f: ProcessFeature) => (opts.distanceField ? (numeric(f.properties[opts.distanceField]) ?? opts.distance) : opts.distance);
  const pieces: Array<{ f: ProcessFeature; mp: XY[][][] }> = [];
  await eachTicked(
    input.features,
    ctx,
    (f) => {
      const mp = bufferXY(f.geometry, frame, distOf(f), style);
      if (mp.length) pieces.push({ f, mp });
    },
    0,
    opts.dissolve ? 0.8 : 1,
  );
  const fields = copyFields(input.fields);
  const feature = (mp: XY[][][], props: Record<string, unknown>): ProcessFeature[] => {
    const g = xyToGeometry(mp, frame);
    return g ? [{ geometry: g, properties: { ...props } }] : [];
  };
  if (!opts.dissolve) return { fields, features: pieces.flatMap(({ f, mp }) => feature(mp, f.properties)) };
  ctx.onProgress?.(0.85);
  await new Promise((r) => setTimeout(r, 0));
  const all = unionXY(pieces.flatMap((p) => p.mp));
  const props = pieces[0]?.f.properties ?? {};
  const parts = opts.separate ? all.map((p) => [p]) : [all];
  return { fields, features: parts.flatMap((mp) => feature(mp, props)) };
}

// --- Cortar, diferencia, intersección ------------------------------------------------------------

/** Cortar (`keepInside`) o diferencia: la parte de cada entidad dentro (o fuera) de la superposición. */
export async function maskLayer(input: ProcessLayer, overlay: ProcessLayer, keepInside: boolean, ctx: ProcessContext = {}): Promise<ProcessOutput> {
  if (!keepInside) return differenceLayer(input, overlay, ctx);
  const masks = overlay.features.filter((f) => isPolygon(f.geometry));
  const index = new Index(masks);
  const planar = new Planar(input.features, masks);
  const out: ProcessFeature[] = [];
  await eachTicked(input.features, ctx, (f) => {
    const near = index.near(f.geometry).map((k) => masks[k]!.geometry);
    if (!near.length) return;
    const g = maskGeometry(f.geometry, planar.union(near), true, planar);
    if (g) out.push({ geometry: g, properties: { ...f.properties } });
  });
  return { fields: copyFields(input.fields), features: out };
}

/** Diferencia: la parte de cada entidad que no está en la superposición (de cualquier tipo). */
export async function differenceLayer(input: ProcessLayer, overlay: ProcessLayer, ctx: ProcessContext = {}): Promise<ProcessOutput> {
  const index = new Index(overlay.features);
  const planar = new Planar(input.features, overlay.features);
  const frame = frameFor([...input.features, ...overlay.features].map((f) => f.geometry));
  const out: ProcessFeature[] = [];
  await eachTicked(input.features, ctx, (f) => {
    const near = index.near(f.geometry).map((k) => overlay.features[k]!.geometry);
    const g = near.length ? differenceGeometry(f.geometry, near, planar, frame) : f.geometry;
    if (g) out.push({ geometry: g, properties: { ...f.properties } });
  });
  return { fields: copyFields(input.fields), features: out };
}

export interface IntersectionOptions {
  /** Campos de la entrada que se conservan (todos si está vacío). */
  inputFields?: string[];
  /** Campos de la superposición que se conservan (todos si está vacío). */
  overlayFields?: string[];
  /** Prefijo para los campos de la superposición. */
  prefix?: string;
}

/** Intersección: cada trozo común de una entidad de la entrada y otra de la superposición, con los atributos de las dos. */
export async function intersectLayers(input: ProcessLayer, overlay: ProcessLayer, opts: IntersectionOptions = {}, ctx: ProcessContext = {}): Promise<ProcessOutput> {
  const index = new Index(overlay.features);
  const planar = new Planar(input.features, overlay.features);
  const frame = frameFor([...input.features, ...overlay.features].map((f) => f.geometry));
  const { fields, props } = combined(pickFields(input.fields, opts.inputFields), pickFields(overlay.fields, opts.overlayFields), opts.prefix ?? '');
  const out: ProcessFeature[] = [];
  await eachTicked(input.features, ctx, (f) => {
    for (const k of index.near(f.geometry)) {
      const m = overlay.features[k]!;
      const g = intersectGeometry(f.geometry, m.geometry, planar, frame);
      if (g) out.push({ geometry: g, properties: props(f.properties, m.properties) });
    }
  });
  return { fields, features: out };
}

// --- Unión y diferencia simétrica ----------------------------------------------------------------

/** Trozos de un polígono partido por otros: cada trozo dentro o fuera de cada uno. */
function splitBy(mp: PcMultiPolygon, cutters: PcMultiPolygon[]): PcMultiPolygon[] {
  let pieces: PcMultiPolygon[] = [mp];
  for (const c of cutters) {
    const next: PcMultiPolygon[] = [];
    for (const p of pieces) {
      for (const op of ['intersection', 'difference'] as const) {
        const r = boolOp(op, p as XY[][][], c as XY[][][]) as PcMultiPolygon;
        if (r.length && polysArea(r as XY[][][]) > 1e-6) next.push(r);
      }
    }
    pieces = next;
  }
  return pieces;
}

/**
 * Unión de dos capas de polígonos: los trozos comunes con los atributos de los dos y lo que solo
 * está en una capa con los suyos. Sin superposición, une la capa consigo misma: los solapes se
 * parten y cada trozo sale una vez por cada polígono que lo cubre (como QGIS).
 */
export async function unionLayers(input: ProcessLayer, overlay: ProcessLayer | null, opts: { prefix?: string } = {}, ctx: ProcessContext = {}): Promise<ProcessOutput> {
  const a = input.features.filter((f) => isPolygon(f.geometry));
  const ia = new Index(a);
  if (!overlay) {
    const planar = new Planar(a);
    const out: ProcessFeature[] = [];
    await eachTicked(a, ctx, (f, i) => {
      const cutters = ia
        .near(f.geometry)
        .filter((k) => k !== i)
        .map((k) => planar.of(a[k]!.geometry));
      for (const piece of splitBy(planar.of(f.geometry), cutters)) {
        const g = planar.back(piece);
        if (g) out.push({ geometry: g, properties: { ...f.properties } });
      }
    });
    return { fields: copyFields(input.fields), features: out };
  }
  const b = overlay.features.filter((f) => isPolygon(f.geometry));
  const ib = new Index(b);
  const planar = new Planar(a, b);
  const { fields, props } = combined(input.fields, overlay.fields, opts.prefix ?? '');
  const out: ProcessFeature[] = [];
  const push = (mp: XY[][][], p: Record<string, unknown>) => {
    const g = planar.back(mp as PcMultiPolygon);
    if (g) out.push({ geometry: g, properties: p });
  };
  const of = (g: Geometry) => planar.of(g) as XY[][][];
  const tick = new Ticker(ctx, a.length + b.length);
  for (const [i, f] of a.entries()) {
    await tick.step(i);
    const near = ib.near(f.geometry).map((k) => b[k]!);
    for (const m of near) push(boolOp('intersection', of(f.geometry), of(m.geometry)), props(f.properties, m.properties));
    push(near.length ? boolOp('difference', of(f.geometry), planar.union(near.map((m) => m.geometry)) as XY[][][]) : of(f.geometry), props(f.properties, null));
  }
  for (const [i, f] of b.entries()) {
    await tick.step(a.length + i);
    const near = ia.near(f.geometry).map((k) => a[k]!.geometry);
    push(near.length ? boolOp('difference', of(f.geometry), planar.union(near) as XY[][][]) : of(f.geometry), props(null, f.properties));
  }
  return { fields, features: out };
}

/** Diferencia simétrica: lo que está en una de las dos capas pero no en la otra. */
export async function symDifferenceLayers(input: ProcessLayer, overlay: ProcessLayer, opts: { prefix?: string } = {}, ctx: ProcessContext = {}): Promise<ProcessOutput> {
  const planar = new Planar(input.features, overlay.features);
  const frame = frameFor([...input.features, ...overlay.features].map((f) => f.geometry));
  const { fields, props } = combined(input.fields, overlay.fields, opts.prefix ?? '');
  const out: ProcessFeature[] = [];
  const tick = new Ticker(ctx, input.features.length + overlay.features.length);
  let done = 0;
  for (const [src, other, side] of [
    [input.features, overlay.features, 'a'],
    [overlay.features, input.features, 'b'],
  ] as const) {
    const index = new Index(other);
    for (const f of src) {
      await tick.step(done++);
      const near = index.near(f.geometry).map((k) => other[k]!.geometry);
      const g = near.length ? differenceGeometry(f.geometry, near, planar, frame) : f.geometry;
      if (g) out.push({ geometry: g, properties: side === 'a' ? props(f.properties, null) : props(null, f.properties) });
    }
  }
  return { fields, features: out };
}

// --- Disolver ------------------------------------------------------------------------------------

/**
 * Disolver: funde las entidades con los mismos valores en `fields` (todas si no hay campos). Los
 * polígonos se unen; las líneas y los puntos se agrupan en multilíneas y multipuntos. Conserva
 * todos los campos con los valores de la primera entidad de cada grupo (como QGIS) y, con
 * `countField`, añade el número de entidades fundidas. `separate` deja cada parte como una entidad.
 */
export async function dissolveLayer(input: ProcessLayer, opts: { fields?: string[]; separate?: boolean; countField?: string | null }, ctx: ProcessContext = {}): Promise<ProcessOutput> {
  const keys = (opts.fields ?? []).filter((n) => input.fields.some((f) => f.name === n));
  const groups = new Map<string, ProcessFeature[]>();
  for (const f of input.features) {
    const family = geometryFamily(f.geometry);
    if (!family) continue;
    const key = JSON.stringify([family, ...keys.map((k) => f.properties[k] ?? null)]);
    let g = groups.get(key);
    if (!g) groups.set(key, (g = []));
    g.push(f);
  }
  const planar = new Planar(input.features);
  const countField = opts.countField ? freeName(input.fields, opts.countField) : null;
  const out: ProcessFeature[] = [];
  await eachTicked([...groups.values()], ctx, (feats) => {
    const first = feats[0]!.geometry;
    let geom: Geometry | null;
    if (isPolygon(first)) geom = planar.back(planar.union(feats.map((f) => f.geometry)));
    else if (first.type === 'LineString' || first.type === 'MultiLineString') geom = linesGeometry(feats.flatMap((f) => linesOf(f.geometry)));
    else geom = pointsGeometry(feats.flatMap((f) => pointsOf(f.geometry)));
    if (!geom) return;
    const props = { ...feats[0]!.properties, ...(countField ? { [countField]: feats.length } : {}) };
    for (const g of opts.separate ? singleParts(geom) : [geom]) out.push({ geometry: g, properties: { ...props } });
  });
  const fields: FieldDef[] = [...copyFields(input.fields), ...(countField ? [{ name: countField, type: 'integer' as const }] : [])];
  return { fields, features: out };
}

// --- Envolvente convexa --------------------------------------------------------------------------

/** Envolvente convexa (cadena monótona) de unos puntos, como anillo cerrado; `null` si no tiene área. */
export function hull(points: Position[]): Position[] | null {
  const pts = points.map((p) => ({ p, m: toMercator(p) })).sort((u, v) => u.m[0]! - v.m[0]! || u.m[1]! - v.m[1]!);
  if (pts.length < 3) return null;
  const cross = (o: Position, a: Position, b: Position) => (a[0]! - o[0]!) * (b[1]! - o[1]!) - (a[1]! - o[1]!) * (b[0]! - o[0]!);
  const half = (list: typeof pts) => {
    const h: typeof pts = [];
    for (const q of list) {
      while (h.length >= 2 && cross(h[h.length - 2]!.m, h[h.length - 1]!.m, q.m) <= 0) h.pop();
      h.push(q);
    }
    h.pop();
    return h;
  };
  const ring = [...half(pts), ...half([...pts].reverse())];
  if (ring.length < 3) return null;
  return [...ring.map((x) => [...x.p]), [...ring[0]!.p]];
}

/** Área y perímetro (m², m) de un polígono en lon/lat. */
export function polygonMeasures(g: Geometry, frame: Frame): { area: number; perimeter: number } {
  const s = shapeOf(g, frame);
  return { area: polysArea(s.polys), perimeter: polysPerimeter(s.polys) };
}

/** Redondeo para los campos calculados (milímetros, mm²). */
export const round = (v: number, d = 3): number => Math.round(v * 10 ** d) / 10 ** d;

/** Envolvente convexa de cada entidad (o una sola de todas), con su área y perímetro como QGIS. Las que no tienen área se omiten. */
export async function convexHullLayer(input: ProcessLayer, opts: { all?: boolean }, ctx: ProcessContext = {}): Promise<ProcessOutput> {
  const frame = frameFor(input.features.map((f) => f.geometry));
  const base = opts.all ? [] : input.fields;
  const areaName = freeName(base, 'area');
  const perimName = freeName([...base, { name: areaName, type: 'number' }], 'perimeter');
  const extra = (ring: Position[]) => {
    const m = polygonMeasures({ type: 'Polygon', coordinates: [ring] }, frame);
    return { [areaName]: round(m.area), [perimName]: round(m.perimeter) };
  };
  const fields: FieldDef[] = [...copyFields(base), { name: areaName, type: 'number' }, { name: perimName, type: 'number' }];
  if (opts.all) {
    const ring = hull(input.features.flatMap((f) => positionsOf(f.geometry)));
    return { fields, features: ring ? [{ geometry: { type: 'Polygon', coordinates: [ring] }, properties: extra(ring) }] : [] };
  }
  const out: ProcessFeature[] = [];
  await eachTicked(input.features, ctx, (f) => {
    const ring = hull(positionsOf(f.geometry));
    if (ring) out.push({ geometry: { type: 'Polygon', coordinates: [ring] }, properties: { ...f.properties, ...extra(ring) } });
  });
  return { fields, features: out };
}

// --- Eliminar polígonos seleccionados ------------------------------------------------------------

/** Con qué vecino se funde cada polígono eliminado: el del borde común más largo, el de mayor área o el de menor. */
export type EliminateMode = 'boundary' | 'largest' | 'smallest';

const perimeter = (mp: PcMultiPolygon) => mp.reduce((s, poly) => s + poly.reduce((t, r) => t + pathLength(r as XY[]), 0), 0);
const planarArea = (mp: PcMultiPolygon) => polysArea(mp as XY[][][]);

/**
 * Eliminar polígonos: funde cada polígono de `remove` con el vecino que toca (de `keep`) según `mode`.
 * Devuelve las geometrías nuevas de los vecinos y qué polígonos se han fundido (los que no tienen
 * vecino se quedan como estaban).
 */
export async function eliminatePolygons(
  keep: Array<{ id: string; geometry: Geometry }>,
  remove: Array<{ id: string; geometry: Geometry }>,
  mode: EliminateMode,
  ctx: ProcessContext = {},
): Promise<{ updated: Map<string, Geometry>; merged: string[]; left: string[] }> {
  const polys = keep.filter((k) => isPolygon(k.geometry));
  const planar = new Planar(polys, remove);
  const current = new Map(polys.map((p) => [p.id, planar.of(p.geometry)]));
  const tree = new RBush<{ minX: number; minY: number; maxX: number; maxY: number; id: string }>();
  const boxOf = (mp: PcMultiPolygon, id: string) => {
    const xs = mp.flatMap((poly) => poly[0]!.map((p) => p[0]));
    const ys = mp.flatMap((poly) => poly[0]!.map((p) => p[1]));
    return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys), id };
  };
  const boxes = new Map(polys.map((p) => [p.id, boxOf(current.get(p.id)!, p.id)]));
  tree.load([...boxes.values()]);
  const updated = new Set<string>();
  const merged: string[] = [];
  const left: string[] = [];
  // Los más pequeños primero: así un hueco entre dos astillas acaba en el polígono grande
  const order = remove
    .filter((r) => isPolygon(r.geometry))
    .map((r) => ({ id: r.id, mp: planar.of(r.geometry) }))
    .sort((x, y) => planarArea(x.mp) - planarArea(y.mp));
  await eachTicked(order, ctx, (r) => {
    const box = boxOf(r.mp, r.id);
    const tol = 1e-3;
    let best: { id: string; union: PcMultiPolygon; score: number } | null = null;
    const perimR = perimeter(r.mp);
    const areaR = planarArea(r.mp);
    for (const c of tree.search({ minX: box.minX - tol, minY: box.minY - tol, maxX: box.maxX + tol, maxY: box.maxY + tol })) {
      const mp = current.get(c.id)!;
      const union = clipping.union(r.mp, mp);
      const shared = (perimR + perimeter(mp) - perimeter(union)) / 2;
      const overlap = areaR + planarArea(mp) - planarArea(union);
      if (shared <= 1e-3 && overlap <= 1e-3) continue;
      const score = mode === 'boundary' ? shared : mode === 'largest' ? planarArea(mp) : -planarArea(mp);
      if (!best || score > best.score) best = { id: c.id, union, score };
    }
    if (!best) {
      left.push(r.id);
      return;
    }
    current.set(best.id, best.union);
    tree.remove(boxes.get(best.id)!, (a, b) => a.id === b.id);
    const nb = boxOf(best.union, best.id);
    boxes.set(best.id, nb);
    tree.insert(nb);
    updated.add(best.id);
    merged.push(r.id);
  });
  const out = new Map<string, Geometry>();
  for (const id of updated) {
    const g = planar.back(current.get(id)!);
    if (g) out.set(id, g);
  }
  return { updated: out, merged, left };
}
