import { html, nothing, type TemplateResult } from 'lit';

/**
 * Markdown sencillo para las respuestas del asistente: párrafos, títulos, listas (también anidadas
 * por sangría), citas, bloques de código, tablas, separadores y, dentro del texto, negrita, cursiva,
 * tachado, código y enlaces. Genera plantillas de Lit (nunca HTML como texto), así que lo que escriba
 * el modelo no puede inyectar marcas; los enlaces solo admiten http(s) y mailto.
 */

type Block =
  | { kind: 'p'; text: string }
  | { kind: 'h'; level: number; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'quote'; lines: string[] }
  | { kind: 'hr' }
  | { kind: 'list'; ordered: boolean; start: number; items: ListItem[] }
  | { kind: 'table'; head: string[]; align: Array<'left' | 'center' | 'right' | null>; rows: string[][] };

interface ListItem {
  text: string;
  children: string[];
}

const LIST = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, '|'));

function parseBlocks(src: string): Block[] {
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = /^\s*(```|~~~)/.exec(line);
    if (fence) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.trim().startsWith(fence[1]!)) body.push(lines[i++]!);
      i++;
      out.push({ kind: 'code', text: body.join('\n') });
      continue;
    }
    const h = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (h) {
      out.push({ kind: 'h', level: h[1]!.length, text: h[2]! });
      i++;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      out.push({ kind: 'hr' });
      i++;
      continue;
    }
    if (/^\s*>/.test(line)) {
      const q: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i]!)) q.push(lines[i++]!.replace(/^\s*>\s?/, ''));
      out.push({ kind: 'quote', lines: q });
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]!)) {
      const head = cells(line);
      const align = cells(lines[i + 1]!).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : c.startsWith(':') ? 'left' : null));
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.includes('|') && lines[i]!.trim()) rows.push(cells(lines[i++]!));
      out.push({ kind: 'table', head, align, rows });
      continue;
    }
    const m = LIST.exec(line);
    if (m) {
      const indent = m[1]!.length;
      const ordered = /\d/.test(m[2]!);
      const items: ListItem[] = [];
      while (i < lines.length) {
        const l = lines[i]!;
        const lm = LIST.exec(l);
        if (lm && lm[1]!.length <= indent && /\d/.test(lm[2]!) === ordered) {
          items.push({ text: lm[3]!, children: [] });
          i++;
        } else if (items.length && l.trim() && (/^\s/.test(l) || (lm && lm[1]!.length > indent))) {
          // Sangrado: sublista o continuación del elemento
          items.at(-1)!.children.push(l.slice(Math.min(indent + 2, l.length - l.trimStart().length)));
          i++;
        } else if (!l.trim() && i + 1 < lines.length && LIST.exec(lines[i + 1]!)?.[1]!.length === indent) {
          i++;
        } else break;
      }
      out.push({ kind: 'list', ordered, start: ordered ? parseInt(m[2]!, 10) : 1, items });
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i]!.trim() && !/^\s*(```|~~~|#{1,6}\s|>)/.test(lines[i]!) && !LIST.exec(lines[i]!) && !(lines[i]!.includes('|') && TABLE_SEP.test(lines[i + 1] ?? ''))) para.push(lines[i++]!);
    out.push({ kind: 'p', text: para.join('\n') });
  }
  return out;
}

const SAFE_URL = /^(https?:|mailto:)/i;

/** Texto con formato en línea. */
function inline(text: string): Array<TemplateResult | string> {
  const out: Array<TemplateResult | string> = [];
  const re = /(`+)([\s\S]*?[^`])\1(?!`)|\*\*([\s\S]+?)\*\*|__([\s\S]+?)__|~~([\s\S]+?)~~|\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)|(?<![\w*])\*(?!\s)([^*]+?)\*(?![\w*])|(?<![\w_])_(?!\s)([^_]+?)_(?![\w_])|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])|\n/g;
  let last = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    last = re.lastIndex;
    if (m[2] !== undefined) out.push(html`<code>${m[2].trim()}</code>`);
    else if (m[3] !== undefined || m[4] !== undefined) out.push(html`<strong>${inline(m[3] ?? m[4]!)}</strong>`);
    else if (m[5] !== undefined) out.push(html`<del>${inline(m[5])}</del>`);
    else if (m[6] !== undefined) out.push(SAFE_URL.test(m[7]!) ? html`<a href=${m[7]!} target="_blank" rel="noopener noreferrer">${inline(m[6])}</a>` : html`${inline(m[6])}`);
    else if (m[8] !== undefined || m[9] !== undefined) out.push(html`<em>${inline(m[8] ?? m[9]!)}</em>`);
    else if (m[10] !== undefined) out.push(html`<a href=${m[10]} target="_blank" rel="noopener noreferrer">${m[10]}</a>`);
    else out.push(html`<br />`);
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function renderBlocks(blocks: Block[]): TemplateResult[] {
  return blocks.map((b) => {
    switch (b.kind) {
      case 'p':
        return html`<p>${inline(b.text)}</p>`;
      case 'h':
        // Títulos discretos: el chat es estrecho
        return html`<p class="md-h md-h${Math.min(b.level, 3)}"><strong>${inline(b.text)}</strong></p>`;
      case 'code':
        return html`<pre><code>${b.text}</code></pre>`;
      case 'quote':
        return html`<blockquote>${renderBlocks(parseBlocks(b.lines.join('\n')))}</blockquote>`;
      case 'hr':
        return html`<hr />`;
      case 'list': {
        const items = b.items.map((it) => html`<li>${inline(it.text)}${it.children.length ? renderBlocks(parseBlocks(it.children.join('\n'))) : nothing}</li>`);
        return b.ordered ? html`<ol start=${b.start}>${items}</ol>` : html`<ul>${items}</ul>`;
      }
      case 'table':
        return html`<div class="md-table">
          <table>
            <thead>
              <tr>${b.head.map((c, i) => html`<th style=${b.align[i] ? `text-align:${b.align[i]}` : ''}>${inline(c)}</th>`)}</tr>
            </thead>
            <tbody>
              ${b.rows.map((r) => html`<tr>${b.head.map((_, i) => html`<td style=${b.align[i] ? `text-align:${b.align[i]}` : ''}>${inline(r[i] ?? '')}</td>`)}</tr>`)}
            </tbody>
          </table>
        </div>`;
    }
  });
}

/** Plantilla con el Markdown ya interpretado. */
export function markdown(text: string): TemplateResult {
  return html`${renderBlocks(parseBlocks(text))}`;
}
