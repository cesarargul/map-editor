import { css, html, nothing, svg, type TemplateResult } from 'lit';
import type { AlgorithmDef, EditorEvents, Family, LayerInfo, ParamDef, ProcessGroup, ProcessParamValue, ProcessReport } from '@map-editor/core';
import { ALGORITHMS, KNOWN_CRS, PROCESS_GROUPS, algorithmDescription, algorithmTitle, downloadBlob, getLocale, groupTitle, optionLabel, paramLabel } from '@map-editor/core';
import { EditorConsumer } from '../base.js';
import { icons } from '../icons.js';
import { controls, theme } from '../styles.js';
import { t } from '../i18n/index.js';
import { dialogStyles } from './dialogs.js';

/** Texto comparable: minúsculas y sin tildes. */
const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

const pictoSvg = (content: unknown) => html`<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">${content}</svg>`;

/** Pictograma de dos figuras (entrada A y superposición B) con el resultado relleno, como en QGIS. */
function venn(kind: 'clip' | 'difference' | 'intersection' | 'union' | 'symdifference') {
  const a = svg`<circle cx="9" cy="12" r="6"/>`;
  const b = svg`<circle cx="15" cy="12" r="6"/>`;
  const id = `v-${kind}`;
  const fill = {
    clip: svg`<clipPath id="${id}"><circle cx="15" cy="12" r="6"/></clipPath><circle cx="9" cy="12" r="6" clip-path="url(#${id})" class="fill"/>`,
    intersection: svg`<clipPath id="${id}"><circle cx="15" cy="12" r="6"/></clipPath><circle cx="9" cy="12" r="6" clip-path="url(#${id})" class="fill"/>`,
    difference: svg`<mask id="${id}"><rect width="24" height="24" fill="white"/><circle cx="15" cy="12" r="6" fill="black"/></mask><circle cx="9" cy="12" r="6" mask="url(#${id})" class="fill"/>`,
    union: svg`<circle cx="9" cy="12" r="6" class="fill"/><circle cx="15" cy="12" r="6" class="fill"/>`,
    symdifference: svg`<mask id="${id}"><rect width="24" height="24" fill="white"/><clipPath id="${id}c"><circle cx="15" cy="12" r="6"/></clipPath><circle cx="9" cy="12" r="6" clip-path="url(#${id}c)" fill="black"/></mask><g mask="url(#${id})"><circle cx="9" cy="12" r="6" class="fill"/><circle cx="15" cy="12" r="6" class="fill"/></g>`,
  }[kind];
  return pictoSvg(svg`${fill}${a}${kind === 'clip' ? svg`<circle cx="15" cy="12" r="6" stroke-dasharray="2 2"/>` : b}`);
}

const PICTO: Record<string, () => unknown> = {
  buffer: () => icons.buffer,
  clip: () => venn('clip'),
  difference: () => venn('difference'),
  intersection: () => venn('intersection'),
  union: () => venn('union'),
  symdifference: () => venn('symdifference'),
  dissolve: () => icons.merge,
  convexhull: () => pictoSvg(svg`<path d="M4 18L7 5l10-1 4 9-6 7z" class="fill" /><circle cx="9" cy="10" r="1.2" fill="currentColor" /><circle cx="14" cy="14" r="1.2" fill="currentColor" /><circle cx="12" cy="8" r="1.2" fill="currentColor" />`),
  eliminate: () => pictoSvg(svg`<path d="M3 5h8v14H3zM13 5h8v14h-8z" /><path d="M11 5h2v14h-2z" class="fill" />`),
  centroids: () => icons.point,
  pointonsurface: () => icons.point,
  extractvertices: () => icons.vertices,
  extractspecificvertices: () => icons.vertices,
  explodelines: () => icons.split,
  multiparttosingleparts: () => icons.split,
  collect: () => icons.merge,
  polygonstolines: () => icons.line,
  linestopolygons: () => icons.polygon,
  reverselinedirection: () => icons.reverse,
  mergelines: () => icons.merge,
  offsetline: () => icons.offset,
  translategeometry: () => icons.move,
  rotatefeatures: () => icons.rotate,
  splitwithlines: () => icons.cut,
  splitlinesbylength: () => icons.split,
  creategrid: () => icons.tiles,
  voronoipolygons: () => icons.polygon,
  delaunaytriangulation: () => pictoSvg(svg`<path d="M4 18L12 4l8 14zM12 4l-2 14" />`),
  mergevectorlayers: () => icons.layers,
  splitvectorlayer: () => icons.layers,
  reprojectlayer: () => icons.globe,
};

const GROUP_PICTO: Record<ProcessGroup, () => unknown> = {
  geoprocessing: () => icons.toolbox,
  geometry: () => icons.geometry,
  analysis: () => icons.ruler,
  selection: () => icons.select,
  creation: () => icons.plus,
  general: () => icons.table,
};

const BACK = html`<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 6l-6 6 6 6" /></svg>`;

const FAMILY_KIND: Record<Family, LayerInfo['geometryKind']> = { point: 'Point', line: 'LineString', polygon: 'Polygon' };
const UNIT: Record<NonNullable<ParamDef['unit']>, string> = { m: 'm', m2: 'm²', deg: '°', '%': '%', km: 'km' };

type FormValue = string | boolean | string[];

/**
 * Caja de herramientas de procesos (como la de QGIS): lista por grupos con buscador y, al elegir
 * un algoritmo, su formulario hecho a partir de los parámetros del registro (`ALGORITHMS`). Se
 * ejecuta con barra de progreso y se puede cancelar; los informes se ven en una tabla.
 */
export class MeProcessingDialog extends EditorConsumer {
  static override properties = {
    ...EditorConsumer.properties,
    query: { state: true },
    current: { state: true },
    values: { state: true },
    progress: { state: true },
    report: { state: true },
  };
  declare query: string;
  declare current: AlgorithmDef | null;
  /** Valores del formulario por nombre de parámetro (las capas, con `<nombre>:sel` para «solo seleccionadas»). */
  declare values: Record<string, FormValue>;
  /** Fracción hecha mientras se ejecuta (`null` = parado). */
  declare progress: number | null;
  declare report: { title: string; report: ProcessReport } | null;
  private abort: AbortController | null = null;
  private name = '';

  protected override watch: Array<keyof EditorEvents> = ['layers-changed', 'selection-changed', 'features-changed'];

  static override styles = [
    theme,
    controls,
    dialogStyles,
    css`
      .dialog {
        display: flex;
        flex-direction: column;
      }
      .search {
        width: 100%;
        box-sizing: border-box;
        margin-bottom: 8px;
      }
      details.group {
        margin: 2px 0;
      }
      details.group > summary {
        display: flex;
        align-items: center;
        gap: 8px;
        min-height: 40px;
        cursor: pointer;
        font-size: 13px;
        font-weight: 600;
        color: var(--me-fg-muted);
        text-transform: uppercase;
        letter-spacing: 0.04em;
      }
      details > summary {
        list-style: none;
      }
      details > summary::-webkit-details-marker {
        display: none;
      }
      details > summary::before {
        content: '';
        width: 0;
        height: 0;
        border-left: 5px solid currentColor;
        border-top: 4px solid transparent;
        border-bottom: 4px solid transparent;
        transition: transform 0.15s;
        flex: none;
      }
      details[open] > summary::before {
        transform: rotate(90deg);
      }
      details.advanced > summary {
        gap: 8px;
      }
      details.group > summary .count {
        font-weight: 400;
        text-transform: none;
      }
      ul.list {
        list-style: none;
        margin: 0 0 8px;
        padding: 0;
        display: grid;
        gap: 4px;
      }
      ul.list button {
        width: 100%;
        display: grid;
        grid-template-columns: 32px minmax(0, 1fr);
        align-items: center;
        gap: 10px;
        text-align: left;
        padding: 8px 10px;
        min-height: 48px;
      }
      ul.list strong {
        display: block;
        font-weight: 600;
      }
      ul.list small {
        display: block;
        color: var(--me-fg-muted);
        font-size: 12px;
        line-height: 1.3;
        white-space: normal;
      }
      svg .fill {
        fill: color-mix(in srgb, var(--me-primary) 45%, transparent);
      }
      .picto {
        color: var(--me-primary);
        display: flex;
        justify-content: center;
      }
      .desc {
        margin: 0 0 12px;
        font-size: 13px;
        color: var(--me-fg-muted);
      }
      .grid select,
      .grid input[type='text'] {
        width: 100%;
        min-width: 0;
      }
      .grid .full {
        grid-column: 1 / -1;
      }
      .num {
        display: flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
      }
      .num input {
        flex: 1;
      }
      label.check {
        grid-column: 2;
        display: flex;
        align-items: center;
        gap: 6px;
        min-height: 32px;
      }
      .checks {
        display: flex;
        flex-wrap: wrap;
        gap: 2px 14px;
        max-height: 160px;
        overflow: auto;
      }
      .checks label {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        min-height: 32px;
      }
      details.advanced {
        grid-column: 1 / -1;
      }
      details.advanced > summary {
        cursor: pointer;
        min-height: 36px;
        display: flex;
        align-items: center;
        color: var(--me-fg-muted);
      }
      details.advanced > .grid {
        margin-top: 4px;
      }
      .running {
        display: grid;
        gap: 6px;
        margin-top: 12px;
      }
      progress {
        width: 100%;
        height: 10px;
      }
      header .back {
        margin-right: 4px;
      }
      header h2 {
        display: flex;
        align-items: center;
        gap: 4px;
        min-width: 0;
      }
      .report {
        overflow: auto;
        max-height: 55vh;
        border: 1px solid var(--me-border);
        border-radius: 6px;
      }
      .report table {
        border-collapse: collapse;
        font-size: 13px;
        width: 100%;
      }
      .report th,
      .report td {
        padding: 4px 8px;
        border-bottom: 1px solid var(--me-border);
        text-align: left;
        white-space: nowrap;
      }
      .report td.n {
        text-align: right;
        font-variant-numeric: tabular-nums;
      }
      .report th {
        position: sticky;
        top: 0;
        background: var(--me-bg);
      }
      @media (max-width: 480px) {
        .grid {
          grid-template-columns: 1fr;
        }
        label.check {
          grid-column: 1;
        }
      }
    `,
  ];

  constructor() {
    super();
    this.query = '';
    this.current = null;
    this.values = {};
    this.progress = null;
    this.report = null;
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.abort?.abort();
  }

  /** Todas las capas por orden alfabético (sin distinguir mayúsculas ni tildes; «Capa 2» antes que «Capa 10»). */
  private sortedLayers(): LayerInfo[] {
    const collator = new Intl.Collator(getLocale(), { numeric: true, sensitivity: 'base' });
    return this.editor!.getLayers()
      .slice()
      .sort((a, b) => collator.compare(a.name, b.name));
  }

  /** Capas que valen para un parámetro de capa: todas las de un tipo de geometría admitido, por orden alfabético. */
  private layersFor(def: ParamDef): LayerInfo[] {
    const kinds = def.geometry?.map((f) => FAMILY_KIND[f]);
    return this.sortedLayers()
      .filter((l) => !kinds || l.geometryKind === 'Mixed' || kinds.includes(l.geometryKind))
      .filter((l) => (def.editable ? l.editable && l.visible : true));
  }

  private selectedIn(layerId: string): number {
    return this.editor!.getSelection().filter((r) => r.layerId === layerId).length;
  }

  /** ¿Se muestra el parámetro con los valores actuales? */
  private visible(def: ParamDef): boolean {
    if (!def.showIf) return true;
    return def.showIf.values.some((v) => v === this.values[def.showIf!.param]);
  }

  private fieldsFor(def: ParamDef, values = this.values) {
    const layer = this.editor!.getLayer(String(values[def.parent ?? 'INPUT'] ?? ''));
    return (layer?.fields ?? []).filter((f) => !def.numeric || f.type === 'number' || f.type === 'integer');
  }

  private open(alg: AlgorithmDef) {
    const ed = this.editor!;
    const values: Record<string, FormValue> = {};
    const used: string[] = [];
    const active = ed.getActiveLayerId();
    for (const p of alg.params) {
      switch (p.type) {
        case 'layer': {
          const list = this.layersFor(p);
          // La capa activa para la primera; para las siguientes, otra distinta de las ya elegidas
          const pick = p.optional ? undefined : (!used.length && list.find((l) => l.id === active)) || list.find((l) => !used.includes(l.id)) || list[0];
          values[p.name] = pick?.id ?? '';
          values[`${p.name}:sel`] = false;
          if (pick) used.push(pick.id);
          break;
        }
        case 'layers':
          values[p.name] = this.layersFor(p).map((l) => l.id);
          break;
        case 'field':
          values[p.name] = p.optional ? '' : (this.fieldsFor(p, values)[0]?.name ?? '');
          break;
        case 'fields':
        case 'enums':
          values[p.name] = Array.isArray(p.default) ? [...(p.default as string[])] : [];
          break;
        case 'boolean':
          values[p.name] = !!p.default;
          break;
        default:
          values[p.name] = p.default === undefined || p.default === null ? '' : String(p.default);
      }
    }
    this.values = values;
    this.name = '';
    this.report = null;
    this.current = alg;
  }

  private set(name: string, v: FormValue) {
    const values = { ...this.values, [name]: v };
    // Cambiar de capa vacía los campos que dependen de ella
    for (const p of this.current!.params) {
      if ((p.type === 'field' || p.type === 'fields') && (p.parent ?? 'INPUT') === name) {
        values[p.name] = p.type === 'fields' ? [] : p.optional ? '' : (this.fieldsFor(p, values)[0]?.name ?? '');
      }
    }
    this.values = values;
  }

  override render() {
    const ed = this.editor;
    if (!ed) return nothing;
    const alg = this.current;
    const title = this.report ? this.report.title : alg ? algorithmTitle(alg.id) : t('process.title');
    return html`<div class="dialog panel" role="dialog" aria-modal="true" aria-label=${title} @keydown=${(e: KeyboardEvent) => e.key === 'Escape' && this.close()}>
      <header>
        <h2>
          ${alg && this.progress === null
            ? html`<button class="icon back" aria-label=${t('process.back')} title=${t('process.back')} @click=${this.back}>${BACK}</button>`
            : nothing}${title}
        </h2>
        <button class="icon" aria-label=${t('common.close')} @click=${this.close}>${icons.close}</button>
      </header>
      ${this.report ? this.renderReport(this.report.report) : alg ? this.renderForm(alg) : this.renderList()}
    </div>`;
  }

  private back = () => {
    if (this.report) this.report = null;
    else this.current = null;
  };

  private renderList() {
    const q = fold(this.query.trim());
    const match = (a: AlgorithmDef) => !q || fold(`${algorithmTitle(a.id)} ${algorithmDescription(a.id)} ${a.id} ${a.keywords ?? ''}`).includes(q);
    const groups = PROCESS_GROUPS.map((g) => ({ g, items: ALGORITHMS.filter((a) => a.group === g && match(a)) })).filter((x) => x.items.length);
    return html`<input
        class="search"
        type="search"
        aria-label=${t('process.search')}
        placeholder=${t('process.search')}
        .value=${this.query}
        @input=${(e: Event) => (this.query = (e.target as HTMLInputElement).value)}
      />
      ${groups.length
        ? groups.map(
            ({ g, items }) =>
              html`<details class="group" data-group=${g} ?open=${!!q || g === 'geoprocessing'}>
                <summary>${groupTitle(g)} <span class="count">(${items.length})</span></summary>
                <ul class="list">
                  ${items.map(
                    (a) => html`<li>
                      <button class="outline" data-process=${a.id} @click=${() => this.open(a)}>
                        <span class="picto">${(PICTO[a.id] ?? GROUP_PICTO[a.group])()}</span>
                        <span><strong>${algorithmTitle(a.id)}</strong><small>${algorithmDescription(a.id)}</small></span>
                      </button>
                    </li>`,
                  )}
                </ul>
              </details>`,
          )
        : html`<p class="muted">${t('process.none')}</p>`}`;
  }

  private renderParam(alg: AlgorithmDef, p: ParamDef, running: boolean): TemplateResult | typeof nothing {
    if (!this.visible(p)) return nothing;
    const id = `p-${p.name.replace(/\W/g, '_')}`;
    const label = paramLabel(alg.id, p.name);
    const v = this.values[p.name];
    const value = (e: Event) => (e.target as HTMLInputElement | HTMLSelectElement).value;
    const checked = (e: Event) => (e.target as HTMLInputElement).checked;
    const checkList = (options: Array<{ value: string; label: string }>) => {
      const list = (v as string[]) ?? [];
      return html`<span class="full" id=${id}>${label}</span>
        <div class="checks full" role="group" aria-labelledby=${id} data-param=${p.name}>
          ${options.map(
            (o) => html`<label
              ><input type="checkbox" .checked=${list.includes(o.value)} ?disabled=${running} @change=${(e: Event) => this.set(p.name, checked(e) ? [...list, o.value] : list.filter((x) => x !== o.value))} />
              ${o.label}</label
            >`,
          )}
        </div>`;
    };
    switch (p.type) {
      case 'layer': {
        const list = this.layersFor(p);
        const types = (p.geometry ?? []).map((f) => t(`process.family.${f}`)).join(' / ');
        if (!list.length) return html`<span>${label}</span><p class="hint muted" data-param=${p.name}>${types ? t('process.noLayersOf', { types }) : t('process.noLayers')}</p>`;
        const n = v ? this.selectedIn(String(v)) : 0;
        return html`<label for=${id}>${label}</label>
          <select id=${id} data-param=${p.name} ?disabled=${running} @change=${(e: Event) => this.set(p.name, value(e))}>
            ${p.optional ? html`<option value="" ?selected=${!v}>${t('process.noneOption')}</option>` : nothing}
            ${list.map((l) => html`<option value=${l.id} ?selected=${l.id === v}>${l.name}</option>`)}
          </select>
          ${p.selectable !== false && v
            ? html`<label class="check"
                ><input type="checkbox" .checked=${!!this.values[`${p.name}:sel`] && n > 0} ?disabled=${!n || running} @change=${(e: Event) => this.set(`${p.name}:sel`, checked(e))} />
                ${t('process.selectedOnly', { count: n })}</label
              >`
            : nothing}
          ${p.editable && v ? html`<span></span><p class="hint muted">${t('process.eliminate.selected', { count: n })}</p>` : nothing}`;
      }
      case 'layers':
        return checkList(this.layersFor(p).map((l) => ({ value: l.id, label: l.name })));
      case 'field': {
        const fields = this.fieldsFor(p);
        return html`<label for=${id}>${label}</label>
          <select id=${id} data-param=${p.name} ?disabled=${running || (!fields.length && !p.optional)} @change=${(e: Event) => this.set(p.name, value(e))}>
            ${p.optional ? html`<option value="" ?selected=${!v}>${t('process.noneOption')}</option>` : nothing}
            ${fields.map((f) => html`<option value=${f.name} ?selected=${f.name === v}>${f.name}</option>`)}
          </select>`;
      }
      case 'fields':
        return checkList(this.fieldsFor(p).map((f) => ({ value: f.name, label: f.name })));
      case 'enums':
        return checkList((p.options ?? []).map((o) => ({ value: o, label: optionLabel(p, o) })));
      case 'enum':
        return html`<label for=${id}>${label}</label>
          <select id=${id} data-param=${p.name} ?disabled=${running} @change=${(e: Event) => this.set(p.name, value(e))}>
            ${(p.options ?? []).map((o) => html`<option value=${o} ?selected=${o === v}>${optionLabel(p, o)}</option>`)}
          </select>`;
      case 'boolean':
        return html`<label class="check"><input type="checkbox" data-param=${p.name} .checked=${!!v} ?disabled=${running} @change=${(e: Event) => this.set(p.name, checked(e))} /> ${label}</label>`;
      case 'number':
      case 'integer':
        return html`<label for=${id}>${label}</label>
          <span class="num"
            ><input
              id=${id}
              data-param=${p.name}
              type="text"
              inputmode=${p.type === 'integer' && (p.min ?? -1) >= 0 ? 'numeric' : 'decimal'}
              autocomplete="off"
              .value=${String(v ?? '')}
              ?disabled=${running}
              @input=${(e: Event) => this.set(p.name, value(e))}
            />${p.unit ? html`<span class="muted">${UNIT[p.unit]}</span>` : nothing}</span
          >`;
      case 'string':
        return html`<label for=${id}>${label}</label>
          <input id=${id} data-param=${p.name} type="text" autocomplete="off" .value=${String(v ?? '')} ?disabled=${running} @input=${(e: Event) => this.set(p.name, value(e))} />`;
      case 'extent':
        return html`<label for=${id}>${label}</label>
          <select id=${id} data-param=${p.name} ?disabled=${running} @change=${(e: Event) => this.set(p.name, value(e))}>
            <option value="view" ?selected=${v === 'view'}>${t('process.extent.view')}</option>
            ${this.sortedLayers().map((l) => html`<option value=${l.id} ?selected=${l.id === v}>${t('process.extent.layer', { layer: l.name })}</option>`)}
          </select>`;
      case 'crs':
        return html`<label for=${id}>${label}</label>
          <select id=${id} data-param=${p.name} ?disabled=${running} @change=${(e: Event) => this.set(p.name, value(e))}>
            ${p.default === 'auto' ? html`<option value="auto" ?selected=${v === 'auto'}>${t('process.crs.auto')}</option>` : nothing}
            ${KNOWN_CRS.filter((c) => p.default !== 'auto' || c.code !== 'EPSG:4326').map((c) => html`<option value=${c.code} ?selected=${c.code === v}>${c.code} · ${c.name}</option>`)}
          </select>`;
    }
  }

  /** ¿Están los parámetros obligatorios? */
  private ready(alg: AlgorithmDef): boolean {
    return alg.params.every((p) => {
      if (!this.visible(p) || p.optional || p.type === 'boolean') return true;
      const v = this.values[p.name];
      if (p.type === 'layer' && alg.output === 'edit') return !!v && this.selectedIn(String(v)) > 0;
      return Array.isArray(v) ? v.length > 0 : v !== '' && v !== undefined;
    });
  }

  private renderForm(alg: AlgorithmDef) {
    const running = this.progress !== null;
    const main = alg.params.filter((p) => !p.advanced);
    const advanced = alg.params.filter((p) => p.advanced && this.visible(p));
    const makesLayers = alg.output === 'layer' || alg.output === 'layers';
    return html`<p class="desc">${algorithmDescription(alg.id)}</p>
      <form
        class="grid"
        data-algorithm=${alg.id}
        @submit=${(e: Event) => {
          e.preventDefault();
          void this.run();
        }}
      >
        ${main.map((p) => this.renderParam(alg, p, running))}
        ${advanced.length
          ? html`<details class="advanced">
              <summary>${t('process.advanced')}</summary>
              <div class="grid">${advanced.map((p) => this.renderParam(alg, p, running))}</div>
            </details>`
          : nothing}
        ${makesLayers
          ? html`<label for="name">${t('process.outputName')}</label>
              <input id="name" type="text" autocomplete="off" placeholder=${t('process.outputName.auto')} .value=${this.name} ?disabled=${running} @input=${(e: Event) => (this.name = (e.target as HTMLInputElement).value)} />`
          : nothing}
        <button type="submit" hidden></button>
      </form>
      ${running
        ? html`<div class="running" role="status">
            <progress max="1" .value=${this.progress ?? 0} aria-label=${t('process.running')}></progress>
            <span class="muted">${t('process.running')} ${Math.round((this.progress ?? 0) * 100)} %</span>
          </div>`
        : nothing}
      <footer>
        ${running
          ? html`<button class="outline" @click=${() => this.abort?.abort()}>${t('common.cancel')}</button>`
          : html`<button class="outline" @click=${this.back}>${t('process.back')}</button>
              <button class="primary" ?disabled=${!this.ready(alg)} @click=${() => void this.run()}>${t('process.run')}</button>`}
      </footer>`;
  }

  private renderReport(report: ProcessReport) {
    const isNum = (v: unknown): v is number => typeof v === 'number';
    return html`<div class="report" tabindex="0">
        <table>
          <thead>
            <tr>
              ${report.columns.map((c) => html`<th>${c}</th>`)}
            </tr>
          </thead>
          <tbody>
            ${report.rows.map((r) => html`<tr>${r.map((v) => html`<td class=${isNum(v) ? 'n' : ''}>${v === null ? '' : isNum(v) ? v.toLocaleString(undefined, { maximumFractionDigits: 6 }) : v}</td>`)}</tr>`)}
          </tbody>
        </table>
      </div>
      <footer>
        <button class="outline" @click=${this.back}>${t('process.back')}</button>
        <button class="primary" @click=${() => this.downloadCsv(report)}>${t('process.csv')}</button>
      </footer>`;
  }

  private downloadCsv(report: ProcessReport) {
    const cell = (v: unknown) => {
      const s = v === null || v === undefined ? '' : String(v);
      return /[",;\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const csv = [report.columns, ...report.rows].map((r) => r.map(cell).join(',')).join('\n');
    const name = (this.report?.title ?? 'informe').replace(/[\\/:*?"<>|]+/g, '_');
    downloadBlob(new Blob([`﻿${csv}`], { type: 'text/csv;charset=utf-8' }), `${name}.csv`);
  }

  /** Valores para `editor.runProcess`. */
  private params(alg: AlgorithmDef): Record<string, ProcessParamValue> {
    const out: Record<string, ProcessParamValue> = {};
    for (const p of alg.params) {
      const v = this.values[p.name];
      if (p.type === 'layer') out[p.name] = v ? { layer: String(v), selectedOnly: !!this.values[`${p.name}:sel`] && this.selectedIn(String(v)) > 0 } : null;
      else if (Array.isArray(v) || typeof v === 'boolean') out[p.name] = v;
      else out[p.name] = v === '' ? null : v;
    }
    return out;
  }

  private async run(): Promise<void> {
    const alg = this.current;
    if (this.progress !== null || !alg || !this.ready(alg)) return;
    this.abort = new AbortController();
    this.progress = 0;
    try {
      const res = await this.editor!.runProcess(alg.id, this.params(alg), { signal: this.abort.signal, onProgress: (p) => (this.progress = p), ...(this.name.trim() ? { name: this.name.trim() } : {}) });
      if (res?.kind === 'report') this.report = { title: res.title, report: res.report };
      else if (res) this.close();
    } catch (err) {
      this.editor!.message('error', err instanceof Error ? err.message : String(err));
    } finally {
      this.progress = null;
      this.abort = null;
    }
  }

  private close = () => {
    this.abort?.abort();
    this.fire('me-close-dialog');
  };
}
