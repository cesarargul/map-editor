import type { WmsVersion } from './capabilities.js';

/** Lo común a las capas de imagen (WMS y WMTS): por encima del mapa base y por debajo de las capas vectoriales. */
interface RasterLayerBase {
  id: string;
  title: string;
  opacity: number;
  visible: boolean;
  /** Pedir las imágenes a través del proxy (el servicio no permite CORS). */
  useProxy: boolean;
  bbox?: [number, number, number, number];
  legendUrl?: string;
  /** Título del servicio. */
  serviceTitle?: string;
  /**
   * Consulta de información (GetFeatureInfo): URL base en los WMS, plantilla con `{z}`, `{x}`, `{y}`,
   * `{i}` y `{j}` en los WMTS. Sin ella, la capa no se puede consultar.
   */
  infoUrl?: string;
  /** Formato de la respuesta de GetFeatureInfo. */
  infoFormat?: string;
  /** Todos los formatos de GetFeatureInfo del servicio, por si rechaza el elegido. */
  infoFormats?: string[];
}

/** Capa WMS: imágenes GetMap por tesela. */
export interface WmsRasterInfo extends RasterLayerBase {
  kind: 'wms';
  /** URL base de GetMap. */
  url: string;
  version: WmsVersion;
  /** Capas WMS (parámetro LAYERS) y estilos (STYLES). */
  layers: string[];
  styles: string[];
  format: string;
  transparent: boolean;
  /** Código de Web Mercator que admite el servicio (EPSG:3857 o equivalente). */
  crs: string;
}

/** Capa WMTS: teselas ya generadas en la rejilla de Web Mercator. */
export interface WmtsRasterInfo extends RasterLayerBase {
  kind: 'wmts';
  /** Plantilla de teselas con `{z}`, `{x}` e `{y}` (REST del servicio o GetTile en KVP). */
  template: string;
  /** Identificador de la capa en el servicio y formato de imagen. */
  layer: string;
  format: string;
  tileSize: number;
  minzoom: number;
  maxzoom: number;
}

export type RasterLayerInfo = WmsRasterInfo | WmtsRasterInfo;

/** URL a través de un proxy: `?url=` con la URL de destino codificada (el proxy añade al destino el resto de parámetros). */
export function proxiedUrl(proxy: string, url: string): string {
  return `${proxy}${proxy.includes('?') ? '&' : '?'}url=${encodeURIComponent(url)}`;
}

/**
 * Plantilla de teselas para MapLibre: GetMap de 256 × 256 en Web Mercator, con `{bbox-epsg-3857}`.
 * Con proxy, la caja va fuera del parámetro `url` (codificada no la sustituiría MapLibre) y el proxy
 * la añade a la petición de destino.
 */
export function wmsTileUrl(r: Pick<WmsRasterInfo, 'url' | 'version' | 'layers' | 'styles' | 'format' | 'transparent' | 'crs' | 'useProxy'>, proxy?: string | null): string {
  const u = new URL(r.url);
  for (const k of [...u.searchParams.keys()]) {
    if (['service', 'request', 'version', 'layers', 'styles', 'format', 'transparent', 'crs', 'srs', 'bbox', 'width', 'height'].includes(k.toLowerCase())) u.searchParams.delete(k);
  }
  const p = u.searchParams;
  p.set('SERVICE', 'WMS');
  p.set('REQUEST', 'GetMap');
  p.set('VERSION', r.version);
  p.set('LAYERS', r.layers.join(','));
  p.set('STYLES', r.styles.join(','));
  p.set('FORMAT', r.format);
  p.set('TRANSPARENT', r.transparent ? 'TRUE' : 'FALSE');
  p.set(r.version === '1.3.0' ? 'CRS' : 'SRS', r.crs);
  p.set('WIDTH', '256');
  p.set('HEIGHT', '256');
  const base = u.toString();
  if (r.useProxy && proxy) return `${proxiedUrl(proxy, base)}&BBOX={bbox-epsg-3857}`;
  return `${base}&BBOX={bbox-epsg-3857}`;
}

/**
 * Plantilla de teselas WMTS, a través del proxy si hace falta. Los marcadores `{z}`, `{x}` e `{y}`
 * se dejan sin codificar dentro del parámetro `url`: MapLibre los sustituye por números.
 */
export function wmtsTileUrl(r: Pick<WmtsRasterInfo, 'template' | 'useProxy'>, proxy?: string | null): string {
  if (!r.useProxy || !proxy) return r.template;
  return proxiedUrl(proxy, r.template).replace(/%7B(z|x|y)%7D/g, '{$1}');
}

/** URL de las imágenes de una capa (WMS o WMTS) para MapLibre. */
export function rasterTileUrl(r: RasterLayerInfo, proxy?: string | null): string {
  return r.kind === 'wmts' ? wmtsTileUrl(r, proxy) : wmsTileUrl(r, proxy);
}
