import type { Geometry, Position } from 'geojson';
import * as pcModule from 'polygon-clipping';
import type { MultiPolygon as PcMultiPolygon, Pair, Polygon as PcPolygon } from 'polygon-clipping';
import { fromMercator, toMercator } from '../geom/coords.js';

/**
 * Operaciones entre polígonos (unión, intersección, diferencia) con `polygon-clipping`, en Web
 * Mercator (metros, plano). El paquete solo exporta por defecto en ESM y con nombre en CommonJS.
 */
export const clipping = ((pcModule as unknown as { default?: typeof pcModule }).default ?? pcModule) as typeof pcModule;
export type { PcMultiPolygon, PcPolygon, Pair };

/** Clave de una posición plana (redondeo a 0,1 mm) para reconocer vértices originales. */
const keyOf = (x: number, y: number) => `${Math.round(x * 1e4)},${Math.round(y * 1e4)}`;

/**
 * Pasa geometrías a coordenadas planas y las devuelve a lon/lat recuperando exactamente los vértices
 * originales (con su Z). Los vértices nuevos (cruces) toman la Z interpolada del borde original en
 * el que caen; si no caen en ninguno, quedan sin Z y la capa la completa al guardar.
 */
export class PlanarRestorer {
  private readonly originals = new Map<string, Position>();
  private readonly segments: Array<{ a: Position; b: Position; ma: Position; mb: Position }> = [];

  /** Registra las posiciones de unas secuencias (anillos o líneas) como originales. */
  addSequences(seqs: Position[][]): void {
    for (const seq of seqs) {
      const m = seq.map(toMercator);
      seq.forEach((p, i) => this.originals.set(keyOf(m[i]![0]!, m[i]![1]!), p));
      for (let i = 0; i + 1 < seq.length; i++) this.segments.push({ a: seq[i]!, b: seq[i + 1]!, ma: m[i]!, mb: m[i + 1]! });
    }
  }

  addGeometry(g: Geometry): void {
    if (g.type === 'Polygon') this.addSequences(g.coordinates);
    else if (g.type === 'MultiPolygon') this.addSequences(g.coordinates.flat());
    else if (g.type === 'LineString') this.addSequences([g.coordinates]);
    else if (g.type === 'MultiLineString') this.addSequences(g.coordinates);
  }

  toPlanar(g: Geometry): PcMultiPolygon {
    const ring = (r: Position[]): Pair[] => r.map((p) => {
      const m = toMercator(p);
      return [m[0]!, m[1]!];
    });
    if (g.type === 'Polygon') return [g.coordinates.map(ring)];
    if (g.type === 'MultiPolygon') return g.coordinates.map((p) => p.map(ring));
    return [];
  }

  /** Posición lon/lat (con Z si se puede) de un punto plano. */
  restore(x: number, y: number): Position {
    const orig = this.originals.get(keyOf(x, y));
    if (orig) return [...orig];
    const out = fromMercator([x, y]);
    for (const s of this.segments) {
      const za = s.a[2];
      const zb = s.b[2];
      if (za === undefined || zb === undefined) continue;
      const dx = s.mb[0]! - s.ma[0]!;
      const dy = s.mb[1]! - s.ma[1]!;
      const len2 = dx * dx + dy * dy;
      if (!len2) continue;
      const t = ((x - s.ma[0]!) * dx + (y - s.ma[1]!) * dy) / len2;
      if (t < 0 || t > 1) continue;
      if (Math.hypot(s.ma[0]! + dx * t - x, s.ma[1]! + dy * t - y) < 1e-3) return [out[0]!, out[1]!, za + (zb - za) * t];
    }
    return out;
  }

  /** Multipolígono plano → Polygon (si tiene una parte) o MultiPolygon en lon/lat. */
  fromPlanar(mp: PcMultiPolygon): Geometry | null {
    const polys = mp.map((poly) => poly.map((r) => r.map(([x, y]) => this.restore(x, y))));
    if (!polys.length) return null;
    return polys.length === 1 ? { type: 'Polygon', coordinates: polys[0]! } : { type: 'MultiPolygon', coordinates: polys };
  }
}
