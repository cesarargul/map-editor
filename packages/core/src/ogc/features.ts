import type { Feature, FeatureCollection } from 'geojson';
import { isCrsKnown, normalizeCrsCode } from '../crs/crs.js';

/** Descarga JSON (la aporta el editor: directo o a través del proxy). */
export type JsonFetcher = (url: string) => Promise<unknown>;

interface Link {
  href: string;
  rel?: string;
  type?: string;
  title?: string;
}

/** Colección de un servicio OGC API Features. */
export interface OgcCollection {
  id: string;
  title: string;
  description: string;
  /** Extensión [oeste, sur, este, norte] en grados, si el servicio la indica. */
  bbox: [number, number, number, number] | null;
  /** Sistema de referencia en que se almacenan los datos (EPSG:…), si el servicio lo indica y es conocido. */
  storageCrs: string | null;
  /** URL de las entidades (`…/collections/{id}/items`). */
  itemsUrl: string;
  /**
   * URL para guardar cambios (enlace `x-transaction` del conector PostGIS), si la colección se puede
   * editar en origen; `null` si no.
   */
  transactionUrl?: string | null;
  /** Columna de clave primaria (`x-primaryKey`), si el servicio la indica. */
  primaryKey?: string | null;
}

export interface OgcService {
  /** URL base del servicio (página de inicio). */
  url: string;
  title: string;
  description: string;
  collections: OgcCollection[];
}

const asLinks = (v: unknown): Link[] => (Array.isArray(v) ? (v as Link[]).filter((l) => l && typeof l.href === 'string') : []);
const resolve = (href: string, base: string) => new URL(href, base).toString();
const isJsonLink = (l: Link) => !l.type || /json/i.test(l.type);

/** Quita parámetros de formato y la barra final de la URL que escribe el usuario. */
export function serviceBaseUrl(url: string): string {
  const u = new URL(url.trim());
  u.searchParams.delete('f');
  let s = u.toString();
  // Si el usuario pega la URL de las colecciones o de una colección, quedarse con la base
  s = s.replace(/\/collections(\/[^/?#]+)?(\/items)?\/?(\?|$)/, '$3');
  return s.replace(/\/(\?|$)/, '$1');
}

/** Lee la página de inicio y la lista de colecciones de un servicio OGC API Features. */
export async function readOgcService(url: string, getJson: JsonFetcher): Promise<OgcService> {
  const base = serviceBaseUrl(url);
  const landing = (await getJson(base)) as { title?: string; description?: string; links?: unknown };
  const links = asLinks(landing?.links);
  if (!links.length && !(landing as { collections?: unknown })?.collections) throw new Error('La respuesta no parece un servicio OGC API Features.');
  const data = links.find((l) => l.rel === 'data' && isJsonLink(l)) ?? links.find((l) => /\/collections\/?(\?|$)/.test(l.href) && isJsonLink(l));
  const collectionsUrl = data ? resolve(data.href, base + '/') : `${base}/collections`;
  const res = (await getJson(collectionsUrl)) as { collections?: unknown[] };
  if (!Array.isArray(res?.collections)) throw new Error('El servicio no devuelve una lista de colecciones.');
  const collections = res.collections.flatMap((c) => {
    const col = c as { id?: string; title?: string; description?: string; itemType?: string; extent?: { spatial?: { bbox?: number[][] } }; storageCrs?: string; links?: unknown; 'x-primaryKey'?: unknown };
    if (!col?.id || (col.itemType && col.itemType !== 'feature')) return [];
    const items = asLinks(col.links).find((l) => l.rel === 'items' && (!l.type || /geo\+json|json/i.test(l.type)));
    const tx = asLinks(col.links).find((l) => l.rel === 'x-transaction');
    const bb = col.extent?.spatial?.bbox?.[0];
    const crs = col.storageCrs ? normalizeCrsCode(col.storageCrs) : null;
    return [
      {
        id: col.id,
        title: col.title || col.id,
        description: col.description ?? '',
        bbox: bb && bb.length >= 4 ? (bb.length === 6 ? [bb[0]!, bb[1]!, bb[3]!, bb[4]!] : [bb[0]!, bb[1]!, bb[2]!, bb[3]!]) as [number, number, number, number] : null,
        storageCrs: crs && crs.startsWith('EPSG:') && isCrsKnown(crs) ? crs : null,
        itemsUrl: items ? resolve(items.href, collectionsUrl) : `${collectionsUrl.replace(/\?.*$/, '').replace(/\/$/, '')}/${encodeURIComponent(col.id)}/items`,
        transactionUrl: tx ? resolve(tx.href, collectionsUrl) : null,
        primaryKey: typeof col['x-primaryKey'] === 'string' ? col['x-primaryKey'] : null,
      } satisfies OgcCollection,
    ];
  });
  return { url: base, title: landing?.title || 'Servicio OGC API Features', description: landing?.description ?? '', collections };
}

export interface ItemsOptions {
  /** Solo las entidades de esta caja [oeste, sur, este, norte] (grados). */
  bbox?: [number, number, number, number] | null;
  /** Máximo de entidades a descargar (por defecto 10.000). */
  max?: number;
  /** Tamaño de página pedido (el servidor puede usar otro). */
  pageSize?: number;
  /** Se llama tras cada página (para mostrar el avance). */
  onProgress?: (loaded: number, matched: number | null) => void;
}

/** Descarga las entidades de una colección siguiendo los enlaces `next`. En WGS84 (CRS84). */
export async function readOgcItems(collection: Pick<OgcCollection, 'itemsUrl'>, getJson: JsonFetcher, opts: ItemsOptions = {}): Promise<{ features: Feature[]; matched: number | null; truncated: boolean }> {
  const max = opts.max ?? 10000;
  const first = new URL(collection.itemsUrl);
  first.searchParams.set('limit', String(Math.min(opts.pageSize ?? 1000, max)));
  if (opts.bbox) first.searchParams.set('bbox', opts.bbox.map((n) => +n.toFixed(7)).join(','));
  const features: Feature[] = [];
  let matched: number | null = null;
  let next: string | null = first.toString();
  const seen = new Set<string>();
  while (next && features.length < max && !seen.has(next)) {
    seen.add(next);
    const page = (await getJson(next)) as FeatureCollection & { numberMatched?: number; links?: unknown };
    if (!page || page.type !== 'FeatureCollection' || !Array.isArray(page.features)) throw new Error('La respuesta de la colección no es un GeoJSON válido.');
    if (typeof page.numberMatched === 'number') matched = page.numberMatched;
    features.push(...page.features.slice(0, max - features.length));
    opts.onProgress?.(features.length, matched);
    if (!page.features.length) break;
    const n = asLinks(page.links).find((l) => l.rel === 'next' && isJsonLink(l));
    next = n ? resolve(n.href, next) : null;
  }
  const truncated = features.length >= max && (next !== null || (matched !== null && matched > features.length));
  return { features, matched, truncated };
}

/** Cambios de una capa para guardar en su origen (formato del enlace `x-transaction`). */
export interface OgcTransaction {
  insert: Array<{ geometry: unknown; properties: Record<string, unknown> }>;
  update: Array<{ id: string | number; version?: string; geometry: unknown; properties: Record<string, unknown> }>;
  delete: Array<{ id: string | number; version?: string }>;
}

/** Respuesta del guardado: id y versión de las filas nuevas y de las modificadas. */
export interface OgcTransactionResult {
  inserted: Array<{ id: string | number; version: string }>;
  updated: Array<{ id: string | number; version: string }>;
  deleted: number;
}

/** Error al guardar en el origen, con las entidades afectadas (ids internos del editor). */
export class SaveError extends Error {
  constructor(
    message: string,
    /** Entidades que han provocado el error (las que tienen conflicto o la que no se ha podido guardar). */
    readonly featureIds: string[] = [],
    /** `conflict`: otro usuario las ha cambiado; `expired`: hay que volver a conectar. */
    readonly kind: 'conflict' | 'expired' | 'invalid' | 'other' = 'other',
  ) {
    super(message);
  }
}
