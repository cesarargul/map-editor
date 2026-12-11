import type { ExpressionSpecification } from 'maplibre-gl';
import { getLocale } from '../i18n.js';

/**
 * Etiquetas: plantillas de texto con campos y funciones, tipografías y colocación.
 *
 * El texto se compone con una plantilla: el texto fijo se escribe tal cual y lo que va entre llaves
 * se sustituye por el valor de cada entidad: `{nombre} ({codigo})`, `{MAYUS(calle)}, {numero}`,
 * `{REDONDEAR(diametro, 1)} mm`. Los campos con espacios o símbolos van entre corchetes: `{[mi campo]}`.
 * La plantilla se compila a una expresión de MapLibre (el mapa) y también se puede evaluar en JS
 * (vista previa y pruebas) con el mismo resultado.
 */

/** Dónde va el texto respecto al punto (o al centro del polígono). */
export type LabelPosition = 'auto' | 'free' | 'center' | 'top' | 'bottom' | 'left' | 'right' | 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
export type LabelJustify = 'auto' | 'left' | 'center' | 'right';
/** En las líneas: repetida a lo largo de la línea o una sola vez en su centro. */
export type LabelLinePlacement = 'line' | 'line-center';

/** Etiquetas de una capa. */
export interface LabelStyle {
  /** Plantilla del texto (`{campo}`, funciones, texto fijo y saltos de línea). */
  text: string;
  /** Tipografía (id de `LABEL_FONTS` o de la opción `labelFonts`). */
  font: string;
  bold: boolean;
  italic: boolean;
  /** Tamaño del texto (px). */
  size: number;
  color: string;
  /** Opacidad del texto (0–1). */
  opacity: number;
  /** Color del halo que rodea el texto para que se lea sobre cualquier fondo. */
  haloColor: string;
  /** Grosor del halo (px; 0 = sin halo). */
  haloWidth: number;
  /** Difuminado del halo (px). */
  haloBlur: number;
  /** Puntos y polígonos: dónde va el texto. `auto`: debajo de los puntos y en el centro de los polígonos; `free`: donde quepa. */
  position: LabelPosition;
  /** Separación entre el punto y el texto (em). */
  distance: number;
  /** Desplazamiento adicional (em; `y` positivo hacia abajo). */
  offsetX: number;
  offsetY: number;
  /** Giro del texto (grados). */
  rotate: number;
  /** Alineación de las líneas de un texto de varias líneas. */
  justify: LabelJustify;
  /** Ancho máximo antes de partir el texto en varias líneas (em). */
  maxWidth: number;
  /** Interlineado (em). */
  lineHeight: number;
  /** Espaciado entre letras (em). */
  letterSpacing: number;
  /** Dibujar todas las etiquetas aunque se solapen. */
  allowOverlap: boolean;
  linePlacement: LabelLinePlacement;
  /** Distancia entre repeticiones a lo largo de una línea (px). */
  lineSpacing: number;
  /** Escala más alejada a la que se ven las etiquetas (denominador; sin definir, sin límite). */
  minScale?: number;
  /** Escala más cercana a la que se ven las etiquetas (denominador; sin definir, sin límite). */
  maxScale?: number;
}

export const DEFAULT_LABEL: LabelStyle = {
  text: '',
  font: 'sans',
  bold: false,
  italic: false,
  size: 12,
  color: '#212121',
  opacity: 1,
  haloColor: '#ffffff',
  haloWidth: 1.5,
  haloBlur: 0,
  position: 'auto',
  distance: 0.7,
  offsetX: 0,
  offsetY: 0,
  rotate: 0,
  justify: 'center',
  maxWidth: 10,
  lineHeight: 1.2,
  letterSpacing: 0,
  allowOverlap: false,
  linePlacement: 'line',
  lineSpacing: 300,
};

/** Completa una etiqueta guardada (también las de la primera versión, que solo tenían `field`). */
export function normalizeLabel(label: Partial<LabelStyle> & { field?: string }): LabelStyle {
  const { field, ...rest } = label;
  const text = rest.text ?? (field ? fieldRef(field) : '');
  return { ...DEFAULT_LABEL, ...rest, text };
}

/** Referencia a un campo en una plantilla: `{campo}`, o `{[campo raro]}` si tiene espacios o símbolos. */
export function fieldRef(name: string): string {
  return `{${IDENT.test(name) && !NUMBER.test(name) ? name : `[${name}]`}}`;
}

// --- Tipografías ---------------------------------------------------------------------------------

/**
 * Tipografía de las etiquetas. Sin servidor de glifos, MapLibre dibuja el texto con las fuentes del
 * dispositivo: `families` es la lista de familias CSS, en orden de preferencia. Con servidor de
 * glifos, la primera debe existir en él con los sufijos `Regular`, `Bold`, `Italic` y `Bold Italic`
 * (si no está, el texto se dibuja con las fuentes del dispositivo).
 */
export interface LabelFont {
  id: string;
  /** Nombre en la lista (por defecto, el traducido de las tipografías incluidas o el id). */
  name?: string;
  families: string[];
}

export const LABEL_FONTS: LabelFont[] = [
  { id: 'sans', families: ['Noto Sans', 'Roboto', 'Helvetica Neue', 'Arial', 'sans-serif'] },
  { id: 'serif', families: ['Noto Serif', 'Georgia', 'Times New Roman', 'serif'] },
  { id: 'condensed', families: ['Roboto Condensed', 'Arial Narrow', 'sans-serif-condensed', 'sans-serif'] },
  { id: 'mono', families: ['Roboto Mono', 'Menlo', 'Consolas', 'monospace'] },
];

/**
 * Pila de fuentes (`text-font`) de una tipografía con negrita o cursiva. El primer nombre lleva el
 * grosor y el estilo (`Noto Sans Bold Italic`): es lo que piden los servidores de glifos y de donde
 * MapLibre deduce el grosor y el estilo al dibujar con las fuentes del dispositivo.
 */
export function labelFontStack(font: LabelFont, bold: boolean, italic: boolean): string[] {
  const variant = bold ? (italic ? 'Bold Italic' : 'Bold') : italic ? 'Italic' : 'Regular';
  return [`${font.families[0]} ${variant}`, ...font.families];
}

// --- Plantillas ------------------------------------------------------------------------------------

/** Error de sintaxis de una plantilla: `key` es el mensaje del core (`core.label.*`) y `params`, sus datos. */
export class LabelTemplateError extends Error {
  constructor(
    readonly key: 'core.label.unclosed' | 'core.label.unknownFunction' | 'core.label.args' | 'core.label.unexpected' | 'core.label.number' | 'core.label.empty',
    readonly params: Record<string, string | number> = {},
  ) {
    super(`${key} ${JSON.stringify(params)}`);
  }
}

type Node =
  | { t: 'field'; name: string }
  | { t: 'str'; v: string }
  | { t: 'num'; v: number }
  | { t: 'call'; fn: string; args: Node[] };
type Part = { t: 'text'; v: string } | { t: 'expr'; node: Node };

const IDENT = /^[\p{L}\p{N}_.\-]+$/u;
const NUMBER = /^-?\d+(\.\d+)?$/;
const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();

/** Valor de una entidad durante la evaluación en JS. */
type Value = string | number | boolean | null;

interface FnDef {
  /** Nombre canónico (en español) para los mensajes y la ayuda. */
  name: string;
  min: number;
  max: number;
  /** Argumentos que deben ser números escritos tal cual (posiciones). */
  literal?: number[];
  expr(args: Node[], c: Compiler): ExpressionSpecification;
  eval(args: Node[], e: Evaluator): string;
}

const num = (n: Node | undefined, fallback = 0) => (n?.t === 'num' ? n.v : fallback);

const FUNCTIONS: FnDef[] = [
  {
    name: 'MAYUS',
    min: 1,
    max: 1,
    expr: ([a], c) => ['upcase', c.str(a!)],
    eval: ([a], e) => e.str(a!).toLocaleUpperCase(e.locale),
  },
  {
    name: 'MINUS',
    min: 1,
    max: 1,
    expr: ([a], c) => ['downcase', c.str(a!)],
    eval: ([a], e) => e.str(a!).toLocaleLowerCase(e.locale),
  },
  {
    name: 'REDONDEAR',
    min: 1,
    max: 2,
    literal: [1],
    expr: ([a, d], c) => c.rounded(a!, num(d)),
    eval: ([a, d], e) => e.rounded(a!, num(d)),
  },
  {
    name: 'IZQUIERDA',
    min: 2,
    max: 2,
    literal: [1],
    expr: ([a, n], c) => ['slice', c.str(a!), 0, Math.max(0, num(n))],
    eval: ([a, n], e) => [...e.str(a!)].slice(0, Math.max(0, num(n))).join(''),
  },
  {
    name: 'DERECHA',
    min: 2,
    max: 2,
    literal: [1],
    expr: ([a, n], c) => c.bind(c.str(a!), (v) => ['slice', v, ['max', 0, ['-', ['length', v], Math.max(0, num(n))]]]),
    eval: ([a, n], e) => {
      const chars = [...e.str(a!)];
      return chars.slice(Math.max(0, chars.length - Math.max(0, num(n)))).join('');
    },
  },
  {
    name: 'SI_VACIO',
    min: 2,
    max: 2,
    expr: ([a, b], c) => c.bind(c.str(a!), (v) => ['case', ['==', v, ''], c.str(b!), v]),
    eval: ([a, b], e) => e.str(a!) || e.str(b!),
  },
  {
    name: 'CONCATENAR',
    min: 1,
    max: Infinity,
    expr: (args, c) => ['concat', ...args.map((a) => c.str(a))] as ExpressionSpecification,
    eval: (args, e) => args.map((a) => e.str(a)).join(''),
  },
];

/** Nombres aceptados de cada función (sin distinguir mayúsculas ni tildes). */
const ALIASES: Record<string, string[]> = {
  MAYUS: ['MAYUS', 'MAYUSCULAS', 'UPPER'],
  MINUS: ['MINUS', 'MINUSCULAS', 'LOWER'],
  REDONDEAR: ['REDONDEAR', 'ROUND'],
  IZQUIERDA: ['IZQUIERDA', 'LEFT'],
  DERECHA: ['DERECHA', 'RIGHT'],
  SI_VACIO: ['SI_VACIO', 'SIVACIO', 'IF_EMPTY', 'IFEMPTY', 'COALESCE'],
  CONCATENAR: ['CONCATENAR', 'CONCAT'],
};
const BY_NAME = new Map<string, FnDef>();
for (const f of FUNCTIONS) for (const a of ALIASES[f.name] ?? [f.name]) BY_NAME.set(a, f);

/** Funciones de las plantillas con sus nombres en inglés (para la ayuda). */
export const LABEL_FUNCTIONS: ReadonlyArray<{ name: string; aliases: string[] }> = FUNCTIONS.map((f) => ({ name: f.name, aliases: ALIASES[f.name] ?? [f.name] }));

/** Analiza una plantilla. Lanza `LabelTemplateError` si no es válida. */
function parse(template: string): Part[] {
  const parts: Part[] = [];
  let text = '';
  let i = 0;
  while (i < template.length) {
    const ch = template[i]!;
    if (ch === '{' && template[i + 1] === '{') {
      text += '{';
      i += 2;
    } else if (ch === '}' && template[i + 1] === '}') {
      text += '}';
      i += 2;
    } else if (ch === '{') {
      if (text) parts.push({ t: 'text', v: text });
      text = '';
      const p = new Parser(template, i + 1);
      const node = p.expression();
      p.skip();
      if (template[p.i] !== '}') throw template[p.i] === undefined ? new LabelTemplateError('core.label.unclosed') : new LabelTemplateError('core.label.unexpected', { token: template[p.i]! });
      parts.push({ t: 'expr', node });
      i = p.i + 1;
    } else {
      text += ch;
      i++;
    }
  }
  if (text) parts.push({ t: 'text', v: text });
  return parts;
}

class Parser {
  constructor(
    readonly s: string,
    public i: number,
  ) {}

  skip() {
    while (this.i < this.s.length && /\s/.test(this.s[this.i]!)) this.i++;
  }

  expression(): Node {
    this.skip();
    const ch = this.s[this.i];
    if (ch === undefined) throw new LabelTemplateError('core.label.unclosed');
    if (ch === '}') throw new LabelTemplateError('core.label.empty');
    if (ch === '"' || ch === "'") return { t: 'str', v: this.quoted(ch, ch) };
    if (ch === '[') return { t: 'field', name: this.quoted('[', ']') };
    const m = /^[\p{L}\p{N}_.\-]+/u.exec(this.s.slice(this.i));
    if (!m) throw new LabelTemplateError('core.label.unexpected', { token: ch });
    const word = m[0];
    this.i += word.length;
    this.skip();
    if (this.s[this.i] === '(') {
      this.i++;
      const fn = BY_NAME.get(fold(word));
      if (!fn) throw new LabelTemplateError('core.label.unknownFunction', { name: word });
      const args: Node[] = [];
      this.skip();
      if (this.s[this.i] === ')') this.i++;
      else {
        for (;;) {
          args.push(this.expression());
          this.skip();
          const c = this.s[this.i];
          if (c === ',' || c === ';') this.i++;
          else if (c === ')') {
            this.i++;
            break;
          } else if (c === undefined) throw new LabelTemplateError('core.label.unclosed');
          else throw new LabelTemplateError('core.label.unexpected', { token: c });
        }
      }
      if (args.length < fn.min || args.length > fn.max) throw new LabelTemplateError('core.label.args', { name: fn.name, count: args.length });
      for (const k of fn.literal ?? []) if (args[k] && args[k]!.t !== 'num') throw new LabelTemplateError('core.label.number', { name: fn.name });
      return { t: 'call', fn: fn.name, args };
    }
    return NUMBER.test(word) ? { t: 'num', v: Number(word) } : { t: 'field', name: word };
  }

  /** Texto entre comillas o corchetes (sin escapes: la comilla de cierre no puede aparecer dentro). */
  private quoted(open: string, close: string): string {
    const end = this.s.indexOf(close, this.i + 1);
    if (end < 0) throw new LabelTemplateError('core.label.unclosed');
    const v = this.s.slice(this.i + 1, end);
    this.i = end + 1;
    void open;
    return v;
  }
}

/** Valor inválido de `to-number` (MapLibre no admite NaN en las expresiones). */
const NOT_A_NUMBER = -Number.MAX_VALUE;

class Compiler {
  private vars = 0;
  constructor(readonly locale: string) {}

  /** Liga un valor a una variable para usarlo varias veces sin repetir la expresión. */
  bind(value: ExpressionSpecification | string, body: (v: ExpressionSpecification) => ExpressionSpecification): ExpressionSpecification {
    const name = `v${this.vars++}`;
    return ['let', name, value, body(['var', name])] as ExpressionSpecification;
  }

  /** Valor de un nodo como texto: los números con el formato del idioma. */
  str(n: Node): ExpressionSpecification | string {
    switch (n.t) {
      case 'str':
        return n.v;
      case 'num':
        return new Intl.NumberFormat(this.locale, { maximumFractionDigits: 3 }).format(n.v);
      case 'call':
        return FUNCTIONS.find((f) => f.name === n.fn)!.expr(n.args, this);
      case 'field': {
        const get: ExpressionSpecification = ['get', n.name];
        return ['case', ['==', ['typeof', get], 'number'], ['number-format', get, { locale: this.locale, 'max-fraction-digits': 3 }], ['to-string', ['coalesce', get, '']]] as ExpressionSpecification;
      }
    }
  }

  /** Número redondeado a `digits` decimales; los valores vacíos quedan vacíos y los no numéricos, tal cual. */
  rounded(n: Node, digits: number): ExpressionSpecification {
    const d = Math.max(0, Math.min(10, Math.round(digits)));
    const raw: ExpressionSpecification | string | number = n.t === 'field' ? ['get', n.name] : n.t === 'num' ? n.v : this.str(n);
    return this.bind(['coalesce', raw, ''] as ExpressionSpecification, (v) =>
      this.bind(['to-number', v, NOT_A_NUMBER] as ExpressionSpecification, (x) => [
        'case',
        ['==', ['to-string', v], ''],
        '',
        ['==', x, NOT_A_NUMBER],
        ['to-string', v],
        ['number-format', x, { locale: this.locale, 'min-fraction-digits': d, 'max-fraction-digits': d }],
      ] as ExpressionSpecification),
    );
  }
}

class Evaluator {
  constructor(
    readonly props: Record<string, unknown>,
    readonly locale: string,
  ) {}

  private value(n: Node): Value {
    if (n.t === 'field') {
      const v = this.props[n.name];
      return v === undefined || v === null ? null : typeof v === 'object' ? JSON.stringify(v) : (v as Value);
    }
    if (n.t === 'num' || n.t === 'str') return n.v;
    return this.str(n);
  }

  str(n: Node): string {
    if (n.t === 'call') return FUNCTIONS.find((f) => f.name === n.fn)!.eval(n.args, this);
    const v = this.value(n);
    if (typeof v === 'number') return new Intl.NumberFormat(this.locale, { maximumFractionDigits: 3 }).format(v);
    return v === null ? '' : String(v);
  }

  rounded(n: Node, digits: number): string {
    const d = Math.max(0, Math.min(10, Math.round(digits)));
    const v = this.value(n);
    if (v === null || v === '') return '';
    const x = typeof v === 'number' ? v : typeof v === 'boolean' ? Number(v) : Number(v);
    if (!Number.isFinite(x)) return String(v);
    return new Intl.NumberFormat(this.locale, { minimumFractionDigits: d, maximumFractionDigits: d }).format(x);
  }
}

/** Comprueba una plantilla: `null` si es válida, o el error. */
export function labelTemplateError(template: string): LabelTemplateError | null {
  try {
    parse(template);
    return null;
  } catch (err) {
    if (err instanceof LabelTemplateError) return err;
    throw err;
  }
}

/** Expresión de MapLibre (`text-field`) de una plantilla. Lanza `LabelTemplateError` si no es válida. */
export function labelExpression(template: string, locale = getLocale()): ExpressionSpecification | string {
  const c = new Compiler(locale);
  const parts = parse(template).map((p) => (p.t === 'text' ? p.v : c.str(p.node)));
  if (!parts.length) return '';
  if (parts.length === 1) return typeof parts[0] === 'string' ? parts[0] : (parts[0] as ExpressionSpecification);
  return ['concat', ...parts] as ExpressionSpecification;
}

/** Texto de la etiqueta de una entidad (el mismo que dibuja el mapa). Lanza `LabelTemplateError` si no es válida. */
export function evaluateLabel(template: string, properties: Record<string, unknown>, locale = getLocale()): string {
  const e = new Evaluator(properties, locale);
  return parse(template)
    .map((p) => (p.t === 'text' ? p.v : e.str(p.node)))
    .join('');
}

/** Campos que usa una plantilla válida (los que no existen en la capa se avisan en el editor). */
export function labelFields(template: string): string[] {
  const out = new Set<string>();
  const walk = (n: Node) => {
    if (n.t === 'field') out.add(n.name);
    else if (n.t === 'call') n.args.forEach(walk);
  };
  for (const p of parse(template)) if (p.t === 'expr') walk(p.node);
  return [...out];
}

// --- Capas de MapLibre ---------------------------------------------------------------------------

/** Sentido del desplazamiento de cada posición (x hacia la derecha, y hacia abajo). */
const DIR: Record<Exclude<LabelPosition, 'auto' | 'free'>, [number, number]> = {
  center: [0, 0],
  top: [0, -1],
  bottom: [0, 1],
  left: [-1, 0],
  right: [1, 0],
  'top-left': [-0.71, -0.71],
  'top-right': [0.71, -0.71],
  'bottom-left': [-0.71, 0.71],
  'bottom-right': [0.71, 0.71],
};
/** El ancla de MapLibre es la parte del texto que se pone en el punto: la contraria a la posición. */
const ANCHOR: Record<Exclude<LabelPosition, 'auto' | 'free'>, string> = {
  center: 'center',
  top: 'bottom',
  bottom: 'top',
  left: 'right',
  right: 'left',
  'top-left': 'bottom-right',
  'top-right': 'bottom-left',
  'bottom-left': 'top-right',
  'bottom-right': 'top-left',
};

const POINT: ExpressionSpecification = ['in', ['geometry-type'], ['literal', ['Point', 'MultiPoint']]];
const round = (v: number) => Math.round(v * 1000) / 1000;

/** Propiedades de diseño y pintado de las dos capas de etiquetas (puntos y polígonos; líneas). */
export function labelLayers(input: Partial<LabelStyle> & { field?: string }, fonts: LabelFont[] = LABEL_FONTS, dim = 1, locale = getLocale()) {
  const label = normalizeLabel(input);
  let field: ExpressionSpecification | string = '';
  try {
    field = labelExpression(label.text, locale);
  } catch {
    // Plantilla a medio escribir: sin texto hasta que sea válida
  }
  const font = fonts.find((f) => f.id === label.font) ?? fonts[0] ?? LABEL_FONTS[0]!;
  const common = {
    'text-field': field,
    'text-font': labelFontStack(font, label.bold, label.italic),
    'text-size': label.size,
    'text-letter-spacing': label.letterSpacing,
    'text-line-height': label.lineHeight,
    'text-max-width': label.maxWidth,
    'text-rotate': label.rotate,
    'text-allow-overlap': label.allowOverlap,
    'text-ignore-placement': label.allowOverlap,
    'text-padding': 2,
  };
  const paint = {
    'text-color': label.color,
    'text-opacity': round(label.opacity * dim),
    'text-halo-color': label.haloColor,
    'text-halo-width': label.haloWidth,
    'text-halo-blur': label.haloBlur,
  };
  const dx = label.offsetX;
  const dy = label.offsetY;
  let place: { 'text-anchor'?: unknown; 'text-offset'?: unknown; 'text-variable-anchor'?: string[]; 'text-radial-offset'?: number };
  if (label.position === 'auto') {
    // Puntos: debajo del símbolo; polígonos: en su interior
    place = {
      'text-anchor': ['case', POINT, 'top', 'center'],
      'text-offset': ['case', POINT, ['literal', [round(dx), round(label.distance + dy)]], ['literal', [round(dx), round(dy)]]],
      'text-variable-anchor': undefined,
      'text-radial-offset': undefined,
    };
  } else if (label.position === 'free') {
    // Donde quepa: MapLibre prueba varias posiciones alrededor del punto y usa la primera libre
    place = {
      'text-anchor': undefined,
      'text-offset': undefined,
      'text-variable-anchor': ['top', 'bottom', 'left', 'right', 'top-left', 'top-right', 'bottom-left', 'bottom-right'],
      'text-radial-offset': round(label.distance),
    };
  } else {
    const [ux, uy] = DIR[label.position];
    place = {
      'text-anchor': ANCHOR[label.position],
      'text-offset': [round(ux * label.distance + dx), round(uy * label.distance + dy)],
      'text-variable-anchor': undefined,
      'text-radial-offset': undefined,
    };
  }
  return {
    point: { layout: { ...common, ...place, 'text-justify': label.justify }, paint },
    line: {
      layout: {
        ...common,
        'symbol-placement': label.linePlacement,
        'symbol-spacing': label.lineSpacing,
        'text-offset': [round(dx), round(dy)],
        'text-justify': label.justify,
        'text-max-angle': 30,
      },
      paint,
    },
  };
}
