import type { Feature, Geometry, Position } from 'geojson';
import { CadError, circleRing, extendLine, filletCoords, lineCuts, mirrorGeometry, rectangleFrom, sliceLine, trimLine, type Segment } from '../edit/cad.js';
import { bbox, getSegments, getVertices, linearParts } from '../geom/coords.js';
import { azimuth } from '../geom/geodesy.js';
import { haversine } from '../geom/vertex-info.js';
import { formatNumber } from '../i18n.js';
import type { FeatureRef } from '../types.js';
import { activeLayerAvailability, isLineGeometry, nearestOnLine, type LineHit } from './common.js';
import { sameRef } from './select.js';
import { pt, type SnapRequest, type Tool, type ToolContext, type ToolInput, type ToolPointerEvent } from './tool.js';
import { tr } from '../messages/index.js';

/** Herramientas CAD interactivas: extender, recortar, empalme, simetría, rectángulo y círculo. */

const fmt = (v: number) => formatNumber(v, { maximumFractionDigits: 2 });
const line = (coordinates: Position[], kind: string): Feature => ({ type: 'Feature', geometry: { type: 'LineString', coordinates }, properties: { kind } });
const cadMessage = (err: unknown) => (err instanceof CadError ? tr(err.key) : err instanceof Error ? err.message : String(err));

/** Sustituye una parte (línea o anillo, por su prefijo de ruta) de una geometría. */
export function replacePart(g: Geometry, prefix: number[], coords: Position[]): Geometry {
  switch (g.type) {
    case 'LineString':
      return { type: 'LineString', coordinates: coords };
    case 'MultiLineString':
      return { type: 'MultiLineString', coordinates: g.coordinates.map((c, i) => (i === prefix[0] ? coords : c)) };
    case 'Polygon':
      return { type: 'Polygon', coordinates: g.coordinates.map((c, i) => (i === prefix[0] ? coords : c)) };
    case 'MultiPolygon':
      return { type: 'MultiPolygon', coordinates: g.coordinates.map((p, i) => (i === prefix[0] ? p.map((c, j) => (j === prefix[1] ? coords : c)) : p)) };
    default:
      return g;
  }
}

/** Segmentos de las entidades de las capas visibles que están en la vista (para extender y recortar). */
export function visibleSegments(ctx: ToolContext, exclude?: FeatureRef): Segment[] {
  const b = ctx.map.getBounds();
  const view: [number, number, number, number] = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
  const out: Segment[] = [];
  for (const layer of ctx.store.getLayers()) {
    if (!layer.visible) continue;
    for (const f of ctx.store.getFeatures(layer.id)) {
      if (!f.geometry || (exclude && exclude.layerId === layer.id && exclude.featureId === f.id)) continue;
      const e = bbox(f.geometry);
      if (!e || e[2] < view[0] || e[0] > view[2] || e[3] < view[1] || e[1] > view[3]) continue;
      for (const s of getSegments(f.geometry)) out.push([s.a, s.b]);
    }
  }
  return out;
}

/** Línea editable bajo el cursor: la parte más cercana y el punto de ella más próximo. */
interface LineTarget extends FeatureRef {
  geometry: Geometry;
  prefix: number[];
  coords: Position[];
  hit: LineHit;
}

function lineUnder(ctx: ToolContext, e: ToolPointerEvent, tol = 8): LineTarget | null {
  let best: LineTarget | null = null;
  for (const r of ctx.hitTest(e.point, tol)) {
    if (!ctx.isEditable(r.layerId)) continue;
    const g = ctx.store.getFeature(r.layerId, r.featureId)?.geometry;
    if (!isLineGeometry(g)) continue;
    const hit = nearestOnLine(g, ctx.projector, e.point);
    if (!hit || (best && hit.dist >= best.hit.dist)) continue;
    const coords = g.type === 'LineString' ? g.coordinates : g.coordinates[hit.part[0]!]!;
    best = { ...r, geometry: g, prefix: hit.part, coords, hit };
  }
  return best;
}

const sd = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

/** Base de las herramientas que actúan con un toque sobre una línea y muestran el resultado antes. */
abstract class TapLineTool implements Tool {
  abstract readonly id: 'extend-line' | 'trim-line';
  protected ctx!: ToolContext;

  activate(ctx: ToolContext): void {
    this.ctx = ctx;
    this.clear();
  }

  deactivate(): void {
    this.clear();
    this.ctx?.redraw();
  }

  availability(ctx: ToolContext): string | null {
    return activeLayerAvailability(ctx, ['LineString']);
  }

  snapRequest(): SnapRequest | null {
    return null;
  }

  onPointerMove(e: ToolPointerEvent): void {
    this.hoverAt(e);
    this.ctx.redraw();
  }

  onKeyDown(e: KeyboardEvent): boolean {
    if (e.key !== 'Escape') return false;
    this.ctx.setTool('select');
    return true;
  }

  cursor(): string {
    return 'crosshair';
  }

  protected abstract clear(): void;
  protected abstract hoverAt(e: ToolPointerEvent): void;
  abstract onClick(e: ToolPointerEvent): void;
  abstract overlay(): Feature[];
}

/**
 * Extender línea: toca cerca de un extremo de una línea y se prolonga, en la dirección de su último
 * tramo, hasta el primer elemento visible que corte (o la distancia indicada).
 */
export class ExtendLineTool extends TapLineTool {
  readonly id = 'extend-line' as const;
  private distance: number | null = null;
  private hover: { target: LineTarget; end: 'start' | 'end'; result: Position[] | null } | null = null;

  protected clear(): void {
    this.hover = null;
  }

  private candidate(e: ToolPointerEvent) {
    const target = lineUnder(this.ctx, e, 12);
    if (!target) return null;
    const p = this.ctx.projector;
    const first = target.coords[0]!;
    const last = target.coords[target.coords.length - 1]!;
    const end: 'start' | 'end' = sd(p.project(first), e.point) <= sd(p.project(last), e.point) ? 'start' : 'end';
    let result: Position[] | null = null;
    try {
      result = extendLine(target.coords, end, this.distance ? [] : visibleSegments(this.ctx), this.distance);
    } catch {
      result = null;
    }
    return { target, end, result };
  }

  protected hoverAt(e: ToolPointerEvent): void {
    this.hover = this.candidate(e);
  }

  onClick(e: ToolPointerEvent): void {
    const c = this.candidate(e);
    if (!c) return this.ctx.message('info', tr('core.cad.tapLine'));
    if (!c.result) return this.ctx.message('warning', tr('core.cad.extend.noHit'));
    const t = c.target;
    this.ctx.applyEdit({ label: tr('core.tool.extend-line'), update: [{ layerId: t.layerId, featureId: t.featureId, geometry: replacePart(t.geometry, t.prefix, c.result) }] });
    this.hover = null;
    this.ctx.redraw();
  }

  overlay(): Feature[] {
    const h = this.hover;
    if (!h?.result) return [];
    const old = h.end === 'start' ? h.target.coords[0]! : h.target.coords[h.target.coords.length - 1]!;
    const now = h.end === 'start' ? h.result[0]! : h.result[h.result.length - 1]!;
    return [line([old, now], 'guide'), pt(now, { kind: 'vertex', active: true, endpoint: true })];
  }

  inputs(): ToolInput[] {
    return [{ id: 'distance', kind: 'number', label: tr('core.cad.extend.distance'), unit: 'm', value: this.distance, placeholder: tr('core.cad.extend.toNearest') }];
  }

  setInput(id: string, value: number | boolean | null): void {
    if (id === 'distance') this.distance = typeof value === 'number' && value > 0 ? value : null;
    this.ctx.stateChanged();
  }

  editState() {
    return { hint: this.distance ? tr('core.hint.extend.distance', { distance: fmt(this.distance) }) : tr('core.hint.extend') };
  }
}

/**
 * Recortar línea: toca el trozo de una línea que sobra; se quita entre los cortes más cercanos con
 * otros elementos visibles (o consigo misma). Si el trozo estaba en medio, la línea queda en dos.
 */
export class TrimLineTool extends TapLineTool {
  readonly id = 'trim-line' as const;
  private hover: { target: LineTarget; removed: Position[]; pieces: Position[][] } | null = null;

  protected clear(): void {
    this.hover = null;
  }

  private candidate(e: ToolPointerEvent) {
    const target = lineUnder(this.ctx, e);
    if (!target) return null;
    const cuts = lineCuts(target.coords, visibleSegments(this.ctx, target));
    const at = target.hit.seg + target.hit.t;
    try {
      const pieces = trimLine(target.coords, cuts, at);
      const last = target.coords.length - 1;
      const inner = cuts.filter((c) => c > 1e-9 && c < last - 1e-9);
      const lo = inner.filter((c) => c < at).pop() ?? 0;
      const hi = inner.find((c) => c > at) ?? last;
      return { target, removed: sliceLine(target.coords, lo, hi), pieces };
    } catch (err) {
      return { target, removed: [], pieces: [], error: cadMessage(err) };
    }
  }

  protected hoverAt(e: ToolPointerEvent): void {
    const c = this.candidate(e);
    this.hover = c && c.removed.length ? c : null;
  }

  onClick(e: ToolPointerEvent): void {
    const c = this.candidate(e);
    if (!c) return this.ctx.message('info', tr('core.cad.tapLine'));
    if ('error' in c && c.error) return this.ctx.message('warning', c.error);
    const t = c.target;
    const props = this.ctx.store.getFeature(t.layerId, t.featureId)?.properties ?? {};
    if (t.geometry.type === 'MultiLineString') {
      const parts = t.geometry.coordinates.flatMap((p, i) => (i === t.prefix[0] ? c.pieces : [p]));
      this.ctx.applyEdit({ label: tr('core.tool.trim-line'), update: [{ layerId: t.layerId, featureId: t.featureId, geometry: { type: 'MultiLineString', coordinates: parts } }] });
    } else if (c.pieces.length) {
      const [first, ...rest] = c.pieces;
      this.ctx.applyEdit({
        label: tr('core.tool.trim-line'),
        update: [{ layerId: t.layerId, featureId: t.featureId, geometry: { type: 'LineString', coordinates: first! } }],
        add: rest.map((coords) => ({ layerId: t.layerId, geometry: { type: 'LineString', coordinates: coords }, properties: { ...props } })),
      });
    } else {
      this.ctx.message('warning', tr('core.cad.trim.all'));
      return;
    }
    this.hover = null;
    this.ctx.redraw();
  }

  overlay(): Feature[] {
    return this.hover ? [line(this.hover.removed, 'removed')] : [];
  }

  editState() {
    return { hint: tr('core.hint.trim') };
  }
}

/** Empalme: toca un vértice de una línea o un polígono y la esquina se redondea con el radio indicado. */
export class FilletTool implements Tool {
  readonly id = 'fillet' as const;
  private ctx!: ToolContext;
  private radius = 5;
  private hover: { ref: FeatureRef; geometry: Geometry; prefix: number[]; vertex: Position; result: Position[] | null; error: string | null } | null = null;

  activate(ctx: ToolContext): void {
    this.ctx = ctx;
    this.hover = null;
  }

  deactivate(): void {
    this.hover = null;
    this.ctx?.redraw();
  }

  availability(ctx: ToolContext): string | null {
    return activeLayerAvailability(ctx, ['LineString', 'Polygon']);
  }

  snapRequest(): SnapRequest | null {
    return null;
  }

  private candidate(e: ToolPointerEvent) {
    let best: (NonNullable<FilletTool['hover']> & { d: number }) | null = null;
    for (const r of this.ctx.hitTest(e.point, 14)) {
      if (!this.ctx.isEditable(r.layerId)) continue;
      const g = this.ctx.store.getFeature(r.layerId, r.featureId)?.geometry;
      if (!g || g.type === 'Point' || g.type === 'MultiPoint' || g.type === 'GeometryCollection') continue;
      const parts = linearParts(g);
      for (const v of getVertices(g)) {
        if (v.isEndpoint) continue;
        const d = sd(this.ctx.projector.project(v.coord), e.point);
        if (d > 24 || (best && d >= best.d)) continue;
        const prefix = v.path.slice(0, -1);
        const part = parts.find((p) => p.prefix.length === prefix.length && p.prefix.every((x, i) => x === prefix[i]));
        if (!part) continue;
        let result: Position[] | null = null;
        let error: string | null = null;
        try {
          result = filletCoords(part.coords, v.path[v.path.length - 1]!, this.radius);
        } catch (err) {
          error = cadMessage(err);
        }
        best = { ref: r, geometry: g, prefix, vertex: v.coord, result, error, d };
      }
    }
    return best;
  }

  onPointerMove(e: ToolPointerEvent): void {
    this.hover = this.candidate(e);
    this.ctx.redraw();
  }

  onClick(e: ToolPointerEvent): void {
    const c = this.candidate(e);
    if (!c) return this.ctx.message('info', tr('core.cad.fillet.tapVertex'));
    if (!c.result) return this.ctx.message('warning', c.error ?? tr('core.cad.fillet.tapVertex'));
    this.ctx.applyEdit({ label: tr('core.tool.fillet'), update: [{ ...c.ref, geometry: replacePart(c.geometry, c.prefix, c.result) }] });
    this.hover = null;
    this.ctx.redraw();
  }

  onKeyDown(e: KeyboardEvent): boolean {
    if (e.key !== 'Escape') return false;
    this.ctx.setTool('select');
    return true;
  }

  overlay(): Feature[] {
    const h = this.hover;
    if (!h) return [];
    return [...(h.result ? [line(h.result, 'guide')] : []), pt(h.vertex, { kind: 'vertex', active: true, endpoint: true })];
  }

  cursor(): string {
    return 'crosshair';
  }

  inputs(): ToolInput[] {
    return [{ id: 'radius', kind: 'number', label: tr('core.cad.radius'), unit: 'm', value: this.radius }];
  }

  setInput(id: string, value: number | boolean | null): void {
    if (id === 'radius' && typeof value === 'number' && value > 0) this.radius = value;
    else if (id === 'radius') this.ctx.message('warning', tr('core.cad.radius.positive'));
    this.ctx.stateChanged();
  }

  editState() {
    return { hint: this.hover?.error ?? tr('core.hint.fillet', { radius: fmt(this.radius) }) };
  }
}

const key = (r: FeatureRef) => `${r.layerId}\u0000${r.featureId}`;

/** Geometría provisional como entidades del boceto (relleno, líneas y puntos). */
function sketchOf(g: Geometry): Feature[] {
  if (g.type === 'Point') return [pt(g.coordinates, { kind: 'sketch-vertex' })];
  if (g.type === 'MultiPoint') return g.coordinates.map((c) => pt(c, { kind: 'sketch-vertex' }));
  const out: Feature[] = [];
  if (g.type === 'Polygon' || g.type === 'MultiPolygon') out.push({ type: 'Feature', geometry: g, properties: { kind: 'sketch-fill' } });
  for (const p of linearParts(g)) out.push(line(p.coords, 'sketch-line'));
  return out;
}

/**
 * Simetría: refleja la selección respecto a un eje que se marca con dos toques (con snap, ortogonalidad
 * y distancia y rumbo). Se aplica con «Aplicar»; con «Copia» se conservan las originales.
 */
export class MirrorTool implements Tool {
  readonly id = 'mirror' as const;
  private ctx!: ToolContext;
  private refs: FeatureRef[] = [];
  private originals = new Map<string, Geometry>();
  private a: Position | null = null;
  private b: Position | null = null;
  private hover: Position | null = null;
  private copy = false;

  activate(ctx: ToolContext): void {
    this.ctx = ctx;
    this.a = this.b = this.hover = null;
    this.refs = [];
    this.syncSelection();
  }

  deactivate(): void {
    this.a = this.b = this.hover = null;
    this.ctx?.redraw();
  }

  availability(ctx: ToolContext): string | null {
    return ctx.store.getLayers().some((l) => l.editable && l.visible) ? null : tr('core.layer.noneEditable');
  }

  private syncSelection(): void {
    const refs = this.ctx.getSelection().filter((r) => this.ctx.isEditable(r.layerId));
    if (refs.length === this.refs.length && refs.every((r, i) => sameRef(r, this.refs[i]!))) return;
    this.refs = refs;
    this.originals.clear();
    for (const r of refs) {
      const g = this.ctx.store.getFeature(r.layerId, r.featureId)?.geometry;
      if (g) this.originals.set(key(r), g);
    }
  }

  snapRequest(): SnapRequest | null {
    return this.refs.length ? { editingLayerId: this.refs[0]!.layerId, excludeFeatures: this.refs } : null;
  }

  onPointerMove(e: ToolPointerEvent): void {
    this.hover = e.coord;
    if (this.a && !this.b) this.ctx.redraw();
  }

  onClick(e: ToolPointerEvent): void {
    this.syncSelection();
    const hit = this.ctx.hitTest(e.point, 4).find((r) => this.ctx.isEditable(r.layerId));
    // Sin selección (o con Mayús) un toque elige entidades; después, los toques marcan el eje (aunque caigan sobre otra entidad)
    if (!this.a && hit && (!this.refs.length || e.addKey) && !this.refs.some((r) => sameRef(r, hit))) {
      this.ctx.setSelection(e.addKey ? [...this.ctx.getSelection(), hit] : [hit]);
      this.syncSelection();
      return this.changed();
    }
    if (!this.refs.length) return this.ctx.message('info', tr('core.hint.mirror.select'));
    if (!this.a || this.b) {
      this.a = [...e.coord];
      this.b = null;
    } else this.addVertex(e.coord);
    this.changed();
  }

  numericAnchor() {
    return this.a && !this.b ? { anchor: this.a, azimuth: this.hover ? azimuth(this.a, this.hover) : null, previous: null } : null;
  }

  addVertex(coord: Position): void {
    if (!this.a) return;
    if (Math.abs(coord[0]! - this.a[0]!) < 1e-12 && Math.abs(coord[1]! - this.a[1]!) < 1e-12) return;
    this.b = [...coord];
    this.changed();
  }

  removeLast(): void {
    if (this.b) this.b = null;
    else this.a = null;
    this.changed();
  }

  private mirrored(axisEnd: Position | null): Array<FeatureRef & { geometry: Geometry }> {
    if (!this.a || !axisEnd) return [];
    try {
      return this.refs.flatMap((r) => {
        const g = this.originals.get(key(r));
        return g ? [{ ...r, geometry: mirrorGeometry(g, this.a!, axisEnd) }] : [];
      });
    } catch {
      return [];
    }
  }

  apply(): void {
    const result = this.mirrored(this.b);
    if (!result.length) return;
    const n = result.length;
    this.ctx.applyEdit({
      label: tr('core.undo.mirror', { count: n }),
      ...(this.copy
        ? { add: result.map((r) => ({ layerId: r.layerId, geometry: r.geometry, properties: { ...(this.ctx.store.getFeature(r.layerId, r.featureId)?.properties ?? {}) } })) }
        : { update: result }),
    });
    this.a = this.b = null;
    this.refs = [];
    this.syncSelection();
    this.changed();
  }

  cancelOperation(): void {
    this.a = this.b = null;
    this.changed();
  }

  onKeyDown(e: KeyboardEvent): boolean {
    if (e.key === 'Enter' && this.b) {
      this.apply();
      return true;
    }
    if (e.key === 'Escape') {
      if (this.a) this.cancelOperation();
      else this.ctx.setTool('select');
      return true;
    }
    return false;
  }

  overlay(): Feature[] {
    const end = this.b ?? this.hover;
    const out: Feature[] = [];
    if (this.a && end) {
      for (const m of this.mirrored(end)) out.push(...sketchOf(m.geometry));
      out.push(line([this.a, end], 'guide'));
    }
    if (this.a) out.push(pt(this.a, { kind: 'vertex', active: true, endpoint: true }));
    if (this.b) out.push(pt(this.b, { kind: 'vertex', active: true, endpoint: true }));
    return out;
  }

  cursor(): string {
    return this.refs.length ? 'crosshair' : '';
  }

  inputs(): ToolInput[] {
    return [{ id: 'copy', kind: 'toggle', label: tr('core.cad.copy'), value: this.copy }];
  }

  setInput(id: string, value: number | boolean | null): void {
    if (id === 'copy') this.copy = !!value;
    this.changed();
  }

  editState() {
    this.syncSelection();
    const hint = !this.refs.length ? tr('core.hint.mirror.select') : !this.a ? tr('core.hint.mirror.first') : !this.b ? tr('core.hint.mirror.second') : tr('core.hint.mirror.apply');
    return { hint, canApply: !!this.b, canCancel: !!this.a, sketchVertices: (this.a ? 1 : 0) + (this.b ? 1 : 0) };
  }

  private changed(): void {
    this.ctx.redraw();
    this.ctx.stateChanged();
  }
}

/** Base del dibujo de polígonos con forma (rectángulo, círculo) en la capa de polígonos activa. */
abstract class ShapeTool implements Tool {
  abstract readonly id: 'draw-rectangle' | 'draw-circle';
  protected ctx!: ToolContext;
  protected hover: Position | null = null;

  activate(ctx: ToolContext): void {
    this.ctx = ctx;
    this.reset();
  }

  deactivate(): void {
    this.reset();
    this.ctx?.redraw();
  }

  availability(ctx: ToolContext): string | null {
    return activeLayerAvailability(ctx, ['Polygon']);
  }

  snapRequest(): SnapRequest {
    return { editingLayerId: this.ctx.activeLayerId() };
  }

  onPointerMove(e: ToolPointerEvent): void {
    this.hover = e.coord;
    this.ctx.redraw();
  }

  onKeyDown(e: KeyboardEvent): boolean {
    if (e.key === 'Escape') {
      if (this.started()) this.cancelOperation();
      else this.ctx.setTool('select');
      return true;
    }
    if (e.key === 'Backspace' && this.started()) {
      this.removeLast();
      return true;
    }
    return false;
  }

  cursor(): string {
    return 'crosshair';
  }

  cancelOperation(): void {
    this.reset();
    this.changed();
  }

  protected commit(ring: Position[], label: string): void {
    const layerId = this.ctx.drawTarget('Polygon');
    if (!layerId) return;
    const geometry = this.ctx.finalizeGeometry(layerId, { type: 'Polygon', coordinates: [ring] });
    const id = this.ctx.store.transact(label, (tx) => tx.add(layerId, geometry, {}));
    const ref = { layerId, featureId: id };
    this.ctx.setSelection([ref]);
    this.reset();
    this.ctx.created(ref, { gps: false });
    this.changed();
  }

  protected changed(): void {
    this.ctx.redraw();
    this.ctx.stateChanged();
  }

  protected abstract started(): boolean;
  protected abstract reset(): void;
  abstract removeLast(): void;
  abstract onClick(e: ToolPointerEvent): void;
  abstract overlay(): Feature[];
}

const ringFeatures = (ring: Position[]): Feature[] => [
  { type: 'Feature', geometry: { type: 'Polygon', coordinates: [ring] }, properties: { kind: 'sketch-fill' } },
  line(ring, 'sketch-line'),
];

/**
 * Rectángulo por tres puntos: dos toques marcan un lado (con distancia y rumbo si se quiere) y el
 * tercero el ancho, o el ancho escrito (el lado lo da el toque o el cursor).
 */
export class RectangleTool extends ShapeTool {
  readonly id = 'draw-rectangle' as const;
  private a: Position | null = null;
  private b: Position | null = null;
  private width: number | null = null;

  protected started(): boolean {
    return !!this.a;
  }

  protected reset(): void {
    this.a = this.b = this.hover = null;
  }

  removeLast(): void {
    if (this.b) this.b = null;
    else this.a = null;
    this.changed();
  }

  /** Ancho con signo (positivo a la izquierda del lado) según el lado en que está `side`. */
  private ring(side: Position | null): Position[] | null {
    if (!this.a || !this.b) return null;
    try {
      if (this.width && side) return rectangleFrom(this.a, this.b, null, isLeft(this.a, this.b, side) ? this.width : -this.width);
      return side ? rectangleFrom(this.a, this.b, side) : null;
    } catch {
      return null;
    }
  }

  onClick(e: ToolPointerEvent): void {
    if (!this.a) {
      if (!this.ctx.drawTarget('Polygon')) return;
      this.a = [...e.coord];
    } else if (!this.b) this.addVertex(e.coord);
    else {
      const ring = this.ring(e.coord);
      if (ring && haversine(ring[1]!, ring[2]!) > 1e-6) this.commit(ring, tr('core.tool.draw-rectangle'));
      return;
    }
    this.changed();
  }

  numericAnchor() {
    return this.a && !this.b ? { anchor: this.a, azimuth: this.hover ? azimuth(this.a, this.hover) : null, previous: null } : null;
  }

  addVertex(coord: Position): void {
    if (!this.a) return;
    if (haversine(this.a, coord) < 1e-6) return;
    this.b = [...coord];
    this.changed();
  }

  apply(): void {
    const ring = this.ring(this.hover ?? this.b);
    if (ring) this.commit(ring, tr('core.tool.draw-rectangle'));
  }

  overlay(): Feature[] {
    const out: Feature[] = [];
    if (this.a && !this.b && this.hover) out.push(line([this.a, this.hover], 'sketch-line'));
    const ring = this.ring(this.hover);
    if (ring) out.push(...ringFeatures(ring));
    for (const p of [this.a, this.b]) if (p) out.push(pt(p, { kind: 'sketch-vertex' }));
    return out;
  }

  inputs(): ToolInput[] {
    return [{ id: 'width', kind: 'number', label: tr('core.cad.width'), unit: 'm', value: this.width, placeholder: tr('core.cad.width.tap') }];
  }

  setInput(id: string, value: number | boolean | null): void {
    if (id === 'width') this.width = typeof value === 'number' && value > 0 ? value : null;
    this.changed();
  }

  editState() {
    const hint = !this.a ? tr('core.hint.rect.first') : !this.b ? tr('core.hint.rect.second') : this.width ? tr('core.hint.rect.side') : tr('core.hint.rect.width');
    return { hint, sketchVertices: (this.a ? 1 : 0) + (this.b ? 1 : 0), canCancel: !!this.a, canApply: !!this.b && !!this.width };
  }
}

/** Si `p` está a la izquierda de la recta `a`→`b` (en lon/lat basta para el signo). */
function isLeft(a: Position, b: Position, p: Position): boolean {
  return (b[0]! - a[0]!) * (p[1]! - a[1]!) - (b[1]! - a[1]!) * (p[0]! - a[0]!) > 0;
}

/** Círculo por centro y radio: un toque en el centro y otro en el borde (o el radio escrito). */
export class CircleTool extends ShapeTool {
  readonly id = 'draw-circle' as const;
  private center: Position | null = null;
  private radius: number | null = null;

  protected started(): boolean {
    return !!this.center;
  }

  protected reset(): void {
    this.center = this.hover = null;
  }

  removeLast(): void {
    this.center = null;
    this.changed();
  }

  onClick(e: ToolPointerEvent): void {
    if (!this.center) {
      if (!this.ctx.drawTarget('Polygon')) return;
      if (this.radius) {
        this.commit(circleRing(e.coord, this.radius), tr('core.tool.draw-circle'));
        return;
      }
      this.center = [...e.coord];
      this.changed();
      return;
    }
    this.addVertex(e.coord);
  }

  numericAnchor() {
    return this.center ? { anchor: this.center, azimuth: this.hover ? azimuth(this.center, this.hover) : 90, previous: null } : null;
  }

  addVertex(coord: Position): void {
    if (!this.center) return;
    const r = haversine(this.center, coord);
    if (r < 0.01) return;
    this.commit(circleRing(this.center, r), tr('core.tool.draw-circle'));
  }

  overlay(): Feature[] {
    const out: Feature[] = [];
    if (this.center) {
      const r = this.hover ? haversine(this.center, this.hover) : 0;
      if (r > 0.01) out.push(...ringFeatures(circleRing(this.center, r)), line([this.center, this.hover!], 'guide'));
      out.push(pt(this.center, { kind: 'sketch-vertex' }));
    } else if (this.hover && this.radius) out.push(...ringFeatures(circleRing(this.hover, this.radius)));
    return out;
  }

  inputs(): ToolInput[] {
    return [{ id: 'radius', kind: 'number', label: tr('core.cad.radius'), unit: 'm', value: this.radius, placeholder: tr('core.cad.radius.tap') }];
  }

  setInput(id: string, value: number | boolean | null): void {
    if (id === 'radius') this.radius = typeof value === 'number' && value > 0 ? value : null;
    this.changed();
  }

  editState() {
    const r = this.center && this.hover ? haversine(this.center, this.hover) : null;
    const hint = !this.center ? (this.radius ? tr('core.hint.circle.place', { radius: fmt(this.radius) }) : tr('core.hint.circle.center')) : r ? tr('core.hint.circle.radius', { radius: fmt(r) }) : tr('core.hint.circle.edge');
    return { hint, sketchVertices: this.center ? 1 : 0, canCancel: !!this.center };
  }
}
