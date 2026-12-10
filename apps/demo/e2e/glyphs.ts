import type { BrowserContext, Page } from '@playwright/test';
import { readdirSync, readFileSync } from 'node:fs';

/**
 * Glifos de prueba para las etiquetas: el servidor de glifos real no está disponible en las pruebas,
 * así que se generan en el navegador con tiny-sdf (dependencia de MapLibre) y se sirven como PBF.
 */

const root = new URL('../../../node_modules/.pnpm/', import.meta.url).pathname;
const sdfDir = readdirSync(root).find((d) => d.startsWith('@mapbox+tiny-sdf@'));
const tinySdf = sdfDir ? readFileSync(`${root}${sdfDir}/node_modules/@mapbox/tiny-sdf/index.js`, 'utf8') : null;

interface Glyph {
  id: number;
  data: number[];
  width: number;
  height: number;
  left: number;
  top: number;
  advance: number;
}

// --- Protocol Buffers mínimo (formato de glifos de Mapbox/MapLibre) -------------------------------
const varint = (n: number, out: number[]) => {
  let v = n >>> 0;
  while (v > 127) {
    out.push((v & 127) | 128);
    v >>>= 7;
  }
  out.push(v);
};
const key = (field: number, wire: number, out: number[]) => varint((field << 3) | wire, out);
const uint = (field: number, n: number, out: number[]) => (key(field, 0, out), varint(n, out));
const sint = (field: number, n: number, out: number[]) => uint(field, (n << 1) ^ (n >> 31), out);
const bytes = (field: number, b: ArrayLike<number>, out: number[]) => {
  key(field, 2, out);
  varint(b.length, out);
  for (let i = 0; i < b.length; i++) out.push(b[i]!);
};

function encode(fontstack: string, range: string, glyphs: Glyph[]): Buffer {
  const stack: number[] = [];
  bytes(1, Buffer.from(fontstack), stack);
  bytes(2, Buffer.from(range), stack);
  for (const g of glyphs) {
    const m: number[] = [];
    uint(1, g.id, m);
    if (g.width && g.height) bytes(2, g.data, m);
    uint(3, g.width, m);
    uint(4, g.height, m);
    sint(5, g.left, m);
    sint(6, g.top, m);
    uint(7, g.advance, m);
    bytes(3, m, stack);
  }
  const out: number[] = [];
  bytes(1, stack, out);
  return Buffer.from(out);
}

/** Sirve glifos generados para cualquier petición `…/font/{fontstack}/{range}.pbf` de la página. */
export async function serveTestGlyphs(page: Page, context: BrowserContext = page.context()): Promise<void> {
  if (!tinySdf) throw new Error('No se encuentra @mapbox/tiny-sdf');
  const cache = new Map<string, Buffer>();
  await context.route(/\/font\/[^/]+\/\d+-\d+\.pbf$/, async (route) => {
    const m = /\/font\/([^/]+)\/(\d+)-(\d+)\.pbf$/.exec(new URL(route.request().url()).pathname)!;
    const range = `${m[2]}-${m[3]}`;
    let body = cache.get(range);
    if (!body) {
      const from = Number(m[2]);
      // Solo los caracteres imprimibles del rango (en las pruebas, latinos)
      const glyphs = from > 255 ? [] : await page.evaluate(
        ({ src, from }) => {
          const TinySDF = new Function(`${src.replace('export default class TinySDF', 'return class TinySDF')}`)() as new (o: object) => {
            draw(c: string): { data: Uint8ClampedArray; width: number; height: number; glyphWidth: number; glyphHeight: number; glyphTop: number; glyphLeft: number; glyphAdvance: number };
          };
          const sdf = new TinySDF({ fontSize: 24, buffer: 3, radius: 8, fontFamily: 'sans-serif', fontWeight: '600' });
          const out = [];
          for (let id = Math.max(32, from); id < from + 256 && id < 256; id++) {
            if (id >= 127 && id < 160) continue;
            const g = sdf.draw(String.fromCharCode(id));
            out.push({ id, data: Array.from(g.data), width: g.glyphWidth, height: g.glyphHeight, left: g.glyphLeft, top: g.glyphTop - 27, advance: Math.round(g.glyphAdvance) });
          }
          return out;
        },
        { src: tinySdf, from },
      );
      body = encode(decodeURIComponent(m[1]!), range, glyphs);
      cache.set(range, body);
    }
    await route.fulfill({ status: 200, contentType: 'application/x-protobuf', body });
  });
}
