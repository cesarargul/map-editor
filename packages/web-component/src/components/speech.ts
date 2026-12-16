import { getLocale, type DictationMethod } from '@map-editor/core';
import { t } from '../i18n/index.js';

/** Grabación como mucho (segundos): se para sola. */
const MAX_SECONDS = 60;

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

/** Lo que va saliendo de una captura de voz. */
export interface SpeechCaptureEvents {
  /** Texto reconocido hasta ahora (reconocimiento del navegador). */
  interim?(text: string): void;
  /** Segundos grabados (grabación). */
  tick?(seconds: number): void;
  /** Texto final (reconocimiento del navegador); vacío si no se oyó nada. */
  text(text: string): void;
  /** Grabación terminada (transcripción del proveedor o audio al modelo). */
  audio(blob: Blob): void;
  /** Error ya traducido; la captura ha terminado. */
  error(message: string): void;
}

/**
 * Escucha con el reconocimiento de voz del navegador o graba con el micrófono (60 s como mucho), según
 * el camino del dictado. La usan el formulario de atributos y el chat del asistente.
 */
export class SpeechCapture {
  private recognition: SpeechRecognitionLike | null = null;
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private finalText = '';
  private interimText = '';
  private cancelled = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private seconds = 0;

  constructor(
    readonly method: DictationMethod,
    private readonly on: SpeechCaptureEvents,
  ) {}

  /** Empieza a escuchar o grabar; `false` si no se ha podido (el motivo llega por `error`). */
  async start(): Promise<boolean> {
    return this.method === 'browser' ? this.listen() : this.record();
  }

  private listen(): boolean {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.on.error(t('dictation.needsNet'));
      return false;
    }
    const w = window as unknown as Record<string, new () => SpeechRecognitionLike>;
    const Ctor = w['SpeechRecognition'] ?? w['webkitSpeechRecognition'];
    if (!Ctor) return false;
    const rec = new Ctor();
    rec.lang = speechLang();
    rec.continuous = true;
    rec.interimResults = true;
    rec.onresult = (e) => {
      // Tras cancelar (o enviar el mensaje) pueden llegar resultados tardíos: no se escriben
      if (this.cancelled) return;
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i]!;
        if (r.isFinal) this.finalText += `${r[0].transcript} `;
        else interim += r[0].transcript;
      }
      this.interimText = `${this.finalText}${interim}`.trim();
      this.on.interim?.(this.interimText);
    };
    rec.onerror = (e) => {
      if (e.error === 'aborted') return;
      this.cancelled = true;
      this.recognition = null;
      const key = e.error === 'not-allowed' || e.error === 'service-not-allowed' ? 'dictation.permission' : e.error === 'network' ? 'dictation.needsNet' : e.error === 'no-speech' ? 'dictation.noSpeech' : null;
      this.on.error(key ? t(key) : t('dictation.failed', { error: e.error }));
    };
    // Termina al pulsar «Terminar» o cuando el navegador deja de escuchar (silencio largo)
    rec.onend = () => {
      this.recognition = null;
      if (this.cancelled) return;
      this.cancelled = true;
      this.on.text((this.finalText || this.interimText).trim());
    };
    this.recognition = rec;
    try {
      rec.start();
    } catch (err) {
      this.recognition = null;
      this.on.error(t('dictation.failed', { error: (err as Error)?.message ?? String(err) }));
      return false;
    }
    return true;
  }

  private async record(): Promise<boolean> {
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      this.on.error(t('dictation.permission'));
      return false;
    }
    if (this.cancelled) {
      stream.getTracks().forEach((tr) => tr.stop());
      return false;
    }
    const rec = new MediaRecorder(stream);
    this.chunks = [];
    rec.ondataavailable = (e) => e.data.size && this.chunks.push(e.data);
    rec.onstop = () => {
      stream.getTracks().forEach((tr) => tr.stop());
      this.stopTimer();
      this.recorder = null;
      if (this.cancelled) return;
      this.cancelled = true;
      this.on.audio(new Blob(this.chunks, { type: rec.mimeType || this.chunks[0]?.type || 'audio/webm' }));
    };
    this.recorder = rec;
    this.seconds = 0;
    rec.start();
    this.timer = setInterval(() => {
      this.seconds++;
      this.on.tick?.(this.seconds);
      if (this.seconds >= MAX_SECONDS) this.finish();
    }, 1000);
    return true;
  }

  private stopTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Deja de escuchar o grabar y entrega lo captado. */
  finish(): void {
    if (this.recognition) this.recognition.stop();
    else if (this.recorder && this.recorder.state !== 'inactive') this.recorder.stop();
  }

  /** Termina sin entregar nada. */
  cancel(): void {
    this.cancelled = true;
    this.recognition?.abort();
    this.recognition = null;
    if (this.recorder && this.recorder.state !== 'inactive') this.recorder.stop();
    this.stopTimer();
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
