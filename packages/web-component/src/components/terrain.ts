import { css, html, nothing } from 'lit';
import type { EditorEvents, LayerInfo, TerrainRow } from '@map-editor/core';
import { getLocale } from '@map-editor/core';
import { EditorConsumer } from '../base.js';
import { icons } from '../icons.js';
import { controls, theme } from '../styles.js';
import { t } from '../i18n/index.js';

/**
 * Filas de terreno de «Subir a cota»: cada una, una capa 3D, una condición WHERE (con el recuento de
 * elementos que la cumplen o el error) y si sus tramos son líneas de rotura. Avisa de los cambios con
 * `me-rows-change` (`detail`: las filas).
 */
export class MeTerrainRows extends EditorConsumer {
  static override properties = {
    ...EditorConsumer.properties,
    rows: { attribute: false },
    disabled: { type: Boolean },
  };
  declare rows: TerrainRow[];
  declare disabled: boolean;

  protected override watch: Array<keyof EditorEvents> = ['layers-changed', 'features-changed'];

  static override styles = [
    theme,
    controls,
    css`
      :host {
        display: grid;
        gap: 8px;
      }
      .row {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto;
        gap: 4px 8px;
        padding: 8px;
        border: 1px solid var(--me-border);
        border-radius: 6px;
      }
      .row select,
      .row textarea {
        width: 100%;
        min-width: 0;
        box-sizing: border-box;
      }
      .row textarea {
        grid-column: 1 / -1;
        font-family: ui-monospace, monospace;
        font-size: 13px;
        resize: vertical;
        min-height: 36px;
      }
      .row .info {
        font-size: 12px;
        color: var(--me-fg-muted);
      }
      .row .info.error {
        color: var(--me-danger, #c62828);
      }
      .row label {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        min-height: 32px;
        justify-self: end;
      }
      .add {
        justify-self: start;
      }
      p.empty {
        margin: 0;
        font-size: 13px;
        color: var(--me-fg-muted);
      }
    `,
  ];

  constructor() {
    super();
    this.rows = [];
    this.disabled = false;
  }

  /** Capas 3D por orden alfabético. */
  private layers(): LayerInfo[] {
    const collator = new Intl.Collator(getLocale(), { numeric: true, sensitivity: 'base' });
    return this.editor!.getLayers()
      .filter((l) => l.source.hasZ)
      .sort((a, b) => collator.compare(a.name, b.name));
  }

  private change(rows: TerrainRow[]) {
    this.rows = rows;
    this.dispatchEvent(new CustomEvent('me-rows-change', { detail: rows, bubbles: true, composed: true }));
  }

  private update1(i: number, patch: Partial<TerrainRow>) {
    this.change(this.rows.map((r, k) => (k === i ? { ...r, ...patch } : r)));
  }

  override render() {
    const ed = this.editor;
    if (!ed) return nothing;
    const layers = this.layers();
    const nf = new Intl.NumberFormat(getLocale());
    return html`${this.rows.length ? nothing : html`<p class="empty">${t('terrain.noRows')}</p>`}
      ${this.rows.map((r, i) => {
        const known = layers.find((l) => l.name.toLowerCase() === r.layer.toLowerCase());
        const count = known ? ed.countWhere(known.id, r.where ?? '') : null;
        return html`<div class="row" data-row=${i}>
          <select aria-label=${t('terrain.layer')} data-field="layer" ?disabled=${this.disabled} @change=${(e: Event) => this.update1(i, { layer: (e.target as HTMLSelectElement).value })}>
            ${known ? nothing : html`<option value=${r.layer} selected>${r.layer ? t('terrain.missingLayer', { layer: r.layer }) : '—'}</option>`}
            ${layers.map((l) => html`<option value=${l.name} ?selected=${l === known}>${l.name}</option>`)}
          </select>
          <button type="button" class="icon" title=${t('terrain.removeRow')} aria-label=${t('terrain.removeRow')} ?disabled=${this.disabled} @click=${() => this.change(this.rows.filter((_, k) => k !== i))}>${icons.trash}</button>
          <textarea
            rows="1"
            data-field="where"
            aria-label=${t('terrain.where')}
            placeholder=${t('terrain.wherePlaceholder')}
            spellcheck="false"
            autocapitalize="off"
            .value=${r.where ?? ''}
            ?disabled=${this.disabled}
            @input=${(e: Event) => this.update1(i, { where: (e.target as HTMLTextAreaElement).value })}
          ></textarea>
          ${count
            ? 'error' in count
              ? html`<span class="info error" role="alert">${count.error}</span>`
              : html`<span class="info" data-count=${count.matched}>${t('terrain.count', { count: nf.format(count.matched), total: nf.format(count.total) })}</span>`
            : html`<span class="info error">${t('terrain.notLoaded')}</span>`}
          <label
            ><input type="checkbox" data-field="breaklines" .checked=${r.breaklines !== false} ?disabled=${this.disabled} @change=${(e: Event) => this.update1(i, { breaklines: (e.target as HTMLInputElement).checked })} />
            ${t('terrain.breaklines')}</label
          >
        </div>`;
      })}
      <button
        type="button"
        class="outline add"
        data-action="add-row"
        ?disabled=${this.disabled || !layers.length}
        @click=${() => this.change([...this.rows, { layer: layers.find((l) => !this.rows.some((r) => r.layer === l.name))?.name ?? layers[0]!.name, breaklines: true }])}
      >
        ${icons.plus} ${t('terrain.addRow')}
      </button>
      ${layers.length ? nothing : html`<p class="empty">${t('terrain.no3d')}</p>`}`;
  }
}
