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

describe('textos de la interfaz', async () => {
  const es = await ui('es');
  const en = await ui('en');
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
