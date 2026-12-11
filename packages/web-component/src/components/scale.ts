import { css, html, nothing } from 'lit';
import { live } from 'lit/directives/live.js';
import { formatNumber, parseScale, roundScale, SCALE_PRESETS } from '@map-editor/core';
import { EditorConsumer } from '../base.js';
import { icons } from '../icons.js';
import { controls, theme } from '../styles.js';
import { t } from '../i18n/index.js';

/**
 * Escala actual del mapa («1:4 500»). Con `lockable` (escritorio) se puede escribir o elegir una escala
 * y bloquearla con el candado: el mapa no se acerca ni se aleja, solo se desplaza.
 */
export class MeScale extends EditorConsumer {
  static override properties = { ...EditorConsumer.properties, lockable: { type: Boolean }, scale: { state: true } };
  /** Escritorio: escala editable y candado para bloquearla. */
  declare lockable: boolean;
  declare scale: number;

  static override styles = [
    theme,
    controls,
    css`
      :host {
        display: block;
      }
      .scale {
        display: flex;
        align-items: center;
        gap: 2px;
        padding: 2px 4px 2px 10px;
        font-size: 13px;
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
      }
      .scale.readonly {
        padding: 4px 8px;
        font-size: 12px;
      }
      input {
        width: 7.5em;
        min-width: 0;
        padding: 3px 6px;
        font-size: 13px;
        font-variant-numeric: tabular-nums;
      }
      button.lock {
        padding: 4px;
        border-color: transparent;
        background: none;
      }
      button.lock[aria-pressed='true'] {
        color: var(--me-primary);
        border-color: var(--me-primary);
        background: color-mix(in srgb, var(--me-primary) 12%, transparent);
      }
      .locked input {
        border-color: var(--me-primary);
      }
    `,
  ];

  constructor() {
    super();
    this.lockable = false;
    this.scale = 0;
    this.watch = ['scale-changed'];
  }

  protected override editorBound(ed: NonNullable<this['editor']>): void {
    // Al acercar o alejar, la escala se actualiza a la vez (no solo al terminar)
    let frame = 0;
    const onZoom = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => (this.scale = ed.getScale()));
    };
    ed.map.on('zoom', onZoom);
    this.track(() => {
      cancelAnimationFrame(frame);
      ed.map.off('zoom', onZoom);
    });
    this.scale = ed.getScale();
  }

  override render() {
    const ed = this.editor;
    if (!ed) return nothing;
    const locked = ed.getScaleLock();
    const shown = locked ?? roundScale(this.scale || ed.getScale());
    if (!this.lockable) {
      return html`<div class="scale readonly panel" role="status" title=${t('scale.title')} aria-label=${t('scale.current', { scale: formatNumber(shown) })}>1:${formatNumber(shown)}</div>`;
    }
    return html`<div class="scale panel ${locked ? 'locked' : ''}" title=${t('scale.title')}>
      1:<input
        type="text"
        inputmode="numeric"
        autocomplete="off"
        list="scales"
        aria-label=${t('scale.input')}
        .value=${live(formatNumber(shown))}
        @focus=${(e: Event) => (e.target as HTMLInputElement).select()}
        @keydown=${(e: KeyboardEvent) => {
          e.stopPropagation(); // sin atajos de teclado del editor mientras se escribe
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          if (e.key === 'Escape') {
            (e.target as HTMLInputElement).value = formatNumber(shown);
            (e.target as HTMLInputElement).blur();
          }
        }}
        @change=${(e: Event) => {
          const n = parseScale((e.target as HTMLInputElement).value);
          if (n) ed.zoomToScale(n);
          else (e.target as HTMLInputElement).value = formatNumber(shown);
        }}
      />
      <datalist id="scales">${SCALE_PRESETS.map((p) => html`<option value=${formatNumber(p)}></option>`)}</datalist>
      <button
        class="lock"
        aria-pressed=${locked ? 'true' : 'false'}
        title=${locked ? t('scale.unlock', { scale: formatNumber(locked) }) : t('scale.lock')}
        aria-label=${t('scale.lockLabel')}
        @click=${() => ed.setScaleLock(locked ? null : true)}
      >
        ${locked ? icons.lock : icons.unlock}
      </button>
    </div>`;
  }
}
