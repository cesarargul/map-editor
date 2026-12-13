import { FeatureStore } from '../src/store/store.js';

const src = { format: 'geojson' as const, crs: 'EPSG:4326', hasZ: false };

/** Capas a..e de abajo arriba. */
function setup(n = 5) {
  const store = new FeatureStore();
  const ids = 'abcde'.slice(0, n).split('').map((name) => store.addLayer({ id: name, name, source: src, features: [] }).id);
  return { store, ids };
}

const order = (store: FeatureStore) => store.getLayers().map((l) => l.id).join('');

describe('grupos de capas', () => {
  it('junta las capas del grupo donde estaba la más baja', () => {
    const { store } = setup();
    const g = store.addGroup('G', ['b', 'd'])!;
    expect(order(store)).toBe('abdce');
    expect(store.groupLayers(g.id)).toEqual(['b', 'd']);
    expect(store.getLayer('d')!.group).toBe(g.id);
  });

  it('las flechas mueven la capa dentro del grupo y el grupo entero como bloque', () => {
    const { store } = setup();
    const g = store.addGroup('G', ['b', 'c'])!;
    expect(store.moveLayer('c', 1)).toBe(false); // ya es la de arriba del grupo
    expect(store.moveLayer('b', 1)).toBe(true);
    expect(order(store)).toBe('acbde');
    expect(store.moveGroup(g.id, 1)).toBe(true);
    expect(order(store)).toBe('adcbe');
    expect(store.moveLayer('e', -1)).toBe(true);
    expect(order(store)).toBe('adecb');
    expect(store.moveLayer('e', 1)).toBe(true); // salta el grupo entero
    expect(order(store)).toBe('adcbe');
  });

  it('una capa suelta salta un grupo entero', () => {
    const { store } = setup();
    store.addGroup('G', ['b', 'c']);
    store.moveLayer('a', 1);
    expect(order(store)).toBe('bcade');
  });

  it('mover a grupo y sacar de él', () => {
    const { store } = setup();
    const g = store.addGroup('G', ['a', 'b'])!;
    store.setLayerGroup('e', g.id);
    expect(order(store)).toBe('abecd');
    store.setLayerGroup('a', null);
    expect(order(store)).toBe('beacd');
    store.setLayerGroup('b', null);
    store.setLayerGroup('e', null);
    expect(store.getGroups()).toEqual([]); // vacío: desaparece
  });

  it('desagrupar deja las capas en su sitio; borrar la última capa borra el grupo', () => {
    const { store } = setup();
    const g = store.addGroup('G', ['b', 'c'])!;
    store.ungroup(g.id);
    expect(order(store)).toBe('abcde');
    expect(store.getLayer('b')!.group).toBeUndefined();
    const h = store.addGroup('H', ['d'])!;
    store.removeLayer('d');
    expect(store.getGroup(h.id)).toBeNull();
  });

  it('reordenar a mano mantiene los grupos juntos y getGroups sigue el orden del panel', () => {
    const { store } = setup();
    const g = store.addGroup('G', ['a', 'b'])!;
    const h = store.addGroup('H', ['d', 'e'])!;
    store.reorderLayers(['a', 'c', 'd', 'b', 'e']);
    expect(order(store)).toBe('abcde');
    expect(store.getGroups().map((x) => x.id)).toEqual([h.id, g.id]);
  });

  it('una capa nueva con grupo entra en su bloque', () => {
    const { store } = setup(3);
    const g = store.addGroup('G', ['a'])!;
    store.addLayer({ id: 'z', name: 'z', source: src, features: [], group: g.id });
    expect(order(store)).toBe('azbc');
  });
});
