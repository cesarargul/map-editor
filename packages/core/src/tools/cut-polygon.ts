import type { Feature, Geometry, Position } from 'geojson';
import { cutPolygon } from '../edit/cut.js';
import { dedupeConsecutive } from '../geom/coords.js';
import type { FeatureRef } from '../types.js';
import { activeLayerAvailability } from './common.js';
import { pt, type SnapRequest, type Tool, type ToolContext, type ToolPointerEvent } from './tool.js';

const isPolygon = (g: Geometry | null | undefined) => g?.type === 'Polygon' || g?.type === 'MultiPolygon';

/**
 * Cortar polígono: elige el polígono (tocándolo, o el seleccionado) y dibuja una línea que lo
 * atraviese (con snap). Al aplicar, cada trozo pasa a ser una entidad con los mismos atributos (en
 * un multipolígono, una entidad por cada lado del corte).
 */
export class CutPolygonTool implements Tool {
  readonly id = 'cut-polygon' as const;
  private ctx!: ToolContext;
  private line: Position[] = [];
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
    return activeLayerAvailability(ctx, ['Polygon']);
  }

  /** Polígono que se corta: el seleccionado, si es uno solo y editable. */
  private target(): (FeatureRef & { geometry: Geometry }) | null {
    const sel = this.ctx.getSelection();
    if (sel.length !== 1) return null;
    const r = sel[0]!;
    const g = this.ctx.store.getFeature(r.layerId, r.featureId)?.geometry;
    return g && isPolygon(g) && this.ctx.isEditable(r.layerId) ? { ...r, geometry: g } : null;
  }

  snapRequest(): SnapRequest | null {
    const t = this.target();
    return t ? { editingLayerId: t.layerId } : null;
  }

  onPointerMove(e: ToolPointerEvent): void {
    if (!this.target()) return;
    this.hover = e.coord;
    this.ctx.redraw();
  }

  onClick(e: ToolPointerEvent): void {
    const now = Date.now();
    const prev = this.lastClick;
    this.lastClick = { x: e.point.x, y: e.point.y, t: now };
    if (prev && now - prev.t < 600 && Math.hypot(prev.x - e.point.x, prev.y - e.point.y) < 6) return; // segundo clic de un doble clic
    if (!this.target()) {
      const hit = this.ctx.hitTest(e.point, 4).find((r) => this.ctx.isEditable(r.layerId) && isPolygon(this.ctx.store.getFeature(r.layerId, r.featureId)?.geometry));
      if (hit) this.ctx.setSelection([hit]);
      else this.ctx.message('info', 'Toca el polígono que quieres cortar.');
      this.changed();
      return;
    }
    this.line.push([...e.coord]);
    this.changed();
  }

  onDoubleClick(e: ToolPointerEvent): void {
    e.preventDefault();
    if (this.line.length >= 2) this.apply();
  }

  onKeyDown(e: KeyboardEvent): boolean {
    switch (e.key) {
      case 'Enter':
        if (this.line.length < 2) return false;
        this.apply();
        return true;
      case 'Escape':
        if (this.line.length) this.cancelOperation();
        else this.ctx.setTool('select');
        return true;
      case 'Backspace':
        if (!this.line.length) return false;
        this.removeLast();
        return true;
      default:
        return false;
    }
  }

  apply(): void {
    const t = this.target();
    const line = dedupeConsecutive(this.line);
    if (!t || line.length < 2) return;
    const res = cutPolygon(t.geometry, line);
    if (!res) {
      this.ctx.message('warning', 'La línea de corte debe atravesar el polígono de lado a lado.');
      return;
    }
    // Polígono: un trozo por entidad. Multipolígono: una entidad por cada lado del corte.
    const pieces: Geometry[] =
      t.geometry.type === 'Polygon' ? [...res.sideA, ...res.sideB] : [res.sideA, res.sideB].map((side) => (side.length === 1 ? side[0]! : { type: 'MultiPolygon', coordinates: side.flatMap((g) => (g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [])) }));
    const props = this.ctx.store.getFeature(t.layerId, t.featureId)?.properties ?? {};
    const [first, ...rest] = pieces;
    this.ctx.applyEdit({
      label: `Cortar polígono en ${pieces.length}`,
      update: [{ layerId: t.layerId, featureId: t.featureId, geometry: first! }],
      add: rest.map((geometry) => ({ layerId: t.layerId, geometry, properties: { ...props } })),
    });
    this.reset();
    this.changed();
  }

  cancelOperation(): void {
    this.reset();
    this.changed();
  }

  removeLast(): void {
    if (!this.line.length) return;
    this.line.pop();
    this.changed();
  }

  overlay(): Feature[] {
    const out: Feature[] = [];
    const pts = this.hover && this.line.length ? [...this.line, this.hover] : this.line;
    if (pts.length >= 2) out.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: pts }, properties: { kind: 'sketch-line' } });
    this.line.forEach((c) => out.push(pt(c, { kind: 'sketch-vertex' })));
    return out;
  }

  cursor(): string {
    return this.target() ? 'crosshair' : '';
  }

  editState() {
    const t = this.target();
    const n = this.line.length;
    const hint = !t ? 'Toca el polígono que quieres cortar' : n === 0 ? 'Dibuja una línea que atraviese el polígono: toca fuera, a un lado' : n === 1 ? 'Toca al otro lado del polígono' : 'Termina con Aplicar (o sigue añadiendo vértices)';
    return { hint, canApply: !!t && n >= 2, canCancel: n > 0, sketchVertices: n };
  }

  private changed(): void {
    this.ctx.redraw();
    this.ctx.stateChanged();
  }

  private reset(): void {
    this.line = [];
    this.hover = null;
    this.lastClick = null;
  }
}
