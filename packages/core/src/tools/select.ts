import type { Feature, Geometry, Position } from 'geojson';
import { getSegments, getVertices, insertVertex, removeVertex, setVertex, type VertexPath } from '../geom/coords.js';
import { lerpCoord } from '../snapping/snapper.js';
import type { FeatureRef, ScreenPoint } from '../types.js';
import { clone } from '../util/id.js';
import { pt, type SnapRequest, type Tool, type ToolContext, type ToolPointerEvent } from './tool.js';
import { tr } from '../messages/index.js';

/** Entidad que comparte el nodo que se edita (topología): sus vértices en ese nodo y su cota original. */
interface Partner {
  ref: FeatureRef;
  geometry: Geometry;
  vertices: Array<{ path: VertexPath; z: number | undefined; follow: boolean }>;
}

type State =
  | { kind: 'idle' }
  | { kind: 'vertex'; ref: FeatureRef; path: VertexPath; geometry: Geometry; moved: boolean; partners: Partner[] }
  | { kind: 'box'; start: ScreenPoint; end: ScreenPoint };

/**
 * Seleccionar (clic, Mayús+clic para añadir/quitar, Mayús+arrastrar para rectángulo)
 * y editar vértices de la entidad seleccionada:
 * arrastrar vértice, arrastrar punto medio para insertar, Alt+clic para borrar.
 *
 * Con el id `vertices` es la herramienta «Vértices»: se comporta igual, pero la interfaz muestra
 * la tabla de vértices de la entidad seleccionada y las asas se ven también en capas bloqueadas.
 */
export class SelectTool implements Tool {
  private ctx!: ToolContext;

  constructor(readonly id: 'select' | 'vertices' = 'select') {}
  private state: State = { kind: 'idle' };
  private suppressClick = false;
  /** Vértice tocado sin arrastrar: se puede borrar con `deleteActiveVertex()` (pantallas táctiles). */
  private activeVertex: { ref: FeatureRef; path: VertexPath } | null = null;

  activate(ctx: ToolContext): void {
    this.ctx = ctx;
    this.state = { kind: 'idle' };
  }

  deactivate(): void {
    this.cancel();
  }

  snapRequest(): SnapRequest | null {
    if (this.state.kind !== 'vertex') return null;
    const { ref, path, partners } = this.state;
    return { editingLayerId: ref.layerId, excludeVertices: [{ ...ref, path }, ...partners.flatMap((p) => p.vertices.map((v) => ({ ...p.ref, path: v.path })))] };
  }

  /** Entidad editable seleccionada (solo si hay exactamente una). */
  private editTarget(): FeatureRef | null {
    const sel = this.ctx.getSelection();
    if (sel.length !== 1) return null;
    const ref = sel[0]!;
    return this.ctx.isEditable(ref.layerId) ? ref : null;
  }

  onPointerDown(e: ToolPointerEvent): void {
    this.suppressClick = false;
    if (e.addKey) {
      e.preventDefault();
      this.state = { kind: 'box', start: e.point, end: e.point };
      return;
    }
    // «Vértices» permite elegir un vértice (sin editarlo) también en una capa bloqueada
    const sel = this.ctx.getSelection();
    if (this.id === 'vertices' && sel.length === 1 && !this.ctx.isEditable(sel[0]!.layerId)) {
      const h = this.ctx.hitHandle(e.point);
      if (h?.kind === 'vertex') {
        this.suppressClick = true;
        this.setActiveVertex({ ref: sel[0]!, path: h.path });
      }
      return;
    }
    const target = this.editTarget();
    if (!target) return;
    const handle = this.ctx.hitHandle(e.point);
    if (!handle) return;
    const feature = this.ctx.store.getFeature(target.layerId, target.featureId);
    if (!feature?.geometry) return;
    e.preventDefault();
    const geometry = clone(feature.geometry);

    if (handle.kind === 'vertex' && e.altKey) {
      this.suppressClick = true;
      this.removeVertexAt(target, handle.path);
      return;
    }
    let partners: Partner[] = [];
    if (handle.kind === 'midpoint') {
      const seg = getSegments(geometry).find((s) => samePath(s.insertPath, handle.path));
      if (!seg) return;
      const mid = lerpCoord(seg.a, seg.b, 0.5, true);
      insertVertex(geometry, handle.path, mid);
      // Arista compartida: el vértice nuevo se inserta también en las vecinas (cada una con su cota)
      partners = this.ctx.sharedEdges(target, seg.a, seg.b).flatMap((edge) => {
        const g = this.ctx.store.getFeature(edge.layerId, edge.featureId)?.geometry;
        if (!g) return [];
        const pg = clone(g);
        const own = lerpCoord(edge.a, edge.b, 0.5, true);
        insertVertex(pg, edge.insertPath, own);
        return [{ ref: { layerId: edge.layerId, featureId: edge.featureId }, geometry: pg, vertices: [{ path: edge.insertPath, z: own[2], follow: sameZ(own[2], mid[2], this.ctx.zTolerance()) }] }];
      });
    } else {
      const coord = vertexAt(geometry, handle.path);
      if (coord) partners = this.partnersAt(target, coord);
    }
    this.state = { kind: 'vertex', ref: target, path: handle.path, geometry, moved: handle.kind === 'midpoint', partners };
    this.ctx.redraw();
  }

  onPointerMove(e: ToolPointerEvent): void {
    const s = this.state;
    if (s.kind === 'vertex') {
      const c = keepZ(e.coord, s.geometry, s.path);
      setVertex(s.geometry, s.path, c);
      s.moved = true;
      this.ctx.preview(s.ref.layerId, s.ref.featureId, s.geometry);
      // Los vértices del mismo nodo se mueven en planta; cada uno conserva su cota (o sigue la del
      // vértice arrastrado si era la misma)
      for (const p of s.partners) {
        for (const v of p.vertices) {
          const z = v.follow && c.length > 2 ? c[2] : v.z;
          setVertex(p.geometry, v.path, z === undefined ? [c[0]!, c[1]!] : [c[0]!, c[1]!, z]);
        }
        this.ctx.preview(p.ref.layerId, p.ref.featureId, p.geometry);
      }
      this.ctx.redraw();
    } else if (s.kind === 'box') {
      s.end = e.point;
      this.ctx.redraw();
    }
  }

  onPointerUp(): void {
    const s = this.state;
    this.state = { kind: 'idle' };
    if (s.kind === 'vertex') {
      this.suppressClick = true;
      this.setActiveVertex(s.moved ? null : { ref: s.ref, path: s.path });
      if (s.moved) {
        const geometry = this.ctx.finalizeGeometry(s.ref.layerId, s.geometry);
        const label = s.partners.length ? tr('core.undo.editSharedVertex', { count: s.partners.length + 1 }) : tr('core.undo.editVertex');
        this.ctx.store.transact(label, (tx) => {
          tx.setGeometry(s.ref.layerId, s.ref.featureId, geometry);
          for (const p of s.partners) tx.setGeometry(p.ref.layerId, p.ref.featureId, this.ctx.finalizeGeometry(p.ref.layerId, p.geometry));
        });
      }
      this.ctx.refresh(s.ref.layerId);
      for (const l of new Set(s.partners.map((p) => p.ref.layerId))) if (l !== s.ref.layerId) this.ctx.refresh(l);
    } else if (s.kind === 'box') {
      // Sin arrastre es un toque: lo resuelve onClick (añadir o quitar la entidad)
      if (Math.hypot(s.end.x - s.start.x, s.end.y - s.start.y) > 3) {
        this.suppressClick = true;
        const hits = this.ctx.hitTestBox(s.start, s.end);
        const current = this.ctx.getSelection();
        const merged = [...current];
        for (const h of hits) if (!merged.some((r) => sameRef(r, h))) merged.push(h);
        this.ctx.setSelection(merged);
      }
    }
    this.ctx.redraw();
  }

  editState() {
    if (!this.ctx) return {};
    const t = this.activeVertex;
    const sel = this.ctx.getSelection();
    const valid = !!t && sel.length === 1 && sameRef(sel[0]!, t.ref);
    return { activeVertex: valid, activeVertexPath: valid ? t!.path : null };
  }

  /** Marca (o desmarca con `null`) un vértice de la entidad seleccionada, p. ej. al elegir su fila en la tabla. */
  focusVertex(ref: FeatureRef | null, path?: VertexPath): void {
    this.setActiveVertex(ref && path ? { ref, path } : null);
    this.ctx.redraw();
  }

  /** Borra el vértice activo (el último tocado sin arrastrar). */
  deleteActiveVertex(): void {
    const t = this.activeVertex;
    if (!t) return;
    this.removeVertexAt(t.ref, t.path);
    this.setActiveVertex(null);
  }

  /** Entidades con vértices en el mismo nodo que `coord` (topología), agrupadas por entidad. */
  private partnersAt(ref: FeatureRef, coord: Position): Partner[] {
    const zTol = this.ctx.zTolerance();
    const out: Partner[] = [];
    for (const v of this.ctx.sharedVertices(ref, coord)) {
      let p = out.find((x) => sameRef(x.ref, v));
      if (!p) {
        const g = this.ctx.store.getFeature(v.layerId, v.featureId)?.geometry;
        if (!g) continue;
        p = { ref: { layerId: v.layerId, featureId: v.featureId }, geometry: clone(g), vertices: [] };
        out.push(p);
      }
      p.vertices.push({ path: v.path, z: v.coord[2], follow: sameZ(v.coord[2], coord[2], zTol) });
    }
    return out;
  }

  /** Borra un vértice y, con topología, el mismo nodo en las entidades que lo comparten. */
  private removeVertexAt(ref: FeatureRef, path: VertexPath): void {
    const feature = this.ctx.store.getFeature(ref.layerId, ref.featureId);
    if (!feature?.geometry) return;
    const geometry = clone(feature.geometry);
    const coord = vertexAt(geometry, path);
    if (!removeVertex(geometry, path)) {
      this.ctx.message('warning', tr('core.vertex.tooFew'));
      return;
    }
    const partners = coord ? this.partnersAt(ref, coord) : [];
    let kept = 0;
    const changed = partners.filter((p) => {
      // De mayor a menor para que las rutas sigan valiendo
      const paths = p.vertices.map((v) => v.path).sort((a, b) => b[b.length - 1]! - a[a.length - 1]!);
      let ok = false;
      for (const vp of paths) {
        if (removeVertex(p.geometry, vp)) ok = true;
        else kept++;
      }
      return ok;
    });
    const label = changed.length ? tr('core.undo.deleteSharedVertex', { count: changed.length + 1 }) : tr('core.undo.deleteVertex');
    // Sin nodos en cruces: el vértice borrado no debe volver a aparecer por tocar el tramo de una vecina
    this.ctx.plainStore.transact(label, (tx) => {
      tx.setGeometry(ref.layerId, ref.featureId, geometry);
      for (const p of changed) tx.setGeometry(p.ref.layerId, p.ref.featureId, p.geometry);
    });
    if (kept) this.ctx.message('warning', tr('core.topology.keptVertex', { count: kept }));
  }

  private setActiveVertex(v: { ref: FeatureRef; path: VertexPath } | null): void {
    this.activeVertex = v;
    this.ctx.stateChanged();
  }

  onClick(e: ToolPointerEvent): void {
    if (this.suppressClick) {
      this.suppressClick = false;
      return;
    }
    if (this.activeVertex) this.setActiveVertex(null);
    const hit = this.ctx.hitTest(e.point, 4)[0];
    const current = this.ctx.getSelection();
    if (!hit) {
      if (!e.addKey) this.ctx.setSelection([]);
      return;
    }
    if (e.addKey) {
      const exists = current.some((r) => sameRef(r, hit));
      this.ctx.setSelection(exists ? current.filter((r) => !sameRef(r, hit)) : [...current, hit]);
    } else {
      this.ctx.setSelection([hit]);
    }
  }

  onKeyDown(e: KeyboardEvent): boolean {
    if (e.key === 'Escape') {
      if (this.state.kind !== 'idle') this.cancel();
      else this.ctx.setSelection([]);
      return true;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && this.ctx.getSelection().length) {
      this.ctx.deleteSelected();
      return true;
    }
    return false;
  }

  overlay(): Feature[] {
    const out: Feature[] = [];
    const s = this.state;
    if (s.kind === 'box') {
      const { start: a, end: b } = s;
      const ring = [
        this.ctx.projector.unproject(a),
        this.ctx.projector.unproject({ x: b.x, y: a.y }),
        this.ctx.projector.unproject(b),
        this.ctx.projector.unproject({ x: a.x, y: b.y }),
        this.ctx.projector.unproject(a),
      ];
      out.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: ring }, properties: { kind: 'box' } });
      return out;
    }
    // «Vértices» también enseña las asas de una capa bloqueada (solo lectura)
    const sel = this.ctx.getSelection();
    const target = this.id === 'vertices' && sel.length === 1 ? sel[0]! : this.editTarget();
    if (!target) return out;
    const geometry = s.kind === 'vertex' ? s.geometry : this.ctx.store.getFeature(target.layerId, target.featureId)?.geometry;
    if (!geometry) return out;
    if (geometry.type !== 'Point' && geometry.type !== 'MultiPoint') {
      for (const seg of getSegments(geometry)) {
        out.push(pt(lerpCoord(seg.a, seg.b, 0.5, false), { kind: 'midpoint', path: JSON.stringify(seg.insertPath) }));
      }
    }
    for (const v of getVertices(geometry)) {
      out.push(
        pt(v.coord, {
          kind: 'vertex',
          path: JSON.stringify(v.path),
          endpoint: v.isEndpoint,
          shared: this.ctx.isSharedVertex(target, v.coord),
          active:
            (s.kind === 'vertex' && samePath(s.path, v.path)) ||
            (s.kind === 'idle' && !!this.activeVertex && sameRef(this.activeVertex.ref, target) && samePath(this.activeVertex.path, v.path)),
        }),
      );
    }
    return out;
  }

  cursor(): string {
    if (this.state.kind === 'vertex') return 'grabbing';
    if (this.state.kind === 'box') return 'crosshair';
    return '';
  }

  private cancel(): void {
    const s = this.state;
    this.state = { kind: 'idle' };
    if (s.kind === 'vertex') {
      this.ctx.refresh(s.ref.layerId);
      for (const l of new Set(s.partners.map((p) => p.ref.layerId))) if (l !== s.ref.layerId) this.ctx.refresh(l);
    }
    this.ctx?.redraw();
  }
}

/**
 * La Z del vértice: la del elemento al que se engancha, si la tiene; si no, conserva la que
 * ya tenía el vértice.
 */
function keepZ(coord: Position, geometry: Geometry, path: VertexPath): Position {
  if (coord.length > 2) return coord;
  const prev = vertexAt(geometry, path);
  if (prev && prev.length > 2) return [coord[0]!, coord[1]!, prev[2]!];
  return coord;
}

/** Dos cotas iguales (dentro de la tolerancia); sin cota en ninguna de las dos también cuenta como igual. */
function sameZ(a: number | undefined, b: number | undefined, tol: number): boolean {
  if (a === undefined || b === undefined) return a === b;
  return Math.abs(a - b) <= tol;
}

function vertexAt(geometry: Geometry, path: VertexPath): Position | null {
  return getVertices(geometry).find((v) => samePath(v.path, path))?.coord ?? null;
}

export const samePath = (a: VertexPath, b: VertexPath) => a.length === b.length && a.every((v, i) => v === b[i]);
export const sameRef = (a: FeatureRef, b: FeatureRef) => a.layerId === b.layerId && a.featureId === b.featureId;
