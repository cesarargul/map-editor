/**
 * Proceso «Subir a cota» (`setzfromsurface`): reúne los elementos de destino (la selección o unas
 * capas), construye la superficie (MDT, o triangulación de la cartografía de referencia con el MDT
 * de respaldo) y cambia la Z de sus vértices, en la propia capa (un solo paso de deshacer) o en una
 * copia 3D.
 */
import type { Geometry } from 'geojson';
import type { EditorFeature, FeatureRef, FieldDef, LayerInfo } from '../types.js';
import type { EditOps } from '../edit/ops.js';
import type { ProcessContext, ProcessLayer } from '../processing/core.js';
import { frameFor } from '../processing/core.js';
import { tr, type CoreKey } from '../messages/index.js';
import { compileWhere, WhereError } from '../expr/where.js';
import { chainSources, type ElevationSource, type MdtSource } from './sources.js';
import { Tin, type TinInput } from './tin.js';
import { drapeGeometries } from './drape.js';
import { normalizeTerrainRow, type TerrainConfig, type TerrainFallback, type TerrainRow } from './configs.js';

/** Lo que el proceso necesita del editor. */
export interface DrapeHost {
  getLayers(): LayerInfo[];
  getFeatures(layerId: string): readonly Readonly<EditorFeature>[];
  getSelection(): FeatureRef[];
  terrainConfig(name: string): TerrainConfig | undefined;
  mdt(kind: MdtSource): ElevationSource;
  applyEdit(ops: EditOps): FeatureRef[];
  addLayer(input: { name: string; hasZ: true; crs: string; crsWkt?: string; fields: FieldDef[]; features: Array<{ geometry: Geometry; properties: Record<string, unknown> }> }): LayerInfo;
  message(level: 'info' | 'warning', text: string): void;
}

export type DrapeSurface = 'config' | 'rows' | MdtSource;

export interface DrapeParams {
  target: 'selection' | 'layers';
  /** Capas de destino (con `target: 'layers'`). */
  layers?: ProcessLayer[] | null;
  surface: DrapeSurface;
  config?: string | null;
  rows?: TerrainRow[] | null;
  maxEdge?: number;
  fallback?: TerrainFallback;
  offset?: number;
  onlyMissing?: boolean;
  /** Añadir vértices en los tramos para seguir el terreno. */
  follow?: boolean;
  output: 'edit' | 'copy';
  triangles?: boolean;
  /** Nombre de la capa copia (si es una sola). */
  name?: string;
}

export interface DrapeRunResult {
  kind: 'drape';
  /** Elementos con algún vértice cambiado. */
  features: number;
  /** Vértices cambiados. */
  vertices: number;
  /** Vértices sin altura en la superficie (se quedan como estaban). */
  missing: number;
  /** Vértices añadidos para seguir el terreno. */
  added: number;
  /** Capas creadas (copias 3D y triangulación). */
  layers: LayerInfo[];
}

/** Busca una capa por id o por nombre (sin distinguir mayúsculas). */
export function findLayerByName(layers: LayerInfo[], ref: string): LayerInfo | undefined {
  const r = ref.trim().toLowerCase();
  return layers.find((l) => l.id === ref) ?? layers.find((l) => l.name.trim().toLowerCase() === r);
}

/** Elementos de una capa que cumplen una condición (lanza `WhereError`). */
export function matchWhere(host: Pick<DrapeHost, 'getFeatures'>, layer: LayerInfo, where: string | undefined): Readonly<EditorFeature>[] {
  const test = compileWhere(where ?? '', layer.fields.map((f) => f.name));
  return host.getFeatures(layer.id).filter((f) => f.geometry && test(f.properties));
}

export async function runDrape(host: DrapeHost, p: DrapeParams, ctx: ProcessContext = {}): Promise<DrapeRunResult | null> {
  const fail = (key: CoreKey, params?: Record<string, string | number>) => {
    host.message('warning', tr(key, params));
    return null;
  };
  const all = host.getLayers();
  const byId = new Map(all.map((l) => [l.id, l]));

  // Destino: elementos por capa
  const targets = new Map<string, Set<string>>();
  if (p.target === 'selection') {
    for (const r of host.getSelection()) {
      let s = targets.get(r.layerId);
      if (!s) targets.set(r.layerId, (s = new Set()));
      s.add(r.featureId);
    }
    if (!targets.size) return fail('core.drape.noSelection');
  } else {
    for (const pl of p.layers ?? []) if (pl.id) targets.set(pl.id, new Set(pl.features.map((f) => f.id!).filter(Boolean)));
    if (![...targets.values()].some((s) => s.size)) return fail('core.drape.noTargets');
  }
  const targetLayers = [...targets.keys()].map((id) => byId.get(id)).filter((l): l is LayerInfo => !!l);
  if (p.output === 'edit') {
    const locked = targetLayers.find((l) => !l.editable || !l.visible);
    if (locked) return fail('core.layer.lockedOrHidden', { layer: locked.name });
    const flat = targetLayers.find((l) => !l.source.hasZ);
    if (flat) return fail('core.drape.not3d', { layer: flat.name });
  }
  const isTarget = (layerId: string, featureId: string) => !!targets.get(layerId)?.has(featureId);

  // Superficie
  let source: ElevationSource;
  let tin: Tin | null = null;
  let tinName = '';
  if (p.surface === 'config' || p.surface === 'rows') {
    let rows: TerrainRow[];
    let maxEdge: number;
    let fallback: TerrainFallback;
    if (p.surface === 'config') {
      const cfg = p.config ? host.terrainConfig(p.config) : undefined;
      if (!cfg) return fail('core.drape.noConfig', { name: p.config ?? '' });
      ({ rows, maxEdge, fallback } = cfg);
      tinName = cfg.name;
    } else {
      rows = (p.rows ?? []).map(normalizeTerrainRow).filter((r): r is TerrainRow => !!r);
      maxEdge = p.maxEdge ?? 0;
      fallback = p.fallback ?? 'none';
    }
    const inputs: TinInput[] = [];
    const missingLayers: string[] = [];
    const flatLayers: string[] = [];
    for (const row of rows) {
      const layer = findLayerByName(all, row.layer);
      if (!layer) {
        missingLayers.push(row.layer);
        continue;
      }
      if (!layer.source.hasZ) {
        flatLayers.push(layer.name);
        continue;
      }
      let feats: Readonly<EditorFeature>[];
      try {
        feats = matchWhere(host, layer, row.where);
      } catch (err) {
        if (err instanceof WhereError) return fail('core.drape.badWhere', { layer: layer.name, error: err.message });
        throw err;
      }
      for (const f of feats) if (!isTarget(layer.id, f.id)) inputs.push({ geometry: f.geometry!, breaklines: row.breaklines !== false });
    }
    if (missingLayers.length) host.message('warning', tr('core.drape.missingLayers', { layers: missingLayers.join(', ') }));
    if (flatLayers.length) host.message('warning', tr('core.drape.flatLayers', { layers: flatLayers.join(', ') }));
    tin = new Tin(inputs, frameFor(inputs.map((i) => i.geometry)), { maxEdge });
    if (!tin.stats.triangles && fallback === 'none') return fail('core.drape.noTerrain');
    if (tin.stats.skippedBreaklines) host.message('warning', tr('core.drape.skippedBreaklines', { count: tin.stats.skippedBreaklines }));
    source = fallback === 'none' ? tin : chainSources(tin, host.mdt(fallback));
  } else source = host.mdt(p.surface);

  // Cambiar la Z
  const items: Array<{ layer: LayerInfo; feature: Readonly<EditorFeature> }> = [];
  for (const layer of targetLayers) {
    const ids = targets.get(layer.id)!;
    for (const f of host.getFeatures(layer.id)) if (f.geometry && ids.has(f.id)) items.push({ layer, feature: f });
  }
  if (!items.length) return fail('core.drape.noTargets');
  let res;
  try {
    res = await drapeGeometries(
      items.map(({ layer, feature }) => ({ geometry: feature.geometry!, ...(layer.defaultZ !== undefined ? { defaultZ: layer.defaultZ } : {}) })),
      source,
      { offset: p.offset ?? 0, onlyMissing: !!p.onlyMissing, follow: !!p.follow, ...(ctx.signal ? { signal: ctx.signal } : {}), ...(ctx.onProgress ? { onProgress: ctx.onProgress } : {}) },
    );
  } catch (err) {
    if ((err as Error)?.name === 'AbortError' || ctx.signal?.aborted) {
      host.message('info', tr('core.process.cancelled'));
      return null;
    }
    throw err;
  }
  const changedCount = res.geometries.filter(Boolean).length;
  const created: LayerInfo[] = [];
  if (p.output === 'edit') {
    const update = items.flatMap(({ layer, feature }, i) => (res.geometries[i] ? [{ layerId: layer.id, featureId: feature.id, geometry: res.geometries[i]! }] : []));
    if (update.length) host.applyEdit({ label: tr('core.undo.drape'), update, select: 'keep' });
  } else {
    for (const layer of targetLayers) {
      const feats = items.map((it, i) => ({ ...it, g: res.geometries[i] ?? it.feature.geometry! })).filter((it) => it.layer.id === layer.id);
      if (!feats.length) continue;
      created.push(
        host.addLayer({
          name: targetLayers.length === 1 && p.name?.trim() ? p.name.trim() : tr('core.drape.copyName', { layer: layer.name }),
          hasZ: true,
          crs: layer.source.crs,
          ...(layer.source.crsWkt ? { crsWkt: layer.source.crsWkt } : {}),
          fields: layer.fields.map((f) => ({ ...f })),
          features: feats.map((it) => ({ geometry: it.g, properties: { ...it.feature.properties } })),
        }),
      );
    }
  }
  if (p.triangles && tin?.stats.triangles) {
    created.push(
      host.addLayer({
        name: tinName ? tr('core.drape.tinNamed', { name: tinName }) : tr('core.drape.tin'),
        hasZ: true,
        crs: 'EPSG:4326',
        fields: [],
        features: tin.triangles().map((geometry) => ({ geometry, properties: {} })),
      }),
    );
  }
  ctx.onProgress?.(1);
  const text = tr(res.missing ? 'core.drape.donePartial' : 'core.drape.done', { count: changedCount, vertices: res.changed, missing: res.missing });
  host.message(changedCount ? 'info' : 'warning', res.added ? `${text} ${tr('core.drape.added', { count: res.added })}` : text);
  return { kind: 'drape', features: changedCount, vertices: res.changed, missing: res.missing, added: res.added, layers: created };
}
