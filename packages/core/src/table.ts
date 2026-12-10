import type { Geometry } from 'geojson';
import { bbox, getVertices } from './geom/coords.js';
import { areaM2, lengthOf } from './geom/measure.js';
import type { EditorFeature, FieldDef } from './types.js';

/**
 * Operaciones de la tabla de atributos, sin interfaz: búsqueda, orden, filtro por extensión y
 * cálculo de campos.
 */

export type SortDir = 'asc' | 'desc';

/** Texto sin mayúsculas ni acentos, para buscar («Peñalara» = «penalara»). */
export function normalizeText(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();
}

/** Entidades con algún atributo que contiene el texto (sin distinguir mayúsculas ni acentos). */
export function searchRows<T extends Pick<EditorFeature, 'properties'>>(rows: readonly T[], fields: readonly FieldDef[], query: string): T[] {
  const q = normalizeText(query.trim());
  if (!q) return [...rows];
  return rows.filter((f) => fields.some((fd) => {
    const v = f.properties[fd.name];
    return v != null && v !== '' && normalizeText(String(v)).includes(q);
  }));
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const empty = (v: unknown) => v == null || v === '' || (typeof v === 'number' && Number.isNaN(v));

/**
 * Ordena por un campo (orden estable). Los números se comparan como números, el texto en orden
 * natural («calle 2» antes que «calle 10») y los vacíos van siempre al final.
 */
export function sortRows<T extends Pick<EditorFeature, 'properties'>>(rows: readonly T[], field: FieldDef, dir: SortDir): T[] {
  const sign = dir === 'asc' ? 1 : -1;
  const numeric = field.type === 'number' || field.type === 'integer';
  const cmp = (a: unknown, b: unknown): number => {
    if (numeric) {
      const x = Number(a);
      const y = Number(b);
      if (Number.isFinite(x) && Number.isFinite(y)) return x - y;
    }
    if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b);
    return collator.compare(String(a), String(b));
  };
  return rows
    .map((f, i) => ({ f, i, v: f.properties[field.name] }))
    .sort((a, b) => {
      const ea = empty(a.v);
      const eb = empty(b.v);
      if (ea || eb) return ea === eb ? a.i - b.i : ea ? 1 : -1;
      return sign * cmp(a.v, b.v) || a.i - b.i;
    })
    .map((x) => x.f);
}

/** La geometría toca la extensión `[oeste, sur, este, norte]`. */
export function intersectsBounds(g: Geometry | null, b: readonly [number, number, number, number]): boolean {
  const bb = bbox(g);
  return !!bb && bb[0] <= b[2] && bb[2] >= b[0] && bb[1] <= b[3] && bb[3] >= b[1];
}

/** De dónde sale el valor al calcular un campo. */
export type FieldCalcSource =
  | { kind: 'value'; value: unknown }
  | { kind: 'field'; field: string }
  /** Longitud de las líneas o perímetro de los polígonos (m). */
  | { kind: 'length' }
  /** Área de los polígonos (m²). */
  | { kind: 'area' }
  | { kind: 'zmin' }
  | { kind: 'zmax' }
  | { kind: 'vertices' };

/** Convierte un valor al tipo del campo (`null` si no se puede). */
export function coerceValue(v: unknown, type: FieldDef['type'], decimals?: number): unknown {
  if (v == null || v === '') return null;
  switch (type) {
    case 'number': {
      const n = typeof v === 'number' ? v : Number(String(v).replace(',', '.'));
      if (!Number.isFinite(n)) return null;
      return decimals === undefined ? n : Number(n.toFixed(decimals));
    }
    case 'integer': {
      const n = typeof v === 'number' ? v : Number(String(v).replace(',', '.'));
      return Number.isFinite(n) ? Math.round(n) : null;
    }
    case 'boolean':
      if (typeof v === 'boolean') return v;
      if (typeof v === 'number') return v !== 0;
      return /^(true|1|s[ií]|yes|verdadero)$/i.test(String(v).trim()) ? true : /^(false|0|no|falso)$/i.test(String(v).trim()) ? false : null;
    case 'date':
    case 'string':
      return typeof v === 'number' && decimals !== undefined ? v.toFixed(decimals) : String(v);
  }
}

/** Valor calculado para una entidad, ya en el tipo del campo de destino. */
export function computeFieldValue(f: Pick<EditorFeature, 'geometry' | 'properties'>, target: FieldDef, source: FieldCalcSource, decimals?: number): unknown {
  const zs = () => getVertices(f.geometry).map((v) => v.coord[2]).filter((z): z is number => typeof z === 'number' && Number.isFinite(z));
  let v: unknown;
  switch (source.kind) {
    case 'value':
      v = source.value;
      break;
    case 'field':
      v = f.properties[source.field];
      break;
    case 'length':
      v = f.geometry ? lengthOf(f.geometry) : null;
      break;
    case 'area':
      v = f.geometry && /Polygon/.test(f.geometry.type) ? areaM2(f.geometry) : null;
      break;
    case 'zmin': {
      const z = zs();
      v = z.length ? Math.min(...z) : null;
      break;
    }
    case 'zmax': {
      const z = zs();
      v = z.length ? Math.max(...z) : null;
      break;
    }
    case 'vertices':
      v = f.geometry ? getVertices(f.geometry).length : null;
      break;
  }
  return coerceValue(v, target.type, source.kind === 'value' || source.kind === 'field' || source.kind === 'vertices' ? undefined : (decimals ?? 2));
}
