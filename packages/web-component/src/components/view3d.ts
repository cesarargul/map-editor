import { css, html, nothing } from 'lit';
import { EditorConsumer } from '../base.js';
import { icons } from '../icons.js';
import { controls, theme } from '../styles.js';
import { t } from '../i18n/index.js';

const EXAGGERATIONS = [1, 1.5, 2, 3, 5, 10];

/**
 * Botón «3D»: activa la vista 3D (relieve y capas con Z a su cota). Con la vista activa aparece un
 * botón de ajustes con el relieve, la exageración vertical y las líneas verticales hasta el suelo.
 */
export class MeView3D extends EditorConsumer {
  static override properties = { ...EditorConsumer.properties, settingsOpen: { state: true }, pending: { state: true } };
  declare settingsOpen: boolean;
  declare pending: boolean;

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
      .toggle {
        font-weight: 700;
      }
      .toggle[aria-pressed='true'],
      .toggle[aria-pressed='true']:hover:not(:disabled) {
        background: var(--me-primary);
        color: var(--me-primary-contrast);
      }
      /* A la izquierda de los botones */
      .settings {
        position: absolute;
        right: calc(100% + 8px);
        top: 0;
        width: max-content;
        max-width: min(300px, calc(100vw - 80px));
        padding: 10px 12px;
        display: grid;
        gap: 10px;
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
      }
      select {
        padding: 6px 8px;
      }
      .note {
        font-size: 12px;
        color: var(--me-fg-muted);
        max-width: 270px;
      }
    `,
  ];

  constructor() {
    super();
    this.settingsOpen = false;
    this.pending = false;
    this.watch = ['view3d-changed', 'layers-changed'];
  }

  private async toggle(): Promise<void> {
    const ed = this.editor;
    if (!ed || this.pending) return;
    this.pending = true;
    try {
      const on = await ed.set3DView(!ed.is3DView());
      if (!on) this.settingsOpen = false;
    } finally {
      this.pending = false;
    }
  }

  override render() {
    const ed = this.editor;
    if (!ed) return nothing;
    const on = ed.is3DView();
    const s = ed.get3DSettings();
    const has3D = ed.getLayers().some((l) => l.visible && l.source.hasZ);
    return html`
      <button class="panel toggle" aria-pressed=${on} ?disabled=${this.pending} title=${t(on ? 'view3d.off' : 'view3d.on')} @click=${() => void this.toggle()}>3D</button>
      ${on
        ? html`<button class="panel icon gear" title=${t('view3d.settings')} aria-label=${t('view3d.settings')} aria-expanded=${this.settingsOpen} @click=${() => (this.settingsOpen = !this.settingsOpen)}>${icons.settings}</button>`
        : nothing}
      ${on && this.settingsOpen
        ? html`<div class="settings panel" role="group" aria-label=${t('view3d.settings')}>
            <label><input type="checkbox" .checked=${s.terrain} @change=${(e: Event) => ed.set3DSettings({ terrain: (e.target as HTMLInputElement).checked })} />${t('view3d.terrain')}</label>
            <label class="row"
              >${t('view3d.exaggeration')}
              <select @change=${(e: Event) => ed.set3DSettings({ exaggeration: Number((e.target as HTMLSelectElement).value) })}>
                ${[...new Set([...EXAGGERATIONS, s.exaggeration])].sort((a, b) => a - b).map((x) => html`<option value=${x} ?selected=${x === s.exaggeration}>×${x}</option>`)}
              </select>
            </label>
            <label><input type="checkbox" .checked=${s.dropLines} @change=${(e: Event) => ed.set3DSettings({ dropLines: (e.target as HTMLInputElement).checked })} />${t('view3d.dropLines')}</label>
            <div class="note">${t(s.terrain ? 'view3d.note.terrain' : 'view3d.note.flat')}</div>
            ${has3D ? nothing : html`<div class="note">${t('view3d.note.noZ')}</div>`}
          </div>`
        : nothing}
    `;
  }
}
