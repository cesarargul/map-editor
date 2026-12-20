/**
 * Red de triángulos (TIN) a partir de los vértices con Z de la cartografía de referencia:
 * Delaunay con líneas de rotura (los tramos de las geometrías marcadas se fuerzan como aristas).
 */
import Delaunator from 'delaunator';
import Constrainautor from '@kninnug/constrainautor';
import type { Geometry, Polygon, Position } from 'geojson';
import { Frame } from '../processing/core.js';
import type { ElevationSource } from './sources.js';

export interface TinInput {
  geometry: Geometry;
  /** Sus tramos son líneas de rotura. */
  breaklines: boolean;
}

export interface TinOptions {
  /** Se quitan los triángulos con algún lado más largo (metros; 0 = sin límite). */
  maxEdge?: number;
}

export interface TinStats {
  points: number;
  triangles: number;
  /** Líneas de rotura que no se han podido forzar (se cruzan con otra). */
  skippedBreaklines: number;
}

/** Recorre las «cadenas» de vértices de una geometría (líneas y anillos). */
function chains(g: Geometry, out: Position[][]): void {
  switch (g.type) {
    case 'Point':
      out.push([g.coordinates]);
      break;
    case 'MultiPoint':
      for (const p of g.coordinates) out.push([p]);
      break;
    case 'LineString':
      out.push(g.coordinates);
      break;
    case 'MultiLineString':
    case 'Polygon':
      for (const c of g.coordinates) out.push(c);
      break;
    case 'MultiPolygon':
      for (const p of g.coordinates) for (const r of p) out.push(r);
      break;
    case 'GeometryCollection':
      for (const x of g.geometries) chains(x, out);
      break;
  }
}

export class Tin implements ElevationSource {
  readonly stats: TinStats;
  private readonly xs: Float64Array;
  private readonly ys: Float64Array;
  private readonly zs: Float64Array;
  /** Índices de vértices por triángulo (3 por triángulo, solo los que quedan). */
  private readonly tris: Uint32Array;
  private readonly cell: number;
  private readonly minX: number;
  private readonly minY: number;
  private readonly cols: number;
  private readonly rows: number;
  private readonly buckets: Map<number, number[]> = new Map();

  constructor(
    inputs: readonly TinInput[],
    private readonly frame: Frame,
    opts: TinOptions = {},
  ) {
    const xs: number[] = [];
    const ys: number[] = [];
    const zs: number[] = [];
    const seen = new Map<string, number>();
    const edges: [number, number][] = [];
    let ox: number | null = null;
    let oy = 0;
    const add = (p: Position): number => {
      const z = p[2];
      if (z === undefined || !Number.isFinite(z)) return -1;
      let [x, y] = frame.fwd(p);
      if (ox === null) {
        ox = x;
        oy = y;
      }
      x -= ox;
      y -= oy;
      const key = `${Math.round(x * 1000)},${Math.round(y * 1000)}`;
      const had = seen.get(key);
      if (had !== undefined) return had;
      seen.set(key, xs.length);
      xs.push(x);
      ys.push(y);
      zs.push(z);
      return xs.length - 1;
    };
    for (const inp of inputs) {
      const cs: Position[][] = [];
      chains(inp.geometry, cs);
      for (const c of cs) {
        let prev = -1;
        for (const p of c) {
          const i = add(p);
          if (inp.breaklines && prev >= 0 && i >= 0 && i !== prev) edges.push([prev, i]);
          prev = i;
        }
      }
    }
    this.originX = ox ?? 0;
    this.originY = oy;
    this.xs = Float64Array.from(xs);
    this.ys = Float64Array.from(ys);
    this.zs = Float64Array.from(zs);
    let skipped = 0;
    let tri: Uint32Array = new Uint32Array(0);
    if (xs.length >= 3) {
      const coords = new Float64Array(xs.length * 2);
      for (let i = 0; i < xs.length; i++) {
        coords[2 * i] = xs[i]!;
        coords[2 * i + 1] = ys[i]!;
      }
      const del = new Delaunator(coords);
      if (edges.length) {
        const con = new Constrainautor(del);
        const done = new Set<string>();
        for (const [a, b] of edges) {
          const k = a < b ? `${a},${b}` : `${b},${a}`;
          if (done.has(k)) continue;
          done.add(k);
          try {
            con.constrainOne(a, b);
          } catch {
            skipped++;
          }
        }
      }
      tri = del.triangles;
    }
    // Quitar triángulos degenerados y los de lados demasiado largos
    const max2 = opts.maxEdge && opts.maxEdge > 0 ? opts.maxEdge ** 2 : Infinity;
    const keep: number[] = [];
    for (let t = 0; t < tri.length; t += 3) {
      const a = tri[t]!;
      const b = tri[t + 1]!;
      const c = tri[t + 2]!;
      const d2 = (i: number, j: number) => (this.xs[i]! - this.xs[j]!) ** 2 + (this.ys[i]! - this.ys[j]!) ** 2;
      if (d2(a, b) > max2 || d2(b, c) > max2 || d2(c, a) > max2) continue;
      const area = (this.xs[b]! - this.xs[a]!) * (this.ys[c]! - this.ys[a]!) - (this.xs[c]! - this.xs[a]!) * (this.ys[b]! - this.ys[a]!);
      if (Math.abs(area) < 1e-9) continue;
      keep.push(a, b, c);
    }
    this.tris = Uint32Array.from(keep);
    const n = this.tris.length / 3;
    this.stats = { points: xs.length, triangles: n, skippedBreaklines: skipped };
    // Índice por celdas
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < xs.length; i++) {
      minX = Math.min(minX, xs[i]!);
      minY = Math.min(minY, ys[i]!);
      maxX = Math.max(maxX, xs[i]!);
      maxY = Math.max(maxY, ys[i]!);
    }
    this.minX = Number.isFinite(minX) ? minX : 0;
    this.minY = Number.isFinite(minY) ? minY : 0;
    const w = Math.max(1, maxX - minX);
    const h = Math.max(1, maxY - minY);
    this.cell = Math.max(0.5, Math.sqrt((w * h) / Math.max(1, n)) * 2);
    this.cols = Math.ceil(w / this.cell) + 1;
    this.rows = Math.ceil(h / this.cell) + 1;
    for (let t = 0; t < n; t++) {
      const [a, b, c] = [this.tris[3 * t]!, this.tris[3 * t + 1]!, this.tris[3 * t + 2]!];
      const c0 = this.col(Math.min(this.xs[a]!, this.xs[b]!, this.xs[c]!));
      const c1 = this.col(Math.max(this.xs[a]!, this.xs[b]!, this.xs[c]!));
      const r0 = this.row(Math.min(this.ys[a]!, this.ys[b]!, this.ys[c]!));
      const r1 = this.row(Math.max(this.ys[a]!, this.ys[b]!, this.ys[c]!));
      for (let r = r0; r <= r1; r++)
        for (let cc = c0; cc <= c1; cc++) {
          const k = r * this.cols + cc;
          let arr = this.buckets.get(k);
          if (!arr) this.buckets.set(k, (arr = []));
          arr.push(t);
        }
    }
  }

  private readonly originX: number;
  private readonly originY: number;

  private col(x: number): number {
    return Math.max(0, Math.min(this.cols - 1, Math.floor((x - this.minX) / this.cell)));
  }
  private row(y: number): number {
    return Math.max(0, Math.min(this.rows - 1, Math.floor((y - this.minY) / this.cell)));
  }

  /** Altura en (lon, lat) interpolada en su triángulo; `null` fuera de la red. */
  heightAt(p: Position): number | null {
    if (!this.tris.length) return null;
    const [mx, my] = this.frame.fwd(p);
    const x = mx - this.originX;
    const y = my - this.originY;
    const list = this.buckets.get(this.row(y) * this.cols + this.col(x));
    if (!list) return null;
    const eps = 1e-9;
    for (const t of list) {
      const a = this.tris[3 * t]!;
      const b = this.tris[3 * t + 1]!;
      const c = this.tris[3 * t + 2]!;
      const x1 = this.xs[a]!;
      const y1 = this.ys[a]!;
      const det = (this.ys[b]! - this.ys[c]!) * (x1 - this.xs[c]!) + (this.xs[c]! - this.xs[b]!) * (y1 - this.ys[c]!);
      const l1 = ((this.ys[b]! - this.ys[c]!) * (x - this.xs[c]!) + (this.xs[c]! - this.xs[b]!) * (y - this.ys[c]!)) / det;
      const l2 = ((this.ys[c]! - y1) * (x - this.xs[c]!) + (x1 - this.xs[c]!) * (y - this.ys[c]!)) / det;
      const l3 = 1 - l1 - l2;
      if (l1 >= -eps && l2 >= -eps && l3 >= -eps) return l1 * this.zs[a]! + l2 * this.zs[b]! + l3 * this.zs[c]!;
    }
    return null;
  }

  /** Fracciones (0–1) del tramo a→b donde cruza aristas de la red (donde cambia la pendiente). */
  breaks(a: Position, b: Position): number[] {
    if (!this.tris.length) return [];
    const [ax0, ay0] = this.frame.fwd(a);
    const [bx0, by0] = this.frame.fwd(b);
    const ax = ax0 - this.originX;
    const ay = ay0 - this.originY;
    const bx = bx0 - this.originX;
    const by = by0 - this.originY;
    const seen = new Set<number>();
    const out: number[] = [];
    const dx = bx - ax;
    const dy = by - ay;
    for (let r = this.row(Math.min(ay, by)); r <= this.row(Math.max(ay, by)); r++)
      for (let c = this.col(Math.min(ax, bx)); c <= this.col(Math.max(ax, bx)); c++)
        for (const t of this.buckets.get(r * this.cols + c) ?? []) {
          if (seen.has(t)) continue;
          seen.add(t);
          for (let e = 0; e < 3; e++) {
            const i = this.tris[3 * t + e]!;
            const j = this.tris[3 * t + ((e + 1) % 3)]!;
            const ex = this.xs[j]! - this.xs[i]!;
            const ey = this.ys[j]! - this.ys[i]!;
            const den = dx * ey - dy * ex;
            if (Math.abs(den) < 1e-12) continue;
            const qx = this.xs[i]! - ax;
            const qy = this.ys[i]! - ay;
            const s = (qx * ey - qy * ex) / den;
            const u = (qx * dy - qy * dx) / den;
            if (s > 0 && s < 1 && u >= 0 && u <= 1) out.push(s);
          }
        }
    return out;
  }

  async heights(points: Position[]): Promise<(number | null)[]> {
    return points.map((p) => this.heightAt(p));
  }

  /** Triángulos como polígonos 3D (lon, lat, z). */
  triangles(): Polygon[] {
    const out: Polygon[] = [];
    const pos = (i: number) => this.frame.invZ(this.xs[i]! + this.originX, this.ys[i]! + this.originY, this.zs[i]!);
    for (let t = 0; t < this.tris.length; t += 3) {
      const a = pos(this.tris[t]!);
      out.push({ type: 'Polygon', coordinates: [[a, pos(this.tris[t + 1]!), pos(this.tris[t + 2]!), a]] });
    }
    return out;
  }
}
