import { numeric } from './core.js';

/**
 * Estadísticas de una lista de valores, con los mismos nombres que QGIS: para números, `count`,
 * `unique`, `min`, `max`, `range`, `sum`, `mean`, `median`, `stddev`, `cv`, `minority`, `majority`,
 * `q1`, `q3`, `iqr`, `empty` y `filled`; para textos, también `min_length`, `max_length` y `mean_length`.
 */

export const NUMERIC_STATS = ['count', 'unique', 'empty', 'filled', 'min', 'max', 'range', 'sum', 'mean', 'median', 'stddev', 'cv', 'minority', 'majority', 'q1', 'q3', 'iqr'] as const;
export const TEXT_STATS = ['count', 'unique', 'empty', 'filled', 'min', 'max', 'min_length', 'max_length', 'mean_length', 'minority', 'majority'] as const;
export type StatId = (typeof NUMERIC_STATS)[number] | (typeof TEXT_STATS)[number];
export const ALL_STATS: readonly StatId[] = [...new Set<StatId>([...NUMERIC_STATS, ...TEXT_STATS])];

const isEmpty = (v: unknown) => v === null || v === undefined || (typeof v === 'string' && v.trim() === '');

/** Cuartil por interpolación lineal (como QGIS). */
function quantile(sorted: number[], q: number): number | null {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

/** ¿Son numéricos los valores (todos los que no están vacíos)? */
export function looksNumeric(values: unknown[]): boolean {
  const filled = values.filter((v) => !isEmpty(v));
  return filled.length > 0 && filled.every((v) => numeric(v) !== null);
}

/** Valor más y menos frecuente (en empate, el primero que aparece). */
function modes(values: unknown[]): { majority: unknown; minority: unknown } {
  const counts = new Map<string, { v: unknown; n: number }>();
  for (const v of values) {
    const k = JSON.stringify(v);
    const c = counts.get(k);
    if (c) c.n++;
    else counts.set(k, { v, n: 1 });
  }
  let majority: { v: unknown; n: number } | null = null;
  let minority: { v: unknown; n: number } | null = null;
  for (const c of counts.values()) {
    if (!majority || c.n > majority.n) majority = c;
    if (!minority || c.n < minority.n) minority = c;
  }
  return { majority: majority?.v ?? null, minority: minority?.v ?? null };
}

export function computeStats(values: unknown[], asNumbers = looksNumeric(values)): Partial<Record<StatId, number | string | null>> {
  const filled = values.filter((v) => !isEmpty(v));
  const base = { count: values.length, empty: values.length - filled.length, filled: filled.length, unique: new Set(filled.map((v) => JSON.stringify(v))).size };
  if (asNumbers) {
    const nums = filled.map((v) => numeric(v)!).sort((a, b) => a - b);
    const n = nums.length;
    const sum = nums.reduce((s, x) => s + x, 0);
    const mean = n ? sum / n : null;
    const variance = n ? nums.reduce((s, x) => s + (x - mean!) ** 2, 0) / n : null;
    const stddev = variance === null ? null : Math.sqrt(variance);
    const q1 = quantile(nums, 0.25);
    const q3 = quantile(nums, 0.75);
    const m = modes(nums);
    return {
      ...base,
      min: n ? nums[0]! : null,
      max: n ? nums[n - 1]! : null,
      range: n ? nums[n - 1]! - nums[0]! : null,
      sum,
      mean,
      median: quantile(nums, 0.5),
      stddev,
      cv: mean && stddev !== null ? stddev / mean : null,
      minority: m.minority as number | null,
      majority: m.majority as number | null,
      q1,
      q3,
      iqr: q1 !== null && q3 !== null ? q3 - q1 : null,
    };
  }
  const texts = filled.map((v) => String(v));
  const sorted = [...texts].sort((a, b) => a.localeCompare(b));
  const lens = texts.map((s) => s.length);
  const m = modes(texts);
  return {
    ...base,
    min: sorted[0] ?? null,
    max: sorted[sorted.length - 1] ?? null,
    min_length: lens.length ? Math.min(...lens) : null,
    max_length: lens.length ? Math.max(...lens) : null,
    mean_length: lens.length ? lens.reduce((s, x) => s + x, 0) / lens.length : null,
    minority: (m.minority as string | null) ?? null,
    majority: (m.majority as string | null) ?? null,
  };
}
