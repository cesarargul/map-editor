import { describe, expect, it } from 'vitest';
import { hasScaleRange, inScaleRange, normalizeScaleRange, parseScale, roundScale, scaleForZoom, zoomForScale, zoomRangeFor } from '../src/map/scale.js';

describe('escala del mapa', () => {
  it('escala y zoom son inversos y dependen de la latitud', () => {
    // Zoom 0 de MapLibre (512 px) en el ecuador: ~1:295 829 355
    expect(scaleForZoom(0, 0)).toBeCloseTo(295829355, -3);
    for (const lat of [0, 40.4, 60]) {
      const z = zoomForScale(5000, lat);
      expect(scaleForZoom(z, lat)).toBeCloseTo(5000, 6);
    }
    // Más al norte, la misma escala se alcanza con menos zoom
    expect(zoomForScale(5000, 60)).toBeLessThan(zoomForScale(5000, 40));
    expect(scaleForZoom(10, 60)).toBeCloseTo(scaleForZoom(10, 0) / 2, 0);
  });

  it('límites: más alejada (minScale) y más cercana (maxScale)', () => {
    const r = { minScale: 50000, maxScale: 500 };
    expect(inScaleRange(r, 10000)).toBe(true);
    expect(inScaleRange(r, 50000)).toBe(true);
    expect(inScaleRange(r, 60000)).toBe(false);
    expect(inScaleRange(r, 400)).toBe(false);
    expect(inScaleRange(undefined, 1e9)).toBe(true);
    expect(inScaleRange({ minScale: 0 }, 1e9)).toBe(true);
    expect(hasScaleRange({})).toBe(false);
    expect(hasScaleRange({ maxScale: 1000 })).toBe(true);
  });

  it('normaliza los límites: descarta los no válidos e intercambia los invertidos', () => {
    expect(normalizeScaleRange({ minScale: 500, maxScale: 50000 })).toEqual({ minScale: 50000, maxScale: 500 });
    expect(normalizeScaleRange({ minScale: -1, maxScale: NaN })).toEqual({});
    expect(normalizeScaleRange({ minScale: 2500.4 })).toEqual({ minScale: 2500 });
  });

  it('rango de zoom de MapLibre', () => {
    const lat = 40;
    const [min, max] = zoomRangeFor({ minScale: 50000, maxScale: 500 }, lat);
    expect(min).toBeCloseTo(zoomForScale(50000, lat), 2);
    expect(max).toBeCloseTo(zoomForScale(500, lat), 2);
    expect(zoomRangeFor(undefined, lat)).toEqual([0, 24]);
    expect(zoomRangeFor({ maxScale: 1 }, lat)[1]).toBe(24);
  });

  it('redondea la escala para mostrarla', () => {
    expect(roundScale(4512)).toBe(4500);
    expect(roundScale(123456)).toBe(120000);
    expect(roundScale(487)).toBe(490);
    expect(roundScale(0)).toBe(0);
  });

  it('lee escalas escritas de varias formas', () => {
    expect(parseScale('1:5.000')).toBe(5000);
    expect(parseScale('25 000')).toBe(25000);
    expect(parseScale('1/50,000')).toBe(50000);
    expect(parseScale('')).toBeUndefined();
    expect(parseScale('0')).toBeUndefined();
  });
});
