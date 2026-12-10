import type { Geometry, Position } from 'geojson';
import RBush from 'rbush';
import { bufferDissolved, bufferGeometry, unionAll } from '../edit/buffer.js';
import { clipping, PlanarRestorer, type Pair, type PcMultiPolygon } from '../edit/planar.js';
import { bbox, fromMercator, geometryFamily, pointInRing, toMercator } from '../geom/coords.js';
import type { FieldDef } from '../types.js';

/**
 * Geoprocesos sobre capas enteras (como el menú «Vectorial › Herramientas de geoproceso» de QGIS):
 * zona de influencia, cortar, diferencia, intersección, unión, diferencia simétrica, disolver,
 * envolvente convexa y eliminar polígonos seleccionados.
 *
 * Son funciones puras sobre entidades GeoJSON (lon/lat). Las operaciones se hacen en Web Mercator
 * (metros, plano) y los vértices originales se recuperan exactamente, con su Z. Trabajan por
 * entidades y ceden el hilo cada pocos milisegundos para informar del progreso y poder cancelarse.
 */

export type GeoprocessId = 'buffer' | 'clip' | 'difference' | 'intersection' | 'union' | 'symdifference' | 'dissolve' | 'convexhull' | 'eliminate';

export interface ProcessFeature {
  geometry: Geometry;
  properties: Record<string, unknown>;
}

export interface ProcessLayer {
  fields: FieldDef[];
  features: ProcessFeature[];
}

export interface ProcessOutput {
  fields: FieldDef[];
  features: ProcessFeature[];
}

export interface ProcessContext {
  signal?: AbortSignal;
  /** Fracción hecha (0–1). */
  onProgress?: (fraction: number) => void;
}

/** Proceso cancelado con `AbortSignal`. */
export class ProcessCancelled extends Error {
  constructor() {
    super('Proceso cancelado');
    this.name = 'AbortError';
  }
}

/** Qué capas admite cada proceso: tipos de geometría de la capa de entrada y de la de superposición. */
export const GEOPROCESSES: ReadonlyArray<{ id: GeoprocessId; input: Array<'Point' | 'LineString' | 'Polygon'>; overlay?: Array<'Polygon'> }> = [
  { id: 'buffer', input: ['Point', 'LineString', 'Polygon'] },
  { id: 'clip', input: ['Point', 'LineString', 'Polygon'], overlay: ['Polygon'] },
  { id: 'difference', input: ['Point', 'LineString', 'Polygon'], overlay: ['Polygon'] },
  { id: 'intersection', input: ['Point', 'LineString', 'Polygon'], overlay: ['Polygon'] },
  { id: 'union', input: ['Polygon'], overlay: ['Polygon'] },
  { id: 'symdifference', input: ['Polygon'], overlay: ['Polygon'] },
  { id: 'dissolve', input: ['Point', 'LineString', 'Polygon'] },
  { id: 'convexhull', input: ['Point', 'LineString', 'Polygon'] },
  { id: 'eliminate', input: ['Polygon'] },
];

// --- Progreso y cancelación ----------------------------------------------------------------------

/** Cede el hilo cada ~30 ms para no congelar la pantalla; informa del progreso y atiende la cancelación. */
class Ticker {
  private last = now();
  constructor(
    private readonly ctx: ProcessContext,
    private readonly total: number,
    private readonly from = 0,
    private readonly span = 1,
  ) {}

  async step(done: number): Promise<void> {
    if (this.ctx.signal?.aborted) throw new ProcessCancelled();
    if (now() - this.last < 30) return;
    this.ctx.onProgress?.(this.from + this.span * Math.min(1, done / Math.max(1, this.total)));
    await new Promise((r) => setTimeout(r, 0));
    this.last = now();
    if (this.ctx.signal?.aborted) throw new ProcessCancelled();
  }
}
const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

// --- Geometría plana -----------------------------------------------------------------------------

const isPolygon = (g: Geometry) => g.type === 'Polygon' || g.type === 'MultiPolygon';
const linesOf = (g: Geometry): Position[][] => (g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : []);
const pointsOf = (g: Geometry): Position[] => (g.type === 'Point' ? [g.coordinates] : g.type === 'MultiPoint' ? g.coordinates : []);

function linesGeometry(parts: Position[][]): Geometry | null {
  const ok = parts.filter((p) => p.length >= 2);
  if (!ok.length) return null;
  return ok.length === 1 ? { type: 'LineString', coordinates: ok[0]! } : { type: 'MultiLineString', coordinates: ok };
}
function pointsGeometry(points: Position[]): Geometry | null {
  if (!points.length) return null;
  return points.length === 1 ? { type: 'Point', coordinates: points[0]! } : { type: 'MultiPoint', coordinates: points };
}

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
class Index {
  private readonly tree = new RBush<{ minX: number; minY: number; maxX: number; maxY: number; i: number }>();
  constructor(features: ProcessFeature[]) {
    this.tree.load(
      features.flatMap((f, i) => {
        const b = bbox(f.geometry);
        return b ? [{ minX: b[0], minY: b[1], maxX: b[2], maxY: b[3], i }] : [];
      }),
    );
  }
  near(g: Geometry): number[] {
    const b = bbox(g);
    if (!b) return [];
    return this.tree
      .search({ minX: b[0], minY: b[1], maxX: b[2], maxY: b[3] })
      .map((x) => x.i)
      .sort((a, c) => a - c);
  }
}

/** Geometrías planas en caché y recuperación de los vértices originales (con Z). */
class Planar {
  readonly restorer = new PlanarRestorer();
  private readonly cache = new Map<Geometry, PcMultiPolygon>();
  constructor(...layers: ProcessFeature[][]) {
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
  if (isPolygon(g)) return planar.back(keepInside ? clipping.intersection(planar.of(g), mask) : clipping.difference(planar.of(g), mask));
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

// --- Campos combinados (intersección, unión) -----------------------------------------------------

/**
 * Campos de la entrada seguidos de los de la superposición; si un nombre ya existe, se le añade
 * `_2` (o `_3`…), como QGIS. Devuelve también cómo pasar las propiedades de cada lado.
 */
export function combineFields(a: FieldDef[], b: FieldDef[]): { fields: FieldDef[]; bNames: Map<string, string> } {
  const used = new Set(a.map((f) => f.name.toLowerCase()));
  const bNames = new Map<string, string>();
  const fields = [...a.map((f) => ({ ...f }))];
  for (const f of b) {
    let name = f.name;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${f.name}_${n}`;
    used.add(name.toLowerCase());
    bNames.set(f.name, name);
    fields.push({ ...f, name });
  }
  return { fields, bNames };
}

function combined(a: FieldDef[], b: FieldDef[]) {
  const { fields, bNames } = combineFields(a, b);
  const props = (pa: Record<string, unknown> | null, pb: Record<string, unknown> | null): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const f of a) out[f.name] = pa ? (pa[f.name] ?? null) : null;
    for (const f of b) out[bNames.get(f.name)!] = pb ? (pb[f.name] ?? null) : null;
    return out;
  };
  return { fields, props };
}

// --- Procesos ------------------------------------------------------------------------------------

/** Zona de influencia de cada entidad (o de todas fundidas en una, sin atributos). */
export async function bufferLayer(input: ProcessLayer, opts: { distance: number; segments?: number; dissolve?: boolean }, ctx: ProcessContext = {}): Promise<ProcessOutput> {
  const segments = Math.max(8, Math.min(256, Math.round(opts.segments ?? 32)));
  if (opts.dissolve) {
    ctx.onProgress?.(0);
    await new Promise((r) => setTimeout(r, 0));
    const g = bufferDissolved(input.features.map((f) => f.geometry), opts.distance, segments);
    return { fields: [], features: g ? [{ geometry: g, properties: {} }] : [] };
  }
  const tick = new Ticker(ctx, input.features.length);
  const out: ProcessFeature[] = [];
  for (const [i, f] of input.features.entries()) {
    await tick.step(i);
    const g = bufferGeometry(f.geometry, opts.distance, segments);
    if (g) out.push({ geometry: g, properties: { ...f.properties } });
  }
  return { fields: input.fields.map((f) => ({ ...f })), features: out };
}

/** Cortar (`keepInside`) o diferencia: la parte de cada entidad dentro (o fuera) de los polígonos de la superposición. */
export async function maskLayer(input: ProcessLayer, overlay: ProcessLayer, keepInside: boolean, ctx: ProcessContext = {}): Promise<ProcessOutput> {
  const masks = overlay.features.filter((f) => isPolygon(f.geometry));
  const index = new Index(masks);
  const planar = new Planar(input.features, masks);
  const tick = new Ticker(ctx, input.features.length);
  const out: ProcessFeature[] = [];
  for (const [i, f] of input.features.entries()) {
    await tick.step(i);
    const near = index.near(f.geometry).map((k) => masks[k]!.geometry);
    if (!near.length) {
      if (!keepInside) out.push({ geometry: f.geometry, properties: { ...f.properties } });
      continue;
    }
    const g = maskGeometry(f.geometry, planar.union(near), keepInside, planar);
    if (g) out.push({ geometry: g, properties: { ...f.properties } });
  }
  return { fields: input.fields.map((f) => ({ ...f })), features: out };
}

/** Intersección: cada trozo común de una entidad de la entrada y un polígono de la superposición, con los atributos de los dos. */
export async function intersectLayers(input: ProcessLayer, overlay: ProcessLayer, ctx: ProcessContext = {}): Promise<ProcessOutput> {
  const masks = overlay.features.filter((f) => isPolygon(f.geometry));
  const index = new Index(masks);
  const planar = new Planar(input.features, masks);
  const { fields, props } = combined(input.fields, overlay.fields);
  const tick = new Ticker(ctx, input.features.length);
  const out: ProcessFeature[] = [];
  for (const [i, f] of input.features.entries()) {
    await tick.step(i);
    for (const k of index.near(f.geometry)) {
      const m = masks[k]!;
      const g = maskGeometry(f.geometry, planar.of(m.geometry), true, planar);
      if (g) out.push({ geometry: g, properties: props(f.properties, m.properties) });
    }
  }
  return { fields, features: out };
}

/**
 * Unión (`symmetric: false`): los trozos comunes con los atributos de los dos y lo que solo está en
 * una capa con los suyos. Diferencia simétrica (`symmetric: true`): solo lo que no se solapa.
 */
export async function unionLayers(input: ProcessLayer, overlay: ProcessLayer, symmetric: boolean, ctx: ProcessContext = {}): Promise<ProcessOutput> {
  const a = input.features.filter((f) => isPolygon(f.geometry));
  const b = overlay.features.filter((f) => isPolygon(f.geometry));
  const ia = new Index(a);
  const ib = new Index(b);
  const planar = new Planar(a, b);
  const { fields, props } = combined(input.fields, overlay.fields);
  const tick = new Ticker(ctx, a.length + b.length);
  const out: ProcessFeature[] = [];
  const push = (mp: PcMultiPolygon, p: Record<string, unknown>) => {
    const g = planar.back(mp);
    if (g) out.push({ geometry: g, properties: p });
  };
  for (const [i, f] of a.entries()) {
    await tick.step(i);
    const near = ib.near(f.geometry).map((k) => b[k]!);
    if (!symmetric) for (const m of near) push(clipping.intersection(planar.of(f.geometry), planar.of(m.geometry)), props(f.properties, m.properties));
    push(near.length ? clipping.difference(planar.of(f.geometry), planar.union(near.map((m) => m.geometry))) : planar.of(f.geometry), props(f.properties, null));
  }
  for (const [i, f] of b.entries()) {
    await tick.step(a.length + i);
    const near = ia.near(f.geometry).map((k) => a[k]!.geometry);
    push(near.length ? clipping.difference(planar.of(f.geometry), planar.union(near)) : planar.of(f.geometry), props(null, f.properties));
  }
  return { fields, features: out };
}

/**
 * Disolver: funde las entidades con los mismos valores en `fields` (todas si no hay campos). Los
 * polígonos se unen; las líneas y los puntos se agrupan en multilíneas y multipuntos. `separate`
 * deja cada parte separada como una entidad. El resultado tiene los campos del grupo y el número de
 * entidades fundidas (`countField`).
 */
export async function dissolveLayer(input: ProcessLayer, opts: { fields?: string[]; separate?: boolean; countField?: string }, ctx: ProcessContext = {}): Promise<ProcessOutput> {
  const keys = (opts.fields ?? []).filter((n) => input.fields.some((f) => f.name === n));
  const groups = new Map<string, { props: Record<string, unknown>; feats: ProcessFeature[] }>();
  for (const f of input.features) {
    const family = geometryFamily(f.geometry);
    if (!family) continue;
    const props = Object.fromEntries(keys.map((k) => [k, f.properties[k] ?? null]));
    const key = JSON.stringify([family, ...keys.map((k) => props[k])]);
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { props, feats: [] }));
    g.feats.push(f);
  }
  const planar = new Planar(input.features);
  const tick = new Ticker(ctx, groups.size);
  const countField = opts.countField ?? 'count';
  const out: ProcessFeature[] = [];
  let i = 0;
  for (const { props, feats } of groups.values()) {
    await tick.step(i++);
    const first = feats[0]!.geometry;
    let geom: Geometry | null;
    if (isPolygon(first)) geom = planar.back(planar.union(feats.map((f) => f.geometry)));
    else if (first.type === 'LineString' || first.type === 'MultiLineString') geom = linesGeometry(feats.flatMap((f) => linesOf(f.geometry)));
    else geom = pointsGeometry(feats.flatMap((f) => pointsOf(f.geometry)));
    if (!geom) continue;
    const parts = opts.separate ? singleParts(geom) : [geom];
    for (const g of parts) out.push({ geometry: g, properties: { ...props, [countField]: feats.length } });
  }
  const fields: FieldDef[] = [...keys.map((k) => ({ ...input.fields.find((f) => f.name === k)! })), { name: countField, type: 'integer' }];
  return { fields, features: out };
}

/** Partes sueltas de una geometría múltiple. */
export function singleParts(g: Geometry): Geometry[] {
  if (g.type === 'MultiPolygon') return g.coordinates.map((c) => ({ type: 'Polygon', coordinates: c }));
  if (g.type === 'MultiLineString') return g.coordinates.map((c) => ({ type: 'LineString', coordinates: c }));
  if (g.type === 'MultiPoint') return g.coordinates.map((c) => ({ type: 'Point', coordinates: c }));
  if (g.type === 'GeometryCollection') return g.geometries.flatMap(singleParts);
  return [g];
}

/** Envolvente convexa (cadena monótona) de unos puntos, como anillo cerrado; `null` si no tiene área. */
function hull(points: Position[]): Position[] | null {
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

const allPositions = (g: Geometry): Position[] =>
  g.type === 'Point' ? [g.coordinates] : g.type === 'MultiPoint' || g.type === 'LineString' ? g.coordinates : g.type === 'MultiLineString' || g.type === 'Polygon' ? g.coordinates.flat() : g.type === 'MultiPolygon' ? g.coordinates.flat(2) : g.type === 'GeometryCollection' ? g.geometries.flatMap(allPositions) : [];

/** Envolvente convexa de cada entidad (o una sola de todas, sin atributos). Las que no tienen área se omiten. */
export async function convexHullLayer(input: ProcessLayer, opts: { all?: boolean }, ctx: ProcessContext = {}): Promise<ProcessOutput> {
  if (opts.all) {
    const ring = hull(input.features.flatMap((f) => allPositions(f.geometry)));
    return { fields: [], features: ring ? [{ geometry: { type: 'Polygon', coordinates: [ring] }, properties: {} }] : [] };
  }
  const tick = new Ticker(ctx, input.features.length);
  const out: ProcessFeature[] = [];
  for (const [i, f] of input.features.entries()) {
    await tick.step(i);
    const ring = hull(allPositions(f.geometry));
    if (ring) out.push({ geometry: { type: 'Polygon', coordinates: [ring] }, properties: { ...f.properties } });
  }
  return { fields: input.fields.map((f) => ({ ...f })), features: out };
}

/** Con qué vecino se funde cada polígono eliminado: el del borde común más largo, el de mayor área o el de menor. */
export type EliminateMode = 'boundary' | 'largest' | 'smallest';

const perimeter = (mp: PcMultiPolygon) => mp.reduce((s, poly) => s + poly.reduce((t, r) => t + r.slice(1).reduce((u, p, i) => u + Math.hypot(p[0] - r[i]![0], p[1] - r[i]![1]), 0), 0), 0);
const planarArea = (mp: PcMultiPolygon) =>
  mp.reduce((s, poly) => s + poly.reduce((t, r, k) => t + (k ? -1 : 1) * Math.abs(r.reduce((u, p, i) => (i ? u + r[i - 1]![0] * p[1] - p[0] * r[i - 1]![1] : u), 0) / 2), 0), 0);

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
  const planar = new Planar(polys.map((p) => ({ geometry: p.geometry, properties: {} })), remove.map((p) => ({ geometry: p.geometry, properties: {} })));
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
  const order = remove.filter((r) => isPolygon(r.geometry)).map((r) => ({ id: r.id, mp: planar.of(r.geometry) })).sort((x, y) => planarArea(x.mp) - planarArea(y.mp));
  const tick = new Ticker(ctx, order.length);
  for (const [i, r] of order.entries()) {
    await tick.step(i);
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
      continue;
    }
    current.set(best.id, best.union);
    tree.remove(boxes.get(best.id)!, (a, b) => a.id === b.id);
    const nb = boxOf(best.union, best.id);
    boxes.set(best.id, nb);
    tree.insert(nb);
    updated.add(best.id);
    merged.push(r.id);
  }
  const out = new Map<string, Geometry>();
  for (const id of updated) {
    const g = planar.back(current.get(id)!);
    if (g) out.set(id, g);
  }
  return { updated: out, merged, left };
}
