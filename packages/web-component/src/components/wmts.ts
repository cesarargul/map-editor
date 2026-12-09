import { css, html, nothing } from 'lit';
import { chooseInfoFormat, layerMercatorGrid, wmtsInfoTemplate, wmtsTemplate, type WmtsCapabilities, type WmtsLayer } from '@map-editor/core';
import { EditorConsumer } from '../base.js';
import { icons } from '../icons.js';
import { controls, theme } from '../styles.js';
import { t } from '../i18n/index.js';

/** Servicios WMTS de ejemplo (IGN). */
export const WMTS_EXAMPLES: Array<{ title: string; url: string }> = [
  { title: 'IGN Base', url: 'https://www.ign.es/wmts/ign-base' },
  { title: 'PNOA (ortofoto)', url: 'https://www.ign.es/wmts/pnoa-ma' },
  { title: 'Mapa ráster IGN', url: 'https://www.ign.es/wmts/mapa-raster' },
];

const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Diálogo «Añadir servicio WMTS»: URL, conexión (directa o por el proxy) y elección de capas. */
export class MeWmtsDialog extends EditorConsumer {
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
  declare caps: WmtsCapabilities | null;
  declare useProxy: boolean;
  declare error: string;
  declare connecting: boolean;
  declare selected: Set<string>;
  declare filter: string;
  /** Formato elegido (vacío: el preferido de cada capa). */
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
      .service small,
      li small {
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
    this.format = '';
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
    return html`<div class="dialog panel" role="dialog" aria-modal="true" aria-label=${t('layers.addWmts')} @keydown=${(e: KeyboardEvent) => e.key === 'Escape' && this.close()}>
      <header>
        <h2>${t('layers.addWmts')}</h2>
        <button class="icon" aria-label=${t('common.close')} @click=${this.close}>${icons.close}</button>
      </header>
      <form
        @submit=${(e: Event) => {
          e.preventDefault();
          void this.connect();
        }}
      >
        <input type="url" inputmode="url" placeholder="https://servidor/wmts" aria-label=${t('service.url', { kind: 'WMTS' })} .value=${this.url} @input=${(e: Event) => (this.url = (e.target as HTMLInputElement).value)} />
        <button class="primary" type="submit" ?disabled=${!this.url.trim() || this.connecting}>${t(this.connecting ? 'service.connecting' : 'service.connect')}</button>
      </form>
      <div class="examples">
        <span class="muted">${t('service.examples')}</span>
        ${WMTS_EXAMPLES.map(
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

  private renderCapabilities(c: WmtsCapabilities) {
    const q = fold(this.filter.trim());
    const rows = c.layers.filter((l) => !q || fold(`${l.title} ${l.identifier} ${l.abstract}`).includes(q));
    const formats = [...new Set(c.layers.flatMap((l) => l.formats))].filter((f) => /png|jpe?g|gif|webp/i.test(f));
    return html`<p class="service">
        <strong>${c.title}</strong>
        <small>WMTS · ${t('wmts.layerCount', { count: c.layers.length })}${this.useProxy ? ` · ${t('service.viaProxy')}` : ''}${c.abstract ? ` · ${c.abstract.slice(0, 160)}` : ''}</small>
      </p>
      <div class="opts">
        <input type="search" placeholder=${t('service.filter')} aria-label=${t('service.filter.label')} .value=${this.filter} @input=${(e: Event) => (this.filter = (e.target as HTMLInputElement).value)} />
        ${formats.length > 1
          ? html`<label
              >${t('export.format')}
              <select aria-label=${t('service.imageFormat')} @change=${(e: Event) => (this.format = (e.target as HTMLSelectElement).value)}>
                <option value="" ?selected=${!this.format}>${t('wmts.eachLayerFormat')}</option>
                ${formats.map((f) => html`<option value=${f} ?selected=${f === this.format}>${f}</option>`)}
              </select></label
            >`
          : nothing}
      </div>
      <ul aria-label=${t('service.layers')}>
        ${rows.map((l) => this.renderLayer(c, l))}
      </ul>`;
  }

  private renderLayer(c: WmtsCapabilities, l: WmtsLayer) {
    const ok = !!layerMercatorGrid(c, l);
    const id = l.identifier;
    return html`<li class=${ok ? '' : 'disabled'}>
      <label>
        <input
          type="checkbox"
          data-layer=${id}
          ?disabled=${!ok}
          .checked=${this.selected.has(id)}
          @change=${(e: Event) => {
            const s = new Set(this.selected);
            if ((e.target as HTMLInputElement).checked) s.add(id);
            else s.delete(id);
            this.selected = s;
          }}
        />
        <span
          >${l.title}<small
            >${id}${ok ? ` · ${l.formats.join(', ')}` : ` · ${t('wmts.noMercator', { grids: l.tileMatrixSets.join(', ') || t('wmts.noGrids') })}`}</small
          ></span
        >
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
      const { capabilities, useProxy } = await this.editor!.connectWmts(this.url);
      this.caps = capabilities;
      this.useProxy = useProxy;
      this.format = '';
      if (!capabilities.layers.length) this.error = t('wmts.noLayers');
      else if (!capabilities.layers.some((l) => layerMercatorGrid(capabilities, l))) this.error = t('wmts.noMercatorLayers');
      // Desde el catálogo: la capa queda elegida y a la vista
      const pick = this.initialLayer;
      if (pick && capabilities.layers.some((l) => l.identifier === pick && layerMercatorGrid(capabilities, l))) {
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
    try {
      for (const l of c.layers) {
        if (!this.selected.has(l.identifier)) continue;
        const grid = layerMercatorGrid(c, l);
        if (!grid) continue;
        // Formato: el elegido si la capa lo tiene; si no, PNG (transparencia) o el primero
        const format = (this.format && l.formats.includes(this.format) ? this.format : null) ?? l.formats.find((f) => /png/i.test(f)) ?? l.formats[0] ?? 'image/png';
        const style = l.styles.find((s) => s.isDefault) ?? l.styles[0];
        // Consulta de información (GetFeatureInfo), si el servicio la ofrece para la capa
        const infoFormat = chooseInfoFormat([...l.infoFormats, ...l.infoResourceUrls.map((r) => r.format)]);
        const infoUrl = infoFormat ? wmtsInfoTemplate(c, l, grid, infoFormat, style?.identifier) : null;
        this.editor!.addWmtsLayer({
          title: l.title,
          template: wmtsTemplate(c, l, grid, { format, fallbackUrl: this.url.trim() }),
          layer: l.identifier,
          format,
          tileSize: grid.tileSize,
          minzoom: grid.minzoom,
          maxzoom: grid.maxzoom,
          useProxy: this.useProxy,
          serviceTitle: c.title,
          ...(l.bbox ? { bbox: l.bbox } : {}),
          ...(style?.legendUrl ? { legendUrl: style.legendUrl } : {}),
          ...(infoUrl && infoFormat ? { infoUrl, infoFormat } : {}),
        });
      }
      this.close();
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
    }
  };
}
