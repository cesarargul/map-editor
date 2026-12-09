import type { Feature, Position } from 'geojson';
import { pt, type Tool, type ToolContext, type ToolPointerEvent } from './tool.js';
import { tr } from '../messages/index.js';

/**
 * Información: toca el mapa para consultar las capas WMS y WMTS visibles en ese punto
 * (GetFeatureInfo). Los resultados los muestra la interfaz al recibir el evento `feature-info`.
 */
export class InfoTool implements Tool {
  readonly id = 'info' as const;
  private ctx!: ToolContext;
  private point: Position | null = null;

  activate(ctx: ToolContext): void {
    this.ctx = ctx;
    this.point = null;
  }

  deactivate(): void {
    this.point = null;
    this.ctx?.redraw();
  }

  snapRequest(): null {
    return null;
  }

  onClick(e: ToolPointerEvent): void {
    this.point = [e.lngLat[0]!, e.lngLat[1]!];
    this.ctx.redraw();
    this.ctx.identify(this.point);
  }

  onKeyDown(e: KeyboardEvent): boolean {
    if (e.key !== 'Escape') return false;
    this.ctx.setTool('select');
    return true;
  }

  /** Quita la marca del punto consultado. */
  clear(): void {
    this.point = null;
    this.ctx?.redraw();
  }

  overlay(): Feature[] {
    return this.point ? [pt(this.point, { kind: 'vertex', active: true })] : [];
  }

  cursor(): string {
    return 'help';
  }

  editState() {
    return { hint: tr('core.hint.info') };
  }
}
