import { css, html, nothing } from 'lit';
import { formatNumber, type SearchProvider, type SearchResult, type SearchSource } from '@map-editor/core';
import { EditorConsumer } from '../base.js';
import { icons } from '../icons.js';
import { controls, theme } from '../styles.js';
import { t, type UiKey } from '../i18n/index.js';

/** Orden de los grupos de resultados. */
const SOURCES: SearchSource[] = ['coordinates', 'cadastre', 'cartociudad', 'ngbe', 'nominatim'];
const SOURCE_KEY: Record<SearchSource, UiKey> = {
  coordinates: 'search.source.coordinates',
  cadastre: 'search.source.cadastre',
  cartociudad: 'search.source.cartociudad',
  ngbe: 'search.source.ngbe',
  nominatim: 'search.source.nominatim',
};
/** Espera tras la última tecla antes de buscar (autocompletar). */
const DEBOUNCE_MS = 350;

/**
 * Buscador de lugares: un botón con lupa que abre un cuadro de búsqueda. Mientras se escribe se
 * reconocen coordenadas y referencias catastrales y se consultan CartoCiudad y el NGBE; al pulsar
 * Intro (o el botón Buscar), también Nominatim. Al elegir un resultado el mapa va hasta él y se puede
 * añadir como punto a la capa activa (o, con una referencia catastral, descargar la parcela).
 */
export class MeSearch extends EditorConsumer {
  static override properties = {
    ...EditorConsumer.properties,
    open: { type: Boolean, reflect: true },
    query: { state: true },
    results: { state: true },
    errors: { state: true },
    loading: { state: true },
    complete: { state: true },
    active: { state: true },
    listHidden: { state: true },
  };
  declare open: boolean;
  declare query: string;
  declare results: SearchResult[];
  declare errors: Array<{ source: SearchProvider; message: string }>;
  declare loading: boolean;
  /** La última búsqueda incluye los servicios que solo se consultan al pulsar Intro. */
  declare complete: boolean;
  declare active: number;
  /** Lista plegada tras elegir un resultado (se vuelve a abrir al escribir). */
  declare listHidden: boolean;

  private timer: ReturnType<typeof setTimeout> | null = null;
  private ctrl: AbortController | null = null;
  private seq = 0;

  static override styles = [
    theme,
    controls,
    css`
      :host {
        display: block;
      }
      .toggle {
        width: 40px;
        height: 40px;
        justify-content: center;
        background: var(--me-bg);
      }
      .box {
        display: flex;
        flex-direction: column;
        max-height: inherit;
        min-height: 0;
        overflow: hidden;
      }
      form {
        display: flex;
        gap: 4px;
        align-items: center;
        padding: 6px;
      }
      input {
        flex: 1;
        padding: 8px 10px;
        font-size: 15px;
      }
      input::-webkit-search-cancel-button {
        display: none;
      }
      .list {
        overflow: auto;
        min-height: 0;
        border-top: 1px solid var(--me-border);
        overscroll-behavior: contain;
      }
      .group {
        padding: 6px 12px 2px;
        font-size: 11px;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: var(--me-fg-muted);
      }
      ul {
        list-style: none;
        margin: 0;
        padding: 0 0 4px;
      }
      li button {
        width: 100%;
        text-align: left;
        display: block;
        border-radius: 0;
        padding: 7px 12px;
      }
      li button.active {
        background: var(--me-bg-alt);
      }
      .name {
        display: block;
        font-weight: 600;
        overflow-wrap: anywhere;
      }
      .meta {
        display: block;
        font-size: 12px;
        color: var(--me-fg-muted);
        overflow-wrap: anywhere;
      }
      .note {
        padding: 8px 12px;
        color: var(--me-fg-muted);
        font-size: 12px;
      }
      .note.error {
        color: var(--me-deleted);
      }
      .card {
        border-top: 1px solid var(--me-border);
        padding: 8px 12px 10px;
      }
      .card .actions {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        margin-top: 8px;
      }
      .card .actions button {
        padding: 6px 10px;
      }
      .spinner {
        flex: none;
        width: 16px;
        height: 16px;
        border: 2px solid var(--me-border);
        border-top-color: var(--me-primary);
        border-radius: 50%;
        animation: spin 0.8s linear infinite;
      }
      @keyframes spin {
        to {
          transform: rotate(360deg);
        }
      }
    `,
  ];

  constructor() {
    super();
    this.open = false;
    this.query = '';
    this.results = [];
    this.errors = [];
    this.loading = false;
    this.complete = false;
    this.active = -1;
    this.listHidden = false;
    this.watch = ['search-result-changed', 'active-layer-changed', 'layers-changed'];
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    if (this.timer) clearTimeout(this.timer);
    this.ctrl?.abort();
  }

  protected override updated(changed: Map<PropertyKey, unknown>): void {
    if (changed.has('open') && this.open) this.renderRoot.querySelector('input')?.focus();
  }

  private toggle(open: boolean): void {
    this.fire('me-toggle-search', { open });
  }

  private onInput(e: Event): void {
    this.query = (e.target as HTMLInputElement).value;
    this.listHidden = false;
    this.complete = false;
    if (this.timer) clearTimeout(this.timer);
    if (!this.query.trim()) {
      this.ctrl?.abort();
      this.seq++;
      this.results = [];
      this.errors = [];
      this.loading = false;
      return;
    }
    this.timer = setTimeout(() => void this.run(false), DEBOUNCE_MS);
  }

  private async run(complete: boolean): Promise<void> {
    const ed = this.editor;
    const q = this.query.trim();
    if (!ed || !q) return;
    if (this.timer) clearTimeout(this.timer);
    this.ctrl?.abort();
    const ctrl = new AbortController();
    this.ctrl = ctrl;
    const seq = ++this.seq;
    this.loading = true;
    try {
      const r = await ed.searchPlaces(q, { complete, signal: ctrl.signal });
      if (seq !== this.seq) return;
      this.results = this.ordered(r.results);
      this.errors = r.errors;
      this.complete = complete;
      this.active = -1;
      this.listHidden = false;
      // Al pulsar Intro, si solo hay un resultado se va directamente a él
      if (complete && this.results.length === 1) void this.pick(this.results[0]!);
    } finally {
      if (seq === this.seq) this.loading = false;
    }
  }

  private ordered(results: SearchResult[]): SearchResult[] {
    return SOURCES.flatMap((s) => results.filter((r) => r.source === s));
  }

  private onSubmit(e: Event): void {
    e.preventDefault();
    const chosen = this.active >= 0 ? this.results[this.active] : undefined;
    if (chosen && !this.listHidden) void this.pick(chosen);
    else void this.run(true);
  }

  private onKeyDown(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      e.stopPropagation();
      if (this.query && !this.listHidden && this.results.length) this.listHidden = true;
      else this.toggle(false);
      return;
    }
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && this.results.length && !this.listHidden) {
      e.preventDefault();
      const n = this.results.length;
      this.active = e.key === 'ArrowDown' ? (this.active + 1) % n : (this.active - 1 + n) % n;
      this.updateComplete.then(() => this.renderRoot.querySelector('li button.active')?.scrollIntoView({ block: 'nearest' }));
    }
  }

  private async pick(r: SearchResult): Promise<void> {
    const ed = this.editor;
    if (!ed) return;
    this.listHidden = true;
    // En el móvil se cierra el teclado para ver el mapa
    (this.renderRoot.querySelector('input') as HTMLInputElement | null)?.blur();
    await ed.showSearchResult(r);
  }

  private clear(): void {
    this.query = '';
    this.results = [];
    this.errors = [];
    this.complete = false;
    this.listHidden = false;
    this.seq++;
    this.ctrl?.abort();
    this.loading = false;
    this.editor?.clearSearchResult();
    this.renderRoot.querySelector('input')?.focus();
  }

  override render() {
    const ed = this.editor;
    if (!ed) return nothing;
    if (!this.open) {
      return html`<button class="panel icon toggle" title=${t('search.button')} aria-label=${t('search.button')} aria-expanded="false" @click=${() => this.toggle(true)}>${icons.search}</button>`;
    }
    const picked = ed.getSearchResult();
    const showList = !this.listHidden && !!this.query.trim();
    return html`<div class="box panel" role="search">
      <form @submit=${(e: Event) => this.onSubmit(e)}>
        <input
          type="search"
          enterkeyhint="search"
          autocomplete="off"
          spellcheck="false"
          .value=${this.query}
          placeholder=${t('search.placeholder')}
          aria-label=${t('search.placeholder')}
          aria-controls="results"
          aria-expanded=${showList && this.results.length > 0}
          @input=${(e: Event) => this.onInput(e)}
          @keydown=${(e: KeyboardEvent) => this.onKeyDown(e)}
          @focus=${() => (this.listHidden = false)}
        />
        ${this.loading ? html`<span class="spinner" role="status" aria-label=${t('search.searching')}></span>` : nothing}
        ${this.query ? html`<button type="button" class="icon" title=${t('search.clear')} aria-label=${t('search.clear')} @click=${() => this.clear()}>${icons.close}</button>` : nothing}
        <button type="submit" class="icon primary" title=${t('search.submit')} aria-label=${t('search.submit')}>${icons.search}</button>
        <button type="button" class="icon" title=${t('search.close')} aria-label=${t('search.close')} @click=${() => this.toggle(false)}>${icons.up}</button>
      </form>
      ${showList ? this.renderList() : nothing} ${picked && !showList ? this.renderCard(picked) : nothing}
    </div>`;
  }

  private renderList() {
    const nominatim = this.editor?.getSearchOptions().providers.includes('nominatim');
    const notes = [];
    for (const e of this.errors) notes.push(html`<div class="note error">${t('search.error', { source: t(SOURCE_KEY[e.source]), error: e.message })}</div>`);
    if (!this.loading && this.complete && !this.results.length && !this.errors.length) notes.push(html`<div class="note">${t('search.none', { q: this.query.trim() })}</div>`);
    const local = this.results.some((r) => r.source === 'coordinates' || r.source === 'cadastre');
    if (!this.complete && nominatim && !local && this.query.trim().length >= 3) notes.push(html`<div class="note">${t('search.enterHint')}</div>`);
    let index = 0;
    const groups = SOURCES.map((s) => {
      const items = this.results.filter((r) => r.source === s);
      if (!items.length) return nothing;
      return html`<div class="group" id=${`g-${s}`}>${t(SOURCE_KEY[s])}</div>
        <ul aria-labelledby=${`g-${s}`}>
          ${items.map((r) => {
            const i = index++;
            const meta = [r.type, r.detail].filter(Boolean).join(' · ');
            return html`<li>
              <button class=${i === this.active ? 'active' : ''} @click=${() => void this.pick(r)}>
                <span class="name">${r.name}</span>${meta ? html`<span class="meta">${meta}</span>` : nothing}
              </button>
            </li>`;
          })}
        </ul>`;
    });
    return html`<div class="list" id="results" aria-label=${t('search.results')}>${groups}${notes}</div>`;
  }

  private renderCard(r: SearchResult) {
    const ed = this.editor!;
    const reason = ed.getAddSearchPointAvailability();
    const meta = [r.type, r.detail].filter(Boolean).join(' · ');
    const coords = r.point ? `${formatNumber(r.point[1]!, { maximumFractionDigits: 6, minimumFractionDigits: 6 })}, ${formatNumber(r.point[0]!, { maximumFractionDigits: 6, minimumFractionDigits: 6 })}` : '';
    return html`<div class="card" aria-live="polite">
      <span class="name">${r.name}</span>
      ${meta ? html`<span class="meta">${meta}</span>` : nothing} ${coords && r.source !== 'coordinates' ? html`<span class="meta">${coords}</span>` : nothing}
      <div class="actions">
        <button class="outline" title=${reason ?? t('search.addPoint.title')} @click=${() => ed.addSearchResultAsPoint()}>${icons.point} ${t('search.addPoint')}</button>
        ${r.rc ? html`<button class="outline" title=${t('search.addParcel.title')} @click=${() => void ed.loadCatastroParcel(r.rc!)}>${icons.polygon} ${t('search.addParcel')}</button>` : nothing}
        <button class="outline" @click=${() => this.clear()}>${icons.trash} ${t('search.remove')}</button>
      </div>
    </div>`;
  }
}
