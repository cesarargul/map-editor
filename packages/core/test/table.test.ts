import { describe, expect, it } from 'vitest';
import { coerceValue, computeFieldValue, intersectsBounds, normalizeText, searchRows, sortRows } from '../src/table.js';
import type { FieldDef } from '../src/types.js';

const row = (properties: Record<string, unknown>) => ({ properties });
const nombre: FieldDef = { name: 'nombre', type: 'string' };
const diam: FieldDef = { name: 'diametro', type: 'number' };

describe('tabla de atributos', () => {
  it('busca sin distinguir mayúsculas ni acentos, en cualquier campo', () => {
    expect(normalizeText('Peñalara ÁVILA')).toBe('penalara avila');
    const rows = [row({ nombre: 'Calle Mayor', diametro: 110 }), row({ nombre: 'Avenida de Ávila', diametro: 160 }), row({ nombre: null, diametro: 90 })];
    expect(searchRows(rows, [nombre, diam], 'avila')).toEqual([rows[1]]);
    expect(searchRows(rows, [nombre, diam], '16')).toEqual([rows[1]]);
    expect(searchRows(rows, [nombre, diam], '  ')).toHaveLength(3);
  });

  it('ordena números como números, texto en orden natural y vacíos al final', () => {
    const rows = [row({ nombre: 'calle 10', diametro: 90 }), row({ nombre: null, diametro: null }), row({ nombre: 'Calle 2', diametro: 160 }), row({ nombre: 'avenida', diametro: 110 })];
    expect(sortRows(rows, diam, 'asc').map((r) => r.properties.diametro)).toEqual([90, 110, 160, null]);
    expect(sortRows(rows, diam, 'desc').map((r) => r.properties.diametro)).toEqual([160, 110, 90, null]);
    expect(sortRows(rows, nombre, 'asc').map((r) => r.properties.nombre)).toEqual(['avenida', 'Calle 2', 'calle 10', null]);
    // Números guardados como texto en un campo numérico
    expect(sortRows([row({ diametro: '20' }), row({ diametro: '3' })], diam, 'asc').map((r) => r.properties.diametro)).toEqual(['3', '20']);
  });

  it('filtro por la vista del mapa', () => {
    const b = [-4, 40, -3, 41] as const;
    expect(intersectsBounds({ type: 'Point', coordinates: [-3.5, 40.5] }, b)).toBe(true);
    expect(intersectsBounds({ type: 'LineString', coordinates: [[-5, 40.5], [-3.5, 40.6]] }, b)).toBe(true);
    expect(intersectsBounds({ type: 'Point', coordinates: [-2, 40.5] }, b)).toBe(false);
    expect(intersectsBounds(null, b)).toBe(false);
  });

  it('convierte valores al tipo del campo', () => {
    expect(coerceValue('3,5', 'number')).toBe(3.5);
    expect(coerceValue(2.345, 'number', 1)).toBe(2.3);
    expect(coerceValue('7.6', 'integer')).toBe(8);
    expect(coerceValue('sí', 'boolean')).toBe(true);
    expect(coerceValue('no', 'boolean')).toBe(false);
    expect(coerceValue('x', 'number')).toBeNull();
    expect(coerceValue('', 'string')).toBeNull();
    expect(coerceValue(12.3456, 'string', 2)).toBe('12.35');
  });

  it('calcula campos: valor fijo, otro campo y medidas de la geometría', () => {
    const line = { properties: { codigo: 'T-1' }, geometry: { type: 'LineString' as const, coordinates: [[0, 0, 600], [0.001, 0, 610]] } };
    const square = { properties: {}, geometry: { type: 'Polygon' as const, coordinates: [[[0, 0], [0.001, 0], [0.001, 0.001], [0, 0.001], [0, 0]]] } };
    const num: FieldDef = { name: 'n', type: 'number' };
    const txt: FieldDef = { name: 't', type: 'string' };
    expect(computeFieldValue(line, txt, { kind: 'value', value: 'PEAD' })).toBe('PEAD');
    expect(computeFieldValue(line, txt, { kind: 'field', field: 'codigo' })).toBe('T-1');
    expect(computeFieldValue(line, num, { kind: 'length' })).toBeCloseTo(111.19, 1);
    expect(computeFieldValue(line, num, { kind: 'length' }, 0)).toBe(111);
    expect(computeFieldValue(square, num, { kind: 'area' }, 0)).toBeGreaterThan(12300);
    expect(computeFieldValue(line, num, { kind: 'area' })).toBeNull();
    expect(computeFieldValue(line, num, { kind: 'zmin' })).toBe(600);
    expect(computeFieldValue(line, num, { kind: 'zmax' })).toBe(610);
    expect(computeFieldValue(square, num, { kind: 'zmin' })).toBeNull();
    expect(computeFieldValue(square, { name: 'v', type: 'integer' }, { kind: 'vertices' })).toBe(4);
  });
});
