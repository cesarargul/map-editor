import type { Geometry } from 'geojson';
import type { MapEditor, ProcessParamValue, ProcessRunResult } from '../editor.js';
import type { ServiceCatalog } from '../catalog.js';
import type { EditOps } from '../edit/ops.js';
import { bbox, getVertices } from '../geom/coords.js';
import { areaM2, lengthOf } from '../geom/measure.js';
import { tr } from '../messages/index.js';
import { ALGORITHMS, algorithmDescription, algorithmTitle, getAlgorithm, paramLabel, PROCESS_GROUPS, type ParamDef } from '../processing/algorithms.js';
import type { ProcessContext } from '../processing/core.js';
import type { FeatureStore } from '../store/store.js';
import { coerceValue, computeFieldValue, normalizeText, type FieldCalcSource } from '../table.js';
import type { EditorFeature, FeatureRef, FieldDef, FieldType, GeometryKind, LayerInfo } from '../types.js';
import type { JsonSchema, ToolImage, ToolSpec } from './types.js';

/**
 * Piezas comunes de las herramientas del asistente: lo que necesitan del editor, los tipos, los
 * errores, la búsqueda de capas y entidades y los esquemas que comparten.
 */

/** Lo que las herramientas necesitan del editor (`assistantHost(editor)`; en las pruebas, uno falso). */
export interface AssistantHost {
  readonly store: FeatureStore;
  getLayers(): LayerInfo[];
  getLayer(id: string): LayerInfo | null;
  getActiveLayerId(): string | null;
  setActiveLayer(id: string | null): void;
  getSelection(): FeatureRef[];
  setSelection(refs: FeatureRef[]): void;
  createLayer(name: string, kind: GeometryKind, opts?: { hasZ?: boolean; fields?: FieldDef[] }): LayerInfo;
  removeLayer(id: string): void;
  setLayerVisible(id: string, visible: boolean): void;
  /** Grupos de capas (en el orden del panel) con sus capas. */
  getLayerGroups(): Array<{ id: string; name: string; layers: string[] }>;
  setLayerGroupVisible(groupId: string, visible: boolean): void;
  /** Capas de imagen (WMS/WMTS). */
  getRasterLayers(): Array<{ id: string; title: string; kind: string; visible: boolean; opacity: number }>;
  setRasterVisible(id: string, visible: boolean): void;
  setLayerFields(layerId: string, fields: FieldDef[]): void;
  applyEdit(ops: EditOps): FeatureRef[];
  runProcess(id: string, values: Record<string, ProcessParamValue>, ctx?: ProcessContext & { name?: string }): Promise<ProcessRunResult | null>;
  selectConnected(): Promise<FeatureRef[]>;
  undo(): void;
  redo(): void;
  canUndo(): boolean;
  canRedo(): boolean;
  onMessage(fn: (m: { level: string; text: string }) => void): () => void;
  getViewExtent(): [number, number, number, number] | null;
  getScale(): number | null;
  zoomTo(extent: [number, number, number, number]): void;
  /**
   * El editor completo, para las herramientas de estilo, validación, servicios, exportar, geometría…
   * Sin él (editores de prueba), esas herramientas responden que no están disponibles.
   */
  editor?: AssistantEditor;
  /** Catálogo de servicios WMS/WMTS (lo carga la interfaz, que conoce su URL). */
  catalog?: () => Promise<ServiceCatalog>;
}

/** Operaciones del editor que usan las herramientas de estilo, validación, servicios, exportar y geometría. */
export type AssistantEditor = Pick<
  MapEditor,
  | 'updateLayer'
  | 'setLayerThematic'
  | 'setLayerLabel'
  | 'setLayerScaleRange'
  | 'moveLayer'
  | 'createLayerGroup'
  | 'renameLayerGroup'
  | 'ungroupLayers'
  | 'removeLayerGroup'
  | 'setLayerGroup'
  | 'moveLayerGroup'
  | 'zoomToLayerGroup'
  | 'validate'
  | 'getValidationSummary'
  | 'getIssues'
  | 'getIssue'
  | 'fixIssues'
  | 'getIssueFixOptions'
  | 'applyIssueFixOption'
  | 'setIssueIgnored'
  | 'focusIssue'
  | 'clearValidation'
  | 'getValidationConfig'
  | 'setValidationConfig'
  | 'issueReport'
  | 'getTopologyConfig'
  | 'setTopologyConfig'
  | 'getSnapConfig'
  | 'setSnapConfig'
  | 'getEditState'
  | 'setNodeCrossings'
  | 'connectWms'
  | 'connectWmts'
  | 'addWmsLayer'
  | 'addWmtsLayer'
  | 'getRasterLayers'
  | 'getDems'
  | 'updateRasterLayer'
  | 'removeRasterLayer'
  | 'moveRasterLayer'
  | 'zoomToRasterLayer'
  | 'connectOgcFeatures'
  | 'loadOgcCollection'
  | 'identify'
  | 'catastroAt'
  | 'loadCatastroParcel'
  | 'basemaps'
  | 'getBasemap'
  | 'setBasemap'
  | 'searchPlaces'
  | 'showSearchResult'
  | 'addSearchResultAsPoint'
  | 'zoomToScale'
  | 'setScaleLock'
  | 'getScaleLock'
  | 'exportLayer'
  | 'exportLayerGroup'
  | 'canSaveToSource'
  | 'saveToSource'
  | 'offsetSelection'
  | 'bufferSelection'
  | 'orthogonalizeSelection'
  | 'moveSelectionBy'
  | 'pointsAlongSelection'
  | 'simplifySelection'
  | 'centerlineSelection'
  | 'getCommands'
  | 'runCommand'
  | 'copySelection'
  | 'getPastePlan'
  | 'paste'
  | 'setTool'
  | 'getToolUnavailableReason'
  | 'startGps'
  | 'centerOnGps'
  | 'getGpsState'
  | 'pickPoint'
  | 'captureView'
  | 'snapToVertices'
  | 'segmentAt'
  | 'getTerrainConfigs'
  | 'getTerrainConfig'
  | 'saveTerrainConfig'
  | 'deleteTerrainConfig'
  | 'countWhere'
>;

export interface ToolContext {
  host: AssistantHost;
  signal?: AbortSignal;
  /** Ediciones de más entidades que esto piden confirmación. */
  confirmAbove: number;
  /** Avance de una herramienta larga (procesos), de 0 a 1. */
  onProgress?: (fraction: number) => void;
  /** Modelo que conversa (algunas herramientas se adaptan a él: escala de las posiciones en las imágenes). */
  model?: string;
}

/** Fichero que la herramienta deja preparado: el chat muestra un botón para descargarlo. */
export interface ToolDownload {
  data: Uint8Array | string;
  fileName: string;
  mimeType: string;
}

/** Resultado de una herramienta: datos para el modelo y un resumen para el chat. */
export interface ToolOutcome {
  data: unknown;
  summary: string;
  download?: ToolDownload;
  /** Imagen para el modelo (captura del mapa); el chat muestra una miniatura. */
  image?: ToolImage;
}

export interface AssistantTool {
  spec: ToolSpec;
  /** Necesita un modelo que vea imágenes (no se ofrece a los que no). */
  vision?: boolean;
  /** Texto de la confirmación que se pide al usuario antes de ejecutarla, o `null` si no hace falta. */
  confirm?(args: Record<string, unknown>, ctx: ToolContext): string | null;
  run(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> | ToolOutcome;
}

/** Error que se devuelve al modelo (para que corrija la llamada o lo explique). */
export class ToolError extends Error {
  override name = 'ToolError';
}

// --- Utilidades ------------------------------------------------------------------------------------

export const MAX_FEATURES = 50;
export const MAX_REPORT_ROWS = 100;

export const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : undefined);
export const bool = (v: unknown): boolean => v === true || v === 'true';
export const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

/** Capa por id o por nombre (sin distinguir mayúsculas ni acentos). */
export function resolveLayer(host: AssistantHost, ref: unknown): LayerInfo {
  const s = str(ref)?.trim();
  if (!s) throw new ToolError('Missing "layer".');
  const layers = host.getLayers();
  const found = layers.find((l) => l.id === s) ?? layers.find((l) => l.name === s) ?? layers.find((l) => normalizeText(l.name) === normalizeText(s));
  if (!found) {
    // Con muchas capas, la lista no cabe: se remite a get_map_state
    const list = layers.length <= 30 ? layers.map((l) => `"${l.name}" (id ${l.id})`).join(', ') || 'none' : `${layers.length} layers, see get_map_state`;
    throw new ToolError(`Layer not found: "${s}". Available layers: ${list}.`);
  }
  return found;
}

/** Capa vectorial, grupo o capa de imagen por id o nombre (en ese orden de preferencia). */
export function resolveAnyLayer(host: AssistantHost, ref: unknown): { kind: 'layer' | 'group' | 'image'; id: string; name: string } {
  const s = str(ref)?.trim();
  if (!s) throw new ToolError('Missing "layer".');
  const layers = host.getLayers().map((l) => ({ kind: 'layer' as const, id: l.id, name: l.name }));
  const groups = host.getLayerGroups().map((g) => ({ kind: 'group' as const, id: g.id, name: g.name }));
  const images = host.getRasterLayers().map((r) => ({ kind: 'image' as const, id: r.id, name: r.title }));
  const all = [...layers, ...groups, ...images];
  const found = all.find((x) => x.id === s) ?? all.find((x) => x.name === s) ?? all.find((x) => normalizeText(x.name) === normalizeText(s));
  if (!found) throw new ToolError(`Layer, group or image layer not found: "${s}". Call get_map_state for the ids.`);
  return found;
}

export function requireEditable(layer: LayerInfo): void {
  if (!layer.editable || !layer.visible) throw new ToolError(`Layer "${layer.name}" is ${!layer.visible ? 'hidden' : 'locked'}: ${!layer.visible ? 'show it first' : 'it cannot be edited'}.`);
}

export const liveFeatures = (host: AssistantHost, layerId: string) => host.store.getFeatures(layerId).filter((f) => f.status !== 'deleted');

export const GEOM_FIELDS = ['$id', '$area', '$length'] as const;

/** Valor de un campo o de un pseudocampo de la geometría. */
export function valueOf(f: Readonly<EditorFeature>, field: string): unknown {
  if (field === '$id') return f.id;
  if (field === '$area') return f.geometry && /Polygon/.test(f.geometry.type) ? areaM2(f.geometry) : null;
  if (field === '$length') return f.geometry ? lengthOf(f.geometry) : null;
  return f.properties[field];
}

export const OPS = ['=', '!=', '<', '<=', '>', '>=', 'contains', 'starts_with', 'in', 'is_empty', 'not_empty'] as const;
type Op = (typeof OPS)[number];
interface Condition {
  field: string;
  op: Op;
  value?: unknown;
}

export const isEmpty = (v: unknown) => v === null || v === undefined || v === '' || (typeof v === 'number' && Number.isNaN(v));
export const asNumber = (v: unknown): number | null => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v.replace(',', '.'));
    return Number.isFinite(n) ? n : null;
  }
  if (typeof v === 'boolean') return v ? 1 : 0;
  return null;
};
export const text = (v: unknown) => normalizeText(String(v ?? ''));

function test(v: unknown, c: Condition): boolean {
  switch (c.op) {
    case 'is_empty':
      return isEmpty(v);
    case 'not_empty':
      return !isEmpty(v);
    case 'contains':
      return !isEmpty(v) && text(v).includes(text(c.value));
    case 'starts_with':
      return !isEmpty(v) && text(v).startsWith(text(c.value));
    case 'in': {
      const list = Array.isArray(c.value) ? c.value : String(c.value ?? '').split('|');
      return list.some((x) => equals(v, x));
    }
    case '=':
      return equals(v, c.value);
    case '!=':
      return !equals(v, c.value);
    default: {
      if (isEmpty(v)) return false;
      const a = asNumber(v);
      const b = asNumber(c.value);
      const cmp = a !== null && b !== null ? a - b : text(v).localeCompare(text(c.value));
      return c.op === '<' ? cmp < 0 : c.op === '<=' ? cmp <= 0 : c.op === '>' ? cmp > 0 : cmp >= 0;
    }
  }
}

function equals(v: unknown, w: unknown): boolean {
  if (isEmpty(v) || isEmpty(w)) return isEmpty(v) && isEmpty(w);
  if (typeof v === 'boolean' || typeof w === 'boolean') return coerceValue(v, 'boolean') === coerceValue(w, 'boolean');
  const a = asNumber(v);
  const b = asNumber(w);
  if (a !== null && b !== null && (typeof v === 'number' || typeof w === 'number')) return Math.abs(a - b) < 1e-9;
  return text(v) === text(w);
}

export function parseConditions(layer: LayerInfo, raw: unknown): Condition[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new ToolError('"where" must be an array of conditions.');
  return raw.map((c) => {
    const o = (c ?? {}) as Record<string, unknown>;
    const field = str(o['field']) ?? '';
    const op = (str(o['op']) ?? '=') as Op;
    if (!OPS.includes(op)) throw new ToolError(`Unknown operator "${op}". Use one of: ${OPS.join(', ')}.`);
    if (!(GEOM_FIELDS as readonly string[]).includes(field) && !layer.fields.some((f) => f.name === field)) throw new ToolError(unknownField(layer, field));
    return { field, op, value: o['value'] };
  });
}

export const unknownField = (layer: LayerInfo, field: string) => `Field "${field}" does not exist in layer "${layer.name}". Fields: ${layer.fields.map((f) => `${f.name} (${f.type})`).join(', ') || 'none'}; geometry: ${GEOM_FIELDS.join(', ')}.`;

/**
 * Entidades de una capa según `ids`, `selected_only` y `where` (todas las condiciones con
 * `match: "all"`, alguna con `"any"`). Sin ningún criterio, todas.
 */
export function matchFeatures(host: AssistantHost, layer: LayerInfo, args: Record<string, unknown>): Array<Readonly<EditorFeature>> {
  let feats = liveFeatures(host, layer.id);
  if (Array.isArray(args['ids'])) {
    const ids = new Set((args['ids'] as unknown[]).map(String));
    feats = feats.filter((f) => ids.has(f.id));
  }
  if (bool(args['selected_only'])) {
    const sel = new Set(host.getSelection().filter((r) => r.layerId === layer.id).map((r) => r.featureId));
    feats = feats.filter((f) => sel.has(f.id));
  }
  const conds = parseConditions(layer, args['where']);
  if (conds.length) {
    const any = args['match'] === 'any';
    feats = feats.filter((f) => (any ? conds.some((c) => test(valueOf(f, c.field), c)) : conds.every((c) => test(valueOf(f, c.field), c))));
  }
  return feats;
}

export const hasCriteria = (args: Record<string, unknown>) => Array.isArray(args['ids']) || bool(args['selected_only']) || (Array.isArray(args['where']) && args['where'].length > 0) || bool(args['all']);

export function geometrySummary(g: Geometry | null): Record<string, unknown> | null {
  if (!g) return null;
  const out: Record<string, unknown> = { type: g.type };
  const verts = getVertices(g);
  out['vertices'] = verts.length;
  if (/Polygon/.test(g.type)) out['area_m2'] = round(areaM2(g));
  if (/LineString|Polygon/.test(g.type)) out[/Polygon/.test(g.type) ? 'perimeter_m' : 'length_m'] = round(lengthOf(g));
  const b = bbox(g);
  if (b) out['center'] = [round((b[0] + b[2]) / 2, 6), round((b[1] + b[3]) / 2, 6)];
  const zs = verts.map((v) => v.coord[2]).filter((z): z is number => typeof z === 'number' && Number.isFinite(z));
  if (zs.length) out['z'] = [round(Math.min(...zs)), round(Math.max(...zs))];
  return out;
}

/** Resumen breve de una capa para `get_map_state` (los campos, como `nombre:tipo`, solo si caben). */
export function layerSummary(host: AssistantHost, l: LayerInfo, fields: boolean): Record<string, unknown> {
  const o: Record<string, unknown> = { id: l.id, name: l.name, geometry: l.geometryKind, features: liveFeatures(host, l.id).length, visible: l.visible };
  if (!l.editable) o['locked'] = true;
  if (l.source.hasZ) o['has_z'] = true;
  if (l.group) o['group'] = l.group;
  if (fields) o['fields'] = l.fields.map((f) => `${f.name}:${f.type}`).join(', ');
  return o;
}

/** Todo lo de una capa (`get_layer`). */
export function layerDetail(host: AssistantHost, l: LayerInfo): Record<string, unknown> {
  const feats = liveFeatures(host, l.id);
  const ext = extentOf(feats);
  return {
    id: l.id,
    name: l.name,
    geometry: l.geometryKind,
    features: feats.length,
    selected: host.getSelection().filter((r) => r.layerId === l.id).length,
    fields: l.fields.map((f) => ({ name: f.name, type: f.type })),
    visible: l.visible,
    editable: l.editable,
    has_z: l.source.hasZ,
    crs: l.source.crs,
    format: l.source.format,
    group: l.group ? (host.getLayerGroups().find((g) => g.id === l.group)?.name ?? l.group) : null,
    extent: ext?.map((n) => round(n, 6)) ?? null,
  };
}

/** Tamaño máximo del resumen de capas de `get_map_state` (caracteres de JSON) antes de quitar los campos. */
export const MAP_STATE_BUDGET = 12000;
/** Capas por llamada a `get_map_state` como mucho (con más, `layer_offset`). */
export const MAX_LAYERS = 150;

export function extentOf(features: ReadonlyArray<Readonly<EditorFeature>>): [number, number, number, number] | null {
  let b: [number, number, number, number] | null = null;
  for (const f of features) {
    const e = bbox(f.geometry);
    if (e) b = b ? [Math.min(b[0], e[0]), Math.min(b[1], e[1]), Math.max(b[2], e[2]), Math.max(b[3], e[3])] : e;
  }
  return b;
}

export const confirmCount = (n: number, ctx: ToolContext) => n > ctx.confirmAbove;

// --- Esquemas comunes ---------------------------------------------------------------------------------

export const layerParam: JsonSchema = { type: 'string', description: 'Layer id or name (see get_map_state).' };
export const whereParam: JsonSchema = {
  type: 'array',
  description: `Attribute conditions. Fields can also be ${GEOM_FIELDS.join(', ')} ($area in m², $length in m; perimeter for polygons). Text comparisons ignore case and accents.`,
  items: {
    type: 'object',
    properties: {
      field: { type: 'string' },
      op: { type: 'string', enum: OPS },
      value: { type: 'string', description: 'Value to compare (numbers as text are fine). For "in", values separated by "|". Not used by is_empty / not_empty.' },
    },
    required: ['field', 'op'],
  },
};
export const matchParam: JsonSchema = { type: 'string', enum: ['all', 'any'], description: 'Combine the conditions with AND ("all", default) or OR ("any").' };
export const idsParam: JsonSchema = { type: 'array', items: { type: 'string' }, description: 'Feature ids (from get_features).' };
export const selectedParam: JsonSchema = { type: 'boolean', description: 'Only the features currently selected in that layer.' };

export const target = (extra: Record<string, JsonSchema> = {}): Record<string, JsonSchema> => ({ layer: layerParam, ids: idsParam, selected_only: selectedParam, where: whereParam, match: matchParam, ...extra });


/** El editor completo, o un error para el modelo si no lo hay. */
export function needEditor(host: AssistantHost): AssistantEditor {
  if (!host.editor) throw new ToolError('This tool is not available in this editor.');
  return host.editor;
}

/** Recoge los avisos del editor mientras se ejecuta `fn` (muchas operaciones avisan en lugar de fallar). */
export async function withWarnings<T>(host: AssistantHost, fn: () => T | Promise<T>): Promise<{ value: T; warning: string }> {
  let warning = '';
  const off = host.onMessage((m) => {
    if (m.level === 'warning' || m.level === 'error') warning = m.text;
  });
  try {
    return { value: await fn(), warning };
  } finally {
    off();
  }
}

/** Número de un argumento (o `undefined`). */
export const num = (v: unknown): number | undefined => asNumber(v) ?? undefined;

/** Lista de textos de un argumento (array o texto separado por comas). */
export const strList = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : typeof v === 'string' && v.trim() ? v.split(',').map((s) => s.trim()) : []);

/** Busca por id o nombre (sin mayúsculas ni acentos) en una lista. */
export function findByName<T>(items: T[], ref: unknown, id: (x: T) => string, name: (x: T) => string): T | undefined {
  const s = str(ref)?.trim();
  if (!s) return undefined;
  return items.find((x) => id(x) === s) ?? items.find((x) => name(x) === s) ?? items.find((x) => normalizeText(name(x)) === normalizeText(s));
}

/** Parámetros de una posición en grados. */
export const pointParams: Record<string, JsonSchema> = { lng: { type: 'number', description: 'Longitude in degrees (WGS84).' }, lat: { type: 'number', description: 'Latitude in degrees (WGS84).' } };

export function pointArg(a: Record<string, unknown>): [number, number] {
  const lng = asNumber(a['lng']);
  const lat = asNumber(a['lat']);
  if (lng === null || lat === null || Math.abs(lat) > 90 || Math.abs(lng) > 180) throw new ToolError('Give "lng" and "lat" in degrees.');
  return [lng, lat];
}

export function parseFields(raw: unknown): FieldDef[] {
  if (!Array.isArray(raw)) throw new ToolError('"fields" must be an array of {name, type}.');
  return raw.map((f) => {
    const o = (f ?? {}) as Record<string, unknown>;
    const name = str(o['name'])?.trim();
    const type = (str(o['type']) ?? 'string') as FieldType;
    if (!name) throw new ToolError('A field has no name.');
    if (!['string', 'number', 'integer', 'boolean', 'date'].includes(type)) throw new ToolError(`Unknown field type "${type}".`);
    return { name, type };
  });
}
