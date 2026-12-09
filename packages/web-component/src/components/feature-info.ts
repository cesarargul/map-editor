import { css, html, nothing } from 'lit';
import { formatNumber, type CatastroInfo, type CatastroProperty, type FeatureInfoResult } from '@map-editor/core';
import { EditorConsumer } from '../base.js';
import { icons } from '../icons.js';
import { controls, theme } from '../styles.js';
import { t } from '../i18n/index.js';

export interface FeatureInfoState {
  lngLat: number[] | null;
  loading: boolean;
  results: FeatureInfoResult[];
  /** Datos del Catastro en el punto (si hay una capa del Catastro visible). */
  catastro?: CatastroInfo | null;
}

/** Estilo base para el HTML del servicio (su propio CSS, si trae, va después y manda). */
const BASE_STYLE = '<style>body{margin:6px;font:13px/1.4 system-ui,sans-serif;color:#1f2328;background:#fff}table{border-collapse:collapse}th,td{text-align:left;padding:2px 6px;border:1px solid #d0d7de}</style>';

const m2 = (n: number | null | undefined) => (n === null || n === undefined ? '' : `${formatNumber(n)} m²`);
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
          ${t('info.title')}
          <small>${lat!.toFixed(6)}, ${lng!.toFixed(6)}</small>
        </h3>
        <button class="icon" aria-label=${t('info.close')} @click=${() => this.editor!.clearFeatureInfo()}>${icons.close}</button>
      </header>
      <div class="body" role="region" aria-label=${t('info.results')} aria-live="polite">
        ${info.loading ? html`<p class="muted" role="status">${t('info.loading')}</p>` : nothing}
        ${nothingQueryable ? html`<p class="muted">${t('info.nothing')}</p>` : nothing}
        ${info.catastro ? this.renderCatastro(info.catastro) : nothing} ${withData.map((r) => this.renderResult(r))}
        ${empty.length && !info.loading
          ? html`<section class="empty-list">
              <h4>${t('info.empty')}</h4>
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
      <h4>${t('cadastre.title')} <small>${t('cadastre.public')}</small></h4>
      ${c.rc ? html`<p>${t('cadastre.ref')}: <span class="rc">${c.rc}</span></p>` : nothing}
      ${c.candidates.length > 1
        ? html`<select aria-label=${t('cadastre.parcel')} @change=${(e: Event) => void ed.selectCatastro((e.target as HTMLSelectElement).value)}>
            ${c.candidates.map((k) => html`<option value=${k.rc} ?selected=${k.rc === c.rc}>${k.rc} · ${k.address}${k.distance !== undefined ? ` (${t('cadastre.at', { m: Math.round(k.distance) })})` : ''}</option>`)}
          </select>`
        : c.candidates[0]?.distance !== undefined
          ? html`<p class="muted">${t('cadastre.nearest', { m: Math.round(c.candidates[0].distance) })}</p>`
          : nothing}
      ${c.links
        ? html`<div class="links">
            <a href=${c.links.ficha} target="_blank" rel="noopener noreferrer" aria-label=${t('cadastre.sheet.label')}>${t('cadastre.sheet')} ↗</a>
            <a href=${c.links.map} target="_blank" rel="noopener noreferrer" aria-label=${t('cadastre.map.label')}>${t('cadastre.map')} ↗</a>
            <button class="outline" @click=${() => void ed.loadCatastroParcel(c.rc!).catch((err: unknown) => ed.message('error', t('cadastre.loadFailed', { error: err instanceof Error ? err.message : String(err) })))}>${t('cadastre.load')}</button>
          </div>`
        : nothing}
      ${c.list?.length
        ? html`<p class="muted">${t('cadastre.units', { count: c.list.length })}${p ? '' : `: ${t('cadastre.chooseUnit')}`}.</p>
            <select aria-label=${t('cadastre.unit')} @change=${(e: Event) => void ed.selectCatastro((e.target as HTMLSelectElement).value)}>
              <option value="" ?selected=${!p}>${t('cadastre.pickUnit')}</option>
              ${c.list.map((i) => html`<option value=${i.rc} ?selected=${p?.rc === i.rc}>${i.address || i.rc}</option>`)}
            </select>`
        : nothing}
      ${p ? this.renderProperty(p) : nothing}
      ${c.buildings?.map(
        (b, i) => html`<details ?open=${i === 0}>
          <summary>${t('cadastre.building')}${(c.buildings?.length ?? 0) > 1 ? ` ${i + 1}` : ''}</summary>
          <table>
            ${rows([
              [t('cadastre.use'), b.use],
              [t('cadastre.condition'), b.condition],
              [t('cadastre.year'), b.year],
              [t('cadastre.floorsAbove'), b.floorsAbove],
              [t('cadastre.floorsBelow'), b.floorsBelow],
              [t('cadastre.dwellings'), b.dwellings],
              [t('cadastre.unitsField'), b.units],
              [t('cadastre.builtArea'), m2(b.area)],
            ])}
          </table>
        </details>`,
      )}
      ${c.links ? html`<img src=${c.links.photo} alt=${t('cadastre.photo', { rc: c.rc ?? '' })} loading="lazy" referrerpolicy="no-referrer" @error=${(e: Event) => ((e.target as HTMLElement).hidden = true)} />` : nothing}
      ${c.errors.map((e) => html`<p class="error">${e}</p>`)}
    </section>`;
  }

  private renderProperty(p: CatastroProperty) {
    return html`<table>
        ${rows([
          [t('cadastre.unit'), html`<span class="rc">${p.rc}</span>`],
          [t('cadastre.class'), p.kind],
          [t('cadastre.address'), p.address],
          [t('cadastre.mainUse'), p.use],
          [t('cadastre.builtArea'), m2(p.builtArea)],
          [t('cadastre.year'), p.year],
          [t('cadastre.share'), p.share !== null ? `${formatNumber(p.share)} %` : null],
        ])}
      </table>
      ${p.units.length
        ? html`<details>
            <summary>${t('cadastre.constructions')} (${p.units.length})</summary>
            <table>
              ${p.units.map((u) => html`<tr><th>${u.use}${u.location ? html`<br /><small>${u.location}</small>` : nothing}</th><td>${m2(u.area)}</td></tr>`)}
            </table>
          </details>`
        : nothing}
      ${p.crops.length
        ? html`<details open>
            <summary>${t('cadastre.crops')} (${p.crops.length})</summary>
            <table>
              ${p.crops.map((k) => html`<tr><th>${k.id ? `${k.id} · ` : ''}${k.crop}${k.intensity ? html`<br /><small>${t('cadastre.intensity')} ${k.intensity}</small>` : nothing}</th><td>${m2(k.area)}</td></tr>`)}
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
      ${r.html !== undefined ? html`<iframe sandbox="" referrerpolicy="no-referrer" title=${t('info.of', { title: r.title })} .srcdoc=${BASE_STYLE + r.html}></iframe>` : nothing}
      ${r.text !== undefined ? html`<pre>${r.text}</pre>` : nothing}
    </section>`;
  }
}
