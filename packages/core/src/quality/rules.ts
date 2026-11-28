import type { Geometry, Position } from 'geojson';
import { fillMissingZ, pointInRing, removeVertex } from '../geom/coords.js';
import { adjacent, fromLocal, intersectSegments, localArea, localFrame, planDistance, sweepPairs, toLocal, vertexAngle, zDiffers, type LocalFrame, type Seg } from './planar.js';
import { isRuleEnabled, RULE_INFO, type RuleId, type ValidationConfig } from './types.js';

/** Incidencia de una geometría, sin capa ni entidad. */
export interface GeometryIssue {
  rule: RuleId;
  /** Clave estable dentro de la entidad (posición redondeada y, si hace falta, parte y ordinal). */
  key: string;
  path?: number[];
  part?: number[];
  location: Position | null;
  message: string;
  fixable: boolean;
}

export interface CheckContext {
  config: ValidationConfig;
  /** La capa es 3D (todas las posiciones deben tener Z). */
  hasZ: boolean;
}

/** Máximo de cruces que se notifican por entidad y regla (para no inundar la lista). */
const MAX_HITS = 20;

const fmt = (v: number, unit: string) => `${v < 0.01 ? v.toExponential(1) : v.toLocaleString('es-ES', { maximumFractionDigits: 3 })} ${unit}`;

interface Kept {
  /** Índice en la secuencia original. */
  i: number;
  p: Position;
  l: [number, number];
}

function isEmptyGeometry(g: Geometry): boolean {
  switch (g.type) {
    case 'Point':
      return g.coordinates.length < 2;
    case 'MultiPoint':
    case 'LineString':
      return g.coordinates.length === 0;
    case 'MultiLineString':
    case 'Polygon':
      return g.coordinates.every((p) => p.length === 0);
    case 'MultiPolygon':
      return g.coordinates.every((p) => p.every((r) => r.length === 0));
    case 'GeometryCollection':
      return false;
  }
}

export function positions(g: Geometry): Position[] {
  switch (g.type) {
    case 'Point':
      return [g.coordinates];
    case 'MultiPoint':
    case 'LineString':
      return g.coordinates;
    case 'MultiLineString':
    case 'Polygon':
      return g.coordinates.flat();
    case 'MultiPolygon':
      return g.coordinates.flat(2);
    case 'GeometryCollection':
      return [];
  }
}

const validXY = (c: Position) => c.length >= 2 && Number.isFinite(c[0]) && Number.isFinite(c[1]) && Math.abs(c[0]!) <= 180 && Math.abs(c[1]!) <= 90;
const hasValidZ = (c: Position) => c.length > 2 && Number.isFinite(c[2]);

/** Comprueba una geometría y devuelve sus incidencias. */
export function checkGeometry(g: Geometry | null, ctx: CheckContext): GeometryIssue[] {
  const cfg = ctx.config;
  const out: GeometryIssue[] = [];
  const ordinals = new Map<string, number>();
  const hits = new Map<RuleId, number>();
  const push = (rule: RuleId, location: Position | null, message: string, extra: { path?: number[]; part?: number[] } = {}) => {
    if (!isRuleEnabled(cfg, rule)) return;
    const loc = location ? `${location[0]!.toFixed(8)},${location[1]!.toFixed(8)}` : '-';
    const base = `${loc}${extra.part ? '/' + extra.part.join('.') : ''}`;
    const n = ordinals.get(rule + base) ?? 0;
    ordinals.set(rule + base, n + 1);
    out.push({ rule, key: `${base}#${n}`, location: location ? [location[0]!, location[1]!] : null, message, fixable: !!RULE_INFO[rule].fixLabel, ...extra });
  };
  const pushHit = (rule: RuleId, location: Position, message: string, part?: number[]) => {
    const n = hits.get(rule) ?? 0;
    if (n >= MAX_HITS) return;
    hits.set(rule, n + 1);
    push(rule, location, message, part ? { part } : {});
  };

  if (!g || isEmptyGeometry(g)) {
    push('empty-geometry', null, 'La entidad no tiene geometría.');
    return out;
  }
  if (g.type === 'GeometryCollection') return out;

  const all = positions(g);
  const bad = all.filter((c) => !validXY(c));
  if (bad.length) {
    const firstGood = all.find(validXY) ?? null;
    push('invalid-coordinates', firstGood, `${bad.length} coordenada${bad.length === 1 ? '' : 's'} no válida${bad.length === 1 ? '' : 's'} (no numérica o fuera de rango).`);
    return out;
  }

  if (ctx.hasZ) {
    const noZ = all.filter((c) => !hasValidZ(c));
    if (noZ.length) push('missing-z', noZ[0]!, `${noZ.length} vértice${noZ.length === 1 ? '' : 's'} sin cota en una capa 3D.`);
  }
  if (g.type === 'Point' || g.type === 'MultiPoint') return out;

  const frame = localFrame(all[0]!);
  const tol = cfg.xyTolerance;

  /** Quita los vértices consecutivos repetidos y los notifica. En secuencias cíclicas compara también el último con el primero. */
  const dedupe = (coords: Position[], prefix: number[], cyclic: boolean): Kept[] => {
    const kept: Kept[] = [];
    const report = (i: number, prev: Position, c: Position) => {
      if (zDiffers(prev, c, cfg.zTolerance)) push('stacked-vertex', c, `Coincide en planta con el vértice anterior pero con distinta cota (ΔZ ${fmt(Math.abs(c[2]! - prev[2]!), 'm')}).`, { path: [...prefix, i] });
      else push('duplicate-vertex', c, 'Vértice repetido: coincide con el anterior.', { path: [...prefix, i] });
    };
    coords.forEach((c, i) => {
      const prev = kept[kept.length - 1];
      if (prev && planDistance(frame, prev.p, c) <= tol) report(i, prev.p, c);
      else kept.push({ i, p: c, l: toLocal(frame, c) });
    });
    if (cyclic && kept.length > 1 && planDistance(frame, kept[0]!.p, kept[kept.length - 1]!.p) <= tol) {
      const last = kept.pop()!;
      report(last.i, kept[0]!.p, last.p);
    }
    return kept;
  };

  const spikes = (kept: Kept[], prefix: number[], cyclic: boolean) => {
    const n = kept.length;
    for (let k = cyclic ? 0 : 1; k < (cyclic ? n : n - 1); k++) {
      const a = kept[(k - 1 + n) % n]!;
      const b = kept[k]!;
      const c = kept[(k + 1) % n]!;
      const ang = vertexAngle(a.l, b.l, c.l);
      if (ang < cfg.spikeAngle) push('spike', b.p, `Pico: el trazado vuelve sobre sí mismo (${ang.toLocaleString('es-ES', { maximumFractionDigits: 2 })}°).`, { path: [...prefix, b.i] });
    }
  };

  const segsOf = (kept: Kept[], ring: number, closed: boolean): Seg[] => {
    const n = kept.length;
    const count = closed ? n : n - 1;
    const segs: Seg[] = [];
    for (let k = 0; k < count; k++) {
      const a = kept[k]!.l;
      const b = kept[(k + 1) % n]!.l;
      segs.push({ ax: a[0], ay: a[1], bx: b[0], by: b[1], ring, idx: k, count, closed });
    }
    return segs;
  };

  if (g.type === 'LineString' || g.type === 'MultiLineString') {
    const parts = g.type === 'LineString' ? [{ prefix: [] as number[], coords: g.coordinates }] : g.coordinates.map((coords, i) => ({ prefix: [i], coords }));
    parts.forEach(({ prefix, coords }, pi) => {
      const kept = dedupe(coords, prefix, false);
      if (kept.length < 2) {
        push('too-few-vertices', coords[0] ?? all[0]!, 'La línea tiene menos de 2 vértices distintos.', { part: prefix });
        return;
      }
      let length = 0;
      for (let k = 1; k < kept.length; k++) length += Math.hypot(kept[k]!.l[0] - kept[k - 1]!.l[0], kept[k]!.l[1] - kept[k - 1]!.l[1]);
      if (length < cfg.minLength) push('tiny-geometry', kept[0]!.p, `Línea de ${fmt(length, 'm')} (mínimo ${fmt(cfg.minLength, 'm')}).`, { part: prefix });
      spikes(kept, prefix, false);
      const closedLine = kept.length > 2 && planDistance(frame, kept[0]!.p, kept[kept.length - 1]!.p) <= tol;
      const segs = segsOf(kept, pi, false).map((s) => ({ ...s, closed: closedLine }));
      const seen = new Set<string>();
      sweepPairs(segs, tol, (a, b) => {
        if (adjacent(a, b)) return;
        const hit = intersectSegments(a, b, tol);
        if (!hit) return;
        const key = hitKey(hit.x, hit.y, tol);
        if (seen.has(key)) return;
        seen.add(key);
        pushHit('line-self-intersection', fromLocal(frame, hit.x, hit.y), hit.kind === 'overlap' ? 'La línea pasa dos veces por el mismo tramo.' : 'La línea se cruza consigo misma.', prefix);
      });
    });
    return out;
  }

  // --- Polígonos ------------------------------------------------------------------------------
  const polys = g.type === 'Polygon' ? [{ prefix: [] as number[], rings: g.coordinates }] : g.coordinates.map((rings, p) => ({ prefix: [p], rings }));
  interface RingMeta {
    poly: number;
    r: number;
    part: number[];
    coords: Position[];
    ok: boolean;
    /** Comprobaciones de área y orientación: solo tienen sentido si el anillo no se corta a sí mismo. */
    deferred: Array<() => void>;
  }
  const metas: RingMeta[] = [];
  const allSegs: Seg[] = [];
  polys.forEach(({ prefix, rings }, pi) => {
    rings.forEach((ring, r) => {
      const part = [...prefix, r];
      const meta: RingMeta = { poly: pi, r, part, coords: ring, ok: false, deferred: [] };
      const gid = metas.push(meta) - 1;
      const kind = r === 0 ? 'El contorno' : 'El hueco';
      if (ring.length === 0) {
        push('too-few-vertices', all[0]!, `${kind} no tiene vértices.`, { part });
        return;
      }
      const first = ring[0]!;
      const last = ring[ring.length - 1]!;
      const exact = ring.length > 1 && first[0] === last[0] && first[1] === last[1];
      if (!exact) push('unclosed-ring', last, `${kind} no está cerrado: el último vértice no coincide con el primero.`, { part });
      else if (zDiffers(first, last, cfg.zTolerance)) push('unclosed-ring', last, `${kind} cierra con distinta cota que su vértice inicial.`, { part });
      // Sin cerrar pero con el último vértice casi encima del primero: no contarlo además como repetido
      const nearlyClosed = !exact && ring.length > 1 && planDistance(frame, first, last) <= tol;
      const open = exact || nearlyClosed ? ring.slice(0, -1) : ring;
      const kept = dedupe(open, part, true);
      if (kept.length < 3) {
        push('too-few-vertices', first, `${kind} tiene menos de 3 vértices distintos.`, { part });
        return;
      }
      meta.ok = true;
      const area = localArea(kept.map((k) => k.l));
      meta.deferred.push(() => {
        if (Math.abs(area) < cfg.minArea) push('tiny-geometry', first, `${r === 0 ? 'Polígono' : 'Hueco'} de ${fmt(Math.abs(area), 'm²')} (mínimo ${fmt(cfg.minArea, 'm²')}).`, { part });
        if (area !== 0 && area > 0 !== (r === 0)) {
          push('ring-orientation', first, r === 0 ? 'El contorno exterior va en sentido horario (debe ser antihorario).' : 'El hueco va en sentido antihorario (debe ser horario).', { part });
        }
      });
      spikes(kept, part, true);
      allSegs.push(...segsOf(kept, gid, true));
    });
  });

  const crossed = new Set<string>();
  const selfCut = new Set<number>();
  const pair = (a: number, b: number) => (a < b ? `${a}-${b}` : `${b}-${a}`);
  const seen = new Set<string>();
  sweepPairs(allSegs, tol, (a, b) => {
    if (adjacent(a, b)) return;
    const hit = intersectSegments(a, b, tol);
    if (!hit) return;
    const ma = metas[a.ring]!;
    const mb = metas[b.ring]!;
    if (a.ring === b.ring) {
      selfCut.add(a.ring);
      const key = `s${a.ring}:${hitKey(hit.x, hit.y, tol)}`;
      if (seen.has(key)) return;
      seen.add(key);
      pushHit('ring-self-intersection', fromLocal(frame, hit.x, hit.y), `${ma.r === 0 ? 'El contorno' : 'Un hueco'} se ${hit.kind === 'cross' ? 'cruza' : 'toca'} consigo mismo.`, ma.part);
      return;
    }
    if (hit.kind === 'touch') return; // tocarse en un punto es válido
    crossed.add(pair(a.ring, b.ring));
    const key = `c${pair(a.ring, b.ring)}:${hitKey(hit.x, hit.y, tol)}`;
    if (seen.has(key)) return;
    seen.add(key);
    const msg = ma.poly === mb.poly ? (hit.kind === 'overlap' ? 'Dos anillos del polígono comparten un tramo.' : 'Un hueco se cruza con otro anillo del polígono.') : 'Dos partes del multipolígono se cruzan.';
    pushHit('rings-cross', fromLocal(frame, hit.x, hit.y), msg, ma.part);
  });

  metas.forEach((m, gid) => {
    if (selfCut.has(gid)) m.ok = false; // tampoco se usa para situar huecos y partes
    else m.deferred.forEach((fn) => fn());
  });

  // Situación de huecos y partes (solo con anillos válidos que no se cruzan)
  const gidOf = (poly: number, r: number) => metas.findIndex((m) => m.poly === poly && m.r === r);
  const mostlyInside = (inner: Position[], outer: Position[]) => {
    const pts = inner.slice(0, inner.length > 1 ? -1 : undefined);
    const n = pts.filter((p) => pointInRing(p, outer)).length;
    return n * 2 > pts.length;
  };
  polys.forEach(({ rings }, pi) => {
    const ext = gidOf(pi, 0);
    if (ext < 0 || !metas[ext]!.ok) return;
    for (let r = 1; r < rings.length; r++) {
      const h = gidOf(pi, r);
      const mh = metas[h]!;
      if (!mh.ok || crossed.has(pair(ext, h))) continue;
      if (!mostlyInside(mh.coords, metas[ext]!.coords)) {
        push('hole-outside', mh.coords[0]!, 'El hueco está fuera del contorno exterior.', { part: mh.part });
        continue;
      }
      for (let o = 1; o < rings.length; o++) {
        if (o === r) continue;
        const ho = gidOf(pi, o);
        const mo = metas[ho]!;
        if (!mo.ok || crossed.has(pair(h, ho))) continue;
        if (mostlyInside(mh.coords, mo.coords) && !(o > r && mostlyInside(mo.coords, mh.coords))) {
          push('hole-outside', mh.coords[0]!, 'El hueco está dentro de otro hueco.', { part: mh.part });
          break;
        }
      }
    }
  });
  if (polys.length > 1) {
    const boxes = polys.map((_, pi) => {
      const m = metas[gidOf(pi, 0)];
      return m?.ok ? ringBox(m.coords) : null;
    });
    polys.forEach((_, q) => {
      const bq = boxes[q];
      if (!bq) return;
      for (let p = 0; p < polys.length; p++) {
        const bp = boxes[p];
        if (p === q || !bp || bq[0] < bp[0] || bq[1] < bp[1] || bq[2] > bp[2] || bq[3] > bp[3]) continue;
        const ep = gidOf(p, 0);
        const eq = gidOf(q, 0);
        if (crossed.has(pair(ep, eq))) continue;
        const mq = metas[eq]!;
        if (!mostlyInside(mq.coords, metas[ep]!.coords)) continue;
        // Iguales: avisar solo una vez
        if (q < p && mostlyInside(metas[ep]!.coords, mq.coords)) continue;
        const inHole = polys[p]!.rings.some((_, r) => r > 0 && metas[gidOf(p, r)]?.ok && mostlyInside(mq.coords, metas[gidOf(p, r)]!.coords));
        if (inHole) continue; // isla dentro de un hueco: válido
        push('parts-overlap', mq.coords[0]!, 'Esta parte del multipolígono está dentro de otra.', { part: [q] });
        break;
      }
    });
  }
  return out;
}

function hitKey(x: number, y: number, tol: number): string {
  const s = Math.max(tol, 1e-6) * 2;
  return `${Math.round(x / s)},${Math.round(y / s)}`;
}

function ringBox(c: Position[]): [number, number, number, number] {
  let b: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const p of c) b = [Math.min(b[0], p[0]!), Math.min(b[1], p[1]!), Math.max(b[2], p[0]!), Math.max(b[3], p[1]!)];
  return b;
}

// --- Arreglos ---------------------------------------------------------------------------------

export interface FixContext {
  config: ValidationConfig;
  defaultZ: number;
}

/** Quita una parte: una línea de una multilínea, un hueco, o un polígono de un multipolígono. `null` = no queda nada. */
function removePart(g: Geometry, part: number[]): Geometry | null | undefined {
  switch (g.type) {
    case 'LineString':
      return null;
    case 'MultiLineString': {
      const coords = g.coordinates.filter((_, i) => i !== part[0]);
      return coords.length ? { type: 'MultiLineString', coordinates: coords } : null;
    }
    case 'Polygon':
      if (part[0] === 0) return null;
      return { type: 'Polygon', coordinates: g.coordinates.filter((_, i) => i !== part[0]) };
    case 'MultiPolygon': {
      const [p, r] = part as [number, number];
      if (r === 0 || r === undefined) {
        const coords = g.coordinates.filter((_, i) => i !== p);
        return coords.length ? { type: 'MultiPolygon', coordinates: coords } : null;
      }
      return { type: 'MultiPolygon', coordinates: g.coordinates.map((poly, i) => (i === p ? poly.filter((_, j) => j !== r) : poly)) };
    }
    default:
      return undefined;
  }
}

function ringAt(g: Geometry, part: number[]): Position[] | undefined {
  if (g.type === 'Polygon') return g.coordinates[part[0]!];
  if (g.type === 'MultiPolygon') return g.coordinates[part[0]!]?.[part[1]!];
  return undefined;
}

/**
 * Aplica el arreglo automático de una incidencia sobre una copia de la geometría.
 * Devuelve la geometría nueva, `null` si la entidad debe borrarse, o `undefined` si no se puede.
 */
export function applyFix(geometry: Geometry | null, issue: Pick<GeometryIssue, 'rule' | 'path' | 'part'>, ctx: FixContext): Geometry | null | undefined {
  if (issue.rule === 'empty-geometry' || issue.rule === 'duplicate-feature') return null;
  if (!geometry) return undefined;
  const g = structuredClone(geometry);
  switch (issue.rule) {
    case 'duplicate-vertex':
    case 'spike':
      return issue.path && removeVertex(g, issue.path) ? g : undefined;
    case 'too-few-vertices':
    case 'tiny-geometry':
      return issue.part ? removePart(g, issue.part) : undefined;
    case 'unclosed-ring': {
      const ring = issue.part && ringAt(g, issue.part);
      if (!ring?.length) return undefined;
      const first = ring[0]!;
      const last = ring[ring.length - 1]!;
      const frame: LocalFrame = localFrame(first);
      if (ring.length > 1 && planDistance(frame, first, last) <= ctx.config.xyTolerance) ring[ring.length - 1] = [...first];
      else ring.push([...first]);
      return g;
    }
    case 'ring-orientation': {
      const ring = issue.part && ringAt(g, issue.part);
      if (!ring) return undefined;
      ring.reverse();
      return g;
    }
    case 'missing-z':
      return fillMissingZ(g, ctx.defaultZ);
    default:
      return undefined;
  }
}

/** Orden en que se aplican los arreglos de una misma entidad (unos cambian lo que detectan otros). */
export const FIX_ORDER: RuleId[] = ['unclosed-ring', 'duplicate-vertex', 'spike', 'too-few-vertices', 'tiny-geometry', 'ring-orientation', 'missing-z'];

/** Compara rutas para aplicar arreglos de atrás hacia delante (los índices anteriores no cambian). */
export function comparePathDesc(a: number[] = [], b: number[] = []): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (b[i] ?? -1) - (a[i] ?? -1);
    if (d) return d;
  }
  return 0;
}
