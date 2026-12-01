import { reverseLine, reverseLineGeometry, type CommandContext } from '../src/edit/commands.js';
import { memorySource } from '../src/io/index.js';
import { FeatureStore } from '../src/store/store.js';

function setup() {
  const store = new FeatureStore();
  const lines = store.addLayer({
    name: 'Líneas',
    source: memorySource(true),
    features: [
      { geometry: { type: 'LineString', coordinates: [[0, 0, 1], [1, 0, 2], [2, 0, 3]] } },
      { geometry: { type: 'MultiLineString', coordinates: [[[0, 0], [1, 1]], [[2, 2], [3, 3], [4, 4]]] } },
    ],
  });
  const polys = store.addLayer({ name: 'Polígonos', source: memorySource(false), features: [{ geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] } }] });
  const ref = (layerId: string, i: number) => ({ layerId, featureId: store.getFeatures(layerId)[i]!.id });
  const ctx = (selection: CommandContext['selection'], locked: string[] = []): CommandContext => ({ store, selection, isEditable: (id) => !locked.includes(id) });
  return { store, lines, polys, ref, ctx };
}

describe('Invertir línea', () => {
  it('invierte líneas y multilíneas conservando la Z', () => {
    expect(reverseLineGeometry({ type: 'LineString', coordinates: [[0, 0, 1], [1, 0, 2], [2, 0, 3]] })).toEqual({ type: 'LineString', coordinates: [[2, 0, 3], [1, 0, 2], [0, 0, 1]] });
    // En una multilínea se invierte el orden de las partes y el de sus vértices (el recorrido completo al revés)
    expect(reverseLineGeometry({ type: 'MultiLineString', coordinates: [[[0, 0], [1, 1]], [[2, 2], [3, 3]]] })).toEqual({ type: 'MultiLineString', coordinates: [[[3, 3], [2, 2]], [[1, 1], [0, 0]]] });
  });

  it('solo está disponible con líneas seleccionadas en capas editables, y dice por qué', () => {
    const { lines, polys, ref, ctx } = setup();
    expect(reverseLine.availability(ctx([]))).toBe('Selecciona una o más líneas.');
    expect(reverseLine.availability(ctx([ref(lines.id, 0), ref(lines.id, 1)]))).toBeNull();
    expect(reverseLine.availability(ctx([ref(lines.id, 0), ref(polys.id, 0)]))).toMatch(/Solo se puede invertir el sentido de líneas/);
    expect(reverseLine.availability(ctx([ref(lines.id, 0)], [lines.id]))).toMatch(/bloqueadas u ocultas/);
  });

  it('devuelve los cambios en una sola operación y conserva la selección', () => {
    const { lines, ref, ctx } = setup();
    const ops = reverseLine.run(ctx([ref(lines.id, 0), ref(lines.id, 1)]));
    expect(ops.label).toBe('Invertir 2 líneas');
    expect(ops.select).toBe('keep');
    expect(ops.update!.map((u) => u.geometry.type)).toEqual(['LineString', 'MultiLineString']);
  });
});

describe('Continuar línea', () => {
  it('añade los vértices al final, o al principio en orden inverso, y en la parte indicada de una multilínea', async () => {
    const { continuedGeometry } = await import('../src/tools/continue-line.js');
    const line = { type: 'LineString' as const, coordinates: [[0, 0, 1], [1, 0, 2]] };
    expect(continuedGeometry(line, [], false, [[2, 0], [3, 0]])).toEqual({ type: 'LineString', coordinates: [[0, 0, 1], [1, 0, 2], [2, 0], [3, 0]] });
    expect(continuedGeometry(line, [], true, [[-1, 0], [-2, 0]])).toEqual({ type: 'LineString', coordinates: [[-2, 0], [-1, 0], [0, 0, 1], [1, 0, 2]] });
    const multi = { type: 'MultiLineString' as const, coordinates: [[[0, 0], [1, 0]], [[5, 5], [6, 6]]] };
    expect(continuedGeometry(multi, [1], false, [[7, 7]])).toEqual({ type: 'MultiLineString', coordinates: [[[0, 0], [1, 0]], [[5, 5], [6, 6], [7, 7]]] });
    // Un primer vértice añadido encima del extremo no se duplica
    expect(continuedGeometry(line, [], false, [[1, 0, 2], [2, 0]])).toEqual({ type: 'LineString', coordinates: [[0, 0, 1], [1, 0, 2], [2, 0]] });
  });
});
