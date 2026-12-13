import type { Geometry } from 'geojson';
import type { EditorFeature, LayerInfo } from '../types.js';
import { localFrame, planDistance, zDiffers } from './planar.js';
import { applyFix, checkGeometry, comparePathDesc, FIX_ORDER, positions, type GeometryIssue } from './rules.js';
import { isRuleEnabled, RULE_INFO, RULES, type ValidationConfig, type ValidationIssue, type ValidationSummary } from './types.js';
import { tr } from '../messages/index.js';
import { bbox } from '../geom/coords.js';
import { checkTopology, featureKey, type TopoFix, type TopologySource } from './topology.js';

/** Lo que el validador necesita del almacén (FeatureStore lo cumple). */
export interface FeatureSource {
  getLayer(layerId: string): LayerInfo | null;
  getFeature(layerId: string, featureId: string): EditorFeature | null;
  getFeatures(layerId: string): readonly Readonly<EditorFeature>[];
}

export interface ValidationTarget {
  layerId: string;
  /** Solo estas entidades (p. ej. la selección). Sin indicar, toda la capa. */
  featureIds?: string[];
}

interface LayerState {
  all: boolean;
  featureIds: Set<string>;
  hasZ: boolean;
  /** Incidencias de geometría por entidad (solo las que tienen alguna). */
  issues: Map<string, ValidationIssue[]>;
  /** Índice de duplicados: clave aproximada por entidad y entidades por clave (en orden). */
  dupKey: Map<string, string>;
  buckets: Map<string, string[]>;
  dup: Map<string, ValidationIssue>;
}

const issueId = (rule: string, layerId: string, featureId: string, key: string) => `${rule}|${layerId}|${featureId}|${key}`;

function toIssue(layerId: string, featureId: string, g: GeometryIssue): ValidationIssue {
  return {
    id: issueId(g.rule, layerId, featureId, g.key),
    rule: g.rule,
    severity: RULE_INFO[g.rule].severity,
    layerId,
    featureId,
    ...(g.path ? { path: g.path } : {}),
    ...(g.part ? { part: g.part } : {}),
    location: g.location,
    message: g.message,
    fixable: g.fixable,
  };
}

/** Incidencias de una entidad (sin la regla de duplicados, que compara entidades entre sí). */
export function checkFeature(layer: LayerInfo, feature: Readonly<EditorFeature>, config: ValidationConfig): ValidationIssue[] {
  return checkGeometry(feature.geometry, { config, hasZ: layer.source.hasZ }).map((g) => toIssue(layer.id, feature.id, g));
}

/** Firma aproximada de una geometría para encontrar candidatas a duplicada sin comparar todas con todas. */
function dupKeyOf(g: Geometry | null): string | null {
  if (!g || g.type === 'GeometryCollection') return null;
  const pos = positions(g);
  const first = pos[0];
  if (!first || !Number.isFinite(first[0]) || !Number.isFinite(first[1])) return null;
  const shape =
    g.type === 'Polygon' || g.type === 'MultiLineString'
      ? g.coordinates.map((r) => r.length).join(',')
      : g.type === 'MultiPolygon'
        ? g.coordinates.map((p) => p.map((r) => r.length).join(',')).join(';')
        : String(pos.length);
  return `${g.type}|${shape}|${first[0]!.toFixed(5)},${first[1]!.toFixed(5)}`;
}

/** Misma geometría dentro de las tolerancias XY y Z (misma estructura y vértices en el mismo orden). */
export function sameGeometry(a: Geometry | null, b: Geometry | null, config: ValidationConfig): boolean {
  if (!a || !b || a.type !== b.type || dupKeyOf(a) === null) return false;
  const pa = positions(a);
  const pb = positions(b);
  if (pa.length !== pb.length) return false;
  const frame = localFrame(pa[0]!);
  for (let i = 0; i < pa.length; i++) {
    if (planDistance(frame, pa[i]!, pb[i]!) > config.xyTolerance) return false;
    if ((pa[i]!.length > 2) !== (pb[i]!.length > 2) || zDiffers(pa[i]!, pb[i]!, config.zTolerance)) return false;
  }
  return true;
}

/**
 * Resultado de la validación, que se mantiene al día al editar: tras validar, cada cambio vuelve
 * a comprobar solo las entidades afectadas.
 */
export class Validator {
  private layers = new Map<string, LayerState>();
  /** Incidencias que el usuario ha dado por buenas (por id). */
  readonly ignored = new Set<string>();
  /** Capas que forman nodo e índice espacial, para las reglas entre entidades (cruces sin nodo, extremos sueltos). */
  topology: TopologySource | null = null;
  /** Incidencias de topología por entidad (`featureKey`), con sus arreglos por id de incidencia. */
  private topo = new Map<string, ValidationIssue[]>();
  private topoFix = new Map<string, TopoFix>();
  /** Dependencias: entidad vecina → entidades validadas que la consultaron (y al revés). */
  private deps = new Map<string, Set<string>>();
  private depsOf = new Map<string, Set<string>>();

  constructor(public config: ValidationConfig) {}

  get ran(): boolean {
    return this.layers.size > 0;
  }

  validatedLayerIds(): string[] {
    return [...this.layers.keys()];
  }

  /** Lo que se validó la última vez (para repetirlo, p. ej. al cambiar la configuración). */
  targets(): ValidationTarget[] {
    return [...this.layers].map(([layerId, st]) => (st.all ? { layerId } : { layerId, featureIds: [...st.featureIds] }));
  }

  has(layerId: string): boolean {
    return this.layers.has(layerId);
  }

  /** La capa está validada entera (no solo una selección). */
  isFullyValidated(layerId: string): boolean {
    return !!this.layers.get(layerId)?.all;
  }

  /** La capa validada ha cambiado de dimensión (2D/3D) y hay que volver a comprobarla. */
  needsRefresh(layer: LayerInfo): boolean {
    const st = this.layers.get(layer.id);
    return !!st && st.hasZ !== layer.source.hasZ;
  }

  /** Valida desde cero (sustituye la validación anterior). `pause` permite ceder el control cada cierto número de entidades. */
  async run(src: FeatureSource, targets: ValidationTarget[], pause?: () => Promise<void>, chunk = 400): Promise<void> {
    this.layers.clear();
    this.clearTopology();
    let n = 0;
    for (const t of targets) {
      const layer = src.getLayer(t.layerId);
      if (!layer) continue;
      const st: LayerState = {
        all: !t.featureIds,
        featureIds: new Set(t.featureIds ?? []),
        hasZ: layer.source.hasZ,
        issues: new Map(),
        dupKey: new Map(),
        buckets: new Map(),
        dup: new Map(),
      };
      this.layers.set(layer.id, st);
      for (const f of src.getFeatures(layer.id)) {
        this.indexDup(st, f);
        if (st.all || st.featureIds.has(f.id)) {
          const issues = checkFeature(layer, f, this.config);
          if (issues.length) st.issues.set(f.id, issues);
          if (pause && ++n % chunk === 0) await pause();
        }
      }
      for (const ids of st.buckets.values()) this.recomputeBucket(src, layer.id, st, ids);
    }
    if (!this.topology) return;
    for (const layerId of this.layers.keys()) {
      for (const f of src.getFeatures(layerId)) {
        if (!this.isTarget(layerId, f.id)) continue;
        this.checkTopo(src, layerId, f.id);
        if (pause && ++n % chunk === 0) await pause();
      }
    }
  }

  /**
   * Vuelve a comprobar entidades cambiadas (y, para las reglas de topología, las validadas que las
   * tocan). Devuelve `true` si ha cambiado algo de la validación.
   */
  update(src: FeatureSource, layerId: string, featureIds: string[]): boolean {
    const geometry = this.updateGeometry(src, layerId, featureIds);
    const topology = this.updateTopology(src, layerId, featureIds);
    return geometry || topology;
  }

  private updateGeometry(src: FeatureSource, layerId: string, featureIds: string[]): boolean {
    const st = this.layers.get(layerId);
    const layer = src.getLayer(layerId);
    if (!st || !layer) return false;
    if (layer.source.hasZ !== st.hasZ) {
      this.refreshLayer(src, layerId);
      return true;
    }
    const touched = new Set<string>();
    for (const id of featureIds) {
      const old = st.dupKey.get(id);
      if (old !== undefined) {
        const b = st.buckets.get(old);
        if (b) {
          const i = b.indexOf(id);
          if (i >= 0) b.splice(i, 1);
          if (!b.length) st.buckets.delete(old);
          else touched.add(old);
        }
        st.dupKey.delete(id);
      }
      st.dup.delete(id);
      const f = src.getFeature(layerId, id);
      if (!f || f.status === 'deleted') {
        st.issues.delete(id);
        continue;
      }
      if (st.all || st.featureIds.has(id)) {
        const issues = checkFeature(layer, f, this.config);
        if (issues.length) st.issues.set(id, issues);
        else st.issues.delete(id);
      }
      const k = this.indexDup(st, f);
      if (k) touched.add(k);
    }
    for (const k of touched) {
      const ids = st.buckets.get(k);
      if (ids) this.recomputeBucket(src, layerId, st, ids);
    }
    return true;
  }

  /** Vuelve a validar toda una capa ya validada (p. ej. si pasa a ser 3D). */
  refreshLayer(src: FeatureSource, layerId: string): void {
    const st = this.layers.get(layerId);
    const layer = src.getLayer(layerId);
    if (!st || !layer) return;
    st.hasZ = layer.source.hasZ;
    st.issues.clear();
    st.dupKey.clear();
    st.buckets.clear();
    st.dup.clear();
    for (const f of src.getFeatures(layerId)) {
      this.indexDup(st, f);
      if (st.all || st.featureIds.has(f.id)) {
        const issues = checkFeature(layer, f, this.config);
        if (issues.length) st.issues.set(f.id, issues);
      }
    }
    for (const ids of st.buckets.values()) this.recomputeBucket(src, layerId, st, ids);
    for (const f of src.getFeatures(layerId)) if (this.isTarget(layerId, f.id) || this.topo.has(featureKey(layerId, f.id))) this.checkTopo(src, layerId, f.id);
  }

  /** Vuelve a calcular las incidencias de topología de todo lo validado (p. ej. al cambiar las reglas de topología o quitar una capa). */
  refreshTopology(src: FeatureSource): void {
    this.clearTopology();
    for (const layerId of this.layers.keys()) for (const f of src.getFeatures(layerId)) if (this.isTarget(layerId, f.id)) this.checkTopo(src, layerId, f.id);
  }

  removeLayer(layerId: string): boolean {
    const prefix = featureKey(layerId, '');
    for (const k of [...this.topo.keys(), ...this.depsOf.keys()]) if (k.startsWith(prefix)) this.dropTopo(k);
    return this.layers.delete(layerId);
  }

  clear(): void {
    this.layers.clear();
    this.clearTopology();
  }

  /** Arreglo de una incidencia de topología (`undefined` si no lo es). */
  topologyFix(id: string): TopoFix | undefined {
    return this.topoFix.get(id);
  }

  private isTarget(layerId: string, featureId: string): boolean {
    const st = this.layers.get(layerId);
    return !!st && (st.all || st.featureIds.has(featureId));
  }

  private clearTopology(): void {
    this.topo.clear();
    this.topoFix.clear();
    this.deps.clear();
    this.depsOf.clear();
  }

  /** Olvida las incidencias y dependencias de topología de una entidad. */
  private dropTopo(k: string): void {
    for (const i of this.topo.get(k) ?? []) this.topoFix.delete(i.id);
    this.topo.delete(k);
    for (const n of this.depsOf.get(k) ?? []) {
      const s = this.deps.get(n);
      s?.delete(k);
      if (s && !s.size) this.deps.delete(n);
    }
    this.depsOf.delete(k);
  }

  /** Comprueba los cruces sin nodo y los extremos sueltos de una entidad validada. */
  private checkTopo(src: FeatureSource, layerId: string, featureId: string): void {
    const k = featureKey(layerId, featureId);
    this.dropTopo(k);
    const f = src.getFeature(layerId, featureId);
    const missingNode = isRuleEnabled(this.config, 'missing-node');
    const dangle = isRuleEnabled(this.config, 'dangle');
    const pointOffLine = isRuleEnabled(this.config, 'point-off-line');
    const zMismatch = isRuleEnabled(this.config, 'z-mismatch');
    const polygonOverlap = isRuleEnabled(this.config, 'polygon-overlap');
    const polygonGap = isRuleEnabled(this.config, 'polygon-gap');
    if (!this.topology || !f || f.status === 'deleted' || !this.isTarget(layerId, featureId) || (!missingNode && !dangle && !pointOffLine && !zMismatch && !polygonOverlap && !polygonGap)) return;
    const r = checkTopology(layerId, featureId, f.geometry, this.topology, {
      dangleDistance: this.config.dangleDistance,
      zTolerance: this.config.zTolerance,
      maxGapWidth: this.config.maxGapWidth,
      missingNode,
      dangle,
      pointOffLine,
      zMismatch,
      polygonOverlap,
      polygonGap,
    });
    this.depsOf.set(k, r.neighbors);
    for (const n of r.neighbors) {
      const s = this.deps.get(n) ?? new Set<string>();
      s.add(k);
      this.deps.set(n, s);
    }
    if (!r.findings.length) return;
    const issues = r.findings.map((g): ValidationIssue => {
      const id = issueId(g.rule, layerId, featureId, g.key);
      this.topoFix.set(id, g.fix);
      return {
        id,
        rule: g.rule,
        severity: RULE_INFO[g.rule].severity,
        layerId,
        featureId,
        ...(g.path ? { path: g.path } : {}),
        ...(g.part ? { part: g.part } : {}),
        location: g.location,
        ...(g.area ? { area: g.area } : {}),
        message: g.message,
        fixable: true,
      };
    });
    this.topo.set(k, issues);
  }

  /** Tras cambiar entidades: vuelve a comprobar la topología de ellas y de las validadas que las tocan (antes o ahora). */
  private updateTopology(src: FeatureSource, layerId: string, featureIds: string[]): boolean {
    const topology = this.topology;
    if (!topology || !this.ran) return false;
    const affected = new Map<string, [string, string]>();
    const validated = topology.connectedLayers(layerId).filter((id) => this.layers.has(id));
    const margin = this.config.dangleDistance + topology.nodeTolerance();
    for (const id of featureIds) {
      const k = featureKey(layerId, id);
      if (this.isTarget(layerId, id) || this.topo.has(k) || this.depsOf.has(k)) affected.set(k, [layerId, id]);
      for (const d of this.deps.get(k) ?? []) {
        const [l, f] = d.split('\u0000') as [string, string];
        affected.set(d, [l, f]);
      }
      const b = validated.length ? bbox(src.getFeature(layerId, id)?.geometry ?? null) : null;
      if (!b) continue;
      const dLat = margin / 111_320;
      const dLon = dLat / Math.max(0.01, Math.cos((((b[1] + b[3]) / 2) * Math.PI) / 180));
      const box = { minX: b[0] - dLon, minY: b[1] - dLat, maxX: b[2] + dLon, maxY: b[3] + dLat };
      for (const s of [...topology.segmentsIn(validated, box), ...topology.pointsIn(validated, box)]) {
        if (this.isTarget(s.layerId, s.featureId)) affected.set(featureKey(s.layerId, s.featureId), [s.layerId, s.featureId]);
      }
    }
    for (const [l, f] of affected.values()) this.checkTopo(src, l, f);
    return affected.size > 0;
  }

  /** Todas las incidencias, en el orden de las capas validadas y de las reglas. */
  list(opts: { includeIgnored?: boolean } = {}): ValidationIssue[] {
    const order = new Map(RULES.map((r, i) => [r.id, i]));
    const out: ValidationIssue[] = [];
    for (const st of this.layers.values()) {
      for (const issues of st.issues.values()) out.push(...issues);
      out.push(...st.dup.values());
    }
    for (const issues of this.topo.values()) out.push(...issues);
    const marked = out.map((i) => (this.ignored.has(i.id) ? { ...i, ignored: true } : i)).filter((i) => opts.includeIgnored || !i.ignored);
    // Orden estable: por regla (errores primero) conservando el orden de las entidades
    return marked.map((i, n) => ({ i, n })).sort((a, b) => order.get(a.i.rule)! - order.get(b.i.rule)! || a.n - b.n).map((x) => x.i);
  }

  get(id: string): ValidationIssue | null {
    const [, layerId, featureId] = id.split('|');
    const st = layerId ? this.layers.get(layerId) : undefined;
    if (!st || !featureId) return null;
    const found = st.issues.get(featureId)?.find((i) => i.id === id) ?? (st.dup.get(featureId)?.id === id ? st.dup.get(featureId)! : null) ?? this.topo.get(featureKey(layerId!, featureId))?.find((i) => i.id === id) ?? null;
    return found ? (this.ignored.has(id) ? { ...found, ignored: true } : found) : null;
  }

  /** Incidencias de una entidad (sin las ignoradas). */
  featureIssues(layerId: string, featureId: string): ValidationIssue[] {
    const st = this.layers.get(layerId);
    if (!st) return [];
    const all = [...(st.issues.get(featureId) ?? []), ...(st.dup.has(featureId) ? [st.dup.get(featureId)!] : []), ...(this.topo.get(featureKey(layerId, featureId)) ?? [])];
    return all.filter((i) => !this.ignored.has(i.id));
  }

  summary(): ValidationSummary {
    const all = this.list({ includeIgnored: true });
    const active = all.filter((i) => !i.ignored);
    return {
      ran: this.ran,
      errors: active.filter((i) => i.severity === 'error').length,
      warnings: active.filter((i) => i.severity === 'warning').length,
      ignored: all.length - active.length,
      fixable: active.filter((i) => i.fixable).length,
      layerIds: this.validatedLayerIds(),
    };
  }

  /**
   * Calcula la geometría corregida de una entidad aplicando los arreglos de las incidencias
   * indicadas (por id). Devuelve `undefined` si no cambia nada y `null` si hay que borrarla.
   */
  fixedGeometry(layer: LayerInfo, feature: Readonly<EditorFeature>, ids: Set<string>): Geometry | null | undefined {
    const ctx = { config: this.config, defaultZ: layer.defaultZ };
    if ([...ids].some((id) => id.startsWith('empty-geometry|') || id.startsWith('duplicate-feature|'))) return null;
    let g: Geometry | null = feature.geometry;
    let changed = false;
    for (const rule of FIX_ORDER) {
      if (![...ids].some((id) => id.startsWith(rule + '|'))) continue;
      const current = checkGeometry(g, { config: this.config, hasZ: layer.source.hasZ })
        .filter((i) => i.rule === rule && ids.has(issueId(i.rule, layer.id, feature.id, i.key)))
        .sort((a, b) => comparePathDesc(a.path ?? a.part, b.path ?? b.part));
      for (const issue of current) {
        const next = applyFix(g, issue, ctx);
        if (next === undefined) continue;
        if (next === null) return null;
        g = next;
        changed = true;
      }
    }
    return changed ? g : undefined;
  }

  private indexDup(st: LayerState, f: Readonly<EditorFeature>): string | null {
    if (f.status === 'deleted' || !isRuleEnabled(this.config, 'duplicate-feature')) return null;
    const k = dupKeyOf(f.geometry);
    if (!k) return null;
    st.dupKey.set(f.id, k);
    const b = st.buckets.get(k);
    if (b) b.push(f.id);
    else st.buckets.set(k, [f.id]);
    return k;
  }

  /** Marca como duplicada cada entidad igual a otra anterior del mismo grupo. */
  private recomputeBucket(src: FeatureSource, layerId: string, st: LayerState, ids: string[]): void {
    for (const id of ids) st.dup.delete(id);
    if (ids.length < 2) return;
    const feats = ids.map((id) => src.getFeature(layerId, id));
    for (let j = 1; j < feats.length; j++) {
      const fj = feats[j];
      if (!fj || !(st.all || st.featureIds.has(fj.id))) continue;
      for (let i = 0; i < j; i++) {
        const fi = feats[i];
        if (fi && sameGeometry(fi.geometry, fj.geometry, this.config)) {
          const first = positions(fj.geometry!)[0]!;
          st.dup.set(fj.id, {
            id: issueId('duplicate-feature', layerId, fj.id, 'dup'),
            rule: 'duplicate-feature',
            severity: RULE_INFO['duplicate-feature'].severity,
            layerId,
            featureId: fj.id,
            location: [first[0]!, first[1]!],
            message: tr('core.issue.duplicateFeature'),
            fixable: true,
          });
          break;
        }
      }
    }
  }
}
