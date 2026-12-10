import type { ExpressionSpecification } from 'maplibre-gl';
import { compareText } from '../i18n.js';

/** Clase de un estilo por categorías: un valor del campo (`''` = vacío) y su color. */
export interface CategoryClass {
  value: string;
  color: string;
}

/** Clase de un estilo por rangos: valores de `min` (incluido) a `max`, con su color. */
export interface RangeClass {
  min: number;
  max: number;
  color: string;
}

/** Color de las entidades según el valor de un campo. */
export type ThematicStyle =
  | { kind: 'categories'; field: string; classes: CategoryClass[]; otherColor: string }
  | { kind: 'ranges'; field: string; classes: RangeClass[]; otherColor: string };

export type CategoryStyle = Extract<ThematicStyle, { kind: 'categories' }>;
export type RangeStyle = Extract<ThematicStyle, { kind: 'ranges' }>;

export type RangeMethod = 'equal' | 'quantile';

/** Paletas: una cualitativa para categorías y varias rampas para rangos. */
export const PALETTES = {
  categories: ['#1f77b4', '#ff7f0e', '#2ca02c', '#d62728', '#9467bd', '#8c564b', '#e377c2', '#17becf', '#bcbd22', '#7f7f7f', '#393b79', '#e7ba52'],
  'green-red': ['#1a9850', '#91cf60', '#fee08b', '#fc8d59', '#d73027'],
  blues: ['#deebf7', '#9ecae1', '#4292c6', '#08519c'],
  reds: ['#fee0d2', '#fc9272', '#ef3b2c', '#99000d'],
  viridis: ['#440154', '#3b528b', '#21918c', '#5ec962', '#fde725'],
} as const;

export type RampName = Exclude<keyof typeof PALETTES, 'categories'>;
export const RAMPS = Object.keys(PALETTES).filter((k) => k !== 'categories') as RampName[];

/** Color de lo que no entra en ninguna clase. */
export const OTHER_COLOR = '#9e9e9e';
/** Máximo de clases (categorías o rangos). */
export const MAX_CLASSES = 12;

/** Valor de un campo como texto para comparar con las categorías (`''` = vacío). */
export function valueKey(v: unknown): string {
  return v === null || v === undefined ? '' : String(v);
}

/** Valores distintos de un campo con cuántas entidades lo tienen (de más a menos frecuente). */
export function distinctValues(rows: Iterable<Readonly<Record<string, unknown>>>, field: string): Array<{ value: string; count: number }> {
  const counts = new Map<string, number>();
  for (const r of rows) {
    const k = valueKey(r[field]);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return [...counts].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count || compareText(a.value, b.value));
}

const hex = (c: string) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(c.trim());
  const n = m ? parseInt(m[1]!, 16) : 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255] as const;
};
const toHex = (rgb: readonly number[]) => '#' + rgb.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('');

/** `n` colores repartidos a lo largo de una rampa. */
export function rampColors(ramp: RampName, n: number): string[] {
  const stops = PALETTES[ramp];
  if (n <= 1) return [stops[stops.length - 1]!];
  return Array.from({ length: n }, (_, i) => {
    const t = (i / (n - 1)) * (stops.length - 1);
    const k = Math.min(stops.length - 2, Math.floor(t));
    const a = hex(stops[k]!);
    const b = hex(stops[k + 1]!);
    const f = t - k;
    return toHex(a.map((v, j) => v + (b[j]! - v) * f));
  });
}

/** Estilo por categorías con los valores más frecuentes (hasta `MAX_CLASSES`); el resto, «Otros». */
export function categoriesStyle(field: string, values: ReadonlyArray<{ value: string }>, colors: readonly string[] = PALETTES.categories): CategoryStyle {
  const top = values.slice(0, MAX_CLASSES);
  return { kind: 'categories', field, classes: top.map((v, i) => ({ value: v.value, color: colors[i % colors.length]! })), otherColor: OTHER_COLOR };
}

const round = (v: number) => {
  if (v === 0 || !Number.isFinite(v)) return v;
  // 4 cifras significativas: límites legibles sin perder la separación entre clases
  const p = Math.pow(10, 3 - Math.floor(Math.log10(Math.abs(v))));
  return Math.round(v * p) / p;
};

/** Límites de `n` rangos: intervalos iguales o cuantiles (mismo número de entidades en cada uno). */
export function rangeBreaks(values: readonly number[], n: number, method: RangeMethod): Array<[number, number]> {
  const nums = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!nums.length) return [];
  const lo = nums[0]!;
  const hi = nums[nums.length - 1]!;
  const k = Math.max(1, Math.min(MAX_CLASSES, Math.round(n)));
  if (lo === hi) return [[lo, hi]];
  const cuts: number[] = [];
  for (let i = 1; i < k; i++) {
    const c = method === 'equal' ? lo + ((hi - lo) * i) / k : nums[Math.min(nums.length - 1, Math.floor((nums.length * i) / k))]!;
    cuts.push(round(c));
  }
  // Sin límites repetidos (cuantiles con muchos valores iguales)
  const inner = [...new Set(cuts)].filter((c) => c > lo && c <= hi);
  const bounds = [lo, ...inner, hi];
  return bounds.slice(0, -1).map((b, i) => [b, bounds[i + 1]!]);
}

/** Estilo por rangos de un campo numérico. */
export function rangesStyle(field: string, values: readonly number[], n = 5, method: RangeMethod = 'equal', ramp: RampName = 'green-red'): RangeStyle {
  const breaks = rangeBreaks(values, n, method);
  const colors = rampColors(ramp, breaks.length);
  return { kind: 'ranges', field, classes: breaks.map(([min, max], i) => ({ min, max, color: colors[i]! })), otherColor: OTHER_COLOR };
}

/** Valores numéricos de un campo (los textos con número cuentan; vacíos y textos, no). */
export function numericValues(rows: Iterable<Readonly<Record<string, unknown>>>, field: string): number[] {
  const out: number[] = [];
  for (const r of rows) {
    const n = toNumber(r[field]);
    if (n !== null) out.push(n);
  }
  return out;
}

function toNumber(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v.trim());
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** Índice de la clase de un valor (`-1` = «Otros»). */
export function classIndex(t: ThematicStyle, v: unknown): number {
  if (t.kind === 'categories') {
    const k = valueKey(v);
    return t.classes.findIndex((c) => c.value === k);
  }
  const n = toNumber(v);
  if (n === null) return -1;
  const last = t.classes.length - 1;
  return t.classes.findIndex((c, i) => n >= c.min && (n < c.max || (i === last && n <= c.max)));
}

/** Color de un valor según el estilo. */
export function thematicColor(t: ThematicStyle, v: unknown): string {
  const i = classIndex(t, v);
  return i < 0 ? t.otherColor : t.classes[i]!.color;
}

/** Entidades de cada clase (la última posición, «Otros»). */
export function classCounts(t: ThematicStyle, rows: Iterable<Readonly<Record<string, unknown>>>): number[] {
  const counts = new Array<number>(t.classes.length + 1).fill(0);
  for (const r of rows) {
    const i = classIndex(t, r[t.field]);
    counts[i < 0 ? t.classes.length : i]!++;
  }
  return counts;
}

/** Expresión de MapLibre con el color de cada entidad. */
export function thematicExpression(t: ThematicStyle): ExpressionSpecification {
  const get: ExpressionSpecification = ['get', t.field];
  if (t.kind === 'categories') {
    if (!t.classes.length) return ['literal', t.otherColor] as unknown as ExpressionSpecification;
    // match no admite etiquetas repetidas
    const seen = new Set<string>();
    const pairs = t.classes.filter((c) => !seen.has(c.value) && seen.add(c.value)).flatMap((c) => [c.value, c.color]);
    return ['match', ['to-string', ['coalesce', get, '']], ...pairs, t.otherColor] as unknown as ExpressionSpecification;
  }
  if (!t.classes.length) return ['literal', t.otherColor] as unknown as ExpressionSpecification;
  // Números y textos con número; el resto, «Otros». Fuera de [min, max] también es «Otros».
  const NONE = -Number.MAX_VALUE;
  const num: ExpressionSpecification = ['to-number', get, NONE];
  const lo = t.classes[0]!.min;
  const hi = t.classes[t.classes.length - 1]!.max;
  const step: unknown[] = ['step', num, t.classes[0]!.color];
  for (let i = 1; i < t.classes.length; i++) step.push(t.classes[i]!.min, t.classes[i]!.color);
  return [
    'case',
    ['any', ['!', ['has', t.field]], ['==', get, null], ['==', get, ''], ['==', num, NONE], ['<', num, lo], ['>', num, hi]],
    t.otherColor,
    step,
  ] as unknown as ExpressionSpecification;
}
