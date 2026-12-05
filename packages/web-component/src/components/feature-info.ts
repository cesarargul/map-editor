import { css, html, nothing } from 'lit';
import type { CatastroInfo, CatastroProperty, FeatureInfoResult } from '@map-editor/core';
import { EditorConsumer } from '../base.js';
import { icons } from '../icons.js';
import { controls, theme } from '../styles.js';

export interface FeatureInfoState {
  lngLat: number[] | null;
  loading: boolean;
  results: FeatureInfoResult[];
  /** Datos del Catastro en el punto (si hay una capa del Catastro visible). */
  catastro?: CatastroInfo | null;
}

/** Estilo base para el HTML del servicio (su propio CSS, si trae, va después y manda). */
const BASE_STYLE = '<style>body{margin:6px;font:13px/1.4 system-ui,sans-serif;color:#1f2328;background:#fff}table{border-collapse:collapse}th,td{text-align:left;padding:2px 6px;border:1px solid #d0d7de}</style>';

const m2 = (n: number | null | undefined) => (n === null || n === undefined ? '' : `${n.toLocaleString('es-ES')} m²`);
const rows = (pairs: Array<[string, unknown]>) => pairs.filter(([, v]) => v !== null && v !== undefined && v !== '').map(([k, v]) => html`<tr><th>${k}</th><td>${v}</td></tr>`);

const fmt = (v: unknown) => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));

/**
 * Resultado de consultar las capas WMS/WMTS en un punto: una sección por capa (de arriba abajo),
 * las que tienen datos primero; las vacías, agrupadas al final.
 */
export class MeFeatureInfo extends EditorConsumer {
  static override properties = { ...EditorConsumer.properties, info: { attribute: false } };
  declare info: FeatureInfoState | null;

  static override styles = [
    theme,
    controls,
    css`
      :host {
        display: flex;
        flex-direction: column;
        min-height: 0;
      }
      header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        padding: 8px 8px 6px 12px;
        border-bottom: 1px solid var(--me-border);
      }
      h3 {
        margin: 0;
        font-size: 13px;
      }
      header small {
        display: block;
        font-weight: normal;
        color: var(--me-fg-muted);
      }
      .body {
        overflow: auto;
        min-height: 0;
        padding: 6px 10px 10px;
        overscroll-behavior: contain;
      }
      section {
        margin-bottom: 10px;
      }
      h4 {
        margin: 6px 0 4px;
        font-size: 13px;
        display: flex;
        gap: 6px;
        align-items: baseline;
      }
      h4 small {
        font-weight: normal;
        color: var(--me-fg-muted);
      }
      table {
        border-collapse: collapse;
        width: 100%;
        font-size: 12px;
        margin-bottom: 6px;
      }
      th,
      td {
        text-align: left;
        vertical-align: top;
        padding: 3px 6px;
        border-bottom: 1px solid var(--me-border);
        overflow-wrap: anywhere;
      }
      th {
        color: var(--me-fg-muted);
        font-weight: 500;
        width: 40%;
      }
      iframe {
        width: 100%;
        min-height: 140px;
        border: 1px solid var(--me-border);
        border-radius: 4px;
        background: #fff;
      }
      pre {
        font-size: 12px;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        margin: 0;
        max-height: 240px;
        overflow: auto;
      }
      .muted {
        color: var(--me-fg-muted);
        font-size: 12px;
        margin: 4px 0;
      }
      .error {
        color: var(--me-deleted);
        font-size: 12px;
        margin: 2px 0;
      }
      .catastro .rc {
        font-family: ui-monospace, monospace;
        font-size: 13px;
        user-select: all;
      }
      .catastro .links {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        margin: 6px 0;
      }
      .catastro .links a,
      .catastro .links button {
        font-size: 12px;
        padding: 4px 8px;
      }
      .catastro .links a {
        border: 1px solid var(--me-primary);
        border-radius: 6px;
        color: var(--me-primary);
        text-decoration: none;
      }
      .catastro img {
        display: block;
        max-width: 100%;
        max-height: 200px;
        border-radius: 4px;
        margin: 6px 0;
      }
      .catastro select {
        width: 100%;
        margin: 4px 0;
      }
      .catastro summary {
        cursor: pointer;
        font-size: 12px;
        margin: 4px 0;
      }
    `,
  ];

  constructor() {
    super();
    this.info = null;
  }

  override render() {
    const info = this.info;
    if (!this.editor || !info?.lngLat) return nothing;
    const [lng, lat] = info.lngLat;
    const withData = info.results.filter((r) => !r.empty);
    const empty = info.results.filter((r) => r.empty);
    const nothingQueryable = !info.loading && !info.results.length && !info.catastro;
    return html`<header>
        <h3>
          Información
          <small>${lat!.toFixed(6)}, ${lng!.toFixed(6)}</small>
        </h3>
        <button class="icon" aria-label="Cerrar la información" @click=${() => this.editor!.clearFeatureInfo()}>${icons.close}</button>
      </header>
      <div class="body" role="region" aria-label="Resultados de la consulta" aria-live="polite">
        ${info.loading ? html`<p class="muted" role="status">Consultando…</p>` : nothing}
        ${nothingQueryable ? html`<p class="muted">No hay capas WMS ni WMTS visibles que se puedan consultar. Añade una o hazla visible en el panel de capas.</p>` : nothing}
        ${info.catastro ? this.renderCatastro(info.catastro) : nothing} ${withData.map((r) => this.renderResult(r))}
        ${empty.length && !info.loading
          ? html`<section class="empty-list">
              <h4>Sin datos en este punto</h4>
              ${empty.map((r) => html`<p class="muted" data-layer=${r.layerId}>${r.title}${r.error ? html` · <span class="error">${r.error}</span>` : nothing}</p>`)}
            </section>`
          : nothing}
      </div>`;
  }

  /** Sección del Catastro: parcela, inmueble(s), edificio, foto y enlaces (la ficha se abre en otra pestaña). */
  private renderCatastro(c: CatastroInfo) {
    const ed = this.editor!;
    const p = c.property;
    return html`<section class="catastro" data-catastro>
      <h4>Catastro <small>datos no protegidos</small></h4>
      ${c.rc ? html`<p>Referencia catastral: <span class="rc">${c.rc}</span></p>` : nothing}
      ${c.candidates.length > 1
        ? html`<select aria-label="Parcela" @change=${(e: Event) => void ed.selectCatastro((e.target as HTMLSelectElement).value)}>
            ${c.candidates.map((k) => html`<option value=${k.rc} ?selected=${k.rc === c.rc}>${k.rc} · ${k.address}${k.distance !== undefined ? ` (a ${Math.round(k.distance)} m)` : ''}</option>`)}
          </select>`
        : c.candidates[0]?.distance !== undefined
          ? html`<p class="muted">El punto no cae en ninguna parcela: la más cercana está a ${Math.round(c.candidates[0].distance)} m.</p>`
          : nothing}
      ${c.links
        ? html`<div class="links">
            <a href=${c.links.ficha} target="_blank" rel="noopener noreferrer" aria-label="Abrir la ficha en la Sede del Catastro (pestaña nueva)">Ficha en la Sede ↗</a>
            <a href=${c.links.map} target="_blank" rel="noopener noreferrer" aria-label="Ver la parcela en la cartografía de la Sede (pestaña nueva)">Ver en el mapa de la Sede ↗</a>
            <button class="outline" @click=${() => void ed.loadCatastroParcel(c.rc!).catch((err: unknown) => ed.message('error', `No se ha podido descargar la parcela: ${err instanceof Error ? err.message : String(err)}`))}>Cargar la parcela como capa</button>
          </div>`
        : nothing}
      ${c.list?.length
        ? html`<p class="muted">${c.list.length} inmuebles en la parcela${p ? '' : ': elige uno para ver sus datos'}.</p>
            <select aria-label="Inmueble" @change=${(e: Event) => void ed.selectCatastro((e.target as HTMLSelectElement).value)}>
              <option value="" ?selected=${!p}>Elige un inmueble…</option>
              ${c.list.map((i) => html`<option value=${i.rc} ?selected=${p?.rc === i.rc}>${i.address || i.rc}</option>`)}
            </select>`
        : nothing}
      ${p ? this.renderProperty(p) : nothing}
      ${c.buildings?.map(
        (b, i) => html`<details ?open=${i === 0}>
          <summary>Edificio${(c.buildings?.length ?? 0) > 1 ? ` ${i + 1}` : ''}</summary>
          <table>
            ${rows([
              ['Uso', b.use],
              ['Estado', b.condition],
              ['Año de construcción', b.year],
              ['Plantas sobre rasante', b.floorsAbove],
              ['Plantas bajo rasante', b.floorsBelow],
              ['Viviendas', b.dwellings],
              ['Inmuebles', b.units],
              ['Superficie construida', m2(b.area)],
            ])}
          </table>
        </details>`,
      )}
      ${c.links ? html`<img src=${c.links.photo} alt=${`Fachada de la parcela ${c.rc}`} loading="lazy" referrerpolicy="no-referrer" @error=${(e: Event) => ((e.target as HTMLElement).hidden = true)} />` : nothing}
      ${c.errors.map((e) => html`<p class="error">${e}</p>`)}
    </section>`;
  }

  private renderProperty(p: CatastroProperty) {
    return html`<table>
        ${rows([
          ['Inmueble', html`<span class="rc">${p.rc}</span>`],
          ['Clase', p.kind],
          ['Dirección', p.address],
          ['Uso principal', p.use],
          ['Superficie construida', m2(p.builtArea)],
          ['Año de construcción', p.year],
          ['Participación', p.share !== null ? `${p.share.toLocaleString('es-ES')} %` : null],
        ])}
      </table>
      ${p.units.length
        ? html`<details>
            <summary>Construcciones (${p.units.length})</summary>
            <table>
              ${p.units.map((u) => html`<tr><th>${u.use}${u.location ? html`<br /><small>${u.location}</small>` : nothing}</th><td>${m2(u.area)}</td></tr>`)}
            </table>
          </details>`
        : nothing}
      ${p.crops.length
        ? html`<details open>
            <summary>Cultivos (${p.crops.length})</summary>
            <table>
              ${p.crops.map((k) => html`<tr><th>${k.id ? `${k.id} · ` : ''}${k.crop}${k.intensity ? html`<br /><small>Intensidad ${k.intensity}</small>` : nothing}</th><td>${m2(k.area)}</td></tr>`)}
            </table>
          </details>`
        : nothing}`;
  }

  private renderResult(r: FeatureInfoResult) {
    return html`<section data-layer=${r.layerId}>
      <h4>${r.title} <small>${r.kind.toUpperCase()}</small></h4>
      ${r.features?.map(
        (f) => html`<table>
          ${f.id !== undefined ? html`<tr><th>id</th><td>${fmt(f.id)}</td></tr>` : nothing}
          ${Object.entries(f.properties).map(([k, v]) => html`<tr><th>${k}</th><td>${fmt(v)}</td></tr>`)}
        </table>`,
      )}
      ${r.html !== undefined ? html`<iframe sandbox="" referrerpolicy="no-referrer" title=${`Información de ${r.title}`} .srcdoc=${BASE_STYLE + r.html}></iframe>` : nothing}
      ${r.text !== undefined ? html`<pre>${r.text}</pre>` : nothing}
    </section>`;
  }
}
