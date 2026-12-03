import type { WmsVersion } from './capabilities.js';

/** Capa WMS añadida al mapa (imágenes por encima del mapa base y por debajo de las capas vectoriales). */
export interface RasterLayerInfo {
  id: string;
  kind: 'wms';
  title: string;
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
  opacity: number;
  visible: boolean;
  /** Pedir las imágenes a través del proxy (el servicio no permite CORS). */
  useProxy: boolean;
  bbox?: [number, number, number, number];
  legendUrl?: string;
  /** Título del servicio. */
  serviceTitle?: string;
}

/** URL a través de un proxy: `?url=` con la URL de destino codificada (el proxy añade al destino el resto de parámetros). */
export function proxiedUrl(proxy: string, url: string): string {
  return `${proxy}${proxy.includes('?') ? '&' : '?'}url=${encodeURIComponent(url)}`;
}

/**
 * Plantilla de teselas para MapLibre: GetMap de 256 × 256 en Web Mercator, con `{bbox-epsg-3857}`.
 * Con proxy, la caja va fuera del parámetro `url` (codificada no la sustituiría MapLibre) y el proxy
 * la añade a la petición de destino.
 */
export function wmsTileUrl(r: Pick<RasterLayerInfo, 'url' | 'version' | 'layers' | 'styles' | 'format' | 'transparent' | 'crs' | 'useProxy'>, proxy?: string | null): string {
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
