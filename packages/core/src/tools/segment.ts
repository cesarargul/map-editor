import type { Feature, Polygon, Position } from 'geojson';
import { tr } from '../messages/index.js';
import { activeLayerAvailability } from './common.js';
import { pt, type SnapRequest, type Tool, type ToolContext, type ToolInput, type ToolPointerEvent } from './tool.js';

/**
 * «Recortar de la imagen»: cada toque en la ortofoto añade un punto dentro del objeto (o, con
 * «Quitar zona» o Alt, fuera de él) y un modelo de recorte (tipo SAM) propone su contorno; *Aplicar*
 * lo crea como polígono en la capa activa (un paso de deshacer, con nodos en los cruces).
 */
export class SegmentTool implements Tool {
  readonly id = 'segment' as const;
  private ctx!: ToolContext;
  private points: Array<{ coord: Position; positive: boolean }> = [];
  private result: Polygon | null = null;
  /** Recorte en curso y número del último pedido (los anteriores se descartan al llegar). */
  private busy = false;
  private seq = 0;
  private negative = false;
  private square = true;
  private tolerance: number | null = null;

  activate(ctx: ToolContext): void {
    this.ctx = ctx;
    this.reset();
  }

  deactivate(): void {
    this.reset();
    this.ctx?.redraw();
  }

  availability(ctx: ToolContext): string | null {
    return ctx.segmentAvailability() ?? activeLayerAvailability(ctx, ['Polygon']);
  }

  snapRequest(): SnapRequest | null {
    return null;
  }

  onClick(e: ToolPointerEvent): void {
    if (this.busy || !this.ctx.drawTarget('Polygon')) return;
    this.points.push({ coord: [...e.lngLat], positive: !(this.negative || e.altKey) });
    void this.run();
  }

  onKeyDown(e: KeyboardEvent): boolean {
    if (e.key === 'Escape') {
      if (this.points.length) this.cancelOperation();
      else this.ctx.setTool('select');
      return true;
    }
    if (e.key === 'Backspace' && this.points.length) {
      this.removeLast();
      return true;
    }
    if (e.key === 'Enter' && this.result) {
      this.apply();
      return true;
    }
    return false;
  }

  cursor(): string {
    return this.busy ? 'progress' : 'crosshair';
  }

  removeLast(): void {
    if (this.busy) return;
    this.points.pop();
    if (this.points.some((p) => p.positive)) void this.run();
    else {
      this.result = null;
      this.changed();
    }
  }

  cancelOperation(): void {
    this.reset();
    this.changed();
  }

  apply(): void {
    const layerId = this.ctx.drawTarget('Polygon');
    if (!this.result || !layerId || this.busy) return;
    const refs = this.ctx.applyEdit({ label: tr('core.tool.segment'), add: [{ layerId, geometry: this.result, properties: {} }] });
    this.reset();
    const ref = refs[0];
    if (ref) this.ctx.created(ref, { gps: false });
    this.changed();
  }

  overlay(): Feature[] {
    const out: Feature[] = [];
    if (this.result) {
      out.push({ type: 'Feature', geometry: this.result, properties: { kind: 'sketch-fill' } });
      for (const ring of this.result.coordinates) out.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: ring }, properties: { kind: 'sketch-line' } });
    }
    // Dentro: relleno azul; zona que se quita: borde rojo
    for (const p of this.points) out.push(pt(p.coord, p.positive ? { kind: 'sketch-vertex', active: true } : { kind: 'sketch-vertex', endpoint: true }));
    return out;
  }

  inputs(): ToolInput[] {
    return [
      { id: 'negative', kind: 'toggle', label: tr('core.segment.negative'), value: this.negative },
      { id: 'square', kind: 'toggle', label: tr('core.segment.square'), value: this.square },
      { id: 'tolerance', kind: 'number', label: tr('core.segment.tolerance'), unit: 'm', value: this.tolerance, placeholder: tr('core.segment.tolerance.auto') },
    ];
  }

  setInput(id: string, value: number | boolean | null): void {
    if (id === 'negative') this.negative = value === true;
    else if (id === 'square') this.square = value === true;
    else if (id === 'tolerance') this.tolerance = typeof value === 'number' && value > 0 ? value : null;
    // Los cambios de forma se aplican al contorno propuesto
    if ((id === 'square' || id === 'tolerance') && this.points.some((p) => p.positive)) void this.run();
    else this.changed();
  }

  editState() {
    const hint = this.busy ? tr('core.segment.hint.running') : !this.points.length ? tr('core.segment.hint.first') : this.negative ? tr('core.segment.hint.negative') : tr('core.segment.hint.more');
    return { hint, sketchVertices: this.points.length, canCancel: this.points.length > 0, canApply: !!this.result && !this.busy };
  }

  private async run(): Promise<void> {
    if (!this.points.some((p) => p.positive)) {
      this.ctx.message('info', tr('core.segment.noPoint'));
      this.points.pop();
      this.changed();
      return;
    }
    const run = ++this.seq;
    this.busy = true;
    this.changed();
    try {
      const r = await this.ctx.segment(
        this.points.map((p) => ({ lngLat: p.coord, positive: p.positive })),
        { square: this.square, tolerance: this.tolerance },
      );
      if (run !== this.seq) return;
      this.result = r.polygon;
      if (r.touchesEdge) this.ctx.message('info', tr('core.segment.edge'));
    } catch (err) {
      if (run !== this.seq) return;
      // El último toque no sirve: se quita y se conserva el contorno anterior
      this.points.pop();
      this.ctx.message('warning', err instanceof Error ? err.message : String(err));
    } finally {
      if (run === this.seq) this.busy = false;
      this.changed();
    }
  }

  private reset(): void {
    this.points = [];
    this.result = null;
    this.busy = false;
    this.seq++;
  }

  private changed(): void {
    this.ctx.redraw();
    this.ctx.stateChanged();
  }
}
