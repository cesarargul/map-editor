import type { Position } from 'geojson';
import type { Map as MlMap } from 'maplibre-gl';
import { fromMercator, toMercator } from '../geom/coords.js';

/**
 * Captura de la vista del mapa para el asistente: una imagen (JPEG en base64) con una cuadrícula
 * numerada en píxeles de la imagen y la correspondencia afín píxel → Web Mercator de ese momento,
 * para convertir después las posiciones que el modelo indica en la imagen aunque el mapa se haya movido.
 */
export interface MapCapture {
  /** JPEG en base64 (sin el prefijo `data:`). */
  data: string;
  mediaType: 'image/jpeg';
  width: number;
  height: number;
  /** Separación de la cuadrícula, en las unidades de `grid` (píxeles, o 100 en la escala 0–1000). */
  gridStep: number;
  /** Unidades de los rótulos de la cuadrícula: píxeles de la imagen o la escala 0–1000 de cada lado. */
  grid: CaptureGrid;
  /** Metros sobre el terreno por píxel de la imagen (en el centro). */
  metresPerPixel: number;
  /** Extensión [oeste, sur, este, norte] en grados. */
  extent: [number, number, number, number];
  /** Esquinas en Web Mercator: arriba-izquierda, arriba-derecha y abajo-izquierda de la imagen. */
  corners: [Position, Position, Position];
}

/**
 * Unidades en que el modelo da las posiciones: píxeles de la imagen o la escala 0–1000 de cada lado
 * (con la que se entrenan Gemini y Qwen para señalar cosas en una imagen).
 */
export type CaptureGrid = 'pixels' | 'normalized';

/** Lado mayor de la imagen por defecto (los modelos reducen las imágenes más grandes). */
export const CAPTURE_SIZE = 1536;

/** Posición (lon/lat) de un píxel de la imagen de una captura. */
export function pixelToLngLat(cap: Pick<MapCapture, 'width' | 'height' | 'corners'>, x: number, y: number): Position {
  const [a, b, c] = cap.corners;
  const u = x / cap.width;
  const v = y / cap.height;
  return fromMercator([a[0]! + u * (b[0]! - a[0]!) + v * (c[0]! - a[0]!), a[1]! + u * (b[1]! - a[1]!) + v * (c[1]! - a[1]!)]);
}

/** Píxel de la imagen de una captura donde cae una posición (lon/lat). */
export function lngLatToPixel(cap: Pick<MapCapture, 'width' | 'height' | 'corners'>, p: Position): [number, number] {
  const [a, b, c] = cap.corners;
  const m = toMercator(p);
  const ux = b[0]! - a[0]!;
  const uy = b[1]! - a[1]!;
  const vx = c[0]! - a[0]!;
  const vy = c[1]! - a[1]!;
  const det = ux * vy - uy * vx;
  const dx = m[0]! - a[0]!;
  const dy = m[1]! - a[1]!;
  return [((dx * vy - dy * vx) / det) * cap.width, ((ux * dy - uy * dx) / det) * cap.height];
}

/** Paso «redondo» de la cuadrícula: unas 8–12 divisiones en el lado mayor. */
export function gridStepFor(size: number): number {
  const raw = size / 10;
  const steps = [25, 50, 100, 200, 250, 500];
  return steps.find((s) => s >= raw * 0.75) ?? 500;
}

/** Espera a que el mapa termine de cargar (o `timeout` ms) y devuelve si llegó a estar quieto. */
export function waitIdle(map: MlMap, timeout = 8000): Promise<boolean> {
  if (map.loaded() && map.areTilesLoaded()) return Promise.resolve(true);
  return new Promise((resolve) => {
    const t = setTimeout(() => {
      map.off('idle', done);
      resolve(false);
    }, timeout);
    const done = () => {
      clearTimeout(t);
      resolve(true);
    };
    map.once('idle', done);
  });
}

/** Captura la vista para el asistente: reducida a `maxSize` px de lado mayor, con la cuadrícula y en JPEG. */
export async function captureMap(map: MlMap, opts: { maxSize?: number; quality?: number; grid?: CaptureGrid } = {}): Promise<MapCapture> {
  const { out, ctx, view } = await grab(map, opts.maxSize ?? CAPTURE_SIZE);
  const { width, height } = view;
  const grid = opts.grid ?? 'pixels';
  const gridStep = grid === 'normalized' ? 100 : gridStepFor(Math.max(width, height));
  if (grid === 'normalized') drawNormalizedGrid(ctx, width, height);
  else drawGrid(ctx, width, height, gridStep);
  const url = out.toDataURL('image/jpeg', opts.quality ?? 0.85);
  return { data: url.slice(url.indexOf(',') + 1), mediaType: 'image/jpeg', gridStep, grid, ...view };
}

/** Geometría de una captura: tamaño, escala, extensión y esquinas (sin la imagen codificada). */
export type CaptureView = Pick<MapCapture, 'width' | 'height' | 'metresPerPixel' | 'extent' | 'corners'>;

/** Captura la vista como píxeles RGBA (para el recorte de objetos), sin cuadrícula. */
export async function captureImage(map: MlMap, opts: { maxSize?: number } = {}): Promise<CaptureView & { rgba: Uint8ClampedArray }> {
  const { ctx, view } = await grab(map, opts.maxSize ?? 1024);
  return { ...view, rgba: ctx.getImageData(0, 0, view.width, view.height).data };
}

/**
 * Copia el lienzo de WebGL justo después de pintar (no hace falta `preserveDrawingBuffer`), reducido
 * a `maxSize` px de lado mayor, y la correspondencia de sus píxeles con el terreno.
 */
async function grab(map: MlMap, maxSize: number): Promise<{ out: HTMLCanvasElement; ctx: CanvasRenderingContext2D; view: CaptureView }> {
  const canvas = map.getCanvas();
  const cssW = canvas.clientWidth || canvas.width;
  const cssH = canvas.clientHeight || canvas.height;
  // Como mucho el tamaño real del lienzo (en píxeles del dispositivo)
  const scale = Math.min(maxSize / Math.max(cssW, cssH), canvas.width / cssW);
  const width = Math.max(1, Math.round(cssW * scale));
  const height = Math.max(1, Math.round(cssH * scale));
  const out = document.createElement('canvas');
  out.width = width;
  out.height = height;
  const ctx = out.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('No 2D canvas');
  await new Promise<void>((resolve) => {
    map.once('render', () => {
      ctx.drawImage(canvas, 0, 0, width, height);
      resolve();
    });
    map.triggerRepaint();
  });
  const corners = [map.unproject([0, 0]), map.unproject([cssW, 0]), map.unproject([0, cssH])].map((p) => toMercator([p.lng, p.lat])) as [Position, Position, Position];
  const b = map.getBounds();
  const centre = map.getCenter();
  // Metros Web Mercator por píxel de la imagen, corregidos con la escala de la latitud
  const mercPerPx = Math.hypot(corners[1][0]! - corners[0][0]!, corners[1][1]! - corners[0][1]!) / width;
  const metresPerPixel = mercPerPx * Math.cos((centre.lat * Math.PI) / 180);
  return { out, ctx, view: { width, height, metresPerPixel, extent: [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()], corners } };
}

/** Cuadrícula de la escala 0–1000: una línea cada 100 en cada lado, con su valor en los bordes. */
function drawNormalizedGrid(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  ctx.save();
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(255, 0, 255, 0.45)';
  ctx.beginPath();
  for (let v = 100; v < 1000; v += 100) {
    const x = Math.round((v / 1000) * w) + 0.5;
    const y = Math.round((v / 1000) * h) + 0.5;
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
  }
  ctx.stroke();
  ctx.font = 'bold 12px sans-serif';
  ctx.textBaseline = 'top';
  const label = (text: string, x: number, y: number) => {
    const tw = ctx.measureText(text).width;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.fillRect(x, y, tw + 4, 14);
    ctx.fillStyle = '#a0007a';
    ctx.fillText(text, x + 2, y + 1);
  };
  for (let v = 100; v < 1000; v += 100) {
    label(String(v), Math.round((v / 1000) * w) + 2, 2);
    label(String(v), 2, Math.round((v / 1000) * h) + 2);
  }
  ctx.restore();
}

/** Cuadrícula fina con las coordenadas de píxel en los bordes (para que el modelo se oriente). */
function drawGrid(ctx: CanvasRenderingContext2D, w: number, h: number, step: number): void {
  ctx.save();
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(255, 0, 255, 0.45)';
  ctx.beginPath();
  for (let x = step; x < w; x += step) {
    ctx.moveTo(x + 0.5, 0);
    ctx.lineTo(x + 0.5, h);
  }
  for (let y = step; y < h; y += step) {
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(w, y + 0.5);
  }
  ctx.stroke();
  ctx.font = 'bold 12px sans-serif';
  ctx.textBaseline = 'top';
  const label = (text: string, x: number, y: number) => {
    const tw = ctx.measureText(text).width;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.fillRect(x, y, tw + 4, 14);
    ctx.fillStyle = '#a0007a';
    ctx.fillText(text, x + 2, y + 1);
  };
  for (let x = step; x < w; x += step) label(String(x), x + 2, 2);
  for (let y = step; y < h; y += step) label(String(y), 2, y + 2);
  ctx.restore();
}
