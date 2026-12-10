import type { Geometry, Position } from 'geojson';
import { transformPosition } from '../crs/crs.js';
import { compareText, t } from '../i18n.js';
import { tr, type CoreKey } from '../messages/index.js';
import type { FieldDef } from '../types.js';
import { combined, copyFields, eachTicked, type Frame, frameFor, freeName, numeric, pickFields, type ProcessContext, type ProcessFeature, type ProcessLayer, type ProcessOutput, seededRandom, withFields, type XY } from './core.js';
import { anyPredicate, familyOf, lineVsPolygons, linesOf, locate, nearestPoints, overlapMeasure, pathLength, type Predicate, positionsOf, segmentIntersections, type Shape, shapeOf } from './geom.js';
import { centroidXY } from './geometry.js';
import { Index, round } from './geoprocessing.js';
import { ALL_STATS, computeStats, looksNumeric, NUMERIC_STATS, type StatId, TEXT_STATS } from './stats.js';

/**
 * Análisis, selección, creación y gestión de capas (como «Vectorial › Herramientas de análisis /
 * investigación / gestión de datos» de QGIS): uniones espaciales, recuentos, distancias, vecinos,
 * agrupamientos, estadísticas, selecciones por localización o por atributo, rejillas, puntos
 * aleatorios y operaciones con capas enteras.
 */

type Out = Promise<ProcessOutput>;
const num = (name: string): FieldDef => ({ name, type: 'number' });
const int = (name: string): FieldDef => ({ name, type: 'integer' });

/** Informe en forma de tabla (estadísticas, valores únicos…). */
export interface ProcessReport {
  columns: string[];
  rows: Array<Array<string | number | null>>;
}

/** Formas en metros de una capa, calculadas cuando hacen falta. */
class Shapes {
  private readonly cache = new Map<number, Shape>();
  constructor(
    readonly layer: ProcessLayer,
    readonly frame: Frame,
  ) {}
  get(i: number): Shape {
    let s = this.cache.get(i);
    if (!s) this.cache.set(i, (s = shapeOf(this.layer.features[i]!.geometry, this.frame)));
    return s;
  }
}

const frameOfAll = (...layers: ProcessLayer[]) => frameFor(layers.flatMap((l) => l.features.map((f) => f.geometry)));

/** Entidades de `other` que cumplen alguno de los predicados con `g` (todas si se pide «disjunto»). */
function matching(preds: readonly Predicate[], a: Shape, g: Geometry, index: Index, other: Shapes): number[] {
  const cands = preds.includes('disjoint') ? other.layer.features.map((_, i) => i) : index.near(g, 1e-7);
  return cands.filter((k) => anyPredicate(preds, a, other.get(k)));
}

// --- Uniones ---------------------------------------------------------------------------------------

export type JoinMethod = 'many' | 'first' | 'largest';

/** Unir atributos por localización: añade a cada entidad los atributos de las de otra capa que cumplen el predicado. */
export async function joinByLocation(
  input: ProcessLayer,
  join: ProcessLayer,
  opts: { predicates: Predicate[]; fields?: string[]; method?: JoinMethod; discard?: boolean; prefix?: string },
  ctx: ProcessContext = {},
): Out {
  const frame = frameOfAll(input, join);
  const other = new Shapes(join, frame);
  const index = new Index(join.features);
  const { fields, props } = combined(input.fields, pickFields(join.fields, opts.fields), opts.prefix ?? '');
  const out: ProcessFeature[] = [];
  await eachTicked(input.features, ctx, (f) => {
    const a = shapeOf(f.geometry, frame);
    let hits = matching(opts.predicates, a, f.geometry, index, other);
    if (opts.method === 'first') hits = hits.slice(0, 1);
    else if (opts.method === 'largest' && hits.length > 1) hits = [hits.reduce((best, k) => (overlapMeasure(a, other.get(k)) > overlapMeasure(a, other.get(best)) ? k : best))];
    if (!hits.length) {
      if (!opts.discard) out.push({ geometry: f.geometry, properties: props(f.properties, null) });
      return;
    }
    for (const k of hits) out.push({ geometry: f.geometry, properties: props(f.properties, join.features[k]!.properties) });
  });
  return { fields, features: out };
}

/** Unir atributos por localización (resumen): estadísticas de los atributos de las entidades que cumplen el predicado. */
export async function joinByLocationSummary(
  input: ProcessLayer,
  join: ProcessLayer,
  opts: { predicates: Predicate[]; fields?: string[]; summaries?: StatId[]; discard?: boolean },
  ctx: ProcessContext = {},
): Out {
  const frame = frameOfAll(input, join);
  const other = new Shapes(join, frame);
  const index = new Index(join.features);
  const chosen = opts.fields?.length ? join.fields.filter((f) => opts.fields!.includes(f.name)) : join.fields;
  const summaries = opts.summaries?.length ? opts.summaries : (ALL_STATS as StatId[]);
  const numericField = new Map(chosen.map((f) => [f.name, f.type === 'number' || f.type === 'integer' || looksNumeric(join.features.map((x) => x.properties[f.name]))]));
  const extra: Array<{ field: string; stat: StatId; name: string }> = [];
  const used = [...input.fields];
  for (const f of chosen) {
    const allowed: readonly string[] = numericField.get(f.name) ? NUMERIC_STATS : TEXT_STATS;
    for (const s of summaries) {
      if (!allowed.includes(s)) continue;
      const name = freeName(used, `${f.name}_${s}`);
      used.push({ name, type: 'number' });
      extra.push({ field: f.name, stat: s, name });
    }
  }
  const textual = (s: StatId, field: string) => !numericField.get(field) && (s === 'min' || s === 'max' || s === 'minority' || s === 'majority');
  const fields: FieldDef[] = [...copyFields(input.fields), ...extra.map((e) => ({ name: e.name, type: textual(e.stat, e.field) ? ('string' as const) : e.stat === 'count' || e.stat === 'unique' || e.stat === 'empty' || e.stat === 'filled' ? ('integer' as const) : ('number' as const) }))];
  const out: ProcessFeature[] = [];
  await eachTicked(input.features, ctx, (f) => {
    const a = shapeOf(f.geometry, frame);
    const hits = matching(opts.predicates, a, f.geometry, index, other);
    if (!hits.length && opts.discard) return;
    const props: Record<string, unknown> = { ...f.properties };
    for (const fd of chosen) {
      const st = hits.length ? computeStats(hits.map((k) => join.features[k]!.properties[fd.name] ?? null), numericField.get(fd.name)) : null;
      for (const e of extra.filter((x) => x.field === fd.name)) {
        const v = st ? (st[e.stat] ?? null) : e.stat === 'count' ? 0 : null;
        props[e.name] = typeof v === 'number' ? round(v, 6) : v;
      }
    }
    out.push({ geometry: f.geometry, properties: props });
  });
  return { fields, features: out };
}

/** Busca las `k` entidades más cercanas a una forma ampliando la búsqueda por cajas. */
class Nearest {
  readonly shapes: Shapes;
  private readonly index: Index;
  constructor(
    readonly layer: ProcessLayer,
    readonly frame: Frame,
  ) {
    this.shapes = new Shapes(layer, frame);
    this.index = new Index(layer.features);
  }
  find(a: Shape, g: Geometry, k: number, maxDistance: number | null, skip?: (i: number) => boolean): Array<{ i: number; d: number; p: XY; q: XY }> {
    const total = this.layer.features.length;
    const lat = (a.box[1] + a.box[3]) / 2 / this.frame.k / 6378137;
    const cosLat = Math.max(0.01, Math.cos(2 * Math.atan(Math.exp(lat)) - Math.PI / 2));
    let r = maxDistance ?? 50;
    for (;;) {
      const dLat = (r / 111320) * 1.01;
      const dLon = dLat / cosLat;
      const box = this.boxOf(g);
      const cands = this.index.box(box[0] - dLon, box[1] - dLat, box[2] + dLon, box[3] + dLat).filter((i) => !skip?.(i));
      const res = cands.map((i) => ({ i, ...nearestPoints(a, this.shapes.get(i)) })).sort((x, y) => x.d - y.d);
      const within = maxDistance !== null ? res.filter((x) => x.d <= maxDistance) : res;
      if (maxDistance !== null && r >= maxDistance) return within.slice(0, k);
      if ((within.length >= k && within[k - 1]!.d <= r) || cands.length >= total) return within.slice(0, k);
      r *= 4;
      if (maxDistance !== null) r = Math.min(r, maxDistance);
    }
  }
  private boxOf(g: Geometry): [number, number, number, number] {
    const ps = positionsOf(g);
    const xs = ps.map((p) => p[0]!);
    const ys = ps.map((p) => p[1]!);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  }
}

const inCrs = (frame: Frame, p: XY, crs: string | undefined) => transformPosition(frame.inv(p[0], p[1]), 'EPSG:4326', crs ?? 'EPSG:4326');

/** Unir atributos por el más cercano: los atributos de las `neighbors` entidades más cercanas de otra capa, con la distancia. */
export async function joinByNearest(
  input: ProcessLayer,
  other: ProcessLayer,
  opts: { fields?: string[]; discard?: boolean; prefix?: string; neighbors?: number; maxDistance?: number | null; sameLayer?: boolean },
  ctx: ProcessContext = {},
): Out {
  const frame = frameOfAll(input, other);
  const near = new Nearest(other, frame);
  const { fields: base, props } = combined(input.fields, pickFields(other.fields, opts.fields), opts.prefix ?? '');
  const extraNames = ['n', 'distance', 'feature_x', 'feature_y', 'nearest_x', 'nearest_y'];
  const used = [...base];
  const names = extraNames.map((n) => {
    const name = freeName(used, n);
    used.push({ name, type: 'number' });
    return name;
  });
  const fields = [...base, int(names[0]!), ...names.slice(1).map(num)];
  const k = Math.max(1, Math.round(opts.neighbors ?? 1));
  const out: ProcessFeature[] = [];
  const d = (input.crs ?? 'EPSG:4326').match(/^EPSG:(4326|4258|4081)$/) ? 8 : 3;
  await eachTicked(input.features, ctx, (f, idx) => {
    const a = shapeOf(f.geometry, frame);
    const hits = near.find(a, f.geometry, k, opts.maxDistance ?? null, opts.sameLayer ? (i) => i === idx : undefined);
    if (!hits.length) {
      if (!opts.discard) out.push({ geometry: f.geometry, properties: { ...props(f.properties, null), ...Object.fromEntries(names.map((n) => [n, null])) } });
      return;
    }
    hits.forEach((h, n) => {
      const fp = inCrs(frame, h.p, input.crs);
      const np = inCrs(frame, h.q, input.crs);
      out.push({ geometry: f.geometry, properties: { ...props(f.properties, other.features[h.i]!.properties), [names[0]!]: n + 1, [names[1]!]: round(h.d), [names[2]!]: round(fp[0]!, d), [names[3]!]: round(fp[1]!, d), [names[4]!]: round(np[0]!, d), [names[5]!]: round(np[1]!, d) } });
    });
  });
  return { fields, features: out };
}

const keyOf = (v: unknown) => (v === null || v === undefined ? null : typeof v === 'number' ? String(v) : String(v).trim());

/** Unir atributos por valor de campo (como una tabla relacionada). */
export async function joinByField(
  input: ProcessLayer,
  other: ProcessLayer,
  opts: { field: string; field2: string; fields?: string[]; method?: 'many' | 'first'; discard?: boolean; prefix?: string },
  ctx: ProcessContext = {},
): Out {
  const lookup = new Map<string, ProcessFeature[]>();
  for (const f of other.features) {
    const k = keyOf(f.properties[opts.field2]);
    if (k === null) continue;
    const list = lookup.get(k);
    if (list) list.push(f);
    else lookup.set(k, [f]);
  }
  const { fields, props } = combined(input.fields, pickFields(other.fields, opts.fields), opts.prefix ?? '');
  const out: ProcessFeature[] = [];
  await eachTicked(input.features, ctx, (f) => {
    const k = keyOf(f.properties[opts.field]);
    let hits = (k !== null && lookup.get(k)) || [];
    if (opts.method === 'first') hits = hits.slice(0, 1);
    if (!hits.length) {
      if (!opts.discard) out.push({ geometry: f.geometry, properties: props(f.properties, null) });
      return;
    }
    for (const h of hits) out.push({ geometry: f.geometry, properties: props(f.properties, h.properties) });
  });
  return { fields, features: out };
}

// --- Recuentos y sumas ---------------------------------------------------------------------------

/** Contar puntos en polígono: número de puntos (o suma de un peso, o clases distintas) dentro de cada polígono. */
export async function countPointsInPolygon(polys: ProcessLayer, points: ProcessLayer, opts: { weight?: string | null; classField?: string | null; fieldName?: string }, ctx: ProcessContext = {}): Out {
  const frame = frameOfAll(polys, points);
  const index = new Index(points.features);
  const name = freeName(polys.fields, opts.fieldName || 'NUMPOINTS');
  const out: ProcessFeature[] = [];
  await eachTicked(polys.features, ctx, (f) => {
    const s = shapeOf(f.geometry, frame);
    const inside: ProcessFeature[] = [];
    for (const k of index.near(f.geometry)) {
      const pf = points.features[k]!;
      const pts = positionsOf(pf.geometry);
      if (pts.some((p) => locate(frame.fwd(p), s.polys) !== 'out')) inside.push(pf);
    }
    let value: number;
    if (opts.classField) value = new Set(inside.map((p) => JSON.stringify(p.properties[opts.classField!] ?? null))).size;
    else if (opts.weight) value = inside.reduce((t, p) => t + (numeric(p.properties[opts.weight!]) ?? 0), 0);
    else value = inside.length;
    out.push({ geometry: f.geometry, properties: { ...f.properties, [name]: value } });
  });
  return { fields: [...copyFields(polys.fields), opts.weight && !opts.classField ? num(name) : int(name)], features: out };
}

/** Suma de longitudes de las líneas dentro de cada polígono, y cuántas líneas lo tocan. */
export async function sumLineLengths(polys: ProcessLayer, lines: ProcessLayer, opts: { lengthField?: string; countField?: string }, ctx: ProcessContext = {}): Out {
  const frame = frameOfAll(polys, lines);
  const index = new Index(lines.features);
  const lenName = freeName(polys.fields, opts.lengthField || 'LENGTH');
  const countName = freeName([...polys.fields, num(lenName)], opts.countField || 'COUNT');
  const out: ProcessFeature[] = [];
  await eachTicked(polys.features, ctx, (f) => {
    const s = shapeOf(f.geometry, frame);
    let total = 0;
    let count = 0;
    for (const k of index.near(f.geometry)) {
      const ls = shapeOf(lines.features[k]!.geometry, frame);
      const len = ls.lines.reduce((t, l) => {
        const r = lineVsPolygons(l, s.polys);
        return t + r.inside + r.boundary;
      }, 0);
      if (len > 0) {
        total += len;
        count++;
      }
    }
    out.push({ geometry: f.geometry, properties: { ...f.properties, [lenName]: round(total), [countName]: count } });
  });
  return { fields: [...copyFields(polys.fields), num(lenName), int(countName)], features: out };
}

// --- Distancias ----------------------------------------------------------------------------------

/** Distancia (desde el centroide de cada entidad) al centro más cercano de otra capa, como puntos o como líneas. */
export async function distanceToNearestHub(input: ProcessLayer, hubs: ProcessLayer, opts: { hubField?: string | null; output?: 'points' | 'lines'; unit?: 'm' | 'km' }, ctx: ProcessContext = {}): Out {
  const frame = frameOfAll(input, hubs);
  const centers = hubs.features.map((h) => centroidXY(h.geometry, frame));
  const hubPoints: ProcessLayer = { fields: [], features: centers.flatMap((c, i) => (c ? [{ geometry: { type: 'Point', coordinates: frame.inv(c[0], c[1]) } as Geometry, properties: { i } }] : [])) };
  const near = new Nearest(hubPoints, frame);
  const nameF = freeName(input.fields, 'HubName');
  const distF = freeName([...input.fields, num(nameF)], 'HubDist');
  const scale = opts.unit === 'km' ? 1000 : 1;
  const out: ProcessFeature[] = [];
  await eachTicked(input.features, ctx, (f) => {
    const c = centroidXY(f.geometry, frame);
    if (!c) return;
    const pt: Geometry = { type: 'Point', coordinates: frame.inv(c[0], c[1]) };
    const hit = near.find(shapeOf(pt, frame), pt, 1, null)[0];
    if (!hit) return;
    const hub = hubs.features[hubPoints.features[hit.i]!.properties['i'] as number]!;
    const props = { ...f.properties, [nameF]: opts.hubField ? (hub.properties[opts.hubField] ?? null) : hit.i, [distF]: round(hit.d / scale, 6) };
    const geometry: Geometry = opts.output === 'lines' ? { type: 'LineString', coordinates: [frame.inv(c[0], c[1]), frame.inv(hit.q[0], hit.q[1])] } : opts.output === 'points' ? pt : f.geometry;
    out.push({ geometry, properties: props });
  });
  return { fields: [...copyFields(input.fields), opts.hubField ? { name: nameF, type: hubs.fields.find((x) => x.name === opts.hubField)?.type ?? 'string' } : int(nameF), num(distF)], features: out };
}

/** Línea más corta entre cada entidad y las `neighbors` más cercanas de otra capa (hasta sus puntos más cercanos o hasta sus centroides). */
export async function shortestLine(source: ProcessLayer, dest: ProcessLayer, opts: { method?: 'distance' | 'centroid'; neighbors?: number; maxDistance?: number | null }, ctx: ProcessContext = {}): Out {
  const frame = frameOfAll(source, dest);
  const target: ProcessLayer =
    opts.method === 'centroid'
      ? { fields: dest.fields, features: dest.features.map((f) => ({ geometry: (() => { const c = centroidXY(f.geometry, frame); return { type: 'Point', coordinates: c ? frame.inv(c[0], c[1]) : positionsOf(f.geometry)[0]! } as Geometry; })(), properties: f.properties })) }
      : dest;
  const near = new Nearest(target, frame);
  const { fields: base, props } = combined(source.fields, dest.fields, '');
  const distName = freeName(base, 'distance');
  const out: ProcessFeature[] = [];
  const k = Math.max(1, Math.round(opts.neighbors ?? 1));
  await eachTicked(source.features, ctx, (f) => {
    const a = shapeOf(f.geometry, frame);
    for (const h of near.find(a, f.geometry, k, opts.maxDistance ?? null)) {
      out.push({ geometry: { type: 'LineString', coordinates: [frame.inv(h.p[0], h.p[1]), frame.inv(h.q[0], h.q[1])] }, properties: { ...props(f.properties, dest.features[h.i]!.properties), [distName]: round(h.d) } });
    }
  });
  return { fields: [...base, num(distName)], features: out };
}

/** Puntos donde se cruzan las líneas de dos capas, con los atributos de las dos. */
export async function lineIntersections(input: ProcessLayer, other: ProcessLayer, opts: { inputFields?: string[]; otherFields?: string[]; prefix?: string }, ctx: ProcessContext = {}): Out {
  const frame = frameOfAll(input, other);
  const index = new Index(other.features);
  const { fields, props } = combined(pickFields(input.fields, opts.inputFields), pickFields(other.fields, opts.otherFields), opts.prefix ?? '');
  const out: ProcessFeature[] = [];
  const segsOf = (g: Geometry) => {
    const s = shapeOf(g, frame);
    const zs = [...linesOf(g)].map((l) => l.map((p) => (p.length > 2 ? p[2] : undefined)));
    return s.lines.flatMap((l, li) => l.slice(1).map((b, i) => ({ a: l[i]!, b, za: zs[li]![i], zb: zs[li]![i + 1] })));
  };
  await eachTicked(input.features, ctx, (f) => {
    const sa = segsOf(f.geometry);
    for (const k of index.near(f.geometry)) {
      if (input === other && input.features[k] === f) continue;
      const sb = segsOf(other.features[k]!.geometry);
      const found: XY[] = [];
      const zs: Array<number | undefined> = [];
      for (const s of sa) {
        for (const t of sb) {
          for (const x of segmentIntersections(s.a, s.b, t.a, t.b)) {
            if (found.some((q) => Math.hypot(q[0] - x[0], q[1] - x[1]) < 1e-6)) continue;
            found.push(x);
            const len = Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]);
            const tt = len ? Math.hypot(x[0] - s.a[0], x[1] - s.a[1]) / len : 0;
            zs.push(s.za !== undefined && s.zb !== undefined ? s.za + (s.zb - s.za) * tt : undefined);
          }
        }
      }
      found.forEach((x, i) => out.push({ geometry: { type: 'Point', coordinates: frame.invZ(x[0], x[1], zs[i]) }, properties: props(f.properties, other.features[k]!.properties) }));
    }
  });
  return { fields, features: out };
}

/** Coordenadas medias (ponderadas por un campo) de toda la capa o de cada grupo. */
export async function meanCoordinates(input: ProcessLayer, opts: { weight?: string | null; uid?: string | null }, ctx: ProcessContext = {}): Out {
  const frame = frameOfAll(input);
  const groups = new Map<string, { value: unknown; sx: number; sy: number; w: number }>();
  await eachTicked(input.features, ctx, (f) => {
    const value = opts.uid ? (f.properties[opts.uid] ?? null) : null;
    const key = JSON.stringify(value);
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { value, sx: 0, sy: 0, w: 0 }));
    const w = opts.weight ? (numeric(f.properties[opts.weight]) ?? 0) : 1;
    for (const p of positionsOf(f.geometry)) {
      const xy = frame.fwd(p);
      g.sx += xy[0] * w;
      g.sy += xy[1] * w;
      g.w += w;
    }
  });
  const uidField = opts.uid ? input.fields.find((f) => f.name === opts.uid) : null;
  const d = (input.crs ?? 'EPSG:4326').match(/^EPSG:(4326|4258|4081)$/) ? 8 : 3;
  const features: ProcessFeature[] = [...groups.values()]
    .filter((g) => g.w)
    .map((g) => {
      const p = frame.inv(g.sx / g.w, g.sy / g.w);
      const c = transformPosition(p, 'EPSG:4326', input.crs ?? 'EPSG:4326');
      return { geometry: { type: 'Point', coordinates: p }, properties: { MEAN_X: round(c[0]!, d), MEAN_Y: round(c[1]!, d), ...(uidField ? { [uidField.name]: g.value } : {}) } };
    });
  return { fields: [num('MEAN_X'), num('MEAN_Y'), ...(uidField ? [{ ...uidField }] : [])], features };
}

/** Líneas desde cada centro hasta los radios que tienen el mismo valor en el campo de unión. */
export async function hubLines(hubs: ProcessLayer, spokes: ProcessLayer, opts: { hubField: string; spokeField: string }, ctx: ProcessContext = {}): Out {
  const frame = frameOfAll(hubs, spokes);
  const byKey = new Map<string, ProcessFeature[]>();
  for (const h of hubs.features) {
    const k = keyOf(h.properties[opts.hubField]);
    if (k === null) continue;
    byKey.set(k, [...(byKey.get(k) ?? []), h]);
  }
  const { fields, props } = combined(hubs.fields, spokes.fields, '');
  const out: ProcessFeature[] = [];
  await eachTicked(spokes.features, ctx, (s) => {
    const k = keyOf(s.properties[opts.spokeField]);
    const cs = centroidXY(s.geometry, frame);
    if (k === null || !cs) return;
    for (const h of byKey.get(k) ?? []) {
      const ch = centroidXY(h.geometry, frame);
      if (ch) out.push({ geometry: { type: 'LineString', coordinates: [frame.inv(ch[0], ch[1]), frame.inv(cs[0], cs[1])] }, properties: props(h.properties, s.properties) });
    }
  });
  return { fields, features: out };
}

// --- Informes --------------------------------------------------------------------------------------

const statLabel = (s: string) => t(`core.enum.stat.${s}`);
const fmt = (v: unknown): string | number | null => (typeof v === 'number' ? round(v, 6) : v === null || v === undefined ? null : String(v));

/** Análisis del vecino más próximo: distancia media observada frente a la esperada en una distribución aleatoria. */
export async function nearestNeighbourAnalysis(input: ProcessLayer, _opts: object, ctx: ProcessContext = {}): Promise<ProcessReport> {
  const frame = frameOfAll(input);
  const pts = input.features.map((f) => centroidXY(f.geometry, frame)).filter((p): p is XY => !!p);
  const n = pts.length;
  const layer: ProcessLayer = { fields: [], features: pts.map((p) => ({ geometry: { type: 'Point', coordinates: frame.inv(p[0], p[1]) }, properties: {} })) };
  const near = new Nearest(layer, frame);
  let sum = 0;
  await eachTicked(layer.features, ctx, (f, i) => {
    const h = near.find(shapeOf(f.geometry, frame), f.geometry, 1, null, (k) => k === i)[0];
    if (h) sum += h.d;
  });
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const area = n ? (Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys)) : 0;
  const observed = n > 1 ? sum / n : null;
  const expected = n > 1 && area > 0 ? 0.5 / Math.sqrt(n / area) : null;
  const se = n > 1 && area > 0 ? 0.26136 / Math.sqrt((n * n) / area) : null;
  const rows: Array<[CoreKey, number | null]> = [
    ['core.report.observedMean', observed],
    ['core.report.expectedMean', expected],
    ['core.report.nnIndex', observed !== null && expected ? observed / expected : null],
    ['core.report.points', n],
    ['core.report.zScore', observed !== null && expected !== null && se ? (observed - expected) / se : null],
  ];
  return { columns: [tr('core.report.measure'), tr('core.report.value')], rows: rows.map(([k, v]) => [tr(k), fmt(v)]) };
}

/** Estadísticas básicas de un campo. */
export async function basicStatistics(input: ProcessLayer, opts: { field: string }, _ctx: ProcessContext = {}): Promise<ProcessReport> {
  const values = input.features.map((f) => f.properties[opts.field] ?? null);
  const fd = input.fields.find((f) => f.name === opts.field);
  const asNum = fd?.type === 'number' || fd?.type === 'integer' || looksNumeric(values);
  const st = computeStats(values, asNum);
  const ids = (asNum ? NUMERIC_STATS : TEXT_STATS) as readonly StatId[];
  return { columns: [tr('core.report.statistic'), tr('core.report.value')], rows: ids.map((s) => [statLabel(s), fmt(st[s])]) };
}

/** Estadísticas de un campo para cada combinación de valores de los campos de categoría (o solo el recuento). */
export async function statisticsByCategories(input: ProcessLayer, opts: { valuesField?: string | null; categories: string[] }, _ctx: ProcessContext = {}): Promise<ProcessReport> {
  const groups = new Map<string, { key: unknown[]; values: unknown[] }>();
  for (const f of input.features) {
    const key = opts.categories.map((c) => f.properties[c] ?? null);
    const k = JSON.stringify(key);
    let g = groups.get(k);
    if (!g) groups.set(k, (g = { key, values: [] }));
    g.values.push(opts.valuesField ? (f.properties[opts.valuesField] ?? null) : null);
  }
  const fd = opts.valuesField ? input.fields.find((f) => f.name === opts.valuesField) : null;
  const asNum = !!opts.valuesField && (fd?.type === 'number' || fd?.type === 'integer' || looksNumeric(input.features.map((f) => f.properties[opts.valuesField!])));
  const ids = (!opts.valuesField ? ['count'] : asNum ? NUMERIC_STATS : TEXT_STATS) as readonly StatId[];
  const rows = [...groups.values()]
    .sort((a, b) => compareRows(a.key, b.key))
    .map((g) => {
      const st = computeStats(g.values, asNum);
      return [...g.key.map(fmt), ...ids.map((s) => fmt(st[s]))];
    });
  return { columns: [...opts.categories, ...ids.map(statLabel)], rows };
}

function compareRows(a: unknown[], b: unknown[]): number {
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (x === y) continue;
    if (x === null || x === undefined) return 1;
    if (y === null || y === undefined) return -1;
    const nx = numeric(x);
    const ny = numeric(y);
    const c = nx !== null && ny !== null ? nx - ny : compareText(String(x), String(y));
    if (c) return c;
  }
  return 0;
}

/** Valores únicos (combinaciones) de unos campos, con cuántas entidades tienen cada uno. */
export async function listUniqueValues(input: ProcessLayer, opts: { fields: string[] }, _ctx: ProcessContext = {}): Promise<ProcessReport> {
  const counts = new Map<string, { key: unknown[]; n: number }>();
  for (const f of input.features) {
    const key = opts.fields.map((c) => f.properties[c] ?? null);
    const k = JSON.stringify(key);
    const c = counts.get(k);
    if (c) c.n++;
    else counts.set(k, { key, n: 1 });
  }
  const rows = [...counts.values()].sort((a, b) => compareRows(a.key, b.key)).map((c) => [...c.key.map(fmt), c.n]);
  return { columns: [...opts.fields, statLabel('count')], rows };
}

// --- Agrupamientos -------------------------------------------------------------------------------

/** K-medias: reparte las entidades (por su centroide) en `clusters` grupos. */
export async function kmeans(input: ProcessLayer, opts: { clusters: number; fieldName?: string; sizeFieldName?: string; seed?: number }, ctx: ProcessContext = {}): Out {
  const frame = frameOfAll(input);
  const pts = input.features.map((f) => centroidXY(f.geometry, frame));
  const valid = pts.map((p, i) => ({ p, i })).filter((x): x is { p: XY; i: number } => !!x.p);
  const k = Math.max(1, Math.min(valid.length, Math.round(opts.clusters)));
  const rnd = seededRandom(opts.seed ?? 42);
  // k-means++
  const centers: XY[] = [];
  if (valid.length) centers.push([...valid[Math.floor(rnd() * valid.length)]!.p]);
  while (centers.length < k) {
    const d2 = valid.map((v) => Math.min(...centers.map((c) => (c[0] - v.p[0]) ** 2 + (c[1] - v.p[1]) ** 2)));
    const total = d2.reduce((s, x) => s + x, 0);
    let r = rnd() * total;
    let pick = 0;
    for (; pick < d2.length - 1 && r > d2[pick]!; pick++) r -= d2[pick]!;
    centers.push([...valid[pick]!.p]);
  }
  const assign = new Int32Array(valid.length).fill(-1);
  for (let iter = 0; iter < 100; iter++) {
    if (ctx.signal?.aborted) break;
    let moved = false;
    valid.forEach((v, j) => {
      let best = 0;
      let bd = Infinity;
      centers.forEach((c, ci) => {
        const d = (c[0] - v.p[0]) ** 2 + (c[1] - v.p[1]) ** 2;
        if (d < bd) {
          bd = d;
          best = ci;
        }
      });
      if (assign[j] !== best) {
        assign[j] = best;
        moved = true;
      }
    });
    if (!moved) break;
    centers.forEach((c, ci) => {
      const members = valid.filter((_, j) => assign[j] === ci);
      if (members.length) {
        c[0] = members.reduce((s, m) => s + m.p[0], 0) / members.length;
        c[1] = members.reduce((s, m) => s + m.p[1], 0) / members.length;
      }
    });
    await eachTicked([0], ctx, () => undefined);
  }
  return clusterOutput(input, new Map(valid.map((v, j) => [v.i, assign[j]!])), opts.fieldName, opts.sizeFieldName);
}

/** DBSCAN: grupos de entidades con al menos `minSize` vecinas a menos de `eps` metros; las demás quedan sin grupo (ruido). */
export async function dbscan(input: ProcessLayer, opts: { minSize: number; eps: number; borderAsNoise?: boolean; fieldName?: string; sizeFieldName?: string }, ctx: ProcessContext = {}): Out {
  const frame = frameOfAll(input);
  const pts = input.features.map((f) => centroidXY(f.geometry, frame));
  const eps = Math.max(0, opts.eps);
  const cell = eps || 1;
  const grid = new Map<string, number[]>();
  pts.forEach((p, i) => {
    if (!p) return;
    const k = `${Math.floor(p[0] / cell)},${Math.floor(p[1] / cell)}`;
    grid.set(k, [...(grid.get(k) ?? []), i]);
  });
  const neighbours = (i: number) => {
    const p = pts[i]!;
    const cx = Math.floor(p[0] / cell);
    const cy = Math.floor(p[1] / cell);
    const out: number[] = [];
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (const j of grid.get(`${cx + dx},${cy + dy}`) ?? []) {
          const q = pts[j]!;
          if (Math.hypot(p[0] - q[0], p[1] - q[1]) <= eps) out.push(j);
        }
    return out;
  };
  const label = new Map<number, number>();
  const core = new Set<number>();
  let cluster = 0;
  await eachTicked(pts, ctx, (p, i) => {
    if (!p || label.has(i)) return;
    const nb = neighbours(i);
    if (nb.length < opts.minSize) return;
    cluster++;
    core.add(i);
    label.set(i, cluster);
    const queue = nb.filter((j) => j !== i);
    while (queue.length) {
      const j = queue.pop()!;
      if (label.has(j)) continue;
      const nj = neighbours(j);
      if (nj.length >= opts.minSize) {
        core.add(j);
        label.set(j, cluster);
        queue.push(...nj.filter((x) => !label.has(x)));
      } else if (!opts.borderAsNoise) label.set(j, cluster);
    }
  });
  return clusterOutput(input, label, opts.fieldName, opts.sizeFieldName, 1);
}

function clusterOutput(input: ProcessLayer, label: Map<number, number>, fieldName = 'CLUSTER_ID', sizeFieldName = 'CLUSTER_SIZE', base = 0): ProcessOutput {
  const idName = freeName(input.fields, fieldName || 'CLUSTER_ID');
  const sizeName = freeName([...input.fields, int(idName)], sizeFieldName || 'CLUSTER_SIZE');
  const sizes = new Map<number, number>();
  for (const v of label.values()) sizes.set(v, (sizes.get(v) ?? 0) + 1);
  const features = input.features.map((f, i) => {
    const c = label.get(i);
    return { geometry: f.geometry, properties: { ...f.properties, [idName]: c === undefined ? null : c + (base ? 0 : 0), [sizeName]: c === undefined ? null : sizes.get(c)! } };
  });
  return { fields: [...copyFields(input.fields), int(idName), int(sizeName)], features };
}

// --- Selección ---------------------------------------------------------------------------------------

/** Índices de las entidades que cumplen alguno de los predicados con alguna entidad de la otra capa. */
export async function byLocation(input: ProcessLayer, other: ProcessLayer, opts: { predicates: Predicate[] }, ctx: ProcessContext = {}): Promise<number[]> {
  const frame = frameOfAll(input, other);
  const shapes = new Shapes(other, frame);
  const index = new Index(other.features);
  const hits: number[] = [];
  const onlyDisjoint = opts.predicates.length === 1 && opts.predicates[0] === 'disjoint';
  await eachTicked(input.features, ctx, (f, i) => {
    const a = shapeOf(f.geometry, frame);
    // «Disjunto» con la capa: no toca ninguna de sus entidades
    if (onlyDisjoint) {
      if (!index.near(f.geometry, 1e-7).some((k) => !anyPredicate(['disjoint'], a, shapes.get(k)))) hits.push(i);
      return;
    }
    const preds = opts.predicates.filter((p) => p !== 'disjoint');
    const ok = index.near(f.geometry, 1e-7).some((k) => anyPredicate(preds, a, shapes.get(k))) || (opts.predicates.includes('disjoint') && !index.near(f.geometry, 1e-7).some((k) => !anyPredicate(['disjoint'], a, shapes.get(k))));
    if (ok) hits.push(i);
  });
  return hits;
}

/** Índices de las entidades a `distance` metros o menos de alguna entidad de la otra capa. */
export async function withinDistance(input: ProcessLayer, other: ProcessLayer, opts: { distance: number }, ctx: ProcessContext = {}): Promise<number[]> {
  const frame = frameOfAll(input, other);
  const near = new Nearest(other, frame);
  const hits: number[] = [];
  await eachTicked(input.features, ctx, (f, i) => {
    if (near.find(shapeOf(f.geometry, frame), f.geometry, 1, Math.max(0, opts.distance)).length) hits.push(i);
  });
  return hits;
}

export type AttributeOperator = 'eq' | 'ne' | 'gt' | 'ge' | 'lt' | 'le' | 'begins' | 'contains' | 'notcontains' | 'null' | 'notnull';

const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** ¿Cumple el valor la condición? Los números se comparan como números y los textos sin distinguir mayúsculas ni tildes. */
export function attributeTest(value: unknown, op: AttributeOperator, target: string): boolean {
  const empty = value === null || value === undefined || value === '';
  if (op === 'null') return empty;
  if (op === 'notnull') return !empty;
  if (empty) return op === 'ne' ? target.trim() !== '' : false;
  const a = numeric(value);
  const b = numeric(target);
  if (a !== null && b !== null && ['eq', 'ne', 'gt', 'ge', 'lt', 'le'].includes(op)) {
    return op === 'eq' ? a === b : op === 'ne' ? a !== b : op === 'gt' ? a > b : op === 'ge' ? a >= b : op === 'lt' ? a < b : a <= b;
  }
  const s = fold(String(value));
  const t = fold(target);
  switch (op) {
    case 'eq':
      return s === t;
    case 'ne':
      return s !== t;
    case 'gt':
      return compareText(s, t) > 0;
    case 'ge':
      return compareText(s, t) >= 0;
    case 'lt':
      return compareText(s, t) < 0;
    case 'le':
      return compareText(s, t) <= 0;
    case 'begins':
      return s.startsWith(t);
    case 'contains':
      return s.includes(t);
    case 'notcontains':
      return !s.includes(t);
  }
}

export function byAttribute(input: ProcessLayer, opts: { field: string; operator: AttributeOperator; value?: string }): number[] {
  return input.features.flatMap((f, i) => (attributeTest(f.properties[opts.field], opts.operator, opts.value ?? '') ? [i] : []));
}

/** Índices elegidos al azar: un número de entidades o un porcentaje. */
export function randomPick(input: ProcessLayer, opts: { method?: 'count' | 'percent'; number: number; seed?: number }): number[] {
  const n = input.features.length;
  const want = Math.max(0, Math.min(n, Math.round(opts.method === 'percent' ? (n * opts.number) / 100 : opts.number)));
  const rnd = opts.seed !== undefined ? seededRandom(opts.seed) : Math.random;
  const idx = input.features.map((_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [idx[i], idx[j]] = [idx[j]!, idx[i]!];
  }
  return idx.slice(0, want).sort((a, b) => a - b);
}

/** Capa con las entidades de unos índices. */
export const subset = (input: ProcessLayer, idx: number[]): ProcessOutput => ({ fields: copyFields(input.fields), features: idx.map((i) => ({ geometry: input.features[i]!.geometry, properties: { ...input.features[i]!.properties } })) });

// --- Creación ----------------------------------------------------------------------------------------

export type GridType = 'point' | 'line' | 'rectangle' | 'diamond' | 'hexagon';

/** Extensión (oeste, sur, este, norte en lon/lat) pasada a un CRS: caja que la contiene. */
function extentIn(extent: [number, number, number, number], crs: string): [number, number, number, number] {
  const [w, s, e, n] = extent;
  const pts: Position[] = [];
  for (let i = 0; i <= 8; i++) {
    const t = i / 8;
    pts.push([w + (e - w) * t, s], [w + (e - w) * t, n], [w, s + (n - s) * t], [e, s + (n - s) * t]);
  }
  const xy = pts.map((p) => transformPosition(p, 'EPSG:4326', crs));
  return [Math.min(...xy.map((p) => p[0]!)), Math.min(...xy.map((p) => p[1]!)), Math.max(...xy.map((p) => p[0]!)), Math.max(...xy.map((p) => p[1]!))];
}

const MAX_CELLS = 250000;

/**
 * Rejilla de puntos, líneas, rectángulos, rombos o hexágonos que cubre una extensión, con el
 * espaciado en unidades del CRS elegido (metros en UTM). `hOverlay`/`vOverlay` solapan las celdas.
 */
export async function createGrid(opts: { type: GridType; extent: [number, number, number, number]; crs: string; hSpacing: number; vSpacing: number; hOverlay?: number; vOverlay?: number }, ctx: ProcessContext = {}): Out {
  const [x0, y0, x1, y1] = extentIn(opts.extent, opts.crs);
  const hs = opts.hSpacing;
  const vs = opts.vSpacing;
  if (!(hs > 0) || !(vs > 0)) throw new Error(tr('core.process.badSpacing'));
  const back = (x: number, y: number) => transformPosition([x, y], opts.crs, 'EPSG:4326');
  const hStep = hs - (opts.hOverlay ?? 0);
  const vStep = vs - (opts.vOverlay ?? 0);
  if (!(hStep > 0) || !(vStep > 0)) throw new Error(tr('core.process.badOverlay'));
  const cols = Math.ceil((x1 - x0) / hStep);
  const rows = Math.ceil((y1 - y0) / vStep);
  if (cols * rows > MAX_CELLS) throw new Error(tr('core.process.tooManyCells', { count: cols * rows, max: MAX_CELLS }));
  const out: ProcessFeature[] = [];
  let id = 1;
  if (opts.type === 'line') {
    for (let i = 0; x0 + i * hs <= x1 + 1e-9; i++) {
      const x = x0 + i * hs;
      out.push({ geometry: { type: 'LineString', coordinates: densifyEdge([x, y1], [x, y0], back) }, properties: { left: x, top: y1, right: x, bottom: y0, id: id++, coord: x } });
    }
    for (let j = 0; y1 - j * vs >= y0 - 1e-9; j++) {
      const y = y1 - j * vs;
      out.push({ geometry: { type: 'LineString', coordinates: densifyEdge([x0, y], [x1, y], back) }, properties: { left: x0, top: y, right: x1, bottom: y, id: id++, coord: y } });
    }
    return { fields: [num('left'), num('top'), num('right'), num('bottom'), int('id'), num('coord')], features: out };
  }
  const cells: Array<{ ring: Array<[number, number]>; c: [number, number]; row: number; col: number }> = [];
  if (opts.type === 'hexagon') {
    // Hexágonos de lados verticales: columnas a 3/4 del ancho y filas desplazadas media altura
    const w = hs;
    const h = vs;
    const colStep = (w * 3) / 4 - (opts.hOverlay ?? 0);
    const rowStep = h - (opts.vOverlay ?? 0);
    const nc = Math.ceil((x1 - x0) / colStep) + 1;
    const nr = Math.ceil((y1 - y0) / rowStep) + 1;
    if (nc * nr > MAX_CELLS) throw new Error(tr('core.process.tooManyCells', { count: nc * nr, max: MAX_CELLS }));
    for (let col = 0; col < nc; col++) {
      for (let row = 0; row < nr; row++) {
        const cx = x0 + col * colStep;
        const cy = y1 - row * rowStep - (col % 2 ? h / 2 : 0);
        const ring: Array<[number, number]> = [0, 1, 2, 3, 4, 5].map((k) => [cx + (w / 2) * Math.cos((Math.PI / 3) * k), cy + (h / 2) * (k === 0 || k === 3 ? 0 : k < 3 ? 1 : -1)]);
        ring.push([...ring[0]!]);
        cells.push({ ring, c: [cx, cy], row, col });
      }
    }
  } else {
    for (let col = 0; col < cols; col++) {
      for (let row = 0; row < rows; row++) {
        const l = x0 + col * hStep;
        const t = y1 - row * vStep;
        const r = l + hs;
        const b = t - vs;
        const ring: Array<[number, number]> =
          opts.type === 'diamond'
            ? [[(l + r) / 2, t], [r, (t + b) / 2], [(l + r) / 2, b], [l, (t + b) / 2], [(l + r) / 2, t]]
            : [[l, t], [r, t], [r, b], [l, b], [l, t]];
        cells.push({ ring, c: [(l + r) / 2, (t + b) / 2], row, col });
      }
    }
  }
  await eachTicked(cells, ctx, (cell) => {
    const xs = cell.ring.map((p) => p[0]);
    const ys = cell.ring.map((p) => p[1]);
    const props = { id: id++, left: round(Math.min(...xs), 6), top: round(Math.max(...ys), 6), right: round(Math.max(...xs), 6), bottom: round(Math.min(...ys), 6), row_index: cell.row, col_index: cell.col };
    if (opts.type === 'point') out.push({ geometry: { type: 'Point', coordinates: back(cell.c[0], cell.c[1]) }, properties: props });
    else out.push({ geometry: { type: 'Polygon', coordinates: [cell.ring.map(([x, y]) => back(x, y))] }, properties: props });
  });
  return { fields: [int('id'), num('left'), num('top'), num('right'), num('bottom'), int('row_index'), int('col_index')], features: out };
}

function densifyEdge(a: [number, number], b: [number, number], back: (x: number, y: number) => Position): Position[] {
  const out: Position[] = [];
  for (let i = 0; i <= 16; i++) out.push(back(a[0] + ((b[0] - a[0]) * i) / 16, a[1] + ((b[1] - a[1]) * i) / 16));
  return out;
}

/** Puntos al azar con una distancia mínima entre ellos (prueba y descarte). */
function scatter(count: number, minDistance: number, sample: () => XY | null, rnd: () => number, existing: XY[] = []): XY[] {
  void rnd;
  const out: XY[] = [];
  const cell = minDistance > 0 ? minDistance : 0;
  const grid = new Map<string, XY[]>();
  const keyOfXY = (p: XY) => `${Math.floor(p[0] / cell)},${Math.floor(p[1] / cell)}`;
  const ok = (p: XY) => {
    if (!cell) return true;
    const [cx, cy] = [Math.floor(p[0] / cell), Math.floor(p[1] / cell)];
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (const q of grid.get(`${cx + dx},${cy + dy}`) ?? []) if (Math.hypot(p[0] - q[0], p[1] - q[1]) < minDistance) return false;
    return true;
  };
  const add = (p: XY) => {
    if (cell) grid.set(keyOfXY(p), [...(grid.get(keyOfXY(p)) ?? []), p]);
  };
  existing.forEach(add);
  let tries = 0;
  while (out.length < count && tries < count * 200 + 1000) {
    tries++;
    const p = sample();
    if (!p || !ok(p)) continue;
    out.push(p);
    add(p);
  }
  return out;
}

/** Puntos aleatorios en una extensión (lon/lat). */
export async function randomPointsInExtent(opts: { extent: [number, number, number, number]; count: number; minDistance?: number; seed?: number }, _ctx: ProcessContext = {}): Out {
  const [w, s, e, n] = opts.extent;
  const frame = frameFor([{ type: 'Point', coordinates: [(w + e) / 2, (s + n) / 2] }]);
  const a = frame.fwd([w, s]);
  const b = frame.fwd([e, n]);
  const rnd = opts.seed !== undefined ? seededRandom(opts.seed) : Math.random;
  const pts = scatter(Math.round(opts.count), opts.minDistance ?? 0, () => [a[0] + (b[0] - a[0]) * rnd(), a[1] + (b[1] - a[1]) * rnd()], rnd);
  return { fields: [int('id')], features: pts.map((p, i) => ({ geometry: { type: 'Point', coordinates: frame.inv(p[0], p[1]) }, properties: { id: i + 1 } })) };
}

/** Puntos aleatorios dentro de cada polígono (un número fijo o el de un campo). */
export async function randomPointsInPolygons(input: ProcessLayer, opts: { count: number; countField?: string | null; minDistance?: number; seed?: number }, ctx: ProcessContext = {}): Out {
  const frame = frameOfAll(input);
  const rnd = opts.seed !== undefined ? seededRandom(opts.seed) : Math.random;
  const out: ProcessFeature[] = [];
  const idName = freeName(input.fields, 'rand_point_id');
  let id = 1;
  await eachTicked(input.features, ctx, (f) => {
    const s = shapeOf(f.geometry, frame);
    if (!s.polys.length) return;
    const n = Math.round((opts.countField ? numeric(f.properties[opts.countField]) : null) ?? opts.count);
    const [x0, y0, x1, y1] = s.box;
    const pts = scatter(n, opts.minDistance ?? 0, () => {
      const p: XY = [x0 + (x1 - x0) * rnd(), y0 + (y1 - y0) * rnd()];
      return locate(p, s.polys, 0) === 'in' ? p : null;
    }, rnd);
    for (const p of pts) out.push({ geometry: { type: 'Point', coordinates: frame.inv(p[0], p[1]) }, properties: { ...f.properties, [idName]: id++ } });
  });
  return { fields: [...copyFields(input.fields), int(idName)], features: out };
}

/** Puntos aleatorios sobre cada línea. */
export async function randomPointsOnLines(input: ProcessLayer, opts: { count: number; minDistance?: number; seed?: number }, ctx: ProcessContext = {}): Out {
  const frame = frameOfAll(input);
  const rnd = opts.seed !== undefined ? seededRandom(opts.seed) : Math.random;
  const out: ProcessFeature[] = [];
  const idName = freeName(input.fields, 'rand_point_id');
  let id = 1;
  await eachTicked(input.features, ctx, (f) => {
    const s = shapeOf(f.geometry, frame);
    const lines = [...s.lines, ...s.polys.flat()];
    const total = lines.reduce((t, l) => t + pathLength(l), 0);
    if (!total) return;
    const pts = scatter(Math.round(opts.count), opts.minDistance ?? 0, () => {
      let d = rnd() * total;
      for (const l of lines) {
        const len = pathLength(l);
        if (d > len) {
          d -= len;
          continue;
        }
        for (let i = 0; i + 1 < l.length; i++) {
          const sl = Math.hypot(l[i + 1]![0] - l[i]![0], l[i + 1]![1] - l[i]![1]);
          if (d <= sl && sl > 0) return [l[i]![0] + ((l[i + 1]![0] - l[i]![0]) * d) / sl, l[i]![1] + ((l[i + 1]![1] - l[i]![1]) * d) / sl];
          d -= sl;
        }
      }
      return null;
    }, rnd);
    for (const p of pts) out.push({ geometry: { type: 'Point', coordinates: frame.inv(p[0], p[1]) }, properties: { ...f.properties, [idName]: id++ } });
  });
  return { fields: [...copyFields(input.fields), int(idName)], features: out };
}

/** Puntos regulares cada `spacing` metros dentro de una extensión, con un margen y, si se pide, desplazados al azar. */
export async function regularPoints(opts: { extent: [number, number, number, number]; spacing: number; inset?: number; randomize?: boolean; seed?: number }, _ctx: ProcessContext = {}): Out {
  const [w, s, e, n] = opts.extent;
  const frame = frameFor([{ type: 'Point', coordinates: [(w + e) / 2, (s + n) / 2] }]);
  const a = frame.fwd([w, s]);
  const b = frame.fwd([e, n]);
  const sp = opts.spacing;
  if (!(sp > 0)) throw new Error(tr('core.process.badSpacing'));
  const inset = opts.inset ?? 0;
  const cols = Math.floor((b[0] - a[0] - 2 * inset) / sp) + 1;
  const rows = Math.floor((b[1] - a[1] - 2 * inset) / sp) + 1;
  if (cols * rows > MAX_CELLS) throw new Error(tr('core.process.tooManyCells', { count: cols * rows, max: MAX_CELLS }));
  const rnd = opts.seed !== undefined ? seededRandom(opts.seed) : Math.random;
  const out: ProcessFeature[] = [];
  let id = 1;
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      let x = a[0] + inset + i * sp;
      let y = b[1] - inset - j * sp;
      if (opts.randomize) {
        x += (rnd() - 0.5) * sp;
        y += (rnd() - 0.5) * sp;
      }
      out.push({ geometry: { type: 'Point', coordinates: frame.inv(x, y) }, properties: { id: id++ } });
    }
  }
  return { fields: [int('id')], features: out };
}

/** Une puntos en líneas, ordenados por un campo (o por su orden) y agrupados por otro. */
export async function pointsToPath(input: ProcessLayer, opts: { orderField?: string | null; groupField?: string | null; close?: boolean }, _ctx: ProcessContext = {}): Out {
  const groups = new Map<string, { value: unknown; items: Array<{ p: Position; order: unknown; i: number }> }>();
  input.features.forEach((f, i) => {
    const value = opts.groupField ? (f.properties[opts.groupField] ?? null) : null;
    const key = JSON.stringify(value);
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { value, items: [] }));
    for (const p of positionsOf(f.geometry)) g.items.push({ p, order: opts.orderField ? f.properties[opts.orderField] : i, i });
  });
  const groupFd = opts.groupField ? input.fields.find((f) => f.name === opts.groupField) : null;
  const orderFd = opts.orderField ? input.fields.find((f) => f.name === opts.orderField) : null;
  const out: ProcessFeature[] = [];
  for (const g of groups.values()) {
    const items = g.items.sort((a, b) => compareRows([a.order], [b.order]) || a.i - b.i);
    const coords = items.map((x) => [...x.p]);
    if (opts.close && coords.length > 2) coords.push([...coords[0]!]);
    if (coords.length < 2) continue;
    out.push({ geometry: { type: 'LineString', coordinates: coords }, properties: { ...(groupFd ? { [groupFd.name]: g.value } : {}), begin: (items[0]!.order as never) ?? null, end: (items[items.length - 1]!.order as never) ?? null } });
  }
  const orderType = orderFd?.type ?? 'integer';
  return { fields: [...(groupFd ? [{ ...groupFd }] : []), { name: 'begin', type: orderType }, { name: 'end', type: orderType }], features: out };
}

// --- Gestión de capas ------------------------------------------------------------------------------

/** Combina capas en una: los campos de todas (por nombre) y un campo `layer` con la capa de origen. */
export function mergeLayers(layers: ProcessLayer[]): ProcessOutput {
  const fields: FieldDef[] = [];
  for (const l of layers) for (const f of l.fields) if (!fields.some((x) => x.name.toLowerCase() === f.name.toLowerCase())) fields.push({ ...f });
  const layerName = freeName(fields, 'layer');
  const features = layers.flatMap((l) =>
    l.features.map((f) => {
      const props: Record<string, unknown> = {};
      for (const fd of fields) {
        const src = l.fields.find((x) => x.name.toLowerCase() === fd.name.toLowerCase());
        props[fd.name] = src ? (f.properties[src.name] ?? null) : null;
      }
      props[layerName] = l.name ?? null;
      return { geometry: f.geometry, properties: props };
    }),
  );
  return { fields: [...fields, { name: layerName, type: 'string' }], features };
}

/** Separa una capa en una por cada valor de un campo. */
export function splitLayer(input: ProcessLayer, opts: { field: string }): Array<{ value: unknown; output: ProcessOutput }> {
  const groups = new Map<string, { value: unknown; feats: ProcessFeature[] }>();
  for (const f of input.features) {
    const value = f.properties[opts.field] ?? null;
    const k = JSON.stringify(value);
    let g = groups.get(k);
    if (!g) groups.set(k, (g = { value, feats: [] }));
    g.feats.push(f);
  }
  return [...groups.values()]
    .sort((a, b) => compareRows([a.value], [b.value]))
    .map((g) => ({ value: g.value, output: { fields: copyFields(input.fields), features: g.feats.map((f) => ({ geometry: f.geometry, properties: { ...f.properties } })) } }));
}

/** Quita las entidades con la geometría repetida (se queda la primera). */
export function deleteDuplicateGeometries(input: ProcessLayer): ProcessOutput {
  const seen = new Set<string>();
  const key = (g: Geometry) => JSON.stringify(g, (_k, v) => (typeof v === 'number' ? Math.round(v * 1e9) / 1e9 : v));
  const features = input.features.filter((f) => {
    const k = key(f.geometry);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return { fields: copyFields(input.fields), features: features.map((f) => ({ geometry: f.geometry, properties: { ...f.properties } })) };
}

/** Añade un campo con un número que se incrementa (por grupos y en el orden de un campo, si se piden). */
export function addAutoincrementField(input: ProcessLayer, opts: { name?: string; start?: number; groupFields?: string[]; sortField?: string | null; ascending?: boolean; nullsFirst?: boolean }): ProcessOutput {
  const name = freeName(input.fields, opts.name || 'AUTO');
  const order = input.features.map((f, i) => i);
  if (opts.sortField) {
    const sf = opts.sortField;
    const dir = opts.ascending === false ? -1 : 1;
    order.sort((a, b) => {
      const x = input.features[a]!.properties[sf];
      const y = input.features[b]!.properties[sf];
      const ex = x === null || x === undefined || x === '';
      const ey = y === null || y === undefined || y === '';
      if (ex || ey) return ex && ey ? a - b : (ex ? -1 : 1) * (opts.nullsFirst ? 1 : -1);
      return dir * compareRows([x], [y]) || a - b;
    });
  }
  const counters = new Map<string, number>();
  const values = new Map<number, number>();
  for (const i of order) {
    const k = JSON.stringify((opts.groupFields ?? []).map((g) => input.features[i]!.properties[g] ?? null));
    const v = counters.get(k) ?? opts.start ?? 0;
    values.set(i, v);
    counters.set(k, v + 1);
  }
  return { fields: [...copyFields(input.fields), int(name)], features: input.features.map((f, i) => ({ geometry: f.geometry, properties: { ...f.properties, [name]: values.get(i)! } })) };
}

/** Quita unos campos (o conserva solo esos con `keep`). */
export function pickColumns(input: ProcessLayer, opts: { fields: string[]; keep?: boolean }): ProcessOutput {
  const fields = input.fields.filter((f) => opts.fields.includes(f.name) === !!opts.keep);
  return { fields: copyFields(fields), features: input.features.map((f) => ({ geometry: f.geometry, properties: Object.fromEntries(fields.map((fd) => [fd.name, f.properties[fd.name] ?? null])) })) };
}

/** Ordena las entidades por un campo. */
export function orderByField(input: ProcessLayer, opts: { field: string; ascending?: boolean; nullsFirst?: boolean }): ProcessOutput {
  const dir = opts.ascending === false ? -1 : 1;
  const idx = input.features.map((_, i) => i);
  idx.sort((a, b) => {
    const x = input.features[a]!.properties[opts.field];
    const y = input.features[b]!.properties[opts.field];
    const ex = x === null || x === undefined || x === '';
    const ey = y === null || y === undefined || y === '';
    if (ex || ey) return ex && ey ? a - b : (ex ? -1 : 1) * (opts.nullsFirst ? 1 : -1);
    return dir * compareRows([x], [y]) || a - b;
  });
  return subset(input, idx);
}

export { familyOf, withFields };
