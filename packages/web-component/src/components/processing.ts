import { css, html, nothing, svg } from 'lit';
import type { EditorEvents, EliminateMode, GeoprocessId, GeoprocessSpec, LayerInfo } from '@map-editor/core';
import { GEOPROCESSES } from '@map-editor/core';
import { EditorConsumer } from '../base.js';
import { icons } from '../icons.js';
import { controls, theme } from '../styles.js';
import { t, type UiKey } from '../i18n/index.js';
import { dialogStyles } from './dialogs.js';

/** Texto comparable: minúsculas y sin tildes. */
const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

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
  return html`<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">${fill}${a}${kind === 'clip' ? svg`<circle cx="15" cy="12" r="6" stroke-dasharray="2 2"/>` : b}</svg>`;
}

const PICTO: Record<GeoprocessId, () => unknown> = {
  buffer: () => icons.buffer,
  clip: () => venn('clip'),
  difference: () => venn('difference'),
  intersection: () => venn('intersection'),
  union: () => venn('union'),
  symdifference: () => venn('symdifference'),
  dissolve: () => icons.merge,
  convexhull: () => html`<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"
    ><path d="M4 18L7 5l10-1 4 9-6 7z" class="fill" /><circle cx="9" cy="10" r="1.2" fill="currentColor" /><circle cx="14" cy="14" r="1.2" fill="currentColor" /><circle cx="12" cy="8" r="1.2" fill="currentColor"
  /></svg>`,
  eliminate: () => html`<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"
    ><path d="M3 5h8v14H3zM13 5h8v14h-8z" /><path d="M11 5h2v14h-2z" class="fill"
  /></svg>`,
};

const BACK = html`<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 6l-6 6 6 6" /></svg>`;

interface FormState {
  input: string;
  overlay: string;
  selectedOnly: boolean;
  overlaySelectedOnly: boolean;
  distance: string;
  segments: string;
  dissolve: boolean;
  fields: string[];
  separate: boolean;
  all: boolean;
  mode: EliminateMode;
  name: string;
}

/**
 * Caja de herramientas de procesos: lista con buscador y, al elegir uno, su formulario. Se ejecuta
 * con barra de progreso y se puede cancelar.
 */
export class MeProcessingDialog extends EditorConsumer {
  static override properties = {
    ...EditorConsumer.properties,
    query: { state: true },
    current: { state: true },
    form: { state: true },
    progress: { state: true },
  };
  declare query: string;
  declare current: GeoprocessId | null;
  declare form: FormState;
  /** Fracción hecha mientras se ejecuta (`null` = parado). */
  declare progress: number | null;
  private abort: AbortController | null = null;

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
      h3 {
        margin: 8px 0 4px;
        font-size: 12px;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: var(--me-fg-muted);
      }
      ul.list {
        list-style: none;
        margin: 0;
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
      label.check {
        grid-column: 2;
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .fields {
        display: flex;
        flex-wrap: wrap;
        gap: 2px 14px;
      }
      .fields label {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        min-height: 32px;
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
    this.progress = null;
    this.form = { input: '', overlay: '', selectedOnly: false, overlaySelectedOnly: false, distance: '', segments: '32', dissolve: false, fields: [], separate: false, all: false, mode: 'boundary', name: '' };
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.abort?.abort();
  }

  /** Capas válidas como entrada (o como superposición) de un proceso. */
  private layersFor(id: GeoprocessId, role: 'input' | 'overlay'): LayerInfo[] {
    const def = GEOPROCESSES.find((p) => p.id === id)!;
    const kinds: string[] = role === 'input' ? def.input : (def.overlay ?? []);
    return this.editor!.getLayers()
      .slice()
      .reverse()
      .filter((l) => l.geometryKind === 'Mixed' || kinds.includes(l.geometryKind))
      .filter((l) => (id === 'eliminate' ? l.editable && l.visible : true));
  }

  private selectedIn(layerId: string): number {
    return this.editor!.getSelection().filter((r) => r.layerId === layerId).length;
  }

  private open(id: GeoprocessId) {
    const ed = this.editor!;
    const inputs = this.layersFor(id, 'input');
    const active = ed.getActiveLayerId();
    const input = inputs.find((l) => l.id === active)?.id ?? inputs[0]?.id ?? '';
    const overlay = this.layersFor(id, 'overlay').find((l) => l.id !== input)?.id ?? '';
    this.form = { ...this.form, input, overlay, selectedOnly: false, overlaySelectedOnly: false, fields: [], name: '' };
    this.current = id;
  }

  private set(patch: Partial<FormState>) {
    this.form = { ...this.form, ...patch };
  }

  override render() {
    const ed = this.editor;
    if (!ed) return nothing;
    const id = this.current;
    const title = id ? t(`process.${id}` as UiKey) : t('process.title');
    return html`<div class="dialog panel" role="dialog" aria-modal="true" aria-label=${title} @keydown=${(e: KeyboardEvent) => e.key === 'Escape' && this.close()}>
      <header>
        <h2>
          ${id && this.progress === null
            ? html`<button class="icon back" aria-label=${t('process.back')} title=${t('process.back')} @click=${() => (this.current = null)}>${BACK}</button>`
            : nothing}${title}
        </h2>
        <button class="icon" aria-label=${t('common.close')} @click=${this.close}>${icons.close}</button>
      </header>
      ${id ? this.renderForm(id) : this.renderList()}
    </div>`;
  }

  private renderList() {
    const q = fold(this.query.trim());
    const items = GEOPROCESSES.filter((p) => !q || fold(`${t(`process.${p.id}` as UiKey)} ${t(`process.${p.id}.desc` as UiKey)} ${p.id}`).includes(q));
    return html`<input
        class="search"
        type="search"
        aria-label=${t('process.search')}
        placeholder=${t('process.search')}
        .value=${this.query}
        @input=${(e: Event) => (this.query = (e.target as HTMLInputElement).value)}
      />
      <h3>${t('process.group.geoprocessing')}</h3>
      ${items.length
        ? html`<ul class="list">
            ${items.map(
              (p) => html`<li>
                <button class="outline" data-process=${p.id} @click=${() => this.open(p.id)}>
                  <span class="picto">${PICTO[p.id]()}</span>
                  <span><strong>${t(`process.${p.id}` as UiKey)}</strong><small>${t(`process.${p.id}.desc` as UiKey)}</small></span>
                </button>
              </li>`,
            )}
          </ul>`
        : html`<p class="muted">${t('process.none')}</p>`}`;
  }

  private renderForm(id: GeoprocessId) {
    const ed = this.editor!;
    const f = this.form;
    const def = GEOPROCESSES.find((p) => p.id === id)!;
    const inputs = this.layersFor(id, 'input');
    const overlays = def.overlay ? this.layersFor(id, 'overlay') : [];
    const inputLayer = ed.getLayer(f.input);
    const running = this.progress !== null;
    const value = (e: Event) => (e.target as HTMLInputElement | HTMLSelectElement).value;
    const checked = (e: Event) => (e.target as HTMLInputElement).checked;
    const layerSelect = (elId: string, label: string, list: LayerInfo[], selected: string, on: (v: string) => void) =>
      html`<label for=${elId}>${label}</label>
        <select id=${elId} ?disabled=${running} @change=${(e: Event) => on(value(e))}>
          ${list.map((l) => html`<option value=${l.id} ?selected=${l.id === selected}>${l.name}</option>`)}
        </select>`;
    const selCheck = (layerId: string, v: boolean, on: (v: boolean) => void) => {
      const n = layerId ? this.selectedIn(layerId) : 0;
      return html`<label class="check"><input type="checkbox" .checked=${v && n > 0} ?disabled=${!n || running} @change=${(e: Event) => on(checked(e))} /> ${t('process.selectedOnly', { count: n })}</label>`;
    };
    if (!inputs.length) {
      return html`<p class="desc">${t(`process.${id}.desc` as UiKey)}</p>
        <p>${t(id === 'eliminate' ? 'process.noEditablePolygons' : def.input.length === 1 ? 'process.noPolygonLayers' : 'process.noLayers')}</p>
        <footer><button class="outline" @click=${() => (this.current = null)}>${t('process.back')}</button></footer>`;
    }
    const canRun = !!f.input && (!def.overlay || !!f.overlay) && (id !== 'eliminate' || this.selectedIn(f.input) > 0);
    return html`<p class="desc">${t(`process.${id}.desc` as UiKey)}</p>
      <form
        class="grid"
        @submit=${(e: Event) => {
          e.preventDefault();
          void this.run();
        }}
      >
        ${layerSelect('input', t(def.overlay ? 'process.input' : 'process.layer'), inputs, f.input, (input) => this.set({ input, fields: [] }))}
        ${id !== 'eliminate' ? selCheck(f.input, f.selectedOnly, (selectedOnly) => this.set({ selectedOnly })) : nothing}
        ${def.overlay
          ? html`${overlays.length
              ? layerSelect('overlay', t('process.overlay'), overlays, f.overlay, (overlay) => this.set({ overlay }))
              : html`<span></span><p class="hint">${t('process.noPolygonLayers')}</p>`}
            ${f.overlay ? selCheck(f.overlay, f.overlaySelectedOnly, (overlaySelectedOnly) => this.set({ overlaySelectedOnly })) : nothing}`
          : nothing}
        ${id === 'buffer'
          ? html`<label for="dist">${t('numeric.distance')}</label>
              <input id="dist" type="text" inputmode="decimal" autocomplete="off" placeholder=${t('buffer.placeholder')} .value=${f.distance} ?disabled=${running} @input=${(e: Event) => this.set({ distance: value(e) })} />
              <label for="seg">${t('buffer.segments')}</label>
              <input id="seg" type="text" inputmode="numeric" .value=${f.segments} ?disabled=${running} @input=${(e: Event) => this.set({ segments: value(e) })} />
              <label class="check"><input type="checkbox" .checked=${f.dissolve} ?disabled=${running} @change=${(e: Event) => this.set({ dissolve: checked(e) })} /> ${t('buffer.dissolve')}</label>`
          : nothing}
        ${id === 'dissolve'
          ? html`<span class="full">${t('process.dissolve.fields')}</span>
              <div class="fields full" role="group" aria-label=${t('process.dissolve.fields')}>
                ${(inputLayer?.fields ?? []).map(
                  (fd) => html`<label
                    ><input
                      type="checkbox"
                      .checked=${f.fields.includes(fd.name)}
                      ?disabled=${running}
                      @change=${(e: Event) => this.set({ fields: checked(e) ? [...f.fields, fd.name] : f.fields.filter((n) => n !== fd.name) })}
                    />
                    ${fd.name}</label
                  >`,
                )}
              </div>
              <p class="hint full muted">${t('process.dissolve.hint')}</p>
              <label class="check"><input type="checkbox" .checked=${f.separate} ?disabled=${running} @change=${(e: Event) => this.set({ separate: checked(e) })} /> ${t('process.dissolve.separate')}</label>`
          : nothing}
        ${id === 'convexhull'
          ? html`<label class="check"><input type="checkbox" .checked=${f.all} ?disabled=${running} @change=${(e: Event) => this.set({ all: checked(e) })} /> ${t('process.convexhull.all')}</label>`
          : nothing}
        ${id === 'eliminate'
          ? html`<span></span><p class="hint muted">${t('process.eliminate.selected', { count: this.selectedIn(f.input) })}</p>
              <label for="mode">${t('process.eliminate.mode')}</label>
              <select id="mode" ?disabled=${running} @change=${(e: Event) => this.set({ mode: value(e) as EliminateMode })}>
                ${(['boundary', 'largest', 'smallest'] as const).map((m) => html`<option value=${m} ?selected=${f.mode === m}>${t(`process.eliminate.mode.${m}`)}</option>`)}
              </select>`
          : html`<label for="name">${t('process.outputName')}</label>
              <input id="name" type="text" autocomplete="off" placeholder=${t('process.outputName.auto')} .value=${f.name} ?disabled=${running} @input=${(e: Event) => this.set({ name: value(e) })} />`}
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
          : html`<button class="outline" @click=${() => (this.current = null)}>${t('process.back')}</button>
              <button class="primary" ?disabled=${!canRun} @click=${() => void this.run()}>${t('process.run')}</button>`}
      </footer>`;
  }

  private spec(): GeoprocessSpec | null {
    const f = this.form;
    const id = this.current!;
    const common = { input: f.input, selectedOnly: f.selectedOnly && this.selectedIn(f.input) > 0, ...(f.name.trim() ? { name: f.name.trim() } : {}) };
    switch (id) {
      case 'buffer': {
        const distance = Number.parseFloat(f.distance.replace(',', '.'));
        if (!Number.isFinite(distance) || distance === 0) {
          this.editor!.message('warning', t('offset.invalid'));
          return null;
        }
        return { id, ...common, distance, segments: Number.parseInt(f.segments, 10) || 32, dissolve: f.dissolve };
      }
      case 'clip':
      case 'difference':
      case 'intersection':
      case 'union':
      case 'symdifference':
        return { id, ...common, overlay: f.overlay, overlaySelectedOnly: f.overlaySelectedOnly && this.selectedIn(f.overlay) > 0 };
      case 'dissolve':
        return { id, ...common, fields: f.fields, separate: f.separate };
      case 'convexhull':
        return { id, ...common, all: f.all };
      case 'eliminate':
        return { id, input: f.input, mode: f.mode };
    }
  }

  private async run(): Promise<void> {
    if (this.progress !== null) return;
    const spec = this.spec();
    if (!spec) return;
    this.abort = new AbortController();
    this.progress = 0;
    try {
      const res = await this.editor!.runGeoprocess(spec, { signal: this.abort.signal, onProgress: (p) => (this.progress = p) });
      if (res) this.close();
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
