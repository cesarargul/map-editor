import type { Geometry, Position } from 'geojson';
import { fromMercator, insertVertex, toMercator, type VertexPath } from '../geom/coords.js';

/** Tramo de una entidad: `key` identifica la entidad e `insertPath` es donde se inserta un vértice en él. */
export interface NodeSegment {
  key: string;
  a: Position;
  b: Position;
  insertPath: VertexPath;
}

/** Vértice que hay que insertar en un tramo para crear un nodo (`t`: posición a lo largo del tramo, 0–1). */
export interface NodeInsert {
  key: string;
  insertPath: VertexPath;
  t: number;
  coord: Position;
}

type XY = [number, number];

const sub = (a: XY, b: XY): XY => [a[0] - b[0], a[1] - b[1]];
const cross = (a: XY, b: XY) => a[0] * b[1] - a[1] * b[0];
const dot = (a: XY, b: XY) => a[0] * b[0] + a[1] * b[1];
const merc = (p: Position): XY => {
  const m = toMercator(p);
  return [m[0]!, m[1]!];
};

/** Parámetro de la proyección de `p` sobre el tramo `a`–`b` (sin recortar) y distancia al tramo recortado. */
function project(p: XY, a: XY, b: XY): { t: number; dist: number } {
  const ab = sub(b, a);
  const len2 = dot(ab, ab);
  const t = len2 > 0 ? dot(sub(p, a), ab) / len2 : 0;
  const c = Math.max(0, Math.min(1, t));
  return { t, dist: Math.hypot(p[0] - (a[0] + ab[0] * c), p[1] - (a[1] + ab[1] * c)) };
}

/** Cota interpolada a lo largo del tramo (solo si sus dos extremos tienen Z, o el extremo cuando `t` es 0 o 1). */
function zAt(a: Position, b: Position, t: number): number | undefined {
  const za = a[2];
  const zb = b[2];
  if (za !== undefined && zb !== undefined) return za + (zb - za) * t;
  return t <= 0 ? za : t >= 1 ? zb : undefined;
}

/**
 * Nodos entre dos tramos: dónde se cortan (cruce en X), dónde el extremo de uno toca el interior del
 * otro (unión en T) y dónde empieza y acaba el tramo común si van superpuestos. Devuelve los vértices
 * que faltan en cada tramo: el mismo punto en planta en los dos (si coincide con un vértice que ya
 * existe, el de ese vértice) y la cota de cada uno interpolada en su propio tramo. `tol` en metros.
 */
export function segmentNodes(s: NodeSegment, c: NodeSegment, tol: number): NodeInsert[] {
  const p0 = merc(s.a);
  const p1 = merc(s.b);
  const q0 = merc(c.a);
  const q1 = merc(c.b);
  // Metros reales → unidades de Web Mercator a esta latitud
  const k = 1 / Math.max(0.01, Math.cos((s.a[1]! * Math.PI) / 180));
  const tolM = tol * k;
  const r = sub(p1, p0);
  const v = sub(q1, q0);
  const lenR = Math.hypot(...r);
  const lenV = Math.hypot(...v);
  if (lenR === 0 || lenV === 0) return [];
  // Descartar pronto los tramos que no se acercan
  if (Math.min(p0[0], p1[0]) - tolM > Math.max(q0[0], q1[0]) || Math.min(q0[0], q1[0]) - tolM > Math.max(p0[0], p1[0])) return [];
  if (Math.min(p0[1], p1[1]) - tolM > Math.max(q0[1], q1[1]) || Math.min(q0[1], q1[1]) - tolM > Math.max(p0[1], p1[1])) return [];

  const candidates: XY[] = [];
  const denom = cross(r, v);
  if (Math.abs(denom) > 1e-9 * lenR * lenV) {
    const t = cross(sub(q0, p0), v) / denom;
    candidates.push([p0[0] + r[0] * t, p0[1] + r[1] * t]);
  } else if (Math.abs(cross(sub(q0, p0), r)) / lenR <= tolM) {
    // Superpuestos: los extremos de cada uno que caen dentro del otro
    candidates.push(p0, p1, q0, q1);
  }

  const out: NodeInsert[] = [];
  const ends: Array<{ xy: XY; c: Position }> = [
    { xy: p0, c: s.a },
    { xy: p1, c: s.b },
    { xy: q0, c: c.a },
    { xy: q1, c: c.b },
  ];
  for (const x of candidates) {
    const onS = project(x, p0, p1);
    const onC = project(x, q0, q1);
    if (onS.dist > tolM || onC.dist > tolM) continue;
    // Si cae en un vértice que ya existe, el nodo es ese vértice (mismas coordenadas en planta exactas)
    const existing = ends.find((e) => Math.hypot(e.xy[0] - x[0], e.xy[1] - x[1]) <= tolM);
    const xy: XY = existing ? existing.xy : x;
    const lonLat = existing ? [existing.c[0]!, existing.c[1]!] : fromMercator(xy).slice(0, 2);
    const add = (seg: NodeSegment, a: XY, b: XY) => {
      if (Math.hypot(a[0] - xy[0], a[1] - xy[1]) <= tolM || Math.hypot(b[0] - xy[0], b[1] - xy[1]) <= tolM) return;
      const t = project(xy, a, b).t;
      if (t <= 0 || t >= 1) return;
      const z = zAt(seg.a, seg.b, t);
      out.push({ key: seg.key, insertPath: seg.insertPath, t, coord: z === undefined ? [...lonLat] : [...lonLat, z] });
    };
    add(s, p0, p1);
    add(c, q0, q1);
  }
  return out;
}

const comparePathDesc = (a: VertexPath, b: VertexPath) => {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (b[i] ?? -1) - (a[i] ?? -1);
    if (d) return d;
  }
  return 0;
};

/**
 * Inserta en una geometría (en sitio) los vértices de nodo de una entidad, sin repetir los que caen en
 * el mismo punto. Devuelve los puntos insertados.
 */
export function applyNodeInserts(geometry: Geometry, inserts: NodeInsert[], tol: number): Position[] {
  const groups = new Map<string, NodeInsert[]>();
  for (const i of inserts) {
    const k = JSON.stringify(i.insertPath);
    const g = groups.get(k) ?? [];
    groups.set(k, g);
    const near = g.some((o) => {
      const a = merc(o.coord);
      const b = merc(i.coord);
      return Math.hypot(a[0] - b[0], a[1] - b[1]) <= tol / Math.max(0.01, Math.cos((i.coord[1]! * Math.PI) / 180));
    });
    if (!near) g.push(i);
  }
  const done: Position[] = [];
  // De la última ruta a la primera y, en cada tramo, del final al principio: así las rutas siguen valiendo
  for (const g of [...groups.values()].sort((a, b) => comparePathDesc(a[0]!.insertPath, b[0]!.insertPath))) {
    for (const i of g.sort((a, b) => b.t - a.t)) {
      insertVertex(geometry, i.insertPath, i.coord);
      done.push(i.coord);
    }
  }
  return done;
}

/**
 * Nodo bajo un punto: si `p` cae (dentro de `tol` metros) en el interior del tramo, el vértice que hay
 * que insertar en él, en la misma posición en planta que el punto y con la cota interpolada del tramo.
 * `null` si no lo toca o si cae en uno de sus extremos (ya hay vértice).
 */
export function pointNode(p: Position, seg: NodeSegment, tol: number): NodeInsert | null {
  const x = merc(p);
  const a = merc(seg.a);
  const b = merc(seg.b);
  const tolM = tol / Math.max(0.01, Math.cos((p[1]! * Math.PI) / 180));
  if (Math.hypot(x[0] - a[0], x[1] - a[1]) <= tolM || Math.hypot(x[0] - b[0], x[1] - b[1]) <= tolM) return null;
  const pr = project(x, a, b);
  if (pr.dist > tolM || pr.t <= 0 || pr.t >= 1) return null;
  const z = zAt(seg.a, seg.b, pr.t);
  return { key: seg.key, insertPath: seg.insertPath, t: pr.t, coord: z === undefined ? [p[0]!, p[1]!] : [p[0]!, p[1]!, z] };
}
