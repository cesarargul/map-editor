import type { Feature, MultiPolygon, Polygon, Position } from 'geojson';
import { parseXml } from '../io/xml.js';

/**
 * Consultas al Catastro (Dirección General del Catastro) sobre un punto o una referencia catastral,
 * con sus servicios públicos de datos no protegidos:
 * - OVCCoordenadas: referencia catastral de un punto (o las parcelas más cercanas).
 * - OVCCallejero (Consulta_DNPRC): datos del inmueble o de los inmuebles de una parcela.
 * - WFS INSPIRE de parcelas y edificios: geometría de la parcela y datos del edificio.
 * - Foto de fachada y enlaces a la Sede Electrónica.
 * Los titulares y el valor catastral son datos protegidos: no se pueden consultar así.
 */

const OVC = 'https://ovc.catastro.meh.es';
const SEDE = 'https://www1.sedecatastro.gob.es';

/** Los servicios del Catastro (WMS de cartografía, INSPIRE…), por su servidor. */
export function isCatastroUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    return /(^|\.)(catastro\.(meh|hacienda|minhap|minhafp)\.(gob\.)?es|sedecatastro\.gob\.es)$/i.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** Referencia catastral normalizada: 14 caracteres (parcela) o 20 (inmueble), en mayúsculas y sin espacios. */
export function normalizeRc(rc: string): string {
  return rc.replace(/[\s-]/g, '').toUpperCase();
}

/** Referencia de la parcela (los 14 primeros caracteres). */
export const parcelRc = (rc: string) => normalizeRc(rc).slice(0, 14);

// --- URL de los servicios ------------------------------------------------------------------------

/** Referencia catastral en un punto (WGS84). */
export function rcAtPointUrl([lng, lat]: Position): string {
  const u = new URL(`${OVC}/ovcservweb/OVCSWLocalizacionRC/OVCCoordenadas.asmx/Consulta_RCCOOR`);
  u.searchParams.set('SRS', 'EPSG:4326');
  u.searchParams.set('Coordenada_X', String(lng));
  u.searchParams.set('Coordenada_Y', String(lat));
  return u.toString();
}

/** Parcelas más cercanas a un punto (cuando el punto no cae en ninguna: calles, caminos…). */
export function rcNearPointUrl([lng, lat]: Position): string {
  const u = new URL(`${OVC}/ovcservweb/OVCSWLocalizacionRC/OVCCoordenadas.asmx/Consulta_RCCOOR_Distancia`);
  u.searchParams.set('SRS', 'EPSG:4326');
  u.searchParams.set('Coordenada_X', String(lng));
  u.searchParams.set('Coordenada_Y', String(lat));
  return u.toString();
}

/** Datos no protegidos de un inmueble (20 caracteres) o de los inmuebles de una parcela (14). */
export function propertyDataUrl(rc: string): string {
  const u = new URL(`${OVC}/ovcservweb/OVCSWLocalizacionRC/OVCCallejero.asmx/Consulta_DNPRC`);
  u.searchParams.set('Provincia', '');
  u.searchParams.set('Municipio', '');
  u.searchParams.set('RC', normalizeRc(rc));
  return u.toString();
}

/** Foto de fachada (JPEG) de la parcela. */
export function facadePhotoUrl(rc: string): string {
  return `${OVC}/OVCServWeb/OVCWcfLibres/OVCFotoFachada.svc/RecuperarFotoFachadaGet?ReferenciaCatastral=${encodeURIComponent(parcelRc(rc))}`;
}

/** Ficha en la Sede Electrónica del Catastro: la lista de inmuebles de la parcela, cada uno con su consulta. */
export function sedeFichaUrl(rc: string): string {
  const p = parcelRc(rc);
  return `${SEDE}/CYCBienInmueble/OVCListaBienes.aspx?rc1=${encodeURIComponent(p.slice(0, 7))}&rc2=${encodeURIComponent(p.slice(7, 14))}`;
}

/** Cartografía de la parcela en la Sede Electrónica. */
export function sedeMapUrl(rc: string): string {
  return `${SEDE}/Cartografia/mapa.aspx?refcat=${encodeURIComponent(parcelRc(rc))}`;
}

/** Parcela catastral (geometría y superficie) del WFS INSPIRE, en WGS84. */
export function parcelWfsUrl(rc: string): string {
  const u = new URL(`${OVC}/INSPIRE/wfsCP.aspx`);
  u.searchParams.set('service', 'wfs');
  u.searchParams.set('version', '2');
  u.searchParams.set('request', 'getfeature');
  u.searchParams.set('STOREDQUERIE_ID', 'GetParcel');
  u.searchParams.set('refcat', parcelRc(rc));
  u.searchParams.set('srsname', 'EPSG::4326');
  return u.toString();
}

/** Edificios de la parcela (plantas, viviendas, uso, año…) del WFS INSPIRE. */
export function buildingWfsUrl(rc: string): string {
  const u = new URL(`${OVC}/INSPIRE/wfsBU.aspx`);
  u.searchParams.set('service', 'wfs');
  u.searchParams.set('version', '2');
  u.searchParams.set('request', 'getfeature');
  u.searchParams.set('STOREDQUERIE_ID', 'GetBuildingByParcel');
  u.searchParams.set('refcat', parcelRc(rc));
  u.searchParams.set('srsname', 'EPSG::4326');
  return u.toString();
}

// --- Lectura de las respuestas -------------------------------------------------------------------

/** Elementos por nombre local (sin prefijo ni espacio de nombres). */
function all(root: Document | Element, name: string): Element[] {
  const out: Element[] = [];
  const lower = name.toLowerCase();
  const els = root.getElementsByTagName('*');
  for (let i = 0; i < els.length; i++) {
    const el = els[i]!;
    if ((el.localName ?? el.nodeName.replace(/^.*:/, '')).toLowerCase() === lower) out.push(el);
  }
  return out;
}

const first = (root: Document | Element, name: string) => all(root, name)[0] ?? null;
const text = (root: Document | Element | null, name: string) => (root ? (first(root, name)?.textContent ?? '').replace(/\s+/g, ' ').trim() : '');
const num = (s: string) => {
  // «1.234,5» (formato español) o «8.1» (punto decimal)
  const n = Number(s.includes(',') ? s.replace(/\./g, '').replace(',', '.') : s);
  return s && Number.isFinite(n) ? n : null;
};

/** Error que devuelve el servicio (`<lerr><err><des>…`), si lo hay. */
function serviceError(doc: Document): string | null {
  const errs = all(doc, 'err').map((e) => text(e, 'des')).filter(Boolean);
  return errs.length ? errs.join(' ') : null;
}

/**
 * Mensaje de una respuesta de error del Catastro (`<error type="…">Peticion denegada. Ha superado el
 * limite de peticiones por hora.</error>`, con HTTP 403), para mostrarlo en lugar del código HTTP.
 */
export function catastroErrorText(body: string): string | null {
  const m = /<error\b[^>]*>([^<]{1,400})<\/error>/i.exec(body);
  const msg = m?.[1]?.replace(/\s+/g, ' ').trim();
  if (!msg) return null;
  return /l[ií]mite de peticiones/i.test(msg) ? `El Catastro ha limitado las consultas desde esta conexión (demasiadas peticiones en una hora). Prueba más tarde.` : msg;
}

/** Referencia catastral de un elemento con `<pc1>`/`<pc2>` (y `<car>`, `<cc1>`, `<cc2>` si es de inmueble). */
function rcOf(el: Element | null): string {
  if (!el) return '';
  return normalizeRc(['pc1', 'pc2', 'car', 'cc1', 'cc2'].map((n) => text(el, n)).join(''));
}

/** Parcela candidata en un punto. */
export interface CatastroCandidate {
  /** Referencia catastral de la parcela (14 caracteres). */
  rc: string;
  /** Dirección o paraje. */
  address: string;
  /** Distancia al punto en metros (solo en la búsqueda de cercanas). */
  distance?: number;
}

/** Respuesta de OVCCoordenadas (en el punto o cercanas): parcelas encontradas o el error del servicio. */
export function parseRcAtPoint(xml: string): { candidates: CatastroCandidate[]; error?: string } {
  const doc = parseXml(xml);
  const candidates: CatastroCandidate[] = [];
  const seen = new Set<string>();
  for (const pc of all(doc, 'pc')) {
    const rc = rcOf(pc);
    if (rc.length < 14 || seen.has(rc)) continue;
    seen.add(rc);
    const holder = pc.parentNode as Element;
    const dis = num(text(holder, 'dis'));
    candidates.push({ rc, address: text(holder, 'ldt'), ...(dis !== null ? { distance: dis } : {}) });
  }
  if (candidates.length) return { candidates: candidates.sort((a, b) => (a.distance ?? 0) - (b.distance ?? 0)) };
  const error = serviceError(doc);
  return { candidates, ...(error ? { error } : {}) };
}

/** Unidad constructiva de un inmueble (vivienda, garaje, almacén…). */
export interface CatastroUnit {
  use: string;
  /** Escalera, planta y puerta. */
  location: string;
  /** Superficie en m². */
  area: number | null;
}

/** Subparcela de cultivo (rústica). */
export interface CatastroCrop {
  id: string;
  /** Calificación (cultivo o aprovechamiento). */
  crop: string;
  /** Intensidad productiva. */
  intensity: string;
  /** Superficie en m². */
  area: number | null;
}

/** Datos no protegidos de un inmueble. */
export interface CatastroProperty {
  /** Referencia del inmueble (20 caracteres). */
  rc: string;
  /** Urbano, rústico o de características especiales. */
  kind: string;
  address: string;
  use: string;
  /** Superficie construida en m². */
  builtArea: number | null;
  /** Coeficiente de participación en %. */
  share: number | null;
  /** Año de construcción. */
  year: number | null;
  units: CatastroUnit[];
  crops: CatastroCrop[];
}

const KIND: Record<string, string> = { UR: 'Urbano', RU: 'Rústico', BI: 'Bien de características especiales' };

/** Escalera, planta y puerta de una localización interior (`<loint>`). */
function interior(el: Element | null): string {
  if (!el) return '';
  const parts: string[] = [];
  const es = text(el, 'es');
  const pt = text(el, 'pt');
  const pu = text(el, 'pu');
  if (es) parts.push(`Esc. ${es}`);
  if (pt) parts.push(`Pl. ${pt}`);
  if (pu) parts.push(`Pt. ${pu}`);
  return parts.join(' · ');
}

function readProperty(bi: Element, root: Element | Document): CatastroProperty {
  const year = num(text(bi, 'ant'));
  return {
    rc: rcOf(first(bi, 'rc')),
    kind: KIND[text(bi, 'cn')] ?? text(bi, 'cn'),
    address: text(bi, 'ldt'),
    use: text(bi, 'luso'),
    builtArea: num(text(bi, 'sfc')),
    share: num(text(bi, 'cpt')),
    year: year && year > 1000 ? year : null,
    units: all(root, 'cons').map((c) => ({ use: text(c, 'lcd'), location: interior(first(c, 'loint')), area: num(text(c, 'stl')) })),
    crops: all(root, 'spr').map((s) => ({ id: text(s, 'cspr'), crop: text(s, 'dcc') || text(s, 'ccc'), intensity: text(s, 'ip'), area: num(text(s, 'ssp')) })),
  };
}

/**
 * Respuesta de Consulta_DNPRC: los datos del inmueble (si la referencia es de uno, o la parcela solo
 * tiene uno) o la lista de inmuebles de la parcela (división horizontal: pisos, locales…).
 */
export function parsePropertyData(xml: string): { property?: CatastroProperty; list?: Array<{ rc: string; address: string }>; error?: string } {
  const doc = parseXml(xml);
  const bico = first(doc, 'bico');
  if (bico) {
    const bi = first(bico, 'bi');
    if (bi) return { property: readProperty(bi, bico) };
  }
  const items = all(doc, 'rcdnp');
  if (items.length) {
    return {
      list: items.map((it) => {
        const loint = interior(first(it, 'loint'));
        const ldt = text(it, 'ldt');
        return { rc: rcOf(first(it, 'rc')), address: ldt || loint };
      }),
    };
  }
  const error = serviceError(doc);
  return { error: error ?? 'El Catastro no ha devuelto datos de este inmueble.' };
}

/** Datos de un edificio del WFS INSPIRE. */
export interface CatastroBuilding {
  use: string;
  condition: string;
  year: number | null;
  floorsAbove: number | null;
  floorsBelow: number | null;
  dwellings: number | null;
  units: number | null;
  /** Superficie construida oficial en m². */
  area: number | null;
}

const USE: Record<string, string> = {
  '1_residential': 'Residencial',
  '2_agriculture': 'Agrario',
  '3_industrial': 'Industrial',
  '4_1_office': 'Oficinas',
  '4_2_retail': 'Comercial',
  '4_3_publicServices': 'Servicios públicos',
};
const CONDITION: Record<string, string> = { functional: 'En uso', declined: 'En mal estado', ruin: 'En ruina', underConstruction: 'En construcción', projected: 'Proyectado' };

const lastSegment = (s: string) => s.replace(/^.*[/#]/, '');

/** Respuesta del WFS de edificios (GML INSPIRE). */
export function parseBuildings(xml: string): CatastroBuilding[] {
  const doc = parseXml(xml);
  return all(doc, 'Building').map((b) => {
    const use = lastSegment(first(b, 'currentUse')?.getAttribute('xlink:href') ?? text(b, 'currentUse'));
    const cond = lastSegment(first(b, 'conditionOfConstruction')?.getAttribute('xlink:href') ?? text(b, 'conditionOfConstruction'));
    const date = text(b, 'beginning') || text(b, 'dateOfConstruction');
    const year = Number(/(\d{4})/.exec(date)?.[1]);
    const area = all(b, 'officialArea').map((a) => num(text(a, 'value'))).find((v) => v !== null) ?? null;
    return {
      use: USE[use] ?? use,
      condition: CONDITION[cond] ?? cond,
      year: Number.isFinite(year) && year > 1000 ? year : null,
      floorsAbove: num(text(b, 'numberOfFloorsAboveGround')),
      floorsBelow: num(text(b, 'numberOfFloorsBelowGround')),
      dwellings: num(text(b, 'numberOfDwellings')),
      units: num(text(b, 'numberOfBuildingUnits')),
      area,
    };
  });
}

/**
 * Coordenadas de un `gml:posList` en WGS84. El Catastro, con EPSG::4326, da latitud y longitud
 * (orden del EPSG); por si acaso se detecta el orden: en España la latitud está entre 27 y 44.
 */
function ring(posList: string): Position[] {
  const v = posList.trim().split(/\s+/).map(Number);
  const pts: Position[] = [];
  for (let i = 0; i + 1 < v.length; i += 2) pts.push([v[i]!, v[i + 1]!]);
  const latFirst = pts.every(([a, b]) => Math.abs(a!) > Math.abs(b!) || (a! >= 26 && a! <= 45 && (b! < 26 || b! > 45)));
  return latFirst ? pts.map(([a, b]) => [b!, a!]) : pts;
}

/** Respuesta del WFS de parcelas (GML INSPIRE): la parcela como entidad GeoJSON, o `null`. */
export function parseParcel(xml: string): Feature<Polygon | MultiPolygon> | null {
  const doc = parseXml(xml);
  const parcel = first(doc, 'CadastralParcel');
  if (!parcel) return null;
  const polygons: Position[][][] = [];
  for (const surface of [...all(parcel, 'PolygonPatch'), ...all(parcel, 'Polygon')]) {
    const ext = first(surface, 'exterior');
    if (!ext) continue;
    const rings = [ext, ...all(surface, 'interior')].map((r) => ring(text(r, 'posList'))).filter((r) => r.length >= 4);
    if (rings.length) polygons.push(rings);
  }
  if (!polygons.length) return null;
  const rc = text(parcel, 'nationalCadastralReference') || text(parcel, 'localId');
  return {
    type: 'Feature',
    geometry: polygons.length === 1 ? { type: 'Polygon', coordinates: polygons[0]! } : { type: 'MultiPolygon', coordinates: polygons },
    properties: { refcat: parcelRc(rc), superficie: num(text(parcel, 'areaValue')), etiqueta: text(parcel, 'label') || null },
  };
}

// --- Resultado para el panel de información --------------------------------------------------------

/** Lo que se sabe del Catastro en el punto consultado (para el panel de información). */
export interface CatastroInfo {
  /** Parcelas en el punto (o cercanas, con su distancia). */
  candidates: CatastroCandidate[];
  /** Parcela elegida (la primera, o la que elija el usuario). */
  rc: string | null;
  /** Datos del inmueble (si la parcela tiene uno, o el elegido de la lista). */
  property?: CatastroProperty;
  /** Inmuebles de la parcela, si tiene varios. */
  list?: Array<{ rc: string; address: string }>;
  buildings?: CatastroBuilding[];
  /** Enlaces y foto, a partir de la referencia. */
  links?: { ficha: string; map: string; photo: string };
  /** Errores de cada consulta (el resto se muestra igualmente). */
  errors: string[];
}
