import { css, html, nothing } from 'lit';
import {
  detectDictationEnv,
  fieldExamples,
  getLocale,
  IndexedDbDictationQueue,
  MemoryDictationQueue,
  planDictation,
  ProviderError,
  runDictation,
  t as coreT,
  type DictationMethod,
  type DictationPlan,
  type DictationQueue,
  type DictationTarget,
  type FeatureRef,
  type MapEditor,
} from '@map-editor/core';
import { EditorConsumer } from '../base.js';
import { icons } from '../icons.js';
import { controls, theme } from '../styles.js';
import { t } from '../i18n/index.js';
import { ASSISTANT_SETTINGS_EVENT, loadAssistantSettings } from './assistant.js';

/** Grabación como mucho (segundos): se para sola. */
const MAX_SECONDS = 60;

/** Paso de deshacer de un dictado. */
const undoLabel = () => coreT('core.dictation.undo');

/**
 * Dictado de atributos para todo el editor: decide el camino con la configuración del asistente,
 * aplica los valores (un paso de deshacer) y guarda las grabaciones sin conexión en una cola que se
 * procesa al volver la conexión. Emite `changed` cuando cambia la configuración o la cola.
 */
export class DictationController extends EventTarget {
  readonly queue: DictationQueue;
  private pendingByFeature = new Map<string, number>();
  private processing = false;
  private readonly onOnline = () => void this.processQueue();
  private readonly onSettings = () => this.emit();

  constructor(
    readonly editor: MapEditor,
    opts: { namespace: string | null },
  ) {
    super();
    this.queue = opts.namespace !== null && typeof indexedDB !== 'undefined' ? new IndexedDbDictationQueue(opts.namespace) : new MemoryDictationQueue();
    window.addEventListener('online', this.onOnline);
    window.addEventListener(ASSISTANT_SETTINGS_EVENT, this.onSettings);
    void this.refreshPending().then(() => this.processQueue());
  }

  dispose(): void {
    window.removeEventListener('online', this.onOnline);
    window.removeEventListener(ASSISTANT_SETTINGS_EVENT, this.onSettings);
  }

  private emit(): void {
    this.dispatchEvent(new Event('changed'));
  }

  /** Camino del micrófono con la configuración actual. */
  plan(): DictationPlan {
    const { settings, modelInfo } = loadAssistantSettings();
    return planDictation(settings, detectDictationEnv(), modelInfo);
  }

  /** Grabaciones de esa entidad que esperan conexión. */
  pendingFor(ref: FeatureRef): number {
    return this.pendingByFeature.get(`${ref.layerId}/${ref.featureId}`) ?? 0;
  }

  private async refreshPending(): Promise<void> {
    const map = new Map<string, number>();
    for (const d of await this.queue.list()) map.set(`${d.layerId}/${d.featureId}`, (map.get(`${d.layerId}/${d.featureId}`) ?? 0) + 1);
    this.pendingByFeature = map;
    this.emit();
  }

  /** Campos que se pueden dictar (todos menos el de las fotos), sus valores y ejemplos de la capa. */
  target(ref: FeatureRef): DictationTarget | null {
    const ed = this.editor;
    const layer = ed.getLayer(ref.layerId);
    const f = ed.store.getFeature(ref.layerId, ref.featureId);
    if (!layer || !f) return null;
    const photo = ed.getPhotoField();
    const fields = layer.fields.filter((fd) => !(fd.name === photo && fd.type === 'string'));
    if (!fields.length) return null;
    return { fields, current: { ...f.properties }, examples: fieldExamples(ed.store.getFeatures(ref.layerId), fields) };
  }

  /** Pasa lo dictado al modelo y devuelve los valores (sin aplicarlos) y lo entendido. */
  async run(method: DictationMethod, input: { text: string } | { audio: Blob }, ref: FeatureRef, signal?: AbortSignal) {
    const target = this.target(ref);
    if (!target) return { values: {}, heard: '' };
    const { settings, modelInfo } = loadAssistantSettings();
    return runDictation(settings, method, input, target, { proxy: this.editor.getWmsProxy().url, ...(modelInfo ? { modelInfo } : {}), ...(signal ? { signal } : {}) });
  }

  /** Aplica los valores (un solo paso de deshacer). */
  apply(ref: FeatureRef, values: Record<string, unknown>): void {
    if (!Object.keys(values).length) return;
    this.editor.store.transact(undoLabel(), (tx) => tx.setProperties(ref.layerId, ref.featureId, values, true));
  }

  /** Deshace el último dictado si sigue siendo lo último que se hizo. */
  undoLast(): boolean {
    if (this.editor.store.undoLabel !== undoLabel()) return false;
    this.editor.undo();
    return true;
  }

  /** Guarda una grabación para procesarla cuando haya conexión. */
  async enqueue(ref: FeatureRef, audio: Blob, method: DictationMethod): Promise<void> {
    await this.queue.put({ id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, layerId: ref.layerId, featureId: ref.featureId, audio, method, created: Date.now() });
    await this.refreshPending();
  }

  /** Procesa la cola en orden; se detiene si vuelve a faltar la conexión. */
  async processQueue(): Promise<void> {
    if (this.processing || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
    this.processing = true;
    try {
      for (const d of await this.queue.list()) {
        const ref = { layerId: d.layerId, featureId: d.featureId };
        const layer = this.editor.getLayer(d.layerId);
        // La entidad ya no existe o no se puede editar: la grabación sobra
        if (!layer || !layer.editable || !this.editor.store.getFeature(d.layerId, d.featureId)) {
          await this.queue.delete(d.id);
          continue;
        }
        const plan = this.plan();
        const method = plan.method === 'transcribe' || plan.method === 'audio' ? plan.method : d.method;
        try {
          const { values } = await this.run(method, { audio: d.audio }, ref);
          this.apply(ref, values);
          await this.queue.delete(d.id);
          const names = Object.keys(values);
          this.editor.message('info', names.length ? t('dictation.queueDone', { layer: layer.name, fields: names.join(', ') }) : t('dictation.queueEmpty', { layer: layer.name }));
        } catch (err) {
          if (err instanceof ProviderError && err.network) break;
          await this.queue.delete(d.id);
          this.editor.message('warning', t('dictation.queueFailed', { error: (err as Error)?.message ?? String(err) }));
        }
      }
    } finally {
      this.processing = false;
      await this.refreshPending();
    }
  }
}

type Phase = 'idle' | 'listening' | 'working' | 'done' | 'queued';

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

/**
 * Botón «Dictar» del formulario de atributos: escucha (reconocimiento del navegador) o graba, pasa lo
 * dictado al modelo y rellena los campos. Muestra lo que está haciendo y permite deshacerlo.
 */
export class MeDictation extends EditorConsumer {
  static override properties = {
    ...EditorConsumer.properties,
    controller: { attribute: false },
    featureRef: { attribute: false },
    phase: { state: true },
    interim: { state: true },
    seconds: { state: true },
    result: { state: true },
  };
  declare controller: DictationController | null;
  declare featureRef: FeatureRef | null;
  declare phase: Phase;
  /** Texto reconocido hasta ahora (reconocimiento del navegador). */
  declare interim: string;
  declare seconds: number;
  declare result: { fields: string[]; heard: string } | null;

  private method: DictationMethod | null = null;
  private recognition: SpeechRecognitionLike | null = null;
  private finalText = '';
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private cancelled = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private ctrl: AbortController | null = null;
  private offController: (() => void) | null = null;
  /** Entidad del dictado en curso (la selección puede cambiar mientras tanto). */
  private ref: FeatureRef | null = null;

  static override styles = [
    theme,
    controls,
    css`
      :host {
        display: block;
        margin: 6px 0;
      }
      .row {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
        min-width: 0;
      }
      .status {
        flex: 1;
        min-width: 0;
        font-size: 13px;
        color: var(--me-fg-muted);
        overflow-wrap: anywhere;
      }
      .live {
        display: block;
        color: var(--me-fg);
        font-style: italic;
      }
      .rec {
        display: inline-block;
        width: 10px;
        height: 10px;
        border-radius: 50%;
        background: var(--me-deleted);
        margin-right: 6px;
        vertical-align: middle;
        animation: me-rec 1s ease-in-out infinite;
      }
      @keyframes me-rec {
        50% {
          opacity: 0.3;
        }
      }
      .dots {
        display: inline-flex;
        gap: 3px;
        margin-right: 6px;
        vertical-align: middle;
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
      @media (prefers-reduced-motion: reduce) {
        .rec,
        .dots i {
          animation-duration: 3.6s;
        }
      }
      button.mic svg {
        width: 18px;
        height: 18px;
      }
      button.mic.disabled {
        opacity: 0.55;
      }
      .listening {
        border: 1px solid var(--me-deleted);
        border-radius: var(--me-radius);
        padding: 6px 8px;
      }
      .pending {
        color: var(--me-modified);
      }
    `,
  ];

  constructor() {
    super();
    this.controller = null;
    this.featureRef = null;
    this.phase = 'idle';
    this.interim = '';
    this.seconds = 0;
    this.result = null;
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.cancel();
    this.offController?.();
    this.offController = null;
  }

  override willUpdate(changed: Map<PropertyKey, unknown>): void {
    if (changed.has('controller')) {
      this.offController?.();
      const c = this.controller;
      if (c) {
        const fn = () => this.requestUpdate();
        c.addEventListener('changed', fn);
        this.offController = () => c.removeEventListener('changed', fn);
      }
    }
    // Otra entidad: se olvida el resultado anterior (y se cancela lo que estuviera en marcha)
    const prev = changed.get('featureRef') as FeatureRef | null | undefined;
    if (changed.has('featureRef') && prev && (prev.layerId !== this.featureRef?.layerId || prev.featureId !== this.featureRef?.featureId)) {
      if (this.phase === 'listening') this.cancel();
      if (this.phase !== 'working') {
        this.phase = 'idle';
        this.result = null;
      }
    }
  }

  override render() {
    const c = this.controller;
    const ref = this.featureRef;
    if (!c || !ref) return nothing;
    const pending = c.pendingFor(ref);
    switch (this.phase) {
      case 'listening':
        return html`<div class="row listening" role="status">
          <span class="status">
            <span class="rec" aria-hidden="true"></span>${this.method === 'browser' ? t('dictation.listening') : t('dictation.recording', { s: this.seconds })}
            ${this.interim ? html`<span class="live">«${this.interim}»</span>` : nothing}
          </span>
          <button class="primary" @click=${() => this.finish()}>${icons.check} ${t('dictation.stop')}</button>
          <button class="outline" @click=${() => this.cancel()}>${t('common.cancel')}</button>
        </div>`;
      case 'working':
        return html`<div class="row" role="status">
          <span class="status"><span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>${t('dictation.working')}</span>
          <button class="outline" @click=${() => this.cancel()}>${t('common.cancel')}</button>
        </div>`;
      default: {
        const plan = c.plan();
        const done = this.phase === 'done' && this.result;
        return html`<div class="row">
          <button class="outline mic ${plan.method ? '' : 'disabled'}" title=${plan.method ? t('dictation.title') : t('dictation.unavailable', { reason: coreT(plan.reason ?? '') })} @click=${() => this.start()}>
            ${icons.mic} ${t('dictation.button')}
          </button>
          <span class="status" role="status">
            ${done
              ? html`${this.result!.fields.length ? t('dictation.done', { count: this.result!.fields.length }) : t('dictation.nothing')}
                  ${this.result!.heard ? html`<span class="live">${t('dictation.heard', { text: this.result!.heard })}</span>` : nothing}`
              : this.phase === 'queued'
                ? t('dictation.queued')
                : nothing}
            ${pending ? html`<span class="live pending">${t('dictation.pending', { count: pending })}</span>` : nothing}
          </span>
          ${done && this.result!.fields.length ? html`<button class="outline" @click=${() => this.undo()}>${icons.undo} ${t('dictation.undo')}</button>` : nothing}
        </div>`;
      }
    }
  }

  private start(): void {
    const c = this.controller;
    const ref = this.featureRef;
    if (!c || !ref) return;
    const plan = c.plan();
    if (!plan.method) {
      this.editor?.message('warning', t('dictation.unavailable', { reason: coreT(plan.reason ?? '') }));
      return;
    }
    this.method = plan.method;
    this.ref = { ...ref };
    this.result = null;
    this.interim = '';
    this.finalText = '';
    this.cancelled = false;
    if (plan.method === 'browser') this.listen();
    else void this.record();
  }

  /** Reconocimiento de voz del navegador. */
  private listen(): void {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.editor?.message('warning', t('dictation.needsNet'));
      return;
    }
    const w = window as unknown as Record<string, new () => SpeechRecognitionLike>;
    const Ctor = w['SpeechRecognition'] ?? w['webkitSpeechRecognition'];
    if (!Ctor) return;
    const rec = new Ctor();
    rec.lang = speechLang();
    rec.continuous = true;
    rec.interimResults = true;
    rec.onresult = (e) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i]!;
        if (r.isFinal) this.finalText += `${r[0].transcript} `;
        else interim += r[0].transcript;
      }
      this.interim = `${this.finalText}${interim}`.trim();
    };
    rec.onerror = (e) => {
      if (e.error === 'aborted') return;
      this.cancelled = true;
      this.phase = 'idle';
      this.recognition = null;
      const key = e.error === 'not-allowed' || e.error === 'service-not-allowed' ? 'dictation.permission' : e.error === 'network' ? 'dictation.needsNet' : e.error === 'no-speech' ? 'dictation.noSpeech' : null;
      this.editor?.message('warning', key ? t(key) : t('dictation.failed', { error: e.error }));
    };
    // Termina al pulsar «Terminar» o cuando el navegador deja de escuchar (silencio largo)
    rec.onend = () => {
      this.recognition = null;
      if (this.cancelled || this.phase !== 'listening') return;
      void this.process({ text: (this.finalText || this.interim).trim() });
    };
    this.recognition = rec;
    this.phase = 'listening';
    try {
      rec.start();
    } catch (err) {
      this.phase = 'idle';
      this.recognition = null;
      this.editor?.message('warning', t('dictation.failed', { error: (err as Error)?.message ?? String(err) }));
    }
  }

  /** Graba con el micrófono (para la transcripción del proveedor o el audio al modelo). */
  private async record(): Promise<void> {
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      this.editor?.message('warning', t('dictation.permission'));
      return;
    }
    const rec = new MediaRecorder(stream);
    this.chunks = [];
    rec.ondataavailable = (e) => e.data.size && this.chunks.push(e.data);
    rec.onstop = () => {
      stream.getTracks().forEach((tr) => tr.stop());
      this.stopTimer();
      this.recorder = null;
      if (this.cancelled) return;
      const blob = new Blob(this.chunks, { type: rec.mimeType || this.chunks[0]?.type || 'audio/webm' });
      void this.process({ audio: blob });
    };
    this.recorder = rec;
    this.seconds = 0;
    this.phase = 'listening';
    rec.start();
    this.timer = setInterval(() => {
      this.seconds++;
      if (this.seconds >= MAX_SECONDS) this.finish();
    }, 1000);
  }

  private stopTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** «Terminar»: deja de escuchar o grabar y procesa lo dictado. */
  private finish(): void {
    if (this.recognition) this.recognition.stop();
    else if (this.recorder && this.recorder.state !== 'inactive') this.recorder.stop();
  }

  private cancel(): void {
    this.cancelled = true;
    this.ctrl?.abort();
    this.ctrl = null;
    this.recognition?.abort();
    this.recognition = null;
    if (this.recorder && this.recorder.state !== 'inactive') this.recorder.stop();
    this.stopTimer();
    if (this.phase === 'listening' || this.phase === 'working') this.phase = 'idle';
  }

  private async process(input: { text: string } | { audio: Blob }): Promise<void> {
    const c = this.controller;
    const ref = this.ref;
    const method = this.method;
    if (!c || !ref || !method) return;
    if ('text' in input && !input.text) {
      this.phase = 'idle';
      this.editor?.message('warning', t('dictation.noSpeech'));
      return;
    }
    // Sin conexión, la grabación espera en la cola
    if ('audio' in input && navigator.onLine === false) {
      await c.enqueue(ref, input.audio, method);
      this.phase = 'queued';
      return;
    }
    this.phase = 'working';
    const ctrl = new AbortController();
    this.ctrl = ctrl;
    try {
      const { values, heard } = await c.run(method, input, ref, ctrl.signal);
      if (ctrl.signal.aborted) return;
      c.apply(ref, values);
      this.result = { fields: Object.keys(values), heard };
      this.phase = 'done';
      this.fire('me-dictated', { ref, fields: Object.keys(values) });
    } catch (err) {
      if (ctrl.signal.aborted || (err as Error)?.name === 'AbortError') return;
      if ('audio' in input && err instanceof ProviderError && err.network) {
        await c.enqueue(ref, input.audio, method);
        this.phase = 'queued';
        return;
      }
      this.phase = 'idle';
      this.editor?.message('warning', t('dictation.failed', { error: (err as Error)?.message ?? String(err) }));
    } finally {
      if (this.ctrl === ctrl) this.ctrl = null;
    }
  }

  private undo(): void {
    if (!this.controller?.undoLast()) this.editor?.message('warning', t('dictation.cannotUndo'));
    this.phase = 'idle';
    this.result = null;
    this.fire('me-dictated', { ref: this.featureRef, fields: [] });
  }
}

/** Idioma del reconocimiento: el del navegador si coincide con el de la interfaz. */
function speechLang(): string {
  const ui = getLocale();
  const nav = navigator.language || '';
  const base = ui.slice(0, 2).toLowerCase();
  if (nav.toLowerCase().startsWith(base)) return nav;
  return base === 'es' ? 'es-ES' : base === 'en' ? 'en-US' : base;
}
