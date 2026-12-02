import { areaM2, formatArea, formatLength, measurePath, ringAreaM2 } from '../src/geom/measure.js';

describe('Medir', () => {
  it('longitud en planta y en 3D, desnivel', () => {
    const m = measurePath([[0, 0, 0], [0.001, 0, 0], [0.001, 0, 100]]);
    expect(m.length).toBeCloseTo(111.19, 1);
    expect(m.length3d).toBeCloseTo(211.19, 1); // el tramo vertical cuenta en 3D
    expect(m.dz).toBe(100);
    expect(measurePath([[0, 0, 1], [0.001, 0]]).length3d).toBeNull(); // falta una Z
  });

  it('área y perímetro con 3 o más puntos (abiertos o cerrados)', () => {
    // Cuadrado de ~111,32 m de lado en el ecuador
    const sq = [[0, 0], [0.001, 0], [0.001, 0.001], [0, 0.001]];
    const m = measurePath(sq);
    expect(m.area).toBeCloseTo(12392, -1);
    expect(m.perimeter).toBeCloseTo(4 * 111.19, 0);
    expect(ringAreaM2([...sq, sq[0]!])).toBeCloseTo(m.area!, 6);
    expect(measurePath(sq.slice(0, 2)).area).toBeNull();
    // Con hueco
    const hole = [[0.0004, 0.0004], [0.0004, 0.0006], [0.0006, 0.0006], [0.0006, 0.0004], [0.0004, 0.0004]];
    expect(areaM2({ type: 'Polygon', coordinates: [[...sq, sq[0]!], hole] })).toBeCloseTo(m.area! * 0.96, -1);
  });

  it('formatos en español', () => {
    expect(formatLength(12.345)).toBe('12,35 m');
    expect(formatLength(1234.5)).toBe('1,235 km');
    expect(formatArea(850.54)).toBe('850,5 m²');
    expect(formatArea(12345)).toBe('1,2345 ha (12.345 m²)');
  });
});
