import type { Feature, Geometry, Position } from 'geojson';
import { dedupeConsecutive } from '../geom/coords.js';
import { azimuth } from '../geom/geodesy.js';
import type { GeometryKind } from '../types.js';
import { pt, type SnapRequest, type Tool, type ToolContext, type ToolPointerEvent, type ToolId } from './tool.js';
import { tr } from '../messages/index.js';

type Kind = Exclude<GeometryKind, 'Mixed'>;

const TOOL_KIND: Record<string, Kind> = { 'draw-point': 'Point', 'draw-line': 'LineString', 'draw-polygon': 'Polygon' };
const LABEL = { Point: 'core.tool.draw-point', LineString: 'core.tool.draw-line', Polygon: 'core.tool.draw-polygon' } as const satisfies Record<Kind, string>;

/**
 * Dibujo de puntos, líneas y polígonos.
 * Clic añade vértice · doble clic o Intro termina · Retroceso quita el último · Esc cancela.
 * En polígonos, clic sobre el primer vértice cierra.
 */
export class DrawTool implements Tool {
  readonly kind: Kind;
  private ctx!: ToolContext;
  private coords: Position[] = [];
  private hover: Position | null = null;
  private layerId: string | null = null;
  /** Algún vértice del boceto viene del GPS. */
  private fromGps = false;
  /** Último clic (en pantalla): el segundo clic de un doble clic no debe añadir otro vértice, aunque el snap lo haya movido. */
  private lastClick: { x: number; y: number; t: number } | null = null;

  constructor(readonly id: Extract<ToolId, 'draw-point' | 'draw-line' | 'draw-polygon'>) {
    this.kind = TOOL_KIND[id]!;
  }

  activate(ctx: ToolContext): void {
    this.ctx = ctx;
    this.reset();
    this.lastClick = null;
  }

  deactivate(): void {
    this.reset();
    this.ctx?.redraw();
  }

  snapRequest(): SnapRequest {
    return { editingLayerId: this.layerId ?? this.ctx.activeLayerId() };
  }

  onPointerMove(e: ToolPointerEvent): void {
    this.hover = e.coord;
    this.ctx.redraw();
  }

  onClick(e: ToolPointerEvent): void {
    const layerId = this.layerId ?? this.ctx.drawTarget(this.kind);
    if (!layerId) return;
    this.layerId = layerId;
    const now = Date.now();
    const prev = this.lastClick;
    this.lastClick = { x: e.point.x, y: e.point.y, t: now };
    if (prev && now - prev.t < 600 && dist(prev, e.point) < 6) return; // segundo clic de un doble clic
    // La Z solo viene del snap; se completa de forma coherente al confirmar la geometría
    const coord = [...e.coord];

    if (this.kind === 'Point') {
      this.commit({ type: 'Point', coordinates: coord });
      return;
    }
    const last = this.coords[this.coords.length - 1];
    if (last && dist(this.ctx.projector.project(last), e.point) < 3) return; // segundo clic del doble clic
    if (this.kind === 'Polygon' && this.coords.length >= 3) {
      const first = this.ctx.projector.project(this.coords[0]!);
      if (dist(first, e.point) < 8) {
        this.finish();
        return;
      }
    }
    this.coords.push(coord);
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
        if (this.coords.length) this.cancel();
        else this.ctx.setTool('select');
        return true;
      case 'Backspace':
        if (!this.coords.length) return false;
        this.removeLast();
        return true;
      default:
        return false;
    }
  }

  overlay(): Feature[] {
    const out: Feature[] = [];
    const pts = this.hover ? [...this.coords, this.hover] : this.coords;
    if (this.kind === 'Polygon' && pts.length >= 3) {
      out.push({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [[...pts, pts[0]!]] }, properties: { kind: 'sketch-fill' } });
      out.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: [...pts, pts[0]!] }, properties: { kind: 'sketch-line' } });
    } else if (pts.length >= 2) {
      out.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: pts }, properties: { kind: 'sketch-line' } });
    }
    this.coords.forEach((c, i) => out.push(pt(c, { kind: 'sketch-vertex', endpoint: i === 0 })));
    return out;
  }

  cursor(): string {
    return 'crosshair';
  }

  editState() {
    const n = this.coords.length;
    return { sketchVertices: n, canFinish: this.kind === 'Polygon' ? n >= 3 : this.kind === 'LineString' && n >= 2 };
  }

  numericAnchor(): { anchor: Position; azimuth: number | null; previous: Position | null } | null {
    if (this.kind === 'Point' || !this.coords.length) return null;
    const anchor = this.coords[this.coords.length - 1]!;
    const prev = this.coords[this.coords.length - 2];
    const dir = this.hover && (this.hover[0] !== anchor[0] || this.hover[1] !== anchor[1]) ? azimuth(anchor, this.hover) : prev ? azimuth(prev, anchor) : null;
    return { anchor, azimuth: dir, previous: prev ?? null };
  }

  addVertex(coord: Position): void {
    if (this.kind === 'Point' || !this.coords.length) return;
    this.coords.push([...coord]);
    this.changed();
  }

  /**
   * Añade una posición del GPS: en puntos crea la entidad; en líneas y polígonos añade un vértice
   * (empieza el boceto si no lo hay). Devuelve `false` si no hay capa donde dibujar.
   */
  addPosition(coord: Position): boolean {
    const layerId = this.layerId ?? this.ctx.drawTarget(this.kind);
    if (!layerId) return false;
    this.layerId = layerId;
    this.fromGps = true;
    if (this.kind === 'Point') {
      this.commit({ type: 'Point', coordinates: [...coord] });
      return true;
    }
    this.coords.push([...coord]);
    this.changed();
    return true;
  }

  /** Último vértice del boceto (o `null`). */
  lastVertex(): Position | null {
    return this.coords[this.coords.length - 1] ?? null;
  }

  /** Quita el último vértice del boceto. */
  removeLast(): void {
    if (!this.coords.length) return;
    this.coords.pop();
    this.changed();
  }

  /** Descarta el boceto. */
  cancel(): void {
    this.reset();
    this.changed();
  }

  private changed(): void {
    this.ctx.redraw();
    this.ctx.stateChanged();
  }

  finish(): void {
    // Nunca dejar vértices consecutivos repetidos (p. ej. por clics muy seguidos enganchados al mismo punto)
    this.coords = dedupeConsecutive(this.coords);
    if (this.kind === 'LineString' && this.coords.length >= 2) {
      this.commit({ type: 'LineString', coordinates: this.coords });
    } else if (this.kind === 'Polygon' && this.coords.length >= 3) {
      this.commit({ type: 'Polygon', coordinates: [[...this.coords, [...this.coords[0]!]]] });
    } else if (this.coords.length) {
      this.ctx.message('warning', tr(this.kind === 'Polygon' ? 'core.draw.polygonMin' : 'core.draw.lineMin'));
    }
  }

  private commit(geometry: Geometry): void {
    const layerId = this.layerId;
    if (!layerId) return;
    const finalGeometry = this.ctx.finalizeGeometry(layerId, geometry);
    const id = this.ctx.store.transact(tr(LABEL[this.kind]), (tx) => tx.add(layerId, finalGeometry, {}));
    const ref = { layerId, featureId: id };
    const gps = this.fromGps;
    this.ctx.setSelection([ref]);
    this.reset();
    this.ctx.created(ref, { gps });
    this.changed();
  }

  private reset(): void {
    this.coords = [];
    this.hover = null;
    this.layerId = null;
    this.fromGps = false;
  }
}

const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);
