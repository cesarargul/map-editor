import { css, html, nothing } from 'lit';
import type { OgcService } from '@map-editor/core';
import { EditorConsumer } from '../base.js';
import { icons } from '../icons.js';
import { controls, theme } from '../styles.js';
import { t } from '../i18n/index.js';

/** Servicios OGC API Features de ejemplo. */
export const OGC_EXAMPLES: Array<{ title: string; url: string }> = [
  { title: 'IGN (API Features)', url: 'https://api-features.ign.es' },
  { title: 'Demo de pygeoapi', url: 'https://demo.pygeoapi.io/stable' },
];

const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Diálogo para cargar colecciones de un servicio OGC API Features como capas editables. */
export class MeOgcDialog extends EditorConsumer {
  static override properties = {
    ...EditorConsumer.properties,
    url: { state: true },
    service: { state: true },
    useProxy: { state: true },
    error: { state: true },
    working: { state: true },
    selected: { state: true },
    filter: { state: true },
    initialUrl: { attribute: false },
  };
  /** URL con la que conectar nada más abrir (p. ej. la sesión del conector PostGIS). */
  declare initialUrl: string;
  declare url: string;
  declare service: OgcService | null;
  declare useProxy: boolean;
  declare error: string;
  declare working: boolean;
  declare selected: Set<string>;
  declare filter: string;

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
        padding: 6px 8px;
        border-bottom: 1px solid var(--me-border);
      }
      li label {
        display: flex;
        gap: 8px;
        align-items: flex-start;
      }
      .opts {
        display: flex;
        gap: 6px 14px;
        align-items: center;
        flex-wrap: wrap;
      }
      .opts input[type='number'] {
        width: 7em;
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
    this.service = null;
    this.useProxy = false;
    this.error = '';
    this.working = false;
    this.selected = new Set();
    this.filter = '';
    this.initialUrl = '';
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
    return html`<div class="dialog panel" role="dialog" aria-modal="true" aria-label=${t('layers.ogc')} @keydown=${(e: KeyboardEvent) => e.key === 'Escape' && this.close()}>
      <header>
        <h2>${t('layers.ogc')}</h2>
        <button class="icon" aria-label=${t('common.close')} @click=${this.close}>${icons.close}</button>
      </header>
      <form
        @submit=${(e: Event) => {
          e.preventDefault();
          void this.connect();
        }}
      >
        <input type="url" inputmode="url" placeholder="https://servidor/ogc" aria-label=${t('service.url', { kind: 'OGC API Features' })} .value=${this.url} @input=${(e: Event) => (this.url = (e.target as HTMLInputElement).value)} />
        <button class="primary" type="submit" ?disabled=${!this.url.trim() || this.working}>${t(this.working && !this.service ? 'service.connecting' : 'service.connect')}</button>
      </form>
      <div class="examples">
        <span class="muted">${t('service.examples')}</span>
        ${OGC_EXAMPLES.map(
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
      ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing} ${this.service ? this.renderService(this.service) : nothing}
      <footer>
        <button class="outline" @click=${this.close}>${t('common.cancel')}</button>
        <button class="primary" ?disabled=${!n || this.working} @click=${this.load}>${icons.download} ${t('ogc.load', { count: n })}</button>
      </footer>
    </div>`;
  }

  private renderService(s: OgcService) {
    const q = fold(this.filter.trim());
    const cols = s.collections.filter((c) => !q || fold(`${c.title} ${c.id} ${c.description}`).includes(q));
    return html`<p class="service">
        <strong>${s.title}</strong>
        <small>${t('ogc.collections', { count: s.collections.length })}${this.useProxy ? ` · ${t('service.viaProxy')}` : ''}${s.description ? ` · ${s.description.slice(0, 160)}` : ''}</small>
      </p>
      <div class="opts">
        <input type="search" placeholder=${t('ogc.filter')} aria-label=${t('ogc.filter')} .value=${this.filter} @input=${(e: Event) => (this.filter = (e.target as HTMLInputElement).value)} />
        <label><input id="view" type="checkbox" /> ${t('ogc.visibleArea')}</label>
        <label>${t('ogc.max')} <input id="max" type="number" min="1" step="1" value="10000" aria-label=${t('ogc.max.label')} /></label>
      </div>
      <ul aria-label=${t('ogc.serviceCollections')}>
        ${cols.map(
          (c) => html`<li>
            <label>
              <input
                type="checkbox"
                data-collection=${c.id}
                .checked=${this.selected.has(c.id)}
                @change=${(e: Event) => {
                  const set = new Set(this.selected);
                  if ((e.target as HTMLInputElement).checked) set.add(c.id);
                  else set.delete(c.id);
                  this.selected = set;
                }}
              />
              <span>${c.title}<small>${c.id}${c.storageCrs ? ` · ${c.storageCrs}` : ''}${c.description ? ` · ${c.description.slice(0, 140)}` : ''}</small></span>
            </label>
          </li>`,
        )}
      </ul>`;
  }

  private async connect(): Promise<void> {
    if (!this.url.trim() || this.working) return;
    this.working = true;
    this.error = '';
    this.service = null;
    this.selected = new Set();
    try {
      const { service, useProxy } = await this.editor!.connectOgcFeatures(this.url);
      this.service = service;
      this.useProxy = useProxy;
      if (!service.collections.length) this.error = t('ogc.noCollections');
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
    } finally {
      this.working = false;
    }
  }

  private close = () => this.fire('me-close-dialog');

  private load = async () => {
    const s = this.service;
    if (!s) return;
    const view = this.renderRoot.querySelector<HTMLInputElement>('#view')?.checked ?? false;
    const max = Math.max(1, Number.parseInt(this.renderRoot.querySelector<HTMLInputElement>('#max')?.value ?? '', 10) || 10000);
    this.working = true;
    this.error = '';
    const loaded: string[] = [];
    try {
      for (const c of s.collections.filter((x) => this.selected.has(x.id))) {
        const l = await this.editor!.loadOgcCollection(s, c, { useProxy: this.useProxy, bbox: view ? 'view' : null, max });
        if (l) loaded.push(l.id);
      }
      this.close();
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
    } finally {
      // Varias colecciones del mismo servicio (o tablas de la misma base de datos): en un grupo con su nombre
      if (loaded.length > 1) this.editor!.createLayerGroup(s.title || new URL(s.url).hostname, loaded);
      this.working = false;
    }
  };
}
