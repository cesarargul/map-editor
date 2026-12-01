import type { Geometry, Position } from 'geojson';
import { toMercator } from '../geom/coords.js';
import { clipping, PlanarRestorer } from './planar.js';

/** Tipo de geometría a efectos de unir: puntos, líneas o polígonos. */
export function family(g: Geometry | null | undefined): 'point' | 'line' | 'polygon' | null {
  switch (g?.type) {
    case 'Point':
    case 'MultiPoint':
      return 'point';
    case 'LineString':
    case 'MultiLineString':
      return 'line';
    case 'Polygon':
    case 'MultiPolygon':
      return 'polygon';
    default:
      return null;
  }
}

/** Dos posiciones coinciden en planta (a menos de 1 mm). */
function samePlace(a: Position, b: Position): boolean {
  const ma = toMercator(a);
  const mb = toMercator(b);
  return Math.hypot(ma[0]! - mb[0]!, ma[1]! - mb[1]!) < 1e-3;
}

/**
 * Encadena líneas que se tocan por los extremos (dándoles la vuelta si hace falta). Devuelve una
 * LineString si todo queda encadenado o una MultiLineString con las cadenas que resulten.
 */
export function mergeLines(geoms: Geometry[]): Geometry {
  const pending: Position[][] = geoms.flatMap((g) => (g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [])).filter((l) => l.length >= 2);
  const chains: Position[][] = [];
  while (pending.length) {
    let chain = [...pending.shift()!];
    let grew = true;
    while (grew) {
      grew = false;
      for (let i = 0; i < pending.length; i++) {
        const l = pending[i]!;
        const head = chain[0]!;
        const tail = chain[chain.length - 1]!;
        let next: Position[] | null = null;
        if (samePlace(tail, l[0]!)) next = [...chain, ...l.slice(1)];
        else if (samePlace(tail, l[l.length - 1]!)) next = [...chain, ...l.slice(0, -1).reverse()];
        else if (samePlace(head, l[l.length - 1]!)) next = [...l.slice(0, -1), ...chain];
        else if (samePlace(head, l[0]!)) next = [...l.slice(1).reverse(), ...chain];
        if (next) {
          chain = next;
          pending.splice(i, 1);
          grew = true;
          break;
        }
      }
    }
    chains.push(chain);
  }
  return chains.length === 1 ? { type: 'LineString', coordinates: chains[0]! } : { type: 'MultiLineString', coordinates: chains };
}

/** Fusiona polígonos quitando los bordes compartidos (unión). Si no se tocan, queda un multipolígono. */
export function mergePolygons(geoms: Geometry[]): Geometry | null {
  const r = new PlanarRestorer();
  for (const g of geoms) r.addGeometry(g);
  const planar = geoms.map((g) => r.toPlanar(g));
  if (!planar.length) return null;
  return r.fromPlanar(clipping.union(planar[0]!, ...planar.slice(1)));
}

/** Junta puntos en un multipunto. */
export function mergePoints(geoms: Geometry[]): Geometry {
  return { type: 'MultiPoint', coordinates: geoms.flatMap((g) => (g.type === 'Point' ? [g.coordinates] : g.type === 'MultiPoint' ? g.coordinates : [])) };
}

/** Une geometrías del mismo tipo: puntos → multipunto, líneas → encadenadas, polígonos → unión. */
export function mergeGeometries(geoms: Geometry[]): Geometry | null {
  const f = family(geoms[0]);
  if (!f || geoms.some((g) => family(g) !== f)) return null;
  return f === 'point' ? mergePoints(geoms) : f === 'line' ? mergeLines(geoms) : mergePolygons(geoms);
}
