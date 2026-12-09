import { formatNumber } from '../i18n.js';
import type { Geometry, Position } from 'geojson';
import { linearParts } from './coords.js';
import { haversine } from './vertex-info.js';

/** Radio de la esfera para áreas (el mismo que usan turf y la mayoría de visores web). */
const R = 6378137;
const RAD = Math.PI / 180;

/** Área (m²) de un anillo sobre la esfera, sin signo. Acepta el anillo abierto o cerrado. */
export function ringAreaM2(ring: Position[]): number {
  const pts = ring.length > 1 && ring[0]![0] === ring[ring.length - 1]![0] && ring[0]![1] === ring[ring.length - 1]![1] ? ring.slice(0, -1) : ring;
  const n = pts.length;
  if (n < 3) return 0;
  let total = 0;
  for (let i = 0; i < n; i++) {
    const prev = pts[(i - 1 + n) % n]!;
    const next = pts[(i + 1) % n]!;
    total += (next[0]! - prev[0]!) * RAD * Math.sin(pts[i]![1]! * RAD);
  }
  return Math.abs((total * R * R) / 2);
}

/** Área (m²) de un polígono o multipolígono (los huecos restan); 0 en otras geometrías. */
export function areaM2(g: Geometry | null): number {
  if (!g) return 0;
  const poly = (rings: Position[][]) => rings.reduce((s, r, i) => s + (i === 0 ? 1 : -1) * ringAreaM2(r), 0);
  if (g.type === 'Polygon') return poly(g.coordinates);
  if (g.type === 'MultiPolygon') return g.coordinates.reduce((s, p) => s + poly(p), 0);
  return 0;
}

export interface PathMeasure {
  /** Longitud horizontal (m). */
  length: number;
  /** Longitud en 3D (m) si todos los puntos tienen Z; si no, `null`. */
  length3d: number | null;
  /** Desnivel entre el primer y el último punto (m), si ambos tienen Z. */
  dz: number | null;
  /** Con 3 o más puntos: área (m²) y perímetro (m) del polígono que forman. */
  area: number | null;
  perimeter: number | null;
}

const hasZ = (p: Position) => p.length > 2 && Number.isFinite(p[2]);

/** Mide un recorrido de puntos (lon, lat[, z]). */
export function measurePath(points: Position[]): PathMeasure {
  let length = 0;
  let length3d: number | null = points.length > 1 && points.every(hasZ) ? 0 : null;
  for (let i = 1; i < points.length; i++) {
    const d = haversine(points[i - 1]!, points[i]!);
    length += d;
    if (length3d !== null) length3d += Math.hypot(d, points[i]![2]! - points[i - 1]![2]!);
  }
  const first = points[0];
  const last = points[points.length - 1];
  const dz = first && last && points.length > 1 && hasZ(first) && hasZ(last) ? last[2]! - first[2]! : null;
  const closed = points.length >= 3;
  return {
    length,
    length3d,
    dz,
    area: closed ? ringAreaM2(points) : null,
    perimeter: closed ? length + haversine(last!, first!) : null,
  };
}

/** Longitud horizontal (m) de líneas o perímetro de polígonos. */
export function lengthOf(g: Geometry | null): number {
  if (!g) return 0;
  let total = 0;
  for (const p of linearParts(g)) for (let i = 1; i < p.coords.length; i++) total += haversine(p.coords[i - 1]!, p.coords[i]!);
  return total;
}

const nf = (v: number, d: number) => formatNumber(v, { minimumFractionDigits: d, maximumFractionDigits: d });

/** «12,35 m» o «1,235 km». */
export function formatLength(m: number): string {
  return m >= 1000 ? `${nf(m / 1000, 3)} km` : `${nf(m, 2)} m`;
}

/** «850,5 m²» o «1,2345 ha (12.345 m²)». */
export function formatArea(m2: number): string {
  return m2 >= 10000 ? `${nf(m2 / 10000, 4)} ha (${nf(m2, 0)} m²)` : `${nf(m2, 1)} m²`;
}
