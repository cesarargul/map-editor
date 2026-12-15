import type { WmsRasterInfo, WmtsRasterInfo } from './source.js';
import { webMercatorCode, type WmsCapabilities, type WmsLayer } from './capabilities.js';
import { chooseInfoFormat, orderInfoFormats } from './feature-info.js';
import { layerMercatorGrid, wmtsInfoTemplate, wmtsTemplate, type WmtsCapabilities, type WmtsLayer } from '../wmts/capabilities.js';

/** Capa WMS lista para `MapEditor.addWmsLayer`, o `null` si no se puede mostrar en Web Mercator. */
export function wmsLayerDef(caps: WmsCapabilities, layer: WmsLayer, opts: { url: string; format: string; useProxy: boolean }): Omit<WmsRasterInfo, 'id' | 'kind' | 'opacity' | 'visible'> | null {
  const crs = webMercatorCode(layer);
  if (!layer.name || !crs) return null;
  const legend = layer.styles[0]?.legendUrl;
  // Consulta de información (GetFeatureInfo) si la capa es consultable
  const infoFormat = layer.queryable && caps.featureInfoUrl ? chooseInfoFormat(caps.featureInfoFormats) : null;
  return {
    title: layer.title,
    url: caps.getMapUrl || opts.url.trim(),
    version: caps.version,
    layers: [layer.name],
    styles: [''],
    format: opts.format,
    transparent: !/jpe?g/i.test(opts.format),
    crs,
    useProxy: opts.useProxy,
    serviceTitle: caps.title,
    ...(layer.bbox ? { bbox: layer.bbox } : {}),
    ...(legend ? { legendUrl: legend } : {}),
    ...(infoFormat ? { infoUrl: caps.featureInfoUrl!, infoFormat, infoFormats: orderInfoFormats(caps.featureInfoFormats) } : {}),
  };
}

/** Formato de imagen preferido de un WMS: PNG (transparencia) o el primero. */
export const wmsDefaultFormat = (caps: WmsCapabilities): string => caps.formats.find((f) => f === 'image/png') ?? caps.formats.find((f) => /png/i.test(f)) ?? caps.formats[0] ?? 'image/png';

/** Capa WMTS lista para `MapEditor.addWmtsLayer`, o `null` si no tiene rejilla en Web Mercator. */
export function wmtsLayerDef(caps: WmtsCapabilities, layer: WmtsLayer, opts: { url: string; format?: string; useProxy: boolean }): Omit<WmtsRasterInfo, 'id' | 'kind' | 'opacity' | 'visible'> | null {
  const grid = layerMercatorGrid(caps, layer);
  if (!grid) return null;
  // Formato: el elegido si la capa lo tiene; si no, PNG (transparencia) o el primero
  const format = (opts.format && layer.formats.includes(opts.format) ? opts.format : null) ?? layer.formats.find((f) => /png/i.test(f)) ?? layer.formats[0] ?? 'image/png';
  const style = layer.styles.find((s) => s.isDefault) ?? layer.styles[0];
  // Consulta de información (GetFeatureInfo), si el servicio la ofrece para la capa
  const infoFormat = chooseInfoFormat([...layer.infoFormats, ...layer.infoResourceUrls.map((r) => r.format)]);
  const infoUrl = infoFormat ? wmtsInfoTemplate(caps, layer, grid, infoFormat, style?.identifier) : null;
  return {
    title: layer.title,
    template: wmtsTemplate(caps, layer, grid, { format, fallbackUrl: opts.url.trim() }),
    layer: layer.identifier,
    format,
    tileSize: grid.tileSize,
    minzoom: grid.minzoom,
    maxzoom: grid.maxzoom,
    useProxy: opts.useProxy,
    serviceTitle: caps.title,
    ...(layer.bbox ? { bbox: layer.bbox } : {}),
    ...(style?.legendUrl ? { legendUrl: style.legendUrl } : {}),
    ...(infoUrl && infoFormat ? { infoUrl, infoFormat } : {}),
  };
}
