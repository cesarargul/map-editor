import { compareText, detectLocale, formatNumber, getLocale, i18nEvents, registerMessages, setLocale, t } from '../src/i18n.js';
import type { Message } from '../src/i18n.js';

// Diccionarios de la interfaz (están en el paquete del Web Component; fuera del rootDir de tsc)
const ui = (lang: string): Promise<Record<string, Message>> => import(new URL(`../../web-component/src/i18n/${lang}.ts`, import.meta.url).href).then((m) => m[lang]);

registerMessages('es', {
  'test.hello': 'Hola, {name}',
  'test.layers': { one: '1 capa', other: '{count} capas' },
  'test.only.es': 'Solo en español',
});
registerMessages('en', {
  'test.hello': 'Hello, {name}',
  'test.layers': { one: '1 layer', other: '{count} layers' },
});

describe('i18n', () => {
  afterEach(() => setLocale('es'));

  it('traduce con parámetros y plurales según el idioma', () => {
    setLocale('es');
    expect(t('test.hello', { name: 'Ana' })).toBe('Hola, Ana');
    expect(t('test.layers', { count: 1 })).toBe('1 capa');
    expect(t('test.layers', { count: 1500 })).toBe('1500 capas');
    setLocale('en-GB');
    expect(getLocale()).toBe('en');
    expect(t('test.hello', { name: 'Ann' })).toBe('Hello, Ann');
    expect(t('test.layers', { count: 0 })).toBe('0 layers');
    expect(t('test.layers', { count: 1500 })).toBe('1,500 layers');
  });

  it('usa el idioma de reserva y, si no hay texto, la clave', () => {
    setLocale('en');
    expect(t('test.only.es')).toBe('Solo en español');
    expect(t('test.unknown')).toBe('test.unknown');
    setLocale('fr');
    expect(t('test.hello', { name: 'Zoé' })).toBe('Hello, Zoé');
  });

  it('anuncia el cambio de idioma una sola vez', () => {
    const seen: string[] = [];
    const off = i18nEvents.on('locale-changed', ({ locale }) => seen.push(locale));
    setLocale('en');
    setLocale('en-US');
    setLocale('es');
    off();
    expect(seen).toEqual(['en', 'es']);
  });

  it('elige el primer idioma del navegador con traducción y, si no hay, inglés', () => {
    expect(detectLocale(['fr-FR', 'es-ES', 'en'])).toBe('es');
    expect(detectLocale(['de-DE', 'fr'])).toBe('en');
    expect(detectLocale([])).toBe('en');
  });

  it('formatea números y ordena según el idioma', () => {
    setLocale('es');
    expect(formatNumber(1234.5)).toBe('1234,5');
    expect(formatNumber(12345.5)).toBe('12.345,5');
    setLocale('en');
    expect(formatNumber(12345.5)).toBe('12,345.5');
    expect(['b', 'Á', 'a'].sort(compareText)).toEqual(['a', 'Á', 'b']);
  });
});

const core = (lang: 'es' | 'en'): Promise<Record<string, Message>> => import('../src/messages/index.js').then((m) => m.coreMessages[lang]);

for (const [name, load] of [
  ['de la interfaz', ui],
  ['del núcleo', core],
] as const) {
  describe(`textos ${name}`, async () => {
    const es = await load('es');
    const en = await load('en');
    const forms = (m: Message) => (typeof m === 'string' ? { other: m } : m);
    const params = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((x) => x[1]).sort();

    it('el inglés tiene las mismas claves que el español', () => {
      expect(Object.keys(en).sort()).toEqual(Object.keys(es).sort());
    });

    it('cada traducción usa los mismos parámetros y formas de plural que el original', () => {
      const problems: string[] = [];
      for (const [key, source] of Object.entries(es)) {
        const target = en[key]!;
        const a = forms(source);
        const b = forms(target);
        if (typeof source !== typeof target) problems.push(`${key}: uno es plural y el otro no`);
        const pa = params(a.other);
        const pb = params(b.other);
        if (pa.join() !== pb.join()) problems.push(`${key}: {${pa.join()}} ≠ {${pb.join()}}`);
        if (!b.other.trim()) problems.push(`${key}: vacío`);
      }
      expect(problems).toEqual([]);
    });
  });
}

describe('textos del núcleo: claves e idioma', () => {
  it('no comparten claves con los de la interfaz', async () => {
    const a = Object.keys(await ui('es'));
    const b = new Set(Object.keys(await core('es')));
    expect(a.filter((k) => b.has(k))).toEqual([]);
  });

  it('se traducen al cambiar de idioma', async () => {
    const { tr } = await import('../src/messages/index.js');
    const { formatArea, formatLength } = await import('../src/geom/measure.js');
    const { defaultBasemaps } = await import('../src/map/basemaps.js');
    setLocale('en');
    try {
      expect(tr('core.copy.done', { count: 3 })).toBe('3 features copied.');
      expect(tr('core.copy.done', { count: 1 })).toBe('Feature copied.');
      expect(formatLength(1234.5)).toBe('1.235 km');
      expect(formatArea(12345)).toBe('1.2345 ha (12,345 m²)');
      expect(defaultBasemaps().find((b) => b.id === 'none')!.name).toBe('No basemap');
      const { checkGeometry } = await import('../src/quality/rules.js');
      const { RULE_INFO, DEFAULT_VALIDATION_CONFIG } = await import('../src/quality/types.js');
      const open = { type: 'Polygon' as const, coordinates: [[[0, 0], [0.001, 0], [0.001, 0.001], [0, 0.001]]] };
      expect(checkGeometry(open, { config: DEFAULT_VALIDATION_CONFIG, hasZ: false }).map((i) => i.message)).toContain('The outline is not closed: the last vertex does not match the first.');
      expect(RULE_INFO['unclosed-ring'].label).toBe('Unclosed ring');
      expect(RULE_INFO['unclosed-ring'].fixLabel).toBe('Close the ring');
      setLocale('es');
      expect(RULE_INFO['unclosed-ring'].fixLabel).toBe('Cerrar el anillo');
      expect(formatArea(12345)).toBe('1,2345 ha (12.345 m²)');
      expect(defaultBasemaps().find((b) => b.id === 'none')!.name).toBe('Sin fondo');
    } finally {
      setLocale('es');
    }
  });
});
