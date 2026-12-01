import type { Feature, Geometry, Position } from 'geojson';
import { splitLine } from '../edit/split.js';
import { lerpCoord } from '../snapping/snapper.js';
import type { FeatureRef } from '../types.js';
import { activeLayerAvailability, isLineGeometry, nearestOnLine, type LineHit } from './common.js';
import { pt, type SnapRequest, type Tool, type ToolContext, type ToolPointerEvent } from './tool.js';

/**
 * Distancia (px) a la línea para dividirla (la entidad ya la ha elegido la selección, con tolerancia
 * mayor en táctil) y a un vértice para cortar justo por él (el snap a vértice también lo consigue).
 */
const LINE_TOL = 14;
const VERTEX_TOL = 9;

interface Candidate extends FeatureRef {
  geometry: Geometry;
  hit: LineHit;
  /** Punto de corte (lon, lat[, z]). */
  point: Position;
}

/**
 * Dividir línea: toca una línea donde quieras cortarla. Se divide en dos entidades; la nueva copia los
 * atributos. Cerca de un vértice se corta por él; si no, se crea un vértice con la Z interpolada.
 */
export class SplitLineTool implements Tool {
  readonly id = 'split-line' as const;
  private ctx!: ToolContext;
  private hover: Candidate | null = null;

  activate(ctx: ToolContext): void {
    this.ctx = ctx;
    this.hover = null;
  }

  deactivate(): void {
    this.hover = null;
    this.ctx?.redraw();
  }

  availability(ctx: ToolContext): string | null {
    return activeLayerAvailability(ctx, ['LineString']);
  }

  snapRequest(): SnapRequest {
    return { editingLayerId: this.ctx.activeLayerId() };
  }

  /** Línea editable bajo el punto y dónde se cortaría. Con snap a un vértice o arista se usa su posición. */
  private candidateAt(e: ToolPointerEvent): Candidate | null {
    const point = e.snap ? this.ctx.projector.project(e.snap.coord) : e.point;
    const refs = this.ctx.hitTest(e.point, 6);
    let best: Candidate | null = null;
    for (const r of refs) {
      if (!this.ctx.isEditable(r.layerId)) continue;
      const g = this.ctx.store.getFeature(r.layerId, r.featureId)?.geometry;
      if (!isLineGeometry(g)) continue;
      const hit = nearestOnLine(g, this.ctx.projector, point);
      if (!hit || hit.dist > LINE_TOL * 3 || (best && hit.dist >= best.hit.dist)) continue;
      const coords = g.type === 'LineString' ? g.coordinates : g.coordinates[hit.part[0]!]!;
      // Cortar por un vértice si está cerca
      const a = this.ctx.projector.project(coords[hit.seg]!);
      const b = this.ctx.projector.project(coords[hit.seg + 1]!);
      if (Math.hypot(a.x - point.x, a.y - point.y) <= VERTEX_TOL) hit.t = 0;
      else if (Math.hypot(b.x - point.x, b.y - point.y) <= VERTEX_TOL) hit.t = 1;
      const at = hit.t <= 0 ? coords[hit.seg]! : hit.t >= 1 ? coords[hit.seg + 1]! : lerpCoord(coords[hit.seg]!, coords[hit.seg + 1]!, hit.t, true);
      best = { ...r, geometry: g, hit, point: at };
    }
    return best;
  }

  onPointerMove(e: ToolPointerEvent): void {
    this.hover = this.candidateAt(e);
    this.ctx.redraw();
  }

  onClick(e: ToolPointerEvent): void {
    const c = this.candidateAt(e);
    if (!c) {
      this.ctx.message('info', 'Toca una línea de una capa editable donde quieras dividirla.');
      return;
    }
    const parts = splitLine(c.geometry, c.hit.part, c.hit.seg, c.hit.t);
    if (!parts) {
      this.ctx.message('warning', 'Ese punto es un extremo de la línea: toca más hacia dentro para dividirla.');
      return;
    }
    const props = this.ctx.store.getFeature(c.layerId, c.featureId)?.properties ?? {};
    this.ctx.applyEdit({
      label: 'Dividir línea',
      update: [{ layerId: c.layerId, featureId: c.featureId, geometry: parts[0] }],
      add: [{ layerId: c.layerId, geometry: parts[1], properties: { ...props } }],
    });
    this.hover = null;
    this.ctx.redraw();
    this.ctx.stateChanged();
  }

  onKeyDown(e: KeyboardEvent): boolean {
    if (e.key !== 'Escape') return false;
    this.ctx.setTool('select');
    return true;
  }

  overlay(): Feature[] {
    return this.hover ? [pt(this.hover.point, { kind: 'vertex', active: true, endpoint: true })] : [];
  }

  cursor(): string {
    return this.hover ? 'crosshair' : '';
  }

  editState() {
    return { hint: 'Toca una línea donde quieras dividirla' };
  }
}
