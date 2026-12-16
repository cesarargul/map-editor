import { css, html, nothing } from 'lit';
import { searchCatalog, type CatalogHit, type ServiceCatalog } from '@map-editor/core';
import { EditorConsumer } from '../base.js';
import { icons } from '../icons.js';
import { controls, theme } from '../styles.js';
import { t } from '../i18n/index.js';

/** Catálogo publicado con el repositorio (se actualiza cada semana con GitHub Actions). */
export const DEFAULT_CATALOG_URL = 'https://raw.githubusercontent.com/cesarargul/map-editor/main/apps/demo/public/catalog.json';

const cache = new Map<string, Promise<ServiceCatalog>>();

/** Descarga el catálogo (una vez por URL mientras dura la página). */
export async function loadCatalog(url: string): Promise<ServiceCatalog> {
  let p = cache.get(url);
  if (!p) {
    p = fetch(url).then(async (res) => {
      if (!res.ok) throw new Error(t('catalog.downloadFailed', { status: String(res.status) }));
      const data = (await res.json()) as ServiceCatalog;
      if (!Array.isArray(data?.services)) throw new Error(t('catalog.invalid'));
      return data;
    });
    cache.set(url, p);
    p.catch(() => cache.delete(url));
  }
  return p;
}

/** Detalle del evento `me-open-service`: abre el diálogo WMS/WMTS con el servicio y la capa. */
export interface OpenServiceDetail {
  kind: 'wms' | 'wmts';
  url: string;
  layer?: string;
}

/** Diálogo «Catálogo de servicios»: buscador de capas WMS y WMTS de organismos públicos. */
export class MeCatalogDialog extends EditorConsumer {
  static override properties = {
    ...EditorConsumer.properties,
    catalogUrl: { attribute: false },
    catalog: { state: true },
    error: { state: true },
    query: { state: true },
    kind: { state: true },
  };
  declare catalogUrl: string;
  declare catalog: ServiceCatalog | null;
  declare error: string;
  declare query: string;
  declare kind: 'wms' | 'wmts' | null;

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
        max-height: min(640px, 100%);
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
      .search {
        display: flex;
        gap: 6px;
        flex-wrap: wrap;
      }
      .search input {
        flex: 1 1 220px;
        min-width: 0;
      }
      .kinds {
        display: flex;
        gap: 4px;
      }
      .kinds button {
        padding: 4px 10px;
      }
      .kinds button[aria-pressed='true'] {
        background: var(--me-primary);
        border-color: var(--me-primary);
        color: var(--me-primary-contrast);
      }
      .muted {
        color: var(--me-fg-muted);
        font-size: 12px;
        margin: 0;
      }
      .error {
        color: var(--me-deleted);
        margin: 0;
      }
      ul {
        list-style: none;
        margin: 0;
        padding: 0;
        overflow: auto;
        flex: 0 1 auto;
        min-height: 0;
        border: 1px solid var(--me-border);
        border-radius: 6px;
        overscroll-behavior: contain;
      }
      li {
        display: flex;
        gap: 8px;
        align-items: center;
        padding: 6px 8px;
        border-bottom: 1px solid var(--me-border);
      }
      li > span {
        flex: 1;
        min-width: 0;
        overflow-wrap: anywhere;
      }
      li small {
        display: block;
        color: var(--me-fg-muted);
      }
      .kind {
        color: var(--me-fg-muted);
        font-size: 10px;
        font-weight: 600;
        border: 1px solid var(--me-border);
        border-radius: 4px;
        padding: 0 4px;
        margin-right: 4px;
      }
      li button {
        flex: none;
      }
    `,
  ];

  constructor() {
    super();
    this.catalogUrl = DEFAULT_CATALOG_URL;
    this.catalog = null;
    this.error = '';
    this.query = '';
    this.kind = null;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    loadCatalog(this.catalogUrl || DEFAULT_CATALOG_URL).then(
      (c) => (this.catalog = c),
      (err: unknown) => (this.error = err instanceof Error ? err.message : String(err)),
    );
  }

  override firstUpdated(): void {
    this.renderRoot.querySelector<HTMLInputElement>('input[type=search]')?.focus();
  }

  override render() {
    if (!this.editor) return nothing;
    return html`<div class="dialog panel" role="dialog" aria-modal="true" aria-label=${t('layers.catalog')} @keydown=${(e: KeyboardEvent) => e.key === 'Escape' && this.close()}>
      <header>
        <h2>${t('layers.catalog')}</h2>
        <button class="icon" aria-label=${t('common.close')} @click=${this.close}>${icons.close}</button>
      </header>
      <div class="search">
        <input type="search" placeholder=${t('catalog.search')} aria-label=${t('catalog.search.label')} .value=${this.query} @input=${this.onInput} />
        <div class="kinds" role="group" aria-label=${t('catalog.kind')}>
          ${([null, 'wms', 'wmts'] as const).map((k) => html`<button class="outline" aria-pressed=${this.kind === k} @click=${() => (this.kind = k)}>${k ? k.toUpperCase() : t('catalog.all')}</button>`)}
        </div>
      </div>
      ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing} ${this.catalog ? this.renderResults(this.catalog) : this.error ? nothing : html`<p class="muted" role="status">${t('catalog.loading')}</p>`}
    </div>`;
  }

  private renderResults(catalog: ServiceCatalog) {
    const { hits, total } = searchCatalog(catalog, this.query, { kind: this.kind, limit: 100 });
    const browsing = !this.query.trim();
    const layers = catalog.services.reduce((n, s) => n + s.layers.length, 0);
    return html`<p class="muted" role="status">
        ${browsing
          ? t('catalog.summary', { services: catalog.services.length, layers })
          : total
            ? `${t('catalog.results', { count: total })}${total > hits.length ? ` ${t('catalog.truncated', { shown: hits.length })}` : ''}`
            : t('catalog.noResults')}
      </p>
      ${hits.length ? html`<ul aria-label=${t('catalog.resultsLabel')}>${hits.map((h) => this.renderHit(h))}</ul>` : nothing}`;
  }

  private renderHit(h: CatalogHit) {
    const s = h.service;
    const kind = s.kind.toUpperCase();
    if (!h.layer) {
      return html`<li data-service=${s.id}>
        <span><span class="kind">${kind}</span>${s.title}<small>${s.organism}${s.layers.length ? ` · ${t('wmts.layerCount', { count: s.layers.length })}` : ''}${s.unverified ? ` · ${t('catalog.unverified')}` : s.error ? ` · ${t('catalog.failing')}` : ''}</small></span>
        <button class="outline" aria-label=${t('catalog.openService', { title: s.title })} @click=${() => this.open({ kind: s.kind, url: s.url })}>${t('catalog.open')}</button>
      </li>`;
    }
    const l = h.layer;
    return html`<li data-service=${s.id} data-layer=${l.name}>
      <span><span class="kind">${kind}</span>${l.title}<small>${s.title} · ${s.organism}${l.queryable ? ` · ${t('wms.queryable')}` : ''}</small></span>
      <button class="primary" aria-label=${t('catalog.addLayer', { title: l.title, service: s.title })} @click=${() => this.open({ kind: s.kind, url: s.url, layer: l.name })}>${icons.plus} ${t('catalog.add')}</button>
    </li>`;
  }

  private inputTimer: ReturnType<typeof setTimeout> | undefined;

  /** Con miles de servicios se busca al dejar de escribir, no en cada tecla. */
  private onInput = (e: Event) => {
    const v = (e.target as HTMLInputElement).value;
    clearTimeout(this.inputTimer);
    this.inputTimer = setTimeout(() => (this.query = v), 150);
  };

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    clearTimeout(this.inputTimer);
  }

  private open(detail: OpenServiceDetail) {
    this.fire('me-open-service', detail);
  }

  private close = () => this.fire('me-close-dialog');
}
