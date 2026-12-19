import type { SegmentMask } from './mask.js';

/** Imagen RGBA (por filas) que se le da al modelo de recorte. */
export interface SegmentImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

/** Punto tocado en la imagen: dentro del objeto (`positive`) o en una zona que hay que quitar. */
export interface SegmentPoint {
  x: number;
  y: number;
  positive: boolean;
}

/** Imagen ya analizada: cada recorte con puntos distintos es rápido. */
export interface PreparedImage {
  segment(points: SegmentPoint[]): Promise<SegmentMask>;
}

/**
 * Modelo de recorte de objetos en una imagen a partir de puntos (tipo SAM). `prepare` analiza la
 * imagen (lo lento); `load` descarga el modelo si hace falta (para avisar antes).
 */
export interface Segmenter {
  load?(): Promise<void>;
  /** El modelo ya está cargado (no hace falta avisar de la descarga). */
  loaded?(): boolean;
  prepare(image: SegmentImage): Promise<PreparedImage>;
}

/** Recorte de objetos de la imagen (herramienta «Recortar de la imagen» y asistente). */
export interface SegmentConfig {
  /** `false` lo desactiva. */
  enabled?: boolean;
  /** Módulo ES de Transformers.js (por defecto, el de jsDelivr). */
  moduleUrl?: string;
  /** Modelo en Hugging Face (por defecto SlimSAM, ligero). */
  model?: string;
  /** Otro modelo (pruebas, un servicio propio…). */
  segmenter?: Segmenter;
}

export const TRANSFORMERS_URL = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1/dist/transformers.min.js';
export const SEGMENT_MODEL = 'Xenova/slimsam-77-uniform';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Tf = any;

/** Recorte con SAM en el navegador mediante Transformers.js (ONNX Runtime Web), cargado bajo demanda. */
export function transformersSegmenter(cfg: Pick<SegmentConfig, 'moduleUrl' | 'model'> = {}): Segmenter {
  let ready: Promise<{ tf: Tf; model: Tf; processor: Tf }> | null = null;
  let done = false;
  const load = () =>
    (ready ??= (async () => {
      const tf: Tf = await import(/* @vite-ignore */ cfg.moduleUrl ?? TRANSFORMERS_URL);
      const id = cfg.model ?? SEGMENT_MODEL;
      const [model, processor] = await Promise.all([tf.SamModel.from_pretrained(id), tf.AutoProcessor.from_pretrained(id)]);
      done = true;
      return { tf, model, processor };
    })().catch((err) => {
      ready = null;
      throw err;
    }));
  return {
    load: async () => {
      await load();
    },
    loaded: () => done,
    async prepare(image) {
      const { tf, model, processor } = await load();
      const raw = new tf.RawImage(image.data, image.width, image.height, 4).rgb();
      const inputs = await processor(raw);
      const embeddings = await model.get_image_embeddings(inputs);
      const [rh, rw] = inputs.reshaped_input_sizes[0] as [number, number];
      const [oh, ow] = inputs.original_sizes[0] as [number, number];
      return {
        async segment(points) {
          const n = points.length;
          const input_points = new tf.Tensor('float32', Float32Array.from(points.flatMap((p) => [(p.x * rw) / ow, (p.y * rh) / oh])), [1, 1, n, 2]);
          const input_labels = new tf.Tensor('int64', BigInt64Array.from(points.map((p) => BigInt(p.positive ? 1 : 0))), [1, 1, n]);
          const out = await model({ ...embeddings, input_points, input_labels });
          const masks = await processor.post_process_masks(out.pred_masks, inputs.original_sizes, inputs.reshaped_input_sizes);
          const m = masks[0];
          const [, count, h, w] = m.dims as number[];
          // De las máscaras que propone (distintos tamaños del objeto), la de mayor confianza
          const scores = Array.from(out.iou_scores.data as Float32Array);
          let best = 0;
          for (let i = 1; i < (count ?? 1); i++) if (scores[i]! > scores[best]!) best = i;
          const size = w! * h!;
          return { width: w!, height: h!, data: Uint8Array.from((m.data as Uint8Array).subarray(best * size, (best + 1) * size)) };
        },
      };
    },
  };
}
