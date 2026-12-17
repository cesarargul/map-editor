import { css, html, nothing, type PropertyValues } from 'lit';
import {
  AssistantSession,
  assistantHost,
  createProvider,
  defaultAssistantSettings,
  upgradeAssistantSettings,
  downloadBlob,
  detectDictationEnv,
  getPreset,
  planDictation,
  transcribeModelFor,
  transcribeSpeech,
  t as coreT,
  formatNumber,
  isAssistantConfigured,
  PROVIDER_PRESETS,
  ProviderError,
  type AssistantActivity,
  type AssistantSettings,
  type ChatEntry,
  type DictationMode,
  type ModelInfo,
  type TokenUsage,
} from '@map-editor/core';
import { EditorConsumer } from '../base.js';
import { icons } from '../icons.js';
import { controls, theme } from '../styles.js';
import { t } from '../i18n/index.js';
import { SpeechCapture } from './speech.js';
import { markdown } from './markdown.js';
import { DEFAULT_CATALOG_URL, loadCatalog } from './catalog.js';

/** Dónde se guarda la configuración en el navegador (fuera de la sesión autoguardada). */
export const ASSISTANT_STORAGE_KEY = 'map-editor:assistant';

interface Stored {
  settings: AssistantSettings;
  /** Datos del modelo elegido (máximo de salida, capacidades), si se conocen. */
  modelInfo?: ModelInfo;
}

/** Configuración guardada del asistente (también la usa el dictado de atributos). */
export function loadAssistantSettings(): Stored {
  return loadStored();
}

/** Aviso en la ventana cuando cambia la configuración guardada (el micrófono se actualiza). */
export const ASSISTANT_SETTINGS_EVENT = 'map-editor-assistant-settings';

/** Duración legible: «0,4 s», «8 s», «1 min 05 s». */
export function durationText(ms: number): string {
  if (ms < 9950) return `${formatNumber(Math.max(0, ms) / 1000, { maximumFractionDigits: 1 })} s`;
  const secs = Math.round(ms / 1000);
  return secs < 60 ? `${secs} s` : `${Math.floor(secs / 60)} min ${String(secs % 60).padStart(2, '0')} s`;
}

/** «12 s · 3.412 tokens (3.100 de entrada, 2.800 de ellos en caché; 312 de salida) · 3 llamadas». */
function usageText(e: { ms: number; requests: number; usage?: TokenUsage }): string {
  const parts = [durationText(e.ms)];
  const u = e.usage;
  if (u) {
    const n = (v: number) => formatNumber(v, { maximumFractionDigits: 0 });
    const detail = u.cached ? t('assistant.usage.detailCached', { input: n(u.input), cached: n(u.cached), output: n(u.output) }) : t('assistant.usage.detail', { input: n(u.input), output: n(u.output) });
    parts.push(`${t('assistant.usage.tokens', { count: n(u.input + u.output) })} (${detail})`);
  } else parts.push(t('assistant.usage.noTokens'));
  if (e.requests > 1) parts.push(t('assistant.usage.requests', { count: e.requests }));
  return parts.join(' · ');
}

function loadStored(): Stored {
  try {
    const v = JSON.parse(localStorage.getItem(ASSISTANT_STORAGE_KEY) ?? 'null') as Partial<Stored> | null;
    if (v?.settings && typeof v.settings === 'object') return { settings: upgradeAssistantSettings({ ...defaultAssistantSettings(), ...v.settings }), ...(v.modelInfo ? { modelInfo: v.modelInfo } : {}) };
  } catch {
    /* almacenamiento no disponible */
  }
  return { settings: defaultAssistantSettings() };
}

function saveStored(s: Stored | null): void {
  try {
    if (s) localStorage.setItem(ASSISTANT_STORAGE_KEY, JSON.stringify(s));
    else localStorage.removeItem(ASSISTANT_STORAGE_KEY);
  } catch {
    /* almacenamiento no disponible */
  }
  window.dispatchEvent(new Event(ASSISTANT_SETTINGS_EVENT));
}

/**
 * Asistente IA: un chat en el que el usuario pide operaciones en lenguaje natural y la IA que él
 * elija (con su propia clave) las hace con las herramientas del editor. Incluye su configuración
 * (proveedor, URL, clave, modelo y límite de confirmación). Sigue montado aunque esté cerrado, para
 * no perder la conversación mientras la página está abierta.
 */
export class MeAssistant extends EditorConsumer {
  static override properties = {
    ...EditorConsumer.properties,
    open: { type: Boolean, reflect: true },
    view: { state: true },
    draft: { state: true },
    form: { state: true },
    models: { state: true },
    modelsLoading: { state: true },
    modelsError: { state: true },
    mic: { state: true },
    micSeconds: { state: true },
    catalogUrl: { type: String },
  };
  declare open: boolean;
  declare view: 'chat' | 'settings';
  declare draft: string;
  /** Configuración en edición (diálogo de ajustes). */
  declare form: AssistantSettings;
  declare models: ModelInfo[] | null;
  declare modelsLoading: boolean;
  declare modelsError: string;
  /** Dictado del mensaje: escuchando/grabando o transcribiendo. */
  declare mic: 'idle' | 'listening' | 'working';
  declare micSeconds: number;
  /** Catálogo de servicios WMS/WMTS en el que busca el asistente. */
  declare catalogUrl: string;

  private stored: Stored = loadStored();
  private session: AssistantSession | null = null;
  private offSession: (() => void) | null = null;
  private modelsCtrl: AbortController | null = null;
  private capture: SpeechCapture | null = null;
  private micCtrl: AbortController | null = null;
  /** Lo que había escrito antes de dictar (el dictado se añade detrás). */
  private draftBase = '';
  /** Repinta cada segundo el tiempo transcurrido mientras trabaja. */
  private ticker: ReturnType<typeof setInterval> | null = null;
  private wasBusy = false;

  static override styles = [
    theme,
    controls,
    css`
      :host {
        display: none;
      }
      :host([open]) {
        display: flex;
        flex-direction: column;
        min-height: 0;
        overflow: hidden;
      }
      header {
        display: flex;
        align-items: center;
        gap: 4px;
        padding: 6px 6px 6px 12px;
        border-bottom: 1px solid var(--me-border);
      }
      header h2 {
        font-size: 15px;
        margin: 0;
        display: flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
        flex: 1;
        cursor: default;
      }
      header .model {
        font-size: 12px;
        font-weight: normal;
        color: var(--me-fg-muted);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .body {
        flex: 1;
        min-height: 0;
        overflow: auto;
        overscroll-behavior: contain;
        padding: 10px 12px;
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .msg {
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        line-height: 1.4;
        max-width: 92%;
      }
      .user {
        align-self: flex-end;
        background: var(--me-primary);
        color: var(--me-primary-contrast);
        padding: 6px 10px;
        border-radius: 12px 12px 2px 12px;
      }
      .assistant {
        align-self: flex-start;
        white-space: normal;
      }
      .assistant > :first-child {
        margin-top: 0;
      }
      .assistant > :last-child {
        margin-bottom: 0;
      }
      .assistant p,
      .assistant ul,
      .assistant ol,
      .assistant pre,
      .assistant blockquote,
      .assistant .md-table {
        margin: 0 0 8px;
      }
      .assistant ul,
      .assistant ol {
        padding-left: 20px;
      }
      .assistant li > ul,
      .assistant li > ol,
      .assistant li > p {
        margin: 2px 0;
      }
      .assistant .md-h {
        margin-top: 10px;
      }
      .assistant .md-h1 {
        font-size: 1.1em;
      }
      .assistant code {
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 0.9em;
        background: var(--me-bg-alt);
        border-radius: 4px;
        padding: 0 3px;
      }
      .assistant pre {
        background: var(--me-bg-alt);
        border: 1px solid var(--me-border);
        border-radius: var(--me-radius);
        padding: 6px 8px;
        overflow-x: auto;
        white-space: pre;
      }
      .assistant pre code {
        background: none;
        padding: 0;
      }
      .assistant blockquote {
        border-left: 3px solid var(--me-border);
        padding-left: 8px;
        color: var(--me-fg-muted);
      }
      .assistant hr {
        border: none;
        border-top: 1px solid var(--me-border);
        margin: 8px 0;
      }
      .assistant a {
        color: var(--me-primary);
      }
      .assistant .md-table {
        max-width: 100%;
        overflow-x: auto;
      }
      .assistant table {
        border-collapse: collapse;
        font-size: 0.92em;
      }
      .assistant th,
      .assistant td {
        border: 1px solid var(--me-border);
        padding: 3px 6px;
        text-align: left;
        vertical-align: top;
      }
      .assistant th {
        background: var(--me-bg-alt);
      }
      .assistant.streaming::after {
        content: '▍';
        opacity: 0.6;
        animation: me-blink 1s steps(1) infinite;
      }
      @keyframes me-blink {
        50% {
          opacity: 0;
        }
      }
      .tool {
        align-self: stretch;
        display: grid;
        grid-template-columns: 20px 1fr;
        gap: 2px 8px;
        align-items: start;
        font-size: 13px;
        padding: 6px 8px;
        border: 1px solid var(--me-border);
        border-radius: var(--me-radius);
        background: var(--me-bg-alt);
      }
      .tool .label {
        font-weight: 600;
      }
      .tool .summary {
        grid-column: 2;
        color: var(--me-fg-muted);
        overflow-wrap: anywhere;
      }
      .tool.error .summary {
        color: var(--me-deleted);
      }
      .tool .status {
        display: flex;
        width: 20px;
        height: 20px;
        align-items: center;
        justify-content: center;
      }
      .tool .status svg {
        width: 16px;
        height: 16px;
      }
      .tool.done .status {
        color: var(--me-new);
      }
      .tool.error .status,
      .tool.declined .status {
        color: var(--me-deleted);
      }
      .tool.pending {
        border-color: var(--me-modified);
      }
      .confirm {
        grid-column: 1 / -1;
        display: flex;
        flex-direction: column;
        gap: 6px;
        margin-top: 4px;
      }
      .tool .download {
        grid-column: 1 / -1;
        display: flex;
        justify-content: flex-end;
        margin-top: 4px;
      }
      .tool .download button {
        min-height: 36px;
      }
      .confirm .buttons {
        display: flex;
        gap: 8px;
        justify-content: flex-end;
      }
      .spinner {
        width: 14px;
        height: 14px;
        border: 2px solid var(--me-border);
        border-top-color: var(--me-primary);
        border-radius: 50%;
        animation: me-spin 0.8s linear infinite;
      }
      @keyframes me-spin {
        to {
          transform: rotate(360deg);
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .spinner {
          animation-duration: 2.4s;
        }
      }
      /* Lo que está haciendo (siempre visible mientras trabaja, para que no parezca que ha terminado) */
      .activity {
        display: flex;
        align-items: center;
        gap: 8px;
        font-size: 13px;
        color: var(--me-fg-muted);
        padding: 2px 0;
      }
      .activity .what {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .activity .elapsed {
        font-variant-numeric: tabular-nums;
        opacity: 0.8;
      }
      .dots {
        display: inline-flex;
        gap: 3px;
        flex: none;
      }
      .dots i {
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: var(--me-primary);
        animation: me-bounce 1.2s ease-in-out infinite;
      }
      .dots i:nth-child(2) {
        animation-delay: 0.15s;
      }
      .dots i:nth-child(3) {
        animation-delay: 0.3s;
      }
      @keyframes me-bounce {
        0%,
        60%,
        100% {
          transform: translateY(0);
          opacity: 0.35;
        }
        30% {
          transform: translateY(-4px);
          opacity: 1;
        }
      }
      .activity.confirm .dots i {
        background: var(--me-modified);
      }
      /* Avance de un proceso largo */
      .tool .progress {
        grid-column: 2;
        display: flex;
        align-items: center;
        gap: 8px;
        font-size: 12px;
        color: var(--me-fg-muted);
        font-variant-numeric: tabular-nums;
      }
      .tool .progress .bar {
        flex: 1;
        height: 4px;
        border-radius: 2px;
        background: var(--me-border);
        overflow: hidden;
      }
      .tool .progress .bar > div {
        height: 100%;
        background: var(--me-primary);
        transition: width 0.2s;
      }
      /* Miniatura de lo que capturó el asistente; al tocarla ocupa todo el ancho */
      .tool .capture {
        grid-column: 2;
        justify-self: start;
        padding: 0;
        border: 1px solid var(--me-border);
        border-radius: 6px;
        background: none;
        overflow: hidden;
        cursor: zoom-in;
        line-height: 0;
      }
      .tool .capture img {
        display: block;
        max-width: 160px;
        max-height: 100px;
      }
      .tool .capture.big {
        justify-self: stretch;
        cursor: zoom-out;
      }
      .tool .capture.big img {
        max-width: 100%;
        max-height: none;
        width: 100%;
      }
      /* Icono de la cabecera: late mientras trabaja (se ve también con el panel plegado) */
      header h2 .icon-wrap.busy svg {
        color: var(--me-primary);
        animation: me-pulse 1.4s ease-in-out infinite;
      }
      @keyframes me-pulse {
        50% {
          opacity: 0.35;
          transform: scale(0.85);
        }
      }
      header .model.busy {
        color: var(--me-primary);
      }
      @media (prefers-reduced-motion: reduce) {
        .dots i,
        header h2 .icon-wrap.busy svg {
          animation-duration: 3.6s;
        }
        .assistant.streaming::after {
          animation: none;
        }
      }
      .error-msg {
        color: var(--me-deleted);
        font-size: 13px;
        overflow-wrap: anywhere;
      }
      /* Tiempo y tokens de cada petición, discreto al pie de la respuesta */
      .usage {
        align-self: flex-end;
        color: var(--me-fg-muted);
        font-size: 11px;
        font-variant-numeric: tabular-nums;
        text-align: right;
        margin-top: -4px;
      }
      .notice {
        color: var(--me-fg-muted);
        font-size: 13px;
        font-style: italic;
      }
      .empty {
        color: var(--me-fg-muted);
        font-size: 13px;
      }
      .empty ul {
        padding-left: 18px;
        margin: 6px 0 0;
      }
      .empty li button {
        text-align: left;
        padding: 2px 0;
        color: var(--me-primary);
        background: none;
        border: none;
        min-height: 0;
      }
      form.input {
        display: flex;
        gap: 6px;
        align-items: flex-end;
        padding: 8px;
        border-top: 1px solid var(--me-border);
      }
      .draft {
        flex: 1;
        min-width: 0;
        position: relative;
        display: flex;
      }
      .draft button.clear {
        position: absolute;
        top: 4px;
        right: 4px;
        width: 32px;
        height: 32px;
        padding: 0;
        border: none;
        background: transparent;
        color: var(--me-fg-muted);
      }
      .draft button.clear svg {
        width: 16px;
        height: 16px;
      }
      .draft textarea {
        padding-right: 36px;
      }
      textarea {
        flex: 1;
        resize: none;
        min-height: 40px;
        max-height: 120px;
        padding: 8px 10px;
        font: inherit;
        font-size: 15px;
      }
      form.input button {
        width: 40px;
        height: 40px;
        justify-content: center;
      }
      form.input button.mic.disabled {
        opacity: 0.5;
      }
      form.input button.mic.on {
        background: var(--me-deleted);
        border-color: var(--me-deleted);
        color: #fff;
        animation: me-mic 1.2s ease-in-out infinite;
      }
      @keyframes me-mic {
        50% {
          box-shadow: 0 0 0 5px color-mix(in srgb, var(--me-deleted) 30%, transparent);
        }
      }
      @media (prefers-reduced-motion: reduce) {
        form.input button.mic.on {
          animation: none;
        }
      }
      .mic-line {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 6px 10px 0;
        font-size: 13px;
        color: var(--me-fg-muted);
      }
      .mic-line span {
        flex: 1;
        min-width: 0;
      }
      .mic-line button {
        min-height: 0;
        padding: 2px 8px;
      }
      .settings {
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .settings label {
        display: flex;
        flex-direction: column;
        gap: 4px;
        font-size: 13px;
      }
      .settings .field {
        display: flex;
        flex-direction: column;
        gap: 4px;
        font-size: 13px;
      }
      .settings .row {
        display: flex;
        gap: 6px;
        align-items: center;
      }
      .settings .row > :first-child {
        flex: 1;
        min-width: 0;
      }
      .settings input,
      .settings select {
        width: 100%;
        box-sizing: border-box;
      }
      .hint {
        font-size: 12px;
        color: var(--me-fg-muted);
        margin: 0;
      }
      fieldset.dictation {
        border: 1px solid var(--me-border);
        border-radius: var(--me-radius);
        padding: 8px 10px 10px;
        margin: 0;
        display: flex;
        flex-direction: column;
        gap: 8px;
        min-width: 0;
      }
      fieldset.dictation legend {
        font-size: 13px;
        font-weight: 600;
        padding: 0 4px;
      }
      .mic-status.on {
        color: var(--me-new);
      }
      .warn {
        font-size: 12px;
        color: var(--me-modified);
        margin: 0;
      }
      .settings footer {
        display: flex;
        gap: 8px;
        justify-content: space-between;
        flex-wrap: wrap;
      }
      .settings footer .end {
        display: flex;
        gap: 8px;
        margin-left: auto;
      }
    `,
  ];

  constructor() {
    super();
    this.open = false;
    this.view = isAssistantConfigured(this.stored.settings) ? 'chat' : 'settings';
    this.draft = '';
    this.mic = 'idle';
    this.micSeconds = 0;
    this.form = { ...this.stored.settings };
    this.models = null;
    this.modelsLoading = false;
    this.modelsError = '';
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.session?.stop();
    this.offSession?.();
    this.offSession = null;
    this.modelsCtrl?.abort();
    this.cancelMic();
    this.setTicker(false);
  }

  protected override updated(changed: PropertyValues<this>): void {
    if (changed.has('open') && this.open) this.focusInput();
    const busy = !!this.session?.busy;
    this.setTicker(busy);
    if (busy !== this.wasBusy) {
      this.wasBusy = busy;
      // Para el botón del asistente con el panel cerrado (late mientras trabaja; aviso al terminar)
      this.fire('me-assistant-busy', { busy });
    }
  }

  private setTicker(on: boolean): void {
    if (on && !this.ticker) this.ticker = setInterval(() => this.requestUpdate(), 1000);
    else if (!on && this.ticker) {
      clearInterval(this.ticker);
      this.ticker = null;
    }
  }

  /** Texto de lo que está haciendo. */
  private activityText(a: AssistantActivity): string {
    const tool = a.tool ?? '';
    switch (a.phase) {
      case 'thinking':
        return t('assistant.activity.thinking');
      case 'writing':
        return t('assistant.activity.writing');
      case 'preparing':
        return t('assistant.activity.preparing', { tool });
      case 'running':
        return t('assistant.activity.running', { tool });
      case 'confirm':
        return t('assistant.activity.confirm');
    }
  }

  private renderActivity(a: AssistantActivity, started: number) {
    // Tiempo desde que se envió el mensaje (no desde la fase): es lo que se percibe como espera
    const secs = Math.floor((Date.now() - started) / 1000);
    return html`<div class="activity ${a.phase}" role="status">
      <span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>
      <span class="what">${this.activityText(a)}</span>
      ${secs >= 3 ? html`<span class="elapsed" aria-hidden="true">· ${durationText(secs * 1000)}</span>` : nothing}
    </div>`;
  }

  /** Sesión de chat con la configuración guardada (nueva si ha cambiado). */
  private getSession(): AssistantSession | null {
    if (this.session) return this.session;
    const ed = this.editor;
    const { settings, modelInfo } = this.stored;
    if (!ed || !isAssistantConfigured(settings)) return null;
    const provider = createProvider(settings, { proxy: ed.getWmsProxy().url });
    this.session = new AssistantSession(assistantHost(ed, { catalog: () => loadCatalog(this.catalogUrl || DEFAULT_CATALOG_URL) }), {
      provider,
      model: settings.model,
      confirmAbove: settings.confirmAbove,
      ...(modelInfo && modelInfo.id === settings.model ? { modelInfo } : {}),
    });
    this.offSession = this.session.on('changed', () => {
      this.requestUpdate();
      void this.updateComplete.then(() => this.scrollToEnd());
    });
    return this.session;
  }

  private dropSession(): void {
    this.session?.stop();
    this.offSession?.();
    this.offSession = null;
    this.session = null;
  }

  private scrollToEnd(): void {
    const body = this.renderRoot.querySelector('.body');
    if (body) body.scrollTop = body.scrollHeight;
  }

  private focusInput(): void {
    void this.updateComplete.then(() => {
      // En el móvil no se abre el teclado solo: taparía el chat
      if (matchMedia?.('(pointer: coarse)').matches) return;
      this.renderRoot.querySelector<HTMLTextAreaElement>('textarea')?.focus();
    });
  }

  override render() {
    const settingsView = this.view === 'settings' || !isAssistantConfigured(this.stored.settings);
    const session = settingsView ? null : this.getSession();
    return html`
      <header>
        <h2>
          <span class=${session?.busy ? 'icon-wrap busy' : 'icon-wrap'} style="display:contents">${icons.assistant}</span><span>${t('assistant.title')}</span>
          ${!settingsView && this.stored.settings.model
              ? html`<span class="model" title=${this.stored.settings.model}>· ${this.stored.settings.model}</span>`
              : nothing}
        </h2>
        ${!settingsView && session?.entries.length
          ? html`<button class="icon" title=${t('assistant.newChat')} aria-label=${t('assistant.newChat')} @click=${this.newChat}>${icons.newChat}</button>`
          : nothing}
        ${isAssistantConfigured(this.stored.settings)
          ? html`<button
              class="icon ${settingsView ? 'active' : ''}"
              title=${t('assistant.settings')}
              aria-label=${t('assistant.settings')}
              aria-pressed=${settingsView}
              @click=${() => (settingsView ? this.closeSettings() : this.openSettings())}
            >
              ${icons.settings}
            </button>`
          : nothing}
        <button class="icon" title=${t('common.close')} aria-label=${t('common.close')} @click=${() => this.fire('me-close-assistant')}>${icons.close}</button>
      </header>
      ${settingsView ? html`<div class="body">${this.renderSettings()}</div>` : this.renderChat(session)}
    `;
  }

  private renderChat(session: AssistantSession | null) {
    const entries = session?.entries ?? [];
    const busy = !!session?.busy;
    return html`<div class="body" role="log" aria-live="polite">
        ${entries.length ? entries.map((e) => this.renderEntry(e, session!)) : this.renderEmpty()}
        ${session?.activity ? this.renderActivity(session.activity, session.startedAt) : nothing}
      </div>
      ${this.mic !== 'idle'
        ? html`<div class="mic-line" role="status">
            ${this.mic === 'working' ? html`<span class="spinner" aria-hidden="true" style="flex:none"></span>` : nothing}
            <span>${this.mic === 'working' ? t('assistant.mic.working') : this.capture?.method === 'browser' ? t('assistant.mic.listening') : t('assistant.mic.recording', { s: this.micSeconds })}</span>
            <button type="button" class="outline" @click=${() => this.cancelMic(true)}>${t('common.cancel')}</button>
          </div>`
        : nothing}
      <form class="input" @submit=${this.submit}>
        <div class="draft">
        <textarea
          rows="1"
          .value=${this.draft}
          placeholder=${t('assistant.placeholder')}
          aria-label=${t('assistant.placeholder')}
          @input=${(e: Event) => {
            const ta = e.target as HTMLTextAreaElement;
            this.draft = ta.value;
            ta.style.height = 'auto';
            ta.style.height = `${Math.min(ta.scrollHeight, 120)}px`;
          }}
          @keydown=${(e: KeyboardEvent) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
              e.preventDefault();
              this.submit();
            }
          }}
        ></textarea>
        ${this.draft
          ? html`<button type="button" class="clear" title=${t('assistant.clear')} aria-label=${t('assistant.clear')} @click=${this.clearDraft}>${icons.close}</button>`
          : nothing}
        </div>
        ${this.renderMic()}
        ${busy
          ? html`<button type="button" class="outline" title=${t('assistant.stop')} aria-label=${t('assistant.stop')} @click=${() => session?.stop()}>${icons.stop}</button>`
          : html`<button type="submit" class="primary" title=${t('assistant.send')} aria-label=${t('assistant.send')} ?disabled=${!this.draft.trim()}>${icons.send}</button>`}
      </form>`;
  }

  /** Micrófono junto a «Enviar»: dicta el mensaje (no lo envía, para poder revisarlo). */
  private renderMic() {
    const s = this.stored.settings;
    if ((s.dictation ?? 'auto') === 'off') return nothing;
    const plan = planDictation(s, detectDictationEnv(), this.stored.modelInfo);
    const on = this.mic === 'listening';
    const label = on ? t('assistant.mic.stop') : plan.method ? t('assistant.mic') : t('dictation.unavailable', { reason: coreT(plan.reason ?? '') });
    return html`<button
      type="button"
      class="outline mic ${on ? 'on' : ''} ${plan.method ? '' : 'disabled'}"
      title=${label}
      aria-label=${on ? t('assistant.mic.stop') : t('assistant.mic')}
      aria-pressed=${on}
      ?disabled=${this.mic === 'working'}
      @click=${() => this.toggleMic()}
    >
      ${icons.mic}
    </button>`;
  }

  private toggleMic(): void {
    if (this.mic === 'listening') {
      this.capture?.finish();
      return;
    }
    if (this.mic === 'working') return;
    const s = this.stored.settings;
    const plan = planDictation(s, detectDictationEnv(), this.stored.modelInfo);
    if (!plan.method) {
      this.editor?.message('warning', t('dictation.unavailable', { reason: coreT(plan.reason ?? '') }));
      return;
    }
    if (plan.method !== 'browser' && navigator.onLine === false) {
      this.editor?.message('warning', t('assistant.mic.offline'));
      return;
    }
    const method = plan.method;
    this.draftBase = this.draft.trimEnd();
    this.micSeconds = 0;
    const capture = new SpeechCapture(method, {
      interim: (text) => this.setDraft(this.joinDraft(text)),
      tick: (sec) => (this.micSeconds = sec),
      text: (text) => {
        this.capture = null;
        this.mic = 'idle';
        this.setDraft(this.joinDraft(text));
        if (!text) this.editor?.message('warning', t('dictation.noSpeech'));
        this.focusInput();
      },
      audio: (blob) => {
        this.capture = null;
        void this.transcribe(method === 'audio' ? 'audio' : 'transcribe', blob);
      },
      error: (message) => {
        this.capture = null;
        this.mic = 'idle';
        this.setDraft(this.draftBase);
        this.editor?.message('warning', message);
      },
    });
    this.capture = capture;
    this.mic = 'listening';
    void capture.start().then((ok) => {
      if (!ok && this.capture === capture) {
        this.capture = null;
        this.mic = 'idle';
      }
    });
  }

  private async transcribe(method: 'transcribe' | 'audio', blob: Blob): Promise<void> {
    const ed = this.editor;
    if (!ed) return;
    this.mic = 'working';
    const ctrl = new AbortController();
    this.micCtrl = ctrl;
    try {
      const { settings, modelInfo } = this.stored;
      const text = await transcribeSpeech(settings, method, blob, { proxy: ed.getWmsProxy().url, ...(modelInfo ? { modelInfo } : {}), signal: ctrl.signal });
      if (ctrl.signal.aborted) return;
      this.setDraft(this.joinDraft(text));
      if (!text) ed.message('warning', t('dictation.noSpeech'));
      this.focusInput();
    } catch (err) {
      if (ctrl.signal.aborted || (err as Error)?.name === 'AbortError') return;
      ed.message('warning', err instanceof ProviderError && err.network ? t('assistant.mic.offline') : t('dictation.failed', { error: (err as Error)?.message ?? String(err) }));
    } finally {
      if (this.micCtrl === ctrl) {
        this.micCtrl = null;
        this.mic = 'idle';
      }
    }
  }

  /** Para el dictado sin escribir nada (`restore`: deja el mensaje como estaba antes de dictar). */
  private cancelMic(restore = false): void {
    const wasListening = this.mic === 'listening';
    this.capture?.cancel();
    this.capture = null;
    this.micCtrl?.abort();
    this.micCtrl = null;
    if (restore && wasListening) this.setDraft(this.draftBase);
    this.mic = 'idle';
  }

  private joinDraft(text: string): string {
    return [this.draftBase, text.trim()].filter(Boolean).join(' ');
  }

  private setDraft(text: string): void {
    this.draft = text;
    void this.updateComplete.then(() => {
      const ta = this.renderRoot.querySelector<HTMLTextAreaElement>('textarea');
      if (!ta) return;
      ta.style.height = 'auto';
      ta.style.height = `${Math.min(ta.scrollHeight, 120)}px`;
    });
  }

  private renderEmpty() {
    const examples = [t('assistant.example1'), t('assistant.example2'), t('assistant.example3')];
    return html`<div class="empty">
      <p style="margin:0">${t('assistant.intro')}</p>
      <ul>
        ${examples.map((x) => html`<li><button type="button" @click=${() => ((this.draft = x), this.focusInput())}>${x}</button></li>`)}
      </ul>
      <p class="hint" style="margin-top:8px">${t('assistant.privacy', { provider: getPreset(this.stored.settings.provider).name || this.stored.settings.baseUrl })}</p>
    </div>`;
  }

  private renderEntry(e: ChatEntry, session: AssistantSession) {
    switch (e.kind) {
      case 'user':
        return html`<div class="msg user">${e.text}</div>`;
      case 'assistant':
        return html`<div class="msg assistant ${e.streaming ? 'streaming' : ''}">${markdown(e.text)}</div>`;
      case 'error':
        return html`<div class="error-msg" role="alert">${e.text}</div>`;
      case 'notice':
        return html`<div class="notice">${e.text}</div>`;
      case 'usage':
        return html`<div class="usage">${usageText(e)}</div>`;
      case 'tool': {
        const status = e.status === 'running' ? html`<span class="spinner"></span>` : e.status === 'done' ? icons.check : e.status === 'pending' ? icons.info : icons.close;
        return html`<div class="tool ${e.status}" data-tool=${e.name}>
          <span class="status" aria-hidden="true">${status}</span>
          <span class="label">${e.label}</span>
          ${e.summary ? html`<span class="summary">${e.summary}</span>` : nothing}
          ${e.status === 'running' && e.progress !== undefined
            ? html`<div class="progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow=${Math.round(e.progress * 100)}>
                <div class="bar"><div style="width:${Math.round(e.progress * 100)}%"></div></div>
                <span>${Math.round(e.progress * 100)} %</span>
              </div>`
            : nothing}
          ${e.status === 'done' && e.image
            ? html`<button class="capture" title=${t('assistant.capture')} aria-label=${t('assistant.capture')} @click=${(ev: Event) => (ev.currentTarget as HTMLElement).classList.toggle('big')}>
                <img src=${e.image} alt="" />
              </button>`
            : nothing}
          ${e.status === 'done' && e.download
            ? html`<div class="download">
                <button class="primary" @click=${() => this.downloadFile(e.download!)}>${icons.download} ${t('layers.download')}</button>
              </div>`
            : nothing}
          ${e.status === 'pending'
            ? html`<div class="confirm">
                <span>${e.confirm}</span>
                <div class="buttons">
                  <button class="outline" @click=${() => session.confirm(e.id, false)}>${t('common.cancel')}</button>
                  <button class="primary" @click=${() => session.confirm(e.id, true)}>${t('assistant.apply')}</button>
                </div>
              </div>`
            : nothing}
        </div>`;
      }
    }
  }

  private downloadFile(d: { data: Uint8Array | string; fileName: string; mimeType: string }): void {
    downloadBlob(typeof d.data === 'string' ? new Blob([d.data], { type: d.mimeType }) : d.data, d.fileName, d.mimeType);
  }

  private submit = (e?: Event) => {
    e?.preventDefault();
    const text = this.draft.trim();
    const session = this.getSession();
    if (!text || !session || session.busy) return;
    // El dictado en curso escribiría en el mensaje ya enviado: se detiene sin añadir nada
    if (this.mic !== 'idle') this.cancelMic();
    this.draft = '';
    const ta = this.renderRoot.querySelector<HTMLTextAreaElement>('textarea');
    if (ta) ta.style.height = 'auto';
    void session.send(text);
  };

  /** Borra el mensaje (y detiene el dictado si estaba en marcha). */
  private clearDraft = () => {
    if (this.mic !== 'idle') this.cancelMic();
    this.setDraft('');
    this.focusInput();
  };

  private newChat = () => {
    this.session?.reset();
  };

  // --- Configuración ---------------------------------------------------------------------------------

  private openSettings(): void {
    this.form = { ...this.stored.settings };
    this.models = null;
    this.modelsError = '';
    this.view = 'settings';
  }

  private closeSettings(): void {
    this.modelsCtrl?.abort();
    this.view = 'chat';
    this.focusInput();
  }

  private renderSettings() {
    const f = this.form;
    const preset = getPreset(f.provider);
    const chosen = this.models?.find((m) => m.id === f.model);
    const proxy = this.editor?.getWmsProxy().url;
    const canList = !!f.baseUrl.trim() && (!preset.needsKey || !!f.apiKey.trim());
    return html`<form class="settings" @submit=${(e: Event) => (e.preventDefault(), this.saveSettings())}>
      <p class="hint" style="margin:0">${t('assistant.settings.intro')}</p>
      <label>
        ${t('assistant.provider')}
        <select
          id="ai-provider"
          @change=${(e: Event) => {
            const id = (e.target as HTMLSelectElement).value;
            const p = getPreset(id);
            this.form = { ...this.form, provider: id, baseUrl: p.baseUrl || (this.form.provider === 'custom' ? this.form.baseUrl : ''), model: '' };
            this.models = null;
            this.modelsError = '';
          }}
        >
          ${PROVIDER_PRESETS.map((p) => html`<option value=${p.id} ?selected=${p.id === f.provider}>${p.name || t('assistant.custom')}</option>`)}
        </select>
      </label>
      <label>
        ${t('assistant.url')}
        <input id="ai-url" type="url" inputmode="url" autocomplete="off" spellcheck="false" .value=${f.baseUrl} placeholder="https://…/v1" @input=${(e: Event) => (this.form = { ...this.form, baseUrl: (e.target as HTMLInputElement).value })} />
      </label>
      ${preset.local ? html`<p class="hint">${t('assistant.localHint')}</p>` : nothing}
      <label>
        ${t('assistant.key')}${preset.needsKey ? '' : ` (${t('assistant.optional')})`}
        <input id="ai-key" type="password" autocomplete="off" spellcheck="false" .value=${f.apiKey} @input=${(e: Event) => (this.form = { ...this.form, apiKey: (e.target as HTMLInputElement).value })} />
      </label>
      ${preset.keyUrl ? html`<p class="hint"><a href=${preset.keyUrl} target="_blank" rel="noopener">${t('assistant.getKey')}</a></p>` : nothing}
      <div class="field">
        <label for="ai-model">${t('assistant.model')}</label>
        <div class="row">
          ${this.models?.length
            ? html`<select id="ai-model" @change=${(e: Event) => (this.form = { ...this.form, model: (e.target as HTMLSelectElement).value })}>
                <option value="" ?selected=${!f.model}>${t('assistant.chooseModel')}</option>
                ${this.models.map((m) => html`<option value=${m.id} ?selected=${m.id === f.model}>${m.name ? `${m.name} (${m.id})` : m.id}${m.tools === false ? ` · ${t('assistant.noTools')}` : ''}</option>`)}
              </select>`
            : html`<input id="ai-model" autocomplete="off" spellcheck="false" .value=${f.model} placeholder=${t('assistant.modelPlaceholder')} @input=${(e: Event) => (this.form = { ...this.form, model: (e.target as HTMLInputElement).value })} />`}
          <button type="button" class="outline" ?disabled=${!canList || this.modelsLoading} @click=${this.loadModels}>${t(this.modelsLoading ? 'assistant.loadingModels' : 'assistant.loadModels')}</button>
        </div>
      </div>
      ${this.modelsError ? html`<p class="error-msg">${this.modelsError}</p>` : nothing}
      ${chosen?.tools === false ? html`<p class="warn">${t('assistant.noToolsWarning')}</p>` : nothing}
      <label>
        ${t('assistant.confirmAbove')}
        <input id="ai-confirm" type="number" min="0" step="1" inputmode="numeric" .value=${String(f.confirmAbove)} @input=${(e: Event) => (this.form = { ...this.form, confirmAbove: Math.max(0, Math.floor(Number((e.target as HTMLInputElement).value) || 0)) })} />
      </label>
      ${this.renderDictationSettings(chosen)}
      <p class="hint">${t('assistant.keyStorage')} ${proxy ? t('assistant.proxyHint') : ''}</p>
      <footer>
        ${this.stored.settings.apiKey ? html`<button type="button" class="outline" @click=${this.forgetKey}>${t('assistant.forgetKey')}</button>` : nothing}
        <div class="end">
          ${isAssistantConfigured(this.stored.settings) ? html`<button type="button" class="outline" @click=${() => this.closeSettings()}>${t('common.cancel')}</button>` : nothing}
          <button type="submit" class="primary" ?disabled=${!isAssistantConfigured(f)}>${t('assistant.save')}</button>
        </div>
      </footer>
    </form>`;
  }

  /** Dictado por voz: cómo se dicta y si el micrófono queda disponible (y por qué no). */
  private renderDictationSettings(chosen: ModelInfo | undefined) {
    const f = this.form;
    const mode: DictationMode = f.dictation ?? 'auto';
    const info = chosen ?? (this.stored.modelInfo?.id === f.model ? this.stored.modelInfo : undefined);
    const plan = planDictation({ ...f, model: f.model.trim() }, detectDictationEnv(), info);
    const openai = getPreset(f.provider).kind === 'openai';
    const modes: DictationMode[] = ['auto', 'browser', 'transcribe', 'audio', 'off'];
    return html`<fieldset class="dictation">
      <legend>${t('assistant.dictation')}</legend>
      <label>
        ${t('assistant.dictation.mode')}
        <select id="ai-dictation" @change=${(e: Event) => (this.form = { ...this.form, dictation: (e.target as HTMLSelectElement).value as DictationMode })}>
          ${modes.map((m) => html`<option value=${m} ?selected=${m === mode}>${t(`assistant.dictation.${m}` as 'assistant.dictation.auto')}</option>`)}
        </select>
      </label>
      ${openai && (mode === 'auto' || mode === 'transcribe')
        ? html`<label>
            ${t('assistant.dictation.transcribeModel')}
            <input id="ai-transcribe" autocomplete="off" spellcheck="false" .value=${f.transcribeModel ?? ''} placeholder=${transcribeModelFor({ ...f, transcribeModel: '' }) || 'whisper-1'} @input=${(e: Event) => (this.form = { ...this.form, transcribeModel: (e.target as HTMLInputElement).value })} />
          </label>`
        : nothing}
      <p class=${plan.method ? 'hint mic-status on' : 'warn mic-status'} id="ai-mic-status">
        ${plan.method ? t('assistant.dictation.active', { method: t(`assistant.dictation.${plan.method}` as 'assistant.dictation.auto') }) : t('assistant.dictation.disabled', { reason: coreT(plan.reason ?? '') })}
      </p>
      ${plan.method === 'browser' ? html`<p class="hint">${t('assistant.dictation.browserPrivacy')}</p>` : plan.method ? html`<p class="hint">${t('assistant.dictation.offlineHint')}</p>` : nothing}
    </fieldset>`;
  }

  private loadModels = async () => {
    const ed = this.editor;
    if (!ed) return;
    this.modelsCtrl?.abort();
    const ctrl = new AbortController();
    this.modelsCtrl = ctrl;
    this.modelsLoading = true;
    this.modelsError = '';
    try {
      const list = await createProvider(this.form, { proxy: ed.getWmsProxy().url }).listModels(ctrl.signal);
      if (ctrl.signal.aborted) return;
      this.models = list;
      if (!list.length) this.modelsError = t('assistant.noModels');
      else if (!list.some((m) => m.id === this.form.model)) this.form = { ...this.form, model: '' };
    } catch (err) {
      if (ctrl.signal.aborted) return;
      this.models = null;
      this.modelsError = err instanceof ProviderError && (err.status === 401 || err.status === 403) ? t('assistant.badKey') : t('assistant.modelsFailed', { error: (err as Error)?.message ?? String(err) });
    } finally {
      if (this.modelsCtrl === ctrl) {
        this.modelsLoading = false;
        this.modelsCtrl = null;
      }
    }
  };

  private saveSettings(): void {
    const settings: AssistantSettings = { ...this.form, baseUrl: this.form.baseUrl.trim(), apiKey: this.form.apiKey.trim(), model: this.form.model.trim() };
    if (settings.transcribeModel?.trim()) settings.transcribeModel = settings.transcribeModel.trim();
    else delete settings.transcribeModel;
    if (!isAssistantConfigured(settings)) return;
    const modelInfo = this.models?.find((m) => m.id === settings.model) ?? (this.stored.modelInfo?.id === settings.model && this.stored.settings.provider === settings.provider ? this.stored.modelInfo : undefined);
    const prev = this.stored.settings;
    this.stored = { settings, ...(modelInfo ? { modelInfo } : {}) };
    saveStored(this.stored);
    // Otro proveedor, modelo o clave: conversación nueva
    if (prev.provider !== settings.provider || prev.baseUrl !== settings.baseUrl || prev.apiKey !== settings.apiKey || prev.model !== settings.model || prev.confirmAbove !== settings.confirmAbove) this.dropSession();
    this.closeSettings();
  }

  private forgetKey = () => {
    this.dropSession();
    const settings = { ...this.stored.settings, apiKey: '' };
    this.stored = { settings, ...(this.stored.modelInfo ? { modelInfo: this.stored.modelInfo } : {}) };
    saveStored(this.stored);
    this.form = { ...this.form, apiKey: '' };
    this.models = null;
  };
}
