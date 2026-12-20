/**
 * Teselas XYZ generadas a partir de los MDT cargados: alturas de cada píxel (relieve de la vista
 * 3D, en codificación Terrarium, mezcladas con la tesela del relieve base donde el MDT no llega)
 * y sombreado para el mapa en 2D.
 */
import { sampleGrid } from './grid.js';
import type { Dem } from './dem.js';
import type { RgbaImage } from './sources.js';

const EARTH = 40075016.686;

export const tileLng = (x: number, z: number) => (x / 2 ** z) * 360 - 180;
export const tileLat = (y: number, z: number) => {
  const n = Math.PI - (2 * Math.PI * y) / 2 ** z;
  return (180 / Math.PI) * Math.atan(Math.sinh(n));
};

/** [oeste, sur, este, norte] de una tesela. */
export function tileBounds(z: number, x: number, y: number): [number, number, number, number] {
  return [tileLng(x, z), tileLat(y + 1, z), tileLng(x + 1, z), tileLat(y, z)];
}

/** Metros por píxel de una tesela de `size` píxeles en la latitud dada. */
export const pixelMeters = (z: number, lat: number, size = 256) => (EARTH * Math.cos((lat * Math.PI) / 180)) / (2 ** z * size);

/** Zoom en el que un píxel de tesela mide como la celda. */
export const zoomForCell = (cell: number, lat: number, size = 256) => Math.log2((EARTH * Math.cos((lat * Math.PI) / 180)) / (size * cell));

const overlaps = (a: readonly number[], b: readonly number[]) => a[0]! <= b[2]! && a[2]! >= b[0]! && a[1]! <= b[3]! && a[3]! >= b[1]!;

/** ¿Algún MDT toca la tesela? */
export function tileTouchesDems(dems: readonly Dem[], z: number, x: number, y: number): boolean {
  const b = tileBounds(z, x, y);
  return dems.some((d) => overlaps(d.info.bbox, b));
}

/**
 * Alturas de los píxeles de una tesela (con `border` píxeles más por cada lado, para el sombreado):
 * `NaN` donde ningún MDT tiene dato. Donde se solapan, manda el último. Las coordenadas del CRS de
 * cada MDT se calculan en una malla de 17×17 puntos y se interpolan entre ellos (proj4 en cada
 * píxel sería demasiado lento).
 */
export function demTileHeights(dems: readonly Dem[], z: number, x: number, y: number, size = 256, border = 0): Float32Array {
  const n = size + 2 * border;
  const out = new Float32Array(n * n).fill(NaN);
  const bounds = tileBounds(z, x, y);
  const meters = pixelMeters(z, (bounds[1] + bounds[3]) / 2, size);
  const STEPS = 16;
  // Píxel (i, j) → coordenada fraccionaria de tesela
  const tx = (i: number) => x + (i - border + 0.5) / size;
  const ty = (j: number) => y + (j - border + 0.5) / size;
  for (const dem of dems) {
    if (!overlaps(dem.info.bbox, bounds)) continue;
    const level = dem.levelFor(meters);
    const ctrl = new Float64Array((STEPS + 1) * (STEPS + 1) * 2);
    for (let r = 0; r <= STEPS; r++) {
      for (let c = 0; c <= STEPS; c++) {
        const i = (c / STEPS) * (n - 1);
        const j = (r / STEPS) * (n - 1);
        const [px, py] = dem.project(tileLng(tx(i), z), tileLat(ty(j), z));
        const k = (r * (STEPS + 1) + c) * 2;
        ctrl[k] = px;
        ctrl[k + 1] = py;
      }
    }
    for (let j = 0; j < n; j++) {
      const fr = (j / (n - 1)) * STEPS;
      const r0 = Math.min(STEPS - 1, Math.floor(fr));
      const vr = fr - r0;
      for (let i = 0; i < n; i++) {
        const fc = (i / (n - 1)) * STEPS;
        const c0 = Math.min(STEPS - 1, Math.floor(fc));
        const vc = fc - c0;
        const k00 = (r0 * (STEPS + 1) + c0) * 2;
        const k01 = k00 + 2;
        const k10 = k00 + (STEPS + 1) * 2;
        const k11 = k10 + 2;
        const w00 = (1 - vc) * (1 - vr);
        const w01 = vc * (1 - vr);
        const w10 = (1 - vc) * vr;
        const w11 = vc * vr;
        const px = ctrl[k00]! * w00 + ctrl[k01]! * w01 + ctrl[k10]! * w10 + ctrl[k11]! * w11;
        const py = ctrl[k00 + 1]! * w00 + ctrl[k01 + 1]! * w01 + ctrl[k10 + 1]! * w10 + ctrl[k11 + 1]! * w11;
        const h = sampleGrid(level, px, py);
        if (h !== null) out[j * n + i] = h;
      }
    }
  }
  return out;
}

/** Altura de un píxel de Terrarium o Mapbox Terrain-RGB. */
export const decodeHeight = (enc: 'terrarium' | 'mapbox', r: number, g: number, b: number) =>
  enc === 'terrarium' ? r * 256 + g + b / 256 - 32768 : -10000 + (r * 65536 + g * 256 + b) * 0.1;

/**
 * Alturas de la tesela (z, x, y) tomadas de la tesela base (zb, xb, yb), que es ella misma o una
 * antecesora (zb ≤ z): se interpola dentro de la parte que le corresponde.
 */
export function baseTileHeights(img: RgbaImage, enc: 'terrarium' | 'mapbox', z: number, x: number, y: number, zb: number, size = 256): Float32Array {
  const out = new Float32Array(size * size);
  const scale = 2 ** (z - zb);
  const xb = Math.floor(x / scale);
  const yb = Math.floor(y / scale);
  const { width: w, height: h, data } = img;
  const at = (px: number, py: number) => {
    const o = (py * w + px) * 4;
    return decodeHeight(enc, data[o]!, data[o + 1]!, data[o + 2]!);
  };
  for (let j = 0; j < size; j++) {
    const fy = Math.max(0, Math.min(h - 1, ((y - yb * scale + (j + 0.5) / size) / scale) * h - 0.5));
    const y0 = Math.floor(fy);
    const y1 = Math.min(h - 1, y0 + 1);
    const vy = fy - y0;
    for (let i = 0; i < size; i++) {
      const fx = Math.max(0, Math.min(w - 1, ((x - xb * scale + (i + 0.5) / size) / scale) * w - 0.5));
      const x0 = Math.floor(fx);
      const x1 = Math.min(w - 1, x0 + 1);
      const vx = fx - x0;
      out[j * size + i] = at(x0, y0) * (1 - vx) * (1 - vy) + at(x1, y0) * vx * (1 - vy) + at(x0, y1) * (1 - vx) * vy + at(x1, y1) * vx * vy;
    }
  }
  return out;
}

/** Codifica alturas en Terrarium (RGBA); `NaN` → 0 m. */
export function encodeTerrarium(heights: Float32Array): Uint8ClampedArray {
  const out = new Uint8ClampedArray(heights.length * 4);
  for (let i = 0; i < heights.length; i++) {
    const h = heights[i]!;
    const v = (Number.isNaN(h) ? 0 : h) + 32768;
    const r = Math.floor(v / 256);
    const g = Math.floor(v - r * 256);
    const b = Math.floor((v - r * 256 - g) * 256);
    out[i * 4] = r;
    out[i * 4 + 1] = g;
    out[i * 4 + 2] = b;
    out[i * 4 + 3] = 255;
  }
  return out;
}

/**
 * Sombreado (luz del noroeste a 45°) de alturas con un píxel de borde: negro transparente en las
 * sombras y blanco en las laderas iluminadas; transparente sin dato y en lo llano.
 */
export function hillshade(heights: Float32Array, size: number, meters: number): Uint8ClampedArray {
  const n = size + 2;
  const out = new Uint8ClampedArray(size * size * 4);
  // Hacia la luz (x este, y norte, z arriba)
  const az = (315 * Math.PI) / 180;
  const alt = Math.PI / 4;
  const lx = Math.sin(az) * Math.cos(alt);
  const ly = Math.cos(az) * Math.cos(alt);
  const lz = Math.sin(alt);
  const flat = lz;
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const c = heights[(j + 1) * n + i + 1]!;
      const o = (j * size + i) * 4;
      if (Number.isNaN(c)) continue;
      const pick = (ii: number, jj: number) => {
        const v = heights[jj * n + ii]!;
        return Number.isNaN(v) ? c : v;
      };
      // Horn: pendientes hacia el este y hacia el norte (la fila 0 es la del norte)
      const a = pick(i, j);
      const b = pick(i + 1, j);
      const cc = pick(i + 2, j);
      const d = pick(i, j + 1);
      const f = pick(i + 2, j + 1);
      const g = pick(i, j + 2);
      const h = pick(i + 1, j + 2);
      const k = pick(i + 2, j + 2);
      const dzdx = (cc + 2 * f + k - (a + 2 * d + g)) / (8 * meters);
      const dzdy = (a + 2 * b + cc - (g + 2 * h + k)) / (8 * meters);
      const shade = (-dzdx * lx - dzdy * ly + lz) / Math.hypot(dzdx, dzdy, 1);
      if (shade < flat) {
        out[o + 3] = Math.round(Math.min(1, (flat - Math.max(0, shade)) / flat) * 230);
      } else {
        out[o] = out[o + 1] = out[o + 2] = 255;
        out[o + 3] = Math.round(Math.min(1, (shade - flat) / (1 - flat)) * 150);
      }
    }
  }
  return out;
}

/** PNG de una imagen RGBA (en el navegador). */
export async function rgbaToPng(rgba: Uint8ClampedArray, size: number): Promise<ArrayBuffer> {
  const img = new ImageData(rgba as Uint8ClampedArray<ArrayBuffer>, size, size);
  if (typeof OffscreenCanvas !== 'undefined') {
    const c = new OffscreenCanvas(size, size);
    c.getContext('2d')!.putImageData(img, 0, 0);
    return (await c.convertToBlob({ type: 'image/png' })).arrayBuffer();
  }
  const c = Object.assign(document.createElement('canvas'), { width: size, height: size });
  c.getContext('2d')!.putImageData(img, 0, 0);
  const blob = await new Promise<Blob>((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error('png'))), 'image/png'));
  return blob.arrayBuffer();
}
