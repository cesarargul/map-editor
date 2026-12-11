import type { Geometry, Position } from 'geojson';
import { fromMercator, toMercator } from '../geom/coords.js';
import type { FieldDef } from '../types.js';

/**
 * Piezas comunes de los procesos: entidades y capas de trabajo, progreso con cancelación y un
 * sistema de coordenadas plano local en metros.
 */

export interface ProcessFeature {
  /** Identificador de la entidad en el editor (para seleccionar o editar en su sitio). */
  id?: string;
  geometry: Geometry;
  properties: Record<string, unknown>;
}

export interface ProcessLayer {
  /** Identificador de la capa en el editor. */
  id?: string;
  /** Nombre de la capa (para nombres de resultados y campos como `layer`). */
  name?: string;
  /** CRS de la capa (código), para resultados y coordenadas en ese sistema. */
  crs?: string;
  fields: FieldDef[];
  features: ProcessFeature[];
}

export interface ProcessOutput {
  fields: FieldDef[];
  features: ProcessFeature[];
}

export interface ProcessContext {
  signal?: AbortSignal;
  /** Fracción hecha (0–1). */
  onProgress?: (fraction: number) => void;
}

/** Proceso cancelado con `AbortSignal`. */
export class ProcessCancelled extends Error {
  constructor() {
    super('Proceso cancelado');
    this.name = 'AbortError';
  }
}

/** Error de un proceso con un texto para el usuario. */
export class ProcessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProcessError';
  }
}

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** Cede el hilo cada ~30 ms para no congelar la pantalla; informa del progreso y atiende la cancelación. */
export class Ticker {
  private last = now();
  constructor(
    private readonly ctx: ProcessContext,
    private readonly total: number,
    private readonly from = 0,
    private readonly span = 1,
  ) {}

  async step(done: number): Promise<void> {
    if (this.ctx.signal?.aborted) throw new ProcessCancelled();
    if (now() - this.last < 30) return;
    this.ctx.onProgress?.(this.from + this.span * Math.min(1, done / Math.max(1, this.total)));
    await new Promise((r) => setTimeout(r, 0));
    this.last = now();
    if (this.ctx.signal?.aborted) throw new ProcessCancelled();
  }
}

/** Recorre una lista cediendo el hilo de vez en cuando. */
export async function eachTicked<T>(items: readonly T[], ctx: ProcessContext, fn: (item: T, i: number) => void | Promise<void>, from = 0, span = 1): Promise<void> {
  const tick = new Ticker(ctx, items.length, from, span);
  for (let i = 0; i < items.length; i++) {
    await tick.step(i);
    await fn(items[i]!, i);
  }
}

export type XY = [number, number];

/**
 * Sistema plano local en metros: Web Mercator escalado por el coseno de una latitud de referencia.
 * Cerca de esa latitud (decenas de kilómetros) las distancias y áreas salen con error despreciable.
 */
export class Frame {
  readonly k: number;
  constructor(readonly lat0: number) {
    this.k = Math.cos((Math.max(-85, Math.min(85, lat0)) * Math.PI) / 180);
  }
  /** lon/lat → metros. */
  fwd(p: Position): XY {
    const m = toMercator(p);
    return [m[0]! * this.k, m[1]! * this.k];
  }
  /** metros → lon/lat. */
  inv(x: number, y: number): Position {
    return fromMercator([x / this.k, y / this.k]);
  }
  /** metros → lon/lat con Z (si se da). */
  invZ(x: number, y: number, z: number | undefined): Position {
    const p = this.inv(x, y);
    return z === undefined || !Number.isFinite(z) ? p : [p[0]!, p[1]!, z];
  }
}

/** Marco local para unas geometrías (latitud media de su extensión). */
export function frameFor(geoms: Iterable<Geometry | null | undefined>): Frame {
  let min = Infinity;
  let max = -Infinity;
  for (const g of geoms) {
    if (!g) continue;
    visit(g, (p) => {
      if (p[1]! < min) min = p[1]!;
      if (p[1]! > max) max = p[1]!;
    });
  }
  return new Frame(Number.isFinite(min) ? (min + max) / 2 : 0);
}

function visit(g: Geometry, fn: (p: Position) => void): void {
  switch (g.type) {
    case 'Point':
      fn(g.coordinates);
      break;
    case 'MultiPoint':
    case 'LineString':
      g.coordinates.forEach(fn);
      break;
    case 'MultiLineString':
    case 'Polygon':
      g.coordinates.forEach((r) => r.forEach(fn));
      break;
    case 'MultiPolygon':
      g.coordinates.forEach((p) => p.forEach((r) => r.forEach(fn)));
      break;
    case 'GeometryCollection':
      g.geometries.forEach((x) => visit(x, fn));
      break;
  }
}

/** Copia de una lista de campos. */
export const copyFields = (fields: FieldDef[]): FieldDef[] => fields.map((f) => ({ ...f }));

/** Añade campos nuevos al final; si el nombre ya existe, lo sustituye (como QGIS al calcular campos). */
export function withFields(fields: FieldDef[], extra: FieldDef[]): FieldDef[] {
  const out = copyFields(fields).filter((f) => !extra.some((e) => e.name.toLowerCase() === f.name.toLowerCase()));
  return [...out, ...extra.map((f) => ({ ...f }))];
}

/**
 * Campos de la entrada seguidos de los de la otra capa (con `prefix`); si un nombre ya existe, se le
 * añade `_2` (o `_3`…), como QGIS. Devuelve también cómo pasar las propiedades de cada lado.
 */
export function combineFields(a: FieldDef[], b: FieldDef[], prefix = ''): { fields: FieldDef[]; bNames: Map<string, string> } {
  const used = new Set(a.map((f) => f.name.toLowerCase()));
  const bNames = new Map<string, string>();
  const fields = [...a.map((f) => ({ ...f }))];
  for (const f of b) {
    const base = `${prefix}${f.name}`;
    let name = base;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base}_${n}`;
    used.add(name.toLowerCase());
    bNames.set(f.name, name);
    fields.push({ ...f, name });
  }
  return { fields, bNames };
}

/** Campos combinados y la función que junta las propiedades de una entidad de cada lado (o `null`). */
export function combined(a: FieldDef[], b: FieldDef[], prefix = '') {
  const { fields, bNames } = combineFields(a, b, prefix);
  const props = (pa: Record<string, unknown> | null, pb: Record<string, unknown> | null): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const f of a) out[f.name] = pa ? (pa[f.name] ?? null) : null;
    for (const f of b) out[bNames.get(f.name)!] = pb ? (pb[f.name] ?? null) : null;
    return out;
  };
  return { fields, props, bNames };
}

/** Solo los campos elegidos (todos si la lista está vacía), en su orden. */
export function pickFields(fields: FieldDef[], names: readonly string[] | undefined): FieldDef[] {
  if (!names?.length) return copyFields(fields);
  return fields.filter((f) => names.includes(f.name)).map((f) => ({ ...f }));
}

/** Nombre libre para un campo nuevo (añade `_2`… si ya existe). */
export function freeName(fields: FieldDef[], name: string): string {
  const used = new Set(fields.map((f) => f.name.toLowerCase()));
  let out = name;
  for (let n = 2; used.has(out.toLowerCase()); n++) out = `${name}_${n}`;
  return out;
}

/** Valor numérico de un atributo (acepta números en texto con coma decimal), o `null`. */
export function numeric(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v.trim().replace(',', '.'));
    return Number.isFinite(n) ? n : null;
  }
  if (typeof v === 'boolean') return v ? 1 : 0;
  return null;
}

/** Generador pseudoaleatorio con semilla (mulberry32), para resultados reproducibles en pruebas. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
