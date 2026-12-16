import type { Geometry, Position } from 'geojson';
import type { CoreKey } from '../messages/index.js';
import { fromMercator, mapCoords, toMercator } from '../geom/coords.js';
import { mercatorScale } from './offset.js';

/**
 * Herramientas de tipo CAD: operaciones geométricas puras (sin editor). Se calculan en Web Mercator,
 * con las distancias en metros sobre el terreno corregidas con la escala de la latitud, y conservan
 * la Z de los vértices (interpolada en los vértices nuevos).
 */

type XY = [number, number];
const RAD = Math.PI / 180;

const m = (c: Position): Position => toMercator(c);
const g = (c: Position): Position => fromMercator(c);
const sub = (a: Position, b: Position): XY => [a[0]! - b[0]!, a[1]! - b[1]!];
const len = (v: XY) => Math.hypot(v[0], v[1]);
const unit = (v: XY): XY => {
  const l = len(v);
  return l ? [v[0] / l, v[1] / l] : [0, 0];
};
const withZ = (xy: XY, z: number | undefined): Position => (z !== undefined ? [xy[0], xy[1], z] : [xy[0], xy[1]]);
/** Interpola dos posiciones Mercator (y su Z si ambas la tienen). */
const lerp = (a: Position, b: Position, t: number): Position => {
  const xy: XY = [a[0]! + (b[0]! - a[0]!) * t, a[1]! + (b[1]! - a[1]!) * t];
  const za = a[2];
  const zb = b[2];
  return withZ(xy, za !== undefined && zb !== undefined ? za + (zb - za) * t : (za ?? zb));
};
const meanLat = (coords: Position[]) => coords.reduce((s, c) => s + c[1]!, 0) / Math.max(1, coords.length);
const isClosed = (c: Position[]) => c.length > 2 && c[0]![0] === c[c.length - 1]![0] && c[0]![1] === c[c.length - 1]![1];

/** Error de una operación CAD con su clave de mensaje (`core.cad.*`). */
export class CadError extends Error {
  constructor(readonly key: CoreKey) {
    super(key);
  }
}

// --- Restricciones de dirección (ortogonalidad, guías) ------------------------------------------

/**
 * Proyecta `cursor` sobre la dirección desde `anchor` más cercana entre los múltiplos de `stepDeg`
 * respecto a `refAngle` (radianes, en Mercator: 0 = este, antihorario). Devuelve el punto (lon, lat)
 * y el ángulo elegido, o `null` si el cursor está sobre el ancla.
 */
export function constrainAngle(anchor: Position, cursor: Position, refAngle: number, stepDeg: number): { coord: Position; angle: number } | null {
  const a = m(anchor);
  const v = sub(m(cursor), a);
  const d = len(v);
  if (!d) return null;
  const step = stepDeg * RAD;
  const rel = Math.atan2(v[1], v[0]) - refAngle;
  const angle = refAngle + Math.round(rel / step) * step;
  const dir: XY = [Math.cos(angle), Math.sin(angle)];
  const along = v[0] * dir[0] + v[1] * dir[1];
  if (along <= 0) return null;
  return { coord: g([a[0]! + dir[0] * along, a[1]! + dir[1] * along]), angle };
}

/** Ángulo (radianes, Mercator) del segmento de `a` a `b`. */
export function segmentAngle(a: Position, b: Position): number {
  const v = sub(m(b), m(a));
  return Math.atan2(v[1], v[0]);
}

/** Proyección de `p` sobre la recta que pasa por `origin` con ángulo `angle` (Mercator). */
export function projectOnRay(origin: Position, angle: number, p: Position): Position {
  const o = m(origin);
  const v = sub(m(p), o);
  const dir: XY = [Math.cos(angle), Math.sin(angle)];
  const t = v[0] * dir[0] + v[1] * dir[1];
  return g([o[0]! + dir[0] * t, o[1]! + dir[1] * t]);
}

/**
 * Corte de la recta (`origin`, `angle`) con el segmento `a`–`b`; `null` si son paralelas o el corte
 * cae fuera del segmento. La Z se interpola en el segmento.
 */
export function rayHitsSegment(origin: Position, angle: number, a: Position, b: Position): Position | null {
  const o = m(origin);
  const ma = m(a);
  const mb = m(b);
  const d: XY = [Math.cos(angle), Math.sin(angle)];
  const e = sub(mb, ma);
  const den = d[0] * e[1] - d[1] * e[0];
  if (Math.abs(den) < 1e-12) return null;
  const w = sub(ma, o);
  const u = (w[0] * d[1] - w[1] * d[0]) / den; // posición en el segmento
  if (u < -1e-9 || u > 1 + 1e-9) return null;
  return g(lerp(ma, mb, Math.max(0, Math.min(1, u))));
}

/** Pie de la perpendicular desde `p` a la recta `a`–`b` (`null` si cae fuera del segmento). */
export function perpendicularFoot(p: Position, a: Position, b: Position): Position | null {
  const mp = m(p);
  const ma = m(a);
  const mb = m(b);
  const e = sub(mb, ma);
  const l2 = e[0] * e[0] + e[1] * e[1];
  if (!l2) return null;
  const t = ((mp[0]! - ma[0]!) * e[0] + (mp[1]! - ma[1]!) * e[1]) / l2;
  if (t < 0 || t > 1) return null;
  return g(lerp(ma, mb, t));
}

// --- Ortogonalizar -----------------------------------------------------------------------------

/** Orientación dominante (radianes) de un conjunto de anillos o líneas: media de los ángulos módulo 90°, ponderada por la longitud. */
function dominantAngle(parts: Position[][]): number {
  let sx = 0;
  let sy = 0;
  for (const p of parts) {
    for (let i = 0; i + 1 < p.length; i++) {
      const v = sub(p[i + 1]!, p[i]!);
      const l = len(v);
      const a = Math.atan2(v[1], v[0]) * 4;
      sx += l * Math.cos(a);
      sy += l * Math.sin(a);
    }
  }
  return Math.atan2(sy, sx) / 4;
}

const rotate = (p: Position, c: number, s: number): Position => withZ([p[0]! * c - p[1]! * s, p[0]! * s + p[1]! * c], p[2]);

/**
 * Cuadra un anillo o una línea ya girados para que la orientación dominante sea la de los ejes: cada
 * tramo pasa a ser horizontal o vertical (los vértices entre tramos de la misma dirección sobran) y
 * cada esquina queda en el cruce de sus dos tramos. `maxDev`: desviación máxima (radianes) permitida.
 */
function squarePart(pts: Position[], closed: boolean, maxDev: number): Position[] {
  const v = closed ? pts.slice(0, -1) : pts;
  const n = v.length;
  const edges = closed ? n : n - 1;
  if (edges < (closed ? 4 : 1)) throw new CadError('core.cad.ortho.tooFew');
  // Tramo i: de v[i] a v[(i+1) % n]. Horizontal si está más cerca de 0° que de 90°.
  const horiz: boolean[] = [];
  for (let i = 0; i < edges; i++) {
    const d = sub(v[(i + 1) % n]!, v[i]!);
    const a = Math.atan2(Math.abs(d[1]), Math.abs(d[0]));
    if (Math.min(a, Math.PI / 2 - a) > maxDev) throw new CadError('core.cad.ortho.angle');
    horiz.push(a < Math.PI / 4);
  }
  if (closed && horiz.every((h) => h === horiz[0])) throw new CadError('core.cad.ortho.degenerate');
  // Tramos consecutivos de la misma dirección forman un «lado»: su coordenada es la media ponderada
  const runOf: number[] = new Array(edges);
  const runs: Array<{ horiz: boolean; sum: number; w: number }> = [];
  // En anillos, empezar en un cambio de dirección para no partir un lado en dos
  let start = 0;
  if (closed) while (horiz[start] === horiz[(start - 1 + edges) % edges]) start++;
  for (let k = 0; k < edges; k++) {
    const i = (start + k) % edges;
    const prev = k > 0 ? (start + k - 1) % edges : -1;
    if (prev < 0 || horiz[prev] !== horiz[i]) runs.push({ horiz: horiz[i]!, sum: 0, w: 0 });
    const r = runs[runs.length - 1]!;
    const a = v[i]!;
    const b = v[(i + 1) % n]!;
    const w = Math.max(len(sub(b, a)), 1e-9);
    r.sum += w * (r.horiz ? (a[1]! + b[1]!) / 2 : (a[0]! + b[0]!) / 2);
    r.w += w;
    runOf[i] = runs.length - 1;
  }
  const value = (r: number) => runs[r]!.sum / runs[r]!.w;
  const out: Position[] = [];
  const corner = (vertex: Position, r1: number, r2: number) => {
    const a = runs[r1]!;
    const x = a.horiz ? value(r2) : value(r1);
    const y = a.horiz ? value(r1) : value(r2);
    out.push(withZ([x, y], vertex[2]));
  };
  if (closed) {
    for (let k = 0; k < edges; k++) {
      const i = (start + k) % edges;
      const prev = (i - 1 + edges) % edges;
      if (runOf[prev] !== runOf[i]) corner(v[i]!, runOf[prev]!, runOf[i]!);
    }
    if (out.length < 4) throw new CadError('core.cad.ortho.degenerate');
    out.push([...out[0]!]);
  } else {
    // Extremos: se quedan sobre su lado
    const end = (vertex: Position, r: number) => {
      const run = runs[r]!;
      out.push(withZ(run.horiz ? [vertex[0]!, value(r)] : [value(r), vertex[1]!], vertex[2]));
    };
    end(v[0]!, runOf[0]!);
    for (let i = 1; i < n - 1; i++) if (runOf[i - 1] !== runOf[i]) corner(v[i]!, runOf[i - 1]!, runOf[i]!);
    end(v[n - 1]!, runOf[edges - 1]!);
  }
  return out;
}

/**
 * Ortogonaliza (cuadra) polígonos y líneas: todos sus ángulos pasan a ser rectos, girando cada tramo
 * lo mínimo hacia la orientación dominante de la geometría (los huecos usan la de su polígono). Los
 * vértices intermedios de un lado recto desaparecen. Lanza `CadError` si algún ángulo se aleja más de
 * `maxDeviationDeg` de 0° o 90° respecto a esa orientación (no es una forma «casi rectangular»).
 */
export function orthogonalize(geometry: Geometry, maxDeviationDeg = 20): Geometry {
  const maxDev = maxDeviationDeg * RAD;
  const doParts = (parts: Position[][], closed: boolean): Position[][] => {
    const merc = parts.map((p) => p.map(m));
    const theta = dominantAngle(merc);
    const c = Math.cos(-theta);
    const s = Math.sin(-theta);
    const cb = Math.cos(theta);
    const sb = Math.sin(theta);
    return merc.map((p) => squarePart(p.map((q) => rotate(q, c, s)), closed && isClosed(p), maxDev).map((q) => g(rotate(q, cb, sb))));
  };
  switch (geometry.type) {
    case 'Polygon':
      return { type: 'Polygon', coordinates: doParts(geometry.coordinates, true) };
    case 'MultiPolygon':
      return { type: 'MultiPolygon', coordinates: geometry.coordinates.map((poly) => doParts(poly, true)) };
    case 'LineString':
      return { type: 'LineString', coordinates: doParts([geometry.coordinates], isClosed(geometry.coordinates))[0]! };
    case 'MultiLineString':
      return { type: 'MultiLineString', coordinates: geometry.coordinates.map((l) => doParts([l], isClosed(l))[0]!) };
    default:
      throw new CadError('core.cad.ortho.kind');
  }
}

// --- Empalme -------------------------------------------------------------------------------------

/**
 * Redondea la esquina del vértice `index` de una línea o anillo (cerrado: el primero y el último son
 * el mismo) con un arco de `radius` metros tangente a sus dos tramos. Devuelve las coordenadas nuevas.
 */
export function filletCoords(coords: Position[], index: number, radius: number, stepDeg = 5): Position[] {
  const closed = isClosed(coords);
  const ring = closed ? coords.slice(0, -1) : coords;
  const n = ring.length;
  if (!closed && (index <= 0 || index >= n - 1)) throw new CadError('core.cad.fillet.end');
  const i = closed ? ((index % n) + n) % n : index;
  const P = m(ring[(i - 1 + n) % n]!);
  const V = m(ring[i]!);
  const N = m(ring[(i + 1) % n]!);
  const r = radius * mercatorScale(ring[i]![1]!);
  if (!(r > 0)) throw new CadError('core.cad.radius.positive');
  const u1 = unit(sub(P, V));
  const u2 = unit(sub(N, V));
  const cos = Math.max(-1, Math.min(1, u1[0] * u2[0] + u1[1] * u2[1]));
  const phi = Math.acos(cos); // ángulo entre los dos tramos
  if (phi > Math.PI - 1e-3 || phi < 1e-3) throw new CadError('core.cad.fillet.straight');
  const t = r / Math.tan(phi / 2);
  if (t > len(sub(P, V)) + 1e-9 || t > len(sub(N, V)) + 1e-9) throw new CadError('core.cad.fillet.tooBig');
  const T1: XY = [V[0]! + u1[0] * t, V[1]! + u1[1] * t];
  const T2: XY = [V[0]! + u2[0] * t, V[1]! + u2[1] * t];
  const b = unit([u1[0] + u2[0], u1[1] + u2[1]]);
  const h = r / Math.sin(phi / 2);
  const C: XY = [V[0]! + b[0] * h, V[1]! + b[1] * h];
  const a1 = Math.atan2(T1[1] - C[1], T1[0] - C[0]);
  let sweep = Math.atan2(T2[1] - C[1], T2[0] - C[0]) - a1;
  while (sweep > Math.PI) sweep -= 2 * Math.PI;
  while (sweep < -Math.PI) sweep += 2 * Math.PI;
  const steps = Math.max(2, Math.ceil(Math.abs(sweep) / (stepDeg * RAD)));
  const arc: Position[] = [];
  for (let k = 0; k <= steps; k++) {
    const a = a1 + (sweep * k) / steps;
    arc.push(g(withZ([C[0] + r * Math.cos(a), C[1] + r * Math.sin(a)], V[2])));
  }
  const out = [...ring.slice(0, i), ...arc, ...ring.slice(i + 1)];
  if (closed) out.push([...out[0]!]);
  return out;
}

// --- Simplificar y densificar --------------------------------------------------------------------

function douglasPeucker(pts: Position[], tol: number): Position[] {
  if (pts.length <= 2) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, pts.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop()!;
    const a = pts[s]!;
    const b = pts[e]!;
    const ab = sub(b, a);
    const l = len(ab);
    let best = -1;
    let dmax = 0;
    for (let i = s + 1; i < e; i++) {
      const ap = sub(pts[i]!, a);
      const d = l ? Math.abs(ab[0] * ap[1] - ab[1] * ap[0]) / l : len(ap);
      if (d > dmax) {
        dmax = d;
        best = i;
      }
    }
    if (best >= 0 && dmax > tol) {
      keep[best] = 1;
      stack.push([s, best], [best, e]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

/** Quita los vértices que se apartan menos de `tolerance` metros de la forma (Douglas-Peucker). Los anillos y líneas que quedarían degenerados se conservan. */
export function simplifyGeometry(geometry: Geometry, tolerance: number): Geometry {
  const part = (coords: Position[], minLen: number): Position[] => {
    const k = mercatorScale(meanLat(coords));
    const merc = coords.map(m);
    let out: Position[];
    if (isClosed(coords)) {
      // Anillo: partir por el vértice más alejado del primero para que el primero no condicione el resultado
      let far = 0;
      let dmax = -1;
      for (let i = 1; i < merc.length - 1; i++) {
        const d = len(sub(merc[i]!, merc[0]!));
        if (d > dmax) {
          dmax = d;
          far = i;
        }
      }
      const a = douglasPeucker(merc.slice(0, far + 1), tolerance * k);
      const b = douglasPeucker(merc.slice(far), tolerance * k);
      out = [...a, ...b.slice(1)];
    } else out = douglasPeucker(merc, tolerance * k);
    return out.length >= minLen ? out.map(g) : coords;
  };
  return transformParts(geometry, (c, closed) => part(c, closed ? 4 : 2));
}

/** Añade vértices para que ningún tramo mida más de `maxLength` metros (la Z se interpola). */
export function densifyGeometry(geometry: Geometry, maxLength: number): Geometry {
  return transformParts(geometry, (coords) => {
    const k = mercatorScale(meanLat(coords));
    const merc = coords.map(m);
    const out: Position[] = [merc[0]!];
    for (let i = 0; i + 1 < merc.length; i++) {
      const a = merc[i]!;
      const b = merc[i + 1]!;
      const pieces = Math.max(1, Math.ceil(len(sub(b, a)) / k / maxLength - 1e-9));
      for (let j = 1; j < pieces; j++) out.push(lerp(a, b, j / pieces));
      out.push(b);
    }
    return out.map((c, i) => (i === 0 || i === out.length - 1 ? coords[i === 0 ? 0 : coords.length - 1]! : g(c)));
  });
}

/** Aplica `fn` a cada línea o anillo de la geometría (los puntos no cambian). */
function transformParts(geometry: Geometry, fn: (coords: Position[], closed: boolean) => Position[]): Geometry {
  switch (geometry.type) {
    case 'LineString':
      return { type: 'LineString', coordinates: fn(geometry.coordinates, false) };
    case 'MultiLineString':
      return { type: 'MultiLineString', coordinates: geometry.coordinates.map((l) => fn(l, false)) };
    case 'Polygon':
      return { type: 'Polygon', coordinates: geometry.coordinates.map((r) => fn(r, true)) };
    case 'MultiPolygon':
      return { type: 'MultiPolygon', coordinates: geometry.coordinates.map((p) => p.map((r) => fn(r, true))) };
    default:
      return geometry;
  }
}

/** Número de vértices de una geometría (para avisar de cuántos se quitan o añaden). */
export function vertexCount(geometry: Geometry | null): number {
  let n = 0;
  if (geometry) mapCoords(geometry, (c) => (n++, c));
  return n;
}

// --- Simetría y desplazamiento -------------------------------------------------------------------

/** Refleja una geometría respecto a la recta que pasa por `a` y `b` (conserva la Z). */
export function mirrorGeometry(geometry: Geometry, a: Position, b: Position): Geometry {
  const ma = m(a);
  const d = unit(sub(m(b), ma));
  if (!d[0] && !d[1]) throw new CadError('core.cad.mirror.axis');
  return mapCoords(geometry, (c) => {
    const p = m(c);
    const v = sub(p, ma);
    const t = v[0] * d[0] + v[1] * d[1];
    const foot: XY = [ma[0]! + d[0] * t, ma[1]! + d[1] * t];
    return g(withZ([2 * foot[0] - p[0]!, 2 * foot[1] - p[1]!], p[2]));
  });
}

/** Desplazamiento Mercator equivalente a `distance` metros con rumbo `azimuthDeg` (desde el norte, horario) en la latitud `lat`. */
export function mercatorOffset(distance: number, azimuthDeg: number, lat: number): XY {
  const k = mercatorScale(lat);
  return [distance * k * Math.sin(azimuthDeg * RAD), distance * k * Math.cos(azimuthDeg * RAD)];
}

// --- Rectángulo y círculo ------------------------------------------------------------------------

/**
 * Rectángulo con un lado de `a` a `b` y el ancho hasta `c` (perpendicular al lado; el signo indica el
 * lado). Con `width` (metros, con signo: positivo a la izquierda de `a`→`b`) se usa ese ancho.
 */
export function rectangleFrom(a: Position, b: Position, c: Position | null, width?: number | null): Position[] {
  const ma = m(a);
  const mb = m(b);
  const e = sub(mb, ma);
  const l = len(e);
  if (!l) throw new CadError('core.cad.rect.base');
  const nrm: XY = [-e[1] / l, e[0] / l]; // a la izquierda
  let w: number;
  if (width !== undefined && width !== null) w = width * mercatorScale((a[1]! + b[1]!) / 2);
  else if (c) {
    const v = sub(m(c), ma);
    w = v[0] * nrm[0] + v[1] * nrm[1];
  } else w = 0;
  const off: XY = [nrm[0] * w, nrm[1] * w];
  const ring = [ma, mb, [mb[0]! + off[0], mb[1]! + off[1]], [ma[0]! + off[0], ma[1]! + off[1]]].map((p) => g([p[0]!, p[1]!]));
  return [...ring, [...ring[0]!]];
}

/** Anillo de un círculo de `radius` metros alrededor de `center` con `segments` lados. */
export function circleRing(center: Position, radius: number, segments = 64): Position[] {
  const c = m(center);
  const r = radius * mercatorScale(center[1]!);
  const out: Position[] = [];
  for (let i = 0; i < segments; i++) {
    const a = (2 * Math.PI * i) / segments;
    out.push(g([c[0]! + r * Math.cos(a), c[1]! + r * Math.sin(a)]));
  }
  out.push([...out[0]!]);
  return out;
}

// --- Formas paramétricas --------------------------------------------------------------------------

export type ShapeKind = 'rectangle' | 'square' | 'circle' | 'regular_polygon' | 'line';

export interface ShapeOptions {
  /** Rectángulo: ancho (este-oeste antes de girar) y alto (norte-sur), en metros. */
  width?: number;
  height?: number;
  /** Cuadrado: lado en metros. */
  size?: number;
  /** Círculo y polígono regular: radio (al vértice) en metros. */
  radius?: number;
  /** Polígono regular: número de lados (3 o más). */
  sides?: number;
  /** Círculo: número de lados de la aproximación (64 por defecto). */
  segments?: number;
  /** Giro en grados, en sentido horario (rectángulo, cuadrado, polígono regular). */
  rotation?: number;
  /** Línea: longitud en metros y rumbo en grados desde el norte (horario). */
  length?: number;
  azimuth?: number;
}

/**
 * Forma paramétrica alrededor de `anchor` (o desde él, la línea): anillo cerrado para las superficies
 * y dos vértices para la línea. Todos los vértices llevan la Z del ancla, si la tiene.
 */
export function parametricShape(kind: ShapeKind, anchor: Position, o: ShapeOptions): Position[] {
  const positive = (v: number | undefined, key: CoreKey) => {
    if (v === undefined || !Number.isFinite(v) || v <= 0) throw new CadError(key);
    return v;
  };
  const k = mercatorScale(anchor[1]!);
  const c = m(anchor);
  const z = anchor[2];
  const at = (dx: number, dy: number): Position => {
    const p = g([c[0]! + dx * k, c[1]! + dy * k]);
    return z !== undefined ? [p[0]!, p[1]!, z] : p;
  };
  const rot = ((o.rotation ?? 0) * RAD) || 0;
  // Giro horario de un vector (este, norte) en metros
  const turn = (x: number, y: number): XY => [x * Math.cos(rot) + y * Math.sin(rot), -x * Math.sin(rot) + y * Math.cos(rot)];
  const closed = (pts: XY[]) => {
    const ring = pts.map(([x, y]) => at(x, y));
    return [...ring, [...ring[0]!]];
  };
  switch (kind) {
    case 'rectangle':
    case 'square': {
      const w = kind === 'square' ? positive(o.size, 'core.cad.shape.size') : positive(o.width, 'core.cad.shape.size');
      const h = kind === 'square' ? w : positive(o.height, 'core.cad.shape.size');
      return closed(([[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]] as XY[]).map(([x, y]) => turn(x, y)));
    }
    case 'circle': {
      const r = positive(o.radius, 'core.cad.shape.radius');
      const n = Math.max(8, Math.min(256, Math.round(o.segments ?? 64)));
      return closed(Array.from({ length: n }, (_, i): XY => [r * Math.sin((2 * Math.PI * i) / n), r * Math.cos((2 * Math.PI * i) / n)]));
    }
    case 'regular_polygon': {
      const r = positive(o.radius, 'core.cad.shape.radius');
      const n = Math.round(o.sides ?? 0);
      if (!(n >= 3 && n <= 256)) throw new CadError('core.cad.shape.sides');
      // El primer vértice, al norte (y girado)
      return closed(Array.from({ length: n }, (_, i): XY => turn(r * Math.sin((2 * Math.PI * i) / n), r * Math.cos((2 * Math.PI * i) / n))));
    }
    case 'line': {
      const l = positive(o.length, 'core.cad.shape.length');
      if (o.azimuth === undefined || !Number.isFinite(o.azimuth)) throw new CadError('core.cad.shape.azimuth');
      return [at(0, 0), at(l * Math.sin(o.azimuth * RAD), l * Math.cos(o.azimuth * RAD))];
    }
  }
}

// --- Puntos sobre una línea ---------------------------------------------------------------------

export interface PointsAlongOptions {
  /** Cada cuántos metros (o `count`). */
  spacing?: number;
  /** En cuántos tramos iguales dividir la línea (o `spacing`). */
  count?: number;
  /** Incluir los extremos de la línea. */
  endpoints?: boolean;
}

/** Longitud (m) de cada tramo de una línea en coordenadas geográficas (haversine). */
function segLengths(coords: Position[]): number[] {
  const R = 6371008.8;
  return coords.slice(1).map((b, i) => {
    const a = coords[i]!;
    const dLat = (b[1]! - a[1]!) * RAD;
    const dLon = (b[0]! - a[0]!) * RAD;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1]! * RAD) * Math.cos(b[1]! * RAD) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  });
}

/** Posición a `distance` metros desde el inicio de la línea (Z interpolada). */
export function pointAtDistance(coords: Position[], distance: number): Position {
  const lens = segLengths(coords);
  let acc = 0;
  for (let i = 0; i < lens.length; i++) {
    const l = lens[i]!;
    if (acc + l >= distance - 1e-9 || i === lens.length - 1) {
      const t = l ? Math.max(0, Math.min(1, (distance - acc) / l)) : 0;
      return g(lerp(m(coords[i]!), m(coords[i + 1]!), t));
    }
    acc += l;
  }
  return [...coords[0]!];
}

/** Puntos repartidos a lo largo de una línea, con su distancia desde el inicio (metros). */
export function pointsAlong(coords: Position[], opts: PointsAlongOptions): Array<{ coord: Position; distance: number }> {
  const total = segLengths(coords).reduce((s, l) => s + l, 0);
  if (!(total > 0)) return [];
  const dists: number[] = [];
  if (opts.count !== undefined) {
    const n = Math.floor(opts.count);
    if (!(n >= 1)) throw new CadError('core.cad.points.count');
    for (let i = opts.endpoints ? 0 : 1; i <= (opts.endpoints ? n : n - 1); i++) dists.push((total * i) / n);
  } else {
    const s = opts.spacing ?? 0;
    if (!(s > 0)) throw new CadError('core.cad.points.spacing');
    if (total / s > 100000) throw new CadError('core.cad.points.tooMany');
    if (opts.endpoints) dists.push(0);
    for (let d = s; d < total - 1e-6; d += s) dists.push(d);
    if (opts.endpoints) dists.push(total);
  }
  return dists.map((d) => ({ coord: pointAtDistance(coords, d), distance: Math.round(d * 1000) / 1000 }));
}

// --- Extender y recortar -------------------------------------------------------------------------

/** Segmento contra el que se extiende o recorta (en coordenadas geográficas). */
export type Segment = [Position, Position];

/**
 * Prolonga el extremo (`end`: inicio o fin) de una línea en la dirección de su último tramo hasta el
 * primer segmento de `obstacles` que corte, o `distance` metros si se indica. Devuelve las coordenadas
 * nuevas (el extremo se mueve; la Z del nuevo extremo es la del corte si el obstáculo la tiene) o
 * `null` si no corta nada.
 */
export function extendLine(coords: Position[], end: 'start' | 'end', obstacles: Segment[], distance?: number | null): Position[] | null {
  if (coords.length < 2) return null;
  const line = end === 'start' ? [...coords].reverse() : coords;
  const E = m(line[line.length - 1]!);
  // Dirección del último tramo con longitud (los vértices repetidos no cuentan)
  let k = line.length - 2;
  while (k >= 0 && !len(sub(E, m(line[k]!)))) k--;
  if (k < 0) return null;
  const dir = unit(sub(E, m(line[k]!)));
  let newEnd: Position | null = null;
  if (distance !== undefined && distance !== null) {
    if (!(distance > 0)) throw new CadError('core.distance.positive');
    const d = distance * mercatorScale(line[line.length - 1]![1]!);
    newEnd = withZ([E[0]! + dir[0] * d, E[1]! + dir[1] * d], E[2]);
  } else {
    let best = Infinity;
    for (const [a, b] of obstacles) {
      const ma = m(a);
      const mb = m(b);
      const e = sub(mb, ma);
      const den = dir[0] * e[1] - dir[1] * e[0];
      if (Math.abs(den) < 1e-12) continue;
      const w = sub(ma, E);
      const t = (w[0] * e[1] - w[1] * e[0]) / den; // a lo largo de la prolongación
      const u = (w[0] * dir[1] - w[1] * dir[0]) / den; // en el obstáculo
      if (t <= 1e-6 || u < -1e-9 || u > 1 + 1e-9 || t >= best) continue;
      best = t;
      const hit = lerp(ma, mb, Math.max(0, Math.min(1, u)));
      newEnd = withZ([E[0]! + dir[0] * t, E[1]! + dir[1] * t], hit[2] ?? E[2]);
    }
  }
  if (!newEnd) return null;
  const out = [...line.slice(0, -1), g(newEnd)];
  return end === 'start' ? out.reverse() : out;
}

/** Cortes de una línea con unos segmentos (y consigo misma), como posición `i + t` a lo largo de ella. */
export function lineCuts(coords: Position[], cutters: Segment[]): number[] {
  const merc = coords.map(m);
  const out: number[] = [];
  const hit = (p1: Position, p2: Position, p3: Position, p4: Position): number | null => {
    const r = sub(p2, p1);
    const s = sub(p4, p3);
    const den = r[0] * s[1] - r[1] * s[0];
    if (Math.abs(den) < 1e-12) return null;
    const w = sub(p3, p1);
    const t = (w[0] * s[1] - w[1] * s[0]) / den;
    const u = (w[0] * r[1] - w[1] * r[0]) / den;
    return t >= -1e-9 && t <= 1 + 1e-9 && u >= -1e-9 && u <= 1 + 1e-9 ? Math.max(0, Math.min(1, t)) : null;
  };
  const cut = cutters.map(([a, b]) => [m(a), m(b)] as const);
  for (let i = 0; i + 1 < merc.length; i++) {
    const a = merc[i]!;
    const b = merc[i + 1]!;
    for (const [c, d] of cut) {
      const t = hit(a, b, c, d);
      if (t !== null) out.push(i + t);
    }
    // Consigo misma (tramos no contiguos)
    for (let j = i + 2; j + 1 < merc.length; j++) {
      if (i === 0 && j === merc.length - 2 && isClosed(coords)) continue;
      const t = hit(a, b, merc[j]!, merc[j + 1]!);
      if (t === null) continue;
      out.push(i + t);
      const u = hit(merc[j]!, merc[j + 1]!, a, b);
      if (u !== null) out.push(j + u);
    }
  }
  return [...new Set(out.map((v) => Math.round(v * 1e9) / 1e9))].sort((x, y) => x - y);
}

/** Trozo de línea entre dos posiciones `i + t` (con los extremos interpolados). */
export function sliceLine(coords: Position[], from: number, to: number): Position[] {
  const merc = coords.map(m);
  const at = (s: number) => {
    const i = Math.min(Math.floor(s), merc.length - 2);
    return lerp(merc[i]!, merc[i + 1]!, s - i);
  };
  const out: Position[] = [at(from)];
  for (let i = Math.floor(from) + 1; i < to; i++) out.push(merc[i]!);
  out.push(at(to));
  const res = out.map(g);
  // Sin vértices repetidos
  return res.filter((c, i) => i === 0 || c[0] !== res[i - 1]![0] || c[1] !== res[i - 1]![1]);
}

/**
 * Recorta una línea por donde la cortan otros elementos: quita el trozo en `at` (posición `i + t`)
 * entre los cortes más cercanos a cada lado. Devuelve los trozos que quedan (uno si el trozo era un
 * extremo, dos si estaba en medio) o lanza `CadError` si no hay cortes.
 */
export function trimLine(coords: Position[], cuts: number[], at: number): Position[][] {
  const last = coords.length - 1;
  const inner = cuts.filter((c) => c > 1e-9 && c < last - 1e-9);
  const lo = inner.filter((c) => c < at).pop();
  const hi = inner.find((c) => c > at);
  if (lo === undefined && hi === undefined) throw new CadError('core.cad.trim.noCuts');
  const pieces: Position[][] = [];
  if (lo !== undefined) pieces.push(sliceLine(coords, 0, lo));
  if (hi !== undefined) pieces.push(sliceLine(coords, hi, last));
  return pieces.filter((p) => p.length >= 2);
}
