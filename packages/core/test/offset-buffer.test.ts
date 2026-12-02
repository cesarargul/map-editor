import type { Geometry, Position } from 'geojson';
import { bufferDissolved, bufferGeometry } from '../src/edit/buffer.js';
import { offsetLine } from '../src/edit/offset.js';
import { azimuth, destination } from '../src/geom/geodesy.js';
import { areaM2 } from '../src/geom/measure.js';
import { haversine } from '../src/geom/vertex-info.js';

const lat = 40.4;
const lon = -3.7;
/** Desplaza (este, norte) en metros desde un origen. */
const at = (e: number, n: number): Position => destination(destination([lon, lat], n, 0), e, 90);

describe('Rumbo y destino', () => {
  it('destino a una distancia y rumbo, y rumbo de vuelta', () => {
    const p = destination([lon, lat], 100, 90);
    expect(haversine([lon, lat], p)).toBeCloseTo(100, 6);
    expect(azimuth([lon, lat], p)).toBeCloseTo(90, 2);
    expect(azimuth([lon, lat], destination([lon, lat], 50, 225))).toBeCloseTo(225, 4);
  });
});

describe('Desplazar en paralelo', () => {
  it('a la izquierda (positivo) y a la derecha (negativo), con esquinas a inglete y Z conservada', () => {
    const l: Geometry = { type: 'LineString', coordinates: [[...at(0, 0), 5], [...at(100, 0), 6], [...at(100, 100), 7]] };
    const left = offsetLine(l, 10) as { coordinates: Position[] };
    // A la izquierda de una línea que va hacia el este y luego al norte: dentro de la esquina
    expect(haversine(left.coordinates[0]!, at(0, 10))).toBeLessThan(0.2);
    expect(haversine(left.coordinates[1]!, at(90, 10))).toBeLessThan(0.2);
    expect(haversine(left.coordinates[2]!, at(90, 100))).toBeLessThan(0.2);
    expect(left.coordinates.map((c) => c[2])).toEqual([5, 6, 7]);
    const right = offsetLine(l, -10) as { coordinates: Position[] };
    expect(haversine(right.coordinates[1]!, at(110, -10))).toBeLessThan(0.2);
    expect(offsetLine({ type: 'Point', coordinates: [0, 0] }, 5)).toBeNull();
  });
});

describe('Zona de influencia', () => {
  it('punto: círculo; línea: pasillo con extremos redondos', () => {
    expect(areaM2(bufferGeometry({ type: 'Point', coordinates: at(0, 0) }, 10)!)).toBeCloseTo(Math.PI * 100, -1);
    const line = bufferGeometry({ type: 'LineString', coordinates: [at(0, 0), at(100, 0)] }, 10)!;
    expect(line.type).toBe('Polygon');
    expect(areaM2(line)).toBeCloseTo(2 * 10 * 100 + Math.PI * 100, -1);
  });

  it('polígono: amplía con distancia positiva y encoge con negativa', () => {
    const sq: Geometry = { type: 'Polygon', coordinates: [[at(0, 0), at(100, 0), at(100, 100), at(0, 100), at(0, 0)]] };
    // Tolerancia relativa del 0,5 %: las distancias usan el radio medio terrestre y Web Mercator, el ecuatorial
    const near = (a: number, b: number) => expect(Math.abs(a - b) / b).toBeLessThan(0.005);
    near(areaM2(bufferGeometry(sq, -10)!), 6400);
    near(areaM2(bufferGeometry(sq, 10)!), 10000 + 4 * 1000 + Math.PI * 100);
    expect(bufferGeometry(sq, -60)).toBeNull(); // no queda nada
  });

  it('fundir: dos círculos que se solapan dan un solo polígono', () => {
    const g = bufferDissolved([{ type: 'Point', coordinates: at(0, 0) }, { type: 'Point', coordinates: at(15, 0) }], 10)!;
    expect(g.type).toBe('Polygon');
    expect(areaM2(g)).toBeLessThan(2 * Math.PI * 100);
  });
});
