import type { Geometry } from 'geojson';
import type { FeatureRef } from '../types.js';

/**
 * Cambios de una operación de edición (acción o herramienta), que el editor aplica en una única
 * transacción: se deshace de una vez.
 */
export interface EditOps {
  /** Nombre de la operación en el historial («Invertir línea», «Dividir línea»…). */
  label: string;
  /** Geometrías que cambian. */
  update?: Array<FeatureRef & { geometry: Geometry }>;
  /** Entidades nuevas (p. ej. las partes de una división), con sus atributos. */
  add?: Array<{ layerId: string; geometry: Geometry; properties?: Record<string, unknown> }>;
  /** Entidades que se borran (p. ej. las que se funden en una al unir). */
  remove?: FeatureRef[];
  /**
   * Selección al terminar: `result` (por defecto) selecciona las entidades cambiadas y las nuevas;
   * `keep` conserva la actual.
   */
  select?: 'result' | 'keep';
  /**
   * Crear los nodos en los cruces con las capas conectadas (si la casilla «Nodos en cruces» está
   * activa), como al dibujar. Las herramientas interactivas ya lo hacen; sirve para el asistente.
   */
  node?: boolean;
}

/** No hay nada que aplicar. */
export const isEmptyOps = (ops: EditOps) => !ops.update?.length && !ops.add?.length && !ops.remove?.length;
