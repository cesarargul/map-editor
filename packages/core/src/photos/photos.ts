import { createStore, clear, del, get, keys, set, type UseStore } from 'idb-keyval';

/** Campo donde se guardan las rutas de las fotos de cada entidad (por defecto). */
export const PHOTO_FIELD = 'fotos';
/** Carpeta de las fotos junto a los datos (rutas relativas, como las que entiende QGIS). */
export const PHOTO_DIR = 'fotos';
/** Lado mayor por defecto de las fotos al guardarlas (px). */
export const PHOTO_MAX_SIZE = 2048;

export const IMAGE_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'heic', 'heif'] as const;

const MIME: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', heic: 'image/heic', heif: 'image/heif' };

const ext = (name: string) => /\.([^./\\]+)$/.exec(name)?.[1]?.toLowerCase() ?? '';

/** Es una imagen (por la extensión). */
export function isImageFile(name: string): boolean {
  return (IMAGE_EXTENSIONS as readonly string[]).includes(ext(name));
}

/** Tipo MIME de una imagen por su nombre. */
export function imageMimeType(name: string): string {
  return MIME[ext(name)] ?? 'application/octet-stream';
}

/** Nombre del fichero de una ruta (`fotos/a.jpg` → `a.jpg`; también con `\`). */
export function photoName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

/** Rutas de las fotos de un valor de atributo (separadas por `;` o saltos de línea). */
export function parsePhotoList(value: unknown): string[] {
  if (typeof value !== 'string') return [];
  return value
    .split(/[;\n\r]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function formatPhotoList(paths: readonly string[]): string {
  return paths.join(';');
}

/**
 * Ruta segura dentro del ZIP de exportación: la del atributo si es relativa y no sale de la carpeta;
 * si no, `fotos/<nombre>`.
 */
export function exportPhotoPath(path: string): string {
  const p = path.replace(/\\/g, '/');
  if (!p || p.startsWith('/') || /^[a-z]+:/i.test(p) || p.split('/').some((s) => s === '..' || s === '')) return `${PHOTO_DIR}/${photoName(path)}`;
  return p;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Nombre libre para una foto nueva: `IMG_AAAAMMDD_HHMMSS.jpg` (con `_2`, `_3`… si ya existe). */
export function newPhotoName(date: Date, taken: ReadonlySet<string>, extension = 'jpg'): string {
  const base = `IMG_${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
  let name = `${base}.${extension}`;
  for (let i = 2; taken.has(name.toLowerCase()); i++) name = `${base}_${i}.${extension}`;
  return name;
}

/** Dónde se guardan las fotos (por su nombre de fichero). */
export interface PhotoStorage {
  get(name: string): Promise<Blob | null>;
  put(name: string, data: Blob): Promise<void>;
  delete(name: string): Promise<void>;
  /** Nombres guardados. */
  list(): Promise<string[]>;
  /** Borra todas. */
  clear(): Promise<void>;
}

/** Fotos en IndexedDB, separadas por la clave de la sesión. */
export class IndexedDbPhotoStorage implements PhotoStorage {
  private store: UseStore | null = null;
  constructor(private readonly namespace = 'default') {}

  private db(): UseStore {
    this.store ??= createStore('map-editor-photos', 'photos');
    return this.store;
  }

  private key(name: string): string {
    return `${this.namespace}/${name.toLowerCase()}`;
  }

  async get(name: string): Promise<Blob | null> {
    try {
      return ((await get(this.key(name), this.db())) as Blob | undefined) ?? null;
    } catch {
      return null;
    }
  }

  async put(name: string, data: Blob): Promise<void> {
    await set(this.key(name), data, this.db());
  }

  async delete(name: string): Promise<void> {
    await del(this.key(name), this.db());
  }

  async list(): Promise<string[]> {
    const prefix = `${this.namespace}/`;
    return (await keys(this.db())).map(String).filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length));
  }

  async clear(): Promise<void> {
    const prefix = `${this.namespace}/`;
    const all = (await keys(this.db())).map(String);
    if (all.every((k) => k.startsWith(prefix))) await clear(this.db());
    else await Promise.all(all.filter((k) => k.startsWith(prefix)).map((k) => del(k, this.db())));
  }
}

export class MemoryPhotoStorage implements PhotoStorage {
  private data = new Map<string, Blob>();
  async get(name: string) {
    return this.data.get(name.toLowerCase()) ?? null;
  }
  async put(name: string, data: Blob) {
    this.data.set(name.toLowerCase(), data);
  }
  async delete(name: string) {
    this.data.delete(name.toLowerCase());
  }
  async list() {
    return [...this.data.keys()];
  }
  async clear() {
    this.data.clear();
  }
}

/**
 * Prepara una foto para guardarla: la reduce a `maxSide` px de lado mayor y la pasa a JPEG
 * (respetando la orientación de la cámara). Con `maxSide` 0, o si el navegador no puede decodificarla
 * (p. ej. HEIC en algunos navegadores), se guarda tal cual.
 */
export async function preparePhoto(file: Blob, maxSide = PHOTO_MAX_SIZE, quality = 0.85): Promise<{ blob: Blob; extension: string }> {
  const original = { blob: file, extension: extensionOf(file) };
  if (maxSide <= 0 || typeof createImageBitmap === 'undefined') return original;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    return original;
  }
  try {
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    // Ya es un JPEG pequeño: no se recomprime
    if (scale === 1 && file.type === 'image/jpeg') return original;
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    let blob: Blob | null = null;
    if (typeof OffscreenCanvas !== 'undefined') {
      const canvas = new OffscreenCanvas(w, h);
      canvas.getContext('2d')!.drawImage(bitmap, 0, 0, w, h);
      blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
    } else if (typeof document !== 'undefined') {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      canvas.getContext('2d')!.drawImage(bitmap, 0, 0, w, h);
      blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', quality));
    }
    return blob ? { blob, extension: 'jpg' } : original;
  } finally {
    bitmap.close();
  }
}

function extensionOf(file: Blob): string {
  const name = (file as File).name;
  if (name && isImageFile(name)) return ext(name) === 'jpeg' ? 'jpg' : ext(name);
  const fromType = Object.entries(MIME).find(([, m]) => m === file.type)?.[0];
  return fromType === 'jpeg' ? 'jpg' : (fromType ?? 'jpg');
}
