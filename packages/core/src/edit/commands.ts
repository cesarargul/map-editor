import type { Geometry } from 'geojson';
import type { FeatureStore } from '../store/store.js';
import type { FeatureRef } from '../types.js';
import type { EditOps } from './ops.js';

/** Acciones inmediatas sobre la selección (no necesitan interacción en el mapa). */
export type CommandId = 'reverse-line';

/** Lo que una acción necesita saber del editor. */
export interface CommandContext {
  readonly store: FeatureStore;
  selection: FeatureRef[];
  /** La capa existe, es editable y está visible. */
  isEditable(layerId: string): boolean;
}

export interface EditCommand {
  readonly id: CommandId;
  readonly label: string;
  readonly description: string;
  /** `null` si se puede ejecutar; si no, el motivo (para mostrarlo al usuario). */
  availability(ctx: CommandContext): string | null;
  run(ctx: CommandContext): EditOps;
}

/** Estado de una acción para la interfaz. */
export interface CommandState {
  id: CommandId;
  label: string;
  description: string;
  available: boolean;
  /** Por qué no se puede usar ahora (si `available` es `false`). */
  reason: string | null;
}

/** Comprobaciones habituales: hay selección y está en capas editables. Devuelve el motivo o `null`. */
export function requireEditableSelection(ctx: CommandContext, what = 'una entidad'): string | null {
  if (!ctx.selection.length) return `Selecciona ${what}.`;
  if (ctx.selection.some((r) => !ctx.isEditable(r.layerId))) return 'La selección incluye entidades de capas bloqueadas u ocultas.';
  return null;
}

const isLine = (g: Geometry | null | undefined) => g?.type === 'LineString' || g?.type === 'MultiLineString';

/** Invierte el sentido de las líneas: el último vértice pasa a ser el primero (conserva la Z). */
export function reverseLineGeometry(g: Geometry): Geometry {
  if (g.type === 'LineString') return { type: 'LineString', coordinates: g.coordinates.slice().reverse() };
  if (g.type === 'MultiLineString') return { type: 'MultiLineString', coordinates: g.coordinates.slice().reverse().map((l) => l.slice().reverse()) };
  return g;
}

export const reverseLine: EditCommand = {
  id: 'reverse-line',
  label: 'Invertir línea',
  description: 'Invierte el sentido de las líneas seleccionadas: el último vértice pasa a ser el primero.',
  availability(ctx) {
    const base = requireEditableSelection(ctx, 'una o más líneas');
    if (base) return base;
    const all = ctx.selection.every((r) => isLine(ctx.store.getFeature(r.layerId, r.featureId)?.geometry));
    return all ? null : 'Solo se puede invertir el sentido de líneas: la selección incluye puntos o polígonos.';
  },
  run(ctx) {
    return {
      label: ctx.selection.length === 1 ? 'Invertir línea' : `Invertir ${ctx.selection.length} líneas`,
      update: ctx.selection.map((r) => ({ ...r, geometry: reverseLineGeometry(ctx.store.getFeature(r.layerId, r.featureId)!.geometry!) })),
      select: 'keep',
    };
  },
};

/** Acciones disponibles, en el orden en que se muestran. */
export const COMMANDS: readonly EditCommand[] = [reverseLine];
