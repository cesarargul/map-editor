import { css, html, nothing } from 'lit';
import { chooseInfoFormat, flattenWmsLayers, orderInfoFormats, webMercatorCode, type WmsCapabilities, type WmsLayer } from '@map-editor/core';
import { EditorConsumer } from '../base.js';
import { icons } from '../icons.js';
import { controls, theme } from '../styles.js';
import { t } from '../i18n/index.js';

/** Servicios de ejemplo (IGN y Catastro). */
export const WMS_EXAMPLES: Array<{ title: string; url: string }> = [
  { title: 'IGN Base', url: 'https://www.ign.es/wms-inspire/ign-base' },
  { title: 'PNOA (ortofoto)', url: 'https://www.ign.es/wms-inspire/pnoa-ma' },
  { title: 'Unidades administrativas', url: 'https://www.ign.es/wms-inspire/unidades-administrativas' },
  { title: 'Catastro', url: 'https://ovc.catastro.meh.es/cartografia/INSPIRE/spadgcwms.aspx' },
];

const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Diálogo «Añadir servicio WMS»: URL, conexión (directa o por el proxy) y elección de capas. */
export class MeWmsDialog extends EditorConsumer {
  static override properties = {
    ...EditorConsumer.properties,
    url: { state: true },
    caps: { state: true },
    useProxy: { state: true },
    error: { state: true },
    connecting: { state: true },
    selected: { state: true },
    filter: { state: true },
    format: { state: true },
    initialUrl: { attribute: false },
    initialLayer: { attribute: false },
  };
  declare url: string;
  declare caps: WmsCapabilities | null;
  declare useProxy: boolean;
  declare error: string;
  declare connecting: boolean;
  declare selected: Set<string>;
  declare filter: string;
  declare format: string;
  /** URL con la que se abre (p. ej. desde el catálogo): se conecta al abrir. */
  declare initialUrl: string;
  /** Capa que se deja elegida al conectar. */
  declare initialLayer: string;

  static override styles = [
    theme,
    controls,
    css`
      :host {
        position: absolute;
        inset: 0;
        /* Flex (no grid): así el max-height del diálogo se resuelve y su contenido hace scroll */
        display: flex;
        align-items: center;
        justify-content: center;
        background: rgba(0, 0, 0, 0.35);
        z-index: 20;
        padding: 16px;
      }
      .dialog {
        width: min(640px, 100%);
        max-height: 100%;
        min-height: 0;
        display: flex;
        flex-direction: column;
        padding: 16px;
        gap: 10px;
      }
      header {
        display: flex;
        justify-content: space-between;
        align-items: center;
      }
      h2 {
        font-size: 16px;
        margin: 0;
      }
      form {
        display: flex;
        gap: 6px;
      }
      form input {
        flex: 1;
        min-width: 0;
      }
      .examples {
        display: flex;
        flex-wrap: wrap;
        gap: 4px 6px;
        align-items: center;
        font-size: 12px;
      }
      .examples button {
        padding: 2px 8px;
        font-size: 12px;
      }
      .error {
        color: var(--me-deleted);
        margin: 0;
      }
      .service {
        margin: 0;
      }
      .service small {
        display: block;
        color: var(--me-fg-muted);
      }
      ul {
        list-style: none;
        margin: 0;
        padding: 0;
        overflow: auto;
        flex: 1;
        min-height: 120px;
        border: 1px solid var(--me-border);
        border-radius: 6px;
      }
      li {
        padding: 4px 8px;
        border-bottom: 1px solid var(--me-border);
      }
      li label {
        display: flex;
        gap: 8px;
        align-items: flex-start;
      }
      li small {
        display: block;
        color: var(--me-fg-muted);
      }
      li.group {
        font-weight: 600;
        background: var(--me-bg-alt);
      }
      li.disabled {
        opacity: 0.6;
      }
      .opts {
        display: flex;
        gap: 10px;
        align-items: center;
        flex-wrap: wrap;
      }
      footer {
        display: flex;
        justify-content: flex-end;
        gap: 8px;
      }
    `,
  ];

  constructor() {
    super();
    this.url = '';
    this.caps = null;
    this.useProxy = false;
    this.error = '';
    this.connecting = false;
    this.selected = new Set();
    this.filter = '';
    this.format = 'image/png';
    this.initialUrl = '';
    this.initialLayer = '';
  }

  override firstUpdated(): void {
    if (this.initialUrl) {
      this.url = this.initialUrl;
      void this.connect();
    }
  }

  override render() {
    if (!this.editor) return nothing;
    const n = this.selected.size;
    return html`<div class="dialog panel" role="dialog" aria-modal="true" aria-label=${t('layers.addWms')} @keydown=${(e: KeyboardEvent) => e.key === 'Escape' && this.close()}>
      <header>
        <h2>${t('layers.addWms')}</h2>
        <button class="icon" aria-label=${t('common.close')} @click=${this.close}>${icons.close}</button>
      </header>
      <form
        @submit=${(e: Event) => {
          e.preventDefault();
          void this.connect();
        }}
      >
        <input
          type="url"
          inputmode="url"
          placeholder="https://servidor/wms"
          aria-label=${t('service.url', { kind: 'WMS' })}
          .value=${this.url}
          @input=${(e: Event) => (this.url = (e.target as HTMLInputElement).value)}
        />
        <button class="primary" type="submit" ?disabled=${!this.url.trim() || this.connecting}>${t(this.connecting ? 'service.connecting' : 'service.connect')}</button>
      </form>
      <div class="examples">
        <span class="muted">${t('service.examples')}</span>
        ${WMS_EXAMPLES.map(
          (x) => html`<button
            class="outline"
            @click=${() => {
              this.url = x.url;
              void this.connect();
            }}
          >
            ${x.title}
          </button>`,
        )}
      </div>
      ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing} ${this.caps ? this.renderCapabilities(this.caps) : nothing}
      <footer>
        <button class="outline" @click=${this.close}>${t('common.cancel')}</button>
        <button class="primary" ?disabled=${!n} @click=${this.add}>${icons.plus} ${t('service.addLayers', { count: n })}</button>
      </footer>
    </div>`;
  }

  private renderCapabilities(c: WmsCapabilities) {
    const q = fold(this.filter.trim());
    const rows = flattenWmsLayers(c.layers).filter(({ layer }) => !q || fold(`${layer.title} ${layer.name ?? ''} ${layer.abstract}`).includes(q));
    const formats = c.formats.filter((f) => /png|jpe?g|gif|webp/i.test(f));
    return html`<p class="service">
        <strong>${c.title}</strong>
        <small>WMS ${c.version}${this.useProxy ? ` · ${t('service.viaProxy')}` : ''}${c.abstract ? ` · ${c.abstract.slice(0, 160)}` : ''}</small>
      </p>
      <div class="opts">
        <input type="search" placeholder=${t('service.filter')} aria-label=${t('service.filter.label')} .value=${this.filter} @input=${(e: Event) => (this.filter = (e.target as HTMLInputElement).value)} />
        ${formats.length > 1
          ? html`<label
              >${t('export.format')}
              <select aria-label=${t('service.imageFormat')} @change=${(e: Event) => (this.format = (e.target as HTMLSelectElement).value)}>
                ${formats.map((f) => html`<option value=${f} ?selected=${f === this.format}>${f}</option>`)}
              </select></label
            >`
          : nothing}
      </div>
      <ul aria-label=${t('service.layers')}>
        ${rows.map(({ layer, depth }) => this.renderLayer(layer, depth))}
      </ul>`;
  }

  private renderLayer(l: WmsLayer, depth: number) {
    const pad = `padding-left: ${8 + depth * 16}px`;
    if (!l.name) return html`<li class="group" style=${pad}>${l.title}</li>`;
    const code = webMercatorCode(l);
    const name = l.name;
    return html`<li class=${code ? '' : 'disabled'} style=${pad}>
      <label>
        <input
          type="checkbox"
          data-layer=${name}
          ?disabled=${!code}
          .checked=${this.selected.has(name)}
          @change=${(e: Event) => {
            const s = new Set(this.selected);
            if ((e.target as HTMLInputElement).checked) s.add(name);
            else s.delete(name);
            this.selected = s;
          }}
        />
        <span>${l.title}<small>${name}${l.queryable && this.caps?.featureInfoUrl ? ` · ${t('wms.queryable')}` : ''}${code ? '' : ` · ${t('wms.noMercator')}`}</small></span>
      </label>
    </li>`;
  }

  private async connect(): Promise<void> {
    if (!this.url.trim() || this.connecting) return;
    this.connecting = true;
    this.error = '';
    this.caps = null;
    this.selected = new Set();
    try {
      const { capabilities, useProxy } = await this.editor!.connectWms(this.url);
      this.caps = capabilities;
      this.useProxy = useProxy;
      const formats = capabilities.formats;
      this.format = formats.find((f) => f === 'image/png') ?? formats.find((f) => /png/i.test(f)) ?? formats[0] ?? 'image/png';
      if (!flattenWmsLayers(capabilities.layers).some(({ layer }) => layer.name)) this.error = t('wms.noLayers');
      // Desde el catálogo: la capa queda elegida y a la vista
      const pick = this.initialLayer;
      if (pick && flattenWmsLayers(capabilities.layers).some(({ layer }) => layer.name === pick && webMercatorCode(layer))) {
        this.selected = new Set([pick]);
        this.filter = pick;
      }
      this.initialLayer = '';
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
    } finally {
      this.connecting = false;
    }
  }

  private close = () => this.fire('me-close-dialog');

  private add = () => {
    const c = this.caps;
    if (!c) return;
    const base = c.getMapUrl || this.url.trim();
    for (const { layer } of flattenWmsLayers(c.layers)) {
      if (!layer.name || !this.selected.has(layer.name)) continue;
      const crs = webMercatorCode(layer);
      if (!crs) continue;
      const legend = layer.styles[0]?.legendUrl;
      // Consulta de información (GetFeatureInfo) si la capa es consultable
      const infoFormat = layer.queryable && c.featureInfoUrl ? chooseInfoFormat(c.featureInfoFormats) : null;
      this.editor!.addWmsLayer({
        title: layer.title,
        url: base,
        version: c.version,
        layers: [layer.name],
        styles: [''],
        format: this.format,
        transparent: !/jpe?g/i.test(this.format),
        crs,
        useProxy: this.useProxy,
        serviceTitle: c.title,
        ...(layer.bbox ? { bbox: layer.bbox } : {}),
        ...(legend ? { legendUrl: legend } : {}),
        ...(infoFormat ? { infoUrl: c.featureInfoUrl!, infoFormat, infoFormats: orderInfoFormats(c.featureInfoFormats) } : {}),
      });
    }
    this.close();
  };
}
