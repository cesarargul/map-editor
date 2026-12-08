import { flattenWmsLayers, webMercatorCode, type WmsCapabilities } from './wms/capabilities.js';
import { layerMercatorGrid, type WmtsCapabilities } from './wmts/capabilities.js';

/** Capa de un servicio del catálogo (solo las que el mapa puede mostrar, en Web Mercator). */
export interface CatalogLayer {
  /** Nombre (WMS) o identificador (WMTS) de la capa. */
  name: string;
  title: string;
  abstract?: string;
  /** Admite consulta de información (GetFeatureInfo). */
  queryable?: boolean;
}

/** Servicio WMS o WMTS del catálogo. */
export interface CatalogService {
  /** Identificador estable (derivado de la URL). */
  id: string;
  kind: 'wms' | 'wmts';
  /** URL del servicio (la que se pega en «Añadir servicio WMS/WMTS»). */
  url: string;
  title: string;
  /** Organismo que lo publica. */
  organism: string;
  abstract?: string;
  /** Palabras clave para el buscador (temas, ámbito…). */
  keywords?: string[];
  layers: CatalogLayer[];
  /** Cómo entró en el catálogo: a mano (`manual`), propuesto por la IA y verificado (`ia`) o del directorio de la IDEE (`idee`). */
  origin?: 'manual' | 'ia' | 'idee';
  /** Si la última recolección falló, el motivo (se conservan las capas de la anterior). */
  error?: string;
  /** Desde cuándo falla sin interrupción (fecha AAAA-MM-DD); al cabo de unas semanas se retira. */
  failingSince?: string;
  /** No se ha podido conectar con él al recolectar (sus capas se ven al abrirlo). */
  unverified?: boolean;
}

export interface ServiceCatalog {
  version: 1;
  services: CatalogService[];
}

/** Resultado de búsqueda: una capa de un servicio, o el servicio entero (`layer: null`). */
export interface CatalogHit {
  service: CatalogService;
  layer: CatalogLayer | null;
  score: number;
}

/** Identificador estable de un servicio a partir de su URL (sin protocolo ni parámetros OGC). */
export function catalogServiceId(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return url.toLowerCase();
  }
  for (const k of [...u.searchParams.keys()]) if (['service', 'request', 'version'].includes(k.toLowerCase())) u.searchParams.delete(k);
  const q = u.searchParams.toString();
  return `${u.hostname}${u.pathname.replace(/\/+$/, '')}${q ? `?${q}` : ''}`.toLowerCase();
}

/** Capas visibles en el mapa de un WMS (con nombre y en Web Mercator). */
export function wmsCatalogLayers(caps: WmsCapabilities): CatalogLayer[] {
  const out: CatalogLayer[] = [];
  const seen = new Set<string>();
  for (const { layer } of flattenWmsLayers(caps.layers)) {
    if (!layer.name || seen.has(layer.name) || !webMercatorCode(layer)) continue;
    seen.add(layer.name);
    out.push({
      name: layer.name,
      title: layer.title,
      ...(layer.abstract && layer.abstract.trim() !== layer.title.trim() ? { abstract: clip(layer.abstract) } : {}),
      ...(layer.queryable && caps.featureInfoUrl ? { queryable: true } : {}),
    });
  }
  return out;
}

/** Capas visibles en el mapa de un WMTS (en la rejilla de Web Mercator). */
export function wmtsCatalogLayers(caps: WmtsCapabilities): CatalogLayer[] {
  return caps.layers
    .filter((l) => layerMercatorGrid(caps, l))
    .map((l) => ({
      name: l.identifier,
      title: l.title,
      ...(l.abstract && l.abstract.trim() !== l.title.trim() ? { abstract: clip(l.abstract) } : {}),
      ...(l.infoFormats.length || l.infoResourceUrls.length ? { queryable: true } : {}),
    }));
}

/** Los resúmenes largos se recortan: el catálogo (miles de servicios) se descarga entero en el navegador. */
const clip = (s: string, n = 160) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};

/** Minúsculas, sin tildes ni signos: «Hidrografía» y «hidrografia» coinciden. */
export function foldText(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9ñ]+/g, ' ')
    .trim();
}

interface IndexedService {
  text: string;
  layers: Array<{ title: string; titleWords: string[]; own: string }>;
}

/** Textos normalizados de cada servicio, calculados una vez (con miles de servicios, buscar en cada tecla debe ser rápido). */
const index = new WeakMap<CatalogService, IndexedService>();

function indexed(service: CatalogService): IndexedService {
  let i = index.get(service);
  if (!i) {
    i = {
      text: foldText(`${service.title} ${service.organism} ${service.abstract ?? ''} ${(service.keywords ?? []).join(' ')}`),
      layers: service.layers.map((l) => {
        const title = foldText(l.title);
        return { title, titleWords: title.split(' '), own: foldText(`${l.title} ${l.name} ${l.abstract ?? ''}`) };
      }),
    };
    index.set(service, i);
  }
  return i;
}

/**
 * Busca capas en el catálogo. Todas las palabras deben aparecer (en la capa o en su servicio);
 * puntúan más las del título de la capa. Sin texto, devuelve los servicios.
 */
export function searchCatalog(catalog: ServiceCatalog, query: string, opts: { kind?: 'wms' | 'wmts' | null; limit?: number } = {}): { hits: CatalogHit[]; total: number } {
  const limit = opts.limit ?? 100;
  const services = catalog.services.filter((s) => !opts.kind || s.kind === opts.kind);
  const words = foldText(query).split(' ').filter(Boolean);
  if (!words.length) {
    const hits = services.map((service) => ({ service, layer: null, score: 0 })).sort((a, b) => a.service.title.localeCompare(b.service.title, 'es'));
    return { hits: hits.slice(0, limit), total: hits.length };
  }
  const hits: CatalogHit[] = [];
  for (const service of services) {
    const ix = indexed(service);
    const serviceText = ix.text;
    // Servicio aún sin capas recolectadas: se busca por sus datos
    if (!service.layers.length) {
      if (words.every((w) => serviceText.includes(w))) hits.push({ service, layer: null, score: words.length });
      continue;
    }
    for (const [li, layer] of service.layers.entries()) {
      const { title, titleWords, own } = ix.layers[li]!;
      let score = 0;
      let ok = true;
      for (const w of words) {
        if (titleWords.includes(w)) score += title.startsWith(w) ? 7 : 6;
        else if (title.includes(w)) score += 4;
        else if (own.includes(w)) score += 2;
        else if (serviceText.includes(w)) score += 1;
        else {
          ok = false;
          break;
        }
      }
      if (ok) hits.push({ service, layer, score });
    }
  }
  hits.sort((a, b) => b.score - a.score || (a.layer?.title ?? '').localeCompare(b.layer?.title ?? '', 'es') || a.service.title.localeCompare(b.service.title, 'es'));
  return { hits: hits.slice(0, limit), total: hits.length };
}
