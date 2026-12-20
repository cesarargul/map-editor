/**
 * Lectura de MDT: GeoTIFF (también COG, como los del PNOA-LiDAR del CNIG) con `geotiff.js`
 * (cargado solo al usarlo) y ESRI ASCII Grid (`.asc`, con su `.prj` al lado si lo hay).
 */
import { parseAsc, type HeightGrid } from '../elevation/grid.js';
import { buildPyramid } from '../elevation/dem.js';
import { guessCrs, isCrsKnown, resolveCrs } from '../crs/crs.js';
import { tr } from '../messages/index.js';
import { toBytes } from './types.js';

export const DEM_EXTENSIONS = ['tif', 'tiff', 'asc'] as const;

export const isDemFile = (name: string) => (DEM_EXTENSIONS as readonly string[]).includes(name.split('.').pop()?.toLowerCase() ?? '');

/** Celdas como máximo por defecto (4 bytes cada una: unos 240 MB). */
export const DEM_MAX_CELLS = 60_000_000;

export interface DemFile {
  name: string;
  data: ArrayBuffer | Uint8Array | Blob;
}

export interface ReadDem {
  grid: HeightGrid;
  crs: string;
  /** Leído a menos resolución que la del fichero. */
  reduced: boolean;
  /** El CRS se ha supuesto por las coordenadas (ASC sin `.prj`). */
  crsGuessed: boolean;
}

/** Valores que no son cotas (nodata de muchos programas: -9999, -32767, -3.4e38…). */
const valid = (v: number, nodata: number | null) => Number.isFinite(v) && v !== nodata && v > -1e4 && v < 1e5;

/**
 * Lee un MDT. `maxCells` limita el tamaño (se lee una versión reducida: la vista general del COG
 * más adecuada o, si no la tiene, remuestreando). `prj`: WKT del `.prj` de un ASC.
 */
export async function readDem(file: DemFile, opts: { prj?: string; maxCells?: number } = {}): Promise<ReadDem> {
  const ext = file.name.split('.').pop()?.toLowerCase();
  const maxCells = opts.maxCells ?? DEM_MAX_CELLS;
  if (maxCells < 1) throw new Error(tr('core.dem.tooBig'));
  return ext === 'asc' ? readAscDem(file, opts.prj, maxCells) : readTiffDem(file, maxCells);
}

async function bytesOf(data: DemFile['data']): Promise<Uint8Array> {
  return data instanceof Blob ? new Uint8Array(await data.arrayBuffer()) : toBytes(data);
}

async function readAscDem(file: DemFile, prj: string | undefined, maxCells: number): Promise<ReadDem> {
  const text = new TextDecoder().decode(await bytesOf(file.data));
  if (!/ncols\s/i.test(text)) throw new Error(tr('core.dem.badAsc'));
  let grid = parseAsc(text);
  let crs: string;
  let crsGuessed = false;
  if (prj?.trim()) crs = resolveCrs(prj);
  else {
    const g = guessCrs([
      [grid.xll, grid.yll],
      [grid.xll + grid.ncols * grid.cellX, grid.yll + grid.nrows * grid.cellY],
    ]);
    crs = g.crs;
    crsGuessed = g.guessed;
    if (crs === 'EPSG:3857' && g.guessed) throw new Error(tr('core.dem.noCrs'));
  }
  let reduced = false;
  if (grid.ncols * grid.nrows > maxCells) {
    grid = buildPyramid(grid).find((l) => l.ncols * l.nrows <= maxCells) ?? grid;
    if (grid.ncols * grid.nrows > maxCells) throw new Error(tr('core.dem.tooBig'));
    reduced = true;
  }
  return { grid, crs, reduced, crsGuessed };
}

interface TiffImage {
  getWidth(): number;
  getHeight(): number;
  getSamplesPerPixel(): number;
  getBoundingBox(): number[];
  getGeoKeys(): Record<string, unknown> | null;
  getGDALNoData(): number | null;
  readRasters(o: Record<string, unknown>): Promise<ArrayLike<number> & { width: number; height: number }>;
}

async function readTiffDem(file: DemFile, maxCells: number): Promise<ReadDem> {
  const { fromArrayBuffer, fromBlob } = await import('geotiff');
  const tiff = file.data instanceof Blob ? await fromBlob(file.data) : await fromArrayBuffer(toArrayBuffer(toBytes(file.data)));
  const main = (await tiff.getImage(0)) as unknown as TiffImage;
  if (main.getSamplesPerPixel() !== 1) throw new Error(tr('core.dem.bands', { bands: main.getSamplesPerPixel() }));
  const keys = main.getGeoKeys();
  if (!keys) throw new Error(tr('core.dem.noGeo'));
  const [minX, minY, maxX, maxY] = main.getBoundingBox() as [number, number, number, number];
  const crs = tiffCrs(keys, [minX, minY, maxX, maxY]);
  const nodata = main.getGDALNoData();
  // Vistas generales del COG (de mayor a menor): la mayor que cabe en el límite
  const count = await tiff.getImageCount();
  let image = main;
  for (let i = 0; i < count && image.getWidth() * image.getHeight() > maxCells; i++) {
    const next = (await tiff.getImage(i)) as unknown as TiffImage;
    // Las máscaras van intercaladas: solo las de una banda y proporción igual
    if (next.getSamplesPerPixel() === 1 && Math.abs(next.getWidth() / next.getHeight() - main.getWidth() / main.getHeight()) < 0.05) image = next;
  }
  let width = image.getWidth();
  let height = image.getHeight();
  const reduced = image !== main || width * height > maxCells;
  if (width * height > maxCells) {
    const k = Math.sqrt(maxCells / (width * height));
    width = Math.max(1, Math.floor(width * k));
    height = Math.max(1, Math.floor(height * k));
  }
  const data = await image.readRasters({ samples: [0], interleave: true, width, height, resampleMethod: 'nearest' });
  const values = new Float32Array(width * height);
  for (let i = 0; i < values.length; i++) {
    const v = data[i]!;
    values[i] = valid(v, nodata) ? v : NaN;
  }
  const grid: HeightGrid = { ncols: width, nrows: height, xll: minX, yll: minY, cellX: (maxX - minX) / width, cellY: (maxY - minY) / height, values };
  return { grid, crs, reduced, crsGuessed: false };
}

function toArrayBuffer(b: Uint8Array): ArrayBuffer {
  return b.byteOffset === 0 && b.byteLength === b.buffer.byteLength && b.buffer instanceof ArrayBuffer ? b.buffer : (b.slice().buffer as ArrayBuffer);
}

/** CRS de las GeoKeys (EPSG proyectado o geográfico); si es «definido por el usuario», por las coordenadas. */
function tiffCrs(keys: Record<string, unknown>, bbox: [number, number, number, number]): string {
  const code = [keys['ProjectedCSTypeGeoKey'], keys['GeographicTypeGeoKey']].find((c) => typeof c === 'number' && c > 0 && c !== 32767) as number | undefined;
  if (code) {
    const crs = `EPSG:${code}`;
    if (!isCrsKnown(crs)) throw new Error(tr('core.crs.unknown', { code: crs }));
    return crs;
  }
  const g = guessCrs([
    [bbox[0], bbox[1]],
    [bbox[2], bbox[3]],
  ]);
  if (g.crs === 'EPSG:3857' && g.guessed) throw new Error(tr('core.dem.noCrs'));
  return g.crs;
}
