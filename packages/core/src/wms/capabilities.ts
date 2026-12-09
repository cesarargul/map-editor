import { parseXml } from '../io/xml.js';
import { tr } from '../messages/index.js';

export type WmsVersion = '1.3.0' | '1.1.1';

export interface WmsStyle {
  name: string;
  title: string;
  legendUrl?: string;
}

/** Capa de un servicio WMS (con lo heredado de sus capas padre ya aplicado). */
export interface WmsLayer {
  /** Nombre para GetMap; `null` si es solo un grupo. */
  name: string | null;
  title: string;
  abstract: string;
  /** Sistemas de referencia admitidos (heredados incluidos). */
  crs: string[];
  /** Extensión geográfica [oeste, sur, este, norte] en grados. */
  bbox: [number, number, number, number] | null;
  queryable: boolean;
  styles: WmsStyle[];
  /** Escalas mínima y máxima de visualización (denominadores), si el servicio las indica. */
  minScale?: number;
  maxScale?: number;
  children: WmsLayer[];
}

export interface WmsCapabilities {
  version: WmsVersion;
  title: string;
  abstract: string;
  /** URL base de GetMap. */
  getMapUrl: string;
  formats: string[];
  /** URL base de GetFeatureInfo y formatos, si el servicio lo admite. */
  featureInfoUrl?: string;
  featureInfoFormats: string[];
  /** Capas de primer nivel (con sus hijas). */
  layers: WmsLayer[];
}

const children = (el: Element | null, name: string): Element[] =>
  el ? Array.from(el.childNodes).filter((n): n is Element => n.nodeType === 1 && (n as Element).localName === name) : [];
const child = (el: Element | null, name: string): Element | null => children(el, name)[0] ?? null;
const text = (el: Element | null, name: string) => child(el, name)?.textContent?.trim() ?? '';
const href = (el: Element | null) => el?.getAttribute('xlink:href') ?? el?.getAttributeNS('http://www.w3.org/1999/xlink', 'href') ?? el?.getAttribute('href') ?? '';
/** Primer descendiente con ese nombre local (los WMS 1.3.0 usan espacio de nombres por defecto). */
const find = (el: Element | Document | null, name: string): Element | null => {
  if (!el) return null;
  const all = (el as Element).getElementsByTagName('*');
  for (let i = 0; i < all.length; i++) if (all[i]!.localName === name) return all[i]!;
  return null;
};

function onlineResource(request: Element | null): string {
  // Request/GetMap/DCPType/HTTP/Get/OnlineResource
  for (const dcp of children(request, 'DCPType')) {
    const get = child(child(dcp, 'HTTP'), 'Get');
    const res = child(get, 'OnlineResource');
    if (res) return href(res);
  }
  return '';
}

function parseLayer(el: Element, inherited: { crs: string[]; bbox: WmsLayer['bbox']; styles: WmsStyle[] }, v130: boolean): WmsLayer {
  const own = [...children(el, 'CRS'), ...children(el, 'SRS')].flatMap((c) => (c.textContent ?? '').trim().split(/\s+/)).filter(Boolean);
  const crs = [...new Set([...inherited.crs, ...own.map((c) => c.toUpperCase())])];
  let bbox = inherited.bbox;
  const geo = child(el, 'EX_GeographicBoundingBox');
  const ll = child(el, 'LatLonBoundingBox');
  if (geo) bbox = [Number(text(geo, 'westBoundLongitude')), Number(text(geo, 'southBoundLatitude')), Number(text(geo, 'eastBoundLongitude')), Number(text(geo, 'northBoundLatitude'))];
  else if (ll) bbox = [Number(ll.getAttribute('minx')), Number(ll.getAttribute('miny')), Number(ll.getAttribute('maxx')), Number(ll.getAttribute('maxy'))];
  if (bbox && bbox.some((n) => !Number.isFinite(n))) bbox = inherited.bbox;
  const ownStyles: WmsStyle[] = children(el, 'Style').map((s) => {
    const legend = href(child(child(s, 'LegendURL'), 'OnlineResource'));
    return { name: text(s, 'Name'), title: text(s, 'Title') || text(s, 'Name'), ...(legend ? { legendUrl: legend } : {}) };
  });
  const styles = [...inherited.styles.filter((s) => !ownStyles.some((o) => o.name === s.name)), ...ownStyles];
  const num = (v: string) => (v && Number.isFinite(Number(v)) ? Number(v) : undefined);
  const minScale = num(v130 ? text(el, 'MinScaleDenominator') : (child(el, 'ScaleHint')?.getAttribute('min') ?? ''));
  const maxScale = num(v130 ? text(el, 'MaxScaleDenominator') : (child(el, 'ScaleHint')?.getAttribute('max') ?? ''));
  const name = text(el, 'Name') || null;
  return {
    name,
    title: text(el, 'Title') || name || tr('core.untitled'),
    abstract: text(el, 'Abstract'),
    crs,
    bbox,
    queryable: el.getAttribute('queryable') === '1' || el.getAttribute('queryable') === 'true',
    styles,
    ...(minScale !== undefined && v130 ? { minScale } : {}),
    ...(maxScale !== undefined && v130 ? { maxScale } : {}),
    children: children(el, 'Layer').map((c) => parseLayer(c, { crs, bbox, styles }, v130)),
  };
}

/** Lee la respuesta de GetCapabilities de un WMS 1.1.1 o 1.3.0. */
export function parseWmsCapabilities(xml: string): WmsCapabilities {
  const doc = parseXml(xml);
  const root = doc.documentElement;
  if (!root || root.localName === 'parsererror' || find(doc, 'parsererror')) throw new Error(tr('core.service.badXml'));
  if (root.localName === 'ServiceExceptionReport' || root.localName === 'ExceptionReport') {
    throw new Error(`El servicio ha devuelto un error: ${(root.textContent ?? '').trim().slice(0, 200)}`);
  }
  if (root.localName !== 'WMS_Capabilities' && root.localName !== 'WMT_MS_Capabilities') throw new Error(tr('core.wms.notCapabilities'));
  const version: WmsVersion = (root.getAttribute('version') ?? '').startsWith('1.1') ? '1.1.1' : '1.3.0';
  const service = child(root, 'Service');
  const capability = child(root, 'Capability');
  const request = child(capability, 'Request');
  const getMap = child(request, 'GetMap');
  const getFeatureInfo = child(request, 'GetFeatureInfo');
  const layers = children(capability, 'Layer').map((l) => parseLayer(l, { crs: [], bbox: null, styles: [] }, version === '1.3.0'));
  const featureInfoUrl = onlineResource(getFeatureInfo);
  return {
    version,
    title: text(service, 'Title') || 'Servicio WMS',
    abstract: text(service, 'Abstract'),
    getMapUrl: onlineResource(getMap),
    formats: children(getMap, 'Format').map((f) => (f.textContent ?? '').trim()),
    ...(featureInfoUrl ? { featureInfoUrl } : {}),
    featureInfoFormats: children(getFeatureInfo, 'Format').map((f) => (f.textContent ?? '').trim()),
    layers,
  };
}

/** Todas las capas en orden de árbol, con su profundidad. */
export function flattenWmsLayers(layers: WmsLayer[], depth = 0): Array<{ layer: WmsLayer; depth: number }> {
  return layers.flatMap((l) => [{ layer: l, depth }, ...flattenWmsLayers(l.children, depth + 1)]);
}

const MERCATOR = ['EPSG:3857', 'EPSG:900913', 'EPSG:102100', 'EPSG:102113', 'EPSG:3785'];

/** Código de Web Mercator que admite la capa (o `null`): MapLibre pide las imágenes en Web Mercator. */
export function webMercatorCode(layer: WmsLayer): string | null {
  return MERCATOR.find((c) => layer.crs.includes(c)) ?? null;
}

/** URL de GetCapabilities a partir de la URL que escribe el usuario (con o sin parámetros). */
export function capabilitiesUrl(url: string): string {
  const u = new URL(url.trim());
  const keep = [...u.searchParams.keys()].filter((k) => !['service', 'request', 'version'].includes(k.toLowerCase()));
  const out = new URL(u.origin + u.pathname);
  for (const k of keep) for (const v of u.searchParams.getAll(k)) out.searchParams.append(k, v);
  out.searchParams.set('SERVICE', 'WMS');
  out.searchParams.set('REQUEST', 'GetCapabilities');
  return out.toString();
}
