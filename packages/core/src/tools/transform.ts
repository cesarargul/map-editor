import type { Feature, Geometry, Position } from 'geojson';
import { bbox, fromMercator, mapCoords, toMercator } from '../geom/coords.js';
import type { FeatureRef } from '../types.js';
import { sameRef } from './select.js';
import { pt, type SnapRequest, type Tool, type ToolContext, type ToolPointerEvent } from './tool.js';
import { tr } from '../messages/index.js';
import { formatNumber } from '../i18n.js';

export type TransformMode = 'rotate' | 'scale';

/** Gira (grados, sentido antihorario) o escala una geometría respecto a un centro, en Web Mercator. Conserva la Z. */
export function transformGeometry2D(g: Geometry, center: Position, mode: TransformMode, value: number): Geometry {
  const c = toMercator(center);
  const cos = Math.cos((value * Math.PI) / 180);
  const sin = Math.sin((value * Math.PI) / 180);
  return mapCoords(g, (p) => {
    const m = toMercator(p);
    const dx = m[0]! - c[0]!;
    const dy = m[1]! - c[1]!;
    const x = mode === 'rotate' ? c[0]! + dx * cos - dy * sin : c[0]! + dx * value;
    const y = mode === 'rotate' ? c[1]! + dx * sin + dy * cos : c[1]! + dy * value;
    const out = fromMercator([x, y]);
    return p.length > 2 ? [out[0]!, out[1]!, p[2]!] : out;
  });
}

const key = (r: FeatureRef) => `${r.layerId}\u0000${r.featureId}`;
const fmtNum = (v: number, d: number) => formatNumber(v, { maximumFractionDigits: d, minimumFractionDigits: d });

/**
 * Rotar o escalar la selección arrastrando en el mapa alrededor de un centro (por defecto, el de la
 * selección; un toque en el mapa lo mueve, con snap). Se confirma con «Aplicar» o Intro; Mayús ajusta
 * el giro a múltiplos de 15° (o el factor a décimas).
 */
export class TransformTool implements Tool {
  private ctx!: ToolContext;
  private center: Position | null = null;
  /** Centro elegido por el usuario (si no, el de la selección). */
  private customCenter = false;
  /** Valor acumulado: grados o factor. */
  private value: number;
  private drag: { start: Position; base: number } | null = null;
  private cursorAt: Position | null = null;
  private refs: FeatureRef[] = [];
  private originals = new Map<string, Geometry>();

  constructor(readonly mode: TransformMode) {
    this.value = mode === 'rotate' ? 0 : 1;
  }

  get id(): 'rotate' | 'scale' {
    return this.mode;
  }

  activate(ctx: ToolContext): void {
    this.ctx = ctx;
    this.resetAll();
    this.syncSelection();
  }

  deactivate(): void {
    this.discardPreview();
    this.resetAll();
    this.ctx?.redraw();
  }

  availability(ctx: ToolContext): string | null {
    return ctx.store.getLayers().some((l) => l.editable && l.visible) ? null : tr('core.layer.noneEditable');
  }

  snapRequest(): SnapRequest | null {
    // Snap solo para colocar el centro (no mientras se arrastra)
    return this.drag ? null : { editingLayerId: this.refs[0]?.layerId ?? this.ctx.activeLayerId(), excludeFeatures: this.refs };
  }

  private get changedValue(): boolean {
    return this.mode === 'rotate' ? Math.abs(this.value) > 1e-9 : Math.abs(this.value - 1) > 1e-9;
  }

  /** Toma la selección actual (editable) como lo que se transforma y calcula su centro. */
  private syncSelection(): void {
    const refs = this.ctx.getSelection().filter((r) => this.ctx.isEditable(r.layerId));
    const same = refs.length === this.refs.length && refs.every((r, i) => sameRef(r, this.refs[i]!));
    if (same && this.originals.size) return;
    this.discardPreview();
    this.refs = refs;
    this.originals.clear();
    let b: [number, number, number, number] | null = null;
    for (const r of refs) {
      const g = this.ctx.store.getFeature(r.layerId, r.featureId)?.geometry;
      if (!g) continue;
      this.originals.set(key(r), g);
      const e = bbox(g);
      if (e) b = b ? [Math.min(b[0], e[0]), Math.min(b[1], e[1]), Math.max(b[2], e[2]), Math.max(b[3], e[3])] : e;
    }
    this.value = this.mode === 'rotate' ? 0 : 1;
    if (!this.customCenter) this.center = b ? fromMercator(midMercator(b)) : null;
  }

  onPointerDown(e: ToolPointerEvent): void {
    this.syncSelection();
    if (!this.refs.length || !this.center) return;
    // Sobre una entidad no seleccionada: dejar que el clic la seleccione
    const hit = this.ctx.hitTest(e.point, 4)[0];
    if (hit && !this.refs.some((r) => sameRef(r, hit))) return;
    e.preventDefault();
    this.drag = { start: e.lngLat, base: this.value };
  }

  onPointerMove(e: ToolPointerEvent): void {
    this.cursorAt = e.lngLat;
    if (!this.drag || !this.center) {
      this.ctx.redraw();
      return;
    }
    this.dragTo(e);
  }

  /** Calcula el giro o el factor para la posición actual del arrastre y muestra la vista previa. */
  private dragTo(e: ToolPointerEvent): void {
    const d = this.drag;
    if (!d || !this.center) return;
    const c = toMercator(this.center);
    const a = toMercator(d.start);
    const b = toMercator(e.lngLat);
    const va = [a[0]! - c[0]!, a[1]! - c[1]!] as const;
    const vb = [b[0]! - c[0]!, b[1]! - c[1]!] as const;
    if (this.mode === 'rotate') {
      let deg = d.base + (Math.atan2(vb[1], vb[0]) - Math.atan2(va[1], va[0])) * (180 / Math.PI);
      deg = ((((deg + 180) % 360) + 360) % 360) - 180;
      if (e.shiftKey) deg = Math.round(deg / 15) * 15;
      this.value = deg;
    } else {
      const la = Math.hypot(va[0], va[1]);
      if (la < 1e-6) return;
      let f = d.base * (Math.hypot(vb[0], vb[1]) / la);
      if (e.shiftKey) f = Math.max(0.1, Math.round(f * 10) / 10);
      this.value = Math.max(0.01, f);
    }
    this.showPreview();
  }

  onPointerUp(e: ToolPointerEvent): void {
    if (!this.drag) return;
    // Tomar también la posición final (puede no haber llegado un último movimiento). Un arrastre
    // que termina fuera del mapa llega sin posición (0, 0): se queda con la última.
    if (e.lngLat[0] !== 0 || e.lngLat[1] !== 0) this.dragTo(e);
    this.drag = null;
    this.changed();
  }

  onClick(e: ToolPointerEvent): void {
    const hit = this.ctx.hitTest(e.point, 4).find((r) => this.ctx.isEditable(r.layerId));
    // Tocar una entidad no seleccionada la selecciona (Mayús la añade)
    if (hit && !this.refs.some((r) => sameRef(r, hit))) {
      this.ctx.setSelection(e.addKey ? [...this.ctx.getSelection(), hit] : [hit]);
      this.syncSelection();
      this.changed();
      return;
    }
    if (!this.refs.length) {
      this.ctx.message('info', `Toca las entidades que quieras ${this.mode === 'rotate' ? 'rotar' : 'escalar'}.`);
      return;
    }
    // Tocar el mapa (o la selección) mueve el centro, con snap
    this.center = [...e.coord];
    this.customCenter = true;
    if (this.changedValue) this.showPreview();
    this.changed();
  }

  onKeyDown(e: KeyboardEvent): boolean {
    if (e.key === 'Enter' && this.changedValue) {
      this.apply();
      return true;
    }
    if (e.key === 'Escape') {
      if (this.changedValue || this.customCenter) this.cancelOperation();
      else this.ctx.setTool('select');
      return true;
    }
    return false;
  }

  /** Geometrías transformadas con el valor actual. */
  private transformed(): Array<FeatureRef & { geometry: Geometry }> {
    const c = this.center;
    if (!c) return [];
    return this.refs.flatMap((r) => {
      const g = this.originals.get(key(r));
      return g ? [{ ...r, geometry: transformGeometry2D(g, c, this.mode, this.value) }] : [];
    });
  }

  private showPreview(): void {
    for (const t of this.transformed()) this.ctx.preview(t.layerId, t.featureId, t.geometry);
    this.changed();
  }

  private discardPreview(): void {
    if (!this.ctx) return;
    for (const layerId of new Set(this.refs.map((r) => r.layerId))) this.ctx.refresh(layerId);
  }

  apply(): void {
    if (!this.changedValue) return;
    const n = this.refs.length;
    const what = this.mode === 'rotate' ? 'core.undo.rotate' : 'core.undo.scale';
    const changes = this.transformed();
    this.discardPreview();
    this.ctx.applyEdit({ label: tr(what, { count: n }), update: changes, select: 'keep' });
    // Seguir con la misma selección, ya transformada, y el mismo centro
    this.originals.clear();
    this.refs = [];
    this.syncSelection();
    this.changed();
  }

  cancelOperation(): void {
    this.discardPreview();
    this.customCenter = false;
    this.originals.clear();
    this.refs = [];
    this.syncSelection();
    this.changed();
  }

  overlay(): Feature[] {
    const out: Feature[] = [];
    if (!this.center) return out;
    if (this.drag && this.cursorAt) out.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: [this.center, this.cursorAt] }, properties: { kind: 'sketch-line' } });
    out.push(pt(this.center, { kind: 'vertex', active: true, endpoint: true }));
    return out;
  }

  cursor(): string {
    return this.refs.length ? (this.drag ? 'grabbing' : 'grab') : '';
  }

  editState() {
    this.syncSelection();
    const rotate = this.mode === 'rotate';
    let hint: string;
    if (!this.refs.length) hint = tr(rotate ? 'core.hint.rotate.select' : 'core.hint.scale.select');
    else if (this.changedValue) hint = rotate ? tr('core.hint.rotate.value', { value: fmtNum(this.value, 1) }) : tr('core.hint.scale.value', { value: fmtNum(this.value, 3) });
    else hint = tr(rotate ? 'core.hint.rotate.drag' : 'core.hint.scale.drag');
    return { hint, canApply: this.changedValue, canCancel: this.changedValue || this.customCenter };
  }

  private changed(): void {
    this.ctx.redraw();
    this.ctx.stateChanged();
  }

  private resetAll(): void {
    this.center = null;
    this.customCenter = false;
    this.value = this.mode === 'rotate' ? 0 : 1;
    this.drag = null;
    this.cursorAt = null;
    this.refs = [];
    this.originals.clear();
  }
}

function midMercator(b: [number, number, number, number]): Position {
  const lo = toMercator([b[0], b[1]]);
  const hi = toMercator([b[2], b[3]]);
  return [(lo[0]! + hi[0]!) / 2, (lo[1]! + hi[1]!) / 2];
}
