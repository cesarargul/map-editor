import { labelLayerIds, labelStyle, labelText } from '../src/map/renderer.js';

describe('etiquetas', () => {
  it('texto: números con el formato del idioma y vacío si no hay valor', () => {
    const e = labelText('diametro', 'es') as unknown[];
    expect(e[0]).toBe('case');
    expect(JSON.stringify(e)).toContain('"number-format"');
    expect(JSON.stringify(e)).toContain('"locale":"es"');
    expect(JSON.stringify(e)).toContain('"coalesce"');
  });

  it('estilo: tamaño, colores, halo proporcional y atenuación', () => {
    const st = labelStyle({ field: 'n', size: 18, color: '#111111', haloColor: '#ffffff' }, 0.3);
    expect(st.layout['text-size']).toBe(18);
    expect(st.paint).toMatchObject({ 'text-color': '#111111', 'text-halo-color': '#ffffff', 'text-halo-width': 2, 'text-opacity': 0.3 });
    expect(labelLayerIds('a')).toEqual({ point: 'me-a-label', line: 'me-a-label-line' });
  });
});
