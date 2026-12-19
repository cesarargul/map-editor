import { describe, expect, it } from 'vitest';
import { maskToPolygon, type SegmentMask } from '../src/segment/mask.js';

/** Máscara de `w`×`h` con los píxeles para los que `f(x, y)` es cierto. */
function mask(w: number, h: number, f: (x: number, y: number) => boolean): SegmentMask {
  const data = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data[y * w + x] = f(x, y) ? 1 : 0;
  return { width: w, height: h, data };
}

const area = (r: Array<[number, number]>) => {
  let s = 0;
  for (let i = 0; i < r.length - 1; i++) s += r[i]![0] * r[i + 1]![1] - r[i + 1]![0] * r[i]![1];
  return s / 2;
};

describe('recorte de la imagen: máscara → polígono', () => {
  it('un rectángulo da sus cuatro esquinas, en sentido horario en pantalla y cerrado', () => {
    const m = mask(40, 30, (x, y) => x >= 10 && x < 30 && y >= 5 && y < 20);
    const p = maskToPolygon(m, [15, 10])!;
    expect(p.rings).toHaveLength(1);
    const r = p.rings[0]!;
    expect(r).toHaveLength(5);
    expect(r[0]).toEqual(r[4]);
    expect(new Set(r.slice(0, 4).map((q) => q.join(',')))).toEqual(new Set(['10,5', '30,5', '30,20', '10,20']));
    expect(area(r)).toBe(300);
    expect(p.areaPx).toBe(300);
    expect(p.touchesEdge).toBe(false);
  });

  it('se queda con la mancha tocada y no con la mayor', () => {
    const m = mask(60, 20, (x, y) => (x >= 2 && x < 10 && y >= 2 && y < 10) || (x >= 20 && x < 58 && y >= 2 && y < 18));
    expect(maskToPolygon(m, [5, 5])!.areaPx).toBe(64);
    // Tocando fuera, la más cercana
    expect(maskToPolygon(m, [12, 5])!.areaPx).toBe(64);
    expect(maskToPolygon(m, null)!.areaPx).toBe(38 * 16);
  });

  it('dos píxeles que solo se tocan por la esquina son manchas distintas', () => {
    const m = mask(20, 20, (x, y) => (x >= 2 && x < 8 && y >= 2 && y < 8) || (x >= 8 && x < 14 && y >= 8 && y < 14));
    const p = maskToPolygon(m, [4, 4])!;
    expect(p.areaPx).toBe(36);
    expect(p.rings).toHaveLength(1);
  });

  it('conserva los huecos grandes (patios) y rellena los pequeños', () => {
    const m = mask(60, 60, (x, y) => x >= 5 && x < 55 && y >= 5 && y < 55 && !(x >= 20 && x < 40 && y >= 20 && y < 40) && !(x >= 10 && x < 12 && y >= 10 && y < 12));
    const p = maskToPolygon(m, [7, 7])!;
    expect(p.rings).toHaveLength(2);
    expect(area(p.rings[0]!)).toBe(2500);
    expect(area(p.rings[1]!)).toBe(-400);
    expect(p.areaPx).toBe(2500 - 400);
  });

  it('simplifica la escalera de un borde inclinado y avisa si toca el borde de la imagen', () => {
    // Triángulo rectángulo con la hipotenusa en escalera
    const m = mask(50, 50, (x, y) => y >= 10 && y < 40 && x >= 0 && x < y);
    const p = maskToPolygon(m, [5, 30])!;
    expect(p.rings[0]!.length).toBeLessThanOrEqual(6);
    expect(p.touchesEdge).toBe(true);
  });

  it('nada si la máscara está vacía o la mancha es diminuta', () => {
    expect(maskToPolygon(mask(10, 10, () => false), [5, 5])).toBeNull();
    expect(maskToPolygon(mask(10, 10, (x, y) => x === 5 && y === 5), [5, 5])).toBeNull();
  });
});
