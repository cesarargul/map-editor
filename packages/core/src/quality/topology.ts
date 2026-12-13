import type { Geometry, Position } from 'geojson';
import { fromMercator, getSegments, getVertex, getVertices, insertVertex, linearParts, setVertex, toMercator, type VertexPath } from '../geom/coords.js';
import { pointNode, segmentNodes } from '../topology/noding.js';
import { tr } from '../messages/index.js';
import { formatNumber } from '../i18n.js';
import { checkPolygons, type PolygonFix } from './polygons.js';

/**
 * Reglas de topología de la validación, que comparan cada entidad con las de las capas con las que
 * forma nodo (reglas de topología por capa):
 * - `missing-node`: dos tramos se cruzan, se tocan o se superponen sin un vértice común.
 * - `dangle`: el extremo de una línea se queda corto (a menos de la distancia de extremo suelto de
 *   otra línea o del contorno de un polígono) o se pasa (cruza otro tramo y sobresale menos de esa
 *   distancia). Un extremo lejos de todo no se marca: es un fondo de saco legítimo.
 * - `point-off-line`: un punto a menos de esa distancia de una línea sin tocarla.
 * - `z-mismatch`: un nodo en planta (vértices coincidentes) en el que llega el extremo de una línea
 *   con una cota distinta de la de los demás vértices. Si ninguno de los vértices es un extremo (dos
 *   tramos que pasan uno sobre otro) es un paso a distinto nivel y no se marca.
 * Las distancias se miden en metros (Web Mercator corregido con la latitud).
 */

type XY = [number, number];
type Box = { minX: number; minY: number; maxX: number; maxY: number };

export interface TopoSegment {
  layerId: string;
  featureId: string;
  a: Position;
  b: Position;
}

/** Lo que las reglas necesitan del editor: qué capas forman nodo y el índice espacial de tramos y vértices. */
export interface TopologySource {
  /** Capas que forman nodo con `layerId` (vacío: la capa no tiene topología). */
  connectedLayers(layerId: string): string[];
  segmentsIn(layerIds: string[], box: Box): TopoSegment[];
  /** Vértices de esas capas dentro de la caja; `isEndpoint`: extremo de una línea abierta; `point`: de una entidad de punto. */
  verticesIn(layerIds: string[], box: Box): Array<{ layerId: string; featureId: string; coord: Position; path?: VertexPath; isEndpoint?: boolean; point?: boolean }>;
  /** Entidades de punto (Point y MultiPoint) de esas capas dentro de la caja: una por posición. */
  pointsIn(layerIds: string[], box: Box): Array<{ layerId: string; featureId: string; coord: Position }>;
  /** Distancia (m) por debajo de la cual dos vértices son el mismo nodo. */
  nodeTolerance(): number;
  /** Geometría actual de una entidad (`null` si no existe o está borrada). */
  geometryOf(layerId: string, featureId: string): Geometry | null;
}

export interface FeatureKey {
  layerId: string;
  featureId: string;
}

export type TopoFix =
  | { rule: 'missing-node'; coord: Position }
  | { rule: 'dangle'; kind: 'under' | 'over'; prefix: number[]; end: 'start' | 'end'; from: Position; target: FeatureKey }
  | { rule: 'point-off-line'; path: number[]; from: Position; target: FeatureKey }
  /** `others`: los demás vértices del nodo, con su cota y si son extremo al detectarlo (para una capa bloqueada, se usa esa cota). */
  | { rule: 'z-mismatch'; path: number[]; from: Position; others: Array<{ target: FeatureKey; path: number[]; z: number; endpoint: boolean }> }
  | PolygonFix;

export interface TopoFinding {
  rule: 'missing-node' | 'dangle' | 'point-off-line' | 'z-mismatch' | 'polygon-overlap' | 'polygon-gap';
  key: string;
  location: Position;
  path?: VertexPath;
  part?: number[];
  message: string;
  fix: TopoFix;
  /** Zona afectada (solapes y huecos). */
  area?: Geometry;
}

export interface TopoCheckOptions {
  /** Distancia de extremo suelto (m). */
  dangleDistance: number;
  /** Diferencia de cota (m) a partir de la cual dos tramos que se cruzan en planta no forman nodo (un paso a distinto nivel). */
  zTolerance: number;
  missingNode: boolean;
  dangle: boolean;
  pointOffLine: boolean;
  zMismatch: boolean;
  polygonOverlap: boolean;
  polygonGap: boolean;
  /** Ancho máximo de hueco entre polígonos (m). */
  maxGapWidth: number;
}

/** Máximo de nodos que faltan que se notifican por entidad. */
const MAX_NODES = 50;
/** Ángulo máximo (grados) entre la dirección de la línea y el punto más cercano para considerar que se queda corta (no una línea paralela al lado). */
const MAX_AHEAD_ANGLE = 80;

const sub = (a: XY, b: XY): XY => [a[0] - b[0], a[1] - b[1]];
const cross = (a: XY, b: XY) => a[0] * b[1] - a[1] * b[0];
const dot = (a: XY, b: XY) => a[0] * b[0] + a[1] * b[1];
const merc = (p: Position): XY => {
  const m = toMercator(p);
  return [m[0]!, m[1]!];
};
/** Unidades de Web Mercator por metro a la latitud de `p`. */
const scale = (p: Position) => 1 / Math.max(0.01, Math.cos((p[1]! * Math.PI) / 180));
/** Distancia en planta (m) entre dos posiciones cercanas. */
export const metres = (a: Position, b: Position) => {
  const pa = merc(a);
  const pb = merc(b);
  return Math.hypot(pa[0] - pb[0], pa[1] - pb[1]) / scale(a);
};
const samePrefix = (path: VertexPath, prefix: number[]) => path.length === prefix.length + 1 && prefix.every((v, i) => path[i] === v);
export const featureKey = (layerId: string, featureId: string) => layerId + '\u0000' + featureId;
const fmtM = (v: number) => `${formatNumber(v, { maximumFractionDigits: v < 0.1 ? 3 : 2 })} m`;

/** Caja (lon/lat) de `m` metros alrededor de un punto. */
export function metreBox(c: Position, m: number): Box {
  const dLat = m / 111_320 + 1e-12;
  const dLon = dLat / Math.max(0.01, Math.cos((c[1]! * Math.PI) / 180));
  return { minX: c[0]! - dLon, minY: c[1]! - dLat, maxX: c[0]! + dLon, maxY: c[1]! + dLat };
}

function segBox(a: Position, b: Position, m: number): Box {
  const p = metreBox(a, m);
  const q = metreBox(b, m);
  return { minX: Math.min(p.minX, q.minX), minY: Math.min(p.minY, q.minY), maxX: Math.max(p.maxX, q.maxX), maxY: Math.max(p.maxY, q.maxY) };
}

/** Proyección de `p` sobre el tramo `a`–`b`, recortada al tramo: parámetro, punto y distancia (unidades Mercator). */
function project(p: XY, a: XY, b: XY): { t: number; q: XY; dist: number } {
  const ab = sub(b, a);
  const len2 = dot(ab, ab);
  const t = len2 > 0 ? Math.max(0, Math.min(1, dot(sub(p, a), ab) / len2)) : 0;
  const q: XY = [a[0] + ab[0] * t, a[1] + ab[1] * t];
  return { t, q, dist: Math.hypot(p[0] - q[0], p[1] - q[1]) };
}

/** Cota a lo largo del tramo (interpolada si sus dos extremos tienen Z; la del extremo si `t` es 0 o 1). */
function zAt(a: Position, b: Position, t: number): number | undefined {
  const za = a[2];
  const zb = b[2];
  if (za !== undefined && zb !== undefined) return za + (zb - za) * t;
  return t <= 0 ? za : t >= 1 ? zb : undefined;
}

/** Punto del tramo en `t` (lon/lat), con la cota interpolada del tramo si la tiene. */
function pointOn(a: Position, b: Position, t: number): Position {
  if (t <= 0) return [...a];
  if (t >= 1) return [...b];
  const pa = merc(a);
  const pb = merc(b);
  const ll = fromMercator([pa[0] + (pb[0] - pa[0]) * t, pa[1] + (pb[1] - pa[1]) * t]);
  const z = zAt(a, b, t);
  return z === undefined ? [ll[0]!, ll[1]!] : [ll[0]!, ll[1]!, z];
}

/** Cota del tramo en el punto de él más cercano a `p`. */
function zOnSegment(p: Position, a: Position, b: Position): number | undefined {
  return zAt(a, b, project(merc(p), merc(a), merc(b)).t);
}

/** Distancia (m) de `p` al tramo. */
function distToSegment(p: Position, a: Position, b: Position): number {
  return project(merc(p), merc(a), merc(b)).dist / scale(p);
}

/** Corte de dos tramos (incluidos sus extremos): parámetro en cada uno, o `null` si no se cortan o son paralelos. */
function intersect(p0: XY, p1: XY, q0: XY, q1: XY): { t: number; u: number } | null {
  const r = sub(p1, p0);
  const s = sub(q1, q0);
  const d = cross(r, s);
  if (Math.abs(d) <= 1e-12 * Math.hypot(...r) * Math.hypot(...s)) return null;
  const w = sub(q0, p0);
  const t = cross(w, s) / d;
  const u = cross(w, r) / d;
  const e = 1e-9;
  if (t < -e || t > 1 + e || u < -e || u > 1 + e) return null;
  return { t: Math.max(0, Math.min(1, t)), u: Math.max(0, Math.min(1, u)) };
}

/** Los dos puntos tienen cota y difieren más que la tolerancia (se cruzan a distinto nivel). */
const zApart = (a: number | undefined, b: number | undefined, tol: number) => a !== undefined && b !== undefined && Math.abs(a - b) > tol;

export interface TopoCheckResult {
  findings: TopoFinding[];
  /** Entidades consultadas (claves `featureKey`): si cambian, hay que volver a comprobar esta. */
  neighbors: Set<string>;
}

/** Comprueba los cruces sin nodo y los extremos sueltos de una entidad. */
export function checkTopology(layerId: string, featureId: string, geometry: Geometry | null, src: TopologySource, opts: TopoCheckOptions): TopoCheckResult {
  const findings: TopoFinding[] = [];
  const neighbors = new Set<string>();
  const result = { findings, neighbors };
  if (!geometry || (!opts.missingNode && !opts.dangle && !opts.pointOffLine && !opts.zMismatch && !opts.polygonOverlap && !opts.polygonGap)) return result;
  const layers = src.connectedLayers(layerId);
  if (!layers.length) return result;
  const tol = src.nodeTolerance();
  const others = <T extends { layerId: string; featureId: string }>(items: T[]): T[] =>
    items.filter((s) => {
      if (s.layerId === layerId && s.featureId === featureId) return false;
      neighbors.add(featureKey(s.layerId, s.featureId));
      return true;
    });
  const ownSegments = getSegments(geometry);

  // Punto cerca de una línea (o del contorno de un polígono) sin tocarla
  if (opts.pointOffLine && (geometry.type === 'Point' || geometry.type === 'MultiPoint')) {
    const pts = geometry.type === 'Point' ? [{ path: [] as number[], c: geometry.coordinates }] : geometry.coordinates.map((c, i) => ({ path: [i], c }));
    for (const { path, c } of pts) {
      if (c.length < 2) continue;
      const near = others(src.segmentsIn(layers, metreBox(c, Math.max(tol, opts.dangleDistance))));
      let best: { d: number; target: FeatureKey } | null = null;
      for (const o of near) {
        const d = distToSegment(c, o.a, o.b);
        if (!best || d < best.d) best = { d, target: { layerId: o.layerId, featureId: o.featureId } };
      }
      if (!best || best.d <= tol || best.d > opts.dangleDistance) continue;
      findings.push({
        rule: 'point-off-line',
        key: `p:${path.join(',')}`,
        location: [...c],
        path,
        message: tr('core.issue.pointOffLine', { d: fmtM(best.d) }),
        fix: { rule: 'point-off-line', path, from: [...c], target: best.target },
      });
    }
  }
  // Solapes y huecos entre polígonos
  if (opts.polygonOverlap || opts.polygonGap) {
    for (const p of checkPolygons(layerId, featureId, geometry, src, { overlap: opts.polygonOverlap, gap: opts.polygonGap, maxGapWidth: opts.maxGapWidth }, neighbors)) findings.push(p);
  }

  // Extremos de línea que llegan a un nodo con otra cota
  if (opts.zMismatch && geometry.type !== 'Point' && geometry.type !== 'MultiPoint') {
    for (const v of getVertices(geometry)) {
      const z = v.coord[2];
      if (!v.isEndpoint || z === undefined) continue;
      const at = others(src.verticesIn(layers, metreBox(v.coord, tol))).filter((w) => !w.point && w.path && w.coord[2] !== undefined && metres(w.coord, v.coord) <= tol);
      if (!at.some((w) => Math.abs(w.coord[2]! - z) > opts.zTolerance)) continue;
      const zs = at.map((w) => w.coord[2]!);
      const dz = Math.max(...zs.map((o) => Math.abs(o - z)));
      findings.push({
        rule: 'z-mismatch',
        key: `z:${v.path.join(',')}`,
        location: [...v.coord],
        path: v.path,
        message: tr('core.issue.zMismatch', { d: fmtM(dz) }),
        fix: { rule: 'z-mismatch', path: v.path, from: [...v.coord], others: at.map((w) => ({ target: { layerId: w.layerId, featureId: w.featureId }, path: w.path!, z: w.coord[2]!, endpoint: !!w.isEndpoint })) },
      });
    }
  }

  // Puntos en los que la línea se pasa: el cruce ya se notifica como extremo suelto
  const overshoots: Position[] = [];

  if (opts.dangle) {
    const D = opts.dangleDistance;
    for (const part of linearParts(geometry)) {
      const c = part.coords;
      if (part.closed || c.length < 2 || metres(c[0]!, c[c.length - 1]!) <= tol) continue;
      for (const end of ['start', 'end'] as const) {
        const i = end === 'start' ? 0 : c.length - 1;
        const step = end === 'start' ? 1 : -1;
        const E = c[i]!;
        const near = others(src.segmentsIn(layers, metreBox(E, Math.max(tol, D))));
        // Otros tramos de la misma entidad: los de otras partes y los de esta que no empiezan ni acaban en este extremo
        const ownOther = ownSegments.filter((s) => !samePrefix(s.pathA, part.prefix) || (s.pathA[s.pathA.length - 1] !== i && s.pathB[s.pathB.length - 1] !== i));
        const connected =
          near.some((o) => distToSegment(E, o.a, o.b) <= tol) ||
          ownOther.some((o) => distToSegment(E, o.a, o.b) <= tol) ||
          others(src.verticesIn(layers, metreBox(E, tol))).some((v) => metres(v.coord, E) <= tol);
        if (connected) continue;
        const path = [...part.prefix, i];
        const base = { rule: 'dangle' as const, key: `d:${part.prefix.join(',')}:${end}`, location: [...E], path, part: part.prefix };

        // Se pasa: el cruce más cercano al extremo, a lo largo de la línea, a menos de D
        let over: { d: number; at: Position; target: FeatureKey } | null = null;
        let acc = 0;
        for (let j = i; acc <= D; j += step) {
          const k = j + step;
          if (k < 0 || k >= c.length) break;
          const A = c[j]!;
          const B = c[k]!;
          const len = metres(A, B);
          for (const o of others(src.segmentsIn(layers, segBox(A, B, tol)))) {
            const x = intersect(merc(A), merc(B), merc(o.a), merc(o.b));
            if (!x) continue;
            const d = acc + x.t * len;
            if (d <= tol || d > D || (over && d >= over.d)) continue;
            const at = pointOn(A, B, x.t);
            if (zApart(at[2], zAt(o.a, o.b, x.u), opts.zTolerance)) continue;
            over = { d, at, target: { layerId: o.layerId, featureId: o.featureId } };
          }
          if (over) break;
          acc += len;
        }
        if (over) {
          overshoots.push(over.at);
          findings.push({ ...base, message: tr('core.issue.dangleOver', { d: fmtM(over.d) }), fix: { rule: 'dangle', kind: 'over', prefix: part.prefix, end, from: [...E], target: over.target } });
          continue;
        }

        // Se queda corta: el punto más cercano de otro tramo, por delante del extremo (no al lado)
        const e = merc(E);
        const dir = sub(e, merc(c[i + step]!));
        const dirLen = Math.hypot(...dir);
        if (!dirLen) continue;
        const minCos = Math.cos((MAX_AHEAD_ANGLE * Math.PI) / 180);
        const candidates: Array<TopoSegment> = [...near, ...ownSegments.filter((s) => !samePrefix(s.pathA, part.prefix)).map((s) => ({ layerId, featureId, a: s.a, b: s.b }))];
        let under: { d: number; target: FeatureKey } | null = null;
        for (const o of candidates) {
          const pr = project(e, merc(o.a), merc(o.b));
          const d = pr.dist / scale(E);
          if (d > D || (under && d >= under.d)) continue;
          const v = sub(pr.q, e);
          if (dot(dir, v) / (dirLen * Math.hypot(...v)) < minCos) continue;
          under = { d, target: { layerId: o.layerId, featureId: o.featureId } };
        }
        if (under) findings.push({ ...base, message: tr('core.issue.dangleShort', { d: fmtM(under.d) }), fix: { rule: 'dangle', kind: 'under', prefix: part.prefix, end, from: [...E], target: under.target } });
      }
    }
  }

  if (opts.missingNode) {
    const nodes: Position[] = [];
    for (const s of ownSegments) {
      if (nodes.length >= MAX_NODES) break;
      for (const o of others(src.segmentsIn(layers, segBox(s.a, s.b, tol)))) {
        for (const h of segmentNodes({ key: 's', a: s.a, b: s.b, insertPath: s.insertPath }, { key: 'o', a: o.a, b: o.b, insertPath: [0] }, tol)) {
          if (h.key !== 's') continue;
          if (zApart(h.coord[2], zOnSegment(h.coord, o.a, o.b), opts.zTolerance)) continue;
          if (nodes.some((p) => metres(p, h.coord) <= tol) || overshoots.some((p) => metres(p, h.coord) <= tol)) continue;
          nodes.push(h.coord);
          findings.push({
            rule: 'missing-node',
            key: `n:${h.coord[0]!.toFixed(7)},${h.coord[1]!.toFixed(7)}`,
            location: [...h.coord],
            message: tr('core.issue.missingNode'),
            fix: { rule: 'missing-node', coord: [...h.coord] },
          });
        }
      }
      // Puntos de otras capas (o de esta) sobre el interior del tramo, sin vértice debajo (sin mirar la cota: un apoyo y su cable forman nodo en planta)
      for (const pt of others(src.pointsIn(layers, segBox(s.a, s.b, tol)))) {
        const h = pointNode(pt.coord, { key: 's', a: s.a, b: s.b, insertPath: s.insertPath }, tol);
        if (!h || nodes.some((p) => metres(p, h.coord) <= tol)) continue;
        nodes.push(h.coord);
        findings.push({
          rule: 'missing-node',
          key: `n:${h.coord[0]!.toFixed(7)},${h.coord[1]!.toFixed(7)}`,
          location: [...h.coord],
          message: tr('core.issue.missingNodePoint'),
          fix: { rule: 'missing-node', coord: [...h.coord] },
        });
      }
    }
  }
  return result;
}

/**
 * Inserta un vértice en `p` (en planta; la cota, interpolada en su propio tramo) en el tramo de la
 * geometría que pasa por él. Si ya hay un vértice ahí, no hace nada.
 */
export function insertNodeAt(geometry: Geometry, p: Position, tol: number): 'exists' | 'inserted' | 'none' {
  const t = Math.max(tol, 1e-4);
  const segs = getSegments(geometry);
  if (segs.some((s) => metres(s.a, p) <= t || metres(s.b, p) <= t)) return 'exists';
  const pm = merc(p);
  let best: { s: (typeof segs)[number]; t: number; dist: number } | null = null;
  for (const s of segs) {
    const pr = project(pm, merc(s.a), merc(s.b));
    if (!best || pr.dist < best.dist) best = { s, t: pr.t, dist: pr.dist };
  }
  if (!best || best.dist / scale(p) > t) return 'none';
  const z = zAt(best.s.a, best.s.b, best.t);
  insertVertex(geometry, best.s.insertPath, z === undefined ? [p[0]!, p[1]!] : [p[0]!, p[1]!, z]);
  return 'inserted';
}

/** Punto más cercano a `p` de los tramos de una geometría (en un vértice, sus coordenadas exactas) y su distancia en metros. */
function nearestOn(g: Geometry, p: Position): { at: Position; d: number } | null {
  const e = merc(p);
  let best: { at: Position; d: number } | null = null;
  for (const s of getSegments(g)) {
    const pr = project(e, merc(s.a), merc(s.b));
    const d = pr.dist / scale(p);
    if (best && d >= best.d) continue;
    const at = pr.t <= 0 ? s.a : pr.t >= 1 ? s.b : fromMercator(pr.q);
    best = { at: [at[0]!, at[1]!], d };
  }
  return best;
}

/** Geometrías de trabajo de un arreglo (copias que se pueden modificar). */
export interface TopoWorkingSet {
  get(layerId: string, featureId: string): Geometry | null;
}

/**
 * Aplica el arreglo de una incidencia de topología sobre las geometrías de trabajo. Se recalcula
 * sobre la geometría actual (por si otro arreglo del mismo lote ya la ha cambiado). Devuelve si se
 * ha arreglado (también si ya no hacía falta).
 */
export function applyTopoFix(ws: TopoWorkingSet, owner: FeatureKey, fix: TopoFix, opts: { tolerance: number; dangleDistance: number }): boolean {
  const g = ws.get(owner.layerId, owner.featureId);
  if (!g) return false;
  const tol = Math.max(opts.tolerance, 1e-4);
  if (fix.rule === 'missing-node') return insertNodeAt(g, fix.coord, tol) !== 'none';
  if (fix.rule === 'z-mismatch') return fixZMismatch(ws, g, fix, tol);
  if (fix.rule === 'polygon-overlap' || fix.rule === 'polygon-gap') return false; // se arreglan eligiendo una opción (`applyPolygonChoice`)
  if (fix.rule === 'point-off-line') {
    const c = g.type === 'Point' && !fix.path.length ? g.coordinates : g.type === 'MultiPoint' && fix.path.length === 1 ? g.coordinates[fix.path[0]!] : undefined;
    if (!c || metres(c, fix.from) > tol) return false;
    const tg = ws.get(fix.target.layerId, fix.target.featureId);
    if (!tg) return false;
    const P = nearestOn(tg, c);
    if (!P || P.d > opts.dangleDistance * 1.001 + tol) return false;
    if (P.d <= tol) return true;
    c[0] = P.at[0]!;
    c[1] = P.at[1]!;
    insertNodeAt(tg, P.at, tol);
    return true;
  }

  const part = linearParts(g).find((p) => p.prefix.length === fix.prefix.length && p.prefix.every((v, i) => fix.prefix[i] === v));
  if (!part || part.closed || part.coords.length < 2) return false;
  const c = part.coords;
  const i = fix.end === 'start' ? 0 : c.length - 1;
  const step = fix.end === 'start' ? 1 : -1;
  const E = c[i]!;
  if (metres(E, fix.from) > tol) return false;
  const tg = ws.get(fix.target.layerId, fix.target.featureId);
  if (!tg) return false;
  const sameFeature = fix.target.layerId === owner.layerId && fix.target.featureId === owner.featureId;
  const targetSegs = getSegments(tg).filter((s) => !(sameFeature && samePrefix(s.pathA, fix.prefix)));
  const limit = opts.dangleDistance * 1.001 + tol;

  if (fix.kind === 'under') {
    const e = merc(E);
    let best: { q: XY; t: number; s: (typeof targetSegs)[number]; d: number } | null = null;
    for (const s of targetSegs) {
      const pr = project(e, merc(s.a), merc(s.b));
      const d = pr.dist / scale(E);
      if (!best || d < best.d) best = { q: pr.q, t: pr.t, s, d };
    }
    if (!best || best.d > limit) return false;
    if (best.d <= tol) return true; // ya está unida (p. ej. la otra línea se ha llevado hasta este extremo)
    // En un vértice del destino, sus coordenadas exactas
    const at = best.t <= 0 ? best.s.a : best.t >= 1 ? best.s.b : fromMercator(best.q);
    const P: Position = [at[0]!, at[1]!];
    c[i] = E.length > 2 ? [P[0]!, P[1]!, E[2]!] : [...P];
    insertNodeAt(tg, P, tol);
    return true;
  }

  // Se pasa: cortar en el primer cruce con el destino a lo largo de la línea
  let acc = 0;
  for (let j = i; acc <= limit; j += step) {
    const k = j + step;
    if (k < 0 || k >= c.length) break;
    const A = c[j]!;
    const B = c[k]!;
    let cut: { t: number; d: number } | null = null;
    for (const s of targetSegs) {
      const x = intersect(merc(A), merc(B), merc(s.a), merc(s.b));
      if (!x) continue;
      const d = acc + x.t * metres(A, B);
      if (d <= tol || d > limit || (cut && d >= cut.d)) continue;
      cut = { t: x.t, d };
    }
    if (cut) {
      const C = pointOn(A, B, cut.t);
      const keepNext = metres(C, B) <= tol;
      if (fix.end === 'end') c.splice(k + 1, c.length - k - 1, ...(keepNext ? [] : [C]));
      else c.splice(0, k, ...(keepNext ? [] : [C]));
      insertNodeAt(tg, keepNext ? B : C, tol);
      return true;
    }
    acc += metres(A, B);
  }
  return false;
}

/**
 * Iguala la cota del extremo en un nodo: si en el nodo hay vértices que no son extremo (una línea
 * que pasa), el extremo toma la de ese vértice (la más cercana, si hay varios); si todos son
 * extremos, todos toman la media (o la de uno que no se puede editar). Solo cambia la Z de esos vértices.
 */
function fixZMismatch(ws: TopoWorkingSet, g: Geometry, fix: Extract<TopoFix, { rule: 'z-mismatch' }>, tol: number): boolean {
  const own = getVertex(g, fix.path);
  if (!own || own[2] === undefined || metres(own, fix.from) > tol) return false;
  const nodes: Array<{ z: number; endpoint: boolean; set?: (z: number) => void }> = [];
  for (const o of fix.others) {
    const og = ws.get(o.target.layerId, o.target.featureId);
    if (!og) {
      nodes.push({ z: o.z, endpoint: o.endpoint });
      continue;
    }
    const c = getVertex(og, o.path);
    if (!c || c[2] === undefined || metres(c, fix.from) > tol) continue; // ha cambiado: ya no está en el nodo
    nodes.push({ z: c[2], endpoint: o.endpoint, set: (z) => setVertex(og, o.path, [c[0]!, c[1]!, z, ...c.slice(3)]) });
  }
  if (!nodes.length) return true;
  const setOwn = (z: number) => setVertex(g, fix.path, [own[0]!, own[1]!, z, ...own.slice(3)]);
  const through = nodes.filter((n) => !n.endpoint);
  if (through.length) {
    setOwn(through.reduce((a, b) => (Math.abs(b.z - own[2]!) < Math.abs(a.z - own[2]!) ? b : a)).z);
    return true;
  }
  const fixed = nodes.find((n) => !n.set);
  const z = fixed ? fixed.z : (own[2] + nodes.reduce((a, n) => a + n.z, 0)) / (nodes.length + 1);
  setOwn(z);
  for (const n of nodes) n.set?.(z);
  return true;
}
