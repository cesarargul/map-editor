/**
 * MDT propios: rejillas de alturas cargadas de un fichero (GeoTIFF/COG o ESRI ASCII Grid), en su
 * CRS de origen. Sirven de relieve para la vista 3D (teselas generadas al vuelo, ver
 * `dem-tiles.ts`), de sombreado en el mapa y de superficie para «Subir a cota».
 */
import type { Position } from 'geojson';
import proj4 from 'proj4';
import { sampleGrid, type HeightGrid } from './grid.js';
import type { ElevationSource, HeightsOptions } from './sources.js';

/** Lo que se ve de un MDT cargado (se guarda con la sesión). */
export interface DemInfo {
  id: string;
  name: string;
  /** CRS de la rejilla (código que entiende proj4). */
  crs: string;
  /** Extensión en lon/lat: [oeste, sur, este, norte]. */
  bbox: [number, number, number, number];
  /** Tamaño de celda en metros (aproximado si la rejilla es geográfica). */
  cellSize: number;
  ncols: number;
  nrows: number;
  /** Cota mínima y máxima. */
  min: number;
  max: number;
  /** Sombreado en el mapa. */
  visible: boolean;
  opacity: number;
  /** Se leyó a menos resolución que la del fichero (por tamaño). */
  reduced?: boolean;
}

/** Rejilla en su CRS con la pirámide de niveles (cada uno con celdas del doble de tamaño). */
export class Dem {
  readonly levels: HeightGrid[];
  private readonly toCrs: ((p: [number, number]) => [number, number]) | null;
  /** Metros por unidad del CRS (1 en UTM; en geográficas, metros por grado de latitud). */
  readonly unitMeters: number;

  constructor(
    public info: DemInfo,
    grid: HeightGrid,
  ) {
    this.levels = buildPyramid(grid);
    const geographic = isGeographic(info.crs);
    this.unitMeters = geographic ? 111_320 : 1;
    this.toCrs = geographic ? null : ((conv) => (p: [number, number]) => conv.forward(p) as [number, number])(proj4('EPSG:4326', info.crs));
  }

  get grid(): HeightGrid {
    return this.levels[0]!;
  }

  /** Coordenadas del CRS de la rejilla para un punto lon/lat. */
  project(lng: number, lat: number): [number, number] {
    return this.toCrs ? this.toCrs([lng, lat]) : [lng, lat];
  }

  /** ¿Cae el punto (lon/lat) en la extensión? */
  covers(lng: number, lat: number): boolean {
    const b = this.info.bbox;
    return lng >= b[0] && lng <= b[2] && lat >= b[1] && lat <= b[3];
  }

  /** Nivel de la pirámide para muestrear cada `meters`: el más grueso cuyas celdas no pasan de esa separación. */
  levelFor(meters: number): HeightGrid {
    let level = this.levels[0]!;
    for (const l of this.levels) {
      if (l.cellX * this.unitMeters > meters) break;
      level = l;
    }
    return level;
  }

  /** Altura en un punto lon/lat (`null` fuera o sin dato). `meters`: separación entre muestras, para elegir nivel. */
  heightAt(lng: number, lat: number, meters = 0): number | null {
    if (!this.covers(lng, lat)) return null;
    const [x, y] = this.project(lng, lat);
    return sampleGrid(meters > 0 ? this.levelFor(meters) : this.grid, x, y);
  }
}

const isGeographic = (crs: string) => {
  try {
    const d = proj4.defs(crs) as { projName?: string } | undefined;
    return d?.projName === 'longlat';
  } catch {
    return false;
  }
};

/** Media de cada bloque de 2×2 celdas con dato, hasta que la rejilla quepa en una tesela. */
export function buildPyramid(grid: HeightGrid): HeightGrid[] {
  const levels = [grid];
  let g = grid;
  while (Math.max(g.ncols, g.nrows) > 256) {
    const ncols = Math.ceil(g.ncols / 2);
    const nrows = Math.ceil(g.nrows / 2);
    const values = new Float32Array(ncols * nrows);
    for (let r = 0; r < nrows; r++) {
      for (let c = 0; c < ncols; c++) {
        let sum = 0;
        let n = 0;
        for (let dr = 0; dr < 2; dr++) {
          const rr = r * 2 + dr;
          if (rr >= g.nrows) continue;
          for (let dc = 0; dc < 2; dc++) {
            const cc = c * 2 + dc;
            if (cc >= g.ncols) continue;
            const v = g.values[rr * g.ncols + cc]!;
            if (!Number.isNaN(v)) {
              sum += v;
              n++;
            }
          }
        }
        values[r * ncols + c] = n ? sum / n : NaN;
      }
    }
    // La esquina superior izquierda se mantiene; las celdas del borde pueden sobresalir un poco
    const top = g.yll + g.nrows * g.cellY;
    g = { ncols, nrows, cellX: g.cellX * 2, cellY: g.cellY * 2, xll: g.xll, yll: top - nrows * g.cellY * 2, values };
    levels.push(g);
  }
  return levels;
}

/** Mínimo y máximo de la rejilla (sin contar las celdas sin dato). */
export function gridRange(grid: HeightGrid): { min: number; max: number; count: number } {
  let min = Infinity;
  let max = -Infinity;
  let count = 0;
  for (const v of grid.values) {
    if (Number.isNaN(v)) continue;
    if (v < min) min = v;
    if (v > max) max = v;
    count++;
  }
  return { min, max, count };
}

/** Extensión en lon/lat de una rejilla en su CRS (bordes muestreados: en UTM no es un rectángulo). */
export function gridBounds(grid: HeightGrid, crs: string): [number, number, number, number] {
  const w = grid.xll;
  const s = grid.yll;
  const e = grid.xll + grid.ncols * grid.cellX;
  const n = grid.yll + grid.nrows * grid.cellY;
  if (isGeographic(crs)) return [w, s, e, n];
  const conv = proj4(crs, 'EPSG:4326');
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const steps = 8;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    for (const p of [
      [w + (e - w) * t, s],
      [w + (e - w) * t, n],
      [w, s + (n - s) * t],
      [e, s + (n - s) * t],
    ] as [number, number][]) {
      const [x, y] = conv.forward(p) as [number, number];
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }
  return [minX, minY, maxX, maxY];
}

/** Tamaño de celda en metros. */
export function cellMeters(grid: HeightGrid, crs: string): number {
  if (!isGeographic(crs)) return Math.min(grid.cellX, grid.cellY);
  const lat = grid.yll + (grid.nrows * grid.cellY) / 2;
  return Math.min(grid.cellX * 111_320 * Math.cos((lat * Math.PI) / 180), grid.cellY * 110_574);
}

/** Altura de los MDT en un punto: el último cargado manda donde se solapan. */
export function demHeight(dems: readonly Dem[], lng: number, lat: number, meters = 0): number | null {
  for (let i = dems.length - 1; i >= 0; i--) {
    const h = dems[i]!.heightAt(lng, lat, meters);
    if (h !== null) return h;
  }
  return null;
}

/** Fuente de altura para «Subir a cota» con los MDT cargados. */
export function demSource(dems: readonly Dem[]): ElevationSource {
  const list = [...dems];
  return {
    async heights(points: Position[], opts: HeightsOptions = {}) {
      const out = points.map((p) => demHeight(list, p[0]!, p[1]!));
      opts.onProgress?.(1);
      return out;
    },
    resolution(lat: number) {
      const covering = list.filter((d) => lat >= d.info.bbox[1] && lat <= d.info.bbox[3]);
      return covering.length ? Math.min(...covering.map((d) => d.info.cellSize)) : null;
    },
  };
}
