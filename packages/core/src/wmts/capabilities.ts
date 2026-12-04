import { parseXml } from '../io/xml.js';

/** Escala de la matriz 0 de GoogleMapsCompatible (tesela de 256 px a 0,28 mm/px). */
const GOOGLE_SCALE0 = 559082264.0287178;
/** Medio ancho del mundo en Web Mercator (m). */
const HALF_WORLD = 20037508.342789244;

export interface WmtsStyle {
  identifier: string;
  title: string;
  isDefault: boolean;
  legendUrl?: string;
}

export interface WmtsTileMatrix {
  identifier: string;
  scaleDenominator: number;
  topLeft: [number, number];
  tileWidth: number;
  tileHeight: number;
}

export interface WmtsTileMatrixSet {
  identifier: string;
  crs: string;
  matrices: WmtsTileMatrix[];
}

export interface WmtsLayer {
  identifier: string;
  title: string;
  abstract: string;
  /** Extensión [oeste, sur, este, norte] en grados. */
  bbox: [number, number, number, number] | null;
  formats: string[];
  styles: WmtsStyle[];
  /** Conjuntos de matrices que ofrece la capa. */
  tileMatrixSets: string[];
  /** Plantillas REST por formato. */
  resourceUrls: Array<{ format: string; template: string }>;
  /** Dimensiones (TIME, ELEVATION…) con su valor por defecto. */
  dimensions: Array<{ identifier: string; default: string }>;
  /** Formatos de GetFeatureInfo de la capa y plantillas REST de consulta. */
  infoFormats: string[];
  infoResourceUrls: Array<{ format: string; template: string }>;
}

export interface WmtsCapabilities {
  title: string;
  abstract: string;
  /** URL base de GetTile en KVP, si el servicio la ofrece. */
  getTileUrl?: string;
  /** URL base de GetFeatureInfo en KVP, si la hay. */
  featureInfoUrl?: string;
  layers: WmtsLayer[];
  tileMatrixSets: WmtsTileMatrixSet[];
}

/** Cómo pedir las teselas de una capa a MapLibre (rejilla Web Mercator estándar). */
export interface WmtsMercatorGrid {
  tileMatrixSet: string;
  /** Identificador de la matriz de cada nivel de zoom: prefijo + z (p. ej. `EPSG:900913:` + z). */
  matrixPrefix: string;
  minzoom: number;
  maxzoom: number;
  tileSize: number;
}

const elems = (el: Element | Document | null): Element[] => (el ? Array.from(el.childNodes).filter((n): n is Element => n.nodeType === 1) : []);
const children = (el: Element | Document | null, name: string): Element[] => elems(el).filter((e) => e.localName === name);
const child = (el: Element | Document | null, name: string): Element | null => children(el, name)[0] ?? null;
const text = (el: Element | null, name: string) => child(el, name)?.textContent?.trim() ?? '';
const href = (el: Element | null) => el?.getAttribute('xlink:href') ?? el?.getAttributeNS('http://www.w3.org/1999/xlink', 'href') ?? el?.getAttribute('href') ?? '';
const nums = (s: string) => s.trim().split(/\s+/).map(Number);

/** URL de una operación en KVP (OperationsMetadata/Operation/DCP/HTTP/Get). */
function operationUrl(root: Element, name: string): string {
  const op = children(child(root, 'OperationsMetadata'), 'Operation').find((o) => o.getAttribute('name') === name);
  for (const dcp of children(op ?? null, 'DCP')) {
    for (const get of children(child(dcp, 'HTTP'), 'Get')) {
      const enc = get.getElementsByTagName('*');
      const values = Array.from(enc).filter((e) => e.localName === 'Value').map((v) => v.textContent?.trim().toUpperCase());
      if (!values.length || values.includes('KVP')) return href(get);
    }
  }
  return '';
}

/** Código EPSG de un CRS en forma de URN o URL (`urn:ogc:def:crs:EPSG::3857` → `EPSG:3857`). */
export function crsCode(crs: string): string {
  const m = /EPSG(?::+|\/0\/|\/)(\d+)$/i.exec(crs.trim());
  return m ? `EPSG:${m[1]}` : crs.trim();
}

/** Lee la respuesta de GetCapabilities de un WMTS 1.0.0. */
export function parseWmtsCapabilities(xml: string): WmtsCapabilities {
  const doc = parseXml(xml);
  const root = doc.documentElement;
  if (!root || root.localName === 'parsererror' || doc.getElementsByTagName('parsererror').length) throw new Error('La respuesta no es un XML válido.');
  if (root.localName === 'ExceptionReport' || root.localName === 'ServiceExceptionReport') throw new Error(`El servicio ha devuelto un error: ${(root.textContent ?? '').trim().slice(0, 200)}`);
  if (root.localName === 'WMS_Capabilities' || root.localName === 'WMT_MS_Capabilities') throw new Error('Es un servicio WMS, no WMTS: añádelo con el botón «Añadir servicio WMS».');
  if (root.localName !== 'Capabilities' || !child(root, 'Contents')) throw new Error('La respuesta no es un GetCapabilities de WMTS.');
  const contents = child(root, 'Contents');
  const service = child(root, 'ServiceIdentification');
  const layers: WmtsLayer[] = children(contents, 'Layer').map((l) => {
    const wgs = child(l, 'WGS84BoundingBox');
    let bbox: WmtsLayer['bbox'] = null;
    if (wgs) {
      const [w, s] = nums(text(wgs, 'LowerCorner'));
      const [e, n] = nums(text(wgs, 'UpperCorner'));
      if ([w, s, e, n].every((v) => Number.isFinite(v))) bbox = [w!, s!, e!, n!];
    }
    return {
      identifier: text(l, 'Identifier'),
      title: text(l, 'Title') || text(l, 'Identifier'),
      abstract: text(l, 'Abstract'),
      bbox,
      formats: children(l, 'Format').map((f) => f.textContent?.trim() ?? ''),
      styles: children(l, 'Style').map((s) => {
        const legend = href(child(s, 'LegendURL'));
        return { identifier: text(s, 'Identifier'), title: text(s, 'Title') || text(s, 'Identifier'), isDefault: s.getAttribute('isDefault') === 'true', ...(legend ? { legendUrl: legend } : {}) };
      }),
      tileMatrixSets: children(l, 'TileMatrixSetLink').map((t) => text(t, 'TileMatrixSet')),
      resourceUrls: children(l, 'ResourceURL')
        .filter((r) => (r.getAttribute('resourceType') ?? 'tile') === 'tile')
        .map((r) => ({ format: r.getAttribute('format') ?? '', template: r.getAttribute('template') ?? '' })),
      infoFormats: children(l, 'InfoFormat').map((f) => f.textContent?.trim() ?? ''),
      infoResourceUrls: children(l, 'ResourceURL')
        .filter((r) => r.getAttribute('resourceType') === 'FeatureInfo')
        .map((r) => ({ format: r.getAttribute('format') ?? '', template: r.getAttribute('template') ?? '' })),
      dimensions: children(l, 'Dimension').map((d) => ({ identifier: text(d, 'Identifier'), default: text(d, 'Default') || (child(d, 'Value')?.textContent?.trim() ?? '') })),
    };
  });
  const tileMatrixSets: WmtsTileMatrixSet[] = children(contents, 'TileMatrixSet').map((s) => ({
    identifier: text(s, 'Identifier'),
    crs: crsCode(text(s, 'SupportedCRS')),
    matrices: children(s, 'TileMatrix').map((m) => {
      const [x, y] = nums(text(m, 'TopLeftCorner'));
      return { identifier: text(m, 'Identifier'), scaleDenominator: Number(text(m, 'ScaleDenominator')), topLeft: [x ?? NaN, y ?? NaN], tileWidth: Number(text(m, 'TileWidth')), tileHeight: Number(text(m, 'TileHeight')) };
    }),
  }));
  const getTileUrl = operationUrl(root, 'GetTile');
  const featureInfoUrl = operationUrl(root, 'GetFeatureInfo');
  return {
    title: text(service, 'Title') || 'Servicio WMTS',
    abstract: text(service, 'Abstract'),
    ...(getTileUrl ? { getTileUrl } : {}),
    ...(featureInfoUrl ? { featureInfoUrl } : {}),
    layers,
    tileMatrixSets,
  };
}

const MERCATOR = ['EPSG:3857', 'EPSG:900913', 'EPSG:102100', 'EPSG:102113', 'EPSG:3785'];

/**
 * Rejilla compatible con MapLibre (Web Mercator, origen arriba a la izquierda, escalas de
 * GoogleMapsCompatible y teselas cuadradas) de un conjunto de matrices, o `null`.
 */
export function mercatorGrid(set: WmtsTileMatrixSet): WmtsMercatorGrid | null {
  if (!MERCATOR.includes(set.crs) || !set.matrices.length) return null;
  const size = set.matrices[0]!.tileWidth;
  if (size !== 256 && size !== 512) return null;
  let prefix: string | null = null;
  const zooms: number[] = [];
  for (const m of set.matrices) {
    if (m.tileWidth !== size || m.tileHeight !== size) return null;
    // Escala → zoom de MapLibre (con teselas de 512 px, un nivel menos para el mismo detalle)
    const z = Math.log2(GOOGLE_SCALE0 / m.scaleDenominator) - (size === 512 ? 1 : 0);
    const zi = Math.round(z);
    if (Math.abs(z - zi) > 0.01 || zi < 0) return null;
    if (Math.abs(m.topLeft[0] + HALF_WORLD) > 1 || Math.abs(m.topLeft[1] - HALF_WORLD) > 1) return null;
    // El identificador debe terminar en el número de nivel (0, «EPSG:900913:5»…) para poder construirlo
    const idZ = /(\d+)$/.exec(m.identifier);
    if (!idZ || Number(idZ[1]) !== zi) return null;
    const p = m.identifier.slice(0, -idZ[1]!.length);
    if (prefix !== null && p !== prefix) return null;
    prefix = p;
    zooms.push(zi);
  }
  return { tileMatrixSet: set.identifier, matrixPrefix: prefix ?? '', minzoom: Math.min(...zooms), maxzoom: Math.max(...zooms), tileSize: size };
}

/** Primera rejilla compatible con MapLibre de las que ofrece la capa, o `null`. */
export function layerMercatorGrid(caps: WmtsCapabilities, layer: WmtsLayer): WmtsMercatorGrid | null {
  for (const id of layer.tileMatrixSets) {
    const set = caps.tileMatrixSets.find((s) => s.identifier === id);
    const g = set && mercatorGrid(set);
    if (g) return g;
  }
  return null;
}

/**
 * Plantilla de teselas `{z}/{x}/{y}` para MapLibre: la plantilla REST del servicio si la tiene
 * para ese formato; si no, GetTile en KVP.
 */
export function wmtsTemplate(caps: WmtsCapabilities, layer: WmtsLayer, grid: WmtsMercatorGrid, opts: { format: string; style?: string; fallbackUrl?: string }): string {
  const style = opts.style ?? layer.styles.find((s) => s.isDefault)?.identifier ?? layer.styles[0]?.identifier ?? 'default';
  const rest = layer.resourceUrls.find((r) => r.format === opts.format) ?? (caps.getTileUrl ? undefined : layer.resourceUrls[0]);
  if (rest) {
    let t = rest.template;
    const sub = (name: string, value: string) => (t = t.replace(new RegExp(`\\{${name}\\}`, 'gi'), value));
    sub('TileMatrixSet', grid.tileMatrixSet);
    sub('TileMatrix', `${grid.matrixPrefix}{z}`);
    sub('TileRow', '{y}');
    sub('TileCol', '{x}');
    sub('Style', style);
    for (const d of layer.dimensions) sub(d.identifier, d.default);
    return t;
  }
  const base = caps.getTileUrl || opts.fallbackUrl;
  if (!base) throw new Error('El servicio no indica cómo pedir las teselas.');
  const u = new URL(base);
  for (const k of [...u.searchParams.keys()]) if (['service', 'request', 'version', 'layer', 'style', 'format', 'tilematrixset', 'tilematrix', 'tilerow', 'tilecol'].includes(k.toLowerCase())) u.searchParams.delete(k);
  const p = u.searchParams;
  p.set('SERVICE', 'WMTS');
  p.set('REQUEST', 'GetTile');
  p.set('VERSION', '1.0.0');
  p.set('LAYER', layer.identifier);
  p.set('STYLE', style);
  p.set('FORMAT', opts.format);
  p.set('TILEMATRIXSET', grid.tileMatrixSet);
  for (const d of layer.dimensions) p.set(d.identifier, d.default);
  // Los marcadores van sin codificar para que MapLibre los sustituya
  return `${u.toString()}&TILEMATRIX=${encodeURIComponent(grid.matrixPrefix)}{z}&TILEROW={y}&TILECOL={x}`;
}

/** URL de GetCapabilities a partir de la que escribe el usuario (KVP, o el XML REST tal cual). */
export function wmtsCapabilitiesUrl(url: string): string {
  const u = new URL(url.trim());
  if (/\.xml$/i.test(u.pathname)) return u.toString();
  const out = new URL(u.origin + u.pathname);
  for (const [k, v] of u.searchParams) if (!['service', 'request', 'version'].includes(k.toLowerCase())) out.searchParams.append(k, v);
  out.searchParams.set('SERVICE', 'WMTS');
  out.searchParams.set('REQUEST', 'GetCapabilities');
  return out.toString();
}

/**
 * Plantilla de GetFeatureInfo de una capa WMTS con `{z}`, `{x}`, `{y}` (tesela) e `{i}`, `{j}`
 * (píxel dentro de la tesela), o `null` si el servicio no permite consultar la capa.
 */
export function wmtsInfoTemplate(caps: WmtsCapabilities, layer: WmtsLayer, grid: WmtsMercatorGrid, infoFormat: string, style?: string): string | null {
  const st = style ?? layer.styles.find((s) => s.isDefault)?.identifier ?? layer.styles[0]?.identifier ?? 'default';
  const rest = layer.infoResourceUrls.find((r) => r.format === infoFormat);
  if (rest) {
    let t = rest.template;
    const sub = (name: string, value: string) => (t = t.replace(new RegExp(`\\{${name}\\}`, 'gi'), value));
    sub('TileMatrixSet', grid.tileMatrixSet);
    sub('TileMatrix', `${grid.matrixPrefix}{z}`);
    sub('TileRow', '{y}');
    sub('TileCol', '{x}');
    sub('Style', st);
    sub('J', '{j}');
    sub('I', '{i}');
    for (const d of layer.dimensions) sub(d.identifier, d.default);
    return t;
  }
  if (!caps.featureInfoUrl || !layer.infoFormats.includes(infoFormat)) return null;
  const u = new URL(caps.featureInfoUrl);
  const p = u.searchParams;
  p.set('SERVICE', 'WMTS');
  p.set('REQUEST', 'GetFeatureInfo');
  p.set('VERSION', '1.0.0');
  p.set('LAYER', layer.identifier);
  p.set('STYLE', st);
  p.set('FORMAT', layer.formats[0] ?? 'image/png');
  p.set('INFOFORMAT', infoFormat);
  p.set('TILEMATRIXSET', grid.tileMatrixSet);
  for (const d of layer.dimensions) p.set(d.identifier, d.default);
  return `${u.toString()}&TILEMATRIX=${encodeURIComponent(grid.matrixPrefix)}{z}&TILEROW={y}&TILECOL={x}&I={i}&J={j}`;
}
