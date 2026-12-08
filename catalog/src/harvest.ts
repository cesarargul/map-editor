import { catalogServiceId, wmsCatalogLayers, wmtsCatalogLayers, type CatalogService, type ServiceCatalog } from '../../packages/core/src/catalog.js';
import { capabilitiesUrl, parseWmsCapabilities } from '../../packages/core/src/wms/capabilities.js';
import { parseWmtsCapabilities, wmtsCapabilitiesUrl } from '../../packages/core/src/wmts/capabilities.js';

/**
 * Servicio de la lista de fuentes. `origin`: `manual` (en `sources.json`), `ia` (lo propuso la búsqueda
 * semanal con Claude) o `idee` (del directorio de servicios de la IDEE).
 */
export interface CatalogSource {
  kind: 'wms' | 'wmts';
  url: string;
  organism: string;
  /** Título propio (si no, el del GetCapabilities). */
  title?: string;
  keywords?: string[];
  origin?: 'manual' | 'ia' | 'idee';
}

export type Fetcher = (url: string) => Promise<string>;

/**
 * No se ha podido llegar al servidor (fallo de red o sin respuesta a tiempo). No dice nada del
 * servicio: hay servidores que cortan las conexiones desde centros de datos o desde fuera de España
 * (la recolección se hace en GitHub Actions) y desde un navegador funcionan.
 */
export class UnreachableError extends Error {}

/**
 * Descarga texto con un tiempo máximo. Reintenta una vez los fallos de red, pero no los que agotan
 * el tiempo (con miles de servicios, esperar dos veces a los que no responden alarga mucho la recolección).
 */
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
        if (err instanceof Error && (err.name === 'TimeoutError' || /^HTTP 4/.test(err.message))) break;
      }
    }
    if (last instanceof Error && last.name === 'TimeoutError') throw new UnreachableError(`sin respuesta en ${Math.round(timeoutMs / 1000)} s`);
    // fetch() lanza TypeError («fetch failed») cuando no hay conexión: DNS, TLS, conexión cortada…
    if (last instanceof TypeError) throw new UnreachableError(last.message);
    throw last instanceof Error ? last : new Error(String(last));
  };
}

const host = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

/**
 * Ejecuta `fn` sobre cada elemento con `concurrency` tareas a la vez, pero como mucho `perHost` contra
 * el mismo servidor (algunos organismos tienen cientos de servicios en un mismo servidor).
 */
export async function forEachLimited<T>(items: T[], key: (item: T) => string, fn: (item: T, index: number) => Promise<void>, concurrency: number, perHost: number): Promise<void> {
  const queues = new Map<string, number[]>();
  items.forEach((it, i) => {
    const k = key(it);
    const q = queues.get(k);
    if (q) q.push(i);
    else queues.set(k, [i]);
  });
  const active = new Map<string, number>();
  let running = 0;
  return new Promise((resolve, reject) => {
    const pump = () => {
      if (!running && [...queues.values()].every((q) => !q.length)) return resolve();
      for (const [k, q] of queues) {
        while (running < concurrency && q.length && (active.get(k) ?? 0) < perHost) {
          const i = q.shift()!;
          running++;
          active.set(k, (active.get(k) ?? 0) + 1);
          fn(items[i]!, i).then(
            () => {
              running--;
              active.set(k, active.get(k)! - 1);
              pump();
            },
            reject,
          );
        }
        if (running >= concurrency) break;
      }
    };
    pump();
  });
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
  /** Servicios que ya funcionaron pero llevan demasiado tiempo sin responder (se retiran). */
  retired: Array<{ url: string; since: string }>;
  /** Servicios a los que no se ha podido conectar (se mantienen sin comprobar; son parte de `failed`). */
  unreachable: string[];
}

/** Días seguidos sin responder tras los que un servicio se retira del catálogo. */
export const MAX_FAILING_DAYS = 28;

const DAY = 86400000;

/**
 * Recolecta todos los servicios. Si no se puede conectar con uno, se mantiene sin comprobar (ver
 * `UnreachableError`). Si responde con un error, se conserva su entrada anterior (con el error y la
 * fecha del primer fallo), para que un corte pasajero no lo saque del catálogo; si lleva más de
 * `maxFailingDays` días seguidos sin responder, se retira. Los que nunca han respondido no entran, y
 * los retirados vuelven solos cuando responden otra vez (siguen en las fuentes).
 */
export async function buildCatalog(
  sources: CatalogSource[],
  previous: ServiceCatalog | null,
  fetcher: Fetcher,
  opts: { concurrency?: number; perHost?: number; now?: Date; maxFailingDays?: number; onProgress?: (done: number, total: number) => void } = {},
): Promise<{ catalog: ServiceCatalog; report: HarvestReport }> {
  const report: HarvestReport = { ok: [], failed: [], empty: [], retired: [], unreachable: [] };
  const now = opts.now ?? new Date();
  const today = now.toISOString().slice(0, 10);
  const maxDays = opts.maxFailingDays ?? MAX_FAILING_DAYS;
  const prev = new Map((previous?.services ?? []).map((s) => [s.id, s]));
  const out: Array<CatalogService | null> = new Array(sources.length).fill(null);
  let done = 0;
  await forEachLimited(
    sources,
    (s) => host(s.url),
    async (src, i) => {
      try {
        const svc = await harvestService(src, fetcher);
        if (!svc.layers.length) {
          report.empty.push(src.url);
          return;
        }
        out[i] = svc;
        report.ok.push(src.url);
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        report.failed.push({ url: src.url, error });
        const old = prev.get(catalogServiceId(src.url));
        if (err instanceof UnreachableError) {
          // Sin conexión no se sabe si funciona: se mantiene (con sus capas anteriores, si las hay) y no se retira
          report.unreachable.push(src.url);
          out[i] = old?.layers.length
            ? { ...old, organism: src.organism, error }
            : { id: catalogServiceId(src.url), kind: src.kind, url: src.url, title: src.title || old?.title || src.url, organism: src.organism, ...(src.keywords?.length ? { keywords: src.keywords } : {}), origin: src.origin ?? 'manual', layers: [], unverified: true };
          return;
        }
        // Un servicio que responde con un error: si nunca ha funcionado, no entra; si funcionaba, se
        // conservan sus capas unas semanas
        if (old?.layers.length) {
          const since = old.failingSince ?? today;
          if (now.getTime() - Date.parse(since) > maxDays * DAY) report.retired.push({ url: src.url, since });
          else out[i] = { ...old, organism: src.organism, error, failingSince: since };
        }
      } finally {
        opts.onProgress?.(++done, sources.length);
      }
    },
    opts.concurrency ?? 24,
    opts.perHost ?? 3,
  );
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
