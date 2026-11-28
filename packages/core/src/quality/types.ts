import type { Position } from 'geojson';

export type IssueSeverity = 'error' | 'warning';

export type RuleId =
  | 'empty-geometry'
  | 'invalid-coordinates'
  | 'too-few-vertices'
  | 'unclosed-ring'
  | 'ring-self-intersection'
  | 'rings-cross'
  | 'hole-outside'
  | 'parts-overlap'
  | 'ring-orientation'
  | 'duplicate-vertex'
  | 'stacked-vertex'
  | 'spike'
  | 'line-self-intersection'
  | 'tiny-geometry'
  | 'missing-z'
  | 'duplicate-feature';

export interface RuleInfo {
  id: RuleId;
  severity: IssueSeverity;
  /** Nombre corto para la interfaz. */
  label: string;
  /** Qué detecta. */
  description: string;
  /** Texto del arreglo automático, si lo tiene. */
  fixLabel?: string;
}

/** Reglas en el orden en que se muestran (primero los errores). */
export const RULES: readonly RuleInfo[] = [
  { id: 'empty-geometry', severity: 'error', label: 'Geometría vacía', description: 'La entidad no tiene geometría o no tiene coordenadas.', fixLabel: 'Borrar la entidad' },
  { id: 'invalid-coordinates', severity: 'error', label: 'Coordenadas no válidas', description: 'Hay coordenadas que no son números o están fuera de rango.' },
  { id: 'too-few-vertices', severity: 'error', label: 'Pocos vértices', description: 'Líneas con menos de 2 vértices distintos o anillos con menos de 3.', fixLabel: 'Quitar la parte' },
  { id: 'unclosed-ring', severity: 'error', label: 'Anillo sin cerrar', description: 'El último vértice del anillo no coincide con el primero (en planta o en cota).', fixLabel: 'Cerrar el anillo' },
  { id: 'ring-self-intersection', severity: 'error', label: 'Anillo que se corta', description: 'El contorno de un polígono se cruza o se toca a sí mismo.' },
  { id: 'rings-cross', severity: 'error', label: 'Anillos que se cruzan', description: 'Los anillos de un polígono, o las partes de un multipolígono, se cruzan o se solapan.' },
  { id: 'hole-outside', severity: 'error', label: 'Hueco mal situado', description: 'Un hueco está fuera del contorno exterior o dentro de otro hueco.' },
  { id: 'parts-overlap', severity: 'error', label: 'Partes superpuestas', description: 'Una parte de un multipolígono está dentro de otra.' },
  { id: 'ring-orientation', severity: 'warning', label: 'Orientación del anillo', description: 'Según RFC 7946, el exterior debe ir en sentido antihorario y los huecos en sentido horario.', fixLabel: 'Invertir el anillo' },
  { id: 'duplicate-vertex', severity: 'warning', label: 'Vértice repetido', description: 'Dos vértices consecutivos coinciden (dentro de las tolerancias XY y Z).', fixLabel: 'Quitar el vértice' },
  { id: 'stacked-vertex', severity: 'warning', label: 'Vértices superpuestos con distinta Z', description: 'Dos vértices consecutivos coinciden en planta pero no en cota.' },
  { id: 'spike', severity: 'warning', label: 'Pico', description: 'El trazado va y vuelve casi sobre sí mismo en un vértice.', fixLabel: 'Quitar el vértice' },
  { id: 'line-self-intersection', severity: 'warning', label: 'Línea que se cruza', description: 'Una línea se cruza o se toca a sí misma.' },
  { id: 'tiny-geometry', severity: 'warning', label: 'Elemento minúsculo', description: 'Línea más corta o anillo con menos área que el mínimo configurado.', fixLabel: 'Quitar la parte' },
  { id: 'missing-z', severity: 'warning', label: 'Z incompleta', description: 'En una capa 3D hay vértices sin cota.', fixLabel: 'Completar la Z' },
  { id: 'duplicate-feature', severity: 'warning', label: 'Entidad duplicada', description: 'Otra entidad de la misma capa tiene la misma geometría (dentro de las tolerancias).', fixLabel: 'Borrar la copia' },
];

export const RULE_INFO = Object.fromEntries(RULES.map((r) => [r.id, r])) as Record<RuleId, RuleInfo>;

export interface ValidationConfig {
  /** Distancia en planta (metros) por debajo de la cual dos posiciones se consideran la misma. */
  xyTolerance: number;
  /** Diferencia de cota (metros) por debajo de la cual dos Z se consideran la misma. */
  zTolerance: number;
  /** Longitud mínima de una línea (metros). */
  minLength: number;
  /** Área mínima de un anillo (m²). */
  minArea: number;
  /** Ángulo (grados) por debajo del cual un vértice se considera un pico. */
  spikeAngle: number;
  /** Reglas desactivadas (`false`). Por defecto todas activas. */
  rules: Partial<Record<RuleId, boolean>>;
}

export const DEFAULT_VALIDATION_CONFIG: ValidationConfig = {
  xyTolerance: 0.001,
  zTolerance: 0.001,
  minLength: 0.01,
  minArea: 0.01,
  spikeAngle: 1,
  rules: {},
};

const nonNegative = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fallback);

export function normalizeValidationConfig(c: Partial<ValidationConfig> | undefined): ValidationConfig {
  const d = DEFAULT_VALIDATION_CONFIG;
  return {
    xyTolerance: nonNegative(c?.xyTolerance, d.xyTolerance),
    zTolerance: nonNegative(c?.zTolerance, d.zTolerance),
    minLength: nonNegative(c?.minLength, d.minLength),
    minArea: nonNegative(c?.minArea, d.minArea),
    spikeAngle: Math.min(90, nonNegative(c?.spikeAngle, d.spikeAngle)),
    rules: { ...(c?.rules ?? {}) },
  };
}

export const isRuleEnabled = (config: ValidationConfig, rule: RuleId) => config.rules[rule] !== false;

/** Incidencia de calidad de una entidad. */
export interface ValidationIssue {
  /** Identificador estable (regla, entidad y posición): sirve para recordar las ignoradas. */
  id: string;
  rule: RuleId;
  severity: IssueSeverity;
  layerId: string;
  featureId: string;
  /** Vértice afectado (ruta como en `getVertex`), si la incidencia es de un vértice. */
  path?: number[];
  /** Parte o anillo afectado: `[]`/`[i]` en líneas, `[anillo]` o `[polígono, anillo]` en polígonos. */
  part?: number[];
  /** Dónde está (lon, lat), o `null` si la geometría no tiene coordenadas. */
  location: Position | null;
  message: string;
  /** Tiene arreglo automático. */
  fixable: boolean;
  /** El usuario la ha dado por buena. */
  ignored?: boolean;
}

export interface ValidationSummary {
  /** Se ha validado al menos una vez (y no se ha limpiado). */
  ran: boolean;
  errors: number;
  warnings: number;
  ignored: number;
  fixable: number;
  /** Capas validadas. */
  layerIds: string[];
}
