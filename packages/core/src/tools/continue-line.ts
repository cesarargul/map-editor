import type { Feature, Geometry, Position } from 'geojson';
import { dedupeConsecutive, getVertices, type VertexPath } from '../geom/coords.js';
import { azimuth } from '../geom/geodesy.js';
import type { FeatureRef } from '../types.js';
import { activeLayerAvailability, isLineGeometry } from './common.js';
import { pt, type SnapRequest, type Tool, type ToolContext, type ToolPointerEvent } from './tool.js';
import { tr } from '../messages/index.js';

/** Distancia (px) para tocar un extremo: generosa, porque en el móvil se toca con el dedo. */
const ENDPOINT_TOL = 22;

interface Target extends FeatureRef {
  /** Ruta de la parte (línea) que se continúa: `[]` en LineString, `[i]` en MultiLineString. */
  part: number[];
  /** Se continúa desde el primer vértice (si no, desde el último). */
  atStart: boolean;
  /** Extremo desde el que se continúa. */
  anchor: Position;
}

const isLine = isLineGeometry;

/** Geometría de la línea con los vértices añadidos en uno de sus extremos (al principio, en orden inverso). */
export function continuedGeometry(g: Geometry, part: number[], atStart: boolean, added: Position[]): Geometry {
  const extend = (coords: Position[]) => (atStart ? [...added.slice().reverse(), ...coords] : [...coords, ...added]);
  if (g.type === 'LineString') return { type: 'LineString', coordinates: dedupeConsecutive(extend(g.coordinates)) };
  if (g.type === 'MultiLineString') {
    return { type: 'MultiLineString', coordinates: g.coordinates.map((c, i) => (i === part[0] ? dedupeConsecutive(extend(c)) : c)) };
  }
  return g;
}

/**
 * Continuar una línea desde uno de sus extremos:
 * 1) toca la línea (o usa la seleccionada), 2) toca el extremo, 3) toca para añadir vértices (con
 * snap y Z como al dibujar) y termina con doble clic, Intro o «Aplicar».
 */
export class ContinueLineTool implements Tool {
  readonly id = 'continue-line' as const;
  private ctx!: ToolContext;
  private target: Target | null = null;
  private added: Position[] = [];
  private hover: Position | null = null;
  private lastClick: { x: number; y: number; t: number } | null = null;

  activate(ctx: ToolContext): void {
    this.ctx = ctx;
    this.reset();
  }

  deactivate(): void {
    this.reset();
    this.ctx?.redraw();
  }

  availability(ctx: ToolContext): string | null {
    return activeLayerAvailability(ctx, ['LineString']);
  }

  snapRequest(): SnapRequest | null {
    return this.target ? { editingLayerId: this.target.layerId } : null;
  }

  /** Línea candidata: la seleccionada, si es una sola línea editable. */
  private candidate(): (FeatureRef & { geometry: Geometry }) | null {
    const sel = this.ctx.getSelection();
    if (sel.length !== 1) return null;
    const r = sel[0]!;
    const g = this.ctx.store.getFeature(r.layerId, r.featureId)?.geometry;
    return isLine(g) && this.ctx.isEditable(r.layerId) ? { ...r, geometry: g } : null;
  }

  /** Extremo de la línea indicada bajo el punto (el más cercano), o `null`. */
  private endpointAt(ref: FeatureRef & { geometry: Geometry }, point: { x: number; y: number }): Target | null {
    let best: { path: VertexPath; coord: Position; d: number } | null = null;
    for (const v of getVertices(ref.geometry)) {
      if (!v.isEndpoint) continue;
      const p = this.ctx.projector.project(v.coord);
      const d = Math.hypot(p.x - point.x, p.y - point.y);
      if (d <= ENDPOINT_TOL && (!best || d < best.d)) best = { path: v.path, coord: v.coord, d };
    }
    if (!best) return null;
    const index = best.path[best.path.length - 1]!;
    return { layerId: ref.layerId, featureId: ref.featureId, part: best.path.slice(0, -1), atStart: index === 0, anchor: best.coord };
  }

  onPointerMove(e: ToolPointerEvent): void {
    if (!this.target) return;
    this.hover = e.coord;
    this.ctx.redraw();
  }

  onClick(e: ToolPointerEvent): void {
    const now = Date.now();
    const prev = this.lastClick;
    this.lastClick = { x: e.point.x, y: e.point.y, t: now };
    if (prev && now - prev.t < 600 && Math.hypot(prev.x - e.point.x, prev.y - e.point.y) < 6) return; // segundo clic de un doble clic

    if (this.target) {
      this.added.push([...e.coord]);
      this.changed();
      return;
    }
    // Elegir el extremo de la línea seleccionada…
    const cand = this.candidate();
    const end = cand && this.endpointAt(cand, e.point);
    if (end) {
      this.start(end);
      return;
    }
    // …o elegir otra línea (y, si se ha tocado justo un extremo, empezar ya)
    for (const hit of this.ctx.hitTest(e.point, 6)) {
      const g = this.ctx.store.getFeature(hit.layerId, hit.featureId)?.geometry;
      if (!isLine(g) || !this.ctx.isEditable(hit.layerId)) continue;
      this.ctx.setSelection([hit]);
      const direct = this.endpointAt({ ...hit, geometry: g }, e.point);
      if (direct) this.start(direct);
      else this.changed();
      return;
    }
    this.ctx.message('info', tr(cand ? 'core.continue.tapEnd' : 'core.continue.tapLine'));
  }

  onDoubleClick(e: ToolPointerEvent): void {
    e.preventDefault();
    if (this.target) this.apply();
  }

  onKeyDown(e: KeyboardEvent): boolean {
    switch (e.key) {
      case 'Enter':
        if (!this.target) return false;
        this.apply();
        return true;
      case 'Escape':
        if (this.target) this.cancelOperation();
        else this.ctx.setTool('select');
        return true;
      case 'Backspace':
        if (!this.added.length) return false;
        this.removeLast();
        return true;
      default:
        return false;
    }
  }

  private start(t: Target): void {
    this.target = t;
    this.added = [];
    this.hover = null;
    this.changed();
  }

  /** Aplica los vértices añadidos a la línea (una operación que se deshace de una vez). */
  apply(): void {
    const t = this.target;
    if (!t) return;
    const added = dedupeConsecutive(this.added);
    if (!added.length) {
      this.ctx.message('warning', tr('core.continue.addVertex'));
      return;
    }
    const g = this.ctx.store.getFeature(t.layerId, t.featureId)?.geometry;
    if (!g) return;
    this.ctx.applyEdit({ label: tr('core.tool.continue-line'), update: [{ layerId: t.layerId, featureId: t.featureId, geometry: continuedGeometry(g, t.part, t.atStart, added) }] });
    this.reset();
    this.changed();
  }

  /** Descarta los vértices añadidos (la línea sigue seleccionada para elegir otro extremo). */
  cancelOperation(): void {
    this.reset();
    this.changed();
  }

  numericAnchor(): { anchor: Position; azimuth: number | null; previous: Position | null } | null {
    const t = this.target;
    if (!t) return null;
    const anchor = this.added[this.added.length - 1] ?? t.anchor;
    const prev = this.added.length > 1 ? this.added[this.added.length - 2]! : this.added.length === 1 ? t.anchor : this.lineNeighbour(t);
    const dir = this.hover && (this.hover[0] !== anchor[0] || this.hover[1] !== anchor[1]) ? azimuth(anchor, this.hover) : prev ? azimuth(prev, anchor) : null;
    return { anchor, azimuth: dir, previous: prev };
  }

  /** Vértice de la línea junto al extremo desde el que se continúa (para seguir su dirección). */
  private lineNeighbour(t: Target): Position | null {
    const g = this.ctx.store.getFeature(t.layerId, t.featureId)?.geometry;
    const coords = g?.type === 'LineString' ? g.coordinates : g?.type === 'MultiLineString' ? g.coordinates[t.part[0]!] : undefined;
    if (!coords || coords.length < 2) return null;
    return (t.atStart ? coords[1] : coords[coords.length - 2]) ?? null;
  }

  addVertex(coord: Position): void {
    if (!this.target) return;
    this.added.push([...coord]);
    this.changed();
  }

  removeLast(): void {
    if (!this.added.length) return;
    this.added.pop();
    this.changed();
  }

  overlay(): Feature[] {
    const out: Feature[] = [];
    const t = this.target;
    if (t) {
      const pts = [t.anchor, ...this.added, ...(this.hover ? [this.hover] : [])];
      if (pts.length >= 2) out.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: pts }, properties: { kind: 'sketch-line' } });
      out.push(pt(t.anchor, { kind: 'vertex', endpoint: true, active: true }));
      this.added.forEach((c) => out.push(pt(c, { kind: 'sketch-vertex' })));
      return out;
    }
    // Extremos elegibles de la línea seleccionada
    const cand = this.candidate();
    if (cand) for (const v of getVertices(cand.geometry)) if (v.isEndpoint) out.push(pt(v.coord, { kind: 'vertex', endpoint: true }));
    return out;
  }

  cursor(): string {
    return this.target ? 'crosshair' : '';
  }

  editState() {
    const t = this.target;
    const hint = !t
      ? this.candidate()
        ? tr('core.hint.continue.end')
        : tr('core.hint.continue.line')
      : this.added.length
        ? tr('core.hint.continue.more')
        : tr('core.hint.continue.add');
    return { hint, canApply: !!t && this.added.length > 0, canCancel: !!t, sketchVertices: this.added.length };
  }

  private changed(): void {
    this.ctx.redraw();
    this.ctx.stateChanged();
  }

  private reset(): void {
    this.target = null;
    this.added = [];
    this.hover = null;
    this.lastClick = null;
  }
}
