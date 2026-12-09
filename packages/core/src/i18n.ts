import { Emitter } from './util/emitter.js';

/**
 * Traducción de los textos visibles, sin dependencias.
 *
 * - Los textos se buscan por clave en diccionarios por idioma (`registerMessages`); cada paquete
 *   registra los suyos al cargarse.
 * - Parámetros con `{nombre}`; los números se formatean según el idioma activo.
 * - Plurales con `Intl.PluralRules`: la entrada es un objeto con las formas del idioma
 *   (`one`, `few`, `many`, `other`…) y se elige con el parámetro `count`.
 * - El idioma es global (`setLocale`) y su cambio se anuncia con el evento `locale-changed`.
 * - Si falta un texto en el idioma activo se usa el inglés y, si tampoco está, el español.
 */

/** Texto simple o formas de plural (al menos `other`). */
export type Message = string | ({ other: string } & Partial<Record<Intl.LDMLPluralRule, string>>);
export type Messages = Record<string, Message>;
export type MessageParams = Record<string, string | number | null | undefined>;

/** Idiomas con traducción completa incluida. */
export const SUPPORTED_LOCALES = ['es', 'en'] as const;
export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];

/** Nombre de cada idioma en su propio idioma (para selectores). */
export const LOCALE_NAMES: Record<string, string> = { es: 'Español', en: 'English' };

const FALLBACKS = ['en', 'es'];

const dictionaries = new Map<string, Messages>();
let current = 'es';
const plurals = new Map<string, Intl.PluralRules>();
const numbers = new Map<string, Intl.NumberFormat>();

export const i18nEvents = new Emitter<{ 'locale-changed': { locale: string } }>();

/** Añade (o sustituye) textos de un idioma. */
export function registerMessages(locale: string, messages: Messages): void {
  const lang = baseLocale(locale);
  dictionaries.set(lang, { ...dictionaries.get(lang), ...messages });
}

/** Idioma activo (código base: `es`, `en`…). */
export function getLocale(): string {
  return current;
}

/** Cambia el idioma activo. Acepta códigos regionales (`en-GB` → `en`). */
export function setLocale(locale: string): void {
  const lang = baseLocale(locale);
  if (lang === current) return;
  current = lang;
  i18nEvents.emit('locale-changed', { locale: lang });
}

/** Primer idioma de la lista (por defecto, los del navegador) que tiene traducción; si ninguno, inglés. */
export function detectLocale(preferred: readonly string[] = typeof navigator === 'undefined' ? [] : navigator.languages ?? [navigator.language]): string {
  for (const l of preferred) {
    const lang = baseLocale(l);
    if (dictionaries.has(lang) || (SUPPORTED_LOCALES as readonly string[]).includes(lang)) return lang;
  }
  return 'en';
}

/** Texto traducido de una clave, con sus parámetros. Si no existe en ningún idioma devuelve la clave. */
export function t(key: string, params?: MessageParams): string {
  const msg = lookup(key);
  if (msg === undefined) return key;
  const text = typeof msg === 'string' ? msg : pluralForm(msg, params?.['count']);
  return params ? interpolate(text, params) : text;
}

/** ¿Existe la clave en algún idioma? */
export function hasMessage(key: string): boolean {
  return lookup(key) !== undefined;
}

/** Número con el formato del idioma activo. */
export function formatNumber(value: number, options?: Intl.NumberFormatOptions): string {
  if (!options) {
    let f = numbers.get(current);
    if (!f) numbers.set(current, (f = new Intl.NumberFormat(current, { maximumFractionDigits: 3 })));
    return f.format(value);
  }
  return new Intl.NumberFormat(current, options).format(value);
}

/** Compara textos según el idioma activo (para ordenar listas). */
export function compareText(a: string, b: string): number {
  return a.localeCompare(b, current);
}

function lookup(key: string): Message | undefined {
  for (const lang of [current, ...FALLBACKS]) {
    const msg = dictionaries.get(lang)?.[key];
    if (msg !== undefined) return msg;
  }
  return undefined;
}

function pluralForm(msg: Exclude<Message, string>, count: unknown): string {
  if (typeof count !== 'number') return msg.other;
  if (count === 0 && msg.zero !== undefined) return msg.zero;
  let rules = plurals.get(current);
  if (!rules) plurals.set(current, (rules = new Intl.PluralRules(current)));
  return msg[rules.select(count)] ?? msg.other;
}

function interpolate(text: string, params: MessageParams): string {
  return text.replace(/\{(\w+)\}/g, (all, name: string) => {
    const v = params[name];
    if (v === undefined || v === null) return name in params ? '' : all;
    return typeof v === 'number' ? formatNumber(v) : v;
  });
}

function baseLocale(locale: string): string {
  return locale.trim().toLowerCase().split(/[-_]/)[0] || 'es';
}
