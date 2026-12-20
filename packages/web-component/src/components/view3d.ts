import { css, html, nothing } from 'lit';
import { EditorConsumer } from '../base.js';
import { icons } from '../icons.js';
import { controls, theme } from '../styles.js';
import { t } from '../i18n/index.js';
import { DEFAULT_TERRAIN_URL, formatNumber } from '@map-editor/core';

const EXAGGERATIONS = [0.5, 1, 1.5, 2, 3, 5, 10];

/**
 * Botón «3D»: activa la vista 3D (relieve y capas con Z a su cota). Con la vista activa aparece un
 * botón de ajustes con el relieve, la exageración vertical y las líneas verticales hasta el suelo.
 */
export class MeView3D extends EditorConsumer {
  static override properties = { ...EditorConsumer.properties, settingsOpen: { state: true }, pending: { state: true }, custom: { state: true } };
  declare settingsOpen: boolean;
  declare pending: boolean;
  /** Relieve base personalizado (URL propia) elegido, aunque aún no se haya escrito la URL. */
  declare custom: boolean;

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
      input.exaggeration {
        width: 72px;
        padding: 6px 8px;
      }
      .custom {
        display: grid;
        gap: 6px;
      }
      .custom input[type='url'] {
        width: 100%;
        min-width: 0;
        padding: 6px 8px;
        box-sizing: border-box;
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
    this.custom = false;
    this.watch = ['view3d-changed', 'layers-changed', 'dems-changed'];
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

  /** Relieve base: el mundial (AWS) o unas teselas propias (URL, codificación y zoom máximo). */
  private renderBase(s: ReturnType<NonNullable<MeView3D['editor']>['get3DSettings']>) {
    const ed = this.editor!;
    if (!s.terrain) return nothing;
    const custom = this.custom || s.terrainUrl !== DEFAULT_TERRAIN_URL;
    return html`<label class="row"
        >${t('view3d.base')}
        <select
          class="base"
          @change=${(e: Event) => {
            const v = (e.target as HTMLSelectElement).value;
            this.custom = v === 'custom';
            if (v === 'world') ed.set3DSettings({ terrainUrl: DEFAULT_TERRAIN_URL, terrainEncoding: 'terrarium', terrainMaxZoom: 15 });
          }}
        >
          <option value="world" ?selected=${!custom}>${t('view3d.base.world')}</option>
          <option value="custom" ?selected=${custom}>${t('view3d.base.custom')}</option>
        </select>
      </label>
      ${custom
        ? html`<div class="custom">
            <input
              type="url"
              inputmode="url"
              placeholder="https://…/{z}/{x}/{y}.png"
              aria-label=${t('view3d.base.url')}
              .value=${s.terrainUrl === DEFAULT_TERRAIN_URL ? '' : s.terrainUrl}
              @change=${(e: Event) => {
                const url = (e.target as HTMLInputElement).value.trim();
                if (!url) return;
                if (!/\{z\}/.test(url) || !/\{x\}/.test(url) || !/\{y\}/.test(url)) return ed.message('warning', t('view3d.base.badUrl'));
                ed.set3DSettings({ terrainUrl: url });
              }}
            />
            <label class="row"
              >${t('view3d.base.encoding')}
              <select class="encoding" @change=${(e: Event) => ed.set3DSettings({ terrainEncoding: (e.target as HTMLSelectElement).value as 'terrarium' | 'mapbox' })}>
                <option value="terrarium" ?selected=${s.terrainEncoding === 'terrarium'}>Terrarium</option>
                <option value="mapbox" ?selected=${s.terrainEncoding === 'mapbox'}>Terrain-RGB</option>
              </select>
            </label>
            <label class="row"
              >${t('view3d.base.maxZoom')}
              <input
                class="exaggeration"
                type="number"
                inputmode="numeric"
                min="1"
                max="20"
                step="1"
                .value=${String(s.terrainMaxZoom)}
                @change=${(e: Event) => {
                  const v = Math.round(Number((e.target as HTMLInputElement).value));
                  if (v >= 1 && v <= 20) ed.set3DSettings({ terrainMaxZoom: v });
                }}
              />
            </label>
          </div>`
        : nothing}`;
  }

  override render() {
    const ed = this.editor;
    if (!ed) return nothing;
    const on = ed.is3DView();
    const s = ed.get3DSettings();
    const has3D = ed.getLayers().some((l) => l.visible && l.source.hasZ);
    const dems = ed.getDems().filter((d) => d.visible);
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
              <span>
                ×
                <input
                  class="exaggeration"
                  type="text"
                  inputmode="decimal"
                  autocomplete="off"
                  list="me-exaggerations"
                  aria-label=${t('view3d.exaggeration')}
                  .value=${formatNumber(s.exaggeration)}
                  @change=${(e: Event) => {
                    const input = e.target as HTMLInputElement;
                    const v = Number(input.value.replace(',', '.'));
                    if (Number.isFinite(v) && v > 0) ed.set3DSettings({ exaggeration: Math.min(50, Math.max(0.1, Math.round(v * 10) / 10)) });
                    input.value = formatNumber(ed.get3DSettings().exaggeration);
                  }}
                />
                <datalist id="me-exaggerations">${EXAGGERATIONS.map((x) => html`<option value=${x}></option>`)}</datalist>
              </span>
            </label>
            ${this.renderBase(s)}
            <label><input type="checkbox" .checked=${s.dropLines} @change=${(e: Event) => ed.set3DSettings({ dropLines: (e.target as HTMLInputElement).checked })} />${t('view3d.dropLines')}</label>
            <div class="note">${t(s.terrain ? 'view3d.note.terrain' : 'view3d.note.flat')}</div>
            ${has3D ? nothing : html`<div class="note">${t('view3d.note.noZ')}</div>`}
            ${dems.length && s.terrain ? html`<div class="note dem-note">${t('view3d.note.dem', { names: dems.map((d) => d.name).join(', ') })}</div>` : nothing}
          </div>`
        : nothing}
    `;
  }
}
