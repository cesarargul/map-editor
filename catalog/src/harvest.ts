import { catalogServiceId, wmsCatalogLayers, wmtsCatalogLayers, type CatalogService, type ServiceCatalog } from '../../packages/core/src/catalog.js';
import { capabilitiesUrl, parseWmsCapabilities } from '../../packages/core/src/wms/capabilities.js';
import { parseWmtsCapabilities, wmtsCapabilitiesUrl } from '../../packages/core/src/wmts/capabilities.js';

/** Servicio de la lista de fuentes (`sources.json`). `origin: 'ia'`: lo propuso la búsqueda semanal con Claude. */
export interface CatalogSource {
  kind: 'wms' | 'wmts';
  url: string;
  organism: string;
  /** Título propio (si no, el del GetCapabilities). */
  title?: string;
  keywords?: string[];
  origin?: 'manual' | 'ia';
}

export type Fetcher = (url: string) => Promise<string>;

/** Descarga texto con un tiempo máximo y un reintento. */
export function httpFetcher(timeoutMs = 30000): Fetcher {
  return async (url) => {
    let last: unknown;
    for (let i = 0; i < 2; i++) {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: { 'User-Agent': 'map-editor-catalog' } });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return await res.text();
      } catch (err) {
        last = err;
      }
    }
    throw last instanceof Error ? last : new Error(String(last));
  };
}

/** Lee el GetCapabilities de un servicio y lo convierte en entrada del catálogo. */
export async function harvestService(src: CatalogSource, fetcher: Fetcher): Promise<CatalogService> {
  const base = { id: catalogServiceId(src.url), kind: src.kind, url: src.url, organism: src.organism, ...(src.keywords?.length ? { keywords: src.keywords } : {}), origin: src.origin ?? 'manual' } as const;
  if (src.kind === 'wms') {
    const caps = parseWmsCapabilities(await fetcher(capabilitiesUrl(src.url)));
    return { ...base, title: src.title || caps.title || src.url, ...(caps.abstract ? { abstract: short(caps.abstract) } : {}), layers: wmsCatalogLayers(caps) };
  }
  const caps = parseWmtsCapabilities(await fetcher(wmtsCapabilitiesUrl(src.url)));
  return { ...base, title: src.title || caps.title || src.url, ...(caps.abstract ? { abstract: short(caps.abstract) } : {}), layers: wmtsCatalogLayers(caps) };
}

const short = (s: string) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > 400 ? `${t.slice(0, 399).trimEnd()}…` : t;
};

export interface HarvestReport {
  ok: string[];
  failed: Array<{ url: string; error: string }>;
  /** Servicios sin ninguna capa en Web Mercator (se descartan). */
  empty: string[];
}

/**
 * Recolecta todos los servicios. Si uno falla, se conserva su entrada anterior (con el error),
 * para que un corte pasajero no lo saque del catálogo.
 */
export async function buildCatalog(sources: CatalogSource[], previous: ServiceCatalog | null, fetcher: Fetcher, concurrency = 4): Promise<{ catalog: ServiceCatalog; report: HarvestReport }> {
  const report: HarvestReport = { ok: [], failed: [], empty: [] };
  const prev = new Map((previous?.services ?? []).map((s) => [s.id, s]));
  const out: Array<CatalogService | null> = new Array(sources.length).fill(null);
  let next = 0;
  const worker = async () => {
    while (next < sources.length) {
      const i = next++;
      const src = sources[i]!;
      try {
        const svc = await harvestService(src, fetcher);
        if (!svc.layers.length) {
          report.empty.push(src.url);
          continue;
        }
        out[i] = svc;
        report.ok.push(src.url);
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        report.failed.push({ url: src.url, error });
        const old = prev.get(catalogServiceId(src.url));
        if (old) out[i] = { ...old, organism: src.organism, error };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, sources.length) }, worker));
  const services = out.filter((s): s is CatalogService => !!s).sort((a, b) => a.kind.localeCompare(b.kind) || a.title.localeCompare(b.title, 'es') || a.id.localeCompare(b.id));
  return { catalog: { version: 1, services }, report };
}

export interface CheckResult {
  source: CatalogSource;
  /** Título y número de capas visibles si responde. */
  title?: string;
  layers?: number;
  error?: string;
}

/** Comprueba servicios (los nuevos de una PR): responden y tienen alguna capa en Web Mercator. */
export async function checkSources(sources: CatalogSource[], fetcher: Fetcher): Promise<CheckResult[]> {
  return Promise.all(
    sources.map(async (source) => {
      try {
        const svc = await harvestService(source, fetcher);
        if (!svc.layers.length) return { source, title: svc.title, layers: 0, error: 'ninguna capa en Web Mercator (EPSG:3857)' };
        return { source, title: svc.title, layers: svc.layers.length };
      } catch (err) {
        return { source, error: err instanceof Error ? err.message : String(err) };
      }
    }),
  );
}
