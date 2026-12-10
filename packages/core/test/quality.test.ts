import type { Geometry, Position } from 'geojson';
import { FeatureStore } from '../src/store/store.js';
import { memorySource } from '../src/io/index.js';
import { applyFix, checkGeometry } from '../src/quality/rules.js';
import { issuesToCsv, issuesToGeoJson } from '../src/quality/report.js';
import { DEFAULT_VALIDATION_CONFIG, normalizeValidationConfig, type RuleId, type ValidationConfig } from '../src/quality/types.js';
import { sameGeometry, Validator } from '../src/quality/validator.js';

const cfg = (c: Partial<ValidationConfig> = {}) => normalizeValidationConfig({ ...DEFAULT_VALIDATION_CONFIG, ...c });
const check = (g: Geometry | null, hasZ = false, c: Partial<ValidationConfig> = {}) => checkGeometry(g, { config: cfg(c), hasZ });
const rules = (g: Geometry | null, hasZ = false, c: Partial<ValidationConfig> = {}) => check(g, hasZ, c).map((i) => i.rule);

/** 1e-5° ≈ 1,1 m. Cuadrado antihorario de lado `s` grados con esquina en (x, y). */
const sq = (x: number, y: number, s: number): Position[] => [[x, y], [x + s, y], [x + s, y + s], [x, y + s], [x, y]];
const poly = (...rings: Position[][]): Geometry => ({ type: 'Polygon', coordinates: rings });
const line = (...c: Position[]): Geometry => ({ type: 'LineString', coordinates: c });
const rev = (r: Position[]) => r.slice().reverse();

describe('validación: geometrías correctas', () => {
  it('no da incidencias en puntos, líneas y polígonos con hueco correctos', () => {
    expect(rules({ type: 'Point', coordinates: [1, 1] })).toEqual([]);
    expect(rules(line([0, 0], [0.001, 0], [0.001, 0.001]))).toEqual([]);
    expect(rules(poly(sq(0, 0, 0.01), rev(sq(0.002, 0.002, 0.002))))).toEqual([]);
    expect(rules({ type: 'MultiPolygon', coordinates: [[sq(0, 0, 0.01)], [sq(0.02, 0, 0.01)]] })).toEqual([]);
  });

  it('un hueco que toca el exterior en un punto es válido', () => {
    const hole = rev([[0, 0], [0.004, 0.002], [0.002, 0.004], [0, 0]]);
    expect(rules(poly(sq(0, 0, 0.01), hole))).toEqual([]);
  });
});

describe('validación: errores', () => {
  it('geometría vacía y coordenadas no válidas', () => {
    expect(rules(null)).toEqual(['empty-geometry']);
    expect(rules(line())).toEqual(['empty-geometry']);
    expect(rules(line([0, 0], [NaN, 1]))).toEqual(['invalid-coordinates']);
    expect(rules({ type: 'Point', coordinates: [200, 0] })).toEqual(['invalid-coordinates']);
  });

  it('pocos vértices', () => {
    expect(rules(line([0, 0], [0, 0]))).toEqual(['duplicate-vertex', 'too-few-vertices']);
    expect(rules(poly([[0, 0], [0.001, 0], [0, 0]]))).toContain('too-few-vertices');
  });

  it('anillo sin cerrar en planta o en cota', () => {
    const open = sq(0, 0, 0.01).slice(0, -1);
    expect(rules(poly(open))).toEqual(['unclosed-ring']);
    const z = sq(0, 0, 0.01).map((c) => [...c, 5]);
    z[z.length - 1] = [0, 0, 7];
    expect(rules(poly(z), true)).toEqual(['unclosed-ring']);
    // diferencia de cota dentro de la tolerancia Z: correcto
    z[z.length - 1] = [0, 0, 5.0005];
    expect(rules(poly(z), true)).toEqual([]);
  });

  it('anillo en forma de pajarita: marca el cruce', () => {
    const bow = [[0, 0], [0.01, 0.01], [0.01, 0], [0, 0.01], [0, 0]];
    const issues = check(poly(bow));
    expect(issues.map((i) => i.rule)).toContain('ring-self-intersection');
    const hit = issues.find((i) => i.rule === 'ring-self-intersection')!;
    expect(hit.location![0]).toBeCloseTo(0.005, 6);
    expect(hit.location![1]).toBeCloseTo(0.005, 6);
    expect(hit.fixable).toBe(false);
  });

  it('hueco que cruza el exterior, hueco fuera, hueco dentro de otro y partes superpuestas', () => {
    expect(rules(poly(sq(0, 0, 0.01), rev(sq(0.008, 0.002, 0.005))))).toContain('rings-cross');
    expect(rules(poly(sq(0, 0, 0.01), rev(sq(0.02, 0.02, 0.002))))).toEqual(['hole-outside']);
    expect(rules(poly(sq(0, 0, 0.01), rev(sq(0.001, 0.001, 0.006)), rev(sq(0.002, 0.002, 0.001))))).toEqual(['hole-outside']);
    expect(rules({ type: 'MultiPolygon', coordinates: [[sq(0, 0, 0.01)], [sq(0.002, 0.002, 0.002)]] })).toEqual(['parts-overlap']);
    // una isla dentro del hueco de otra parte es válida
    expect(rules({ type: 'MultiPolygon', coordinates: [[sq(0, 0, 0.01), rev(sq(0.002, 0.002, 0.006))], [sq(0.004, 0.004, 0.001)]] })).toEqual([]);
  });
});

describe('validación: avisos', () => {
  it('orientación de anillos según RFC 7946', () => {
    expect(rules(poly(rev(sq(0, 0, 0.01))))).toEqual(['ring-orientation']);
    const issues = check(poly(sq(0, 0, 0.01), sq(0.002, 0.002, 0.002)));
    expect(issues.map((i) => [i.rule, i.part])).toEqual([['ring-orientation', [1]]]);
  });

  it('vértices repetidos según la tolerancia XY; con distinta Z, superpuestos', () => {
    // 1e-8° ≈ 1 mm: dentro de la tolerancia por defecto (1 mm)
    expect(rules(line([0, 0], [0.001, 0], [0.001 + 5e-9, 0], [0.002, 0]))).toEqual(['duplicate-vertex']);
    expect(rules(line([0, 0], [0.001, 0], [0.001 + 5e-9, 0], [0.002, 0]), false, { xyTolerance: 0.0001 })).toEqual([]);
    const z = check(line([0, 0, 1], [0.001, 0, 1], [0.001, 0, 3], [0.002, 0, 3]), true);
    expect(z.map((i) => [i.rule, i.path])).toEqual([['stacked-vertex', [2]]]);
    // con tolerancia Z amplia ya es un vértice repetido
    expect(rules(line([0, 0, 1], [0.001, 0, 1], [0.001, 0, 3], [0.002, 0, 3]), true, { zTolerance: 5 })).toEqual(['duplicate-vertex']);
  });

  it('el vértice de cierre repetido (sin cerrar exactamente) no cuenta dos veces', () => {
    const r = sq(0, 0, 0.01);
    r[r.length - 1] = [5e-9, 0];
    expect(rules(poly(r))).toEqual(['unclosed-ring']);
  });

  it('picos, autocruces de líneas, minúsculos y Z incompleta', () => {
    expect(rules(line([0, 0], [0.002, 0], [0, 0.00001]))).toEqual(['spike']);
    expect(rules(line([0, 0], [0.01, 0.01], [0.01, 0], [0, 0.01]))).toEqual(['line-self-intersection']);
    // una línea cerrada (anillo) no se cruza consigo misma en el cierre
    expect(rules(line(...sq(0, 0, 0.01)))).toEqual([]);
    expect(rules(line([0, 0], [0.00000005, 0]))).toEqual(['tiny-geometry']);
    expect(rules(poly(sq(0, 0, 0.0000005)))).toEqual(['tiny-geometry']);
    expect(rules(line([0, 0, 1], [0.001, 0]), true)).toEqual(['missing-z']);
  });

  it('se pueden desactivar reglas', () => {
    expect(rules(poly(rev(sq(0, 0, 0.01))), false, { rules: { 'ring-orientation': false } })).toEqual([]);
  });
});

describe('arreglos automáticos', () => {
  const ctx = { config: cfg(), defaultZ: 0 };
  const fixAll = (g: Geometry, rule: RuleId, hasZ = false) => {
    let cur: Geometry | null | undefined = g;
    for (const i of check(g, hasZ).filter((i) => i.rule === rule)) cur = applyFix(cur as Geometry, i, ctx);
    return cur;
  };

  it('cierra, invierte, quita repetidos y picos, completa Z y quita partes', () => {
    expect(rules(fixAll(poly(sq(0, 0, 0.01).slice(0, -1)), 'unclosed-ring') as Geometry)).toEqual([]);
    expect(rules(fixAll(poly(rev(sq(0, 0, 0.01))), 'ring-orientation') as Geometry)).toEqual([]);
    expect(fixAll(line([0, 0], [0.001, 0], [0.001, 0], [0.002, 0]), 'duplicate-vertex')).toEqual(line([0, 0], [0.001, 0], [0.002, 0]));
    expect(fixAll(line([0, 0], [0.002, 0], [0, 0.00001]), 'spike')).toEqual(line([0, 0], [0, 0.00001]));
    expect(applyFix(line([0, 0], [0.001, 0]), { rule: 'spike', path: [1] }, ctx)).toBeUndefined(); // dejaría la línea con un vértice
    expect(rules(fixAll(line([0, 0], [0.001, 0], [0.002, 0], [0.001, 0.00001], [0.001, 0.001]), 'spike') as Geometry)).toEqual([]);
    expect(fixAll(line([0, 0, 1], [0.001, 0]), 'missing-z', true)).toEqual(line([0, 0, 1], [0.001, 0, 1]));
    const tinyHole = poly(sq(0, 0, 0.01), rev(sq(0.002, 0.002, 0.0000005)));
    expect(fixAll(tinyHole, 'tiny-geometry')).toEqual(poly(sq(0, 0, 0.01)));
    expect(fixAll(line([0, 0], [0.00000005, 0]), 'tiny-geometry')).toBeNull();
  });
});

describe('salto de cota', () => {
  const ctx = { config: cfg(), defaultZ: 0 };
  const zLine = (...z: number[]) => line(...z.map((v, i) => [i * 0.001, 0, v]));
  const zSquare = (...z: number[]): Geometry => poly(sq(0, 0, 0.001).map((c, i) => [...c, z[i % 4]!]));

  it('marca el vértice por encima o por debajo de sus dos vecinos', () => {
    const up = check(zLine(100, 100, 130, 101, 101), true);
    expect(up.map((i) => i.rule)).toEqual(['z-jump']);
    expect(up[0]).toMatchObject({ path: [2], fixable: true });
    expect(up[0]!.message).toContain('29 m');
    expect(up[0]!.message).toContain('por encima');
    expect(check(zLine(100, 100, 60, 101), true)[0]!.message).toContain('por debajo');
    // anillo: también el primer vértice, comparado con el último
    expect(check(zSquare(50, 10, 10, 10), true)).toMatchObject([{ rule: 'z-jump', path: [0, 0] }]);
  });

  it('no marca pendientes, escalones, saltos pequeños ni extremos de línea', () => {
    expect(rules(zLine(0, 20, 40, 60), true)).toEqual([]); // pendiente constante
    expect(rules(zLine(10, 10, 40, 40), true)).toEqual([]); // escalón
    expect(rules(zLine(100, 108, 100), true)).toEqual([]); // por debajo del umbral (10 m)
    expect(rules(zLine(100, 108, 100), true, { zJump: 5 })).toEqual(['z-jump']);
    expect(rules(zLine(500, 0, 0, 500), true)).toEqual([]); // los extremos no tienen dos vecinos
    expect(rules(line([0, 0, 100], [0.001, 0], [0.002, 0, 100]), false)).toEqual([]); // vértice sin Z
    expect(rules(zLine(100, 100, 130, 101), true, { rules: { 'z-jump': false } })).toEqual([]);
  });

  it('el arreglo interpola la cota entre los vecinos', () => {
    const g = line([0, 0, 100], [0.001, 0, 160], [0.003, 0, 103]);
    const [issue] = check(g, true);
    expect(applyFix(g, issue!, ctx)).toEqual(line([0, 0, 100], [0.001, 0, 101], [0.003, 0, 103]));
    // en el primer vértice de un anillo se corrige también el de cierre
    const sqz = zSquare(50, 10, 20, 10);
    const fixed = applyFix(sqz, check(sqz, true)[0]!, ctx) as Geometry;
    expect((fixed as { coordinates: Position[][] }).coordinates[0]!.map((c) => c[2])).toEqual([10, 10, 20, 10, 10]);
    expect(rules(fixed, true)).toEqual([]);
    // un vecino repetido en planta no cuenta: se usa el siguiente
    const dup = line([0, 0, 100], [0.001, 0, 160], [0.001, 0, 160], [0.002, 0, 102]);
    expect((applyFix(dup, { rule: 'z-jump', path: [1] }, ctx) as { coordinates: Position[] }).coordinates[1]).toEqual([0.001, 0, 101]);
    // en un extremo no se puede
    expect(applyFix(zLine(500, 0, 0), { rule: 'z-jump', path: [0] }, ctx)).toBeUndefined();
  });
});

describe('Validator', () => {
  const setup = () => {
    const store = new FeatureStore();
    const layer = store.addLayer({
      name: 'Prueba',
      source: memorySource(false),
      features: [
        { geometry: line([0, 0], [0.001, 0], [0.001, 0], [0.002, 0]), id: 1 },
        { geometry: line([1, 1], [1.001, 1]), id: 2 },
        { geometry: line([1, 1], [1.001, 1 + 1e-9]), id: 3 },
        { geometry: poly(rev(sq(0, 0, 0.01))), id: 4 },
      ],
    });
    const v = new Validator(cfg());
    const ids = store.getFeatures(layer.id).map((f) => f.id);
    return { store, layer, v, ids };
  };

  it('valida la capa, detecta duplicadas y resume', async () => {
    const { store, layer, v, ids } = setup();
    await v.run(store, [{ layerId: layer.id }]);
    const list = v.list();
    expect(list.map((i) => [i.rule, ids.indexOf(i.featureId)])).toEqual([
      ['ring-orientation', 3],
      ['duplicate-vertex', 0],
      ['duplicate-feature', 2],
    ]);
    expect(v.summary()).toMatchObject({ ran: true, errors: 0, warnings: 3, fixable: 3 });
  });

  it('se mantiene al día al editar y al borrar', async () => {
    const { store, layer, v, ids } = setup();
    await v.run(store, [{ layerId: layer.id }]);
    store.transact('x', (tx) => tx.setGeometry(layer.id, ids[0]!, line([0, 0], [0.002, 0])));
    v.update(store, layer.id, [ids[0]!]);
    expect(v.list().map((i) => i.rule)).toEqual(['ring-orientation', 'duplicate-feature']);
    store.transact('x', (tx) => tx.delete(layer.id, ids[1]!));
    v.update(store, layer.id, [ids[1]!]);
    expect(v.list().map((i) => i.rule)).toEqual(['ring-orientation']);
  });

  it('ignorar y aplicar arreglos por id', async () => {
    const { store, layer, v, ids } = setup();
    await v.run(store, [{ layerId: layer.id }]);
    const orient = v.list().find((i) => i.rule === 'ring-orientation')!;
    v.ignored.add(orient.id);
    expect(v.summary()).toMatchObject({ warnings: 2, ignored: 1 });
    expect(v.get(orient.id)?.ignored).toBe(true);
    const f = store.getFeature(layer.id, ids[0]!)!;
    const fixed = v.fixedGeometry(layer, f, new Set(v.featureIssues(layer.id, ids[0]!).map((i) => i.id)));
    expect(fixed).toEqual(line([0, 0], [0.001, 0], [0.002, 0]));
  });

  it('con alcance de selección solo valida esas entidades', async () => {
    const { store, layer, v, ids } = setup();
    await v.run(store, [{ layerId: layer.id, featureIds: [ids[2]!] }]);
    expect(v.list().map((i) => i.rule)).toEqual(['duplicate-feature']);
  });

  it('sameGeometry respeta las tolerancias XY y Z', () => {
    const c = cfg();
    expect(sameGeometry(line([0, 0, 1], [1, 1, 1]), line([0, 0, 1.0005], [1, 1, 1]), c)).toBe(true);
    expect(sameGeometry(line([0, 0, 1], [1, 1, 1]), line([0, 0, 1.1], [1, 1, 1]), c)).toBe(false);
    expect(sameGeometry(line([0, 0], [1, 1]), line([0, 0.0001], [1, 1]), c)).toBe(false);
  });

  it('informes CSV y GeoJSON', async () => {
    const { store, layer, v } = setup();
    await v.run(store, [{ layerId: layer.id }]);
    const rows = v.list().map((issue) => ({ issue, layerName: 'Prueba; "1"' }));
    const csv = issuesToCsv(rows);
    expect(csv.split('\r\n')[0]).toBe('﻿capa;entidad;id_origen;nivel;regla;descripcion;parte;vertice;lon;lat;ignorada');
    expect(csv).toContain('"Prueba; ""1"""');
    const gj = issuesToGeoJson(rows);
    expect(gj.features).toHaveLength(3);
    expect(gj.features[0]!.geometry).toMatchObject({ type: 'Point' });
  });
});
