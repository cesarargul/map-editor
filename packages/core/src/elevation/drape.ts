/**
 * «Subir a cota»: da a cada vértice la altura de una superficie (TIN o MDT) más un desplazamiento.
 * No añade ni quita vértices: solo cambia su Z.
 */
import type { Geometry, Position } from 'geojson';
import { mapCoords } from '../geom/coords.js';
import type { ElevationSource, HeightsOptions } from './sources.js';

export interface DrapeOptions extends HeightsOptions {
  /** Metros que se suman a la altura de la superficie. */
  offset?: number;
  /** Solo los vértices sin Z (o con la Z por defecto de su capa, `defaultZ`). */
  onlyMissing?: boolean;
}

export interface DrapeTarget {
  geometry: Geometry;
  /** Z por defecto de la capa (con `onlyMissing` cuenta como «sin cota»). */
  defaultZ?: number;
}

export interface DrapeResult {
  /** Geometrías nuevas (`null` si no ha cambiado ningún vértice). */
  geometries: (Geometry | null)[];
  /** Vértices cambiados. */
  changed: number;
  /** Vértices sin altura en la superficie (se quedan como estaban). */
  missing: number;
}

const round = (z: number) => Math.round(z * 1000) / 1000;

function needs(p: Position, t: DrapeTarget, onlyMissing: boolean): boolean {
  if (!onlyMissing) return true;
  const z = p[2];
  return z === undefined || !Number.isFinite(z) || (t.defaultZ !== undefined && z === t.defaultZ);
}

export async function drapeGeometries(targets: readonly DrapeTarget[], source: ElevationSource, opts: DrapeOptions = {}): Promise<DrapeResult> {
  const onlyMissing = !!opts.onlyMissing;
  const offset = opts.offset ?? 0;
  // Puntos únicos a consultar
  const keys = new Map<string, number>();
  const pts: Position[] = [];
  const keyOf = (p: Position) => `${p[0]},${p[1]}`;
  for (const t of targets)
    mapCoords(t.geometry, (p) => {
      if (needs(p, t, onlyMissing)) {
        const k = keyOf(p);
        if (!keys.has(k)) {
          keys.set(k, pts.length);
          pts.push([p[0]!, p[1]!]);
        }
      }
      return p;
    });
  const hs = pts.length ? await source.heights(pts, { ...(opts.signal ? { signal: opts.signal } : {}), ...(opts.onProgress ? { onProgress: opts.onProgress } : {}) }) : [];
  let changed = 0;
  let missing = 0;
  const geometries = targets.map((t) => {
    let any = false;
    const g = mapCoords(t.geometry, (p) => {
      if (!needs(p, t, onlyMissing)) return p;
      const h = hs[keys.get(keyOf(p))!];
      if (h === null || h === undefined) {
        missing++;
        return p;
      }
      const z = round(h + offset);
      if (p[2] === z) return p;
      any = true;
      changed++;
      return [p[0]!, p[1]!, z, ...p.slice(3)];
    });
    return any ? g : null;
  });
  return { geometries, changed, missing };
}
