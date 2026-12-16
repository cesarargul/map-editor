import { css, html, nothing } from 'lit';
import { formatNumber, type GpsState } from '@map-editor/core';
import { EditorConsumer } from '../base.js';
import { icons } from '../icons.js';
import { controls, theme } from '../styles.js';
import { t } from '../i18n/index.js';

const MAX_ACCURACY = [3, 5, 10, 20, 50];
const AVERAGE = [1, 5, 10, 20, 30];
const MIN_DISTANCE = [1, 2, 5, 10, 20, 50];

/** Precisión de una lectura para mostrarla («±4 m»). */
export const accuracyText = (m: number) => `±${formatNumber(m, { maximumFractionDigits: m < 10 ? 1 : 0 })} m`;

/**
 * Botón «GPS»: sigue la posición del dispositivo. Encendido, aparece un botón con el estado (precisión
 * y altitud) y los ajustes de captura: seguir la posición, precisión máxima, promedio, distancia entre
 * vértices al grabar, altitud como Z y formulario de atributos.
 */
export class MeGps extends EditorConsumer {
  static override properties = { ...EditorConsumer.properties, settingsOpen: { state: true } };
  declare settingsOpen: boolean;

  static override styles = [
    theme,
    controls,
    css`
      :host {
        position: relative;
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .toggle,
      .gear {
        width: 40px;
        height: 40px;
        justify-content: center;
        background: var(--me-bg);
      }
      .toggle[aria-pressed='true'],
      .toggle[aria-pressed='true']:hover:not(:disabled) {
        background: var(--me-primary);
        color: var(--me-primary-contrast);
      }
      .toggle.searching svg {
        animation: blink 1.2s ease-in-out infinite;
      }
      @keyframes blink {
        50% {
          opacity: 0.35;
        }
      }
      .toggle.error {
        color: var(--me-deleted);
      }
      /* A la izquierda de los botones */
      .settings {
        position: absolute;
        right: calc(100% + 8px);
        top: 0;
        width: max-content;
        max-width: min(300px, calc(100vw - 80px));
        max-height: min(70vh, 520px);
        overflow: auto;
        padding: 10px 12px;
        display: grid;
        gap: 10px;
      }
      /* Abajo de la pantalla (móvil): se abre hacia arriba */
      :host([up]) .settings {
        top: auto;
        bottom: 0;
      }
      .status {
        font-weight: 600;
      }
      .status.bad {
        color: var(--me-modified);
      }
      .error {
        color: var(--me-deleted);
      }
      label {
        display: flex;
        align-items: center;
        gap: 8px;
      }
      label.row {
        justify-content: space-between;
      }
      input[type='checkbox'] {
        width: 18px;
        height: 18px;
        flex: none;
      }
      select {
        padding: 6px 8px;
      }
      .note {
        font-size: 12px;
        color: var(--me-fg-muted);
        max-width: 270px;
      }
      button.center {
        justify-content: center;
      }
    `,
  ];

  constructor() {
    super();
    this.settingsOpen = false;
    this.watch = ['gps-changed'];
  }

  private toggle(): void {
    const ed = this.editor;
    if (!ed) return;
    if (ed.getGpsState().status === 'off') ed.startGps();
    else {
      ed.stopGps();
      this.settingsOpen = false;
    }
  }

  override render() {
    const ed = this.editor;
    if (!ed || !ed.isGpsSupported()) return nothing;
    const g = ed.getGpsState();
    const on = g.status !== 'off';
    const title = t(on ? 'gps.off' : 'gps.on');
    return html`
      <button class="panel icon toggle ${g.status}" aria-pressed=${on} title=${title} aria-label=${t('gps.label')} @click=${() => this.toggle()}>${icons.location}</button>
      ${on
        ? html`<button class="panel icon gear" title=${t('gps.settings')} aria-label=${t('gps.settings')} aria-expanded=${this.settingsOpen} @click=${() => (this.settingsOpen = !this.settingsOpen)}>${icons.settings}</button>`
        : nothing}
      ${on && this.settingsOpen ? this.renderSettings(g) : nothing}
    `;
  }

  private renderSettings(g: GpsState) {
    const ed = this.editor!;
    const s = g.settings;
    const fix = g.fix;
    const sel = (value: number, options: number[], label: (n: number) => string, set: (n: number) => void) => html`<select @change=${(e: Event) => set(Number((e.target as HTMLSelectElement).value))}>
      ${[...new Set([...options, value])].sort((a, b) => a - b).map((n) => html`<option value=${n} ?selected=${n === value}>${label(n)}</option>`)}
    </select>`;
    return html`<div class="settings panel" role="group" aria-label=${t('gps.settings')}>
      <div class="status ${fix && fix.accuracy > s.maxAccuracy ? 'bad' : ''}" role="status">
        ${fix
          ? html`${t('gps.accuracy', { accuracy: accuracyText(fix.accuracy) })}${fix.altitude !== null ? html` · ${t('gps.altitude', { altitude: formatNumber(fix.altitude, { maximumFractionDigits: 1 }) })}` : nothing}`
          : t('gps.searching')}
      </div>
      ${g.error ? html`<div class="error">${g.error}</div>` : nothing}
      <button class="outline center" ?disabled=${!fix} @click=${() => ed.centerOnGps()}>${icons.location} ${t('gps.center')}</button>
      <label><input type="checkbox" .checked=${s.follow} @change=${(e: Event) => ed.setGpsSettings({ follow: (e.target as HTMLInputElement).checked })} />${t('gps.follow')}</label>
      <label class="row">${t('gps.maxAccuracy')} ${sel(s.maxAccuracy, MAX_ACCURACY, (n) => `${n} m`, (n) => ed.setGpsSettings({ maxAccuracy: n }))}</label>
      <label class="row">${t('gps.average')} ${sel(s.average, AVERAGE, (n) => (n === 1 ? t('gps.average.none') : t('gps.average.n', { count: n })), (n) => ed.setGpsSettings({ average: n }))}</label>
      <label class="row">${t('gps.minDistance')} ${sel(s.minDistance, MIN_DISTANCE, (n) => `${n} m`, (n) => ed.setGpsSettings({ minDistance: n }))}</label>
      <label><input type="checkbox" .checked=${s.useAltitude} @change=${(e: Event) => ed.setGpsSettings({ useAltitude: (e.target as HTMLInputElement).checked })} />${t('gps.useAltitude')}</label>
      ${s.useAltitude ? html`<div class="note">${t('gps.note.altitude')}</div>` : nothing}
      <label><input type="checkbox" .checked=${s.askAttributes} @change=${(e: Event) => ed.setGpsSettings({ askAttributes: (e.target as HTMLInputElement).checked })} />${t('gps.askAttributes')}</label>
      <div class="note">${t('gps.note.capture')}</div>
    </div>`;
  }
}
