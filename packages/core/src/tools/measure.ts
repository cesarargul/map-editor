import type { Feature, Position } from 'geojson';
import { formatArea, formatLength, measurePath } from '../geom/measure.js';
import { pt, type SnapRequest, type Tool, type ToolContext, type ToolPointerEvent } from './tool.js';
import { tr } from '../messages/index.js';
import { formatNumber } from '../i18n.js';

/**
 * Medir: toca puntos (con snap; la Z la aporta el enganche) para medir la longitud en planta y en 3D
 * y, con 3 o más puntos, el área y el perímetro. Doble clic o Intro termina la medida (el siguiente
 * toque empieza otra). No modifica los datos.
 */
export class MeasureTool implements Tool {
  readonly id = 'measure' as const;
  private ctx!: ToolContext;
  private points: Position[] = [];
  private hover: Position | null = null;
  private done = false;
  private lastClick: { x: number; y: number; t: number } | null = null;

  activate(ctx: ToolContext): void {
    this.ctx = ctx;
    this.reset();
  }

  deactivate(): void {
    this.reset();
    this.ctx?.redraw();
  }

  snapRequest(): SnapRequest {
    return { editingLayerId: this.ctx.activeLayerId() };
  }

  onPointerMove(e: ToolPointerEvent): void {
    this.hover = this.done ? null : e.coord;
    this.ctx.redraw();
    if (this.points.length && !this.done) this.ctx.stateChanged(); // medida en vivo
  }

  onClick(e: ToolPointerEvent): void {
    const now = Date.now();
    const prev = this.lastClick;
    this.lastClick = { x: e.point.x, y: e.point.y, t: now };
    if (prev && now - prev.t < 600 && Math.hypot(prev.x - e.point.x, prev.y - e.point.y) < 6) return; // segundo clic de un doble clic
    if (this.done) {
      this.points = [];
      this.done = false;
    }
    this.points.push([...e.coord]);
    this.changed();
  }

  onDoubleClick(e: ToolPointerEvent): void {
    e.preventDefault();
    this.finish();
  }

  onKeyDown(e: KeyboardEvent): boolean {
    switch (e.key) {
      case 'Enter':
        this.finish();
        return true;
      case 'Escape':
        if (this.points.length) this.cancelOperation();
        else this.ctx.setTool('select');
        return true;
      case 'Backspace':
        if (!this.points.length) return false;
        this.removeLast();
        return true;
      default:
        return false;
    }
  }

  apply(): void {
    this.finish();
  }

  /** Termina la medida actual (queda en pantalla hasta el siguiente toque). */
  finish(): void {
    if (this.points.length < 2) return;
    this.done = true;
    this.hover = null;
    this.changed();
  }

  cancelOperation(): void {
    this.reset();
    this.changed();
  }

  removeLast(): void {
    if (!this.points.length) return;
    this.points.pop();
    this.done = false;
    this.changed();
  }

  /** Medida actual (incluye el tramo hasta el cursor mientras se mide). */
  measurement() {
    const pts = this.hover && !this.done ? [...this.points, this.hover] : this.points;
    return pts.length >= 2 ? measurePath(pts) : null;
  }

  overlay(): Feature[] {
    const out: Feature[] = [];
    const pts = this.hover && !this.done && this.points.length ? [...this.points, this.hover] : this.points;
    if (pts.length >= 3) out.push({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [[...pts, pts[0]!]] }, properties: { kind: 'sketch-fill' } });
    if (pts.length >= 2) out.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: pts }, properties: { kind: 'sketch-line' } });
    this.points.forEach((c, i) => out.push(pt(c, { kind: 'sketch-vertex', endpoint: i === 0 })));
    return out;
  }

  cursor(): string {
    return 'crosshair';
  }

  editState() {
    const m = this.measurement();
    let hint = tr('core.hint.measure');
    if (m) {
      const parts = [tr('core.hint.measure.length', { value: formatLength(m.length) })];
      if (m.length3d !== null && Math.abs(m.length3d - m.length) > 0.005) parts.push(`3D ${formatLength(m.length3d)}`);
      if (m.dz !== null && Math.abs(m.dz) > 0.005) parts.push(`ΔZ ${m.dz > 0 ? '+' : ''}${formatNumber(m.dz, { maximumFractionDigits: 2, minimumFractionDigits: 2 })} m`);
      if (m.area !== null) parts.push(tr('core.hint.measure.area', { value: formatArea(m.area) }), tr('core.hint.measure.perimeter', { value: formatLength(m.perimeter!) }));
      hint = parts.join(' · ');
    }
    return { hint, canApply: !this.done && this.points.length >= 2, applyLabel: tr('core.hint.finish'), canCancel: this.points.length > 0, sketchVertices: this.done ? 0 : this.points.length };
  }

  private changed(): void {
    this.ctx.redraw();
    this.ctx.stateChanged();
  }

  private reset(): void {
    this.points = [];
    this.hover = null;
    this.done = false;
    this.lastClick = null;
  }
}
