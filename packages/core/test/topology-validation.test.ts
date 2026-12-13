import type { Geometry, LineString, MultiPoint, Point, Polygon, Position } from 'geojson';
import { describe, expect, it } from 'vitest';
import { FeatureStore } from '../src/store/store.js';
import { memorySource } from '../src/io/index.js';
import { Snapper } from '../src/snapping/snapper.js';
import { normalizeSnapConfig } from '../src/snapping/config.js';
import { layersConnect } from '../src/topology/config.js';
import { normalizeValidationConfig, type ValidationConfig } from '../src/quality/types.js';
import { Validator } from '../src/quality/validator.js';
import { applyTopoFix } from '../src/quality/topology.js';
import { applyPolygonChoice, type PolygonFix } from '../src/quality/polygons.js';
import { traceNetwork } from '../src/topology/network.js';

// Coordenadas en metros alrededor de (−3, 40)
const LAT = 40;
const M = 1 / 111_320;
const KX = M / Math.cos((LAT * Math.PI) / 180);
const P = (x: number, y: number, z?: number): Position => (z === undefined ? [-3 + x * KX, LAT + y * M] : [-3 + x * KX, LAT + y * M, z]);
const line = (...pts: Position[]): LineString => ({ type: 'LineString', coordinates: pts });
const square = (x: number, y: number, s: number): Polygon => ({ type: 'Polygon', coordinates: [[P(x, y), P(x + s, y), P(x + s, y + s), P(x, y + s), P(x, y)]] });
/** Posición en metros (para comparar). */
const r3 = (v: number) => Math.round(v * 1000) / 1000 + 0;
const xy = (p: Position) => [r3((p[0]! + 3) / KX), r3((p[1]! - LAT) / M)];

interface LayerSpec {
  id: string;
  features: Geometry[];
  hasZ?: boolean;
}

function setup(layers: LayerSpec[], rules: Record<string, string[]> = {}, config: Partial<ValidationConfig> = {}) {
  const store = new FeatureStore();
  for (const l of layers) store.addLayer({ id: l.id, name: l.id, source: memorySource(!!l.hasZ), features: l.features.map((geometry) => ({ geometry })) });
  const snapper = new Snapper(normalizeSnapConfig({ topology: { enabled: true, tolerance: 0.001, rules } }));
  for (const l of layers) snapper.indexLayer(l.id, store.getFeatures(l.id));
  const v = new Validator(normalizeValidationConfig(config));
  v.topology = {
    connectedLayers: (id) => store.getLayers().filter((l) => layersConnect(snapper.config.topology, id, l.id)).map((l) => l.id),
    segmentsIn: (ids, box) => snapper.segmentsIn(ids, box),
    verticesIn: (ids, box) =>
      snapper.verticesIn(ids, box).map((p) => {
        const t = store.getFeature(p.layerId, p.featureId)?.geometry?.type;
        return { ...p, point: t === 'Point' || t === 'MultiPoint' };
      }),
    pointsIn: (ids, box) =>
      snapper.verticesIn(ids, box).filter((p) => {
        const t = store.getFeature(p.layerId, p.featureId)?.geometry?.type;
        return t === 'Point' || t === 'MultiPoint';
      }),
    nodeTolerance: () => snapper.config.topology.tolerance,
    geometryOf: (layerId, featureId) => store.getFeature(layerId, featureId)?.geometry ?? null,
  };
  const ids = (layerId: string) => store.getFeatures(layerId).map((f) => f.id);
  const geom = (layerId: string, i: number) => store.getFeature(layerId, ids(layerId)[i]!)!.geometry as LineString;
  const ring = (layerId: string, i: number) => (store.getFeature(layerId, ids(layerId)[i]!)!.geometry as Polygon).coordinates[0]!;
  /** Aplica a la vez los arreglos de las incidencias indicadas, como el editor. */
  const fix = (issueIds: string[]) => {
    const work = new Map<string, Geometry | null>();
    const ws = {
      get: (layerId: string, featureId: string) => {
        const k = layerId + '|' + featureId;
        if (!work.has(k)) work.set(k, structuredClone(store.getFeature(layerId, featureId)!.geometry));
        return work.get(k)!;
      },
    };
    const issues = issueIds.map((id) => v.get(id)!);
    const ordered = [...issues.filter((i) => i.rule === 'missing-node'), ...issues.filter((i) => i.rule !== 'missing-node')];
    const ok = ordered.map((i) => applyTopoFix(ws, i, v.topologyFix(i.id)!, { tolerance: 0.001, dangleDistance: v.config.dangleDistance }));
    const changed = new Map<string, string[]>();
    store.transact('arreglar', (tx) => {
      for (const [k, g] of work) {
        const [layerId, featureId] = k.split('|') as [string, string];
        tx.setGeometry(layerId, featureId, g);
        changed.set(layerId, [...(changed.get(layerId) ?? []), featureId]);
      }
    });
    for (const [layerId, fids] of changed) {
      snapper.updateFeatures(layerId, fids.map((id) => ({ id, feature: store.getFeature(layerId, id) })));
      v.update(store, layerId, fids);
    }
    return ok;
  };
  const run = () => v.run(store, store.getLayers().map((l) => ({ layerId: l.id })));
  return { store, snapper, v, ids, geom, ring, fix, run };
}

const rules = (v: Validator) => v.list().map((i) => i.rule);

describe('validación: cruce sin nodo', () => {
  it('un cruce en X marca las dos líneas y el arreglo deja el nodo en ambas', async () => {
    const t = setup([{ id: 'a', features: [line(P(0, 0), P(10, 0)), line(P(5, -5), P(5, 5))] }]);
    await t.run();
    const issues = t.v.list();
    expect(issues.map((i) => i.rule)).toEqual(['missing-node', 'missing-node']);
    expect(xy(issues[0]!.location!)).toEqual([5, 0]);
    expect(issues.every((i) => i.fixable)).toBe(true);
    t.fix(issues.map((i) => i.id));
    expect(t.geom('a', 0).coordinates.map(xy)).toEqual([[0, 0], [5, 0], [10, 0]]);
    expect(t.geom('a', 1).coordinates.map(xy)).toEqual([[5, -5], [5, 0], [5, 5]]);
    expect(t.v.list()).toEqual([]);
  });

  it('en una unión en T solo se marca la línea del tramo, y no hay extremo suelto', async () => {
    const t = setup([{ id: 'a', features: [line(P(0, 0), P(10, 0)), line(P(5, 0), P(5, 5))] }]);
    await t.run();
    const issues = t.v.list();
    expect(issues.map((i) => [i.rule, t.ids('a').indexOf(i.featureId)])).toEqual([['missing-node', 0]]);
  });

  it('con el vértice común no hay incidencias', async () => {
    const t = setup([{ id: 'a', features: [line(P(0, 0), P(5, 0), P(10, 0)), line(P(5, -5), P(5, 0), P(5, 5))] }]);
    await t.run();
    expect(t.v.list()).toEqual([]);
  });

  it('un cruce a distinta cota (paso a nivel) no es un nodo; a la misma cota sí, con la Z interpolada', async () => {
    const t = setup([{ id: 'a', hasZ: true, features: [line(P(0, 0, 100), P(10, 0, 100)), line(P(5, -5, 106), P(5, 5, 106))] }]);
    await t.run();
    expect(t.v.list()).toEqual([]);
    const u = setup([{ id: 'a', hasZ: true, features: [line(P(0, 0, 100), P(10, 0, 110)), line(P(5, -5, 100), P(5, 5, 110))] }]);
    await u.run();
    u.fix(u.v.list().map((i) => i.id));
    expect(u.geom('a', 0).coordinates[1]![2]).toBeCloseTo(105);
    expect(u.geom('a', 1).coordinates[1]![2]).toBeCloseTo(105);
  });

  it('solo entre capas que forman nodo', async () => {
    const layers = [
      { id: 'a', features: [line(P(0, 0), P(10, 0))] },
      { id: 'b', features: [line(P(5, -5), P(5, 5))] },
    ];
    const t = setup(layers);
    await t.run();
    expect(t.v.list()).toEqual([]);
    const u = setup(layers, { a: ['self', 'b'] });
    await u.run();
    expect(rules(u.v)).toEqual(['missing-node', 'missing-node']);
    const off = setup(layers, { a: ['self', 'b'] }, { rules: { 'missing-node': false } });
    await off.run();
    expect(off.v.list()).toEqual([]);
  });
});

describe('validación: extremos sueltos', () => {
  it('se queda corta: se marca y el arreglo lleva el extremo a la otra línea (con su Z) y crea ahí el nodo', async () => {
    const t = setup([{ id: 'a', hasZ: true, features: [line(P(0, 0, 50), P(10, 0, 60)), line(P(4, 5, 80), P(4, 0.5, 70))] }]);
    await t.run();
    const issues = t.v.list();
    expect(issues.map((i) => [i.rule, t.ids('a').indexOf(i.featureId)])).toEqual([['dangle', 1]]);
    expect(issues[0]!.path).toEqual([1]);
    expect(issues[0]!.message).toContain('0,5 m');
    t.fix([issues[0]!.id]);
    const moved = t.geom('a', 1).coordinates[1]!;
    expect(xy(moved)).toEqual([4, 0]);
    expect(moved[2]).toBe(70); // conserva su cota
    const target = t.geom('a', 0).coordinates;
    expect(target.map(xy)).toEqual([[0, 0], [4, 0], [10, 0]]);
    expect(target[1]![2]).toBeCloseTo(54); // interpolada en su tramo
    // Unidas en planta, pero a distinta cota: ahora es un nodo con cotas distintas
    expect(rules(t.v)).toEqual(['z-mismatch']);
  });

  it('se pasa: se marca solo como extremo suelto y el arreglo recorta en el cruce', async () => {
    const t = setup([{ id: 'a', features: [line(P(0, 0), P(10, 0)), line(P(4, 5), P(4, 2), P(4, -0.4))] }]);
    await t.run();
    expect(t.v.list().map((i) => [i.rule, t.ids('a').indexOf(i.featureId)])).toEqual([
      ['missing-node', 0],
      ['dangle', 1],
    ]);
    const dangle = t.v.list().find((i) => i.rule === 'dangle')!;
    expect(dangle.message).toContain('0,4 m');
    t.fix([dangle.id]);
    expect(t.geom('a', 1).coordinates.map(xy)).toEqual([[4, 5], [4, 2], [4, 0]]);
    expect(t.geom('a', 0).coordinates.map(xy)).toEqual([[0, 0], [4, 0], [10, 0]]);
    expect(t.v.list()).toEqual([]);
  });

  it('no se marcan los extremos lejos de todo ni junto a una línea paralela', async () => {
    const t = setup([{ id: 'a', features: [line(P(0, 0), P(10, 0)), line(P(4, 10), P(4, 3)), line(P(0, 0.5), P(8, 0.5))] }]);
    // La tercera va paralela a 0,5 m de la primera; la segunda acaba a 2,5 m de la tercera
    await t.run();
    expect(t.v.list()).toEqual([]);
  });

  it('la distancia de extremo suelto se puede cambiar', async () => {
    const t = setup([{ id: 'a', features: [line(P(0, 0), P(10, 0)), line(P(4, 5), P(4, 2))] }], {}, { dangleDistance: 3 });
    await t.run();
    expect(rules(t.v)).toEqual(['dangle']);
  });

  it('muros que acaban en el contorno de edificaciones de otra capa que forma nodo', async () => {
    const layers = [
      { id: 'muros', features: [line(P(-10, 5), P(-0.6, 5)), line(P(-10, 2), P(0, 2)), line(P(-10, 8), P(0.3, 8))] },
      { id: 'edificios', features: [square(0, 0, 10)] },
    ];
    const sin = setup(layers);
    await sin.run();
    expect(sin.v.list()).toEqual([]);
    const t = setup(layers, { muros: ['self', 'edificios'] });
    await t.run();
    const muros = t.ids('muros');
    const issues = t.v.list().filter((i) => i.layerId === 'muros');
    expect(issues.map((i) => [i.rule, muros.indexOf(i.featureId)])).toEqual([
      ['dangle', 0],
      ['dangle', 2],
    ]);
    t.fix(t.v.list().map((i) => i.id));
    expect(t.geom('muros', 0).coordinates.map(xy)).toEqual([[-10, 5], [0, 5]]);
    expect(t.geom('muros', 2).coordinates.map(xy)).toEqual([[-10, 8], [0, 8]]);
    expect(t.ring('edificios', 0).map(xy)).toEqual([[0, 0], [10, 0], [10, 10], [0, 10], [0, 8], [0, 5], [0, 2], [0, 0]]);
    expect(t.v.list()).toEqual([]);
  });

  it('dos extremos sueltos enfrentados se unen en el de la otra línea, sin cruzarse', async () => {
    const t = setup([{ id: 'a', features: [line(P(0, 0), P(5, 0)), line(P(10, 0), P(5.5, 0))] }]);
    await t.run();
    const issues = t.v.list();
    expect(rules(t.v)).toEqual(['dangle', 'dangle']);
    t.fix(issues.map((i) => i.id));
    const a = t.geom('a', 0).coordinates.map(xy);
    const b = t.geom('a', 1).coordinates.map(xy);
    expect(a[1]).toEqual(b[1]);
    expect(t.v.list()).toEqual([]);
  });

  it('las líneas cerradas no tienen extremos sueltos', async () => {
    const t = setup([{ id: 'a', features: [line(P(0, 0), P(5, 0), P(5, 5), P(0, 0)), line(P(10, 0), P(10, 0.5))] }]);
    await t.run();
    expect(t.v.list()).toEqual([]);
  });

  it('se mantiene al día al editar la otra entidad', async () => {
    const t = setup([{ id: 'a', features: [line(P(0, 0), P(10, 0)), line(P(4, 5), P(4, 0))] }]);
    await t.run();
    expect(rules(t.v)).toEqual(['missing-node']);
    // Se aparta un poco la línea de destino: el extremo queda suelto
    const id = t.ids('a')[0]!;
    t.store.transact('x', (tx) => tx.setGeometry('a', id, line(P(0, -0.5), P(10, -0.5))));
    t.snapper.updateFeatures('a', [{ id, feature: t.store.getFeature('a', id) }]);
    expect(t.v.update(t.store, 'a', [id])).toBe(true);
    expect(rules(t.v)).toEqual(['dangle']);
    // Y se borra: ya no hay nada cerca
    t.store.transact('x', (tx) => tx.delete('a', id));
    t.snapper.updateFeatures('a', [{ id, feature: null }]);
    t.v.update(t.store, 'a', [id]);
    expect(t.v.list()).toEqual([]);
  });
});

const pt = (p: Position): Point => ({ type: 'Point', coordinates: p });

describe('validación: puntos fuera de línea', () => {
  const layers = (points: Geometry[], hasZ = false): LayerSpec[] => [
    { id: 'tendido', hasZ, features: [line(P(0, 0, 20), P(10, 0, 30))].map((g) => (hasZ ? g : line(...g.coordinates.map((c) => c.slice(0, 2))))) },
    { id: 'apoyos', hasZ, features: points },
  ];
  const connected = { apoyos: ['self', 'tendido'] };

  it('un punto cerca de la línea se marca y el arreglo lo lleva a ella (con su Z) y crea el vértice', async () => {
    const t = setup(layers([pt(P(4, 0.6, 5))], true), connected);
    await t.run();
    const issues = t.v.list();
    expect(issues.map((i) => [i.rule, i.layerId])).toEqual([['point-off-line', 'apoyos']]);
    expect(issues[0]!.message).toContain('0,6 m');
    t.fix([issues[0]!.id]);
    const p = (t.store.getFeature('apoyos', t.ids('apoyos')[0]!)!.geometry as Point).coordinates;
    expect(xy(p)).toEqual([4, 0]);
    expect(p[2]).toBe(5);
    const l = t.geom('tendido', 0).coordinates;
    expect(l.map(xy)).toEqual([[0, 0], [4, 0], [10, 0]]);
    expect(l[1]![2]).toBeCloseTo(24);
    expect(t.v.list()).toEqual([]);
  });

  it('un punto sobre la línea sin vértice debajo es un cruce sin nodo de la línea; sobre un vértice, nada', async () => {
    const t = setup(layers([pt(P(4, 0)), pt(P(0, 0))]), connected);
    await t.run();
    expect(t.v.list().map((i) => [i.rule, i.layerId])).toEqual([['missing-node', 'tendido']]);
    t.fix(t.v.list().map((i) => i.id));
    expect(t.geom('tendido', 0).coordinates.map(xy)).toEqual([[0, 0], [4, 0], [10, 0]]);
    expect(t.v.list()).toEqual([]);
  });

  it('no se marcan los puntos lejos de todo ni los de capas que no forman nodo', async () => {
    const t = setup(layers([pt(P(4, 3))]), connected);
    await t.run();
    expect(t.v.list()).toEqual([]);
    const u = setup(layers([pt(P(4, 0.5))]));
    await u.run();
    expect(u.v.list()).toEqual([]);
  });

  it('en un multipunto se comprueba cada punto', async () => {
    const mp: MultiPoint = { type: 'MultiPoint', coordinates: [P(2, 0.3), P(6, 5), P(8, -0.2)] };
    const t = setup(layers([mp]), connected);
    await t.run();
    expect(t.v.list().map((i) => i.path)).toEqual([[0], [2]]);
    t.fix(t.v.list().map((i) => i.id));
    expect((t.store.getFeature('apoyos', t.ids('apoyos')[0]!)!.geometry as MultiPoint).coordinates.map(xy)).toEqual([[2, 0], [6, 5], [8, 0]]);
    expect(t.geom('tendido', 0).coordinates.map(xy)).toEqual([[0, 0], [2, 0], [8, 0], [10, 0]]);
  });

  it('se mantiene al día al mover la línea', async () => {
    const t = setup(layers([pt(P(4, 0))]), connected);
    await t.run();
    expect(rules(t.v)).toEqual(['missing-node']);
    const id = t.ids('tendido')[0]!;
    t.store.transact('x', (tx) => tx.setGeometry('tendido', id, line(P(0, 0.5), P(10, 0.5))));
    t.snapper.updateFeatures('tendido', [{ id, feature: t.store.getFeature('tendido', id) }]);
    t.v.update(t.store, 'tendido', [id]);
    expect(rules(t.v)).toEqual(['point-off-line']);
  });
});

describe('validación: nodo con cotas distintas', () => {
  const zs = (g: LineString) => g.coordinates.map((c) => c[2]);

  it('en una T, el extremo que llega toma la cota de la línea que pasa', async () => {
    const t = setup([{ id: 'a', hasZ: true, features: [line(P(0, 0, 10), P(5, 0, 10), P(10, 0, 10)), line(P(5, 0, 12), P(5, 8, 12))] }]);
    await t.run();
    const issues = t.v.list();
    expect(issues.map((i) => i.rule)).toEqual(['z-mismatch']);
    expect(issues[0]!.featureId).toBe(t.ids('a')[1]);
    expect(issues[0]!.path).toEqual([0]);
    t.fix([issues[0]!.id]);
    expect(zs(t.geom('a', 1))).toEqual([10, 12]);
    expect(zs(t.geom('a', 0))).toEqual([10, 10, 10]);
    expect(rules(t.v)).toEqual([]);
  });

  it('dos extremos que se juntan toman la media', async () => {
    const t = setup([{ id: 'a', hasZ: true, features: [line(P(0, 0, 10), P(5, 0, 10)), line(P(5, 0, 11), P(10, 0, 11))] }]);
    await t.run();
    const issues = t.v.list();
    expect(issues.map((i) => i.rule)).toEqual(['z-mismatch', 'z-mismatch']);
    t.fix(issues.map((i) => i.id));
    expect(zs(t.geom('a', 0))).toEqual([10, 10.5]);
    expect(zs(t.geom('a', 1))).toEqual([10.5, 11]);
    expect(rules(t.v)).toEqual([]);
  });

  it('un paso a distinto nivel (dos vértices intermedios) no se marca', async () => {
    const t = setup([{ id: 'a', hasZ: true, features: [line(P(0, 0, 10), P(5, 0, 10), P(10, 0, 10)), line(P(5, -5, 15), P(5, 0, 15), P(5, 5, 15))] }]);
    await t.run();
    expect(rules(t.v)).toEqual([]);
  });

  it('no compara puntos con líneas, ni vértices sin cota, ni capas que no forman nodo', async () => {
    const t = setup(
      [
        { id: 'a', hasZ: true, features: [line(P(0, 0, 10), P(5, 0, 10)), { type: 'Point', coordinates: P(0, 0, 3) } as Point] },
        { id: 'b', hasZ: true, features: [line(P(5, 0, 20), P(5, 5, 20))] },
        { id: 'c', features: [line(P(0, 0), P(0, 5))] },
      ],
      { a: ['self', 'c'] },
    );
    await t.run();
    expect(rules(t.v)).toEqual([]);
  });

  it('un extremo que llega al vértice de un polígono toma su cota', async () => {
    const t = setup([{ id: 'a', hasZ: true, features: [{ type: 'Polygon', coordinates: [[P(0, 0, 5), P(4, 0, 5), P(4, 4, 5), P(0, 4, 5), P(0, 0, 5)]] } as Polygon, line(P(4, 4, 7), P(9, 9, 7))] }]);
    await t.run();
    expect(rules(t.v)).toEqual(['z-mismatch']);
    t.fix(t.v.list().map((i) => i.id));
    expect(zs(t.geom('a', 1))).toEqual([5, 7]);
  });
});

describe('red conectada', () => {
  it('sigue los vértices compartidos entre capas que forman nodo y corta en los pasos a distinto nivel', async () => {
    const t = setup(
      [
        {
          id: 'a',
          hasZ: true,
          features: [
            line(P(0, 0, 10), P(5, 0, 10)), // 0
            line(P(5, 0, 10), P(10, 0, 10)), // 1: comparte extremo con 0
            line(P(10, 0, 10), P(10, 5, 10)), // 2
            line(P(7, -5, 20), P(7, 0, 20), P(7, 5, 20)), // 3: pasa por encima de 1 (sin vértice común)
            line(P(30, 0, 10), P(40, 0, 10)), // 4: aislada
          ],
        },
        { id: 'p', hasZ: true, features: [{ type: 'Point', coordinates: P(10, 5, 0) } as Point] },
        { id: 'q', hasZ: true, features: [line(P(0, 0, 10), P(0, 9, 10))] },
      ],
      { a: ['self', 'p'] },
    );
    const ids = t.ids('a');
    const src = t.v.topology!;
    const geo = (r: { layerId: string; featureId: string }) => t.store.getFeature(r.layerId, r.featureId)?.geometry ?? null;
    const net = await traceNetwork([{ layerId: 'a', featureId: ids[0]! }], src, geo, { tolerance: 0.001, zTolerance: 0.01 });
    expect(net.map((r) => (r.layerId === 'a' ? ids.indexOf(r.featureId) : r.layerId)).sort()).toEqual([0, 1, 2, 'p']);

    // Un vértice común a distinta cota no conecta
    t.store.transact('z', (tx) => tx.setGeometry('a', ids[3]!, line(P(7, -5, 20), P(7, 0, 20), P(7, 5, 20))));
    const g1 = t.geom('a', 1);
    t.store.transact('n', (tx) => tx.setGeometry('a', ids[1]!, line(g1.coordinates[0]!, P(7, 0, 10), g1.coordinates[1]!)));
    t.snapper.updateFeatures('a', [ids[1]!].map((id) => ({ id, feature: t.store.getFeature('a', id) })));
    const again = await traceNetwork([{ layerId: 'a', featureId: ids[0]! }], src, geo, { tolerance: 0.001, zTolerance: 0.01 });
    expect(again.some((r) => r.featureId === ids[3])).toBe(false);
  });
});

describe('validación: solapes y huecos entre polígonos', () => {
  const prules = (v: Validator) => v.list().filter((i) => i.rule.startsWith('polygon-')).map((i) => i.rule);
  const rect = (x0: number, y0: number, x1: number, y1: number, z?: number): Polygon => ({ type: 'Polygon', coordinates: [[P(x0, y0, z), P(x1, y0, z), P(x1, y1, z), P(x0, y1, z), P(x0, y0, z)]] });

  it('un solape se marca una vez, en el polígono más pequeño, con su zona', async () => {
    const t = setup([{ id: 'a', features: [rect(0, 0, 10, 10), rect(9.5, 0, 20, 10)] }]);
    await t.run();
    const issues = t.v.list().filter((i) => i.rule === 'polygon-overlap');
    expect(issues.map((i) => t.ids('a').indexOf(i.featureId))).toEqual([0]);
    expect(issues[0]!.message).toContain('5 m²');
    expect(issues[0]!.area?.type).toBe('Polygon');
    expect(xy(issues[0]!.location!)).toEqual([9.75, 5]);
  });

  it('una rendija abierta más estrecha que el ancho máximo es un hueco; una calle más ancha, no', async () => {
    const t = setup([{ id: 'a', features: [rect(0, 0, 10, 10), rect(10.3, 0, 20, 10)] }]);
    await t.run();
    const issues = t.v.list();
    expect(issues.map((i) => i.rule)).toEqual(['polygon-gap']);
    expect(issues[0]!.message).toContain('0,3 m');
    const calle = setup([{ id: 'a', features: [rect(0, 0, 10, 10), rect(12, 0, 20, 10)] }]);
    await calle.run();
    expect(prules(calle.v)).toEqual([]);
  });

  it('al solapar dos polígonos, las esquinas donde se cruzan sus bordes no son huecos', async () => {
    // Cuadrados algo girados que se pisan: bordes que se cruzan casi en ángulo recto y casi paralelos a 0,2 m
    const sq = (x: number, y: number, a: number): Polygon => {
      const c = Math.cos(a), sn = Math.sin(a);
      const pts = [[0, 0], [100, 0], [100, 100], [0, 100], [0, 0]].map(([u, v]) => P(x + u! * c - v! * sn, y + u! * sn + v! * c));
      return { type: 'Polygon', coordinates: [pts] };
    };
    for (const [dx, dy] of [[90, 0.2], [80, 10], [85, -20], [70, 30]]) {
      const t = setup([{ id: 'a', features: [sq(0, 0, 0.008), sq(dx!, dy!, 0.008)] }]);
      await t.run();
      expect(prules(t.v)).toEqual(['polygon-overlap']);
    }
  });

  it('un escalón más bajo que el ancho de hueco no es un hueco', async () => {
    const t = setup([{ id: 'a', features: [rect(0, 0, 10, 10), rect(9, 0, 20, 10.4)] }]);
    await t.run();
    expect(prules(t.v)).toEqual(['polygon-overlap']);
  });

  it('dos polígonos iguales son una entidad duplicada, no un solape', async () => {
    const t = setup([{ id: 'a', features: [rect(0, 0, 10, 10), rect(0, 0, 10, 10)] }]);
    await t.run();
    expect(prules(t.v)).toEqual([]);
  });

  it('con vértices en T (una esquina sobre el borde de otro) el solape y el hueco se siguen detectando', async () => {
    const t = setup([{ id: 'a', features: [rect(0, 0, 10, 10), rect(9, 0, 20, 5), rect(10.3, 5, 20, 10)] }]);
    await t.run();
    expect(prules(t.v).sort()).toEqual(['polygon-gap', 'polygon-overlap']);
  });

  it('polígonos que comparten borde (también en escalón) no tienen solape ni hueco', async () => {
    const t = setup([{ id: 'a', features: [rect(0, 0, 10, 10), rect(10, 0, 20, 5), rect(0, 10, 10, 20)] }]);
    await t.run();
    expect(prules(t.v)).toEqual([]);
  });

  it('un hueco cerrado entre varios polígonos; el patio de un solo polígono, no', async () => {
    // Cuatro rectángulos alrededor de un vacío de 0,5 × 0,5 m
    const t = setup([{ id: 'a', features: [rect(0, 0, 10, 4.75), rect(0, 5.25, 10, 10), rect(0, 4.75, 4.75, 5.25), rect(5.25, 4.75, 10, 5.25)] }]);
    await t.run();
    expect(prules(t.v)).toEqual(['polygon-gap']);
    const patio: Polygon = { type: 'Polygon', coordinates: [rect(0, 0, 10, 10).coordinates[0]!, rect(4.8, 4.8, 5.2, 5.2).coordinates[0]!.slice().reverse()] };
    const p = setup([{ id: 'a', features: [patio, rect(10, 0, 20, 10)] }]);
    await p.run();
    expect(prules(p.v)).toEqual([]);
  });

  it('capas que no forman nodo no se comparan; con la regla, sí', async () => {
    const layers = [
      { id: 'parcelas', features: [rect(0, 0, 10, 10)] },
      { id: 'edificios', features: [rect(2, 2, 6, 6)] },
    ];
    const t = setup(layers);
    await t.run();
    expect(prules(t.v)).toEqual([]);
    const u = setup(layers, { parcelas: ['self', 'edificios'] });
    await u.run();
    expect(prules(u.v)).toEqual(['polygon-overlap']);
  });

  /** Aplica la opción `choice` de una incidencia de solape o hueco, como el editor. */
  const choose = (t: ReturnType<typeof setup>, id: string, choice: number) => {
    const work = new Map<string, Geometry>();
    const k = (l: string, f: string) => l + '|' + f;
    const ws = {
      get: (l: string, f: string) => {
        if (!work.has(k(l, f))) work.set(k(l, f), structuredClone(t.store.getFeature(l, f)!.geometry!));
        return work.get(k(l, f))!;
      },
      set: (l: string, f: string, g: Geometry) => void work.set(k(l, f), g),
    };
    const ok = applyPolygonChoice(ws, t.v.topologyFix(id) as PolygonFix, choice, 0.001);
    t.store.transact('elegir', (tx) => {
      for (const [key, g] of work) {
        const [l, f] = key.split('|') as [string, string];
        tx.setGeometry(l, f, g);
      }
    });
    for (const l of new Set([...work.keys()].map((key) => key.split('|')[0]!))) {
      const fids = [...work.keys()].filter((key) => key.startsWith(l + '|')).map((key) => key.split('|')[1]!);
      t.snapper.updateFeatures(l, fids.map((id) => ({ id, feature: t.store.getFeature(l, id) })));
      t.v.update(t.store, l, fids);
    }
    return ok;
  };
  const corners = (g: Polygon) => g.coordinates[0]!.map(xy).map((p) => p.join(','));

  it('solape: el polígono elegido se queda la zona y el otro la pierde', async () => {
    const t = setup([{ id: 'a', features: [rect(0, 0, 10, 10), rect(9.5, 0, 20, 10)] }]);
    await t.run();
    const issue = t.v.list().find((i) => i.rule === 'polygon-overlap')!;
    const fix = t.v.topologyFix(issue.id) as PolygonFix;
    expect(fix.candidates.map((c) => t.ids('a').indexOf(c.featureId))).toEqual([0, 1]);
    expect(choose(t, issue.id, 1)).toBe(true); // se lo queda el grande: el pequeño acaba en x = 9,5
    expect(Math.max(...t.ring('a', 0).map((p) => xy(p)[0]!))).toBe(9.5);
    expect(prules(t.v)).toEqual([]);
  });

  it('hueco: se añade al vecino elegido, que toma los vértices (y la cota) del otro', async () => {
    const t = setup([{ id: 'a', hasZ: true, features: [rect(0, 0, 10, 10, 3), rect(10.3, 0, 20, 10, 5)] }]);
    await t.run();
    const issue = t.v.list().find((i) => i.rule === 'polygon-gap')!;
    const fix = t.v.topologyFix(issue.id) as PolygonFix;
    const a = fix.candidates.findIndex((c) => c.featureId === t.ids('a')[0]);
    expect(choose(t, issue.id, a)).toBe(true);
    const ring = t.ring('a', 0);
    expect(Math.max(...ring.map((p) => xy(p)[0]!))).toBe(10.3);
    expect(ring.filter((p) => xy(p)[0] === 10.3).map((p) => p[2])).toEqual(expect.arrayContaining([5]));
    expect(ring.filter((p) => xy(p)[0] === 0).every((p) => p[2] === 3)).toBe(true);
    expect(prules(t.v)).toEqual([]);
    expect(corners({ type: 'Polygon', coordinates: [ring] }).length).toBeGreaterThanOrEqual(5);
  });

  it('no se arreglan solos', async () => {
    const t = setup([{ id: 'a', features: [rect(0, 0, 10, 10), rect(9.5, 0, 20, 10)] }]);
    await t.run();
    expect(t.fix(t.v.list().filter((i) => i.rule === 'polygon-overlap').map((i) => i.id))).toEqual([false]);
  });
});
