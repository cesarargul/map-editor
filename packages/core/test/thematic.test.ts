import { categoriesStyle, classCounts, classIndex, distinctValues, numericValues, OTHER_COLOR, rampColors, rangeBreaks, rangesStyle, thematicColor, thematicExpression, MAX_CLASSES } from '../src/map/thematic.js';
import { layerPaint } from '../src/map/renderer.js';
import { defaultStyle } from '../src/store/store.js';

const rows = [{ tipo: 'PE' }, { tipo: 'FD' }, { tipo: 'PE' }, { tipo: null }, { tipo: 'PE' }, { tipo: 'FD' }, {}];

describe('estilo por categorías', () => {
  it('valores distintos de más a menos frecuentes, con los vacíos juntos', () => {
    expect(distinctValues(rows, 'tipo')).toEqual([
      { value: 'PE', count: 3 },
      { value: '', count: 2 },
      { value: 'FD', count: 2 },
    ]);
  });

  it('una clase por valor (como mucho 12) y el resto a «Otros»', () => {
    const t = categoriesStyle('tipo', distinctValues(rows, 'tipo'));
    expect(t.classes.map((c) => c.value)).toEqual(['PE', '', 'FD']);
    expect(new Set(t.classes.map((c) => c.color)).size).toBe(3);
    expect(thematicColor(t, 'PE')).toBe(t.classes[0]!.color);
    expect(thematicColor(t, undefined)).toBe(t.classes[1]!.color);
    expect(thematicColor(t, 'otro')).toBe(OTHER_COLOR);
    expect(classCounts(t, rows)).toEqual([3, 2, 2, 0]);
    const many = Array.from({ length: 20 }, (_, i) => ({ value: `v${i}` }));
    expect(categoriesStyle('x', many).classes).toHaveLength(MAX_CLASSES);
  });

  it('los números se comparan como texto', () => {
    const t = categoriesStyle('n', distinctValues([{ n: 1 }, { n: 2 }], 'n'));
    expect(classIndex(t, 1)).toBe(0);
    expect(classIndex(t, '2')).toBe(1);
  });

  it('expresión de MapLibre con match y color de «Otros»', () => {
    const t = categoriesStyle('tipo', distinctValues(rows, 'tipo'));
    const e = thematicExpression(t) as unknown[];
    expect(e[0]).toBe('match');
    expect(e.at(-1)).toBe(OTHER_COLOR);
    expect(e).toContain('PE');
  });
});

describe('estilo por rangos', () => {
  const vals = [0, 10, 20, 30, 40, 50, 60, 70, 80, 100];

  it('intervalos iguales y cuantiles', () => {
    expect(rangeBreaks(vals, 4, 'equal')).toEqual([
      [0, 25],
      [25, 50],
      [50, 75],
      [75, 100],
    ]);
    const q = rangeBreaks([1, 1, 1, 1, 2, 3, 4, 50, 60, 1000], 2, 'quantile');
    expect(q).toEqual([
      [1, 3],
      [3, 1000],
    ]);
    // todos iguales: una sola clase
    expect(rangeBreaks([5, 5, 5], 5, 'equal')).toEqual([[5, 5]]);
    expect(rangeBreaks([], 5, 'equal')).toEqual([]);
  });

  it('clasifica con el máximo de la última clase incluido y fuera de rango a «Otros»', () => {
    const t = rangesStyle('v', vals, 4, 'equal');
    expect(t.classes).toHaveLength(4);
    expect(classIndex(t, 0)).toBe(0);
    expect(classIndex(t, 25)).toBe(1);
    expect(classIndex(t, 100)).toBe(3);
    expect(classIndex(t, '30')).toBe(1);
    expect(classIndex(t, 101)).toBe(-1);
    expect(classIndex(t, null)).toBe(-1);
    expect(classIndex(t, 'abc')).toBe(-1);
    expect(classCounts(t, vals.map((v) => ({ v })))).toEqual([3, 2, 3, 2, 0]);
  });

  it('valores numéricos de un campo y colores de la rampa', () => {
    expect(numericValues([{ v: 1 }, { v: '2' }, { v: '' }, { v: null }, { v: 'x' }], 'v')).toEqual([1, 2]);
    const c = rampColors('green-red', 5);
    expect(c[0]).toBe('#1a9850');
    expect(c[4]).toBe('#d73027');
    expect(rampColors('blues', 3)).toHaveLength(3);
  });

  it('expresión con step y caso de «Otros»', () => {
    const e = thematicExpression(rangesStyle('v', vals, 4)) as unknown[];
    expect(e[0]).toBe('case');
    expect(e[2]).toBe(OTHER_COLOR);
    expect((e[3] as unknown[])[0]).toBe('step');
  });
});

describe('pintado de la capa', () => {
  it('usa la expresión en relleno, línea y puntos', () => {
    const st = { ...defaultStyle(), thematic: categoriesStyle('tipo', distinctValues(rows, 'tipo')) };
    const p = layerPaint(st);
    expect(JSON.stringify(p.fill['fill-color'])).toContain('"match"');
    expect(JSON.stringify(p.line['line-color'])).toContain('"match"');
    expect(JSON.stringify(p.point['circle-color'])).toContain('"match"');
    // sin estilo temático, el color de la capa
    expect(JSON.stringify(layerPaint(defaultStyle()).fill['fill-color'])).not.toContain('match');
  });
});
