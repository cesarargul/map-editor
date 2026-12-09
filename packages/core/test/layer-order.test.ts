import { describe, expect, it } from 'vitest';
import { orderByGeometry } from '../src/editor.js';
import type { GeometryKind } from '../src/types.js';

const L = (id: string, geometryKind: GeometryKind) => ({ id, geometryKind });

describe('orden de las capas al cargar', () => {
  it('pone los polígonos abajo, luego mixtas y líneas, y los puntos arriba', () => {
    const layers = [L('pt', 'Point'), L('ln', 'LineString'), L('pg', 'Polygon'), L('mx', 'Mixed')];
    expect(orderByGeometry(layers, ['pt', 'ln', 'pg', 'mx'])).toEqual(['pg', 'mx', 'ln', 'pt']);
  });

  it('dentro de un mismo tipo, la cargada después queda encima', () => {
    const layers = [L('a', 'LineString'), L('b', 'LineString')];
    expect(orderByGeometry(layers, ['a', 'b'])).toEqual(['a', 'b']);
  });

  it('coloca las nuevas entre las que ya había, sin moverlas aunque se hayan ordenado a mano', () => {
    // A mano: puntos debajo de un polígono
    const layers = [L('p1', 'Point'), L('g1', 'Polygon'), L('l1', 'LineString'), L('nuevoPoligono', 'Polygon'), L('nuevaLinea', 'LineString'), L('nuevoPunto', 'Point')];
    expect(orderByGeometry(layers, ['nuevoPoligono', 'nuevaLinea', 'nuevoPunto'])).toEqual(['p1', 'g1', 'nuevoPoligono', 'l1', 'nuevaLinea', 'nuevoPunto']);
  });

  it('un polígono nuevo va al fondo si solo hay líneas y puntos', () => {
    const layers = [L('l', 'LineString'), L('p', 'Point'), L('g', 'Polygon')];
    expect(orderByGeometry(layers, ['g'])).toEqual(['g', 'l', 'p']);
  });
});
