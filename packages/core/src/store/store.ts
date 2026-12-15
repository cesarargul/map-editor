import type { Geometry } from 'geojson';
import { inferGeometryKind } from '../geom/coords.js';
import type {
  ChangeSummary,
  EditorFeature,
  FieldDef,
  FieldType,
  LayerGroup,
  LayerInfo,
  LayerSource,
  LayerStyle,
} from '../types.js';
import { Emitter } from '../util/emitter.js';
import { clone, uid } from '../util/id.js';
import { tr } from '../messages/index.js';

export interface FeatureChange {
  layerId: string;
  featureId: string;
  before: EditorFeature | null;
  after: EditorFeature | null;
}

export interface FieldsChange {
  layerId: string;
  before: FieldDef[];
  after: FieldDef[];
}

export interface HistoryEntry {
  label: string;
  features: FeatureChange[];
  fields: FieldsChange[];
  timestamp: number;
}

export interface StoreEvents extends Record<string, unknown> {
  'layer-added': { layer: LayerInfo };
  'layer-removed': { layerId: string };
  'layer-updated': { layer: LayerInfo };
  'layers-reordered': { order: string[] };
  /** Grupos creados, cambiados o quitados, o capas que entran o salen de un grupo. */
  'groups-changed': { groups: LayerGroup[] };
  /** Entidades cambiadas (añadidas, modificadas, borradas o restauradas). */
  'features-changed': { layerId: string; featureIds: string[]; reason: 'edit' | 'undo' | 'redo' | 'load' };
  'history-changed': { canUndo: boolean; canRedo: boolean; undoLabel?: string; redoLabel?: string };
}

const PALETTE = ['#e6194b', '#3cb44b', '#4363d8', '#f58231', '#911eb4', '#42d4f4', '#f032e6', '#9a6324', '#469990', '#000075'];
let paletteIndex = 0;

export function defaultStyle(): LayerStyle {
  const color = PALETTE[paletteIndex++ % PALETTE.length]!;
  return { color, fillOpacity: 0.25, lineWidth: 2.5, lineDash: 'solid', opacity: 1, pointRadius: 5, pointStrokeColor: '#ffffff', pointStrokeWidth: 1.5 };
}

export interface NewLayerInput {
  id?: string;
  name: string;
  source: LayerSource;
  features?: Array<{ geometry: Geometry | null; properties?: Record<string, unknown> | null; id?: string | number; version?: string; status?: EditorFeature['status']; internalId?: string }>;
  fields?: FieldDef[];
  style?: Partial<LayerStyle>;
  visible?: boolean;
  editable?: boolean;
  geometryKind?: LayerInfo['geometryKind'];
  defaultZ?: number;
  /** Grupo existente al que se añade (arriba del todo del grupo). */
  group?: string;
}

class LayerData {
  features = new Map<string, EditorFeature>();
  constructor(public info: LayerInfo) {}
}

/**
 * Transacción de edición: agrupa cambios en una única entrada del historial.
 * Las lecturas devuelven copias; las escrituras se hacen con los métodos de la transacción.
 */
export class Transaction {
  /** @internal */ readonly featureChanges = new Map<string, FeatureChange>();
  /** @internal */ readonly fieldChanges = new Map<string, FieldsChange>();

  constructor(private readonly store: FeatureStore) {}

  private key(layerId: string, featureId: string): string {
    return `${layerId}\u0000${featureId}`;
  }

  private track(layerId: string, featureId: string): void {
    const key = this.key(layerId, featureId);
    if (!this.featureChanges.has(key)) {
      const current = this.store.getFeature(layerId, featureId);
      this.featureChanges.set(key, { layerId, featureId, before: current, after: null });
    }
  }

  /** Añade una entidad nueva. Devuelve su id. */
  add(layerId: string, geometry: Geometry | null, properties: Record<string, unknown> = {}): string {
    const layer = this.store._layer(layerId);
    const id = uid('f');
    this.track(layerId, id);
    layer.features.set(id, { id, geometry: clone(geometry), properties: { ...properties }, status: 'new' });
    return id;
  }

  /** Inserta una entidad ya construida (p. ej. pegar). */
  put(layerId: string, feature: EditorFeature): void {
    const layer = this.store._layer(layerId);
    this.track(layerId, feature.id);
    layer.features.set(feature.id, clone(feature));
  }

  setGeometry(layerId: string, featureId: string, geometry: Geometry | null): void {
    const f = this.mutable(layerId, featureId);
    if (JSON.stringify(f.geometry) === JSON.stringify(geometry)) return;
    f.geometry = clone(geometry);
    if (f.status === 'original') f.status = 'modified';
  }

  setProperties(layerId: string, featureId: string, properties: Record<string, unknown>, merge = true): void {
    const f = this.mutable(layerId, featureId);
    const next = merge ? { ...f.properties, ...properties } : { ...properties };
    if (JSON.stringify(f.properties) === JSON.stringify(next)) return;
    f.properties = next;
    if (f.status === 'original') f.status = 'modified';
  }

  /** Borra una entidad. Las nuevas desaparecen; las del fichero quedan marcadas como borradas. */
  delete(layerId: string, featureId: string): void {
    const layer = this.store._layer(layerId);
    const f = layer.features.get(featureId);
    if (!f || f.status === 'deleted') return;
    this.track(layerId, featureId);
    if (f.status === 'new') layer.features.delete(featureId);
    else f.status = 'deleted';
  }

  setFields(layerId: string, fields: FieldDef[]): void {
    const layer = this.store._layer(layerId);
    if (!this.fieldChanges.has(layerId)) {
      this.fieldChanges.set(layerId, { layerId, before: clone(layer.info.fields), after: [] });
    }
    layer.info.fields = clone(fields);
  }

  private mutable(layerId: string, featureId: string): EditorFeature {
    const layer = this.store._layer(layerId);
    const f = layer.features.get(featureId);
    if (!f || f.status === 'deleted') throw new Error(tr('core.store.noFeature', { feature: featureId, layer: layerId }));
    this.track(layerId, featureId);
    return f;
  }
}

/**
 * Almacén de capas vectoriales con seguimiento de cambios e historial (deshacer/rehacer).
 * No depende de MapLibre: se puede usar y probar de forma aislada.
 */
export class FeatureStore {
  readonly events = new Emitter<StoreEvents>();
  private layers = new Map<string, LayerData>();
  private order: string[] = [];
  private groups = new Map<string, LayerGroup>();
  private undoStack: HistoryEntry[] = [];
  private redoStack: HistoryEntry[] = [];

  constructor(public historyLimit = 200) {}

  // --- Capas -----------------------------------------------------------------------------

  addLayer(input: NewLayerInput): LayerInfo {
    const id = input.id ?? uid('l');
    if (this.layers.has(id)) throw new Error(tr('core.store.duplicateLayer', { id }));
    const features = new Map<string, EditorFeature>();
    for (const f of input.features ?? []) {
      const fid = f.internalId ?? uid('f');
      features.set(fid, {
        id: fid,
        geometry: f.geometry,
        properties: { ...(f.properties ?? {}) },
        status: f.status ?? 'original',
        ...(f.id !== undefined ? { sourceId: f.id } : {}),
        ...(f.version !== undefined ? { sourceVersion: f.version } : {}),
      });
    }
    const info: LayerInfo = {
      id,
      name: input.name,
      source: input.source,
      fields: input.fields ?? inferFields([...features.values()].map((f) => f.properties)),
      style: { ...defaultStyle(), ...input.style },
      visible: input.visible ?? true,
      editable: input.editable ?? true,
      geometryKind: input.geometryKind ?? inferGeometryKind([...features.values()].map((f) => f.geometry)),
      defaultZ: input.defaultZ ?? 0,
      ...(input.group && this.groups.has(input.group) ? { group: input.group } : {}),
    };
    const data = new LayerData(info);
    data.features = features;
    this.layers.set(id, data);
    this.order.push(id);
    if (info.group) this.normalizeOrder();
    this.events.emit('layer-added', { layer: clone(info) });
    this.events.emit('features-changed', { layerId: id, featureIds: [...features.keys()], reason: 'load' });
    return clone(info);
  }

  removeLayer(layerId: string): void {
    const group = this.layers.get(layerId)?.info.group;
    if (!this.layers.delete(layerId)) return;
    this.order = this.order.filter((id) => id !== layerId);
    if (group && this.dropEmptyGroups()) this.emitGroups();
    // El historial que afecta a la capa eliminada deja de ser aplicable.
    const touches = (e: HistoryEntry) =>
      e.features.some((c) => c.layerId === layerId) || e.fields.some((c) => c.layerId === layerId);
    this.undoStack = this.undoStack.filter((e) => !touches(e));
    this.redoStack = this.redoStack.filter((e) => !touches(e));
    this.events.emit('layer-removed', { layerId });
    this.emitHistory();
  }

  updateLayer(layerId: string, patch: Partial<Pick<LayerInfo, 'name' | 'visible' | 'editable' | 'defaultZ' | 'geometryKind' | 'source'>> & { style?: Partial<LayerStyle> }): LayerInfo {
    const layer = this._layer(layerId);
    const next: LayerInfo = { ...layer.info, ...patch, style: { ...layer.info.style, ...patch.style } };
    layer.info = next;
    this.events.emit('layer-updated', { layer: clone(next) });
    return clone(next);
  }

  /** Nuevo orden de dibujo. Las capas de un grupo se juntan donde está la más baja de ellas. */
  reorderLayers(order: string[]): void {
    const known = order.filter((id) => this.layers.has(id));
    const rest = this.order.filter((id) => !known.includes(id));
    this.order = [...known, ...rest];
    this.normalizeOrder();
    this.events.emit('layers-reordered', { order: [...this.order] });
  }

  // --- Grupos ----------------------------------------------------------------------------

  /** Grupos en el orden del panel (de arriba abajo, como las capas en él). */
  getGroups(): LayerGroup[] {
    const seen: string[] = [];
    for (const id of [...this.order].reverse()) {
      const g = this.layers.get(id)!.info.group;
      if (g && !seen.includes(g)) seen.push(g);
    }
    return seen.map((g) => ({ ...this.groups.get(g)! }));
  }

  getGroup(groupId: string): LayerGroup | null {
    const g = this.groups.get(groupId);
    return g ? { ...g } : null;
  }

  /** Capas de un grupo en orden de dibujo (la primera, abajo). */
  groupLayers(groupId: string): string[] {
    return this.order.filter((id) => this.layers.get(id)!.info.group === groupId);
  }

  /**
   * Crea un grupo con esas capas (al menos una; las que estaban en otro grupo salen de él). El
   * bloque queda donde estaba la más baja de ellas.
   */
  addGroup(name: string, layerIds: string[], opts: { id?: string; collapsed?: boolean } = {}): LayerGroup | null {
    const ids = layerIds.filter((id) => this.layers.has(id));
    if (!ids.length) return null;
    const group: LayerGroup = { id: opts.id && !this.groups.has(opts.id) ? opts.id : uid('g'), name, collapsed: opts.collapsed ?? false };
    this.groups.set(group.id, group);
    for (const id of ids) this.layers.get(id)!.info.group = group.id;
    this.afterGroupChange();
    return { ...group };
  }

  updateGroup(groupId: string, patch: Partial<Pick<LayerGroup, 'name' | 'collapsed'>>): LayerGroup | null {
    const g = this.groups.get(groupId);
    if (!g) return null;
    Object.assign(g, patch);
    this.emitGroups();
    return { ...g };
  }

  /** Quita el grupo; sus capas se quedan sueltas, en el mismo sitio. */
  ungroup(groupId: string): void {
    if (!this.groups.has(groupId)) return;
    for (const l of this.layers.values()) if (l.info.group === groupId) delete l.info.group;
    this.groups.delete(groupId);
    this.emitGroups();
  }

  /** Mete una capa en un grupo (arriba del todo de él) o la saca (`null`: queda justo encima del grupo). */
  setLayerGroup(layerId: string, groupId: string | null): void {
    const l = this.layers.get(layerId);
    if (!l || (groupId && !this.groups.has(groupId)) || (l.info.group ?? null) === groupId) return;
    const from = l.info.group;
    this.order = this.order.filter((id) => id !== layerId);
    if (groupId) {
      l.info.group = groupId;
      const members = this.groupLayers(groupId);
      this.order.splice(this.order.indexOf(members.at(-1)!) + 1, 0, layerId);
    } else {
      delete l.info.group;
      const members = from ? this.groupLayers(from) : [];
      this.order.splice(members.length ? this.order.indexOf(members.at(-1)!) + 1 : this.order.length, 0, layerId);
    }
    this.afterGroupChange();
  }

  /**
   * Sube (`1`) o baja (`-1`) una capa un puesto. Dentro de un grupo se mueve entre las del grupo;
   * suelta, salta por encima o por debajo de un grupo entero.
   */
  moveLayer(layerId: string, dir: 1 | -1): boolean {
    const l = this.layers.get(layerId);
    if (!l) return false;
    if (l.info.group) {
      const members = this.groupLayers(l.info.group);
      const i = members.indexOf(layerId);
      const j = i + dir;
      if (j < 0 || j >= members.length) return false;
      const a = this.order.indexOf(layerId);
      const b = this.order.indexOf(members[j]!);
      [this.order[a], this.order[b]] = [this.order[b]!, this.order[a]!];
      this.events.emit('layers-reordered', { order: [...this.order] });
      return true;
    }
    return this.moveUnit(layerId, null, dir);
  }

  /** Sube o baja un grupo entero un puesto (por encima o por debajo de una capa suelta o de otro grupo). */
  moveGroup(groupId: string, dir: 1 | -1): boolean {
    return this.groups.has(groupId) && this.moveUnit(null, groupId, dir);
  }

  /** Unidades del orden de dibujo: capas sueltas o bloques de grupo. */
  private units(): Array<{ group: string | null; ids: string[] }> {
    const out: Array<{ group: string | null; ids: string[] }> = [];
    for (const id of this.order) {
      const g = this.layers.get(id)!.info.group ?? null;
      const last = out.at(-1);
      if (g && last?.group === g) last.ids.push(id);
      else out.push({ group: g, ids: [id] });
    }
    return out;
  }

  private moveUnit(layerId: string | null, groupId: string | null, dir: 1 | -1): boolean {
    const units = this.units();
    const i = units.findIndex((u) => (groupId ? u.group === groupId : u.group === null && u.ids[0] === layerId));
    const j = i + dir;
    if (i < 0 || j < 0 || j >= units.length) return false;
    [units[i], units[j]] = [units[j]!, units[i]!];
    this.order = units.flatMap((u) => u.ids);
    this.events.emit('layers-reordered', { order: [...this.order] });
    return true;
  }

  /** Junta las capas de cada grupo donde está la más baja de ellas. */
  private normalizeOrder(): void {
    const out: string[] = [];
    const done = new Set<string>();
    for (const id of this.order) {
      const g = this.layers.get(id)!.info.group;
      if (!g) out.push(id);
      else if (!done.has(g)) {
        done.add(g);
        out.push(...this.order.filter((x) => this.layers.get(x)!.info.group === g));
      }
    }
    this.order = out;
  }

  /** Borra los grupos que se han quedado sin capas. */
  private dropEmptyGroups(): boolean {
    const used = new Set([...this.layers.values()].map((l) => l.info.group).filter(Boolean));
    let changed = false;
    for (const g of [...this.groups.keys()]) {
      if (!used.has(g)) {
        this.groups.delete(g);
        changed = true;
      }
    }
    return changed;
  }

  private afterGroupChange(): void {
    this.dropEmptyGroups();
    this.normalizeOrder();
    this.events.emit('layers-reordered', { order: [...this.order] });
    this.emitGroups();
  }

  private emitGroups(): void {
    this.events.emit('groups-changed', { groups: this.getGroups() });
  }

  hasLayer(layerId: string): boolean {
    return this.layers.has(layerId);
  }

  getLayer(layerId: string): LayerInfo | null {
    const l = this.layers.get(layerId);
    return l ? clone(l.info) : null;
  }

  /** Capas en orden de dibujo (la primera, abajo). */
  getLayers(): LayerInfo[] {
    return this.order.map((id) => clone(this.layers.get(id)!.info));
  }

  // --- Entidades -------------------------------------------------------------------------

  getFeature(layerId: string, featureId: string): EditorFeature | null {
    const f = this.layers.get(layerId)?.features.get(featureId);
    return f ? clone(f) : null;
  }

  /**
   * Entidades de la capa. Por defecto excluye las borradas.
   * Devuelve referencias de solo lectura (no modificar): para editar usar `transact`.
   */
  getFeatures(layerId: string, opts: { includeDeleted?: boolean } = {}): readonly Readonly<EditorFeature>[] {
    const layer = this.layers.get(layerId);
    if (!layer) return [];
    const out: EditorFeature[] = [];
    for (const f of layer.features.values()) {
      if (opts.includeDeleted || f.status !== 'deleted') out.push(f);
    }
    return out;
  }

  featureCount(layerId: string): number {
    let n = 0;
    for (const f of this.layers.get(layerId)?.features.values() ?? []) if (f.status !== 'deleted') n++;
    return n;
  }

  changeSummary(layerId: string): ChangeSummary {
    const s: ChangeSummary = { new: 0, modified: 0, deleted: 0 };
    for (const f of this.layers.get(layerId)?.features.values() ?? []) {
      if (f.status !== 'original') s[f.status]++;
    }
    return s;
  }

  /**
   * Marca todas las entidades como originales (p. ej. tras guardar en el servidor), con el id, la
   * versión y los atributos que haya devuelto el servidor. Lo guardado ya no se puede deshacer: se
   * quitan del historial las ediciones de esta capa.
   */
  commitChanges(layerId: string, saved: Record<string, { sourceId?: string | number; sourceVersion?: string; properties?: Record<string, unknown> }> = {}): void {
    const layer = this._layer(layerId);
    const ids: string[] = [];
    for (const [id, f] of layer.features) {
      const s = saved[id];
      if (f.status === 'deleted') layer.features.delete(id);
      else if (f.status !== 'original' || s) {
        f.status = 'original';
        if (s?.sourceId !== undefined) f.sourceId = s.sourceId;
        if (s?.sourceVersion !== undefined) f.sourceVersion = s.sourceVersion;
        if (s?.properties) f.properties = { ...f.properties, ...s.properties };
      } else continue;
      ids.push(id);
    }
    const keep = (e: HistoryEntry) => !e.features.some((c) => c.layerId === layerId) && !e.fields.some((c) => c.layerId === layerId);
    this.undoStack = this.undoStack.filter(keep);
    this.redoStack = this.redoStack.filter(keep);
    this.events.emit('features-changed', { layerId, featureIds: ids, reason: 'load' });
    this.emitHistory();
  }

  // --- Transacciones e historial ---------------------------------------------------------

  /** Ejecuta una edición como una única entrada de historial. */
  transact<T>(label: string, fn: (tx: Transaction) => T): T {
    const tx = new Transaction(this);
    let result: T;
    try {
      result = fn(tx);
    } catch (err) {
      this.rollback(tx);
      throw err;
    }
    const entry = this.finish(label, tx);
    if (entry) {
      this.undoStack.push(entry);
      if (this.undoStack.length > this.historyLimit) this.undoStack.shift();
      this.redoStack = [];
      this.emitChanges(entry, 'edit');
      this.emitHistory();
    }
    return result;
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  /** Nombre del paso que desharía `undo()`. */
  get undoLabel(): string | undefined {
    return this.undoStack[this.undoStack.length - 1]?.label;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  undo(): HistoryEntry | null {
    const entry = this.undoStack.pop();
    if (!entry) return null;
    this.applyEntry(entry, 'before');
    this.redoStack.push(entry);
    this.emitChanges(entry, 'undo');
    this.emitHistory();
    return entry;
  }

  redo(): HistoryEntry | null {
    const entry = this.redoStack.pop();
    if (!entry) return null;
    this.applyEntry(entry, 'after');
    this.undoStack.push(entry);
    this.emitChanges(entry, 'redo');
    this.emitHistory();
    return entry;
  }

  clearHistory(): void {
    this.undoStack = [];
    this.redoStack = [];
    this.emitHistory();
  }

  /** Historial serializable (para el autoguardado). */
  exportHistory(limit = 50): { undo: HistoryEntry[]; redo: HistoryEntry[] } {
    return { undo: clone(this.undoStack.slice(-limit)), redo: clone(this.redoStack.slice(-limit)) };
  }

  importHistory(h: { undo: HistoryEntry[]; redo: HistoryEntry[] }): void {
    const valid = (e: HistoryEntry) =>
      e.features.every((c) => this.layers.has(c.layerId)) && e.fields.every((c) => this.layers.has(c.layerId));
    this.undoStack = h.undo.filter(valid);
    this.redoStack = h.redo.filter(valid);
    this.emitHistory();
  }

  /** @internal */
  _layer(layerId: string): LayerData {
    const l = this.layers.get(layerId);
    if (!l) throw new Error(tr('core.layer.notFound', { id: layerId }));
    return l;
  }

  private finish(label: string, tx: Transaction): HistoryEntry | null {
    const features: FeatureChange[] = [];
    for (const c of tx.featureChanges.values()) {
      const after = this.getFeature(c.layerId, c.featureId);
      if (JSON.stringify(c.before) === JSON.stringify(after)) continue;
      features.push({ ...c, after });
    }
    const fields: FieldsChange[] = [];
    for (const c of tx.fieldChanges.values()) {
      const after = clone(this._layer(c.layerId).info.fields);
      if (JSON.stringify(c.before) === JSON.stringify(after)) continue;
      fields.push({ ...c, after });
    }
    if (features.length === 0 && fields.length === 0) return null;
    return { label, features, fields, timestamp: Date.now() };
  }

  private rollback(tx: Transaction): void {
    for (const c of tx.featureChanges.values()) this.writeFeature(c.layerId, c.featureId, c.before);
    for (const c of tx.fieldChanges.values()) this._layer(c.layerId).info.fields = c.before;
  }

  private applyEntry(entry: HistoryEntry, side: 'before' | 'after'): void {
    for (const c of entry.features) this.writeFeature(c.layerId, c.featureId, c[side]);
    for (const c of entry.fields) {
      const layer = this._layer(c.layerId);
      layer.info.fields = clone(c[side]);
      this.events.emit('layer-updated', { layer: clone(layer.info) });
    }
  }

  private writeFeature(layerId: string, featureId: string, value: EditorFeature | null): void {
    const layer = this.layers.get(layerId);
    if (!layer) return;
    if (value) layer.features.set(featureId, clone(value));
    else layer.features.delete(featureId);
  }

  private emitChanges(entry: HistoryEntry, reason: 'edit' | 'undo' | 'redo'): void {
    const byLayer = new Map<string, string[]>();
    for (const c of entry.features) {
      const list = byLayer.get(c.layerId) ?? [];
      list.push(c.featureId);
      byLayer.set(c.layerId, list);
    }
    for (const [layerId, featureIds] of byLayer) this.events.emit('features-changed', { layerId, featureIds, reason });
    for (const c of entry.fields) {
      if (!byLayer.has(c.layerId)) this.events.emit('features-changed', { layerId: c.layerId, featureIds: [], reason });
    }
  }

  private emitHistory(): void {
    this.events.emit('history-changed', {
      canUndo: this.canUndo(),
      canRedo: this.canRedo(),
      ...(this.undoStack.length ? { undoLabel: this.undoStack[this.undoStack.length - 1]!.label } : {}),
      ...(this.redoStack.length ? { redoLabel: this.redoStack[this.redoStack.length - 1]!.label } : {}),
    });
  }
}

/** Deduce el esquema de atributos a partir de los valores. */
export function inferFields(rows: Iterable<Record<string, unknown>>): FieldDef[] {
  const types = new Map<string, FieldType | null>();
  for (const row of rows) {
    for (const [k, v] of Object.entries(row)) {
      if (v === null || v === undefined || v === '') {
        if (!types.has(k)) types.set(k, null);
        continue;
      }
      const t = valueType(v);
      const prev = types.get(k);
      if (prev === undefined || prev === null) types.set(k, t);
      else if (prev !== t) types.set(k, mergeTypes(prev, t));
    }
  }
  return [...types].map(([name, type]) => ({ name, type: type ?? 'string' }));
}

function valueType(v: unknown): FieldType {
  if (typeof v === 'boolean') return 'boolean';
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number';
  if (v instanceof Date) return 'date';
  return 'string';
}

function mergeTypes(a: FieldType, b: FieldType): FieldType {
  if ((a === 'integer' && b === 'number') || (a === 'number' && b === 'integer')) return 'number';
  return 'string';
}
