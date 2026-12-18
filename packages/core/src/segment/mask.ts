/**
 * Máscara de un objeto recortado (1 = objeto) → polígono en píxeles de la imagen: se queda con la
 * mancha que contiene el punto tocado (conectividad 4), rellena los huecos pequeños, sigue el borde
 * por las aristas de los píxeles y lo simplifica (Douglas-Peucker) para quitar la escalera.
 */

/** Máscara binaria de `width`×`height` (por filas, 0 o 1). */
export interface SegmentMask {
  width: number;
  height: number;
  data: Uint8Array;
}

export interface MaskPolygon {
  /** Anillos cerrados en píxeles [x, y] (y hacia abajo): el exterior primero y después los huecos. */
  rings: Array<Array<[number, number]>>;
  /** Superficie de la mancha en píxeles (con los huecos pequeños rellenos). */
  areaPx: number;
  /** La mancha llega al borde de la imagen: el objeto puede seguir fuera de la vista. */
  touchesEdge: boolean;
}

export interface MaskPolygonOptions {
  /** Distancia máxima (píxeles) del contorno simplificado al borde de los píxeles; por defecto 1,2. */
  tolerancePx?: number;
  /** Huecos de menos píxeles que esto se rellenan; por defecto 1/200 de la mancha (al menos 16). */
  minHolePx?: number;
  /** Manchas de menos píxeles que esto no cuentan como objeto; por defecto 16. */
  minAreaPx?: number;
}

/**
 * Polígono de la mancha que contiene `seed` (o, si el punto cae fuera de la máscara, de la más
 * cercana a él), o `null` si no hay ninguna suficientemente grande.
 */
export function maskToPolygon(mask: SegmentMask, seed: [number, number] | null, opts: MaskPolygonOptions = {}): MaskPolygon | null {
  const { width: w, height: h } = mask;
  const comp = component(mask, seed);
  if (!comp) return null;
  let area = comp.area;
  if (area < (opts.minAreaPx ?? 16)) return null;
  area += fillHoles(comp.data, w, h, opts.minHolePx ?? Math.max(16, area / 200));
  let touchesEdge = false;
  for (let x = 0; x < w && !touchesEdge; x++) touchesEdge = !!comp.data[x] || !!comp.data[(h - 1) * w + x];
  for (let y = 0; y < h && !touchesEdge; y++) touchesEdge = !!comp.data[y * w] || !!comp.data[y * w + w - 1];
  const tol = opts.tolerancePx ?? 1.2;
  const rings = traceRings(comp.data, w, h)
    .map((r) => simplifyRing(r, tol))
    .filter((r) => r.length >= 4 && Math.abs(signedArea(r)) >= 1);
  // Exterior: el de mayor superficie positiva (sentido horario en pantalla); huecos: los negativos dentro de él
  const outer = rings.filter((r) => signedArea(r) > 0).sort((a, b) => signedArea(b) - signedArea(a))[0];
  if (!outer) return null;
  const holes = rings.filter((r) => signedArea(r) < 0 && inside(r[0]!, outer));
  return { rings: [outer, ...holes], areaPx: area, touchesEdge };
}

/** Mancha (conectividad 4) que contiene `seed` o la más cercana a él; sin punto, la mayor. */
function component(mask: SegmentMask, seed: [number, number] | null): { data: Uint8Array; area: number } | null {
  const { width: w, height: h, data } = mask;
  let start = -1;
  if (seed) {
    const sx = Math.min(w - 1, Math.max(0, Math.floor(seed[0])));
    const sy = Math.min(h - 1, Math.max(0, Math.floor(seed[1])));
    if (data[sy * w + sx]) start = sy * w + sx;
    else {
      let best = Infinity;
      for (let i = 0; i < data.length; i++) {
        if (!data[i]) continue;
        const d = ((i % w) - sx) ** 2 + (Math.floor(i / w) - sy) ** 2;
        if (d < best) {
          best = d;
          start = i;
        }
      }
    }
  }
  if (seed) return start < 0 ? null : flood(data, w, h, start, 1);
  // Sin punto: la mayor de todas
  const seen = new Uint8Array(data.length);
  let bestComp: { data: Uint8Array; area: number } | null = null;
  for (let i = 0; i < data.length; i++) {
    if (!data[i] || seen[i]) continue;
    const c = flood(data, w, h, i, 1);
    for (let j = 0; j < c.data.length; j++) if (c.data[j]) seen[j] = 1;
    if (!bestComp || c.area > bestComp.area) bestComp = c;
  }
  return bestComp;
}

/** Píxeles con valor `value` conectados (4) con `start`. */
function flood(data: Uint8Array, w: number, h: number, start: number, value: number): { data: Uint8Array; area: number } {
  const out = new Uint8Array(data.length);
  const stack = [start];
  out[start] = 1;
  let area = 0;
  while (stack.length) {
    const i = stack.pop()!;
    area++;
    const x = i % w;
    const y = (i - x) / w;
    const next = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1];
    for (const j of next) {
      if (j >= 0 && !out[j] && (data[j] ? 1 : 0) === value) {
        out[j] = 1;
        stack.push(j);
      }
    }
  }
  return { data: out, area };
}

/** Rellena los huecos (fondo que no llega al borde) de menos de `max` píxeles. Devuelve cuántos píxeles añade. */
function fillHoles(data: Uint8Array, w: number, h: number, max: number): number {
  const seen = new Uint8Array(data.length);
  let added = 0;
  for (let i = 0; i < data.length; i++) {
    if (data[i] || seen[i]) continue;
    const c = flood(data, w, h, i, 0);
    let border = false;
    for (let j = 0; j < c.data.length; j++) {
      if (!c.data[j]) continue;
      seen[j] = 1;
      const x = j % w;
      const y = (j - x) / w;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) border = true;
    }
    if (!border && c.area < max) {
      for (let j = 0; j < c.data.length; j++) if (c.data[j]) data[j] = 1;
      added += c.area;
    }
  }
  return added;
}

// Direcciones en pantalla (y hacia abajo): 0 → +x, 1 → +y, 2 → −x, 3 → −y
const DX = [1, 0, -1, 0];
const DY = [0, 1, 0, -1];

/**
 * Anillos del borde siguiendo las aristas de los píxeles, con el objeto a la derecha (sentido horario
 * en pantalla para el exterior, antihorario para los huecos). En un vértice con dos píxeles tocándose
 * por la esquina gira a la derecha: quedan separados (conectividad 4). Solo se guardan las esquinas.
 */
function traceRings(data: Uint8Array, w: number, h: number): Array<Array<[number, number]>> {
  const at = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && !!data[y * w + x];
  const W = w + 1;
  // Hasta dos aristas salientes por vértice: dirección + 1 (0 = ninguna)
  const out1 = new Uint8Array(W * (h + 1));
  const out2 = new Uint8Array(W * (h + 1));
  const add = (x: number, y: number, d: number) => {
    const v = y * W + x;
    if (!out1[v]) out1[v] = d + 1;
    else out2[v] = d + 1;
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!data[y * w + x]) continue;
      if (!at(x, y - 1)) add(x, y, 0);
      if (!at(x + 1, y)) add(x + 1, y, 1);
      if (!at(x, y + 1)) add(x + 1, y + 1, 2);
      if (!at(x - 1, y)) add(x, y + 1, 3);
    }
  }
  const take = (v: number, from: number): number => {
    const a = out1[v]! - 1;
    const b = out2[v]! - 1;
    let d: number;
    if (a < 0) d = b;
    else if (b < 0) d = a;
    else d = a === (from + 1) % 4 ? a : b === (from + 1) % 4 ? b : a;
    if (d === a) out1[v] = 0;
    else out2[v] = 0;
    return d;
  };
  const rings: Array<Array<[number, number]>> = [];
  for (let v0 = 0; v0 < out1.length; v0++) {
    while (out1[v0] || out2[v0]) {
      const ring: Array<[number, number]> = [];
      let x = v0 % W;
      let y = (v0 - x) / W;
      let d = take(v0, 3);
      const d0 = d;
      ring.push([x, y]);
      for (let guard = 0; guard < 4 * W * (h + 1); guard++) {
        x += DX[d]!;
        y += DY[d]!;
        const v = y * W + x;
        // Se cierra al volver al inicio (si allí quedaba otra arista, empieza otro anillo)
        if (v === v0 || (!out1[v] && !out2[v])) break;
        const nd = take(v, d);
        if (nd !== d) ring.push([x, y]);
        d = nd;
      }
      // Al volver al inicio, si llega en la misma dirección con la que salió, el primer punto no es esquina
      if (d === d0 && ring.length > 1) ring.shift();
      ring.push([...ring[0]!] as [number, number]);
      rings.push(ring);
    }
  }
  return rings;
}

/** Área con signo (fórmula del lazo) de un anillo cerrado. */
function signedArea(r: Array<[number, number]>): number {
  let s = 0;
  for (let i = 0; i < r.length - 1; i++) s += r[i]![0] * r[i + 1]![1] - r[i + 1]![0] * r[i]![1];
  return s / 2;
}

function inside(p: [number, number], ring: Array<[number, number]>): boolean {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]!;
    const [xj, yj] = ring[j]!;
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

/** Douglas-Peucker de un anillo cerrado: parte por el vértice más alejado del primero. */
export function simplifyRing(ring: Array<[number, number]>, tol: number): Array<[number, number]> {
  const pts = ring.slice(0, -1);
  if (pts.length < 4) return ring;
  let far = 0;
  let best = -1;
  for (let i = 1; i < pts.length; i++) {
    const d = (pts[i]![0] - pts[0]![0]) ** 2 + (pts[i]![1] - pts[0]![1]) ** 2;
    if (d > best) {
      best = d;
      far = i;
    }
  }
  const a = dp(pts.slice(0, far + 1), tol);
  const b = dp([...pts.slice(far), pts[0]!], tol);
  const out = [...a, ...b.slice(1)];
  return out.length >= 4 ? out : ring;
}

function dp(pts: Array<[number, number]>, tol: number): Array<[number, number]> {
  if (pts.length <= 2) return pts;
  const [ax, ay] = pts[0]!;
  const [bx, by] = pts[pts.length - 1]!;
  const len = Math.hypot(bx - ax, by - ay);
  let idx = 0;
  let max = -1;
  for (let i = 1; i < pts.length - 1; i++) {
    const [px, py] = pts[i]!;
    const d = len ? Math.abs((bx - ax) * (ay - py) - (ax - px) * (by - ay)) / len : Math.hypot(px - ax, py - ay);
    if (d > max) {
      max = d;
      idx = i;
    }
  }
  if (max <= tol) return [pts[0]!, pts[pts.length - 1]!];
  const left = dp(pts.slice(0, idx + 1), tol);
  return [...left.slice(0, -1), ...dp(pts.slice(idx), tol)];
}
