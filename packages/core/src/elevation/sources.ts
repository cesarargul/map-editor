/**
 * Fuentes de altura: el MDT del IGN (WCS, 5 m y 25 m, solo España) y las teselas de relieve
 * globales (Terrarium o Mapbox Terrain-RGB, las mismas que la vista 3D).
 */
import type { Position } from 'geojson';
import { parseAsc, sampleGrid, type HeightGrid } from './grid.js';

export type MdtSource = 'ign5' | 'ign25' | 'global';

export interface HeightsOptions {
  signal?: AbortSignal;
  /** Fracción hecha (0–1). */
  onProgress?: (done: number) => void;
}

export interface ElevationSource {
  /** Alturas de puntos (lon, lat); `null` donde la fuente no tiene dato. */
  heights(points: Position[], opts?: HeightsOptions): Promise<(number | null)[]>;
  /** Metros entre muestras para seguir la superficie a lo largo de un tramo (tamaño de celda del MDT). */
  resolution?(lat: number): number | null;
  /** Fracciones (0–1) del tramo a→b donde la superficie cambia de pendiente (aristas de un TIN). */
  breaks?(a: Position, b: Position): number[];
}

/** Descarga de texto o binario (el editor la da con la vuelta por el proxy si hace falta). */
export interface Fetcher {
  text(url: string, signal?: AbortSignal): Promise<string>;
  blob(url: string, signal?: AbortSignal): Promise<Blob>;
}

export const IGN_WCS = 'https://servicios.idee.es/wcs-inspire/mdt';

/** Ejecuta tareas con un máximo en paralelo. */
async function pool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>, signal?: AbortSignal): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      await fn(items[next++]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/** Agrupa los puntos por tesela (clave) y pide cada tesela una vez; la caché vive con la fuente. */
abstract class TiledSource<Tile> implements ElevationSource {
  private cache = new Map<string, Promise<Tile | null>>();
  protected abstract keyOf(lon: number, lat: number): string;
  protected abstract load(key: string, signal?: AbortSignal): Promise<Tile | null>;
  protected abstract sample(tile: Tile, lon: number, lat: number): number | null;

  async heights(points: Position[], opts: HeightsOptions = {}): Promise<(number | null)[]> {
    const byKey = new Map<string, number[]>();
    points.forEach((p, i) => {
      const k = this.keyOf(p[0]!, p[1]!);
      let arr = byKey.get(k);
      if (!arr) byKey.set(k, (arr = []));
      arr.push(i);
    });
    const out: (number | null)[] = points.map(() => null);
    let done = 0;
    await pool(
      [...byKey],
      6,
      async ([k, idx]) => {
        let pr = this.cache.get(k);
        if (!pr) {
          pr = this.load(k, opts.signal).catch((err) => {
            this.cache.delete(k);
            if ((err as Error)?.name === 'AbortError') throw err;
            return null;
          });
          this.cache.set(k, pr);
        }
        const tile = await pr;
        if (tile) for (const i of idx) out[i] = this.sample(tile, points[i]![0]!, points[i]![1]!);
        opts.onProgress?.(++done / byKey.size);
      },
      opts.signal,
    );
    return out;
  }
}

/** MDT del IGN por WCS 2.0 (ESRI ASCII Grid), en teselas de grados con una celda de margen. */
export class IgnMdtSource extends TiledSource<HeightGrid> {
  private readonly step: number;
  private readonly coverage: string;

  constructor(
    private readonly fetcher: Fetcher,
    res: 5 | 25,
    private readonly url = IGN_WCS,
  ) {
    super();
    this.step = res === 5 ? 0.01 : 0.05;
    this.coverage = `Elevacion4258_${res}`;
    this.res = res;
  }

  private readonly res: number;

  resolution(): number {
    return this.res;
  }

  protected keyOf(lon: number, lat: number): string {
    return `${Math.floor(lon / this.step)},${Math.floor(lat / this.step)}`;
  }

  protected async load(key: string, signal?: AbortSignal): Promise<HeightGrid | null> {
    const [i, j] = key.split(',').map(Number) as [number, number];
    const pad = this.step / 20;
    const f = (n: number) => n.toFixed(6);
    const w = i * this.step - pad;
    const s = j * this.step - pad;
    const e = (i + 1) * this.step + pad;
    const n = (j + 1) * this.step + pad;
    const url = `${this.url}?SERVICE=WCS&VERSION=2.0.1&REQUEST=GetCoverage&COVERAGEID=${this.coverage}&SUBSET=Lat(${f(s)},${f(n)})&SUBSET=Long(${f(w)},${f(e)})&FORMAT=application/asc`;
    const text = await this.fetcher.text(url, signal);
    if (!/ncols/i.test(text)) return null; // excepción del servicio (fuera de cobertura)
    return parseAsc(text);
  }

  protected sample(g: HeightGrid, lon: number, lat: number): number | null {
    return sampleGrid(g, lon, lat);
  }
}

export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8ClampedArray | Uint8Array;
}

/** Decodifica una imagen en el navegador (createImageBitmap + canvas). */
export async function decodeImage(blob: Blob): Promise<RgbaImage> {
  const bmp = await createImageBitmap(blob);
  const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(bmp.width, bmp.height) : Object.assign(document.createElement('canvas'), { width: bmp.width, height: bmp.height });
  const ctx = (canvas as HTMLCanvasElement).getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D;
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  const img = ctx.getImageData(0, 0, bmp.width || canvas.width, bmp.height || canvas.height);
  return { width: img.width, height: img.height, data: img.data };
}

export interface TerrainTilesOptions {
  url: string;
  encoding: 'terrarium' | 'mapbox';
  zoom: number;
  decode?: (blob: Blob) => Promise<RgbaImage>;
}

const decodeHeight = (enc: 'terrarium' | 'mapbox', r: number, g: number, b: number) =>
  enc === 'terrarium' ? r * 256 + g + b / 256 - 32768 : -10000 + (r * 65536 + g * 256 + b) * 0.1;

/** Teselas de relieve XYZ (las de la vista 3D). */
export class TerrainTilesSource extends TiledSource<{ z: number; x: number; y: number; img: RgbaImage }> {
  constructor(
    private readonly fetcher: Fetcher,
    private readonly opts: TerrainTilesOptions,
  ) {
    super();
  }

  /** Tamaño de un píxel de la tesela a esa latitud. */
  resolution(lat: number): number {
    return (40075016.686 * Math.cos((lat * Math.PI) / 180)) / (2 ** this.opts.zoom * 256);
  }

  private tileXY(lon: number, lat: number): [number, number] {
    const n = 2 ** this.opts.zoom;
    const x = ((lon + 180) / 360) * n;
    const s = Math.sin((Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI) / 180);
    const y = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n;
    return [x, y];
  }

  protected keyOf(lon: number, lat: number): string {
    const [x, y] = this.tileXY(lon, lat);
    const n = 2 ** this.opts.zoom;
    return `${Math.max(0, Math.min(n - 1, Math.floor(x)))},${Math.max(0, Math.min(n - 1, Math.floor(y)))}`;
  }

  protected async load(key: string, signal?: AbortSignal) {
    const [x, y] = key.split(',').map(Number) as [number, number];
    const z = this.opts.zoom;
    const url = this.opts.url.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y));
    const blob = await this.fetcher.blob(url, signal);
    const img = await (this.opts.decode ?? decodeImage)(blob);
    return { z, x, y, img };
  }

  protected sample(t: { x: number; y: number; img: RgbaImage }, lon: number, lat: number): number | null {
    const [fx, fy] = this.tileXY(lon, lat);
    const { width: w, height: h, data } = t.img;
    const px = Math.max(0, Math.min(w - 1, (fx - t.x) * w - 0.5));
    const py = Math.max(0, Math.min(h - 1, (fy - t.y) * h - 0.5));
    const x0 = Math.floor(px);
    const y0 = Math.floor(py);
    const x1 = Math.min(w - 1, x0 + 1);
    const y1 = Math.min(h - 1, y0 + 1);
    const at = (x: number, y: number) => {
      const o = (y * w + x) * 4;
      return decodeHeight(this.opts.encoding, data[o]!, data[o + 1]!, data[o + 2]!);
    };
    const tx = px - x0;
    const ty = py - y0;
    return at(x0, y0) * (1 - tx) * (1 - ty) + at(x1, y0) * tx * (1 - ty) + at(x0, y1) * (1 - tx) * ty + at(x1, y1) * tx * ty;
  }
}

/** Primera fuente con dato para cada punto (p. ej. TIN y, donde no llega, el MDT). */
export function chainSources(...sources: ElevationSource[]): ElevationSource {
  const res = sources.filter((s) => s.resolution);
  const brk = sources.filter((s) => s.breaks);
  return {
    ...(res.length ? { resolution: (lat: number) => Math.min(...res.map((s) => s.resolution!(lat) ?? Infinity)) } : {}),
    ...(brk.length ? { breaks: (a: Position, b: Position) => brk.flatMap((s) => s.breaks!(a, b)) } : {}),
    async heights(points, opts = {}) {
      const out: (number | null)[] = points.map(() => null);
      let pending = points.map((_, i) => i);
      for (let s = 0; s < sources.length && pending.length; s++) {
        const share = 1 / sources.length;
        const hs = await sources[s]!.heights(
          pending.map((i) => points[i]!),
          { ...(opts.signal ? { signal: opts.signal } : {}), onProgress: (d) => opts.onProgress?.((s + d) * share) },
        );
        const left: number[] = [];
        pending.forEach((i, k) => (hs[k] === null ? left.push(i) : (out[i] = hs[k]!)));
        pending = left;
      }
      opts.onProgress?.(1);
      return out;
    },
  };
}
