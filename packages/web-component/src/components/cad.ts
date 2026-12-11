import { css, html, nothing } from 'lit';
import { EditorConsumer } from '../base.js';
import { icons } from '../icons.js';
import { controls, theme } from '../styles.js';
import { t } from '../i18n/index.js';
import { dialogStyles } from './dialogs.js';

/** Operaciones CAD sobre la selección que piden datos. */
export type CadDialogKind = 'move-by' | 'points-along' | 'simplify' | 'densify';

const num = (v: string | undefined) => Number.parseFloat((v ?? '').trim().replace(',', '.'));

/** Diálogo de «Desplazar por distancia y rumbo», «Puntos sobre la línea», «Simplificar» y «Densificar». */
export class MeCadDialog extends EditorConsumer {
  static override properties = { ...EditorConsumer.properties, kind: { type: String }, byCount: { state: true } };
  declare kind: CadDialogKind;
  declare byCount: boolean;
  static override styles = [
    theme,
    controls,
    dialogStyles,
    css`
      .grid input[type='text'],
      .grid select {
        width: 100%;
      }
      label.check {
        grid-column: 2;
      }
      .seg {
        display: flex;
        gap: 12px;
        flex-wrap: wrap;
      }
    `,
  ];

  constructor() {
    super();
    this.kind = 'move-by';
    this.byCount = false;
  }

  override render() {
    const ed = this.editor;
    if (!ed) return nothing;
    const n = ed.getSelection().length;
    const title = t(`cad.${this.kind}.title`);
    return html`<div class="dialog panel" role="dialog" aria-modal="true" aria-label=${title} @keydown=${(e: KeyboardEvent) => e.key === 'Escape' && this.close()}>
      <header>
        <h2>${title} · ${t('features', { count: n })}</h2>
        <button class="icon" aria-label=${t('common.close')} @click=${this.close}>${icons.close}</button>
      </header>
      <form
        class="grid"
        @submit=${(e: Event) => {
          e.preventDefault();
          this.apply();
        }}
      >
        ${this.fields()}
        <button type="submit" hidden></button>
      </form>
      <footer>
        <button class="outline" @click=${this.close}>${t('common.cancel')}</button>
        <button class="primary" @click=${() => this.apply()}>${t(`cad.${this.kind}.apply`)}</button>
      </footer>
    </div>`;
  }

  private fields() {
    const ed = this.editor!;
    switch (this.kind) {
      case 'move-by':
        return html`<label for="dist">${t('numeric.distance')}</label>
          <input id="dist" type="text" inputmode="decimal" autocomplete="off" placeholder="m" />
          <label for="az">${t('numeric.bearing')}</label>
          <input id="az" type="text" inputmode="decimal" autocomplete="off" placeholder="0–360°" />
          <span></span>
          <p class="hint muted">${t('cad.move-by.hint')}</p>
          <label class="check"><input id="copy" type="checkbox" /> ${t('cad.move-by.copy')}</label>`;
      case 'points-along': {
        const pointLayers = ed.getLayers().filter((l) => l.editable && l.visible && (l.geometryKind === 'Point' || l.geometryKind === 'Mixed'));
        return html`<span></span>
          <div class="seg" role="radiogroup">
            <label><input type="radio" name="mode" .checked=${!this.byCount} @change=${() => (this.byCount = false)} /> ${t('cad.points-along.bySpacing')}</label>
            <label><input id="by-count" type="radio" name="mode" .checked=${this.byCount} @change=${() => (this.byCount = true)} /> ${t('cad.points-along.byCount')}</label>
          </div>
          ${this.byCount
            ? html`<label for="count">${t('cad.points-along.count')}</label>
                <input id="count" type="text" inputmode="numeric" autocomplete="off" value="4" />`
            : html`<label for="spacing">${t('cad.points-along.spacing')}</label>
                <input id="spacing" type="text" inputmode="decimal" autocomplete="off" placeholder="m" />`}
          <label class="check"><input id="ends" type="checkbox" checked /> ${t('cad.points-along.endpoints')}</label>
          <label for="target">${t('dialog.saveIn')}</label>
          <select id="target">
            <option value="">${t('dialog.newLayer')}</option>
            ${pointLayers.map((l) => html`<option value=${l.id}>${l.name}</option>`)}
          </select>
          <span></span>
          <p class="hint muted">${t('cad.points-along.hint')}</p>`;
      }
      case 'simplify':
      case 'densify':
        return html`<label for="dist">${t(`cad.${this.kind}.value`)}</label>
          <input id="dist" type="text" inputmode="decimal" autocomplete="off" placeholder="m" />
          <span></span>
          <p class="hint muted">${t(`cad.${this.kind}.hint`)}</p>`;
    }
  }

  protected override firstUpdated(): void {
    this.renderRoot.querySelector<HTMLInputElement>('input[type=text]')?.focus();
  }

  private close = () => this.fire('me-close-dialog');

  private apply(): void {
    const ed = this.editor!;
    const q = <T extends HTMLElement>(s: string) => this.renderRoot.querySelector<T>(s);
    const value = (s: string) => num(q<HTMLInputElement>(s)?.value);
    let done: unknown[] = [];
    switch (this.kind) {
      case 'move-by': {
        const azimuth = value('#az');
        done = ed.moveSelectionBy({ distance: value('#dist'), azimuth: Number.isFinite(azimuth) ? ((azimuth % 360) + 360) % 360 : Number.NaN, copy: !!q<HTMLInputElement>('#copy')?.checked });
        break;
      }
      case 'points-along':
        done = ed.pointsAlongSelection({
          ...(this.byCount ? { count: Math.round(value('#count')) } : { spacing: value('#spacing') }),
          endpoints: !!q<HTMLInputElement>('#ends')?.checked,
          targetLayerId: q<HTMLSelectElement>('#target')?.value || null,
        });
        break;
      case 'simplify':
        done = ed.simplifySelection({ tolerance: value('#dist') });
        break;
      case 'densify':
        done = ed.simplifySelection({ maxLength: value('#dist') });
        break;
    }
    if (done.length) this.close();
  }
}
