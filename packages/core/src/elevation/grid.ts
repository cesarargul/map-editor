/** Rejillas de alturas (ESRI ASCII Grid del WCS del IGN) e interpolación bilineal. */

export interface HeightGrid {
  ncols: number;
  nrows: number;
  /** Esquina inferior izquierda (grados). */
  xll: number;
  yll: number;
  cellX: number;
  cellY: number;
  /** Valores por filas, de arriba abajo; `NaN` = sin dato. */
  values: Float32Array;
}

/**
 * Lee un ESRI ASCII Grid. Acepta la respuesta `multipart/related` del WCS (busca la cabecera
 * `ncols` y lee hasta la siguiente frontera).
 */
export function parseAsc(text: string): HeightGrid {
  const start = text.search(/ncols\s/i);
  if (start < 0) throw new Error('ASCII grid: falta ncols');
  const body = text.slice(start);
  const lines = body.split(/\r?\n/);
  const head: Record<string, number> = {};
  let i = 0;
  for (; i < lines.length; i++) {
    const m = /^\s*([a-z_]+)\s+(\S+)\s*$/i.exec(lines[i]!);
    if (!m) break;
    head[m[1]!.toLowerCase()] = Number(m[2]);
  }
  const ncols = head['ncols'];
  const nrows = head['nrows'];
  if (!ncols || !nrows) throw new Error('ASCII grid: cabecera incompleta');
  const cellX = head['cellsize'] ?? head['dx'];
  const cellY = head['cellsize'] ?? head['dy'];
  if (!cellX || !cellY) throw new Error('ASCII grid: sin tamaño de celda');
  const xll = head['xllcorner'] ?? (head['xllcenter'] !== undefined ? head['xllcenter'] - cellX / 2 : NaN);
  const yll = head['yllcorner'] ?? (head['yllcenter'] !== undefined ? head['yllcenter'] - cellY / 2 : NaN);
  const nodata = head['nodata_value'];
  const values = new Float32Array(ncols * nrows).fill(NaN);
  let n = 0;
  for (; i < lines.length && n < values.length; i++) {
    const line = lines[i]!;
    if (line.startsWith('--')) break;
    for (const tok of line.trim().split(/\s+/)) {
      if (!tok) continue;
      const v = Number(tok);
      values[n++] = Number.isFinite(v) && v !== nodata && v > -1e4 ? v : NaN;
      if (n >= values.length) break;
    }
  }
  return { ncols, nrows, xll, yll, cellX, cellY, values };
}

/** Altura en (lon, lat) por interpolación bilineal entre centros de celda; `null` fuera o sin dato. */
export function sampleGrid(g: HeightGrid, lon: number, lat: number): number | null {
  const fx = (lon - g.xll) / g.cellX - 0.5;
  const fy = (g.yll + g.nrows * g.cellY - lat) / g.cellY - 0.5;
  if (fx < -0.5 || fy < -0.5 || fx > g.ncols - 0.5 || fy > g.nrows - 0.5) return null;
  const x0 = Math.max(0, Math.min(g.ncols - 1, Math.floor(fx)));
  const y0 = Math.max(0, Math.min(g.nrows - 1, Math.floor(fy)));
  const x1 = Math.min(g.ncols - 1, x0 + 1);
  const y1 = Math.min(g.nrows - 1, y0 + 1);
  const tx = Math.max(0, Math.min(1, fx - x0));
  const ty = Math.max(0, Math.min(1, fy - y0));
  const at = (x: number, y: number) => g.values[y * g.ncols + x]!;
  const corners: [number, number][] = [
    [at(x0, y0), (1 - tx) * (1 - ty)],
    [at(x1, y0), tx * (1 - ty)],
    [at(x0, y1), (1 - tx) * ty],
    [at(x1, y1), tx * ty],
  ];
  // Sin dato en alguna esquina: media ponderada de las que tienen
  let sum = 0;
  let w = 0;
  for (const [v, k] of corners) {
    if (Number.isNaN(v) || k === 0) continue;
    sum += v * k;
    w += k;
  }
  return w > 0 ? sum / w : null;
}
