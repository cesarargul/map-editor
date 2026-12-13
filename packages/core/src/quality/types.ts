import type { Geometry, Position } from 'geojson';
import { tr, type CoreKey } from '../messages/index.js';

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
  | 'z-jump'
  | 'duplicate-feature'
  | 'missing-node'
  | 'dangle'
  | 'point-off-line'
  | 'z-mismatch'
  | 'polygon-overlap'
  | 'polygon-gap';

export interface RuleInfo {
  id: RuleId;
  severity: IssueSeverity;
  /** Nombre corto para la interfaz. */
  label: string;
  /** Qué detecta. */
  description: string;
  /** Texto del arreglo automático, si lo tiene. */
  fixLabel?: string;
  /** El arreglo no es automático: el usuario elige una opción (no entra en «Arreglar todas»). */
  manual?: boolean;
}

/** Reglas en el orden en que se muestran (primero los errores). */
/** Regla con sus textos en el idioma activo. */
function rule(id: RuleId, severity: IssueSeverity, fix: boolean | 'manual' = false): RuleInfo {
  const info: RuleInfo = {
    id,
    severity,
    get label() {
      return tr(`core.rule.${id}`);
    },
    get description() {
      return tr(`core.rule.${id}.help`);
    },
  };
  if (fix === 'manual') info.manual = true;
  if (fix) Object.defineProperty(info, 'fixLabel', { enumerable: true, get: () => tr(`core.rule.${id}.fix` as CoreKey) });
  return info;
}

export const RULES: readonly RuleInfo[] = [
  rule('empty-geometry', 'error', true),
  rule('invalid-coordinates', 'error'),
  rule('too-few-vertices', 'error', true),
  rule('unclosed-ring', 'error', true),
  rule('ring-self-intersection', 'error'),
  rule('rings-cross', 'error'),
  rule('hole-outside', 'error'),
  rule('parts-overlap', 'error'),
  rule('ring-orientation', 'warning', true),
  rule('duplicate-vertex', 'warning', true),
  rule('stacked-vertex', 'warning'),
  rule('spike', 'warning', true),
  rule('line-self-intersection', 'warning'),
  rule('tiny-geometry', 'warning', true),
  rule('missing-z', 'warning', true),
  rule('z-jump', 'warning', true),
  rule('duplicate-feature', 'warning', true),
  rule('missing-node', 'warning', true),
  rule('dangle', 'warning', true),
  rule('point-off-line', 'warning', true),
  rule('z-mismatch', 'warning', true),
  rule('polygon-overlap', 'warning', 'manual'),
  rule('polygon-gap', 'warning', 'manual'),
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
  /** Salto de cota (metros): un vértice que queda por encima o por debajo de sus dos vecinos más que esto es un pico de cota. */
  zJump: number;
  /** Distancia de extremo suelto (metros): el extremo de una línea que se queda a menos de esto de otra línea (o del contorno de un polígono) de una capa con la que forma nodo, o que la cruza y sobresale menos de esto. También para los puntos que se quedan cerca de una línea sin tocarla. */
  dangleDistance: number;
  /** Ancho máximo de hueco (metros): una franja sin cubrir entre polígonos vecinos más estrecha que esto es un hueco. */
  maxGapWidth: number;
  /** Reglas desactivadas (`false`). Por defecto todas activas. */
  rules: Partial<Record<RuleId, boolean>>;
}

export const DEFAULT_VALIDATION_CONFIG: ValidationConfig = {
  xyTolerance: 0.001,
  zTolerance: 0.001,
  minLength: 0.01,
  minArea: 0.01,
  spikeAngle: 1,
  zJump: 10,
  dangleDistance: 1,
  maxGapWidth: 1,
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
    zJump: nonNegative(c?.zJump, d.zJump),
    dangleDistance: nonNegative(c?.dangleDistance, d.dangleDistance),
    maxGapWidth: nonNegative(c?.maxGapWidth, d.maxGapWidth),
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
  /** Tiene arreglo (automático o, en las reglas `manual`, eligiendo una opción). */
  fixable: boolean;
  /** Zona afectada (lon/lat), para resaltarla en el mapa (solapes y huecos). */
  area?: Geometry;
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
