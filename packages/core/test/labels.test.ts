import { labelLayerIds } from '../src/map/renderer.js';
import {
  DEFAULT_LABEL,
  LABEL_FONTS,
  LabelTemplateError,
  evaluateLabel,
  fieldRef,
  labelExpression,
  labelFields,
  labelFontStack,
  labelLayers,
  labelTemplateError,
  normalizeLabel,
} from '../src/map/labels.js';

const props = { nombre: 'Calle Mayor', codigo: 'H-01', diametro: 110.456, vacio: '', nulo: null, 'mi campo': 'x', texto: 'abc', numtxt: '12.5' };

describe('plantillas de etiquetas', () => {
  it('texto fijo, campos, números con el formato del idioma y vacíos', () => {
    expect(evaluateLabel('{codigo}', props, 'es')).toBe('H-01');
    expect(evaluateLabel('{nombre} ({codigo})', props, 'es')).toBe('Calle Mayor (H-01)');
    expect(evaluateLabel('Ø {diametro} mm', props, 'es')).toBe('Ø 110,456 mm');
    expect(evaluateLabel('{nulo}{vacio}{no_existe}|', props, 'es')).toBe('|');
    expect(evaluateLabel('{[mi campo]} {{literal}}', props, 'es')).toBe('x {literal}');
    expect(evaluateLabel('{nombre}\n{codigo}', props, 'es')).toBe('Calle Mayor\nH-01');
  });

  it('funciones (con nombres en español o inglés, sin distinguir mayúsculas ni tildes)', () => {
    expect(evaluateLabel('{MAYUS(nombre)}', props, 'es')).toBe('CALLE MAYOR');
    expect(evaluateLabel('{upper(nombre)} {minúsculas(codigo)}', props, 'es')).toBe('CALLE MAYOR h-01');
    expect(evaluateLabel('{REDONDEAR(diametro)} · {ROUND(diametro, 1)} · {REDONDEAR(diametro; 2)}', props, 'es')).toBe('110 · 110,5 · 110,46');
    expect(evaluateLabel('{REDONDEAR(numtxt, 0)}|{REDONDEAR(texto, 1)}|{REDONDEAR(vacio, 1)}', props, 'en')).toBe('13|abc|');
    expect(evaluateLabel('{IZQUIERDA(nombre, 5)}-{DERECHA(nombre, 5)}-{RIGHT(codigo, 10)}', props, 'es')).toBe('Calle-Mayor-H-01');
    expect(evaluateLabel('{SI_VACIO(vacio, "s/n")} {si_vacio(codigo, "s/n")}', props, 'es')).toBe('s/n H-01');
    expect(evaluateLabel("{MAYUS(CONCATENAR(codigo, ' - ', nombre))}", props, 'es')).toBe('H-01 - CALLE MAYOR');
    expect(evaluateLabel('{12.5}', props, 'es')).toBe('12,5');
  });

  it('errores de sintaxis con su mensaje', () => {
    const err = (s: string) => labelTemplateError(s)?.key;
    expect(err('{nombre')).toBe('core.label.unclosed');
    expect(err('{FOO(nombre)}')).toBe('core.label.unknownFunction');
    expect(labelTemplateError('{FOO(nombre)}')?.params).toEqual({ name: 'FOO' });
    expect(err('{MAYUS(a, b)}')).toBe('core.label.args');
    expect(err('{REDONDEAR(a, b)}')).toBe('core.label.number');
    expect(err('{a b}')).toBe('core.label.unexpected');
    expect(err('{}')).toBe('core.label.empty');
    expect(err('{MAYUS(a}')).toBe('core.label.unexpected');
    expect(labelTemplateError('nombre}')).toBeNull();
    expect(() => evaluateLabel('{x', {})).toThrow(LabelTemplateError);
    expect(labelFields('{a} {MAYUS(b)} {SI_VACIO(a, [c d])}')).toEqual(['a', 'b', 'c d']);
    expect(fieldRef('codigo')).toBe('{codigo}');
    expect(fieldRef('mi campo')).toBe('{[mi campo]}');
    expect(fieldRef('12')).toBe('{[12]}');
  });

  it('expresión de MapLibre: concatena las partes y formatea los números', () => {
    expect(labelExpression('hola')).toBe('hola');
    expect(labelExpression('')).toBe('');
    const e = labelExpression('{codigo}: {REDONDEAR(diametro, 1)}', 'es') as unknown[];
    expect(e[0]).toBe('concat');
    expect(e[2]).toBe(': ');
    const json = JSON.stringify(e);
    expect(json).toContain('"number-format"');
    expect(json).toContain('"locale":"es"');
    expect(json).toContain('"min-fraction-digits":1');
    expect((labelExpression('{MAYUS(nombre)}') as unknown[])[0]).toBe('upcase');
  });
});

describe('estilo de las etiquetas', () => {
  it('normaliza las etiquetas guardadas con solo un campo', () => {
    expect(normalizeLabel({ field: 'codigo', size: 14 })).toEqual({ ...DEFAULT_LABEL, text: '{codigo}', size: 14 });
    expect(normalizeLabel({ field: 'mi campo' }).text).toBe('{[mi campo]}');
  });

  it('tipografías: el primer nombre lleva el grosor y el estilo', () => {
    expect(labelFontStack(LABEL_FONTS[0]!, true, true)[0]).toBe('Noto Sans Bold Italic');
    expect(labelFontStack(LABEL_FONTS[1]!, false, false)).toEqual(['Noto Serif Regular', ...LABEL_FONTS[1]!.families]);
  });

  it('capas: texto, halo, colocación y atenuación', () => {
    const l = labelLayers({ text: '{codigo}', size: 18, haloWidth: 2, haloBlur: 1, opacity: 0.5, font: 'mono', italic: true }, LABEL_FONTS, 0.6);
    expect(l.point.layout['text-size']).toBe(18);
    expect(l.point.layout['text-font'][0]).toBe('Roboto Mono Italic');
    expect(l.point.paint).toMatchObject({ 'text-halo-width': 2, 'text-halo-blur': 1, 'text-opacity': 0.3 });
    expect(l.point.layout['text-anchor']).toEqual(['case', expect.anything(), 'top', 'center']);
    expect(l.line.layout['symbol-placement']).toBe('line');

    const top = labelLayers({ text: 'x', position: 'top', distance: 1, offsetX: 0.5 });
    expect(top.point.layout['text-anchor']).toBe('bottom');
    expect(top.point.layout['text-offset']).toEqual([0.5, -1]);
    expect(top.point.layout['text-variable-anchor']).toBeUndefined();

    const free = labelLayers({ text: 'x', position: 'free', distance: 0.8 });
    expect(free.point.layout['text-anchor']).toBeUndefined();
    expect(free.point.layout['text-variable-anchor']).toContain('top-right');
    expect(free.point.layout['text-radial-offset']).toBe(0.8);

    const lines = labelLayers({ text: 'x', linePlacement: 'line-center', offsetY: -1, allowOverlap: true });
    expect(lines.line.layout).toMatchObject({ 'symbol-placement': 'line-center', 'text-offset': [0, -1], 'text-allow-overlap': true, 'text-ignore-placement': true });

    // Plantilla a medio escribir: sin texto
    expect(labelLayers({ text: '{codigo' }).point.layout['text-field']).toBe('');
    expect(labelLayerIds('a')).toEqual({ point: 'me-a-label', line: 'me-a-label-line' });
  });
});
