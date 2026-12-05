import Delaunator from 'delaunator';
import type { LineString, MultiLineString, MultiPolygon, Polygon, Position } from 'geojson';
import { fromMercator, toMercator } from '../geom/coords.js';
import { mercatorScale } from './offset.js';

/**
 * Ejes (líneas centrales) de polígonos: el esqueleto del polígono (eje medio) aproximado con el
 * diagrama de Voronoi de su borde muestreado, sin las ramas cortas que salen hacia las esquinas.
 * Pensado para polígonos alargados (calles, ríos, canales…): da la línea que va por el centro.
 */
export interface CenterlineOptions {
  /** Las ramas sueltas más cortas que esto (en metros) se quitan. Sin indicarla, 1,5 veces el ancho medio. */
  minBranch?: number | null;
  /** Solo el eje más largo de cada parte del polígono (sin ramificaciones). */
  mainOnly?: boolean;
  /** Prolongar los extremos sueltos hasta el borde del polígono. Por defecto, sí. */
  extend?: boolean;
  /** Separación (metros) entre los puntos con que se muestrea el borde. Sin indicarla, un cuarto del ancho medio. */
  spacing?: number | null;
}

type Pt = [number, number];

/** Máximo de puntos de muestreo por polígono (memoria y tiempo de la triangulación). */
const MAX_SAMPLES = 20000;

/** Ancho medio aproximado (2·área/perímetro: en una franja alargada, su ancho). */
export function meanWidth(rings: Pt[][]): number {
  const area = Math.abs(rings.reduce((s, r, i) => s + (i === 0 ? 1 : -1) * Math.abs(ringArea(r)), 0));
  const perimeter = rings.reduce((s, r) => s + ringLength(r), 0);
  return perimeter ? (2 * area) / perimeter : 0;
}

function ringArea(r: Pt[]): number {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j]![0] - r[i]![0]) * (r[j]![1] + r[i]![1]);
  return a / 2;
}

function ringLength(r: Pt[]): number {
  let l = 0;
  for (let i = 1; i < r.length; i++) l += Math.hypot(r[i]![0] - r[i - 1]![0], r[i]![1] - r[i - 1]![1]);
  return l;
}

/** Punto dentro del polígono (con huecos), regla par-impar. */
function inside(p: Pt, rings: Pt[][]): boolean {
  let c = false;
  for (const r of rings) {
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const a = r[i]!;
      const b = r[j]!;
      if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
    }
  }
  return c;
}

/** Douglas-Peucker. */
function simplify(pts: Pt[], tol: number): Pt[] {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, pts.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop()!;
    const a = pts[s]!;
    const b = pts[e]!;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    let best = -1;
    let dmax = tol;
    for (let i = s + 1; i < e; i++) {
      const p = pts[i]!;
      const d = len ? Math.abs(dy * p[0] - dx * p[1] + b[0] * a[1] - b[1] * a[0]) / len : Math.hypot(p[0] - a[0], p[1] - a[1]);
      if (d > dmax) {
        dmax = d;
        best = i;
      }
    }
    if (best >= 0) {
      keep[best] = 1;
      stack.push([s, best], [best, e]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

/** Primer corte de la semirrecta `o + t·d` (t > 0) con el borde; devuelve t o null. */
function rayHit(o: Pt, d: Pt, rings: Pt[][]): number | null {
  let best: number | null = null;
  for (const r of rings) {
    for (let i = 1; i < r.length; i++) {
      const a = r[i - 1]!;
      const b = r[i]!;
      const ex = b[0] - a[0];
      const ey = b[1] - a[1];
      const den = d[0] * ey - d[1] * ex;
      if (Math.abs(den) < 1e-12) continue;
      const wx = a[0] - o[0];
      const wy = a[1] - o[1];
      const t = (wx * ey - wy * ex) / den;
      const u = (wx * d[1] - wy * d[0]) / den;
      if (t > 1e-9 && u >= 0 && u <= 1 && (best === null || t < best)) best = t;
    }
  }
  return best;
}

interface Graph {
  pos: Pt[];
  radius: number[];
  adj: Map<number, Map<number, number>>;
}

function removeEdge(g: Graph, a: number, b: number) {
  g.adj.get(a)?.delete(b);
  g.adj.get(b)?.delete(a);
  if (g.adj.get(a)?.size === 0) g.adj.delete(a);
  if (g.adj.get(b)?.size === 0) g.adj.delete(b);
}

const degree = (g: Graph, n: number) => g.adj.get(n)?.size ?? 0;

/** Camino desde una hoja hasta el primer nodo que no es de paso (grado ≠ 2). */
function walk(g: Graph, from: number, next: number): { path: number[]; length: number } {
  const path = [from, next];
  let length = g.adj.get(from)!.get(next)!;
  let prev = from;
  let cur = next;
  while (degree(g, cur) === 2) {
    const [n] = [...g.adj.get(cur)!.keys()].filter((k) => k !== prev);
    if (n === undefined || path.includes(n)) break;
    length += g.adj.get(cur)!.get(n)!;
    path.push(n);
    prev = cur;
    cur = n;
  }
  return { path, length };
}

/** Quita las ramas sueltas más cortas que `min`, de la más corta a la más larga, hasta que no quede ninguna. */
function prune(g: Graph, min: number) {
  for (let changed = true; changed; ) {
    changed = false;
    const branches = [...g.adj.keys()]
      .filter((n) => degree(g, n) === 1)
      .map((n) => walk(g, n, [...g.adj.get(n)!.keys()][0]!))
      .filter((b) => b.length < min)
      .sort((a, b) => a.length - b.length);
    for (const b of branches) {
      const end = b.path.at(-1)!;
      // La rama tiene que seguir colgando de algo (si no, es todo lo que queda de esa parte). En el
      // extremo de una franja salen dos ramas cortas hacia las esquinas: se quitan las dos, y el eje
      // queda acabando en el cruce (luego se prolonga hasta el borde)
      if (degree(g, b.path[0]!) !== 1 || degree(g, end) < 2) continue;
      if (b.path.slice(1, -1).some((n) => degree(g, n) !== 2)) continue;
      for (let i = 1; i < b.path.length; i++) removeEdge(g, b.path[i - 1]!, b.path[i]!);
      changed = true;
    }
  }
}

/** Nodos de una parte conexa. */
function component(g: Graph, start: number, seen: Set<number>): number[] {
  const out: number[] = [];
  const stack = [start];
  seen.add(start);
  while (stack.length) {
    const n = stack.pop()!;
    out.push(n);
    for (const m of g.adj.get(n)?.keys() ?? []) if (!seen.has(m)) (seen.add(m), stack.push(m));
  }
  return out;
}

/** Distancias (Dijkstra sencillo) desde `src` dentro del grafo; devuelve el más lejano y los predecesores. */
function farthest(g: Graph, src: number): { node: number; prev: Map<number, number> } {
  const dist = new Map<number, number>([[src, 0]]);
  const prev = new Map<number, number>();
  const done = new Set<number>();
  const queue: Array<[number, number]> = [[0, src]];
  let node = src;
  let far = 0;
  while (queue.length) {
    // Cola de prioridad mínima por ordenación perezosa (los grafos son pequeños tras podar)
    let bi = 0;
    for (let i = 1; i < queue.length; i++) if (queue[i]![0] < queue[bi]![0]) bi = i;
    const [d, n] = queue.splice(bi, 1)[0]!;
    if (done.has(n)) continue;
    done.add(n);
    if (d > far) (far = d), (node = n);
    for (const [m, w] of g.adj.get(n) ?? []) {
      const nd = d + w;
      if (nd < (dist.get(m) ?? Infinity)) {
        dist.set(m, nd);
        prev.set(m, n);
        queue.push([nd, m]);
      }
    }
  }
  return { node, prev };
}

/** Deja solo el camino más largo de cada parte conexa. */
function keepMain(g: Graph) {
  const seen = new Set<number>();
  const keep = new Set<string>();
  for (const start of [...g.adj.keys()]) {
    if (seen.has(start)) continue;
    component(g, start, seen);
    const a = farthest(g, start).node;
    const { node: b, prev } = farthest(g, a);
    for (let n = b; n !== a; n = prev.get(n)!) keep.add(`${n}:${prev.get(n)}`), keep.add(`${prev.get(n)}:${n}`);
  }
  for (const [n, m] of [...g.adj].flatMap(([n, ms]) => [...ms.keys()].map((m) => [n, m] as const))) if (!keep.has(`${n}:${m}`)) removeEdge(g, n, m);
}

/** Tramos del grafo entre nodos que no son de paso (y los anillos cerrados que queden). */
function chains(g: Graph): number[][] {
  const used = new Set<string>();
  const out: number[][] = [];
  const key = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`);
  const follow = (a: number, b: number) => {
    const path = [a, b];
    used.add(key(a, b));
    let prev = a;
    let cur = b;
    while (degree(g, cur) === 2) {
      const n = [...g.adj.get(cur)!.keys()].find((k) => k !== prev)!;
      if (used.has(key(cur, n))) break;
      used.add(key(cur, n));
      path.push(n);
      prev = cur;
      cur = n;
    }
    out.push(path);
  };
  for (const [n, ms] of g.adj) if (degree(g, n) !== 2) for (const m of ms.keys()) if (!used.has(key(n, m))) follow(n, m);
  for (const [n, ms] of g.adj) for (const m of ms.keys()) if (!used.has(key(n, m))) follow(n, m);
  return out;
}

/** Ejes de un polígono en coordenadas planas (Mercator). */
function polygonAxes(rings: Pt[][], scale: number, opts: CenterlineOptions): Pt[][] {
  rings = rings.filter((r) => r.length >= 4);
  if (!rings.length) return [];
  const width = meanWidth(rings);
  const perimeter = rings.reduce((s, r) => s + ringLength(r), 0);
  if (!(width > 0)) return [];
  const step = Math.max(opts.spacing && opts.spacing > 0 ? opts.spacing * scale : width / 4, perimeter / MAX_SAMPLES);
  // Muestreo del borde: cada punto con su anillo y su orden, para reconocer los vecinos en el borde
  const coords: number[] = [];
  const ringOf: number[] = [];
  const seqOf: number[] = [];
  const ringSize: number[] = [];
  rings.forEach((r, ri) => {
    let k = 0;
    for (let i = 1; i < r.length; i++) {
      const a = r[i - 1]!;
      const b = r[i]!;
      const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
      for (let j = 0; j < n; j++) {
        coords.push(a[0] + ((b[0] - a[0]) * j) / n, a[1] + ((b[1] - a[1]) * j) / n);
        ringOf.push(ri);
        seqOf.push(k++);
      }
    }
    ringSize.push(k);
  });
  if (coords.length < 6) return [];
  const d = new Delaunator(Float64Array.from(coords));
  const { triangles, halfedges } = d;
  const nt = triangles.length / 3;
  const pos: Pt[] = new Array(nt);
  const radius: number[] = new Array(nt);
  const isIn = new Uint8Array(nt);
  for (let t = 0; t < nt; t++) {
    const [a, b, c] = [triangles[3 * t]!, triangles[3 * t + 1]!, triangles[3 * t + 2]!];
    const ax = coords[2 * a]!, ay = coords[2 * a + 1]!;
    const bx = coords[2 * b]! - ax, by = coords[2 * b + 1]! - ay;
    const cx = coords[2 * c]! - ax, cy = coords[2 * c + 1]! - ay;
    const den = 2 * (bx * cy - by * cx);
    if (!den) continue;
    const ux = (cy * (bx * bx + by * by) - by * (cx * cx + cy * cy)) / den;
    const uy = (bx * (cx * cx + cy * cy) - cx * (bx * bx + by * by)) / den;
    pos[t] = [ax + ux, ay + uy];
    radius[t] = Math.hypot(ux, uy);
    isIn[t] = inside(pos[t]!, rings) ? 1 : 0;
  }
  const g: Graph = { pos, radius, adj: new Map() };
  const link = (a: number, b: number, w: number) => {
    if (!g.adj.has(a)) g.adj.set(a, new Map());
    if (!g.adj.has(b)) g.adj.set(b, new Map());
    g.adj.get(a)!.set(b, w);
    g.adj.get(b)!.set(a, w);
  };
  for (let e = 0; e < halfedges.length; e++) {
    const o = halfedges[e]!;
    if (o < e) continue; // cada arista una vez (y las del contorno convexo, o = -1, fuera)
    const t1 = Math.floor(e / 3);
    const t2 = Math.floor(o / 3);
    if (!isIn[t1] || !isIn[t2]) continue;
    // La arista de Voronoi entre dos puntos seguidos del borde va hacia el borde: es ruido
    const p = triangles[e]!;
    const q = triangles[e % 3 === 2 ? e - 2 : e + 1]!;
    if (ringOf[p] === ringOf[q]) {
      const diff = Math.abs(seqOf[p]! - seqOf[q]!);
      if (diff === 1 || diff === ringSize[ringOf[p]!]! - 1) continue;
    }
    const a = pos[t1]!;
    const b = pos[t2]!;
    if (!inside([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], rings)) continue;
    link(t1, t2, Math.hypot(b[0] - a[0], b[1] - a[1]));
  }
  prune(g, opts.minBranch && opts.minBranch > 0 ? opts.minBranch * scale : width * 1.5);
  if (opts.mainOnly) keepMain(g);
  const extend = opts.extend !== false;
  return chains(g).map((path) => {
    let pts = simplify(
      path.map((n) => pos[n]!),
      step / 2,
    );
    if (extend && pts.length >= 2) {
      const ends: Array<[number, Pt, Pt]> = [];
      if (degree(g, path[0]!) === 1) ends.push([path[0]!, pts[0]!, pts[1]!]);
      if (degree(g, path.at(-1)!) === 1) ends.push([path.at(-1)!, pts.at(-1)!, pts.at(-2)!]);
      for (const [n, end, before] of ends) {
        const len = Math.hypot(end[0] - before[0], end[1] - before[1]);
        if (!len) continue;
        const dir: Pt = [(end[0] - before[0]) / len, (end[1] - before[1]) / len];
        const t = rayHit(end, dir, rings);
        if (t !== null && t <= 3 * radius[n]! + step) {
          const hit: Pt = [end[0] + dir[0] * t, end[1] + dir[1] * t];
          pts = end === pts[0] ? [hit, ...pts] : [...pts, hit];
        }
      }
    }
    return pts;
  });
}

/**
 * Ejes de un polígono o multipolígono (longitud/latitud). Devuelve una línea, una multilínea si
 * salen varios tramos, o `null` si el polígono es demasiado pequeño o degenerado. Sin Z.
 */
export function centerline(geometry: Polygon | MultiPolygon, opts: CenterlineOptions = {}): LineString | MultiLineString | null {
  const polys = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
  const out: Position[][] = [];
  for (const poly of polys) {
    if (!poly[0]?.length) continue;
    const lat = poly[0].reduce((s, p) => s + p[1]!, 0) / poly[0].length;
    const scale = mercatorScale(lat);
    const rings = poly.map((r) => r.map((p) => toMercator(p) as Pt));
    for (const line of polygonAxes(rings, scale, opts)) if (line.length >= 2) out.push(line.map((p) => fromMercator(p)));
  }
  if (!out.length) return null;
  return out.length === 1 ? { type: 'LineString', coordinates: out[0]! } : { type: 'MultiLineString', coordinates: out };
}
