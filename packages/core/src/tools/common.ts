import type { Geometry, Position } from 'geojson';
import type { GeometryKind, Projector, ScreenPoint } from '../types.js';
import type { ToolContext } from './tool.js';
import { tr } from '../messages/index.js';

/**
 * Disponibilidad de una herramienta según la capa activa: que exista, sea editable y visible y, si se
 * indica, que sea de alguno de esos tipos (las mixtas valen para todos). `null` si se puede usar.
 */
export function activeLayerAvailability(ctx: ToolContext, kinds?: Array<Exclude<GeometryKind, 'Mixed'>>): string | null {
  const id = ctx.activeLayerId();
  const layer = id ? ctx.store.getLayer(id) : null;
  const what = kinds?.length === 1 ? tr(`core.kind.${kinds[0]!}`) : null;
  if (!layer) return what ? tr('core.layer.activateKind', { kind: what }) : tr('core.layer.activate');
  if (!layer.editable || !layer.visible) return tr('core.layer.lockedOrHidden', { layer: layer.name });
  if (kinds && layer.geometryKind !== 'Mixed' && !kinds.includes(layer.geometryKind)) return what ? tr('core.layer.notKind', { layer: layer.name, kind: what }) : tr('core.layer.notType', { layer: layer.name });
  return null;
}

export const isLineGeometry = (g: Geometry | null | undefined): g is Extract<Geometry, { type: 'LineString' | 'MultiLineString' }> =>
  g?.type === 'LineString' || g?.type === 'MultiLineString';

/** Punto de una línea más cercano a un punto de pantalla. */
export interface LineHit {
  /** Parte: `[]` en LineString, `[i]` en MultiLineString. */
  part: number[];
  /** Segmento (de `coords[seg]` a `coords[seg + 1]`) y posición en él (0-1). */
  seg: number;
  t: number;
  /** Distancia en píxeles. */
  dist: number;
}

/** Busca el punto de la línea más cercano (en pantalla) a `point`. */
export function nearestOnLine(g: Geometry, projector: Projector, point: ScreenPoint): LineHit | null {
  const parts: Array<{ part: number[]; coords: Position[] }> =
    g.type === 'LineString' ? [{ part: [], coords: g.coordinates }] : g.type === 'MultiLineString' ? g.coordinates.map((coords, i) => ({ part: [i], coords })) : [];
  let best: LineHit | null = null;
  for (const { part, coords } of parts) {
    const px = coords.map((c) => projector.project(c));
    for (let i = 0; i + 1 < px.length; i++) {
      const a = px[i]!;
      const b = px[i + 1]!;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len2 = dx * dx + dy * dy;
      const t = len2 ? Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / len2)) : 0;
      const d = Math.hypot(a.x + dx * t - point.x, a.y + dy * t - point.y);
      if (!best || d < best.dist) best = { part, seg: i, t, dist: d };
    }
  }
  return best;
}
