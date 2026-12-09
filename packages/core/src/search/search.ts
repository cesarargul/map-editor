import type { Geometry, Position } from 'geojson';
import proj4 from 'proj4';
import { tr, type CoreKey } from '../messages/index.js';
import { formatNumber } from '../i18n.js';
import { normalizeRc } from '../catastro/catastro.js';

/**
 * Buscador de lugares: coordenadas y referencias catastrales (se reconocen en el propio texto) y
 * tres servicios públicos:
 * - CartoCiudad (IGN): direcciones, viales, puntos kilométricos, poblaciones, municipios,
 *   provincias, códigos postales y puntos de interés de España.
 * - Nomenclátor Geográfico Básico de España (NGBE), a través del mismo servicio de CartoCiudad
 *   (resultados de tipo `ngbe`): sierras, picos, ríos, parajes…
 * - Nominatim (OpenStreetMap): el resto del mundo. Su política de uso no permite autocompletar,
 *   así que solo se consulta al pulsar Intro, y como mucho una vez por segundo.
 */

/** Servicios de búsqueda que se pueden activar. */
export const SEARCH_PROVIDERS = ['cartociudad', 'ngbe', 'nominatim'] as const;
export type SearchProvider = (typeof SEARCH_PROVIDERS)[number];
/** Origen de un resultado: un servicio, o reconocido en el texto (coordenadas, referencia catastral). */
export type SearchSource = 'coordinates' | 'cadastre' | SearchProvider;

export const CARTOCIUDAD_URL = 'https://www.cartociudad.es/geocoder/api/geocoder';
export const NOMINATIM_URL = 'https://nominatim.openstreetmap.org';

export interface SearchResult {
  id: string;
  source: SearchSource;
  /** Nombre principal (dirección, topónimo, coordenadas…). */
  name: string;
  /** Tipo de lugar, ya traducido (calle, municipio, pico…). */
  type?: string;
  /** Dónde está (población, municipio, provincia…). */
  detail?: string;
  /** Posición (WGS84). Algunos resultados (calles, municipios) solo la tienen tras pedir su geometría. */
  point?: Position;
  /** Extensión [oeste, sur, este, norte]. */
  bbox?: [number, number, number, number];
  /** Geometría del lugar (WGS84), si el servicio la da. */
  geometry?: Geometry;
  /** CartoCiudad: datos para pedir la geometría (`find`). */
  ref?: { type: string; id: string; portal?: number };
  /** Referencia catastral (parcela de 14 caracteres o inmueble de 20). */
  rc?: string;
}

// --- Texto ------------------------------------------------------------------------------------

const num = (s: string) => Number(s.replace(',', '.'));

/** Pone en mayúscula la primera letra de cada palabra si el texto viene todo en mayúsculas. */
export function titleCase(s: string): string {
  if (!s || s !== s.toUpperCase() || !/[A-ZÁÉÍÓÚÑÜÇ]/.test(s)) return s;
  const small = new Set(['de', 'del', 'la', 'las', 'los', 'el', 'y', 'e', 'en', 'a', 'al', 'da', 'do', 'dos', 'das', 'i', "d'", "l'"]);
  return s
    .toLowerCase()
    .split(/(\s+|-|\/)/)
    .map((w, i) => (i > 0 && small.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join('');
}

const fmt = (n: number, digits: number) => formatNumber(n, { minimumFractionDigits: digits, maximumFractionDigits: digits, useGrouping: false });

function coordName([lng, lat]: Position): string {
  return `${fmt(lat!, 6)}, ${fmt(lng!, 6)}`;
}

/** España peninsular, Baleares, Canarias, Ceuta y Melilla (para ordenar las interpretaciones dudosas). */
const inSpain = ([lng, lat]: Position) => lng! >= -18.5 && lng! <= 4.6 && lat! >= 27.4 && lat! <= 44;

const validLatLng = (lat: number, lng: number) => Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;

function coordResult(point: Position, type: string, id: string, name?: string): SearchResult {
  return { id, source: 'coordinates', name: name ?? coordName(point), type, detail: tr('core.search.coordsDetail', { lat: fmt(point[1]!, 6), lng: fmt(point[0]!, 6) }), point };
}

// --- Coordenadas ------------------------------------------------------------------------------

const DEC = String.raw`([-+]?\d{1,3}(?:[.,]\d+)?)`;
const DECIMAL_RE = new RegExp(String.raw`^\s*${DEC}\s*(?:[,;]\s*|\s+)${DEC}\s*$`);
const HEMI = '([NSEWO])';
const DMS_CORE = String.raw`([-+])?(\d{1,3}(?:[.,]\d+)?)\s*(?:[°º˚:]|\s)?\s*(?:(\d{1,2}(?:[.,]\d+)?)\s*(?:['′’:]|\s)?\s*)?(?:(\d{1,2}(?:[.,]\d+)?)\s*(?:"|″|”|'')?\s*)?`;
/** Hemisferio delante («N 40 24 59 W 3 42 13») o detrás («40°24'59"N 3°42'13"W»; también sin hemisferio). */
const DMS_PRE = new RegExp(String.raw`^\s*${HEMI}\s*${DMS_CORE}\s*[,;/]?\s*${HEMI}\s*${DMS_CORE}\s*$`, 'i');
const DMS_POST = new RegExp(String.raw`^\s*${DMS_CORE}${HEMI}?\s*[,;/]?\s*${DMS_CORE}${HEMI}?\s*$`, 'i');
const UTM_RE = new RegExp(
  String.raw`^\s*(?:UTM\s*)?(?:(?:HUSO|ZONA|ZONE|H|Z)\s*)?(\d{1,2})\s*([C-HJ-NP-X])?\s*[,;\s]\s*(?:X\s*[:=]?\s*)?(\d{5,7}(?:[.,]\d+)?)\s*[,;\s]\s*(?:Y\s*[:=]?\s*)?(\d{6,8}(?:[.,]\d+)?)\s*$`,
  'i',
);
const UTM_RE_END = new RegExp(
  String.raw`^\s*(?:X\s*[:=]?\s*)?(\d{5,7}(?:[.,]\d+)?)\s*[,;\s]\s*(?:Y\s*[:=]?\s*)?(\d{6,8}(?:[.,]\d+)?)\s*[,;\s]\s*(?:UTM\s*)?(?:(?:HUSO|ZONA|ZONE|H|Z)\s*)?(\d{1,2})\s*([C-HJ-NP-X])?\s*$`,
  'i',
);

/**
 * Coordenadas escritas en el buscador: grados decimales («40.4168, -3.7038» o con coma decimal
 * «40,4168 -3,7038»), grados, minutos y segundos («40°24'59"N 3°42'13"W», con O de oeste) y UTM
 * con su huso («30T 440300 4474250», «UTM 30 440300 4474250» o «440300 4474250 30N»).
 * Devuelve las interpretaciones posibles (las dudosas, con la más probable primero).
 */
export function parseCoordinates(text: string): SearchResult[] {
  const s = text.trim();
  if (!s) return [];
  const utm = parseUtm(s);
  if (utm) return [utm];
  const dms = parseDms(s);
  if (dms) return [dms];
  const m = DECIMAL_RE.exec(s);
  if (!m) return [];
  const a = num(m[1]!);
  const b = num(m[2]!);
  const out: SearchResult[] = [];
  if (validLatLng(a, b)) out.push(coordResult([b, a], tr('core.search.type.latlng'), 'coords-latlng'));
  if (validLatLng(b, a) && a !== b) out.push(coordResult([a, b], tr('core.search.type.lnglat'), 'coords-lnglat'));
  // «-3.70, 40.41» (longitud primero, como en los SIG) suele ser España: se pone delante
  if (out.length === 2 && !inSpain(out[0]!.point!) && inSpain(out[1]!.point!)) out.reverse();
  return out;
}

function dmsValue(sign: string | undefined, d: string, m?: string, s?: string): number | null {
  const deg = num(d);
  const min = m ? num(m) : 0;
  const sec = s ? num(s) : 0;
  if (min >= 60 || sec >= 60 || ((m || s) && !Number.isInteger(deg))) return null;
  const v = deg + min / 60 + sec / 3600;
  return sign === '-' ? -v : v;
}

function parseDms(s: string): SearchResult | null {
  // Sin símbolo de grados ni hemisferio son simples números (los trata el formato decimal)
  if (!/[°º˚'′’"″”]|[NSEWO]/i.test(s)) return null;
  let raw: Array<[string | undefined, string | undefined, string, string | undefined, string | undefined]>;
  let m = DMS_PRE.exec(s);
  if (m) raw = [[m[1], m[2], m[3]!, m[4], m[5]], [m[6], m[7], m[8]!, m[9], m[10]]];
  else if ((m = DMS_POST.exec(s))) raw = [[m[5], m[1], m[2]!, m[3], m[4]], [m[10], m[6], m[7]!, m[8], m[9]]];
  else return null;
  const parts = raw.map(([h, sign, d, mi, se]) => {
    const hemi = (h ?? '').toUpperCase();
    const v = dmsValue(sign, d, mi, se);
    if (v === null) return null;
    return { hemi, v: hemi === 'S' || hemi === 'W' || hemi === 'O' ? -Math.abs(v) : v };
  });
  if (!parts[0] || !parts[1]) return null;
  const [p, q] = parts as [{ hemi: string; v: number }, { hemi: string; v: number }];
  const isLat = (h: string) => h === 'N' || h === 'S';
  const isLng = (h: string) => h === 'E' || h === 'W' || h === 'O';
  let lat: number, lng: number;
  if ((isLat(p.hemi) || !p.hemi) && (isLng(q.hemi) || !q.hemi)) [lat, lng] = [p.v, q.v];
  else if (isLng(p.hemi) && (isLat(q.hemi) || !q.hemi)) [lat, lng] = [q.v, p.v];
  else return null;
  if (!validLatLng(lat, lng)) return null;
  return coordResult([lng, lat], tr('core.search.type.dms'), 'coords-dms');
}

function parseUtm(s: string): SearchResult | null {
  let zone: number, band: string | undefined, x: number, y: number;
  let m = UTM_RE.exec(s);
  if (m) [zone, band, x, y] = [Number(m[1]), m[2], num(m[3]!), num(m[4]!)];
  else if ((m = UTM_RE_END.exec(s))) [zone, band, x, y] = [Number(m[3]), m[4], num(m[1]!), num(m[2]!)];
  else return null;
  if (zone < 1 || zone > 60 || x < 100000 || x > 900000 || y < 0 || y > 10000000) return null;
  const south = !!band && band.toUpperCase() < 'N';
  // ETRS89 y WGS84 coinciden a efectos de búsqueda
  const def = `+proj=utm +zone=${zone}${south ? ' +south' : ''} +datum=WGS84 +units=m +no_defs`;
  const [lng, lat] = proj4(def, 'EPSG:4326').forward([x, y]);
  if (!validLatLng(lat!, lng!)) return null;
  const label = `${zone}${band ? band.toUpperCase() : ''}`;
  return coordResult([lng!, lat!], tr('core.search.type.utm', { zone: label }), 'coords-utm', `UTM ${label} ${fmt(x, 0)} ${fmt(y, 0)}`);
}

// --- Referencia catastral ---------------------------------------------------------------------

/**
 * Referencia catastral escrita en el buscador: urbana («0636105UF3403N», 7 dígitos, 2 letras,
 * 4 dígitos y una letra) o rústica («28079A00100001», 5 dígitos, letra y 8 dígitos), de parcela
 * (14 caracteres) o de inmueble (20). Se admiten espacios y guiones.
 */
export function parseCadastralReference(text: string): SearchResult | null {
  const rc = normalizeRc(text.trim());
  if (!/^[0-9A-Z]{14}(?:[0-9A-Z]{6})?$/.test(rc)) return null;
  if (!/^\d{7}[A-Z]{2}\d{4}[A-Z]/.test(rc) && !/^\d{5}[A-Z]\d{8}/.test(rc)) return null;
  return { id: `rc-${rc}`, source: 'cadastre', name: rc, type: tr('core.search.type.cadastre'), detail: tr('core.search.cadastreDetail'), rc };
}

// --- CartoCiudad y NGBE -----------------------------------------------------------------------

/** Tipos de CartoCiudad (sin tildes y en minúsculas) → clave del texto traducido. */
const CC_TYPES: Record<string, CoreKey> = {
  callejero: 'core.search.type.street',
  portal: 'core.search.type.portal',
  carretera: 'core.search.type.road',
  carreteras: 'core.search.type.road',
  codpost: 'core.search.type.postcode',
  municipio: 'core.search.type.municipality',
  provincia: 'core.search.type.province',
  'comunidad autonoma': 'core.search.type.region',
  poblacion: 'core.search.type.town',
  toponimo: 'core.search.type.poi',
  expendeduria: 'core.search.type.tobacco',
  punto_recarga_electrica: 'core.search.type.charger',
  ngbe: 'core.search.type.toponym',
  refcatastral: 'core.search.type.cadastre',
};

/** Tipos de CartoCiudad que excluye cada búsqueda: la de CartoCiudad no trae el NGBE y la del NGBE solo trae el NGBE. */
const CC_EXCLUDE: Record<'cartociudad' | 'ngbe', string> = {
  cartociudad: 'ngbe',
  ngbe: 'municipio,provincia,comunidad autonoma,poblacion,toponimo,expendeduria,punto_recarga_electrica,callejero,carretera,portal',
};

const ccType = (t: unknown) =>
  String(t ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();

/** Búsqueda de candidatos (autocompletar) de CartoCiudad o del NGBE. */
export function cartociudadCandidatesUrl(q: string, provider: 'cartociudad' | 'ngbe', limit = 10, base = CARTOCIUDAD_URL): string {
  const u = new URL(`${base.replace(/\/+$/, '')}/candidates`);
  u.searchParams.set('q', q);
  u.searchParams.set('limit', String(limit));
  u.searchParams.set('no_process', CC_EXCLUDE[provider]);
  return u.toString();
}

/** Geometría de un candidato de CartoCiudad (`find` con su tipo e identificador). */
export function cartociudadFindUrl(r: SearchResult, base = CARTOCIUDAD_URL): string | null {
  if (!r.ref) return null;
  const u = new URL(`${base.replace(/\/+$/, '')}/find`);
  u.searchParams.set('q', r.name);
  u.searchParams.set('type', r.ref.type);
  u.searchParams.set('id', r.ref.id);
  if (r.ref.portal !== undefined) u.searchParams.set('portal', String(r.ref.portal));
  return u.toString();
}

type CcItem = Record<string, unknown>;

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');
const coord = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN);

function ccPoint(it: CcItem): Position | undefined {
  const lat = coord(it['lat']);
  const lng = coord(it['lng']);
  return validLatLng(lat, lng) && !(lat === 0 && lng === 0) ? [lng, lat] : undefined;
}

function ccResult(it: CcItem, provider: 'cartociudad' | 'ngbe', i: number): SearchResult | null {
  const type = ccType(it['type']);
  if (!type || (provider === 'ngbe') !== (type === 'ngbe')) return null;
  const address = titleCase(str(it['address']));
  if (!address) return null;
  const portal = it['portalNumber'];
  const portalNumber = typeof portal === 'number' && portal > 0 ? portal : typeof portal === 'string' && /^\d+$/.test(portal) && portal !== '0' ? Number(portal) : undefined;
  const via = titleCase(str(it['tip_via']));
  const ext = str(it['extension']);
  const name =
    type === 'portal' || type === 'callejero' || type === 'carretera' || type === 'carreteras'
      ? [via && !address.toLowerCase().startsWith(via.toLowerCase()) ? via : '', address, portalNumber !== undefined ? `${portalNumber}${ext}` : ''].filter(Boolean).join(' ')
      : address;
  const muni = titleCase(str(it['muni']));
  const town = titleCase(str(it['poblacion']));
  const province = titleCase(str(it['province']));
  const places = [town && town !== muni && town !== address ? town : '', muni !== address ? muni : '', province !== address && province !== muni ? province : ''].filter(Boolean);
  const cp = str(it['postalCode']);
  const detail = [cp && type !== 'codpost' ? cp : '', places.join(', ')].filter(Boolean).join(' ');
  const id = str(it['id']) || `${i}`;
  const point = ccPoint(it);
  const geometry = parseGeom(it['geom']);
  const key = CC_TYPES[type];
  return {
    id: `${provider}-${type}-${id}-${portalNumber ?? ''}`,
    source: provider,
    name,
    type: key ? tr(key) : titleCase(str(it['type'])),
    ...(detail ? { detail } : {}),
    ...(point ? { point } : {}),
    ...(geometry ? { geometry } : {}),
    ref: { type: str(it['type']) || type, id, ...(portalNumber !== undefined ? { portal: portalNumber } : {}) },
    ...(type === 'refcatastral' && str(it['refCatastral']) ? { rc: str(it['refCatastral']) } : {}),
  };
}

/** Candidatos de CartoCiudad (o del NGBE): una lista de objetos con `type`, `address`, `lat`/`lng`… */
export function parseCartociudadCandidates(json: unknown, provider: 'cartociudad' | 'ngbe'): SearchResult[] {
  const items = Array.isArray(json) ? json : json && typeof json === 'object' && Array.isArray((json as { candidates?: unknown }).candidates) ? (json as { candidates: unknown[] }).candidates : [];
  const out: SearchResult[] = [];
  const seen = new Set<string>();
  items.forEach((it, i) => {
    if (!it || typeof it !== 'object') return;
    const r = ccResult(it as CcItem, provider, i);
    if (r && !seen.has(r.id)) {
      seen.add(r.id);
      out.push(r);
    }
  });
  return out;
}

/** Respuesta de `find`: completa el resultado con su geometría y su posición. */
export function parseCartociudadFind(json: unknown, base: SearchResult): SearchResult {
  const it = (Array.isArray(json) ? json[0] : json) as CcItem | undefined;
  if (!it || typeof it !== 'object') return base;
  // GeoJSON (outputformat=geojson): la geometría y las propiedades van aparte
  const feature = it['type'] === 'Feature' ? it : it['type'] === 'FeatureCollection' && Array.isArray(it['features']) ? (it['features'] as CcItem[])[0] : null;
  const props = (feature ? (feature['properties'] as CcItem | undefined) : it) ?? {};
  const geometry = feature ? parseGeom(feature['geometry']) : parseGeom(it['geom']);
  const point = ccPoint(props) ?? (geometry ? representativePoint(geometry) : undefined) ?? base.point;
  const rc = str(props['refCatastral']);
  return { ...base, ...(geometry ? { geometry } : {}), ...(point ? { point } : {}), ...(rc && !base.rc ? { rc } : {}) };
}

// --- Nominatim --------------------------------------------------------------------------------

/** Búsqueda en Nominatim (con la geometría simplificada de los lugares que la tienen). */
export function nominatimSearchUrl(q: string, lang: string, limit = 8, base = NOMINATIM_URL): string {
  const u = new URL(`${base.replace(/\/+$/, '')}/search`);
  u.searchParams.set('q', q);
  u.searchParams.set('format', 'jsonv2');
  u.searchParams.set('limit', String(limit));
  u.searchParams.set('polygon_geojson', '1');
  u.searchParams.set('polygon_threshold', '0.0005');
  u.searchParams.set('accept-language', lang);
  return u.toString();
}

/** Resultados de Nominatim (`format=jsonv2`). */
export function parseNominatim(json: unknown): SearchResult[] {
  if (!Array.isArray(json)) return [];
  const out: SearchResult[] = [];
  for (const it of json as CcItem[]) {
    if (!it || typeof it !== 'object') continue;
    const lat = coord(it['lat']);
    const lng = coord(it['lon']);
    if (!validLatLng(lat, lng)) continue;
    const display = str(it['display_name']);
    const name = str(it['name']) || display.split(',')[0]!.trim();
    if (!name) continue;
    const rest = display.startsWith(name) ? display.slice(name.length).replace(/^\s*,\s*/, '') : display;
    const bb = Array.isArray(it['boundingbox']) ? (it['boundingbox'] as unknown[]).map(coord) : [];
    const bbox: [number, number, number, number] | undefined = bb.length === 4 && bb.every(Number.isFinite) ? [bb[2]!, bb[0]!, bb[3]!, bb[1]!] : undefined;
    const g = it['geojson'] as Geometry | undefined;
    const geometry = g && typeof g === 'object' && g.type !== 'Point' ? g : undefined;
    const kind = str(it['addresstype']) || str(it['type']);
    out.push({
      id: `nominatim-${str(it['osm_type'])}-${str(it['osm_id']) || str(it['place_id'])}`,
      source: 'nominatim',
      name,
      ...(kind ? { type: kind.replace(/_/g, ' ') } : {}),
      ...(rest && rest !== name ? { detail: rest } : {}),
      point: [lng, lat],
      ...(bbox ? { bbox } : {}),
      ...(geometry ? { geometry } : {}),
    });
  }
  return out;
}

// --- Geometrías -------------------------------------------------------------------------------

/** Geometría de una respuesta: objeto GeoJSON o texto WKT (POINT, LINESTRING, POLYGON y sus MULTI). */
export function parseGeom(v: unknown): Geometry | undefined {
  if (v && typeof v === 'object' && 'type' in v && ('coordinates' in v || 'geometries' in v)) return v as Geometry;
  if (typeof v !== 'string' || !v.trim()) return undefined;
  try {
    return parseWkt(v);
  } catch {
    return undefined;
  }
}

/** WKT sencillo (con o sin «SRID=…;», 2D o con Z). */
export function parseWkt(wkt: string): Geometry | undefined {
  const s = wkt.trim().replace(/^SRID=\d+;/i, '');
  const m = /^(MULTI)?(POINT|LINESTRING|POLYGON)\s*(?:Z|M|ZM)?\s*(\(.*\))\s*$/is.exec(s);
  if (!m) return undefined;
  const nested = parseNested(m[3]!);
  const multi = !!m[1];
  const kind = m[2]!.toUpperCase();
  if (kind === 'POINT') {
    if (multi) return { type: 'MultiPoint', coordinates: (nested as unknown[]).map((p) => (isPos(p) ? p : (p as Position[])[0]!)) };
    return { type: 'Point', coordinates: (nested as Position[])[0]! };
  }
  if (kind === 'LINESTRING') return multi ? { type: 'MultiLineString', coordinates: nested as Position[][] } : { type: 'LineString', coordinates: nested as Position[] };
  return multi ? { type: 'MultiPolygon', coordinates: nested as Position[][][] } : { type: 'Polygon', coordinates: nested as Position[][] };
}

const isPos = (p: unknown): p is Position => Array.isArray(p) && typeof p[0] === 'number';

/** «((1 2, 3 4), (5 6))» → arrays anidados de posiciones. */
function parseNested(s: string): unknown {
  let i = 0;
  const parse = (): unknown => {
    while (s[i] === ' ') i++;
    if (s[i] !== '(') throw new Error('WKT');
    i++;
    const items: unknown[] = [];
    let token = '';
    const flush = () => {
      const t = token.trim();
      if (t) items.push(t.split(/\s+/).map(Number));
      token = '';
    };
    while (i < s.length) {
      const c = s[i]!;
      if (c === '(') {
        items.push(parse());
        continue;
      }
      i++;
      if (c === ')') {
        flush();
        return items;
      }
      if (c === ',') flush();
      else token += c;
    }
    throw new Error('WKT');
  };
  return parse();
}

/** Un punto representativo: el propio punto, el vértice central de una línea o el centro de la extensión. */
export function representativePoint(g: Geometry): Position | undefined {
  if (g.type === 'Point') return g.coordinates;
  if (g.type === 'LineString' && g.coordinates.length) return g.coordinates[Math.floor(g.coordinates.length / 2)];
  if (g.type === 'MultiLineString' && g.coordinates[0]?.length) return g.coordinates[0][Math.floor(g.coordinates[0].length / 2)];
  const b = geometryBbox(g);
  return b ? [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2] : undefined;
}

export function geometryBbox(g: Geometry): [number, number, number, number] | undefined {
  let b: [number, number, number, number] | undefined;
  const walk = (c: unknown): void => {
    if (isPos(c)) {
      const [x, y] = c as [number, number];
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      b = b ? [Math.min(b[0], x), Math.min(b[1], y), Math.max(b[2], x), Math.max(b[3], y)] : [x, y, x, y];
    } else if (Array.isArray(c)) c.forEach(walk);
  };
  if (g.type === 'GeometryCollection') g.geometries.forEach((x) => walk('coordinates' in x ? x.coordinates : []));
  else walk(g.coordinates);
  return b;
}
