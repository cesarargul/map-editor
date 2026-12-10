import type { Geometry, Position } from 'geojson';
import { fromMercator, toMercator } from '../geom/coords.js';
import { mercatorScale } from './offset.js';
import { clipping, type Pair, type PcMultiPolygon, type PcPolygon } from './planar.js';

const toPair = (p: Position): Pair => {
  const m = toMercator(p);
  return [m[0]!, m[1]!];
};

function circle(c: Pair, r: number, segments: number): PcPolygon {
  const ring: Pair[] = [];
  for (let i = 0; i < segments; i++) {
    const a = (2 * Math.PI * i) / segments;
    ring.push([c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)]);
  }
  ring.push([...ring[0]!]);
  return [ring];
}

/** Rectángulo alrededor de un tramo (la mitad de una «cápsula»; los extremos redondos los ponen los círculos). */
function band(a: Pair, b: Pair, r: number): PcPolygon | null {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  if (!len) return null;
  const nx = (-dy / len) * r;
  const ny = (dx / len) * r;
  return [[[a[0] + nx, a[1] + ny], [b[0] + nx, b[1] + ny], [b[0] - nx, b[1] - ny], [a[0] - nx, a[1] - ny], [a[0] + nx, a[1] + ny]]];
}

/** Piezas cuya unión es la zona a distancia ≤ r de las secuencias dadas. */
function corridor(seqs: Pair[][], r: number, segments: number): PcPolygon[] {
  const out: PcPolygon[] = [];
  for (const s of seqs) {
    for (const p of s) out.push(circle(p, r, segments));
    for (let i = 0; i + 1 < s.length; i++) {
      const b = band(s[i]!, s[i + 1]!, r);
      if (b) out.push(b);
    }
  }
  return out;
}

/** Une muchas piezas por grupos (más rápido y estable que una sola unión enorme). */
export function unionAll(pieces: Array<PcPolygon | PcMultiPolygon>): PcMultiPolygon {
  let level = pieces.map((p) => p as PcMultiPolygon | PcPolygon);
  if (!level.length) return [];
  while (level.length > 1) {
    const next: Array<PcMultiPolygon | PcPolygon> = [];
    for (let i = 0; i < level.length; i += 16) {
      const group = level.slice(i, i + 16);
      next.push(clipping.union(group[0]!, ...group.slice(1)));
    }
    level = next;
  }
  const only = level[0]!;
  return (typeof only[0]![0]![0] === 'number' ? [only as PcPolygon] : (only as PcMultiPolygon));
}

const centerLat = (g: Geometry): number => {
  const ps: Position[] = g.type === 'Point' ? [g.coordinates] : g.type === 'MultiPoint' || g.type === 'LineString' ? g.coordinates : g.type === 'MultiLineString' || g.type === 'Polygon' ? g.coordinates.flat() : g.type === 'MultiPolygon' ? g.coordinates.flat(2) : [];
  return ps.reduce((s, p) => s + p[1]!, 0) / Math.max(1, ps.length);
};

/** Zona de influencia en coordenadas planas (Mercator) de una geometría. */
function bufferPlanar(g: Geometry, distance: number, segments: number): PcMultiPolygon {
  const r = Math.abs(distance) * mercatorScale(centerLat(g));
  const ring = (rs: Position[][]) => rs.map((x) => x.map(toPair));
  switch (g.type) {
    case 'Point':
      return distance > 0 ? [circle(toPair(g.coordinates), r, segments)] : [];
    case 'MultiPoint':
      return distance > 0 ? unionAll(g.coordinates.map((p) => circle(toPair(p), r, segments))) : [];
    case 'LineString':
      return distance > 0 ? unionAll(corridor([g.coordinates.map(toPair)], r, segments)) : [];
    case 'MultiLineString':
      return distance > 0 ? unionAll(corridor(g.coordinates.map((l) => l.map(toPair)), r, segments)) : [];
    case 'Polygon':
    case 'MultiPolygon': {
      const polys: PcPolygon[] = g.type === 'Polygon' ? [ring(g.coordinates)] : g.coordinates.map(ring);
      const edges = unionAll(corridor(polys.flat(), r, segments));
      return distance >= 0 ? unionAll([...polys, edges]) : clipping.difference(polys as PcMultiPolygon, edges);
    }
    default:
      return [];
  }
}

const toGeometry = (mp: PcMultiPolygon): Geometry | null => {
  const polys = mp.map((p) => p.map((r) => r.map((xy) => fromMercator(xy))));
  if (!polys.length) return null;
  return polys.length === 1 ? { type: 'Polygon', coordinates: polys[0]! } : { type: 'MultiPolygon', coordinates: polys };
};

/**
 * Zona de influencia (buffer) a `distance` metros: puntos y líneas con distancias positivas; en
 * polígonos, positiva para ampliar y negativa para encoger. `segments`: lados de cada círculo.
 * Devuelve un polígono o multipolígono (2D), o `null` si no queda nada.
 */
export function bufferGeometry(g: Geometry, distance: number, segments = 32): Geometry | null {
  return toGeometry(bufferPlanar(g, distance, segments));
}

/** Zona de influencia de varias geometrías fundida en una. */
export function bufferDissolved(geoms: Geometry[], distance: number, segments = 32): Geometry | null {
  return toGeometry(unionAll(geoms.map((g) => bufferPlanar(g, distance, segments)).filter((m) => m.length)));
}
