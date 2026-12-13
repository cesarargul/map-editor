import type { Geometry, Position } from 'geojson';
import { fromMercator, insertVertex, getSegments, toMercator } from '../geom/coords.js';
import { bufferGeometry } from '../edit/buffer.js';
import { mercatorScale } from '../edit/offset.js';
import { clipping, PlanarRestorer, type Pair, type PcMultiPolygon, type PcPolygon } from '../edit/planar.js';
import { tr } from '../messages/index.js';
import { formatNumber } from '../i18n.js';

/**
 * Solapes y huecos entre polígonos de capas que forman nodo. Se calculan en Web Mercator (plano)
 * y las medidas se pasan a metros con la escala de la latitud de la entidad.
 * - Solape: la intersección de dos polígonos tiene área. Se notifica una vez, en el más pequeño.
 * - Hueco: una franja más estrecha que el ancho máximo sin cubrir entre polígonos vecinos (cerrada
 *   o abierta al exterior). Se obtiene con un cierre morfológico (ampliar y volver a encoger la
 *   unión) y se queda con las piezas bordeadas casi por completo por al menos dos entidades.
 * Ninguno tiene arreglo automático: el usuario elige qué polígono se queda el trozo.
 */

export interface PolyKey {
  layerId: string;
  featureId: string;
}

/** Arreglo manual de un solape o un hueco: `piece` es la zona (lon/lat) y `candidates`, entre quién elegir. */
export type PolygonFix =
  | { rule: 'polygon-overlap'; piece: Geometry; candidates: PolyKey[] }
  | { rule: 'polygon-gap'; piece: Geometry; candidates: Array<PolyKey & { border: number }> };

export interface PolygonFinding {
  rule: 'polygon-overlap' | 'polygon-gap';
  key: string;
  location: Position;
  area: Geometry;
  message: string;
  fix: PolygonFix;
}

export interface PolygonSource {
  connectedLayers(layerId: string): string[];
  segmentsIn(layerIds: string[], box: { minX: number; minY: number; maxX: number; maxY: number }): Array<{ layerId: string; featureId: string }>;
  geometryOf(layerId: string, featureId: string): Geometry | null;
  nodeTolerance(): number;
}

/** Margen (m) para separar los huecos abiertos del ruido del ida y vuelta del búfer. */
const NOISE = 0.002;
/** Lados de los círculos del cierre morfológico. */
const SEGMENTS = 16;

const keyOf = (k: PolyKey) => k.layerId + '\u0000' + k.featureId;
const isPolygon = (g: Geometry | null): g is Geometry => g?.type === 'Polygon' || g?.type === 'MultiPolygon';
const fmt = (v: number, unit: string) => `${formatNumber(v, { maximumFractionDigits: v < 0.1 ? 3 : 2 })} ${unit}`;

function ringArea(r: Pair[]): number {
  if (!r.length) return 0;
  const [ox, oy] = r[0]!;
  let s = 0;
  for (let i = 0; i + 1 < r.length; i++) s += (r[i]![0] - ox) * (r[i + 1]![1] - oy) - (r[i + 1]![0] - ox) * (r[i]![1] - oy);
  return s / 2;
}
const polyArea = (p: PcPolygon) => p.reduce((s, r, k) => s + (k ? -1 : 1) * Math.abs(ringArea(r)), 0);
const mpArea = (mp: PcMultiPolygon) => mp.reduce((s, p) => s + polyArea(p), 0);
/** Ancho de una franja con ese área y perímetro (exacto en un rectángulo). */
const stripWidth = (area: number, perimeter: number) => (perimeter - Math.sqrt(Math.max(0, perimeter * perimeter - 16 * area))) / 4;
const polyPerimeter = (p: PcPolygon) => p.reduce((s, r) => s + r.slice(1).reduce((t, q, i) => t + Math.hypot(q[0] - r[i]![0], q[1] - r[i]![1]), 0), 0);

function centroid(p: PcPolygon): Pair {
  const r = p[0]!;
  const [ox, oy] = r[0]!; // relativo al primer vértice: las coordenadas Mercator son grandes
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i + 1 < r.length; i++) {
    const x0 = r[i]![0] - ox;
    const y0 = r[i]![1] - oy;
    const x1 = r[i + 1]![0] - ox;
    const y1 = r[i + 1]![1] - oy;
    const f = x0 * y1 - x1 * y0;
    a += f;
    cx += (x0 + x1) * f;
    cy += (y0 + y1) * f;
  }
  if (!a) return r[0]!;
  return [ox + cx / (3 * a), oy + cy / (3 * a)];
}

function distToSeg(p: Pair, a: Pair, b: Pair): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2)) : 0;
  return Math.hypot(a[0] + dx * t - p[0], a[1] + dy * t - p[1]);
}

/** Tramos del contorno de un multipolígono plano. */
const edgesOf = (mp: PcMultiPolygon): Array<[Pair, Pair]> => mp.flatMap((p) => p.flatMap((r) => r.slice(1).map((q, i) => [r[i]!, q] as [Pair, Pair])));

/** Envolvente convexa (cadena monótona). */
function hull(points: Pair[]): Pair[] {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return [];
  const cross = (o: Pair, a: Pair, b: Pair) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: Pair[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Pair[] = [];
  for (const p of pts.reverse()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0) upper.pop();
    upper.push(p);
  }
  const h = [...lower.slice(0, -1), ...upper.slice(0, -1)];
  return h.length >= 3 ? [...h, h[0]!] : [];
}

const toLonLat = (mp: PcMultiPolygon): Geometry => {
  const polys = mp.map((p) => p.map((r) => r.map((xy) => fromMercator(xy).slice(0, 2))));
  return polys.length === 1 ? { type: 'Polygon', coordinates: polys[0]! } : { type: 'MultiPolygon', coordinates: polys };
};

/** Caja (lon/lat) de una geometría ampliada `m` metros. */
function boxAround(g: Geometry, m: number) {
  const ps = g.type === 'Polygon' ? g.coordinates.flat() : g.type === 'MultiPolygon' ? g.coordinates.flat(2) : [];
  const xs = ps.map((p) => p[0]!);
  const ys = ps.map((p) => p[1]!);
  const lat = (Math.min(...ys) + Math.max(...ys)) / 2;
  const dLat = m / 111_320 + 1e-12;
  const dLon = dLat / Math.max(0.01, Math.cos((lat * Math.PI) / 180));
  return { minX: Math.min(...xs) - dLon, minY: Math.min(...ys) - dLat, maxX: Math.max(...xs) + dLon, maxY: Math.max(...ys) + dLat };
}

function firstPoint(g: Geometry): Position {
  const p = g.type === 'Polygon' ? g.coordinates[0]?.[0] : g.type === 'MultiPolygon' ? g.coordinates[0]?.[0]?.[0] : undefined;
  return p ?? [0, 0];
}
const firstLat = (g: Geometry) => firstPoint(g)[1]!;

/**
 * Operaciones de `polygon-clipping` en coordenadas locales: con las coordenadas Mercator enteras
 * (cientos de kilómetros) los vértices en T dejan tramos de 1e-10 m y la unión falla («Unable to
 * find segment»). Se resta un origen entero (resta exacta) y se suma al acabar.
 */
/**
 * Coordenadas planas ajustadas a una rejilla de 0,1 mm (la de `PlanarRestorer`): un mismo vértice
 * de dos polígonos puede llegar de lon/lat con 1e-10 m de diferencia, y esos tramos minúsculos
 * rompen `polygon-clipping`.
 */
function planar(rest: PlanarRestorer, g: Geometry): PcMultiPolygon {
  const snap = (v: number) => Math.round(v * 1e4) / 1e4;
  return rest.toPlanar(g).map((poly) => poly.map((r) => r.map(([x, y]) => [snap(x), snap(y)] as Pair)));
}

type ClipOp = (geom: PcMultiPolygon, ...geoms: PcMultiPolygon[]) => PcMultiPolygon;
function local(op: ClipOp): ClipOp {
  return (first, ...rest) => {
    const p0 = first[0]?.[0]?.[0] ?? rest[0]?.[0]?.[0]?.[0] ?? [0, 0];
    const ox = Math.round(p0[0]);
    const oy = Math.round(p0[1]);
    const move = (mp: PcMultiPolygon, dx: number, dy: number): PcMultiPolygon => mp.map((poly) => poly.map((r) => r.map(([x, y]) => [x + dx, y + dy] as Pair)));
    return move(op(move(first, -ox, -oy), ...rest.map((mp) => move(mp, -ox, -oy))), ox, oy);
  };
}
const clip = {
  union: local(clipping.union),
  intersection: local(clipping.intersection),
  difference: local(clipping.difference),
};

/**
 * Búferes sucesivos (`dists` en metros reales, positivos amplían) de un multipolígono plano cuya
 * escala Mercator es `s`. Como las operaciones entre polígonos, se hace junto al origen (cerca del
 * ecuador, escala 1: cada distancia pasa a `d·s` unidades planas) para que no falle con
 * coordenadas grandes. `[r, -r]` es el cierre morfológico.
 */
function buffered(mp: PcMultiPolygon, dists: number[], s: number): PcMultiPolygon {
  const p0 = mp[0]?.[0]?.[0];
  if (!p0) return mp;
  const ox = Math.round(p0[0]);
  const oy = Math.round(p0[1]);
  let g: Geometry | null = toLonLat(mp.map((poly) => poly.map((ring) => ring.map(([x, y]) => [x - ox, y - oy] as Pair))));
  for (const d of dists) {
    g = g ? bufferGeometry(g, d * s, SEGMENTS) : null;
  }
  if (!g) return [];
  return planar(new PlanarRestorer(), g).map((poly) => poly.map((ring) => ring.map(([x, y]) => [x + ox, y + oy] as Pair)));
}

/**
 * Solapes y huecos de un polígono con los de las capas con las que forma nodo. `neighbors` recibe
 * las entidades consultadas (para volver a comprobar si cambian).
 */
export function checkPolygons(
  layerId: string,
  featureId: string,
  geometry: Geometry | null,
  src: PolygonSource,
  opts: { overlap: boolean; gap: boolean; maxGapWidth: number },
  neighbors: Set<string>,
): PolygonFinding[] {
  const out: PolygonFinding[] = [];
  if (!isPolygon(geometry) || (!opts.overlap && !opts.gap)) return out;
  const layers = src.connectedLayers(layerId);
  if (!layers.length) return out;
  const own: PolyKey = { layerId, featureId };
  const ownKey = keyOf(own);
  const w = Math.max(0, opts.maxGapWidth);
  const s = mercatorScale(firstLat(geometry));
  const tol = Math.max(src.nodeTolerance(), 1e-3);
  const rest = new PlanarRestorer();
  const A = planar(rest, geometry);
  const areaA = mpArea(A);

  // Polígonos vecinos (a menos del ancho de hueco)
  const near = new Map<string, { key: PolyKey; mp: PcMultiPolygon }>();
  const box = boxAround(geometry, Math.max(w, tol));
  // Un polígono que contiene entero a este no tiene tramos cerca: su contorno corta la semirrecta hacia el este
  const y0 = firstPoint(geometry)[1]!;
  const ray = { minX: box.maxX, minY: y0, maxX: 180, maxY: y0 };
  for (const sg of [...src.segmentsIn(layers, box), ...src.segmentsIn(layers, ray)]) {
    const k = keyOf(sg);
    if (k === ownKey || near.has(k)) continue;
    neighbors.add(k);
    const g = src.geometryOf(sg.layerId, sg.featureId);
    if (!isPolygon(g)) continue;
    near.set(k, { key: { layerId: sg.layerId, featureId: sg.featureId }, mp: planar(rest, g) });
  }
  if (!near.size) return out;

  if (opts.overlap) {
    for (const [k, n] of near) {
      const areaN = mpArea(n.mp);
      // Una sola incidencia por solape: en el polígono más pequeño (o, si son iguales, en el de clave menor)
      if (areaA > areaN || (areaA === areaN && ownKey > k)) continue;
      let inter: PcMultiPolygon;
      try {
        inter = clip.intersection(A, n.mp);
      } catch {
        continue;
      }
      // Dos polígonos iguales ya son una entidad duplicada: no se marcan también como solape
      if (Math.abs(mpArea(inter) - areaA) <= 1e-6 * areaA && Math.abs(areaN - areaA) <= 1e-6 * areaA) continue;
      for (const p of inter) {
        const area = polyArea(p) / (s * s);
        const width = stripWidth(polyArea(p), polyPerimeter(p)) / s;
        if (area < 1e-4 || width < tol) continue; // ruido de bordes compartidos
        const c = centroid(p);
        out.push({
          rule: 'polygon-overlap',
          key: `o:${k}:${Math.round(c[0])},${Math.round(c[1])}`,
          location: fromMercator(c).slice(0, 2),
          area: toLonLat([p]),
          message: tr('core.issue.polygonOverlap', { area: fmt(area, 'm²') }),
          fix: { rule: 'polygon-overlap', piece: toLonLat([p]), candidates: [own, n.key] },
        });
      }
    }
  }

  if (opts.gap && w > 0) {
    const all = [{ key: own, mp: A }, ...near.values()];
    const eps = tol * s;
    const edges = all.map((f) => ({ key: f.key, edges: edgesOf(f.mp) }));
    // Candidatos: huecos cerrados (agujeros de la unión, exactos) y huecos abiertos (cierre
    // morfológico menos la unión). El ida y vuelta del búfer no reproduce los bordes rectos al
    // milímetro: para encontrar los abiertos se resta la unión ampliada `NOISE` y luego se
    // reconstruye la pieza exacta contra la unión.
    const pieces: Array<{ p: PcPolygon; enclosed: boolean }> = [];
    try {
      const U = clip.union(A, ...[...near.values()].map((n) => n.mp));
      const holes: PcMultiPolygon = U.flatMap((poly) => poly.slice(1).map((r) => [r.slice().reverse()]));
      for (const h of holes) pieces.push({ p: h, enclosed: true });
      const closed = buffered(U, [w / 2, -w / 2], s);
      const noise = Math.max(tol, NOISE);
      for (const c of clip.difference(closed, buffered(U, [noise], s))) {
        if (holes.length && mpArea(clip.intersection([c], holes)) > 0) continue;
        for (const p of clip.difference(clip.intersection(closed, buffered([c], [2 * noise], s)), U)) pieces.push({ p, enclosed: false });
      }
    } catch {
      return out;
    }
    for (const { p, enclosed } of pieces) {
      const area = polyArea(p) / (s * s);
      if (area < Math.max(1e-4, tol * w)) continue;
      const width = stripWidth(polyArea(p), polyPerimeter(p)) / s;
      if (enclosed && width > w) continue; // patios, plazas: más anchos que un hueco
      // Qué parte de su contorno toca cada polígono
      const border = new Map<string, number>();
      const onPoints: Pair[] = [];
      for (const [a, b] of edgesOf([p])) {
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const mid: Pair = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        let hit = false;
        for (const f of edges) {
          if (f.edges.some(([c, d]) => distToSeg(mid, c, d) <= eps)) {
            const k = keyOf(f.key);
            border.set(k, (border.get(k) ?? 0) + len);
            hit = true;
          }
        }
        if (hit) onPoints.push(a, b);
      }
      if (!border.has(ownKey) || border.size < 2) continue;
      // Un hueco abierto lo bordean al menos dos polígonos a lo largo de un ancho de hueco cada uno.
      // Las esquinas entrantes (dos bordes que se cruzan o un escalón) también las rellena el
      // cierre, pero cada lado solo mide medio ancho: no son huecos.
      if (!enclosed && [...border.values()].filter((len) => len / s >= w).length < 2) continue;
      // Se notifica una vez: en la entidad de clave menor de las que lo bordean
      if ([...border.keys()].some((k) => k < ownKey)) continue;
      // La boca abierta (arco del cierre) se recorta con la envolvente de lo que toca polígonos
      let piece: PcMultiPolygon = [p];
      const h = enclosed ? [] : hull(onPoints);
      if (h.length) {
        try {
          const cut = clip.intersection([p], [[h]]);
          if (mpArea(cut) > 0) piece = cut;
        } catch {
          // se queda la pieza entera
        }
      }
      const c = centroid(piece[0]!);
      const candidates = [...border.entries()]
        .map(([k, len]) => ({ ...all.find((f) => keyOf(f.key) === k)!.key, border: len / s }))
        .sort((a, b) => b.border - a.border);
      out.push({
        rule: 'polygon-gap',
        key: `g:${Math.round(c[0])},${Math.round(c[1])}`,
        location: fromMercator(c).slice(0, 2),
        area: toLonLat(piece),
        message: tr('core.issue.polygonGap', { width: fmt(width, 'm'), area: fmt(area, 'm²') }),
        fix: { rule: 'polygon-gap', piece: toLonLat(piece), candidates },
      });
    }
  }
  return out;
}

/** Geometrías de trabajo de un arreglo. */
export interface PolygonWorkingSet {
  get(layerId: string, featureId: string): Geometry | null;
  set(layerId: string, featureId: string, g: Geometry): void;
}

/** Inserta los vértices de `from` que caen sobre tramos de `g` (nodos compartidos tras recortar o unir). */
function nodeInto(g: Geometry, from: Geometry, tolM: number): void {
  const s = mercatorScale(firstLat(g));
  const eps = tolM * s;
  const pts = from.type === 'Polygon' ? from.coordinates.flat() : from.type === 'MultiPolygon' ? from.coordinates.flat(2) : [];
  const merc = (q: Position): Pair => {
    const m = toMercator(q);
    return [m[0]!, m[1]!];
  };
  for (const p of pts) {
    const m = merc(p);
    let best: { d: number; seg: ReturnType<typeof getSegments>[number]; t: number } | null = null;
    for (const seg of getSegments(g)) {
      const a = merc(seg.a);
      const b = merc(seg.b);
      if (Math.hypot(a[0] - m[0], a[1] - m[1]) <= eps || Math.hypot(b[0] - m[0], b[1] - m[1]) <= eps) {
        best = null;
        break; // ya hay un vértice ahí
      }
      const d = distToSeg(m, a, b);
      if (d <= eps && (!best || d < best.d)) {
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        best = { d, seg, t: ((m[0] - a[0]) * dx + (m[1] - a[1]) * dy) / (dx * dx + dy * dy) };
      }
    }
    if (!best) continue;
    const za = best.seg.a[2];
    const zb = best.seg.b[2];
    const z = za !== undefined && zb !== undefined ? za + (zb - za) * best.t : za ?? zb;
    insertVertex(g, best.seg.insertPath, z === undefined ? [p[0]!, p[1]!] : [p[0]!, p[1]!, z]);
  }
}

/**
 * Aplica la opción elegida de un solape (`choice`: el polígono que se queda el trozo; el otro lo
 * pierde) o de un hueco (`choice`: el polígono al que se añade). Devuelve si ha cambiado algo.
 */
export function applyPolygonChoice(ws: PolygonWorkingSet, fix: PolygonFix, choice: number, tolM: number): boolean {
  const target = fix.candidates[choice];
  if (!target) return false;
  const tg = ws.get(target.layerId, target.featureId);
  if (!isPolygon(tg)) return false;
  const others = fix.candidates.filter((_, i) => i !== choice).map((k) => ({ k, g: ws.get(k.layerId, k.featureId) })).filter((o) => isPolygon(o.g)) as Array<{ k: PolyKey; g: Geometry }>;

  if (fix.rule === 'polygon-overlap') {
    const loser = others[0];
    if (!loser) return false;
    const rest = new PlanarRestorer();
    rest.addGeometry(loser.g);
    rest.addGeometry(tg);
    const L = planar(rest, loser.g);
    const K = planar(rest, tg);
    const piece = planar(rest, fix.piece);
    let next: Geometry | null;
    try {
      // Solo el solape que coincide con la incidencia (puede haber otros entre los dos polígonos)
      const now = clip.intersection(L, K).filter((p) => {
        try {
          return mpArea(clip.intersection([p], piece)) > 0;
        } catch {
          return false;
        }
      });
      if (!now.length) return false;
      next = rest.fromPlanar(clip.difference(L, now));
    } catch {
      return false;
    }
    if (!next) return false;
    ws.set(loser.k.layerId, loser.k.featureId, next);
    nodeInto(tg, next, tolM);
    return true;
  }

  // Hueco: se añade al elegido lo que siga sin cubrir de la zona
  const rest = new PlanarRestorer();
  for (const o of others) rest.addGeometry(o.g);
  rest.addGeometry(tg);
  const T = planar(rest, tg);
  let next: Geometry | null;
  try {
    const free = clip.difference(planar(rest, fix.piece), T, ...others.map((o) => planar(rest, o.g)));
    if (mpArea(free) <= 0) return false;
    next = rest.fromPlanar(clip.union(T, free));
  } catch {
    return false;
  }
  if (!next) return false;
  ws.set(target.layerId, target.featureId, next);
  for (const o of others) nodeInto(o.g, next, tolM);
  return true;
}
