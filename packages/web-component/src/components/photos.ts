import { css, html, nothing, type PropertyValues } from 'lit';
import { formatNumber, photoName, PHOTO_MIN_QUALITY, PHOTO_SIZES, type FeatureRef, type PhotoFormat } from '@map-editor/core';
import { EditorConsumer } from '../base.js';
import { icons } from '../icons.js';
import { controls, theme } from '../styles.js';
import { t, type UiKey } from '../i18n/index.js';

type LevelKey = 'low' | 'medium' | 'good' | 'high' | 'veryHigh' | 'max';

/** Nivel de una calidad de compresión, con su explicación (cambia con el formato en el máximo). */
export function qualityLevel(q: number, format: PhotoFormat): { label: UiKey; text: UiKey } {
  const level: LevelKey = q >= 1 ? 'max' : q >= 0.96 ? 'veryHigh' : q >= 0.9 ? 'high' : q >= 0.8 ? 'good' : q >= 0.65 ? 'medium' : 'low';
  const text = level === 'max' ? (`photos.quality.max.${format}` as const) : (`photos.quality.${level}.text` as const);
  return { label: `photos.quality.${level}` as UiKey, text: text as UiKey };
}

/**
 * Fotos de una entidad, dentro del panel de atributos: miniaturas, botones para hacer una foto con
 * la cámara o elegirlas de la galería, y un visor a pantalla completa (anterior/siguiente, descargar
 * y quitar).
 */
export class MeFeaturePhotos extends EditorConsumer {
  static override properties = { ...EditorConsumer.properties, featureRef: { attribute: false }, urls: { state: true }, viewing: { state: true }, settingsOpen: { state: true }, draftQuality: { state: true } };
  declare featureRef: FeatureRef | null;
  /** URL de cada foto (`null`: no está guardada en este navegador). */
  declare urls: Map<string, string | null>;
  /** Índice de la foto abierta en el visor. */
  declare viewing: number | null;
  /** Ajustes de resolución y formato desplegados. */
  declare settingsOpen: boolean;
  /** Calidad mientras se arrastra la barra (se aplica al soltarla). */
  declare draftQuality: number | null;
  private loadedKey = '';
  private loadSeq = 0;

  static override styles = [
    theme,
    controls,
    css`
      :host {
        display: block;
        position: relative;
        margin-top: 10px;
      }
      h4 {
        margin: 0 0 6px;
        font-size: 12px;
        font-weight: 600;
        color: var(--me-fg-muted);
      }
      .grid {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
      }
      .thumb {
        width: 72px;
        height: 72px;
        padding: 0;
        border-radius: 6px;
        overflow: hidden;
        justify-content: center;
        background: var(--me-bg-muted, #eee);
      }
      .thumb img {
        width: 100%;
        height: 100%;
        object-fit: cover;
        display: block;
      }
      .thumb.missing {
        flex-direction: column;
        font-size: 10px;
        color: var(--me-fg-muted);
        padding: 4px;
        text-align: center;
        word-break: break-all;
      }
      .actions {
        display: flex;
        gap: 6px;
        margin-top: 6px;
        flex-wrap: wrap;
      }
      /* Botones que abren el selector de ficheros (el <input> va dentro, oculto) */
      label.button {
        position: relative;
        overflow: hidden;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 8px 12px;
        min-height: 40px;
        box-sizing: border-box;
        border: 1px solid var(--me-border);
        border-radius: 6px;
        cursor: pointer;
        background: var(--me-bg);
        color: var(--me-fg);
      }
      label.button:hover {
        background: var(--me-hover, rgba(0, 0, 0, 0.05));
      }
      label.button input {
        position: absolute;
        left: 0;
        top: 0;
        width: 1px;
        height: 1px;
        opacity: 0;
        pointer-events: none;
      }
      /* <dialog> modal: va en la capa superior del navegador, por encima de paneles y avisos */
      dialog.viewer {
        position: fixed;
        inset: 0;
        width: 100%;
        height: 100%;
        max-width: none;
        max-height: none;
        margin: 0;
        padding: 0;
        border: none;
        background: #000;
        color: #fff;
        box-sizing: border-box;
      }
      dialog.viewer[open] {
        display: flex;
        flex-direction: column;
      }
      dialog.viewer::backdrop {
        background: rgba(0, 0, 0, 0.6);
      }
      .viewer header {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 8px;
      }
      .viewer .name {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-size: 13px;
      }
      .viewer button,
      .viewer a {
        color: #fff;
        background: transparent;
        border: none;
        min-width: 40px;
        min-height: 40px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        border-radius: 6px;
      }
      .viewer button:hover:not(:disabled),
      .viewer a:hover {
        background: rgba(255, 255, 255, 0.15);
      }
      .viewer button:disabled {
        opacity: 0.3;
      }
      .viewer .stage {
        flex: 1;
        min-height: 0;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 0 8px 8px;
      }
      .viewer img {
        max-width: 100%;
        max-height: 100%;
        object-fit: contain;
      }
      .settings {
        display: grid;
        gap: 6px;
        margin-top: 8px;
        padding: 8px;
        border: 1px solid var(--me-border);
        border-radius: 6px;
      }
      .settings label {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .settings select {
        padding: 6px 8px;
      }
      .quality {
        display: grid;
        gap: 4px;
      }
      .quality.off {
        opacity: 0.5;
      }
      .quality output {
        font-variant-numeric: tabular-nums;
        font-weight: 600;
      }
      .quality input[type='range'] {
        width: 100%;
        min-height: 32px;
        margin: 0;
      }
      .settings .note {
        margin: 0;
        font-size: 12px;
        color: var(--me-fg-muted);
      }
      .settings-toggle {
        min-width: 40px;
        min-height: 40px;
        justify-content: center;
      }
      .viewer .nav button {
        font-size: 32px;
        min-width: 56px;
      }
      .viewer .nav {
        display: flex;
        justify-content: center;
        gap: 24px;
        padding: 0 0 12px;
      }
      .viewer .missing {
        color: #ccc;
        text-align: center;
        padding: 16px;
      }
    `,
  ];

  constructor() {
    super();
    this.featureRef = null;
    this.urls = new Map();
    this.viewing = null;
    this.settingsOpen = false;
    this.draftQuality = null;
    this.watch = ['features-changed', 'layers-changed', 'photo-settings-changed'];
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.revoke(this.urls);
    this.urls = new Map();
    this.loadedKey = '';
  }

  private paths(): string[] {
    return this.editor && this.featureRef ? this.editor.getFeaturePhotos(this.featureRef) : [];
  }

  protected override updated(changed: PropertyValues): void {
    super.updated(changed);
    const paths = this.paths();
    const key = `${this.featureRef?.layerId}/${this.featureRef?.featureId}|${paths.join(';')}`;
    if (key !== this.loadedKey) {
      this.loadedKey = key;
      void this.load(paths);
    }
    const dialog = this.renderRoot.querySelector<HTMLDialogElement>('dialog.viewer');
    if (dialog && !dialog.open) dialog.showModal();
  }

  /** Crea las URL de las fotos (reutiliza las que ya había). */
  private async load(paths: string[]): Promise<void> {
    const seq = ++this.loadSeq;
    const ed = this.editor;
    if (!ed) return;
    const next = new Map<string, string | null>();
    for (const p of paths) {
      if (this.urls.has(p)) {
        next.set(p, this.urls.get(p)!);
        continue;
      }
      const blob = await ed.getPhoto(p).catch(() => null);
      if (seq !== this.loadSeq) {
        this.revoke(new Map([...next].filter(([k]) => !this.urls.has(k))));
        return;
      }
      next.set(p, blob ? URL.createObjectURL(blob) : null);
    }
    this.revoke(new Map([...this.urls].filter(([k]) => !next.has(k))));
    this.urls = next;
    if (this.viewing !== null && this.viewing >= paths.length) this.viewing = paths.length ? paths.length - 1 : null;
  }

  private revoke(urls: Map<string, string | null>): void {
    for (const u of urls.values()) if (u) URL.revokeObjectURL(u);
  }

  private onKey = (e: KeyboardEvent) => {
    if (this.viewing === null) return;
    const n = this.paths().length;
    if (e.key === 'Escape') this.viewing = null;
    else if (e.key === 'ArrowLeft' && this.viewing > 0) this.viewing--;
    else if (e.key === 'ArrowRight' && this.viewing < n - 1) this.viewing++;
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  private async onFiles(e: Event): Promise<void> {
    const input = e.target as HTMLInputElement;
    const files = [...(input.files ?? [])];
    input.value = '';
    if (files.length && this.editor && this.featureRef) await this.editor.addPhotos(this.featureRef, files);
  }

  override render() {
    const ed = this.editor;
    const ref = this.featureRef;
    if (!ed || !ref) return nothing;
    const paths = this.paths();
    const canEdit = ed.getPhotoAvailability(ref) === null;
    if (!paths.length && !canEdit) return nothing;
    return html`
      <h4>${t('photos.title', { count: paths.length })}</h4>
      ${paths.length
        ? html`<div class="grid">
            ${paths.map((p, i) => {
              const url = this.urls.get(p);
              return url
                ? html`<button class="thumb" title=${photoName(p)} aria-label=${t('photos.open', { name: photoName(p) })} @click=${() => (this.viewing = i)}><img src=${url} alt="" /></button>`
                : html`<button class="thumb missing" title=${t('photos.missing')} aria-label=${t('photos.open', { name: photoName(p) })} @click=${() => (this.viewing = i)}>${icons.camera}<span>${photoName(p)}</span></button>`;
            })}
          </div>`
        : nothing}
      ${canEdit
        ? html`<div class="actions">
            <label class="button">${icons.camera} ${t('photos.camera')}<input type="file" accept="image/*" capture="environment" @change=${(e: Event) => void this.onFiles(e)} /></label>
            <label class="button">${icons.image} ${t('photos.gallery')}<input type="file" accept="image/*" multiple @change=${(e: Event) => void this.onFiles(e)} /></label>
            <button class="icon outline settings-toggle" title=${t('photos.settings')} aria-label=${t('photos.settings')} aria-expanded=${this.settingsOpen} @click=${() => (this.settingsOpen = !this.settingsOpen)}>${icons.settings}</button>
          </div>
          ${this.settingsOpen ? this.renderSettings() : nothing}`
        : nothing}
      ${this.viewing !== null && paths[this.viewing] ? this.renderViewer(paths, this.viewing, canEdit) : nothing}
    `;
  }

  private renderSettings() {
    const ed = this.editor!;
    const s = ed.getPhotoSettings();
    const sizes = [...new Set([...PHOTO_SIZES, s.maxSize])].sort((a, b) => (a === 0 ? 1 : b === 0 ? -1 : a - b));
    const q = this.draftQuality ?? s.quality;
    return html`<div class="settings" role="group" aria-label=${t('photos.settings')}>
      <label>
        <span>${t('photos.size')}</span>
        <select @change=${(e: Event) => ed.setPhotoSettings({ maxSize: Number((e.target as HTMLSelectElement).value) })}>
          ${sizes.map((n) => html`<option value=${n} ?selected=${n === s.maxSize}>${n ? t('photos.size.px', { size: formatNumber(n) }) : t('photos.size.original')}</option>`)}
        </select>
      </label>
      <label>
        <span>${t('photos.format')}</span>
        <select ?disabled=${s.maxSize === 0} @change=${(e: Event) => ed.setPhotoSettings({ format: (e.target as HTMLSelectElement).value as PhotoFormat })}>
          <option value="webp" ?selected=${s.format === 'webp'}>WebP</option>
          <option value="jpeg" ?selected=${s.format === 'jpeg'}>JPEG</option>
        </select>
      </label>
      <div class="quality ${s.maxSize === 0 ? 'off' : ''}">
        <label for="quality">
          <span>${t('photos.quality')}</span>
          <output for="quality">${formatNumber(Math.round(q * 100))} %</output>
        </label>
        <input
          id="quality"
          type="range"
          min=${PHOTO_MIN_QUALITY}
          max="1"
          step="0.01"
          .value=${String(q)}
          ?disabled=${s.maxSize === 0}
          aria-valuetext=${`${Math.round(q * 100)} % · ${t(qualityLevel(q, s.format).label)}`}
          @input=${(e: Event) => (this.draftQuality = Number((e.target as HTMLInputElement).value))}
          @change=${(e: Event) => {
            ed.setPhotoSettings({ quality: Number((e.target as HTMLInputElement).value) });
            this.draftQuality = null;
          }}
        />
        ${s.maxSize === 0 ? nothing : html`<p class="note level" role="status"><strong>${t(qualityLevel(q, s.format).label)}.</strong> ${t(qualityLevel(q, s.format).text)}</p>`}
      </div>
      <p class="note">${t(s.maxSize === 0 ? 'photos.note.original' : s.format === 'webp' ? 'photos.note.webp' : 'photos.note.jpeg')}</p>
    </div>`;
  }

  private renderViewer(paths: string[], i: number, canEdit: boolean) {
    const path = paths[i]!;
    const url = this.urls.get(path);
    const name = photoName(path);
    return html`<dialog
      class="viewer"
      aria-label=${t('photos.viewer')}
      @keydown=${this.onKey}
      @cancel=${(e: Event) => {
        e.preventDefault();
        this.viewing = null;
      }}
    >
      <header>
        <span class="name" title=${path}>${name} · ${i + 1}/${paths.length}</span>
        ${url ? html`<a href=${url} download=${name} title=${t('photos.download')} aria-label=${t('photos.download')}>${icons.download}</a>` : nothing}
        ${canEdit
          ? html`<button
              title=${t('photos.remove')}
              aria-label=${t('photos.remove')}
              @click=${() => {
                if (!confirm(t('photos.remove.confirm', { name }))) return;
                this.editor!.removePhoto(this.featureRef!, path);
              }}
            >
              ${icons.trash}
            </button>`
          : nothing}
        <button title=${t('photos.close')} aria-label=${t('photos.close')} @click=${() => (this.viewing = null)}>${icons.close}</button>
      </header>
      <div class="stage">${url ? html`<img src=${url} alt=${name} />` : html`<div class="missing">${t('photos.missing.long', { name })}</div>`}</div>
      ${paths.length > 1
        ? html`<div class="nav">
            <button aria-label=${t('photos.prev')} title=${t('photos.prev')} ?disabled=${i === 0} @click=${() => (this.viewing = i - 1)}>‹</button>
            <button aria-label=${t('photos.next')} title=${t('photos.next')} ?disabled=${i === paths.length - 1} @click=${() => (this.viewing = i + 1)}>›</button>
          </div>`
        : nothing}
    </dialog>`;
  }
}
