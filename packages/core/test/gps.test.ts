import { describe, expect, it } from 'vitest';
import { accuracyCircle, averageFixes, DEFAULT_GPS_SETTINGS, fixPosition, normalizeGpsSettings, shouldRecord, toGpsFix, type GpsFix } from '../src/gps/gps.js';
import { haversine } from '../src/geom/vertex-info.js';

const fix = (lng: number, lat: number, accuracy = 5, altitude: number | null = null, altitudeAccuracy: number | null = null): GpsFix => ({ lngLat: [lng, lat], accuracy, altitude, altitudeAccuracy, heading: null, speed: null, timestamp: 0 });

describe('GPS', () => {
  it('convierte la lectura del navegador', () => {
    const f = toGpsFix({ coords: { longitude: -3.7, latitude: 40.4, accuracy: 4, altitude: 650.5, altitudeAccuracy: null, heading: Number.NaN, speed: 1.2 }, timestamp: 123 });
    expect(f).toEqual({ lngLat: [-3.7, 40.4], accuracy: 4, altitude: 650.5, altitudeAccuracy: null, heading: null, speed: 1.2, timestamp: 123 });
  });

  it('promedia ponderando por la precisión', () => {
    const a = averageFixes([fix(0, 0, 1, 100, 2), fix(0.001, 0, 1, 110, 2), fix(1, 1, 1000, 500, 1000)])!;
    // La lectura mala apenas cuenta
    expect(a.lngLat[0]).toBeCloseTo(0.0005, 5);
    expect(a.lngLat[1]).toBeCloseTo(0, 5);
    expect(a.altitude).toBeCloseTo(105, 2);
    expect(a.accuracy).toBeCloseTo((1 + 1 + 1000) / 3);
    expect(averageFixes([])).toBeNull();
    const one = fix(1, 2);
    expect(averageFixes([one])).toBe(one);
    expect(averageFixes([fix(0, 0), fix(0, 0)])!.altitude).toBeNull();
  });

  it('graba un vértice solo al alejarse lo suficiente y con buena precisión', () => {
    const s = { maxAccuracy: 10, minDistance: 5 };
    expect(shouldRecord(null, fix(0, 0, 3), s)).toBe(true);
    expect(shouldRecord(null, fix(0, 0, 30), s)).toBe(false);
    // ~3,3 m y ~6,7 m hacia el este en el ecuador
    expect(shouldRecord([0, 0], fix(0.00003, 0, 3), s)).toBe(false);
    expect(shouldRecord([0, 0], fix(0.00006, 0, 3), s)).toBe(true);
    expect(shouldRecord([0, 0], fix(0.001, 0, 12), s)).toBe(false);
  });

  it('usa la altitud como Z solo si se pide y la hay', () => {
    expect(fixPosition(fix(1, 2, 5, 12.34567), true)).toEqual([1, 2, 12.346]);
    expect(fixPosition(fix(1, 2, 5, 12.3), false)).toEqual([1, 2]);
    expect(fixPosition(fix(1, 2, 5, null), true)).toEqual([1, 2]);
  });

  it('dibuja el círculo de precisión a la distancia indicada', () => {
    const c = accuracyCircle(fix(-3.7, 40.4, 25), 16);
    const ring = c.coordinates[0]!;
    expect(ring).toHaveLength(17);
    expect(ring[0]).toEqual(ring[16]);
    for (const p of ring) expect(haversine([-3.7, 40.4], p)).toBeCloseTo(25, 1);
  });

  it('normaliza los ajustes', () => {
    expect(normalizeGpsSettings({})).toEqual(DEFAULT_GPS_SETTINGS);
    const s = normalizeGpsSettings({ average: 4.6, maxAccuracy: -3, minDistance: Number.NaN, follow: false });
    expect(s).toMatchObject({ average: 5, maxAccuracy: 1, minDistance: DEFAULT_GPS_SETTINGS.minDistance, follow: false });
  });
});
