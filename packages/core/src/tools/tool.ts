import type { Feature, Geometry, Position } from 'geojson';
import type { Map as MlMap } from 'maplibre-gl';
import type { EditOps } from '../edit/ops.js';
import type { VertexPath } from '../geom/coords.js';
import type { SnapResult } from '../snapping/snapper.js';
import type { FeatureStore } from '../store/store.js';
import type { FeatureRef, GeometryKind, Projector, ScreenPoint } from '../types.js';
import type { SegmentOptions, SegmentResult } from '../segment/types.js';

export type ToolId =
  | 'select'
  | 'select-network'
  | 'draw-point'
  | 'draw-line'
  | 'draw-polygon'
  | 'move'
  | 'vertices'
  | 'continue-line'
  | 'split-line'
  | 'rotate'
  | 'scale'
  | 'cut-polygon'
  | 'measure'
  | 'info'
  | 'extend-line'
  | 'trim-line'
  | 'fillet'
  | 'mirror'
  | 'draw-rectangle'
  | 'draw-circle'
  | 'segment';

/**
 * Dato que pide una herramienta en la barra de acciones (radio del empalme, ancho del rectángulo…):
 * un número (en `unit`, vacío = `null`) o una casilla.
 */
export type ToolInput =
  | { id: string; kind: 'number'; label: string; value: number | null; unit: string; placeholder?: string }
  | { id: string; kind: 'toggle'; label: string; value: boolean };

export interface ToolPointerEvent {
  point: ScreenPoint;
  /** Posición bajo el cursor (sin snap). */
  lngLat: Position;
  /** Posición final: la del snap si lo hay, si no `lngLat`. */
  coord: Position;
  snap: SnapResult | null;
  shiftKey: boolean;
  /** Añadir a la selección: Mayús o el modo «Añadir a la selección» del editor. */
  addKey: boolean;
  altKey: boolean;
  ctrlKey: boolean;
  /** Llamar para que el mapa no haga pan/zoom con este gesto. */
  preventDefault(): void;
}

export interface SnapRequest {
  excludeVertices?: Array<FeatureRef & { path: VertexPath }>;
  excludeFeatures?: FeatureRef[];
  /** Capa que se edita (para la matriz de snapping). */
  editingLayerId?: string | null;
}

/** API que el editor ofrece a las herramientas. */
export interface ToolContext {
  readonly map: MlMap;
  /** Almacén: sus transacciones crean los nodos en los cruces si la herramienta lo admite (ver `EditState.nodeCrossings`). */
  readonly store: FeatureStore;
  /** El almacén sin nodos en cruces (p. ej. al borrar vértices, que no deben volver a unirse). */
  readonly plainStore: FeatureStore;
  readonly projector: Projector;
  activeLayerId(): string | null;
  getSelection(): FeatureRef[];
  setSelection(refs: FeatureRef[]): void;
  /** Entidades bajo un punto o rectángulo de pantalla, de arriba abajo. */
  hitTest(point: ScreenPoint, tolerancePx?: number): FeatureRef[];
  hitTestBox(a: ScreenPoint, b: ScreenPoint): FeatureRef[];
  /** Asas (vértices/puntos medios) bajo el cursor. */
  hitHandle(point: ScreenPoint): { kind: 'vertex' | 'midpoint'; path: VertexPath } | null;
  isEditable(layerId: string): boolean;
  /** Capa donde dibujar una geometría del tipo indicado (la activa si es compatible o una nueva). */
  drawTarget(kind: Exclude<GeometryKind, 'Mixed'>): string | null;
  /** Hace coherente la Z de la geometría con la de su capa (completa, promueve o descarta). */
  finalizeGeometry(layerId: string, geometry: Geometry): Geometry;
  /** Muestra una geometría provisional sin tocar el almacén (arrastres). */
  preview(layerId: string, featureId: string, geometry: Geometry | null): void;
  /** Descarta las vistas provisionales de una capa. */
  refresh(layerId: string): void;
  redraw(): void;
  deleteSelected(): void;
  setTool(id: ToolId): void;
  message(level: 'info' | 'warning' | 'error', text: string): void;
  /** Avisa de que se ha dibujado una entidad (`gps`: con alguna posición del GPS). */
  created(ref: FeatureRef, info: { gps: boolean }): void;
  /** Avisa de que ha cambiado el estado de edición (vértices del boceto, vértice activo…). */
  stateChanged(): void;
  /**
   * Aplica los cambios de una operación en una única transacción (se deshace de una vez). Completa
   * la Z según la capa y deja seleccionado el resultado. Devuelve las entidades cambiadas y nuevas.
   */
  applyEdit(ops: EditOps): FeatureRef[];
  /**
   * Topología: vértices de otras entidades que son el mismo nodo que `coord` (capas que forman nodo
   * con la de `ref`, editables y visibles, que coinciden en planta). Vacío si está desactivada.
   */
  sharedVertices(ref: FeatureRef, coord: Position): SharedVertex[];
  /** Topología: aristas de otras entidades con los mismos extremos que `a`–`b` (en cualquier sentido). */
  sharedEdges(ref: FeatureRef, a: Position, b: Position): SharedEdge[];
  /** Topología: si el vértice de `ref` en `coord` es un nodo compartido (para marcarlo en el mapa). */
  isSharedVertex(ref: FeatureRef, coord: Position): boolean;
  /** Tolerancia en Z para considerar dos cotas iguales. */
  zTolerance(): number;
  /** Consulta las capas WMS/WMTS visibles en un punto (GetFeatureInfo); el resultado llega por evento. */
  identify(lngLat: Position): void;
  /**
   * Recorta el objeto de la imagen de fondo marcado por los puntos (dentro o, `positive: false`, zona
   * que se quita) y devuelve su contorno: ver `MapEditor.segmentAt`. Rechaza con el motivo si no hay objeto.
   */
  segment(points: Array<{ lngLat: Position; positive: boolean }>, opts: SegmentOptions): Promise<SegmentResult>;
  /** `null` si se puede recortar de la imagen; si no, el motivo (desactivado, vista 3D…). */
  segmentAvailability(): string | null;
  /** Selecciona la red conectada a una entidad (`add`: la añade a la selección actual). */
  selectNetwork(ref: FeatureRef, add: boolean): Promise<void>;
}

/** Vértice de otra entidad que es el mismo nodo (topología). */
export interface SharedVertex extends FeatureRef {
  path: VertexPath;
  coord: Position;
}

/** Arista de otra entidad con los mismos extremos (topología): `insertPath` es donde insertar un vértice en ella. */
export interface SharedEdge extends FeatureRef {
  a: Position;
  b: Position;
  insertPath: VertexPath;
}

/** Estado de edición que la interfaz necesita para mostrar acciones (útil en pantallas táctiles). */
export interface EditState {
  tool: ToolId;
  /** Vértices del boceto en curso (dibujo). */
  sketchVertices: number;
  /** Se puede terminar el boceto (línea ≥ 2 vértices, polígono ≥ 3). */
  canFinish: boolean;
  /** Hay un vértice activo (tocado) en la entidad seleccionada que se puede borrar. */
  activeVertex: boolean;
  /** Ruta del vértice activo (o `null`). */
  activeVertexPath: number[] | null;
  /** Instrucción para el usuario en las herramientas de operación («Toca la línea donde dividirla»…). */
  hint: string | null;
  /** La operación en curso se puede aplicar (botón «Aplicar»). */
  canApply: boolean;
  /** Texto del botón de aplicar si no es «Aplicar» (p. ej. «Terminar» al medir). */
  applyLabel: string | null;
  /** Hay una operación en curso que se puede cancelar (botón «Cancelar»). */
  canCancel: boolean;
  /** Se puede añadir el siguiente vértice por distancia y rumbo. */
  numericInput: boolean;
  /** Ortogonalidad activada: los tramos nuevos forman ángulos rectos (con el anterior o con la referencia). */
  ortho: boolean;
  /** La herramienta añade vértices desde un ancla: se le pueden aplicar la ortogonalidad y las guías. */
  constrainable: boolean;
  /** Datos que pide la herramienta (radio, ancho, copia…). */
  inputs: ToolInput[];
  /** La entidad que se edita (seleccionar/vértices) tiene vértices que son nodos compartidos (topología). */
  sharedVertices: boolean;
  /** Los vértices compartidos se mueven juntos (si no, cada entidad se edita por separado). */
  linkShared: boolean;
  /** «Nodos en cruces» (casilla de las herramientas que lo admiten), o `null` si no se aplica ahora. */
  nodeCrossings: boolean | null;
}

export interface Tool {
  readonly id: ToolId;
  activate(ctx: ToolContext): void;
  deactivate(): void;
  /** Opciones de snapping para el estado actual, o `null` si no se debe hacer snap. */
  snapRequest(): SnapRequest | null;
  onPointerDown?(e: ToolPointerEvent): void;
  onPointerMove?(e: ToolPointerEvent): void;
  onPointerUp?(e: ToolPointerEvent): void;
  onClick?(e: ToolPointerEvent): void;
  onDoubleClick?(e: ToolPointerEvent): void;
  /** Devuelve `true` si ha consumido la tecla. */
  onKeyDown?(e: KeyboardEvent): boolean;
  overlay(): Feature[];
  cursor(): string;
  /** Parte del estado de edición que aporta la herramienta. */
  editState?(): Partial<EditState>;
  /**
   * `null` si la herramienta se puede usar ahora (según la capa activa); si no, el motivo. Las de
   * dibujo las comprueba el editor según el tipo de geometría de la capa.
   */
  availability?(ctx: ToolContext): string | null;
  /** Herramientas de operación: aplica la operación en curso. */
  apply?(): void;
  /** Herramientas de operación: descarta la operación en curso (sin cambiar de herramienta). */
  cancelOperation?(): void;
  /** Quita el último vértice añadido (dibujo y herramientas que añaden vértices). */
  removeLast?(): void;
  /**
   * Entrada numérica: último vértice desde el que se mediría el siguiente (o `null` si ahora no se
   * puede), y rumbo propuesto (hacia el cursor o siguiendo el último tramo).
   */
  numericAnchor?(): { anchor: Position; azimuth: number | null; previous?: Position | null } | null;
  /** Añade un vértice en una posición calculada (entrada numérica). */
  addVertex?(coord: Position): void;
  /** Datos que pide la herramienta (ver `ToolInput`). */
  inputs?(): ToolInput[];
  /** Cambia uno de esos datos. */
  setInput?(id: string, value: number | boolean | null): void;
}

export const pt = (coordinates: Position, properties: Record<string, unknown>): Feature => ({
  type: 'Feature',
  geometry: { type: 'Point', coordinates },
  properties,
});
