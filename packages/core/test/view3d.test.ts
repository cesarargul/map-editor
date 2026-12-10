import { describe, expect, it } from 'vitest';
import { buildScene, layersWith3D, minZ, toRgba } from '../src/view3d/scene.js';
import { normalizeView3DSettings, DEFAULT_VIEW3D } from '../src/view3d/view3d.js';
import type { EditorFeature, LayerInfo } from '../src/types.js';

const style = { color: '#ff0000', fillOpacity: 0.3, lineWidth: 2, lineDash: 'solid' as const, opacity: 1, pointRadius: 5, pointStrokeColor: '#ffffff', pointStrokeWidth: 1.5 };
const layer = (id: string, hasZ = true, visible = true): LayerInfo => ({
  id,
  name: id,
  geometryKind: 'Mixed',
  source: { format: 'geojson', fileName: id, crs: 'EPSG:4326', hasZ },
  fields: [],
  style,
  visible,
  editable: true,
  defaultZ: 0,
});
const feature = (id: string, geometry: EditorFeature['geometry'], status: EditorFeature['status'] = 'original'): EditorFeature => ({ id, geometry, properties: {}, status });

const red = layer('red');
const features = [
  feature('l1', { type: 'LineString', coordinates: [[-3.7, 40.4, 650], [-3.69, 40.4, 649], [-3.68, 40.41, 648]] }),
  feature('p1', { type: 'Point', coordinates: [-3.7, 40.41, 655] }),
  feature('g1', { type: 'Polygon', coordinates: [[[-3.7, 40.4, 660], [-3.69, 40.4, 660], [-3.69, 40.41, 660], [-3.7, 40.4, 660]]] }),
  feature('d1', { type: 'Point', coordinates: [-3.7, 40.42, 100] }, 'deleted'),
];

describe('vista 3D: escena', () => {
  it('solo las capas visibles con Z', () => {
    expect(layersWith3D([red, layer('plana', false), layer('oculta', true, false)]).map((l) => l.id)).toEqual(['red']);
  });

  it('sin terreno: alturas desde la cota mínima, con exageración (las borradas no cuentan)', () => {
    expect(minZ([{ layer: red, features }])).toBe(648);
    const s = buildScene([{ layer: red, features }], { terrain: false, exaggeration: 2, dropLines: true });
    expect(s.base).toBe(648);
    // Línea + contorno del polígono
    expect(s.paths).toHaveLength(2);
    expect(s.paths[0]!.path.map((p) => p[2])).toEqual([4, 2, 0]);
    expect(s.points.map((p) => p.position[2])).toEqual([14]);
    expect(s.polygons[0]!.polygon[0]![0]![2]).toBe(24);
    // Líneas verticales desde z hasta el suelo (0), sin las que ya están en el suelo
    expect(s.drops.every((d) => d.from[2] === 0 && d.to[2]! > 0)).toBe(true);
    expect(s.drops.some((d) => d.to[2] === 14)).toBe(true);
    expect(s.empty).toBe(false);
  });

  it('con terreno: cotas absolutas y suelo del relieve; sin relieve cargado, se espera', () => {
    const s = buildScene([{ layer: red, features }], { terrain: true, exaggeration: 1.5, dropLines: true, ground: () => 600 });
    expect(s.base).toBeNull();
    expect(s.points[0]!.position[2]).toBe(655 * 1.5);
    expect(s.drops.every((d) => d.from[2] === 600)).toBe(true);
    const pending = buildScene([{ layer: red, features }], { terrain: true, exaggeration: 1, dropLines: true, ground: () => null });
    expect(pending.drops).toHaveLength(0);
    expect(pending.pendingGround).toBe(true);
  });

  it('selección en el color de selección, más gruesa; límite de líneas verticales', () => {
    const s = buildScene([{ layer: red, features }], { terrain: false, exaggeration: 1, dropLines: true, selected: new Set(['red/l1']), selectedColor: '#ffb400', maxDrops: 2 });
    expect(s.paths[0]!.color).toEqual([255, 180, 0, 255]);
    expect(s.paths[0]!.width).toBe(4);
    expect(s.paths[1]!.color).toEqual([255, 0, 0, 255]);
    expect(s.drops).toHaveLength(2);
    expect(buildScene([{ layer: red, features }], { terrain: false, exaggeration: 1, dropLines: false }).drops).toEqual([]);
  });

  it('colores y ajustes', () => {
    expect(toRgba('#0f0', 0.5)).toEqual([0, 255, 0, 128]);
    expect(toRgba('rgb(10, 20, 30)')).toEqual([10, 20, 30, 255]);
    expect(normalizeView3DSettings({ exaggeration: -3, terrainEncoding: 'x' as never })).toMatchObject({ exaggeration: 1, terrainEncoding: 'terrarium', terrainUrl: DEFAULT_VIEW3D.terrainUrl });
    expect(normalizeView3DSettings({ exaggeration: 5 }, { ...DEFAULT_VIEW3D, terrain: false })).toMatchObject({ exaggeration: 5, terrain: false });
  });
});
