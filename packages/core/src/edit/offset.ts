import type { Geometry, Position } from 'geojson';
import { fromMercator, toMercator } from '../geom/coords.js';

/** Factor de Web Mercator en una latitud: un metro sobre el terreno son `k` metros Mercator. */
export const mercatorScale = (lat: number) => 1 / Math.cos((lat * Math.PI) / 180);

const meanLat = (pts: Position[]) => pts.reduce((s, p) => s + p[1]!, 0) / Math.max(1, pts.length);

/**
 * Línea paralela a `coords` a `distance` metros: positivo a la izquierda según el sentido de la
 * línea, negativo a la derecha. En los vértices se prolongan los tramos hasta cortarse (con un
 * límite para ángulos muy agudos, donde se achaflana). Conserva la Z de cada vértice.
 */
export function offsetLineCoords(coords: Position[], distance: number): Position[] {
  if (coords.length < 2 || distance === 0) return coords.map((c) => [...c]);
  const d = distance * mercatorScale(meanLat(coords));
  const m = coords.map(toMercator);
  // Tramos desplazados
  const segs: Array<{ a: [number, number]; b: [number, number]; dir: [number, number] } | null> = [];
  for (let i = 0; i + 1 < m.length; i++) {
    const dx = m[i + 1]![0]! - m[i]![0]!;
    const dy = m[i + 1]![1]! - m[i]![1]!;
    const len = Math.hypot(dx, dy);
    if (!len) {
      segs.push(null);
      continue;
    }
    const nx = -dy / len;
    const ny = dx / len; // normal a la izquierda
    segs.push({ a: [m[i]![0]! + nx * d, m[i]![1]! + ny * d], b: [m[i + 1]![0]! + nx * d, m[i + 1]![1]! + ny * d], dir: [dx / len, dy / len] });
  }
  const withZ = (xy: [number, number], src: Position): Position => {
    const p = fromMercator(xy);
    return src.length > 2 ? [p[0]!, p[1]!, src[2]!] : p;
  };
  const out: Position[] = [];
  const valid = segs.map((s, i) => ({ s, i })).filter((x): x is { s: NonNullable<typeof x.s>; i: number } => !!x.s);
  if (!valid.length) return coords.map((c) => [...c]);
  out.push(withZ(valid[0]!.s.a, coords[valid[0]!.i]!));
  for (let k = 1; k < valid.length; k++) {
    const p = valid[k - 1]!.s;
    const q = valid[k]!.s;
    const vertex = coords[valid[k]!.i]!;
    const cross = p.dir[0] * q.dir[1] - p.dir[1] * q.dir[0];
    if (Math.abs(cross) < 1e-9) {
      out.push(withZ(q.a, vertex)); // alineados
      continue;
    }
    // Intersección de las dos rectas desplazadas
    const t = ((q.a[0] - p.a[0]) * q.dir[1] - (q.a[1] - p.a[1]) * q.dir[0]) / cross;
    const ix: [number, number] = [p.a[0] + p.dir[0] * t, p.a[1] + p.dir[1] * t];
    const mv = toMercator(vertex);
    if (Math.hypot(ix[0] - mv[0]!, ix[1] - mv[1]!) > 4 * Math.abs(d)) {
      out.push(withZ(p.b, vertex), withZ(q.a, vertex)); // ángulo muy agudo: chaflán
    } else out.push(withZ(ix, vertex));
  }
  const last = valid[valid.length - 1]!;
  out.push(withZ(last.s.b, coords[last.i + 1]!));
  return out;
}

/** Paralela de una línea o multilínea (`null` en otras geometrías). */
export function offsetLine(g: Geometry, distance: number): Geometry | null {
  if (g.type === 'LineString') return { type: 'LineString', coordinates: offsetLineCoords(g.coordinates, distance) };
  if (g.type === 'MultiLineString') return { type: 'MultiLineString', coordinates: g.coordinates.map((c) => offsetLineCoords(c, distance)) };
  return null;
}
