import Delaunator from 'delaunator';
import type { Geometry, Position } from 'geojson';
import { mergeLines } from '../edit/merge.js';
import { offsetLine } from '../edit/offset.js';
import { PlanarRestorer, type Pair, type PcMultiPolygon } from '../edit/planar.js';
import { toMercator } from '../geom/coords.js';
import { areaM2, lengthOf } from '../geom/measure.js';
import { haversine } from '../geom/vertex-info.js';
import { transformPosition } from '../crs/crs.js';
import type { FieldDef } from '../types.js';
import { copyFields, eachTicked, type Frame, frameFor, freeName, numeric, type ProcessContext, type ProcessFeature, type ProcessLayer, type ProcessOutput, seededRandom, withFields, type XY } from './core.js';
import { boolOp, familyOf, inRing, linesGeometry, linesOf, pathLength, pointsGeometry, pointsOf, polygonsGeometry, polygonsOf, polysArea, polysPerimeter, positionsOf, ringArea, segmentIntersections, shapeOf, singleParts } from './geom.js';
import { clipLineToPolygon, hull, Index, Planar, round, xyToGeometry } from './geoprocessing.js';

/**
 * Herramientas de geometría (como «Vectorial › Herramientas de geometría» de QGIS): centroides,
 * extraer vértices, simplificar, suavizar, densificar, envolventes mínimas, Voronoi, Delaunay,
 * poligonizar… Cada una recibe una capa y devuelve entidades nuevas.
 */

type Out = Promise<ProcessOutput>;
const num = (name: string): FieldDef => ({ name, type: 'number' });
const int = (name: string): FieldDef => ({ name, type: 'integer' });
const frameOf = (input: ProcessLayer) => frameFor(input.features.map((f) => f.geometry));
const zOf = (p: Position): number | undefined => (p.length > 2 && Number.isFinite(p[2]) ? p[2] : undefined);
const lerpZ = (a: Position, b: Position, t: number) => {
  const za = zOf(a);
  const zb = zOf(b);
  return za !== undefined && zb !== undefined ? za + (zb - za) * t : undefined;
};

/** Aplica una transformación a cada entidad (las que devuelven `null` desaparecen). */
async function mapFeatures(input: ProcessLayer, ctx: ProcessContext, fn: (f: ProcessFeature) => ProcessFeature[] | ProcessFeature | null, fields: FieldDef[] = copyFields(input.fields)): Out {
  const out: ProcessFeature[] = [];
  await eachTicked(input.features, ctx, (f) => {
    const r = fn(f);
    if (Array.isArray(r)) out.push(...r);
    else if (r) out.push(r);
  });
  return { fields, features: out };
}

/** Recorrido (en metros) de cada línea y anillo de una geometría, con las posiciones originales. */
function paths(g: Geometry): Array<{ coords: Position[]; closed: boolean; part: number; ring: number }> {
  const out: Array<{ coords: Position[]; closed: boolean; part: number; ring: number }> = [];
  linesOf(g).forEach((l, i) => out.push({ coords: l, closed: false, part: i, ring: 0 }));
  polygonsOf(g).forEach((p, i) => p.forEach((r, k) => out.push({ coords: r, closed: true, part: i, ring: k })));
  return out;
}

/** Azimut (grados desde el norte, en sentido horario) de a→b en metros. */
const azimuthXY = (a: XY, b: XY) => ((Math.atan2(b[0] - a[0], b[1] - a[1]) * 180) / Math.PI + 360) % 360;

/** Punto a una distancia `d` a lo largo de un recorrido (con la Z interpolada) y el azimut del tramo. */
function pointAlong(coords: Position[], xy: XY[], d: number, frame: Frame): { p: Position; angle: number } | null {
  let acc = 0;
  for (let i = 0; i + 1 < xy.length; i++) {
    const a = xy[i]!;
    const b = xy[i + 1]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (!len) continue;
    if (acc + len >= d - 1e-9) {
      const t = Math.max(0, Math.min(1, (d - acc) / len));
      const p = t === 0 ? [...coords[i]!] : t === 1 ? [...coords[i + 1]!] : frame.invZ(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, lerpZ(coords[i]!, coords[i + 1]!, t));
      return { p, angle: azimuthXY(a, b) };
    }
    acc += len;
  }
  return null;
}

/** Parte de un recorrido entre dos distancias. */
function substring(coords: Position[], xy: XY[], from: number, to: number, frame: Frame): Position[] {
  const out: Position[] = [];
  let acc = 0;
  for (let i = 0; i + 1 < xy.length; i++) {
    const a = xy[i]!;
    const b = xy[i + 1]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const s0 = acc;
    const s1 = acc + len;
    acc = s1;
    if (s1 < from || s0 > to || !len) continue;
    const at = (s: number): Position => {
      const t = (s - s0) / len;
      return t <= 0 ? [...coords[i]!] : t >= 1 ? [...coords[i + 1]!] : frame.invZ(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, lerpZ(coords[i]!, coords[i + 1]!, t));
    };
    if (!out.length) out.push(at(Math.max(from, s0)));
    out.push(at(Math.min(to, s1)));
  }
  return out.filter((p, i) => i === 0 || p[0] !== out[i - 1]![0] || p[1] !== out[i - 1]![1]);
}

// --- Centroides y punto en la superficie ---------------------------------------------------------

/** Centroide (en metros) de una forma: de área para polígonos, de longitud para líneas, medio para puntos. */
export function centroidXY(g: Geometry, frame: Frame): XY | null {
  const s = shapeOf(g, frame);
  let A = 0;
  let cx = 0;
  let cy = 0;
  for (const poly of s.polys) {
    poly.forEach((r, k) => {
      const a = ringArea(r);
      if (!a) return;
      const sign = (k ? -1 : 1) * Math.sign(a);
      let x = 0;
      let y = 0;
      for (let i = 0; i + 1 < r.length; i++) {
        const f = r[i]![0] * r[i + 1]![1] - r[i + 1]![0] * r[i]![1];
        x += (r[i]![0] + r[i + 1]![0]) * f;
        y += (r[i]![1] + r[i + 1]![1]) * f;
      }
      // Centroide del anillo: (x, y) / (6a); se pondera con su área con signo
      A += sign * Math.abs(a);
      cx += (sign * Math.abs(a) * x) / (6 * a);
      cy += (sign * Math.abs(a) * y) / (6 * a);
    });
  }
  if (Math.abs(A) > 1e-12) return [cx / A, cy / A];
  let L = 0;
  cx = cy = 0;
  for (const l of [...s.lines, ...s.polys.flat()]) {
    for (let i = 0; i + 1 < l.length; i++) {
      const len = Math.hypot(l[i + 1]![0] - l[i]![0], l[i + 1]![1] - l[i]![1]);
      L += len;
      cx += ((l[i]![0] + l[i + 1]![0]) / 2) * len;
      cy += ((l[i]![1] + l[i + 1]![1]) / 2) * len;
    }
  }
  if (L > 0) return [cx / L, cy / L];
  const pts = [...s.pts, ...s.lines.flat()];
  if (!pts.length) return null;
  return [pts.reduce((t, p) => t + p[0], 0) / pts.length, pts.reduce((t, p) => t + p[1], 0) / pts.length];
}

/** Un punto que cae seguro sobre la geometría (dentro del polígono, en un vértice de la línea…). */
export function pointOnSurfaceXY(g: Geometry, frame: Frame): XY | null {
  const s = shapeOf(g, frame);
  const c = centroidXY(g, frame);
  if (!c) return null;
  if (s.polys.length) {
    // Recta horizontal por el centroide: el tramo interior más ancho
    let best: { w: number; x: number; y: number } | null = null;
    for (const y of [c[1], (s.box[1] + s.box[3]) / 2]) {
      const xs: number[] = [];
      for (const r of s.polys.flat()) {
        for (let i = 0; i + 1 < r.length; i++) {
          const [a, b] = [r[i]!, r[i + 1]!];
          if (a[1] > y !== b[1] > y) xs.push(a[0] + ((y - a[1]) * (b[0] - a[0])) / (b[1] - a[1]));
        }
      }
      xs.sort((u, v) => u - v);
      for (let i = 0; i + 1 < xs.length; i += 2) {
        const w = xs[i + 1]! - xs[i]!;
        if (!best || w > best.w) best = { w, x: (xs[i]! + xs[i + 1]!) / 2, y };
      }
    }
    return best ? [best.x, best.y] : c;
  }
  const cands = s.lines.length ? s.lines.flat() : s.pts;
  let best = cands[0]!;
  for (const p of cands) if (Math.hypot(p[0] - c[0], p[1] - c[1]) < Math.hypot(best[0] - c[0], best[1] - c[1])) best = p;
  return best ?? null;
}

export async function centroids(input: ProcessLayer, opts: { allParts?: boolean }, ctx: ProcessContext = {}): Out {
  const frame = frameOf(input);
  return mapFeatures(input, ctx, (f) =>
    (opts.allParts ? singleParts(f.geometry) : [f.geometry]).flatMap((g) => {
      const c = centroidXY(g, frame);
      return c ? [{ geometry: { type: 'Point', coordinates: frame.inv(c[0], c[1]) } as Geometry, properties: { ...f.properties } }] : [];
    }),
  );
}

export async function pointOnSurface(input: ProcessLayer, opts: { allParts?: boolean }, ctx: ProcessContext = {}): Out {
  const frame = frameOf(input);
  return mapFeatures(input, ctx, (f) =>
    (opts.allParts ? singleParts(f.geometry) : [f.geometry]).flatMap((g) => {
      const c = pointOnSurfaceXY(g, frame);
      return c ? [{ geometry: { type: 'Point', coordinates: frame.inv(c[0], c[1]) } as Geometry, properties: { ...f.properties } }] : [];
    }),
  );
}

// --- Vértices y segmentos ------------------------------------------------------------------------

interface VertexInfo {
  p: Position;
  index: number;
  part: number;
  ring: number;
  partIndex: number;
  distance: number;
  angle: number;
}

/** Vértices de una geometría con su posición, parte, distancia acumulada y ángulo (bisectriz). */
export function vertexList(g: Geometry, frame: Frame): VertexInfo[] {
  const out: VertexInfo[] = [];
  let index = 0;
  let dist = 0;
  pointsOf(g).forEach((p, i) => out.push({ p: [...p], index: index++, part: i, ring: 0, partIndex: 0, distance: 0, angle: 0 }));
  for (const path of paths(g)) {
    const pts = path.closed ? path.coords.slice(0, -1) : path.coords;
    const xy = path.coords.map((p) => frame.fwd(p));
    pts.forEach((p, i) => {
      if (i > 0) dist += Math.hypot(xy[i]![0] - xy[i - 1]![0], xy[i]![1] - xy[i - 1]![1]);
      const prev = i > 0 ? xy[i - 1] : path.closed ? xy[xy.length - 2] : undefined;
      const next = i + 1 < xy.length ? xy[i + 1] : undefined;
      let angle = 0;
      if (prev && next) {
        const a1 = azimuthXY(prev, xy[i]!);
        const a2 = azimuthXY(xy[i]!, next);
        let diff = a2 - a1;
        if (diff > 180) diff -= 360;
        if (diff < -180) diff += 360;
        angle = (a1 + diff / 2 + 360) % 360;
      } else if (next) angle = azimuthXY(xy[i]!, next);
      else if (prev) angle = azimuthXY(prev, xy[i]!);
      out.push({ p: [...p], index: index++, part: path.part, ring: path.ring, partIndex: i, distance: dist, angle });
    });
    if (path.closed && xy.length > 1) dist += Math.hypot(xy[xy.length - 1]![0] - xy[xy.length - 2]![0], xy[xy.length - 1]![1] - xy[xy.length - 2]![1]);
  }
  return out;
}

const vertexFields = (input: ProcessLayer) => {
  const names = ['vertex_index', 'vertex_part', 'vertex_part_ring', 'vertex_part_index', 'distance', 'angle'];
  const base = copyFields(input.fields);
  return withFields(base, [int(names[0]!), int(names[1]!), int(names[2]!), int(names[3]!), num(names[4]!), num(names[5]!)]);
};
const vertexProps = (v: VertexInfo) => ({ vertex_index: v.index, vertex_part: v.part, vertex_part_ring: v.ring, vertex_part_index: v.partIndex, distance: round(v.distance), angle: round(v.angle, 4) });

export async function extractVertices(input: ProcessLayer, _opts: object, ctx: ProcessContext = {}): Out {
  const frame = frameOf(input);
  return mapFeatures(input, ctx, (f) => vertexList(f.geometry, frame).map((v) => ({ geometry: { type: 'Point', coordinates: v.p }, properties: { ...f.properties, ...vertexProps(v) } })), vertexFields(input));
}

/** Vértices concretos por posición: `0` el primero, `-1` el último… (lista separada por comas). */
export async function extractSpecificVertices(input: ProcessLayer, opts: { vertices: string }, ctx: ProcessContext = {}): Out {
  const frame = frameOf(input);
  const wanted = opts.vertices
    .split(/[,;\s]+/)
    .map((s) => Number.parseInt(s, 10))
    .filter((n) => Number.isFinite(n));
  const fields = withFields(vertexFields(input), [int('vertex_pos')]);
  return mapFeatures(
    input,
    ctx,
    (f) => {
      const list = vertexList(f.geometry, frame);
      return wanted.flatMap((w) => {
        const v = list[w < 0 ? list.length + w : w];
        return v ? [{ geometry: { type: 'Point', coordinates: v.p } as Geometry, properties: { ...f.properties, ...vertexProps(v), vertex_pos: w } }] : [];
      });
    },
    fields,
  );
}

/** Cada tramo entre dos vértices como una línea. */
export async function explodeLines(input: ProcessLayer, _opts: object, ctx: ProcessContext = {}): Out {
  return mapFeatures(input, ctx, (f) => paths(f.geometry).flatMap((p) => p.coords.slice(1).map((b, i) => ({ geometry: { type: 'LineString', coordinates: [[...p.coords[i]!], [...b]] } as Geometry, properties: { ...f.properties } }))));
}

// --- Partes ----------------------------------------------------------------------------------------

export async function multipartToSingleparts(input: ProcessLayer, _opts: object, ctx: ProcessContext = {}): Out {
  return mapFeatures(input, ctx, (f) => singleParts(f.geometry).map((g) => ({ geometry: g, properties: { ...f.properties } })));
}

/** Junta en geometrías múltiples las entidades con los mismos valores en `fields` (todas si no hay). */
export async function collectGeometries(input: ProcessLayer, opts: { fields?: string[] }, ctx: ProcessContext = {}): Out {
  const keys = opts.fields ?? [];
  const groups = new Map<string, ProcessFeature[]>();
  for (const f of input.features) {
    const fam = familyOf(f.geometry);
    if (!fam) continue;
    const key = JSON.stringify([fam, ...keys.map((k) => f.properties[k] ?? null)]);
    let g = groups.get(key);
    if (!g) groups.set(key, (g = []));
    g.push(f);
  }
  const out: ProcessFeature[] = [];
  await eachTicked([...groups.values()], ctx, (feats) => {
    const fam = familyOf(feats[0]!.geometry);
    const gs = feats.map((f) => f.geometry);
    const geometry: Geometry =
      fam === 'point'
        ? { type: 'MultiPoint', coordinates: gs.flatMap(pointsOf) }
        : fam === 'line'
          ? { type: 'MultiLineString', coordinates: gs.flatMap(linesOf) }
          : { type: 'MultiPolygon', coordinates: gs.flatMap(polygonsOf) };
    out.push({ geometry, properties: { ...feats[0]!.properties } });
  });
  return { fields: copyFields(input.fields), features: out };
}

export async function polygonsToLines(input: ProcessLayer, _opts: object, ctx: ProcessContext = {}): Out {
  return mapFeatures(input, ctx, (f) => {
    const g = linesGeometry(polygonsOf(f.geometry).flat().map((r) => r.map((p) => [...p])));
    return g ? { geometry: g, properties: { ...f.properties } } : null;
  });
}

export async function linesToPolygons(input: ProcessLayer, _opts: object, ctx: ProcessContext = {}): Out {
  return mapFeatures(input, ctx, (f) => {
    const rings = linesOf(f.geometry)
      .map((l) => {
        const r = l.map((p) => [...p]);
        const a = r[0]!;
        const b = r[r.length - 1]!;
        if (a[0] !== b[0] || a[1] !== b[1]) r.push([...a]);
        return r;
      })
      .filter((r) => r.length >= 4);
    const g = polygonsGeometry(rings.map((r) => [r]));
    return g ? { geometry: g, properties: { ...f.properties } } : null;
  });
}

export async function reverseLines(input: ProcessLayer, _opts: object, ctx: ProcessContext = {}): Out {
  return mapFeatures(input, ctx, (f) => {
    const g = f.geometry;
    if (g.type === 'LineString') return { geometry: { type: 'LineString', coordinates: [...g.coordinates].reverse() }, properties: { ...f.properties } };
    if (g.type === 'MultiLineString') return { geometry: { type: 'MultiLineString', coordinates: g.coordinates.map((l) => [...l].reverse()) }, properties: { ...f.properties } };
    return { geometry: g, properties: { ...f.properties } };
  });
}

export async function mergeLinesLayer(input: ProcessLayer, _opts: object, ctx: ProcessContext = {}): Out {
  return mapFeatures(input, ctx, (f) => ({ geometry: familyOf(f.geometry) === 'line' ? mergeLines([f.geometry]) : f.geometry, properties: { ...f.properties } }));
}

// --- Transformar recorridos (simplificar, suavizar, densificar…) ---------------------------------

/**
 * Aplica `fn` a cada línea y anillo (en lon/lat y metros). Los anillos se pasan cerrados y deben
 * devolverse cerrados; los que quedan con menos de 4 vértices se descartan (o la entidad, si es el exterior).
 */
function mapPaths(g: Geometry, frame: Frame, fn: (coords: Position[], xy: XY[], closed: boolean) => Position[]): Geometry | null {
  const run = (c: Position[], closed: boolean) => fn(c, c.map((p) => frame.fwd(p)), closed);
  switch (g.type) {
    case 'LineString':
      return linesGeometry([run(g.coordinates, false)]);
    case 'MultiLineString':
      return linesGeometry(g.coordinates.map((l) => run(l, false)));
    case 'Polygon':
    case 'MultiPolygon': {
      const polys = polygonsOf(g)
        .map((p) => p.map((r) => run(r, true)))
        .filter((p) => p[0]!.length >= 4)
        .map((p) => [p[0]!, ...p.slice(1).filter((h) => h.length >= 4)]);
      return polygonsGeometry(polys);
    }
    default:
      return g;
  }
}

/** Douglas-Peucker en metros: índices de los vértices que se conservan. */
function douglasPeucker(xy: XY[], tol: number): number[] {
  const keep = new Uint8Array(xy.length);
  keep[0] = keep[xy.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, xy.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop()!;
    let best = -1;
    let dmax = tol;
    const [a, b] = [xy[i]!, xy[j]!];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    for (let k = i + 1; k < j; k++) {
      const p = xy[k]!;
      const d = len ? Math.abs((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / len : Math.hypot(p[0] - a[0], p[1] - a[1]);
      if (d > dmax) {
        dmax = d;
        best = k;
      }
    }
    if (best >= 0) {
      keep[best] = 1;
      stack.push([i, best], [best, j]);
    }
  }
  return [...keep].flatMap((k, i) => (k ? [i] : []));
}

/** Visvalingam-Whyatt: quita los vértices que forman triángulos de área menor que `tol` (m²). */
function visvalingam(xy: XY[], tol: number): number[] {
  const idx = xy.map((_, i) => i);
  const area = (a: XY, b: XY, c: XY) => Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2;
  for (;;) {
    let min = Infinity;
    let at = -1;
    for (let k = 1; k + 1 < idx.length; k++) {
      const a = area(xy[idx[k - 1]!]!, xy[idx[k]!]!, xy[idx[k + 1]!]!);
      if (a < min) {
        min = a;
        at = k;
      }
    }
    if (at < 0 || min >= tol) return idx;
    idx.splice(at, 1);
  }
}

export type SimplifyMethod = 'distance' | 'grid' | 'area';

export async function simplify(input: ProcessLayer, opts: { method?: SimplifyMethod; tolerance: number }, ctx: ProcessContext = {}): Out {
  const frame = frameOf(input);
  const tol = Math.max(0, opts.tolerance);
  const method = opts.method ?? 'distance';
  return mapFeatures(input, ctx, (f) => {
    const g = mapPaths(f.geometry, frame, (coords, xy, closed) => {
      if (method === 'grid') {
        if (!tol) return coords.map((p) => [...p]);
        const out: Position[] = [];
        coords.forEach((p, i) => {
          const q = frame.invZ(Math.round(xy[i]![0] / tol) * tol, Math.round(xy[i]![1] / tol) * tol, zOf(p));
          const last = out[out.length - 1];
          if (!last || last[0] !== q[0] || last[1] !== q[1]) out.push(q);
        });
        return out;
      }
      const keep = method === 'area' ? visvalingam(xy, tol) : douglasPeucker(xy, tol);
      const out = keep.map((i) => [...coords[i]!]);
      // Un anillo necesita al menos un triángulo: se rescata el vértice más lejano
      if (closed && out.length < 4 && coords.length >= 4) return [...douglasPeucker(xy, 0).slice(0, 3).map((i) => [...coords[i]!]), [...coords[0]!]];
      return out;
    });
    return g ? { geometry: g, properties: { ...f.properties } } : null;
  });
}

/** Suavizado de Chaikin. `offset` (0–0,5) es cuánto se recorta cada esquina; los vértices con un giro mayor que `maxAngle` se respetan. */
export async function smooth(input: ProcessLayer, opts: { iterations?: number; offset?: number; maxAngle?: number }, ctx: ProcessContext = {}): Out {
  const frame = frameOf(input);
  const iterations = Math.max(1, Math.min(10, Math.round(opts.iterations ?? 1)));
  const o = Math.max(0, Math.min(0.5, opts.offset ?? 0.25));
  const maxAngle = opts.maxAngle ?? 180;
  const step = (pts: Array<{ xy: XY; z: number | undefined }>, closed: boolean) => {
    const n = pts.length;
    const out: typeof pts = [];
    const turn = (i: number) => {
      const a = pts[(i - 1 + n) % n]!.xy;
      const b = pts[i]!.xy;
      const c = pts[(i + 1) % n]!.xy;
      let d = Math.abs(azimuthXY(b, c) - azimuthXY(a, b));
      if (d > 180) d = 360 - d;
      return d;
    };
    const mix = (p: (typeof pts)[number], q: (typeof pts)[number], t: number) => ({ xy: [p.xy[0] + (q.xy[0] - p.xy[0]) * t, p.xy[1] + (q.xy[1] - p.xy[1]) * t] as XY, z: p.z !== undefined && q.z !== undefined ? p.z + (q.z - p.z) * t : undefined });
    const segs = closed ? n : n - 1;
    if (!closed) out.push(pts[0]!);
    for (let i = 0; i < segs; i++) {
      const p = pts[i]!;
      const q = pts[(i + 1) % n]!;
      const sharpP = (closed || i > 0) && turn(i) > maxAngle;
      const sharpQ = (closed || i + 1 < n - 1) && turn((i + 1) % n) > maxAngle;
      if (sharpP) out.push(p);
      if (closed || i > 0) {
        if (!sharpP) out.push(mix(p, q, o));
      }
      if (closed || i + 1 < n - 1) {
        if (!sharpQ) out.push(mix(p, q, 1 - o));
      }
    }
    if (!closed) out.push(pts[n - 1]!);
    return out;
  };
  return mapFeatures(input, ctx, (f) => {
    const g = mapPaths(f.geometry, frame, (coords, xy, closed) => {
      let pts = (closed ? xy.slice(0, -1) : xy).map((p, i) => ({ xy: p, z: zOf(coords[i]!) }));
      if (pts.length < 3) return coords.map((p) => [...p]);
      for (let k = 0; k < iterations; k++) pts = step(pts, closed);
      const res = pts.map((p) => frame.invZ(p.xy[0], p.xy[1], p.z));
      if (closed) res.push([...res[0]!]);
      return res;
    });
    return g ? { geometry: g, properties: { ...f.properties } } : null;
  });
}

/** Añade vértices: `count` en cada tramo, o los necesarios para que ningún tramo pase de `interval` metros. */
export async function densify(input: ProcessLayer, opts: { count?: number; interval?: number }, ctx: ProcessContext = {}): Out {
  const frame = frameOf(input);
  return mapFeatures(input, ctx, (f) => {
    const g = mapPaths(f.geometry, frame, (coords, xy) => {
      const out: Position[] = [[...coords[0]!]];
      for (let i = 0; i + 1 < coords.length; i++) {
        const [a, b] = [xy[i]!, xy[i + 1]!];
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const n = opts.interval ? Math.max(0, Math.ceil(len / opts.interval) - 1) : Math.max(0, Math.round(opts.count ?? 1));
        for (let k = 1; k <= n; k++) {
          const t = k / (n + 1);
          out.push(frame.invZ(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, lerpZ(coords[i]!, coords[i + 1]!, t)));
        }
        out.push([...coords[i + 1]!]);
      }
      return out;
    });
    return g ? { geometry: g, properties: { ...f.properties } } : null;
  });
}

export async function removeDuplicateVertices(input: ProcessLayer, opts: { tolerance?: number; useZ?: boolean }, ctx: ProcessContext = {}): Out {
  const frame = frameOf(input);
  const tol = Math.max(0, opts.tolerance ?? 1e-6);
  return mapFeatures(input, ctx, (f) => {
    const g = mapPaths(f.geometry, frame, (coords, xy, closed) => {
      const out: Position[] = [];
      const kept: XY[] = [];
      coords.forEach((p, i) => {
        const last = kept[kept.length - 1];
        const lastP = out[out.length - 1];
        const same = last && Math.hypot(xy[i]![0] - last[0], xy[i]![1] - last[1]) <= tol && (!opts.useZ || Math.abs((zOf(p) ?? 0) - (zOf(lastP!) ?? 0)) <= tol);
        if (!same || (closed && i === coords.length - 1)) {
          if (same && closed) out.pop();
          out.push([...p]);
          kept.push(xy[i]!);
        }
      });
      return out;
    });
    return g ? { geometry: g, properties: { ...f.properties } } : null;
  });
}

/** Quita los huecos de los polígonos (solo los de área menor que `minArea` m² si se indica). */
export async function deleteHoles(input: ProcessLayer, opts: { minArea?: number }, ctx: ProcessContext = {}): Out {
  const frame = frameOf(input);
  const min = opts.minArea ?? 0;
  return mapFeatures(input, ctx, (f) => {
    if (familyOf(f.geometry) !== 'polygon') return { geometry: f.geometry, properties: { ...f.properties } };
    const polys = polygonsOf(f.geometry).map((p) => [p[0]!, ...p.slice(1).filter((h) => min > 0 && Math.abs(ringArea(h.map((q) => frame.fwd(q)))) >= min)]);
    return { geometry: polygonsGeometry(polys)!, properties: { ...f.properties } };
  });
}

// --- Envolventes mínimas -------------------------------------------------------------------------

/** Envolvente convexa en metros (cadena monótona), sin cerrar. */
function hullXY(points: XY[]): XY[] {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts;
  const cross = (o: XY, a: XY, b: XY) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list: XY[]) => {
    const h: XY[] = [];
    for (const q of list) {
      while (h.length >= 2 && cross(h[h.length - 2]!, h[h.length - 1]!, q) <= 0) h.pop();
      h.push(q);
    }
    h.pop();
    return h;
  };
  return [...half(pts), ...half([...pts].reverse())];
}

/** Rectángulo orientado de área mínima (calibres rotatorios sobre la envolvente). */
export function orientedRect(points: XY[]): { ring: XY[]; width: number; height: number; angle: number; area: number } | null {
  const h = hullXY(points);
  if (h.length < 3) return null;
  let best: { ring: XY[]; width: number; height: number; angle: number; area: number } | null = null;
  for (let i = 0; i < h.length; i++) {
    const a = h[i]!;
    const b = h[(i + 1) % h.length]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (!len) continue;
    const ux = (b[0] - a[0]) / len;
    const uy = (b[1] - a[1]) / len;
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (const p of h) {
      const u = p[0] * ux + p[1] * uy;
      const v = -p[0] * uy + p[1] * ux;
      minU = Math.min(minU, u);
      maxU = Math.max(maxU, u);
      minV = Math.min(minV, v);
      maxV = Math.max(maxV, v);
    }
    const area = (maxU - minU) * (maxV - minV);
    if (!best || area < best.area - 1e-9) {
      const pt = (u: number, v: number): XY => [u * ux - v * uy, u * uy + v * ux];
      const w = maxU - minU;
      const hgt = maxV - minV;
      // Ángulo del lado largo, en grados desde el norte (0–180)
      const along = w >= hgt ? [ux, uy] : [-uy, ux];
      const angle = (((Math.atan2(along[0]!, along[1]!) * 180) / Math.PI) % 180 + 180) % 180;
      best = { ring: [pt(minU, minV), pt(maxU, minV), pt(maxU, maxV), pt(minU, maxV), pt(minU, minV)], width: Math.max(w, hgt), height: Math.min(w, hgt), angle, area };
    }
  }
  return best;
}

/** Círculo mínimo que contiene unos puntos (Welzl iterativo). */
export function enclosingCircle(points: XY[]): { c: XY; r: number } | null {
  if (!points.length) return null;
  const rnd = seededRandom(points.length);
  const pts = [...points];
  for (let i = pts.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [pts[i], pts[j]] = [pts[j]!, pts[i]!];
  }
  const inside = (c: { c: XY; r: number }, p: XY) => Math.hypot(p[0] - c.c[0], p[1] - c.c[1]) <= c.r * (1 + 1e-12) + 1e-9;
  const two = (a: XY, b: XY) => ({ c: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] as XY, r: Math.hypot(a[0] - b[0], a[1] - b[1]) / 2 });
  const three = (a: XY, b: XY, c: XY) => {
    const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
    if (Math.abs(d) < 1e-12) {
      const cands = [two(a, b), two(a, c), two(b, c)].sort((x, y) => y.r - x.r);
      return cands[0]!;
    }
    const a2 = a[0] ** 2 + a[1] ** 2;
    const b2 = b[0] ** 2 + b[1] ** 2;
    const c2 = c[0] ** 2 + c[1] ** 2;
    const ux = (a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d;
    const uy = (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d;
    return { c: [ux, uy] as XY, r: Math.hypot(a[0] - ux, a[1] - uy) };
  };
  let c = { c: pts[0]!, r: 0 };
  for (let i = 1; i < pts.length; i++) {
    if (inside(c, pts[i]!)) continue;
    c = { c: pts[i]!, r: 0 };
    for (let j = 0; j < i; j++) {
      if (inside(c, pts[j]!)) continue;
      c = two(pts[i]!, pts[j]!);
      for (let k = 0; k < j; k++) if (!inside(c, pts[k]!)) c = three(pts[i]!, pts[j]!, pts[k]!);
    }
  }
  return c;
}

const circleRing = (c: XY, r: number, n: number): XY[] => {
  const ring: XY[] = [];
  for (let i = 0; i < n; i++) ring.push([c[0] + r * Math.cos((2 * Math.PI * i) / n), c[1] + r * Math.sin((2 * Math.PI * i) / n)]);
  ring.push([...ring[0]!]);
  return ring;
};
const ringToPolygon = (ring: XY[], frame: Frame): Geometry => ({ type: 'Polygon', coordinates: [ring.map(([x, y]) => frame.inv(x, y))] });
const allXY = (g: Geometry, frame: Frame) => positionsOf(g).map((p) => frame.fwd(p));

export type BoundingType = 'envelope' | 'orientedrect' | 'circle' | 'convexhull';

/** Envolvente de cada entidad o grupo: rectángulo, rectángulo orientado, círculo o envolvente convexa, con sus medidas. */
function boundingGeometry(xy: XY[], type: BoundingType, segments: number): { ring: XY[]; props: Record<string, number> } | null {
  if (!xy.length) return null;
  if (type === 'envelope') {
    const xs = xy.map((p) => p[0]);
    const ys = xy.map((p) => p[1]);
    const [x0, y0, x1, y1] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    if (x1 - x0 <= 0 || y1 - y0 <= 0) return null;
    return { ring: [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]], props: { width: round(x1 - x0), height: round(y1 - y0), area: round((x1 - x0) * (y1 - y0)), perimeter: round(2 * (x1 - x0 + y1 - y0)) } };
  }
  if (type === 'orientedrect') {
    const r = orientedRect(xy);
    return r && r.area > 0 ? { ring: r.ring, props: { width: round(r.width), height: round(r.height), angle: round(r.angle, 4), area: round(r.area), perimeter: round(2 * (r.width + r.height)) } } : null;
  }
  if (type === 'circle') {
    const c = enclosingCircle(xy);
    return c && c.r > 0 ? { ring: circleRing(c.c, c.r, segments), props: { radius: round(c.r), area: round(Math.PI * c.r * c.r) } } : null;
  }
  const h = hullXY(xy);
  if (h.length < 3) return null;
  const ring = [...h, h[0]!];
  return { ring, props: { area: round(Math.abs(ringArea(ring))), perimeter: round(pathLength(ring)) } };
}

const boundingFields: Record<BoundingType, FieldDef[]> = {
  envelope: [num('width'), num('height'), num('area'), num('perimeter')],
  orientedrect: [num('width'), num('height'), num('angle'), num('area'), num('perimeter')],
  circle: [num('radius'), num('area')],
  convexhull: [num('area'), num('perimeter')],
};

/** Envolvente mínima por grupos (`field`) o de toda la capa. */
export async function minimumBoundingGeometry(input: ProcessLayer, opts: { field?: string | null; type?: BoundingType }, ctx: ProcessContext = {}): Out {
  const frame = frameOf(input);
  const type = opts.type ?? 'envelope';
  const groups = new Map<string, { value: unknown; xy: XY[] }>();
  for (const f of input.features) {
    const value = opts.field ? (f.properties[opts.field] ?? null) : null;
    const key = JSON.stringify(value);
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { value, xy: [] }));
    g.xy.push(...allXY(f.geometry, frame));
  }
  const keyField = opts.field ? input.fields.find((f) => f.name === opts.field) : null;
  const fields: FieldDef[] = [...(keyField ? [{ ...keyField }] : [int('id')]), ...boundingFields[type]];
  const out: ProcessFeature[] = [];
  let id = 0;
  await eachTicked([...groups.values()], ctx, (g) => {
    const b = boundingGeometry(g.xy, type, 72);
    if (b) out.push({ geometry: ringToPolygon(b.ring, frame), properties: { ...(keyField ? { [keyField.name]: g.value } : { id: id }), ...b.props } });
    id++;
  });
  return { fields, features: out };
}

/** Envolvente de cada entidad (rectángulo, rectángulo orientado o círculo) con sus medidas. */
export async function boundingPerFeature(input: ProcessLayer, opts: { type: BoundingType; segments?: number }, ctx: ProcessContext = {}): Out {
  const frame = frameOf(input);
  const fields = withFields(input.fields, boundingFields[opts.type]);
  return mapFeatures(
    input,
    ctx,
    (f) => {
      const b = boundingGeometry(allXY(f.geometry, frame), opts.type, Math.max(8, Math.round(opts.segments ?? 72)));
      return b ? { geometry: ringToPolygon(b.ring, frame), properties: { ...f.properties, ...b.props } } : null;
    },
    fields,
  );
}

// --- Corregir y atributos de geometría -----------------------------------------------------------

/** Corrige geometrías: polígonos autointersecados o mal cerrados, vértices repetidos y partes vacías. */
export async function fixGeometries(input: ProcessLayer, _opts: object, ctx: ProcessContext = {}): Out {
  return mapFeatures(input, ctx, (f) => {
    const g = f.geometry;
    const fam = familyOf(g);
    const dedupe = (l: Position[]) => l.filter((p, i) => i === 0 || p[0] !== l[i - 1]![0] || p[1] !== l[i - 1]![1]);
    if (fam === 'point') return pointsOf(g).length ? { geometry: g, properties: { ...f.properties } } : null;
    if (fam === 'line') {
      const out = linesGeometry(linesOf(g).map(dedupe));
      return out ? { geometry: out, properties: { ...f.properties } } : null;
    }
    if (fam !== 'polygon') return null;
    const closed = polygonsOf(g).map((p) =>
      p
        .map((r) => {
          const d = dedupe(r);
          const a = d[0];
          const b = d[d.length - 1];
          if (a && b && (a[0] !== b[0] || a[1] !== b[1])) d.push([...a]);
          return d;
        })
        .filter((r) => r.length >= 4),
    );
    const restorer = new PlanarRestorer();
    const geom = polygonsGeometry(closed.filter((p) => p.length));
    if (!geom) return null;
    restorer.addGeometry(geom);
    // La unión de cada polígono consigo mismo resuelve autointersecciones y solapes entre partes
    const fixed = restorer.fromPlanar(boolOp('union', [], ...restorer.toPlanar(geom).map((p) => [p] as XY[][][])) as PcMultiPolygon);
    return fixed ? { geometry: fixed, properties: { ...f.properties } } : null;
  });
}

/** Coordenadas, longitud, área… de cada entidad. `ellipsoid` mide sobre el elipsoide; `layer`, en el plano del CRS de la capa. */
export async function addGeometryAttributes(input: ProcessLayer, opts: { method?: 'layer' | 'ellipsoid' }, ctx: ProcessContext = {}): Out {
  const crs = input.crs ?? 'EPSG:4326';
  const toCrs = (p: Position) => transformPosition([p[0]!, p[1]!], 'EPSG:4326', crs);
  const geographic = /^(EPSG:4326|EPSG:4258|EPSG:4081|EPSG:4230)$/.test(crs);
  const planarLen = (l: Position[]) => l.slice(1).reduce((s, p, i) => {
    const a = toCrs(l[i]!);
    const b = toCrs(p);
    return s + Math.hypot(b[0]! - a[0]!, b[1]! - a[1]!);
  }, 0);
  const ellipsoid = opts.method !== 'layer' || geographic;
  const fam = familyOf(input.features.find((f) => familyOf(f.geometry))?.geometry);
  const extra: FieldDef[] =
    fam === 'point'
      ? [num('xcoord'), num('ycoord'), ...(input.features.some((f) => pointsOf(f.geometry).some((p) => zOf(p) !== undefined)) ? [num('zcoord')] : []), int('numparts')]
      : fam === 'line'
        ? [num('length'), num('straightdis'), num('sinuosity')]
        : [num('area'), num('perimeter')];
  const d = geographic ? 8 : 3;
  return mapFeatures(
    input,
    ctx,
    (f) => {
      const g = f.geometry;
      const props: Record<string, unknown> = { ...f.properties };
      const k = familyOf(g);
      if (k === 'point') {
        const p = pointsOf(g)[0]!;
        const c = toCrs(p);
        Object.assign(props, { xcoord: round(c[0]!, d), ycoord: round(c[1]!, d), numparts: pointsOf(g).length });
        if (extra.some((x) => x.name === 'zcoord')) props['zcoord'] = zOf(p) ?? null;
      } else if (k === 'line') {
        const parts = linesOf(g);
        const length = ellipsoid ? lengthOf(g) : parts.reduce((s, l) => s + planarLen(l), 0);
        const first = parts[0]![0]!;
        const lastPart = parts[parts.length - 1]!;
        const last = lastPart[lastPart.length - 1]!;
        const straight = ellipsoid ? haversine(first, last) : planarLen([first, last]);
        Object.assign(props, { length: round(length), straightdis: round(straight), sinuosity: straight > 0 ? round(length / straight, 6) : null });
      } else if (k === 'polygon') {
        const rings = polygonsOf(g);
        const area = ellipsoid
          ? areaM2(g)
          : rings.reduce((s, p) => s + p.reduce((t, r, i) => t + (i ? -1 : 1) * Math.abs(ringArea(r.map((q) => toCrs(q) as XY))), 0), 0);
        const perimeter = ellipsoid ? lengthOf(g) : rings.flat().reduce((s, r) => s + planarLen(r), 0);
        Object.assign(props, { area: round(area), perimeter: round(perimeter) });
      }
      return { geometry: g, properties: props };
    },
    withFields(input.fields, extra),
  );
}

// --- Voronoi, Delaunay, envolvente cóncava -------------------------------------------------------

/** Puntos de la capa (vértices de cada entidad) en metros, con la entidad de la que vienen. */
function layerPoints(input: ProcessLayer, frame: Frame): Array<{ xy: XY; f: number }> {
  const seen = new Set<string>();
  const out: Array<{ xy: XY; f: number }> = [];
  input.features.forEach((f, i) => {
    for (const p of positionsOf(f.geometry)) {
      const xy = frame.fwd(p);
      const key = `${Math.round(xy[0] * 1e6)},${Math.round(xy[1] * 1e6)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ xy, f: i });
    }
  });
  return out;
}

/** Polígonos de Voronoi de los puntos, recortados a su extensión ampliada `buffer` % (con los atributos de cada punto). */
export async function voronoi(input: ProcessLayer, opts: { buffer?: number }, ctx: ProcessContext = {}): Out {
  const frame = frameOf(input);
  const pts = layerPoints(input, frame);
  if (pts.length < 2) return { fields: copyFields(input.fields), features: [] };
  const xs = pts.map((p) => p.xy[0]);
  const ys = pts.map((p) => p.xy[1]);
  const [x0, y0, x1, y1] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  const pad = Math.max(x1 - x0, y1 - y0, 1) * Math.max(0, opts.buffer ?? 0) / 100;
  const box: XY[][][] = [[[[x0 - pad, y0 - pad], [x1 + pad, y0 - pad], [x1 + pad, y1 + pad], [x0 - pad, y1 + pad], [x0 - pad, y0 - pad]]]];
  // Cuatro puntos lejanos para que todas las celdas reales sean cerradas
  const far = Math.max(x1 - x0, y1 - y0, 1) * 100;
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const all: XY[] = [...pts.map((p) => p.xy), [cx - far, cy - far], [cx + far, cy - far], [cx + far, cy + far], [cx - far, cy + far]];
  const d = Delaunator.from(all);
  const centers: XY[] = [];
  for (let t = 0; t < d.triangles.length / 3; t++) {
    const [a, b, c] = [all[d.triangles[3 * t]!]!, all[d.triangles[3 * t + 1]!]!, all[d.triangles[3 * t + 2]!]!];
    const dd = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
    const a2 = a[0] ** 2 + a[1] ** 2;
    const b2 = b[0] ** 2 + b[1] ** 2;
    const c2 = c[0] ** 2 + c[1] ** 2;
    centers.push([(a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / dd, (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / dd]);
  }
  // Una semiarista que llega a cada punto
  const incoming = new Int32Array(all.length).fill(-1);
  for (let e = 0; e < d.triangles.length; e++) {
    const p = d.triangles[e % 3 === 2 ? e - 2 : e + 1]!;
    if (incoming[p] === -1 || d.halfedges[e] === -1) incoming[p] = e;
  }
  const out: ProcessFeature[] = [];
  await eachTicked(pts, ctx, (p, i) => {
    const start = incoming[i]!;
    if (start < 0) return;
    const ring: XY[] = [];
    let e = start;
    do {
      ring.push(centers[Math.floor(e / 3)]!);
      const next = e % 3 === 2 ? e - 2 : e + 1;
      e = d.halfedges[next]!;
    } while (e !== -1 && e !== start);
    if (ring.length < 3) return;
    ring.push([...ring[0]!]);
    const cell = boolOp('intersection', [[ring]], box);
    const g = xyToGeometry(cell, frame);
    if (g) out.push({ geometry: g, properties: { ...input.features[p.f]!.properties } });
  });
  return { fields: copyFields(input.fields), features: out };
}

/** Triangulación de Delaunay de los puntos; cada triángulo lleva los índices de sus tres puntos. */
export async function delaunay(input: ProcessLayer, _opts: object, ctx: ProcessContext = {}): Out {
  const frame = frameOf(input);
  const pts = layerPoints(input, frame);
  const fields = [int('POINTA'), int('POINTB'), int('POINTC')];
  if (pts.length < 3) return { fields, features: [] };
  const d = Delaunator.from(pts.map((p) => p.xy));
  const tris = Array.from({ length: d.triangles.length / 3 }, (_, t) => [d.triangles[3 * t]!, d.triangles[3 * t + 1]!, d.triangles[3 * t + 2]!]);
  const out: ProcessFeature[] = [];
  await eachTicked(tris, ctx, ([a, b, c]) => {
    const ring = [a!, b!, c!, a!].map((k) => frame.inv(pts[k]!.xy[0], pts[k]!.xy[1]));
    out.push({ geometry: { type: 'Polygon', coordinates: [ring] }, properties: { POINTA: pts[a!]!.f, POINTB: pts[b!]!.f, POINTC: pts[c!]!.f } });
  });
  return { fields, features: out };
}

/**
 * Envolvente cóncava de todos los puntos de la capa. `alpha` (0–1) es la longitud máxima de las
 * aristas como fracción entre la más corta y la más larga de la triangulación: 1 da la envolvente
 * convexa y valores menores la ciñen más. `holes` permite huecos; `noMulti` deja solo la parte mayor.
 */
export async function concaveHull(input: ProcessLayer, opts: { alpha?: number; holes?: boolean; noMulti?: boolean }, ctx: ProcessContext = {}): Out {
  const frame = frameOf(input);
  const pts = layerPoints(input, frame).map((p) => p.xy);
  const fields: FieldDef[] = [];
  if (pts.length < 3) return { fields, features: [] };
  const d = Delaunator.from(pts);
  const nt = d.triangles.length / 3;
  const edgeLen = (e: number) => {
    const a = pts[d.triangles[e]!]!;
    const b = pts[d.triangles[e % 3 === 2 ? e - 2 : e + 1]!]!;
    return Math.hypot(a[0] - b[0], a[1] - b[1]);
  };
  const lens = Array.from({ length: d.triangles.length }, (_, e) => edgeLen(e));
  const min = Math.min(...lens);
  const max = Math.max(...lens);
  const limit = min + Math.max(0, Math.min(1, opts.alpha ?? 0.3)) * (max - min);
  const alive = new Uint8Array(nt).fill(1);
  const borderCount = new Uint8Array(pts.length);
  // Aristas del borde: sin triángulo al otro lado (o el de al lado ya quitado)
  const isBorder = (e: number) => d.halfedges[e] === -1 || !alive[Math.floor(d.halfedges[e]! / 3)];
  for (let e = 0; e < d.triangles.length; e++) if (d.halfedges[e] === -1) borderCount[d.triangles[e]!]!++;
  let changed = true;
  let rounds = 0;
  while (changed) {
    changed = false;
    if (++rounds % 4 === 0) await eachTicked([0], ctx, () => undefined); // cede el hilo y atiende la cancelación
    for (let t = 0; t < nt; t++) {
      if (!alive[t]) continue;
      for (let k = 0; k < 3; k++) {
        const e = 3 * t + k;
        if (!isBorder(e) || lens[e]! <= limit) continue;
        const opposite = d.triangles[3 * t + ((k + 2) % 3)]!;
        // No se quita si el vértice opuesto ya está en el borde (partiría el polígono)
        if (borderCount[opposite]! > 0) continue;
        alive[t] = 0;
        for (let j = 0; j < 3; j++) borderCount[d.triangles[3 * t + j]!]!++;
        changed = true;
        break;
      }
    }
  }
  if (opts.holes) {
    for (let t = 0; t < nt; t++) {
      if (!alive[t]) continue;
      const inner = [0, 1, 2].every((k) => !isBorder(3 * t + k));
      if (inner && [0, 1, 2].every((k) => lens[3 * t + k]! > limit)) alive[t] = 0;
    }
  }
  const tris: XY[][][] = [];
  for (let t = 0; t < nt; t++) if (alive[t]) tris.push([[pts[d.triangles[3 * t]!]!, pts[d.triangles[3 * t + 1]!]!, pts[d.triangles[3 * t + 2]!]!, pts[d.triangles[3 * t]!]!]]);
  let mp = tris.length ? boolOp('union', [], ...tris.map((x) => [x])) : [];
  if (!opts.holes) mp = mp.map((p) => [p[0]!]);
  if (opts.noMulti && mp.length > 1) mp = [mp.reduce((a, b) => (polysArea([a]) >= polysArea([b]) ? a : b))];
  const g = xyToGeometry(mp, frame);
  return { fields, features: g ? [{ geometry: g, properties: {} }] : [] };
}

// --- A lo largo de las líneas ----------------------------------------------------------------------

/** Puntos cada `distance` metros a lo largo de líneas y bordes, con su distancia y ángulo. */
export async function pointsAlongLines(input: ProcessLayer, opts: { distance: number; startOffset?: number; endOffset?: number }, ctx: ProcessContext = {}): Out {
  const frame = frameOf(input);
  const step = opts.distance;
  return mapFeatures(
    input,
    ctx,
    (f) =>
      paths(f.geometry).flatMap((p) => {
        const xy = p.coords.map((q) => frame.fwd(q));
        const total = pathLength(xy);
        const end = total - (opts.endOffset ?? 0);
        const out: ProcessFeature[] = [];
        for (let d = opts.startOffset ?? 0, n = 0; d <= end + 1e-9 && n < 100000; d += step, n++) {
          const at = pointAlong(p.coords, xy, d, frame);
          if (at) out.push({ geometry: { type: 'Point', coordinates: at.p }, properties: { ...f.properties, distance: round(d), angle: round(at.angle, 4) } });
          if (!(step > 0)) break;
        }
        return out;
      }),
    withFields(input.fields, [num('distance'), num('angle')]),
  );
}

/** Corta las líneas en trozos de `length` metros como mucho. */
export async function splitLinesByLength(input: ProcessLayer, opts: { length: number }, ctx: ProcessContext = {}): Out {
  const frame = frameOf(input);
  return mapFeatures(input, ctx, (f) =>
    linesOf(f.geometry).flatMap((l) => {
      const xy = l.map((p) => frame.fwd(p));
      const total = pathLength(xy);
      const out: ProcessFeature[] = [];
      for (let s = 0; s < total - 1e-9; s += opts.length) {
        const part = substring(l, xy, s, Math.min(total, s + opts.length), frame);
        if (part.length >= 2) out.push({ geometry: { type: 'LineString', coordinates: part }, properties: { ...f.properties } });
      }
      return out;
    }),
  );
}

/** Parte de cada línea entre dos distancias desde su inicio. */
export async function lineSubstring(input: ProcessLayer, opts: { start: number; end: number }, ctx: ProcessContext = {}): Out {
  const frame = frameOf(input);
  return mapFeatures(input, ctx, (f) => {
    const parts = linesOf(f.geometry);
    const out: Position[][] = [];
    let acc = 0;
    for (const l of parts) {
      const xy = l.map((p) => frame.fwd(p));
      const len = pathLength(xy);
      const from = Math.max(0, opts.start - acc);
      const to = Math.min(len, opts.end - acc);
      if (to > from) out.push(substring(l, xy, from, to, frame));
      acc += len;
    }
    const g = linesGeometry(out);
    return g ? { geometry: g, properties: { ...f.properties } } : null;
  });
}

export async function offsetLines(input: ProcessLayer, opts: { distance: number }, ctx: ProcessContext = {}): Out {
  return mapFeatures(input, ctx, (f) => {
    const g = offsetLine(f.geometry, opts.distance);
    return g ? { geometry: g, properties: { ...f.properties } } : null;
  });
}

// --- Mover, girar, Z -------------------------------------------------------------------------------

export async function translate(input: ProcessLayer, opts: { dx?: number; dy?: number; dz?: number }, ctx: ProcessContext = {}): Out {
  const frame = frameOf(input);
  const map = (p: Position): Position => {
    const xy = frame.fwd(p);
    const z = zOf(p);
    return frame.invZ(xy[0] + (opts.dx ?? 0), xy[1] + (opts.dy ?? 0), z !== undefined ? z + (opts.dz ?? 0) : opts.dz ? opts.dz : undefined);
  };
  return mapFeatures(input, ctx, (f) => ({ geometry: mapGeometry(f.geometry, map), properties: { ...f.properties } }));
}

/** Gira cada entidad `angle` grados en sentido horario alrededor de su centroide (o del centro de la capa). */
export async function rotate(input: ProcessLayer, opts: { angle: number; anchor?: 'feature' | 'layer' }, ctx: ProcessContext = {}): Out {
  const frame = frameOf(input);
  const a = (-opts.angle * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  const layerCenter = centroidXY({ type: 'GeometryCollection', geometries: input.features.map((f) => f.geometry) }, frame);
  return mapFeatures(input, ctx, (f) => {
    const c = opts.anchor === 'layer' ? layerCenter : centroidXY(f.geometry, frame);
    if (!c) return { geometry: f.geometry, properties: { ...f.properties } };
    const map = (p: Position): Position => {
      const [x, y] = frame.fwd(p);
      const dx = x - c[0];
      const dy = y - c[1];
      return frame.invZ(c[0] + dx * cos - dy * sin, c[1] + dx * sin + dy * cos, zOf(p));
    };
    return { geometry: mapGeometry(f.geometry, map), properties: { ...f.properties } };
  });
}

function mapGeometry(g: Geometry, fn: (p: Position) => Position): Geometry {
  switch (g.type) {
    case 'Point':
      return { type: 'Point', coordinates: fn(g.coordinates) };
    case 'MultiPoint':
    case 'LineString':
      return { type: g.type, coordinates: g.coordinates.map(fn) } as Geometry;
    case 'MultiLineString':
    case 'Polygon':
      return { type: g.type, coordinates: g.coordinates.map((r) => r.map(fn)) } as Geometry;
    case 'MultiPolygon':
      return { type: 'MultiPolygon', coordinates: g.coordinates.map((p) => p.map((r) => r.map(fn))) };
    case 'GeometryCollection':
      return { type: 'GeometryCollection', geometries: g.geometries.map((x) => mapGeometry(x, fn)) };
  }
}

/** Pone la misma Z en todos los vértices (o la de un campo de cada entidad). */
export async function setZ(input: ProcessLayer, opts: { z?: number; field?: string | null }, ctx: ProcessContext = {}): Out {
  return mapFeatures(input, ctx, (f) => {
    const z = (opts.field ? numeric(f.properties[opts.field]) : null) ?? opts.z ?? 0;
    return { geometry: mapGeometry(f.geometry, (p) => [p[0]!, p[1]!, z]), properties: { ...f.properties } };
  });
}

export async function dropZ(input: ProcessLayer, _opts: object, ctx: ProcessContext = {}): Out {
  return mapFeatures(input, ctx, (f) => ({ geometry: mapGeometry(f.geometry, (p) => [p[0]!, p[1]!]), properties: { ...f.properties } }));
}

// --- Extensión ---------------------------------------------------------------------------------------

/** Rectángulo de la extensión de la capa (en su CRS si es proyectado) con sus medidas. */
export async function extentPolygon(input: ProcessLayer, _opts: object, _ctx: ProcessContext = {}): Out {
  const crs = input.crs ?? 'EPSG:4326';
  const xy = input.features.flatMap((f) => positionsOf(f.geometry)).map((p) => transformPosition([p[0]!, p[1]!], 'EPSG:4326', crs));
  const fields = ['MINX', 'MINY', 'MAXX', 'MAXY', 'CNTX', 'CNTY', 'AREA', 'PERIM', 'HEIGHT', 'WIDTH'].map(num);
  if (!xy.length) return { fields, features: [] };
  const xs = xy.map((p) => p[0]!);
  const ys = xy.map((p) => p[1]!);
  const [x0, y0, x1, y1] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  // Bordes densificados para que el rectángulo del CRS se dibuje bien en el mapa
  const ring: Position[] = [];
  const n = 16;
  const edge = (a: [number, number], b: [number, number]) => {
    for (let i = 0; i < n; i++) ring.push(transformPosition([a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n], crs, 'EPSG:4326'));
  };
  edge([x0, y0], [x1, y0]);
  edge([x1, y0], [x1, y1]);
  edge([x1, y1], [x0, y1]);
  edge([x0, y1], [x0, y0]);
  ring.push([...ring[0]!]);
  const w = x1 - x0;
  const h = y1 - y0;
  const r = (v: number) => round(v, 6);
  return {
    fields,
    features: [{ geometry: { type: 'Polygon', coordinates: [ring] }, properties: { MINX: r(x0), MINY: r(y0), MAXX: r(x1), MAXY: r(y1), CNTX: r((x0 + x1) / 2), CNTY: r((y0 + y1) / 2), AREA: r(w * h), PERIM: r(2 * (w + h)), HEIGHT: r(h), WIDTH: r(w) } }],
  };
}

// --- Poligonizar y dividir con líneas --------------------------------------------------------------

type Seg = [Pair, Pair];

/** Parte los tramos en sus cruces mutuos (en Mercator). */
function node(segs: Seg[]): Seg[] {
  const cuts = segs.map(() => [0, 1]);
  const index = new Index(segs.map(([a, b]) => ({ geometry: { type: 'LineString', coordinates: [toLonLatBox(a), toLonLatBox(b)] } as Geometry })));
  segs.forEach(([a, b], i) => {
    const near = index.box(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1]));
    for (const j of near) {
      if (j <= i) continue;
      const [c, d] = segs[j]!;
      for (const x of segmentIntersections(a, b, c, d, 1e-7)) {
        const ta = projT(a, b, x);
        const tc = projT(c, d, x);
        if (ta > 1e-12 && ta < 1 - 1e-12) cuts[i]!.push(ta);
        if (tc > 1e-12 && tc < 1 - 1e-12) cuts[j]!.push(tc);
      }
    }
  });
  const out: Seg[] = [];
  segs.forEach(([a, b], i) => {
    const ts = [...new Set(cuts[i]!)].sort((x, y) => x - y);
    for (let k = 0; k + 1 < ts.length; k++) {
      const p: Pair = [a[0] + (b[0] - a[0]) * ts[k]!, a[1] + (b[1] - a[1]) * ts[k]!];
      const q: Pair = [a[0] + (b[0] - a[0]) * ts[k + 1]!, a[1] + (b[1] - a[1]) * ts[k + 1]!];
      if (Math.hypot(q[0] - p[0], q[1] - p[1]) > 1e-7) out.push([p, q]);
    }
  });
  return out;
}
// El índice trabaja con cajas: en Mercator sirve igual (solo compara números)
const toLonLatBox = (p: Pair): Position => [p[0], p[1]];
const projT = (a: Pair, b: Pair, x: Pair) => {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  return l2 ? ((x[0] - a[0]) * dx + (x[1] - a[1]) * dy) / l2 : 0;
};

/** Caras cerradas del grafo plano formado por unos tramos (anillos exteriores, sin huecos). */
function faces(segs: Seg[]): Pair[][] {
  const key = (p: Pair) => `${Math.round(p[0] * 1e5)},${Math.round(p[1] * 1e5)}`;
  const nodes = new Map<string, { p: Pair; out: number[] }>();
  const half: Array<{ from: string; to: string; angle: number; used: boolean }> = [];
  const seen = new Set<string>();
  for (const [a, b] of node(segs)) {
    const ka = key(a);
    const kb = key(b);
    if (ka === kb) continue;
    const ek = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
    if (seen.has(ek)) continue;
    seen.add(ek);
    for (const [k, p] of [
      [ka, a],
      [kb, b],
    ] as const)
      if (!nodes.has(k)) nodes.set(k, { p, out: [] });
    const pa = nodes.get(ka)!.p;
    const pb = nodes.get(kb)!.p;
    nodes.get(ka)!.out.push(half.length);
    half.push({ from: ka, to: kb, angle: Math.atan2(pb[1] - pa[1], pb[0] - pa[0]), used: false });
    nodes.get(kb)!.out.push(half.length);
    half.push({ from: kb, to: ka, angle: Math.atan2(pa[1] - pb[1], pa[0] - pb[0]), used: false });
  }
  for (const n of nodes.values()) n.out.sort((x, y) => half[x]!.angle - half[y]!.angle);
  const out: Pair[][] = [];
  for (let start = 0; start < half.length; start++) {
    if (half[start]!.used) continue;
    const ring: Pair[] = [];
    let e = start;
    let guard = 0;
    while (!half[e]!.used && guard++ < half.length + 2) {
      half[e]!.used = true;
      ring.push(nodes.get(half[e]!.from)!.p);
      // En el nodo destino: la siguiente arista en sentido horario desde la de vuelta (cara a la izquierda)
      const n = nodes.get(half[e]!.to)!;
      const back = e ^ 1;
      const pos = n.out.indexOf(back);
      e = n.out[(pos - 1 + n.out.length) % n.out.length]!;
    }
    if (ring.length < 3) continue;
    ring.push([...ring[0]!]);
    const cleaned = dropSpikes(ring);
    // Las caras interiores salen en sentido antihorario (área positiva)
    if (cleaned.length >= 4 && ringArea(cleaned as XY[]) > 1e-9) out.push(cleaned);
  }
  return out;
}

/** Quita los «pinchos» (ida y vuelta por una arista suelta) de un anillo cerrado. */
function dropSpikes(ring: Pair[]): Pair[] {
  const pts = ring.slice(0, -1);
  let changed = true;
  while (changed && pts.length >= 3) {
    changed = false;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[(i - 1 + pts.length) % pts.length]!;
      const c = pts[(i + 1) % pts.length]!;
      if (Math.hypot(a[0] - c[0], a[1] - c[1]) < 1e-7) {
        pts.splice(i, 1);
        pts.splice(i % pts.length, 1);
        changed = true;
        break;
      }
    }
  }
  return pts.length >= 3 ? [...pts, [...pts[0]!]] : [];
}

/** Polígonos de las zonas cerradas que forman las líneas de la capa (sin atributos, o con los campos vacíos). */
export async function polygonize(input: ProcessLayer, opts: { keepFields?: boolean }, ctx: ProcessContext = {}): Out {
  const restorer = new PlanarRestorer();
  const segs: Seg[] = [];
  for (const f of input.features) {
    for (const l of [...linesOf(f.geometry), ...polygonsOf(f.geometry).flat()]) {
      restorer.addSequences([l]);
      const m = l.map((p) => toMercator(p));
      for (let i = 0; i + 1 < m.length; i++) segs.push([[m[i]![0]!, m[i]![1]!], [m[i + 1]![0]!, m[i + 1]![1]!]]);
    }
  }
  ctx.onProgress?.(0.1);
  await new Promise((r) => setTimeout(r, 0));
  const rings = faces(segs);
  // Una cara que contiene otra entera (de otra parte de la red) la tiene como hueco
  const polys: Pair[][][] = rings.map((r) => [r]);
  const out: ProcessFeature[] = [];
  const empty = Object.fromEntries(input.fields.map((f) => [f.name, null]));
  await eachTicked(polys, ctx, (p, i) => {
    let mp: XY[][][] = [p as XY[][]];
    for (let j = 0; j < rings.length; j++) {
      if (j === i) continue;
      const r = rings[j]!;
      if (Math.abs(ringArea(r as XY[])) < Math.abs(ringArea(p[0] as XY[])) && r.every((q) => inRing(q as XY, p[0] as XY[]) || p[0]!.some((v) => Math.hypot(v[0] - q[0], v[1] - q[1]) < 1e-7)) && !r.every((q) => p[0]!.some((v) => Math.hypot(v[0] - q[0], v[1] - q[1]) < 1e-7))) {
        const shared = r.some((q) => p[0]!.some((v) => Math.hypot(v[0] - q[0], v[1] - q[1]) < 1e-7));
        if (!shared) mp = boolOp('difference', mp, [[r as XY[]]]);
      }
    }
    const g = restorer.fromPlanar(mp as PcMultiPolygon);
    if (g) out.push({ geometry: g, properties: opts.keepFields ? { ...empty } : {} });
  });
  return { fields: opts.keepFields ? copyFields(input.fields) : [], features: out };
}

/** Divide líneas y polígonos por las líneas (o bordes) de otra capa. */
export async function splitWithLines(input: ProcessLayer, lines: ProcessLayer, _opts: object, ctx: ProcessContext = {}): Out {
  const index = new Index(lines.features);
  const planar = new Planar(input.features, lines.features);
  return mapFeatures(input, ctx, (f) => {
    const cutters = index.near(f.geometry).flatMap((k) => [...linesOf(lines.features[k]!.geometry), ...polygonsOf(lines.features[k]!.geometry).flat()]);
    if (!cutters.length) return { geometry: f.geometry, properties: { ...f.properties } };
    const fam = familyOf(f.geometry);
    if (fam === 'line') {
      const cm = cutters.flatMap((l) => {
        const m = l.map((p) => toMercator(p));
        return m.slice(1).map((b, i) => [[m[i]![0]!, m[i]![1]!], [b[0]!, b[1]!]] as Seg);
      });
      return linesOf(f.geometry).flatMap((l) => splitLineAt(l, cm).map((part) => ({ geometry: { type: 'LineString', coordinates: part } as Geometry, properties: { ...f.properties } })));
    }
    if (fam !== 'polygon') return { geometry: f.geometry, properties: { ...f.properties } };
    // Polígono: los tramos de corte que caen dentro y el borde forman un grafo; sus caras son los trozos
    const mp = planar.of(f.geometry);
    const chords = cutters.flatMap((l) => clipLineToPolygon(l, mp, true));
    if (!chords.length) return { geometry: f.geometry, properties: { ...f.properties } };
    const restorer = planar.restorer;
    chords.forEach((c) => restorer.addSequences([c]));
    const segs: Seg[] = [];
    for (const r of mp.flat()) for (let i = 0; i + 1 < r.length; i++) segs.push([r[i]!, r[i + 1]!]);
    for (const c of chords) {
      const m = c.map((p) => toMercator(p));
      for (let i = 0; i + 1 < m.length; i++) segs.push([[m[i]![0]!, m[i]![1]!], [m[i + 1]![0]!, m[i + 1]![1]!]]);
    }
    const pieces = faces(segs)
      .map((r) => boolOp('intersection', [[r as XY[]]], mp as XY[][][]))
      .filter((p) => polysArea(p) > 1e-6);
    if (pieces.length < 2) return { geometry: f.geometry, properties: { ...f.properties } };
    return pieces.flatMap((p) => {
      const g = planar.back(p as PcMultiPolygon);
      return g ? [{ geometry: g, properties: { ...f.properties } }] : [];
    });
  });
}

/** Corta una línea (lon/lat) en los puntos donde la cruzan unos tramos en Mercator. */
function splitLineAt(line: Position[], cutters: Seg[]): Position[][] {
  const m = line.map((p) => toMercator(p));
  const parts: Position[][] = [[[...line[0]!]]];
  for (let i = 0; i + 1 < line.length; i++) {
    const a: Pair = [m[i]![0]!, m[i]![1]!];
    const b: Pair = [m[i + 1]![0]!, m[i + 1]![1]!];
    const ts = cutters
      .flatMap(([c, d]) => segmentIntersections(a, b, c, d, 1e-7).map((x) => projT(a, b, x)))
      .filter((t) => t > 1e-9 && t < 1 - 1e-9)
      .sort((x, y) => x - y);
    for (const t of ts) {
      const p = interpolateLL(line[i]!, line[i + 1]!, a, b, t);
      parts[parts.length - 1]!.push(p);
      parts.push([[...p]]);
    }
    // Cortes justo en el vértice siguiente (salvo el final)
    const atEnd = i + 2 < line.length && cutters.some(([c, d]) => segmentIntersections(c, d, b, b, 1e-7).length > 0);
    parts[parts.length - 1]!.push([...line[i + 1]!]);
    if (atEnd) parts.push([[...line[i + 1]!]]);
  }
  return parts.filter((p) => p.length >= 2);
}

function interpolateLL(a: Position, b: Position, ma: Pair, mb: Pair, t: number): Position {
  const z = lerpZ(a, b, t);
  const R = 6378137;
  const x = ma[0] + (mb[0] - ma[0]) * t;
  const y = ma[1] + (mb[1] - ma[1]) * t;
  const lon = (x / R) * (180 / Math.PI);
  const lat = (2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) * (180 / Math.PI);
  return z === undefined ? [lon, lat] : [lon, lat, z];
}

export { hull, polysPerimeter, freeName };
