import { describe, expect, it } from 'vitest';
import proj4 from 'proj4';
import { writeArrayBuffer } from 'geotiff';
import '../src/crs/crs.js';
import { Dem, buildPyramid, demSource, gridBounds, gridRange, type DemInfo } from '../src/elevation/dem.js';
import { baseTileHeights, decodeHeight, demTileHeights, encodeTerrarium, hillshade, tileBounds } from '../src/elevation/dem-tiles.js';
import { readDem } from '../src/io/raster.js';
import { readFiles } from '../src/io/index.js';
import type { HeightGrid } from '../src/elevation/grid.js';

// Rejilla de 2 m en UTM 30 (cerca de Madrid) con cota = 600 + x/10 (sube hacia el este)
const X0 = 440000;
const Y0 = 4474000;
const N = 50;
const CELL = 2;
const heightAtUtm = (x: number) => 600 + (x - X0) / 10;

function utmGrid(): HeightGrid {
  const values = new Float32Array(N * N);
  for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) values[r * N + c] = heightAtUtm(X0 + (c + 0.5) * CELL);
  return { ncols: N, nrows: N, xll: X0, yll: Y0, cellX: CELL, cellY: CELL, values };
}

function info(grid: HeightGrid, crs = 'EPSG:25830'): DemInfo {
  const r = gridRange(grid);
  return { id: 'd1', name: 'mdt', crs, bbox: gridBounds(grid, crs), cellSize: CELL, ncols: grid.ncols, nrows: grid.nrows, min: r.min, max: r.max, visible: true, opacity: 0.6 };
}

const toLngLat = (x: number, y: number) => proj4('EPSG:25830', 'EPSG:4326').forward([x, y]) as [number, number];

function asc(withNodata = false): string {
  const rows: string[] = [];
  for (let r = 0; r < N; r++) {
    const row: string[] = [];
    for (let c = 0; c < N; c++) row.push(withNodata && r === 0 && c === 0 ? '-9999' : String(heightAtUtm(X0 + (c + 0.5) * CELL)));
    rows.push(row.join(' '));
  }
  return `ncols ${N}\nnrows ${N}\nxllcorner ${X0}\nyllcorner ${Y0}\ncellsize ${CELL}\nNODATA_value -9999\n${rows.join('\n')}\n`;
}

const PRJ_25830 =
  'PROJCS["ETRS89_UTM_zone_30N",GEOGCS["GCS_ETRS_1989",DATUM["D_ETRS_1989",SPHEROID["GRS_1980",6378137.0,298.257222101]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["False_Easting",500000.0],PARAMETER["False_Northing",0.0],PARAMETER["Central_Meridian",-3.0],PARAMETER["Scale_Factor",0.9996],PARAMETER["Latitude_Of_Origin",0.0],UNIT["Meter",1.0]]';

function tiff(opts: { epsg?: number; bands?: number } = {}): ArrayBuffer {
  const g = utmGrid();
  const bands = opts.bands ?? 1;
  // Una banda: Float32Array (con un Array normal el escritor no guarda bien los float); varias: [banda][fila][columna]
  const values = bands === 1 ? g.values : Array.from({ length: bands }, () => Array.from({ length: N }, () => Array.from({ length: N }, () => 100)));
  return writeArrayBuffer(values as never, {
    width: N,
    height: N,
    ...(bands === 1 ? { BitsPerSample: [32], SampleFormat: [3] } : {}),
    ModelPixelScale: [CELL, CELL, 0],
    ModelTiepoint: [0, 0, 0, X0, Y0 + N * CELL, 0],
    ...(opts.epsg ? { ProjectedCSTypeGeoKey: opts.epsg, GTModelTypeGeoKey: 1, GTRasterTypeGeoKey: 1 } : { GTModelTypeGeoKey: 1, GTRasterTypeGeoKey: 1, ProjectedCSTypeGeoKey: 32767 }),
  } as never);
}

describe('MDT propios', () => {
  it('muestrea la rejilla UTM desde lon/lat', () => {
    const dem = new Dem(info(utmGrid()), utmGrid());
    const x = X0 + 37.3;
    const [lng, lat] = toLngLat(x, Y0 + 51);
    expect(dem.heightAt(lng, lat)).toBeCloseTo(heightAtUtm(x), 2);
    // Fuera de la extensión
    const [lng2, lat2] = toLngLat(X0 - 50, Y0 + 50);
    expect(dem.heightAt(lng2, lat2)).toBeNull();
  });

  it('pirámide: cada nivel con celdas del doble y la media de las cotas', () => {
    const big: HeightGrid = { ...utmGrid(), ncols: 600, nrows: 300, values: new Float32Array(600 * 300).fill(10) };
    big.values[0] = NaN;
    const levels = buildPyramid(big);
    expect(levels.map((l) => [l.ncols, l.nrows])).toEqual([
      [600, 300],
      [300, 150],
      [150, 75],
    ]);
    expect(levels[1]!.cellX).toBe(4);
    expect(levels[1]!.values[0]).toBe(10); // la celda sin dato no cuenta
    expect(levels[2]!.yll + levels[2]!.nrows * levels[2]!.cellY).toBeCloseTo(big.yll + big.nrows * big.cellY); // misma esquina superior
  });

  it('lee un ASC con su .prj y sin él (CRS supuesto), con nodata', async () => {
    const withPrj = await readDem({ name: 'mdt.asc', data: new TextEncoder().encode(asc(true)) }, { prj: PRJ_25830 });
    expect(withPrj).toMatchObject({ crs: 'EPSG:25830', crsGuessed: false, reduced: false });
    expect(withPrj.grid.values[0]).toBeNaN();
    expect(withPrj.grid.values[1]).toBeCloseTo(heightAtUtm(X0 + 3));
    const guessed = await readDem({ name: 'mdt.asc', data: new TextEncoder().encode(asc()) });
    expect(guessed).toMatchObject({ crs: 'EPSG:25830', crsGuessed: true });
  });

  it('lee un GeoTIFF con su EPSG y lo reduce si no cabe', async () => {
    const r = await readDem({ name: 'mdt.tif', data: tiff({ epsg: 25830 }) });
    expect(r).toMatchObject({ crs: 'EPSG:25830', reduced: false });
    expect(r.grid).toMatchObject({ ncols: N, nrows: N, xll: X0, yll: Y0, cellX: CELL, cellY: CELL });
    expect(r.grid.values[N + 3]).toBeCloseTo(heightAtUtm(X0 + 7));
    const small = await readDem({ name: 'mdt.tif', data: tiff({ epsg: 25830 }) }, { maxCells: 400 });
    expect(small.reduced).toBe(true);
    expect(small.grid.ncols * small.grid.nrows).toBeLessThanOrEqual(400);
    expect(small.grid.cellX).toBeCloseTo((N * CELL) / small.grid.ncols);
  });

  it('GeoTIFF sin EPSG: CRS por las coordenadas; de varias bandas: error', async () => {
    expect((await readDem({ name: 'a.tif', data: tiff() })).crs).toBe('EPSG:25830');
    await expect(readDem({ name: 'rgb.tif', data: tiff({ epsg: 25830, bands: 3 }) })).rejects.toThrow(/3/);
  });

  it('readFiles separa los MDT y su .prj (no es un Shapefile)', async () => {
    const r = await readFiles([
      { name: 'hoja.asc', data: new TextEncoder().encode(asc()) },
      { name: 'hoja.prj', data: new TextEncoder().encode(PRJ_25830) },
      { name: 'b.tif', data: tiff({ epsg: 25830 }) },
    ]);
    expect(r.errors).toEqual([]);
    expect(r.layers).toEqual([]);
    expect(r.dems.map((d) => [d.name, !!d.prj])).toEqual([
      ['hoja.asc', true],
      ['b.tif', false],
    ]);
  });

  it('teselas: alturas del MDT, mezcla con la base y Terrarium de ida y vuelta', () => {
    const dem = new Dem(info(utmGrid()), utmGrid());
    // Tesela de zoom 17 que contiene el centro de la rejilla
    const [lng, lat] = toLngLat(X0 + 50, Y0 + 50);
    const z = 17;
    const x = Math.floor(((lng + 180) / 360) * 2 ** z);
    const y = Math.floor(((1 - Math.log(Math.tan((lat * Math.PI) / 180) + 1 / Math.cos((lat * Math.PI) / 180)) / Math.PI) / 2) * 2 ** z);
    const b = tileBounds(z, x, y);
    expect(lng).toBeGreaterThanOrEqual(b[0]);
    expect(lng).toBeLessThanOrEqual(b[2]);
    const h = demTileHeights([dem], z, x, y);
    const filled = Array.from(h).filter((v) => !Number.isNaN(v));
    expect(filled.length).toBeGreaterThan(1000);
    expect(Math.min(...filled)).toBeGreaterThanOrEqual(600 - 0.01);
    expect(Math.max(...filled)).toBeLessThanOrEqual(610 + 0.01);
    // La cota sube hacia el este (columna de la derecha más alta que la de la izquierda) en una fila con dato
    const row = Array.from(h.slice(128 * 256, 129 * 256)).map((v, i) => [i, v] as const).filter(([, v]) => !Number.isNaN(v));
    expect(row.at(-1)![1]).toBeGreaterThan(row[0]![1]);
    // Terrarium: precisión de 1/256 m
    const rgba = encodeTerrarium(h);
    for (const i of [0, 128 * 256 + 128, h.length - 1]) {
      const v = decodeHeight('terrarium', rgba[i * 4]!, rgba[i * 4 + 1]!, rgba[i * 4 + 2]!);
      expect(v).toBeCloseTo(Number.isNaN(h[i]!) ? 0 : h[i]!, 2);
    }
    // Base de una tesela antecesora: la cota de su píxel
    const base = { width: 256, height: 256, data: encodeTerrarium(new Float32Array(256 * 256).fill(321)) };
    expect(baseTileHeights(base, 'terrarium', z, x, y, z - 2)[1000]).toBeCloseTo(321);
  });

  it('sombreado: transparente en llano y sin dato; ladera al noroeste iluminada, al sureste en sombra', () => {
    const size = 4;
    const n = size + 2;
    const flat = hillshade(new Float32Array(n * n).fill(100), size, 1);
    expect(Math.max(...Array.from(flat).filter((_, i) => i % 4 === 3))).toBe(0);
    // Sube hacia el sureste: la ladera mira al noroeste (hacia la luz)
    const toNW = new Float32Array(n * n).map((_, k) => (k % n) + Math.floor(k / n));
    const lit = hillshade(toNW, size, 1);
    expect(lit[0]).toBe(255);
    expect(lit[3]).toBeGreaterThan(0);
    const toSE = toNW.map((v) => -v);
    const dark = hillshade(toSE, size, 1);
    expect(dark[0]).toBe(0);
    expect(dark[3]).toBeGreaterThan(0);
    expect(hillshade(new Float32Array(n * n).fill(NaN), size, 1).every((v) => v === 0)).toBe(true);
  });

  it('fuente de «Subir a cota»: el último MDT manda donde se solapan', async () => {
    const g1 = utmGrid();
    const g2: HeightGrid = { ...utmGrid(), values: new Float32Array(N * N).fill(1000) };
    const d1 = new Dem(info(g1), g1);
    const d2 = new Dem({ ...info(g2), id: 'd2' }, g2);
    const p = toLngLat(X0 + 10, Y0 + 10);
    const out = toLngLat(X0 - 100, Y0);
    const src = demSource([d1, d2]);
    expect(await src.heights([p, out])).toEqual([1000, null]);
    expect(src.resolution!(p[1])).toBe(CELL);
    expect((await demSource([d2, d1]).heights([p]))[0]).toBeCloseTo(heightAtUtm(X0 + 10), 1);
  });
});
