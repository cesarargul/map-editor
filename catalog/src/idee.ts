import { catalogServiceId } from '../../packages/core/src/catalog.js';
import type { CatalogSource, Fetcher } from './harvest.js';

/**
 * Directorio de servicios de la IDEE (https://www.idee.es/web/idee/segun-tipo-de-servicio): la web lo
 * carga en JSON, una tabla por tipo de servicio y ámbito. De aquí salen todos los WMS y WMTS
 * registrados por organismos estatales, autonómicos y locales (y de países vecinos).
 */
const DIRECTORY = 'https://www.idee.es/web/idee/segun-tipo-de-servicio';
const PORTLET = 'es_igncnig_dirserv72_DirectorioServiciosPortlet_INSTANCE_YZFuNrhnVi4f';

/** Tablas del directorio que se recogen (identificador de la tabla y tipo de servicio). */
export const IDEE_TABLES: Array<{ id: string; kind: 'wms' | 'wmts' }> = [
  { id: 'supVisWmsEst', kind: 'wms' },
  { id: 'supVisWmsAut', kind: 'wms' },
  { id: 'supVisWmsLoc', kind: 'wms' },
  { id: 'supVisWmsPV', kind: 'wms' },
  { id: 'sup-vis-wmts', kind: 'wmts' },
];

export function ideeTableUrl(id: string): string {
  const u = new URL(DIRECTORY);
  u.searchParams.set('p_p_id', PORTLET);
  u.searchParams.set('p_p_lifecycle', '2');
  u.searchParams.set('p_p_state', 'normal');
  u.searchParams.set('p_p_mode', 'view');
  u.searchParams.set('p_p_cacheability', 'cacheLevelPage');
  u.searchParams.set(`_${PORTLET}_id`, id);
  u.searchParams.set(`_${PORTLET}_actionName`, 'cargaTablaSrv');
  return u.toString();
}

interface DirService {
  name?: string;
  url?: string;
  /** Enlace al GetCapabilities (conserva parámetros como `map=` que `url` pierde). */
  capa?: string;
}
interface DirNode {
  name?: string;
  listserv?: DirService[];
  listorg?: DirNode[];
  listsuborg?: DirNode[];
}

const clean = (s: string | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();

/** «PRINCIPADO DE ANDORRA» → «Principado de Andorra» (los países vienen en mayúsculas). */
const titleCase = (s: string) =>
  s === s.toUpperCase() && /\p{L}{3}/u.test(s)
    ? s
        .toLowerCase()
        .replace(/(^|[\s-])(\p{L}+)/gu, (_, a: string, w: string) => a + (a && ['de', 'del', 'la', 'las', 'los', 'y', 'e'].includes(w) ? w : w[0]!.toUpperCase() + w.slice(1)))
    : s;

/** URL del servicio a partir de la del directorio: corrige erratas y quita los parámetros OGC. */
export function ideeServiceUrl(svc: DirService): string | null {
  for (const raw of [svc.capa, svc.url]) {
    let s = clean(raw);
    if (!s) continue;
    s = s.replace(/^(https?)\/\//i, '$1://');
    if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
    let u: URL;
    try {
      u = new URL(s);
    } catch {
      continue;
    }
    for (const k of [...u.searchParams.keys()]) if (['service', 'request', 'version'].includes(k.toLowerCase())) u.searchParams.delete(k);
    return u.toString().replace(/\?$/, '');
  }
  return null;
}

/**
 * Título y organismo de un servicio. Los locales vienen como «Municipio - Alcudia | Nombres
 * geográficos (Ayuntamiento de Alcudia)»; los demás, con el organismo en la jerarquía.
 */
function describe(name: string, chain: string[], scope: string): { title: string; organism: string; keywords: string[] } {
  const region = scope === 'est' ? null : chain[0] ? (scope === 'pve' ? titleCase(chain[0]) : chain[0]) : null;
  const keywords = region ? [region] : [];
  const m = /^([^-|]+?)\s+-\s+([^|]+?)\s*\|\s*(.+)$/.exec(name);
  if (m) {
    let title = m[3]!.trim();
    let organism = `${m[1]!.trim()} de ${m[2]!.trim()}`;
    const p = /\s*\(([^()]+)\)\s*$/.exec(title);
    if (p && /ayuntamiento|ajuntament|concello|udala|diputaci|consell|cabildo|mancomunidad|comarca|gobierno|junta/i.test(p[1]!)) {
      organism = p[1]!.trim();
      title = title.slice(0, p.index).trim();
    }
    if (!keywords.includes(m[2]!.trim())) keywords.push(m[2]!.trim());
    return { title: title || name, organism, keywords };
  }
  // «Provincia - WMS de…» sin «|»: el prefijo sobra en el título
  const bare = /^(?:provincia|municipio|comarca|isla)\s+-\s+(.+)$/i.exec(name);
  if (bare) name = bare[1]!.trim();
  // El organismo es el último nivel de la jerarquía (sin la comunidad autónoma, que va como palabra clave)
  const orgs = region && chain.length > 1 ? chain.slice(1) : chain;
  const org = orgs.at(-1) ?? 'IDEE';
  return { title: name, organism: scope === 'pve' ? titleCase(org) : org, keywords };
}

/** Servicios de una tabla del directorio (JSON `{ datos: { est|aut|loc|pve: [...] } }`). */
export function ideeSources(json: unknown, kind: 'wms' | 'wmts'): CatalogSource[] {
  const datos = (json as { datos?: Record<string, DirNode[]> })?.datos;
  if (!datos || typeof datos !== 'object') throw new Error('El directorio de la IDEE no tiene el formato esperado.');
  const out: CatalogSource[] = [];
  const walk = (node: DirNode, chain: string[], scope: string) => {
    for (const svc of node.listserv ?? []) {
      const url = ideeServiceUrl(svc);
      const name = clean(svc.name);
      if (!url || !name) continue;
      const d = describe(name, chain, scope);
      // Algunos se registran con la URL como nombre: entonces vale más el título del GetCapabilities
      const title = /^https?:\/\//i.test(d.title) ? {} : { title: d.title };
      out.push({ kind, url, organism: d.organism, ...title, ...(d.keywords.length ? { keywords: d.keywords } : {}), origin: 'idee' });
    }
    for (const child of [...(node.listorg ?? []), ...(node.listsuborg ?? [])]) walk(child, clean(child.name) ? [...chain, clean(child.name)] : chain, scope);
  };
  for (const [scope, list] of Object.entries(datos)) for (const top of list ?? []) walk(top, clean(top.name) ? [clean(top.name)] : [], scope);
  return out;
}

/** Descarga todas las tablas del directorio. Falla si alguna no responde (para no perder servicios). */
export async function fetchIdeeSources(fetcher: Fetcher): Promise<CatalogSource[]> {
  const lists = await Promise.all(IDEE_TABLES.map(async (t) => ideeSources(JSON.parse(await fetcher(ideeTableUrl(t.id))), t.kind)));
  return lists.flat();
}

/**
 * Junta la lista propia (`sources.json`) con la de la IDEE, sin repetir servicios: si un servicio
 * está en las dos, manda la propia (su título y palabras clave están revisados). Si la IDEE registra
 * el mismo servicio varias veces (una por capa, con títulos distintos), queda una entrada con el
 * título del propio servicio (el de su GetCapabilities).
 */
export function mergeSources(own: CatalogSource[], idee: CatalogSource[]): CatalogSource[] {
  const byId = new Map<string, CatalogSource>();
  const fixed = new Set<string>();
  for (const s of own) {
    const id = `${s.kind}:${catalogServiceId(s.url)}`;
    if (byId.has(id)) continue;
    byId.set(id, s);
    fixed.add(id);
  }
  for (const s of idee) {
    const id = `${s.kind}:${catalogServiceId(s.url)}`;
    const prev = byId.get(id);
    if (!prev) {
      byId.set(id, s);
      continue;
    }
    if (fixed.has(id) || prev.title === s.title) continue;
    const { title: _title, ...rest } = prev;
    const keywords = [...new Set([...(prev.keywords ?? []), ...(s.keywords ?? [])])];
    byId.set(id, { ...rest, ...(keywords.length ? { keywords } : {}) });
  }
  return [...byId.values()];
}
