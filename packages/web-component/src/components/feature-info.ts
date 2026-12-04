import { css, html, nothing } from 'lit';
import type { FeatureInfoResult } from '@map-editor/core';
import { EditorConsumer } from '../base.js';
import { icons } from '../icons.js';
import { controls, theme } from '../styles.js';

export interface FeatureInfoState {
  lngLat: number[] | null;
  loading: boolean;
  results: FeatureInfoResult[];
}

/** Estilo base para el HTML del servicio (su propio CSS, si trae, va después y manda). */
const BASE_STYLE = '<style>body{margin:6px;font:13px/1.4 system-ui,sans-serif;color:#1f2328;background:#fff}table{border-collapse:collapse}th,td{text-align:left;padding:2px 6px;border:1px solid #d0d7de}</style>';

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
    const nothingQueryable = !info.loading && !info.results.length;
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
        ${withData.map((r) => this.renderResult(r))}
        ${empty.length && !info.loading
          ? html`<section class="empty-list">
              <h4>Sin datos en este punto</h4>
              ${empty.map((r) => html`<p class="muted" data-layer=${r.layerId}>${r.title}${r.error ? html` · <span class="error">${r.error}</span>` : nothing}</p>`)}
            </section>`
          : nothing}
      </div>`;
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
