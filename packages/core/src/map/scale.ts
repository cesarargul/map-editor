/**
 * Escala del mapa (1:N) y visibilidad por escala de las capas y de sus etiquetas.
 *
 * La escala se calcula como la de la pantalla: 96 píxeles CSS por pulgada (1 px = 0,264583 mm), igual
 * que QGIS y la barra de escala. En Web Mercator depende de la latitud, así que el nivel de zoom de
 * una escala cambia al moverse de norte a sur (el editor lo recalcula al mover el mapa).
 */

/** Metros de una pulgada / píxeles CSS por pulgada. */
const METERS_PER_PIXEL_ON_SCREEN = 0.0254 / 96;
/** Circunferencia del ecuador en Web Mercator (m). */
const EARTH_CIRCUMFERENCE = 2 * Math.PI * 6378137;
/** Teselas de MapLibre: 512 px en el zoom 0. */
const TILE_SIZE = 512;

/** Escalas que se ofrecen en la interfaz. */
export const SCALE_PRESETS = [500, 1000, 2000, 5000, 10000, 25000, 50000, 100000, 250000, 500000, 1000000, 5000000] as const;

/**
 * Límites de escala (denominadores). `minScale`: la más alejada a la que se ve (p. ej. 50 000: al
 * alejarse más, a 1:60 000, se oculta); `maxScale`: la más cercana (p. ej. 500: al acercarse más, a
 * 1:400, se oculta). Sin definir (o 0), sin límite.
 */
export interface ScaleRange {
  minScale?: number;
  maxScale?: number;
}

const cosLat = (lat: number) => Math.max(0.01, Math.cos((Math.max(-85, Math.min(85, lat)) * Math.PI) / 180));

/** Denominador de la escala a un nivel de zoom de MapLibre y una latitud. */
export function scaleForZoom(zoom: number, lat: number): number {
  const metersPerPixel = (EARTH_CIRCUMFERENCE * cosLat(lat)) / (TILE_SIZE * 2 ** zoom);
  return metersPerPixel / METERS_PER_PIXEL_ON_SCREEN;
}

/** Nivel de zoom de MapLibre al que el mapa está a esa escala en esa latitud. */
export function zoomForScale(scale: number, lat: number): number {
  return Math.log2((EARTH_CIRCUMFERENCE * cosLat(lat)) / (TILE_SIZE * scale * METERS_PER_PIXEL_ON_SCREEN));
}

const limit = (v: number | undefined) => (v !== undefined && Number.isFinite(v) && v > 0 ? v : undefined);

/** Límites válidos (positivos) o `undefined`; si están al revés, se intercambian. */
export function normalizeScaleRange(range: ScaleRange): { minScale?: number; maxScale?: number } {
  let min = limit(range.minScale);
  let max = limit(range.maxScale);
  if (min !== undefined && max !== undefined && max > min) [min, max] = [max, min];
  return { ...(min !== undefined ? { minScale: Math.round(min) } : {}), ...(max !== undefined ? { maxScale: Math.round(max) } : {}) };
}

/** Si hay algún límite de escala. */
export function hasScaleRange(range: ScaleRange | undefined): boolean {
  return !!range && (limit(range.minScale) !== undefined || limit(range.maxScale) !== undefined);
}

/** Si a la escala `scale` se ve lo que tiene esos límites (más alejada que `minScale` u ocultos, y más cercana que `maxScale`). */
export function inScaleRange(range: ScaleRange | undefined, scale: number): boolean {
  if (!range) return true;
  const { minScale, maxScale } = normalizeScaleRange(range);
  if (minScale !== undefined && scale > minScale) return false;
  if (maxScale !== undefined && scale < maxScale) return false;
  return true;
}

/**
 * Rango de zoom de MapLibre para esos límites en esa latitud (`minzoom` incluido, `maxzoom` excluido),
 * redondeado para no reaplicarlo por cambios mínimos de latitud.
 */
export function zoomRangeFor(range: ScaleRange | undefined, lat: number): [number, number] {
  const { minScale, maxScale } = normalizeScaleRange(range ?? {});
  const round = (z: number) => Math.round(z * 1000) / 1000;
  const minzoom = minScale !== undefined ? Math.max(0, round(zoomForScale(minScale, lat))) : 0;
  const maxzoom = maxScale !== undefined ? Math.min(24, round(zoomForScale(maxScale, lat))) : 24;
  return [minzoom, Math.max(minzoom, maxzoom)];
}

/** Redondea una escala para mostrarla: 2 cifras significativas a partir de 1:1 000 (1:4 512 → 1:4 500). */
export function roundScale(scale: number): number {
  if (!Number.isFinite(scale) || scale <= 0) return 0;
  if (scale < 1000) return Math.max(1, Math.round(scale / 10) * 10);
  const p = 10 ** (Math.floor(Math.log10(scale)) - 1);
  return Math.round(scale / p) * p;
}

/** Denominador de una escala escrita («1:5.000», «5000», «1/25 000»); vacía o no válida, `undefined`. */
export function parseScale(text: string): number | undefined {
  const digits = text.replace(/^\s*1\s*[:/]/, '').replace(/[^0-9]/g, '');
  const n = Number(digits);
  return digits && n > 0 ? n : undefined;
}
