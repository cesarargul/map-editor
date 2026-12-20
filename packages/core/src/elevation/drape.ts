/**
 * «Subir a cota»: da a cada vértice la altura de una superficie (TIN o MDT) más un desplazamiento.
 * Sin `follow` no añade ni quita vértices: solo cambia su Z. Con `follow` («Seguir el terreno entre
 * vértices») inserta vértices en los tramos donde la superficie cambia de pendiente: los cruces con
 * las aristas de la triangulación y, con un MDT, una muestra por celda; después quita los que se
 * apartan menos de `tolerance` de la recta entre sus vecinos.
 */
import type { Geometry, Position } from 'geojson';
import type { ElevationSource, HeightsOptions } from './sources.js';

export interface DrapeOptions extends HeightsOptions {
  /** Metros que se suman a la altura de la superficie. */
  offset?: number;
  /** Solo los vértices sin Z (o con la Z por defecto de su capa, `defaultZ`). */
  onlyMissing?: boolean;
  /** Añadir vértices en los tramos para seguir el terreno (solo entre vértices que se suben). */
  follow?: boolean;
  /** Con `follow`: desviación vertical mínima (m) para conservar un vértice añadido (0,1 por defecto). */
  tolerance?: number;
}

export interface DrapeTarget {
  geometry: Geometry;
  /** Z por defecto de la capa (con `onlyMissing` cuenta como «sin cota»). */
  defaultZ?: number;
}

export interface DrapeResult {
  /** Geometrías nuevas (`null` si no ha cambiado nada). */
  geometries: (Geometry | null)[];
  /** Vértices existentes cambiados. */
  changed: number;
  /** Vértices sin altura en la superficie (se quedan como estaban). */
  missing: number;
  /** Vértices añadidos para seguir el terreno. */
  added: number;
}

const round = (z: number) => Math.round(z * 1000) / 1000;
/** Muestras como máximo por tramo (un tramo de 25 km a 5 m). */
const MAX_SAMPLES = 5000;

function needs(p: Position, t: DrapeTarget, onlyMissing: boolean): boolean {
  if (!onlyMissing) return true;
  const z = p[2];
  return z === undefined || !Number.isFinite(z) || (t.defaultZ !== undefined && z === t.defaultZ);
}

/** Recorre una geometría: `chain` para cada línea o anillo, `point` para cada punto suelto. */
function walk(g: Geometry, chain: (c: Position[]) => Position[], point: (p: Position) => Position): Geometry {
  switch (g.type) {
    case 'Point':
      return { type: 'Point', coordinates: point(g.coordinates) };
    case 'MultiPoint':
      return { type: 'MultiPoint', coordinates: g.coordinates.map(point) };
    case 'LineString':
      return { type: 'LineString', coordinates: chain(g.coordinates) };
    case 'MultiLineString':
      return { type: 'MultiLineString', coordinates: g.coordinates.map(chain) };
    case 'Polygon':
      return { type: 'Polygon', coordinates: g.coordinates.map(chain) };
    case 'MultiPolygon':
      return { type: 'MultiPolygon', coordinates: g.coordinates.map((p) => p.map(chain)) };
    case 'GeometryCollection':
      return { type: 'GeometryCollection', geometries: g.geometries.map((x) => walk(x, chain, point)) };
  }
}
const mapPoints = (g: Geometry, fn: (p: Position) => Position) => walk(g, (c) => c.map(fn), fn);
const mapChains = (g: Geometry, fn: (c: Position[]) => Position[]) => walk(g, fn, (p) => p);

/** Longitud aproximada de un tramo en metros. */
function segLength(a: Position, b: Position): number {
  const k = Math.cos((((a[1]! + b[1]!) / 2) * Math.PI) / 180);
  return Math.hypot((b[0]! - a[0]!) * 111320 * k, (b[1]! - a[1]!) * 110574);
}

/** Índices de los puntos intermedios de un perfil (x, z) que se apartan más de `tol` (Douglas-Peucker). */
function keepProfile(xs: number[], zs: number[], tol: number): number[] {
  const keep: number[] = [];
  const rec = (i: number, j: number) => {
    let best = -1;
    let dmax = tol;
    for (let k = i + 1; k < j; k++) {
      const z = zs[i]! + ((zs[j]! - zs[i]!) * (xs[k]! - xs[i]!)) / (xs[j]! - xs[i]! || 1);
      const d = Math.abs(zs[k]! - z);
      if (d > dmax) {
        dmax = d;
        best = k;
      }
    }
    if (best < 0) return;
    rec(i, best);
    keep.push(best);
    rec(best, j);
  };
  rec(0, xs.length - 1);
  return keep;
}

export async function drapeGeometries(targets: readonly DrapeTarget[], source: ElevationSource, opts: DrapeOptions = {}): Promise<DrapeResult> {
  const onlyMissing = !!opts.onlyMissing;
  const offset = opts.offset ?? 0;
  const tol = opts.tolerance ?? 0.1;
  const follow = !!opts.follow && (!!source.breaks || !!source.resolution);
  const signal = opts.signal ? { signal: opts.signal } : {};
  const progress = (from: number, span: number) => (opts.onProgress ? { onProgress: (d: number) => opts.onProgress!(from + d * span) } : {});

  // 1. Alturas de los vértices (puntos únicos)
  const keys = new Map<string, number>();
  const pts: Position[] = [];
  const keyOf = (p: Position) => `${p[0]},${p[1]}`;
  for (const t of targets)
    mapPoints(t.geometry, (p) => {
      if (needs(p, t, onlyMissing) && !keys.has(keyOf(p))) {
        keys.set(keyOf(p), pts.length);
        pts.push([p[0]!, p[1]!]);
      }
      return p;
    });
  const hs = pts.length ? await source.heights(pts, { ...signal, ...progress(0, follow ? 0.5 : 1) }) : [];
  /** Altura de la superficie para un vértice que se sube (`null`: sin dato; `undefined`: no se sube). */
  const heightOf = (p: Position, t: DrapeTarget): number | null | undefined => (needs(p, t, onlyMissing) ? (hs[keys.get(keyOf(p))!] ?? null) : undefined);

  // 2. Seguir el terreno: candidatos en cada tramo con los dos extremos subidos
  const cands = new Map<string, Array<{ t: number; pos: Position; i?: number }>>();
  const extra: Position[] = [];
  if (follow) {
    targets.forEach((t, ti) => {
      let ci = 0;
      mapChains(t.geometry, (c) => {
        const chain = ci++;
        for (let s = 0; s + 1 < c.length; s++) {
          const a = c[s]!;
          const b = c[s + 1]!;
          if (heightOf(a, t) == null || heightOf(b, t) == null || (a[0] === b[0] && a[1] === b[1])) continue;
          const ts = new Set<number>();
          for (const x of source.breaks?.(a, b) ?? []) if (x > 1e-9 && x < 1 - 1e-9) ts.add(Math.round(x * 1e9) / 1e9);
          const step = source.resolution?.((a[1]! + b[1]!) / 2);
          if (step && step > 0) {
            const n = Math.min(MAX_SAMPLES, Math.floor(segLength(a, b) / step));
            for (let k = 1; k <= n; k++) if (k / (n + 1) < 1) ts.add(Math.round((k / (n + 1)) * 1e9) / 1e9);
          }
          if (!ts.size) continue;
          const list = [...ts].sort((x, y) => x - y).map((x) => {
            const pos: Position = [a[0]! + (b[0]! - a[0]!) * x, a[1]! + (b[1]! - a[1]!) * x];
            extra.push(pos);
            return { t: x, pos, i: extra.length - 1 };
          });
          cands.set(`${ti}|${chain}|${s}`, list);
        }
        return c;
      });
    });
  }
  const hx = extra.length ? await source.heights(extra, { ...signal, ...progress(0.5, 0.5) }) : [];

  // 3. Geometrías nuevas
  let changed = 0;
  let missing = 0;
  let added = 0;
  const lift = (p: Position, t: DrapeTarget): Position => {
    const h = heightOf(p, t);
    if (h === undefined) return p;
    if (h === null) {
      missing++;
      return p;
    }
    const z = round(h + offset);
    if (p[2] === z) return p;
    changed++;
    return [p[0]!, p[1]!, z, ...p.slice(3)];
  };
  const geometries = targets.map((t, ti) => {
    const before = changed + added;
    let ci = 0;
    const g = follow
      ? walk(
          t.geometry,
          (c) => {
            const chain = ci++;
            const out: Position[] = [];
            for (let s = 0; s < c.length; s++) {
              out.push(lift(c[s]!, t));
              const list = cands.get(`${ti}|${chain}|${s}`);
              if (!list) continue;
              const a = c[s]!;
              const b = c[s + 1]!;
              const len = segLength(a, b);
              const ok = list.filter((x) => hx[x.i!] != null);
              if (!ok.length) continue;
              const xs = [0, ...ok.map((x) => x.t * len), len];
              const zs = [heightOf(a, t)!, ...ok.map((x) => hx[x.i!]!), heightOf(b, t)!];
              for (const k of keepProfile(xs, zs, tol).sort((x, y) => x - y)) {
                const o = ok[k - 1]!;
                out.push([o.pos[0]!, o.pos[1]!, round(hx[o.i!]! + offset)]);
                added++;
              }
            }
            return out;
          },
          (p) => lift(p, t),
        )
      : mapPoints(t.geometry, (p) => lift(p, t));
    return changed + added > before ? g : null;
  });
  return { geometries, changed, missing, added };
}
