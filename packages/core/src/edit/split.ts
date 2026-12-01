import type { Geometry, Position } from 'geojson';
import { lerpCoord } from '../snapping/snapper.js';

/**
 * Divide una línea en dos en un punto del segmento `seg` de la parte `part` (`t` de 0 a 1). Si `t` es 0
 * o 1 se corta por ese vértice; si no, se crea un vértice nuevo con la Z interpolada. Devuelve las dos
 * geometrías (la primera conserva el inicio) o `null` si el punto es un extremo de la línea.
 *
 * En una multilínea, la primera geometría conserva las partes anteriores y la segunda las posteriores.
 */
export function splitLine(g: Geometry, part: number[], seg: number, t: number): [Geometry, Geometry] | null {
  const coords = g.type === 'LineString' ? g.coordinates : g.type === 'MultiLineString' ? g.coordinates[part[0]!] : undefined;
  if (!coords || seg < 0 || seg + 1 >= coords.length) return null;
  let first: Position[];
  let second: Position[];
  if (t <= 0 || t >= 1) {
    const k = t <= 0 ? seg : seg + 1;
    if (k === 0 || k === coords.length - 1) return null; // un extremo: no hay nada que dividir
    first = coords.slice(0, k + 1);
    second = coords.slice(k);
  } else {
    const p = lerpCoord(coords[seg]!, coords[seg + 1]!, t, true);
    first = [...coords.slice(0, seg + 1), p];
    second = [[...p], ...coords.slice(seg + 1)];
  }
  if (g.type === 'LineString') return [{ type: 'LineString', coordinates: first }, { type: 'LineString', coordinates: second }];
  const i = part[0]!;
  const all = (g as Extract<Geometry, { type: 'MultiLineString' }>).coordinates;
  return [
    { type: 'MultiLineString', coordinates: [...all.slice(0, i), first] },
    { type: 'MultiLineString', coordinates: [second, ...all.slice(i + 1)] },
  ];
}
