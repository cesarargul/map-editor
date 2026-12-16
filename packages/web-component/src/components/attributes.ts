import { css, html, nothing } from 'lit';
import type { EditorFeature, FeatureRef, FieldCalcSource, FieldDef, FieldType, LayerInfo, SortDir } from '@map-editor/core';
import type { DictationController } from './dictation.js';
import { areaM2, formatArea, formatLength, getVertices, hasZ, intersectsBounds, lengthOf, searchRows, sortRows } from '@map-editor/core';
import { EditorConsumer } from '../base.js';
import { icons } from '../icons.js';
import { controls, theme } from '../styles.js';
import { t, type UiKey } from '../i18n/index.js';

const statusLabel = (s: EditorFeature['status']) => t(`status.${s}` as UiKey);
const FIELD_TYPES: FieldType[] = ['string', 'integer', 'number', 'boolean', 'date'];
const typeLabel = (type: FieldType) => t(`fieldType.${type}` as UiKey);

export function parseValue(type: FieldType, raw: string | boolean): unknown {
  if (typeof raw === 'boolean') return raw;
  if (raw === '') return null;
  switch (type) {
    case 'integer': {
      const n = Number.parseInt(raw, 10);
      return Number.isFinite(n) ? n : null;
    }
    case 'number': {
      const n = Number(raw.replace(',', '.'));
      return Number.isFinite(n) ? n : null;
    }
    default:
      return raw;
  }
}

export function fieldInput(field: FieldDef, value: unknown, onChange: (v: unknown) => void, disabled = false) {
  const set = (e: Event) => {
    const el = e.target as HTMLInputElement;
    onChange(parseValue(field.type, field.type === 'boolean' ? el.checked : el.value));
  };
  switch (field.type) {
    case 'boolean':
      return html`<input type="checkbox" aria-label=${field.name} .checked=${value === true} ?disabled=${disabled} @change=${set} />`;
    case 'integer':
      return html`<input type="number" step="1" aria-label=${field.name} .value=${value == null ? '' : String(value)} ?disabled=${disabled} @change=${set} />`;
    case 'number':
      return html`<input type="number" step="any" aria-label=${field.name} .value=${value == null ? '' : String(value)} ?disabled=${disabled} @change=${set} />`;
    case 'date':
      return html`<input type="date" aria-label=${field.name} .value=${value == null ? '' : String(value).slice(0, 10)} ?disabled=${disabled} @change=${set} />`;
    default:
      return html`<input type="text" aria-label=${field.name} .value=${value == null ? '' : String(value)} ?disabled=${disabled} @change=${set} />`;
  }
}

/** Formulario de atributos de la entidad seleccionada y gestión de campos. */
export class MeAttributePanel extends EditorConsumer {
  static override properties = {
    ...EditorConsumer.properties,
    addingField: { state: true },
    dismissible: { type: Boolean },
    collapsible: { type: Boolean },
    collapsed: { type: Boolean },
    dictation: { attribute: false },
    dictated: { state: true },
  };
  declare addingField: boolean;
  /** Dictado de atributos (sin él, no hay botón «Dictar»). */
  declare dictation: DictationController | null;
  /** Campos rellenados por el último dictado, para resaltarlos. */
  declare dictated: { key: string; fields: string[] } | null;
  /** Pantallas estrechas: muestra los botones para plegar y cerrar el panel. */
  declare dismissible: boolean;
  /** Botón para plegarlo (en pantallas estrechas, donde ocupa la parte de abajo) */
  declare collapsible: boolean;
  /** Solo se ve la cabecera (nombre de la capa y estado), para no tapar el mapa. */
  declare collapsed: boolean;

  static override styles = [
    theme,
    controls,
    css`
      :host {
        display: flex;
        flex-direction: column;
        min-height: 0;
        overflow: hidden;
      }
      .wrap {
        padding: 8px 12px 12px;
        flex: 1 1 auto;
        min-height: 0;
        overflow: auto;
      }
      .wrap.collapsed {
        padding-bottom: 6px;
      }
      .wrap.collapsed header {
        margin-bottom: 0;
      }
      .head-actions {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        margin-bottom: 6px;
      }
      form {
        display: grid;
        grid-template-columns: minmax(70px, auto) 1fr;
        gap: 4px 8px;
        align-items: center;
      }
      label {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        color: var(--me-fg-muted);
      }
      .meta {
        font-size: 11px;
        margin: 6px 0;
      }
      label.dictated {
        color: var(--me-new);
        font-weight: 600;
      }
      label.dictated + input {
        border-color: var(--me-new);
        box-shadow: 0 0 0 1px var(--me-new);
      }
      .add {
        display: flex;
        gap: 4px;
        margin-top: 8px;
      }
      .add input {
        flex: 1;
      }
    `,
  ];

  constructor() {
    super();
    this.addingField = false;
    this.dismissible = false;
    this.collapsible = false;
    this.collapsed = false;
    this.dictation = null;
    this.dictated = null;
    this.watch = ['selection-changed', 'features-changed', 'layers-changed'];
  }

  override render() {
    const ed = this.editor;
    if (!ed) return html``;
    const sel = ed.getSelection();
    if (sel.length === 0) return html`<div class="wrap muted">${t('attrs.empty')}</div>`;
    if (sel.length > 1) {
      return html`<div class="wrap ${this.collapsed ? 'collapsed' : ''}">
        <header><h3>${t('attrs.multi', { count: sel.length })}</h3><span class="head-actions">${this.toggleButton()}${this.closeButton()}</span></header>
        ${this.collapsed ? nothing : html`<button class="outline" @click=${() => ed.deleteSelected()}>${icons.trash} ${t('toolbar.delete')}</button>`}
      </div>`;
    }
    const ref = sel[0]!;
    const layer = ed.getLayer(ref.layerId);
    const f = ed.store.getFeature(ref.layerId, ref.featureId);
    if (!layer || !f) return html``;
    const editable = layer.editable;
    // El campo de las fotos se muestra como galería, no como texto
    const photoField = ed.getPhotoField();
    return html`<div class="wrap ${this.collapsed ? 'collapsed' : ''}">
      <header>
        <h3>${t('attrs.title')} · ${layer.name}</h3>
        <span class="head-actions">
          <span class="badge ${f.status}" title=${t('attrs.status')}>${f.status === 'original' ? nothing : statusLabel(f.status)}</span>
          ${this.toggleButton()}${this.closeButton()}
        </span>
      </header>
      ${this.collapsed
        ? nothing
        : html`${this.geometryInfo(f)}
            ${this.dictation && editable && layer.fields.some((fd) => fd.name !== photoField || fd.type !== 'string')
              ? html`<me-dictation
                  .editor=${ed}
                  .controller=${this.dictation}
                  .featureRef=${ref}
                  @me-dictated=${(e: CustomEvent<{ ref: FeatureRef; fields: string[] }>) => (this.dictated = { key: `${e.detail.ref.layerId}/${e.detail.ref.featureId}`, fields: e.detail.fields })}
                ></me-dictation>`
              : nothing}
            <form @submit=${(e: Event) => e.preventDefault()}>
              ${layer.fields.filter((fd) => fd.name !== photoField || fd.type !== 'string').map(
                (fd) => html`<label class=${this.dictated?.key === `${ref.layerId}/${ref.featureId}` && this.dictated.fields.includes(fd.name) ? 'dictated' : ''} title="${fd.name} (${typeLabel(fd.type)})">${fd.name}</label>
                  ${fieldInput(fd, f.properties[fd.name], (v) => ed.setFeatureProperties(ref.layerId, ref.featureId, { [fd.name]: v }), !editable)}`,
              )}
            </form>
            <me-feature-photos .editor=${ed} .featureRef=${ref}></me-feature-photos>
            ${editable ? this.renderAddField(layer) : nothing}`}
    </div>`;
  }

  private toggleButton() {
    return this.collapsible
      ? html`<button class="icon" title=${t(this.collapsed ? 'attrs.show' : 'attrs.hide')} aria-label=${t(this.collapsed ? 'attrs.show' : 'attrs.hide')} aria-expanded=${!this.collapsed} @click=${() => this.fire('me-toggle-attributes')}>
          ${this.collapsed ? icons.up : icons.down}
        </button>`
      : nothing;
  }

  private closeButton() {
    return this.dismissible
      ? html`<button class="icon" title=${t('attrs.close')} aria-label=${t('attrs.close')} @click=${() => this.fire('me-close-attributes')}>${icons.close}</button>`
      : nothing;
  }

  private geometryInfo(f: EditorFeature) {
    if (!f.geometry) return html`<p class="meta muted">${t('attrs.noGeometry')}</p>`;
    const n = getVertices(f.geometry).length;
    const z = hasZ(f.geometry);
    const zs = z ? getVertices(f.geometry).map((v) => v.coord[2]!).filter(Number.isFinite) : [];
    const zText = zs.length ? ` · Z ${Math.min(...zs).toFixed(2)}–${Math.max(...zs).toFixed(2)}` : '';
    const area = areaM2(f.geometry);
    const length = lengthOf(f.geometry);
    const sizeText = area > 0 ? ` · ${formatArea(area)}` : length > 0 ? ` · ${formatLength(length)}` : '';
    return html`<p class="meta muted">${f.geometry.type} · ${t('vertices.count', { count: n })}${sizeText}${zText}</p>`;
  }

  private renderAddField(layer: LayerInfo) {
    if (!this.addingField) {
      return html`<div class="add"><button class="outline" @click=${() => (this.addingField = true)}>${icons.plus} ${t('attrs.addField')}</button></div>`;
    }
    return html`<div class="add">
      <input placeholder=${t('attrs.fieldName')} aria-label=${t('attrs.fieldName')} />
      <select aria-label=${t('attrs.fieldType')}>
        ${FIELD_TYPES.map((k) => html`<option value=${k}>${typeLabel(k)}</option>`)}
      </select>
      <button
        class="primary"
        @click=${() => {
          const name = this.renderRoot.querySelector<HTMLInputElement>('.add input')!.value.trim();
          const type = this.renderRoot.querySelector<HTMLSelectElement>('.add select')!.value as FieldType;
          if (!name) return;
          if (layer.fields.some((f) => f.name === name)) {
            this.editor!.message('warning', t('attrs.fieldExists', { name }));
            return;
          }
          this.editor!.setLayerFields(layer.id, [...layer.fields, { name, type }]);
          this.addingField = false;
        }}
      >
        Añadir
      </button>
      <button @click=${() => (this.addingField = false)}>${t('common.cancel')}</button>
    </div>`;
  }
}

/** Tabla de atributos de la capa activa, con edición en línea y paginación. */
type CalcKind = FieldCalcSource['kind'];
const CALC_KINDS: CalcKind[] = ['value', 'field', 'length', 'area', 'zmin', 'zmax', 'vertices'];

/**
 * Tabla de atributos de la capa activa: búsqueda, filtros (selección, cambios, vista del mapa),
 * orden por columnas, seleccionar las filas filtradas y calcular un campo en varias filas a la vez.
 */
export class MeAttributeTable extends EditorConsumer {
  static override properties = {
    ...EditorConsumer.properties,
    page: { state: true },
    filter: { state: true },
    editing: { state: true },
    query: { state: true },
    sortField: { state: true },
    sortDir: { state: true },
    calcOpen: { state: true },
    calc: { state: true },
  };
  declare page: number;
  declare filter: 'all' | 'selected' | 'changes' | 'extent';
  declare editing: string | null;
  /** Texto buscado en cualquier campo. */
  declare query: string;
  declare sortField: string | null;
  declare sortDir: SortDir;
  /** Panel «Calcular campo» abierto. */
  declare calcOpen: boolean;
  declare calc: { field: string; target: 'selected' | 'rows'; kind: CalcKind; value: unknown; source: string; decimals: number };
  private pageSize = 100;
  private offMove: (() => void) | null = null;

  static override styles = [
    theme,
    controls,
    css`
      :host {
        display: flex;
        flex-direction: column;
        min-height: 0;
        min-width: 0;
      }
      header {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 6px 10px;
        border-bottom: 1px solid var(--me-border);
        flex-wrap: wrap;
      }
      header h3 {
        min-width: 0;
      }
      header .spacer {
        flex: 1;
      }
      .search {
        position: relative;
        display: inline-flex;
        align-items: center;
        flex: 0 1 200px;
        min-width: 120px;
      }
      .search input {
        width: 100%;
        padding-right: 28px;
      }
      .search button {
        position: absolute;
        right: 2px;
        width: 26px;
        height: 26px;
        min-width: 0;
        padding: 0;
        border: none;
        background: none;
      }
      .calc {
        display: flex;
        flex-wrap: wrap;
        align-items: end;
        gap: 8px;
        padding: 8px 10px;
        border-bottom: 1px solid var(--me-border);
        background: var(--me-bg-alt);
      }
      .calc label {
        display: flex;
        flex-direction: column;
        gap: 2px;
        font-size: 12px;
        color: var(--me-fg-muted);
        min-width: 0;
      }
      .calc label > * {
        font-size: 14px;
        color: var(--me-fg);
      }
      .calc input[type='number'] {
        width: 80px;
      }
      .calc .note {
        flex-basis: 100%;
        font-size: 12px;
        color: var(--me-fg-muted);
      }
      .scroll {
        overflow: auto;
        flex: 1;
        min-height: 0;
        min-width: 0;
        /* Desplazamiento táctil en ambos ejes sin arrastrar la página ni el mapa */
        -webkit-overflow-scrolling: touch;
        overscroll-behavior: contain;
        touch-action: pan-x pan-y;
      }
      table {
        border-collapse: collapse;
        width: max-content;
        min-width: 100%;
      }
      th,
      td {
        border-bottom: 1px solid var(--me-border);
        padding: 3px 8px;
        text-align: left;
        white-space: nowrap;
        max-width: 260px;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      th {
        position: sticky;
        top: 0;
        background: var(--me-bg-alt);
        font-weight: 600;
        z-index: 1;
        padding: 0;
      }
      th button.sort {
        all: unset;
        box-sizing: border-box;
        display: flex;
        align-items: baseline;
        gap: 4px;
        width: 100%;
        min-height: 32px;
        padding: 6px 8px;
        cursor: pointer;
        font-weight: 600;
      }
      th button.sort:focus-visible {
        outline: 2px solid var(--me-primary);
        outline-offset: -2px;
      }
      th .arrow {
        color: var(--me-primary);
      }
      th small {
        font-weight: normal;
        color: var(--me-fg-muted);
      }
      tr.selected td {
        background: color-mix(in srgb, #ffb400 25%, transparent);
      }
      tr:hover td {
        background: var(--me-bg-alt);
      }
      td.status {
        width: 1%;
      }
      td input {
        width: 100%;
        min-width: 80px;
      }
    `,
  ];

  constructor() {
    super();
    this.page = 0;
    this.filter = 'all';
    this.editing = null;
    this.query = '';
    this.sortField = null;
    this.sortDir = 'asc';
    this.calcOpen = false;
    this.calc = { field: '', target: 'selected', kind: 'value', value: null, source: '', decimals: 2 };
    this.watch = ['active-layer-changed', 'features-changed', 'selection-changed', 'layers-changed'];
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.offMove?.();
    this.offMove = null;
  }

  /** Con el filtro «En la vista», la tabla sigue al mapa. */
  private followMap(on: boolean): void {
    this.offMove?.();
    this.offMove = null;
    const map = this.editor?.map;
    if (!on || !map) return;
    const fn = () => this.requestUpdate();
    map.on('moveend', fn);
    this.offMove = () => map.off('moveend', fn);
  }

  /** Filas de la capa con el filtro, la búsqueda y el orden actuales. */
  private rows(layer: LayerInfo, selected: ReadonlySet<string>): readonly Readonly<EditorFeature>[] {
    const ed = this.editor!;
    let rows = ed.store.getFeatures(layer.id, { includeDeleted: this.filter === 'changes' });
    if (this.filter === 'selected') rows = rows.filter((f) => selected.has(f.id));
    if (this.filter === 'changes') rows = rows.filter((f) => f.status !== 'original');
    if (this.filter === 'extent') {
      const b = ed.map.getBounds();
      const bounds = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()] as const;
      rows = rows.filter((f) => intersectsBounds(f.geometry, bounds));
    }
    if (this.query.trim()) rows = searchRows(rows, layer.fields, this.query);
    const sortField = layer.fields.find((f) => f.name === this.sortField);
    if (sortField) rows = sortRows(rows, sortField, this.sortDir);
    return [...rows];
  }

  /** Orden al tocar una columna: ascendente → descendente → sin orden. */
  private toggleSort(name: string): void {
    if (this.sortField !== name) [this.sortField, this.sortDir] = [name, 'asc'];
    else if (this.sortDir === 'asc') this.sortDir = 'desc';
    else this.sortField = null;
    this.page = 0;
  }

  override render() {
    const ed = this.editor;
    const layerId = ed?.getActiveLayerId();
    const layer = layerId ? ed!.getLayer(layerId) : null;
    if (!ed || !layer) return html`<header><h3>${t('table.title')}</h3><span class="muted">${t('table.noLayer')}</span></header>`;
    const selected = new Set(ed.getSelection().filter((r) => r.layerId === layer.id).map((r) => r.featureId));
    const rows = this.rows(layer, selected);
    const pages = Math.max(1, Math.ceil(rows.length / this.pageSize));
    const page = Math.min(this.page, pages - 1);
    const slice = rows.slice(page * this.pageSize, (page + 1) * this.pageSize);
    const live = rows.filter((f) => f.status !== 'deleted');
    return html`
      <header>
        <h3>${layer.name}</h3>
        <span class="muted" role="status">${t('table.rows', { count: rows.length })}</span>
        <span class="search">
          <input
            type="search"
            enterkeyhint="search"
            placeholder=${t('table.search')}
            aria-label=${t('table.search')}
            .value=${this.query}
            @input=${(e: Event) => ((this.query = (e.target as HTMLInputElement).value), (this.page = 0))}
          />
          ${this.query ? html`<button class="icon" title=${t('table.search.clear')} aria-label=${t('table.search.clear')} @click=${() => ((this.query = ''), (this.page = 0))}>${icons.close}</button>` : nothing}
        </span>
        <select
          aria-label=${t('table.filter')}
          .value=${this.filter}
          @change=${(e: Event) => {
            this.filter = (e.target as HTMLSelectElement).value as never;
            this.page = 0;
            this.followMap(this.filter === 'extent');
          }}
        >
          <option value="all">${t('table.filter.all')}</option>
          <option value="selected">${t('table.filter.selected')}</option>
          <option value="changes">${t('table.filter.changes')}</option>
          <option value="extent">${t('table.filter.extent')}</option>
        </select>
        <button ?disabled=${!live.length} title=${t('table.selectRows.title')} @click=${() => ed.setSelection(live.map((f) => ({ layerId: layer.id, featureId: f.id })))}>${t('table.selectRows')}</button>
        <button
          aria-expanded=${this.calcOpen}
          ?disabled=${!layer.editable || !layer.fields.length}
          title=${layer.editable ? t('table.calc.title') : t('table.calc.readonly')}
          @click=${() => this.openCalc(layer, selected.size)}
        >
          ${t('table.calc.button')}
        </button>
        <span class="spacer"></span>
        ${pages > 1
          ? html`<button ?disabled=${page === 0} aria-label=${t('table.page.previous')} @click=${() => (this.page = page - 1)}>‹</button>
              <span>${page + 1} / ${pages}</span>
              <button ?disabled=${page >= pages - 1} aria-label=${t('table.page.next')} @click=${() => (this.page = page + 1)}>›</button>`
          : nothing}
        <button class="icon" title=${t('table.close')} aria-label=${t('table.close')} @click=${() => this.fire('me-close-table')}>${icons.close}</button>
      </header>
      ${this.calcOpen ? this.renderCalc(layer, selected, live) : nothing}
      <div class="scroll">
        <table>
          <thead>
            <tr>
              <th></th>
              ${layer.fields.map((f) => {
                const sorted = this.sortField === f.name;
                return html`<th aria-sort=${sorted ? (this.sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                  <button class="sort" title=${t('table.sort', { field: f.name })} @click=${() => this.toggleSort(f.name)}>
                    ${f.name} <small>${typeLabel(f.type)}</small>${sorted ? html`<span class="arrow" aria-hidden="true">${this.sortDir === 'asc' ? '▲' : '▼'}</span>` : nothing}
                  </button>
                </th>`;
              })}
            </tr>
          </thead>
          <tbody>
            ${slice.map((f) => this.renderRow(layer, f, selected.has(f.id)))}
          </tbody>
        </table>
      </div>
    `;
  }

  private openCalc(layer: LayerInfo, selectedCount: number): void {
    this.calcOpen = !this.calcOpen;
    if (!this.calcOpen) return;
    const field = layer.fields.some((f) => f.name === this.calc.field) ? this.calc.field : layer.fields[0]!.name;
    this.calc = { ...this.calc, field, target: selectedCount ? 'selected' : 'rows', source: layer.fields.find((f) => f.name !== field)?.name ?? field };
  }

  private renderCalc(layer: LayerInfo, selected: ReadonlySet<string>, live: readonly Readonly<EditorFeature>[]) {
    const ed = this.editor!;
    const c = this.calc;
    const target = layer.fields.find((f) => f.name === c.field) ?? layer.fields[0]!;
    const ids = c.target === 'selected' ? [...selected].filter((id) => ed.store.getFeature(layer.id, id)?.status !== 'deleted') : live.map((f) => f.id);
    const set = (patch: Partial<MeAttributeTable['calc']>) => (this.calc = { ...this.calc, ...patch });
    const measure = c.kind === 'length' || c.kind === 'area' || c.kind === 'zmin' || c.kind === 'zmax';
    const apply = () => {
      const source: FieldCalcSource = c.kind === 'value' ? { kind: 'value', value: c.value } : c.kind === 'field' ? { kind: 'field', field: c.source } : { kind: c.kind };
      const n = ed.calculateField(layer.id, ids, target.name, source, { decimals: c.decimals });
      ed.message('info', t('table.calc.done', { count: n }));
      this.calcOpen = false;
    };
    return html`<div class="calc" role="group" aria-label=${t('table.calc.title')}>
      <label
        >${t('table.calc.field')}
        <select aria-label=${t('table.calc.field')} .value=${target.name} @change=${(e: Event) => set({ field: (e.target as HTMLSelectElement).value, value: null })}>
          ${layer.fields.map((f) => html`<option value=${f.name} ?selected=${f.name === target.name}>${f.name}</option>`)}
        </select>
      </label>
      <label
        >${t('table.calc.source')}
        <select aria-label=${t('table.calc.source')} .value=${c.kind} @change=${(e: Event) => set({ kind: (e.target as HTMLSelectElement).value as CalcKind })}>
          ${CALC_KINDS.map((k) => html`<option value=${k} ?selected=${k === c.kind}>${t(`table.calc.source.${k}` as UiKey)}</option>`)}
        </select>
      </label>
      ${c.kind === 'value' ? html`<label>${t('table.calc.value')} ${fieldInput(target, c.value, (v) => set({ value: v }))}</label>` : nothing}
      ${c.kind === 'field'
        ? html`<label
            >${t('table.calc.from')}
            <select aria-label=${t('table.calc.from')} .value=${c.source} @change=${(e: Event) => set({ source: (e.target as HTMLSelectElement).value })}>
              ${layer.fields.map((f) => html`<option value=${f.name} ?selected=${f.name === c.source}>${f.name}</option>`)}
            </select>
          </label>`
        : nothing}
      ${measure && target.type !== 'integer' && target.type !== 'boolean'
        ? html`<label
            >${t('table.calc.decimals')}
            <input type="number" min="0" max="6" step="1" aria-label=${t('table.calc.decimals')} .value=${String(c.decimals)} @change=${(e: Event) => set({ decimals: Math.max(0, Math.min(6, Number((e.target as HTMLInputElement).value) || 0)) })} />
          </label>`
        : nothing}
      <label
        >${t('table.calc.target')}
        <select aria-label=${t('table.calc.target')} .value=${c.target} @change=${(e: Event) => set({ target: (e.target as HTMLSelectElement).value as 'selected' | 'rows' })}>
          <option value="selected" ?selected=${c.target === 'selected'}>${t('table.calc.target.selected', { count: [...selected].length })}</option>
          <option value="rows" ?selected=${c.target === 'rows'}>${t('table.calc.target.rows', { count: live.length })}</option>
        </select>
      </label>
      <button class="primary" ?disabled=${!ids.length} @click=${apply}>${t('table.calc.apply', { count: ids.length })}</button>
      <button @click=${() => (this.calcOpen = false)}>${t('common.cancel')}</button>
      <span class="note">${t('table.calc.note')}</span>
    </div>`;
  }

  private renderRow(layer: LayerInfo, f: Readonly<EditorFeature>, isSelected: boolean) {
    const ed = this.editor!;
    const ref = { layerId: layer.id, featureId: f.id };
    return html`<tr
      class=${isSelected ? 'selected' : ''}
      @click=${(e: MouseEvent) => {
        if (f.status === 'deleted') return;
        const sel = ed.getSelection();
        if (e.shiftKey || e.ctrlKey || e.metaKey || ed.isAdditiveSelection()) {
          const has = sel.some((r) => r.layerId === ref.layerId && r.featureId === ref.featureId);
          ed.setSelection(has ? sel.filter((r) => r.layerId !== ref.layerId || r.featureId !== ref.featureId) : [...sel, ref]);
        } else ed.setSelection([ref]);
      }}
      @dblclick=${() => this.zoomTo(f)}
    >
      <td class="status">${f.status !== 'original' ? html`<span class="badge ${f.status}">${statusLabel(f.status)}</span>` : nothing}</td>
      ${layer.fields.map((fd) => {
        const key = `${f.id}:${fd.name}`;
        const v = f.properties[fd.name];
        if (this.editing === key && layer.editable && f.status !== 'deleted') {
          return html`<td @click=${(e: Event) => e.stopPropagation()}>
            ${fieldInput(fd, v, (nv) => {
              ed.setFeatureProperties(layer.id, f.id, { [fd.name]: nv });
              this.editing = null;
            })}
          </td>`;
        }
        return html`<td title=${v == null ? '' : String(v)} @dblclick=${(e: Event) => (e.stopPropagation(), (this.editing = key))}>
          ${v === true ? t('common.yes') : v === false ? t('common.no') : v == null ? '' : String(v)}
        </td>`;
      })}
    </tr>`;
  }

  protected override updated(): void {
    const input = this.renderRoot.querySelector<HTMLInputElement>('td input');
    if (input && document.activeElement !== input && !input.matches(':focus')) input.focus();
  }

  private zoomTo(f: Readonly<EditorFeature>) {
    const vs = f.geometry ? getVertices(f.geometry) : [];
    if (!vs.length) return;
    const xs = vs.map((v) => v.coord[0]!);
    const ys = vs.map((v) => v.coord[1]!);
    this.editor!.map.fitBounds([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], { padding: 80, maxZoom: 18, duration: 500 });
  }
}
