/**
 * Condiciones WHERE de tipo SQL sobre los atributos de un elemento (filtrar subconjuntos de una capa).
 *
 * Gramática: `OR`, `AND`, `NOT`, paréntesis, comparaciones `= <> != < > <= >=`, `[NOT] IN (…)`,
 * `[NOT] LIKE`/`ILIKE` (`%` y `_`), `IS [NOT] NULL`, `[NOT] BETWEEN a AND b`; valores: números,
 * 'textos' (comilla doble dentro: ''), TRUE/FALSE/NULL; campos por nombre o "entre comillas dobles".
 * Lógica de tres valores como en SQL: una comparación con NULL es desconocida y no cumple la condición.
 * Un número y un texto numérico se comparan como números.
 */
import { tr, type CoreKey } from '../messages/index.js';

export class WhereError extends Error {
  constructor(
    readonly key: CoreKey,
    readonly pos: number,
    readonly detail = '',
  ) {
    super(tr(key, { pos: pos + 1, text: detail }));
  }
}

type Value = string | number | boolean | null;
type Props = Record<string, unknown>;
/** Valor de un nodo: `undefined` = desconocido (NULL lógico). */
type Node = (p: Props) => Value | undefined;

interface Token {
  t: 'num' | 'str' | 'id' | 'op' | 'kw' | 'end';
  v: string;
  pos: number;
}

const KEYWORDS = new Set(['AND', 'OR', 'NOT', 'IN', 'LIKE', 'ILIKE', 'IS', 'NULL', 'BETWEEN', 'TRUE', 'FALSE']);

function tokenize(src: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    const start = i;
    if (c === "'") {
      let s = '';
      i++;
      for (;;) {
        if (i >= src.length) throw new WhereError('core.where.unclosed', start);
        if (src[i] === "'") {
          if (src[i + 1] === "'") {
            s += "'";
            i += 2;
            continue;
          }
          i++;
          break;
        }
        s += src[i++];
      }
      out.push({ t: 'str', v: s, pos: start });
    } else if (c === '"') {
      const end = src.indexOf('"', i + 1);
      if (end < 0) throw new WhereError('core.where.unclosed', start);
      out.push({ t: 'id', v: src.slice(i + 1, end), pos: start });
      i = end + 1;
    } else if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] ?? ''))) {
      const m = /^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/.exec(src.slice(i))!;
      out.push({ t: 'num', v: m[0], pos: start });
      i += m[0].length;
    } else if (/[\p{L}_]/u.test(c)) {
      const m = /^[\p{L}\p{N}_]+/u.exec(src.slice(i))!;
      const up = m[0].toUpperCase();
      out.push(KEYWORDS.has(up) ? { t: 'kw', v: up, pos: start } : { t: 'id', v: m[0], pos: start });
      i += m[0].length;
    } else {
      const two = src.slice(i, i + 2);
      if (['<>', '!=', '<=', '>='].includes(two)) {
        out.push({ t: 'op', v: two === '!=' ? '<>' : two, pos: start });
        i += 2;
      } else if ('=<>(),-'.includes(c)) {
        out.push({ t: 'op', v: c, pos: start });
        i++;
      } else throw new WhereError('core.where.unexpected', start, c);
    }
  }
  out.push({ t: 'end', v: '', pos: src.length });
  return out;
}

const toNum = (v: Value | undefined): number | null => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return null;
};

/** Compara dos valores: número si ambos lo son (o son texto numérico), si no como texto. `undefined` si alguno es NULL. */
function compare(a: Value | undefined, b: Value | undefined): number | undefined {
  if (a === null || a === undefined || b === null || b === undefined) return undefined;
  const na = toNum(a);
  const nb = toNum(b);
  if (na !== null && nb !== null && (typeof a !== 'string' || typeof b !== 'string')) return na - nb;
  if (typeof a === 'boolean' || typeof b === 'boolean') return Number(toNum(a) ?? NaN) - Number(toNum(b) ?? NaN);
  const sa = String(a);
  const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

const likeRegex = (pattern: string, ci: boolean) =>
  new RegExp(
    `^${pattern
      .split('')
      .map((ch) => (ch === '%' ? '.*' : ch === '_' ? '.' : ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
      .join('')}$`,
    ci ? 'is' : 's',
  );

const truth = (v: Value | undefined): boolean | undefined => (v === undefined || v === null ? undefined : typeof v === 'boolean' ? v : typeof v === 'number' ? v !== 0 : v !== '');

/**
 * Compila una condición. `fields`: nombres de campo válidos (si se dan, un campo desconocido es error;
 * se acepta otra combinación de mayúsculas). Condición vacía → siempre verdadera.
 */
export function compileWhere(src: string, fields?: readonly string[]): (props: Props) => boolean {
  if (!src.trim()) return () => true;
  const toks = tokenize(src);
  let k = 0;
  const peek = () => toks[k]!;
  const next = () => toks[k++]!;
  const isKw = (v: string) => peek().t === 'kw' && peek().v === v;
  const isOp = (v: string) => peek().t === 'op' && peek().v === v;
  const expectOp = (v: string) => {
    if (!isOp(v)) throw new WhereError('core.where.expected', peek().pos, v);
    next();
  };

  const field = (name: string, pos: number): string => {
    if (!fields) return name;
    if (fields.includes(name)) return name;
    const ci = fields.find((f) => f.toLowerCase() === name.toLowerCase());
    if (ci !== undefined) return ci;
    throw new WhereError('core.where.unknownField', pos, name);
  };

  const value = (): Node => {
    const t = next();
    if (t.t === 'num') {
      const n = Number(t.v);
      return () => n;
    }
    if (t.t === 'str') return () => t.v;
    if (t.t === 'op' && t.v === '-') {
      const inner = value();
      return (p) => {
        const n = toNum(inner(p));
        return n === null ? undefined : -n;
      };
    }
    if (t.t === 'kw' && (t.v === 'TRUE' || t.v === 'FALSE')) {
      const b = t.v === 'TRUE';
      return () => b;
    }
    if (t.t === 'kw' && t.v === 'NULL') return () => null;
    if (t.t === 'id') {
      const name = field(t.v, t.pos);
      return (p) => {
        const v = p[name];
        if (v === undefined || v === null) return null;
        if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return v;
        return String(v);
      };
    }
    if (t.t === 'op' && t.v === '(') {
      const e = orExpr();
      expectOp(')');
      return e;
    }
    throw new WhereError(t.t === 'end' ? 'core.where.incomplete' : 'core.where.unexpected', t.pos, t.v);
  };

  const predicate = (): Node => {
    const left = value();
    let neg = false;
    if (isKw('IS')) {
      next();
      if (isKw('NOT')) {
        next();
        neg = true;
      }
      if (!isKw('NULL')) throw new WhereError('core.where.expected', peek().pos, 'NULL');
      next();
      return (p) => {
        const v = left(p);
        const isNull = v === null || v === undefined;
        return neg ? !isNull : isNull;
      };
    }
    if (isKw('NOT')) {
      next();
      neg = true;
      if (!isKw('IN') && !isKw('LIKE') && !isKw('ILIKE') && !isKw('BETWEEN')) throw new WhereError('core.where.unexpected', peek().pos, 'NOT');
    }
    const flip = (v: boolean | undefined) => (v === undefined ? undefined : neg ? !v : v);
    if (isKw('IN')) {
      next();
      expectOp('(');
      const items: Node[] = [value()];
      while (isOp(',')) {
        next();
        items.push(value());
      }
      expectOp(')');
      return (p) => {
        const v = left(p);
        if (v === null || v === undefined) return undefined;
        let unknown = false;
        for (const it of items) {
          const c = compare(v, it(p));
          if (c === 0) return flip(true);
          if (c === undefined) unknown = true;
        }
        return unknown ? undefined : flip(false);
      };
    }
    if (isKw('LIKE') || isKw('ILIKE')) {
      const ci = next().v === 'ILIKE';
      const pat = value();
      let cache: [string, RegExp] | null = null;
      return (p) => {
        const v = left(p);
        const pv = pat(p);
        if (v === null || v === undefined || pv === null || pv === undefined) return undefined;
        const ps = String(pv);
        if (!cache || cache[0] !== ps) cache = [ps, likeRegex(ps, ci)];
        return flip(cache[1].test(String(v)));
      };
    }
    if (isKw('BETWEEN')) {
      next();
      const lo = value();
      if (!isKw('AND')) throw new WhereError('core.where.expected', peek().pos, 'AND');
      next();
      const hi = value();
      return (p) => {
        const v = left(p);
        const a = compare(v, lo(p));
        const b = compare(v, hi(p));
        if (a === undefined || b === undefined) return undefined;
        return flip(a >= 0 && b <= 0);
      };
    }
    if (peek().t === 'op' && ['=', '<>', '<', '>', '<=', '>='].includes(peek().v)) {
      const op = next().v;
      const right = value();
      return (p) => {
        const c = compare(left(p), right(p));
        if (c === undefined || Number.isNaN(c)) return undefined;
        switch (op) {
          case '=':
            return c === 0;
          case '<>':
            return c !== 0;
          case '<':
            return c < 0;
          case '>':
            return c > 0;
          case '<=':
            return c <= 0;
          default:
            return c >= 0;
        }
      };
    }
    // Un valor solo: campo booleano, TRUE, (subexpresión)…
    return (p) => truth(left(p));
  };

  const notExpr = (): Node => {
    if (isKw('NOT')) {
      next();
      const inner = notExpr();
      return (p) => {
        const v = truth(inner(p));
        return v === undefined ? undefined : !v;
      };
    }
    return predicate();
  };

  const andExpr = (): Node => {
    let left = notExpr();
    while (isKw('AND')) {
      next();
      const a = left;
      const b = notExpr();
      left = (p) => {
        const x = truth(a(p));
        if (x === false) return false;
        const y = truth(b(p));
        if (y === false) return false;
        return x === undefined || y === undefined ? undefined : true;
      };
    }
    return left;
  };

  const orExpr = (): Node => {
    let left = andExpr();
    while (isKw('OR')) {
      next();
      const a = left;
      const b = andExpr();
      left = (p) => {
        const x = truth(a(p));
        if (x === true) return true;
        const y = truth(b(p));
        if (y === true) return true;
        return x === undefined || y === undefined ? undefined : false;
      };
    }
    return left;
  };

  const root = orExpr();
  if (peek().t !== 'end') throw new WhereError('core.where.unexpected', peek().pos, peek().v);
  return (props) => truth(root(props)) === true;
}
