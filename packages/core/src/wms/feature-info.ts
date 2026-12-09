import type { Position } from 'geojson';
import type { WmsRasterInfo, WmtsRasterInfo } from './source.js';
import { tr } from '../messages/index.js';

/** Medio ancho del mundo en Web Mercator (m). */
const HALF_WORLD = 20037508.342789244;

/** Resultado de consultar una capa WMS o WMTS en un punto. */
export interface FeatureInfoResult {
  layerId: string;
  title: string;
  kind: 'wms' | 'wmts';
  /** Entidades con sus atributos (respuestas GeoJSON/JSON). */
  features?: Array<{ id?: string | number; properties: Record<string, unknown> }>;
  /** Respuesta HTML (se muestra aislada, sin scripts). */
  html?: string;
  /** Respuesta en texto (texto plano o GML/XML). */
  text?: string;
  /** No hay nada en ese punto. */
  empty: boolean;
  error?: string;
}

/** Formatos de respuesta, de más a menos útil: con datos estructurados primero. */
const PREFERRED = [/geo\+?json/i, /^application\/json/i, /json/i, /text\/html/i, /text\/plain/i, /gml|xml/i];

/** Formatos de GetFeatureInfo que ofrece el servicio, de más a menos útil (sin repetir). */
export function orderInfoFormats(formats: string[]): string[] {
  const clean = [...new Set(formats.map((f) => f.trim()).filter(Boolean))];
  const rank = (f: string) => {
    const i = PREFERRED.findIndex((re) => re.test(f));
    return i < 0 ? PREFERRED.length : i;
  };
  return clean.map((f, i) => ({ f, i })).sort((a, b) => rank(a.f) - rank(b.f) || a.i - b.i).map((x) => x.f);
}

/** Formato de GetFeatureInfo que se pedirá de los que ofrece el servicio, o `null`. */
export function chooseInfoFormat(formats: string[]): string | null {
  return orderInfoFormats(formats)[0] ?? null;
}

/** Formatos habituales que se prueban si el servicio rechaza los que anuncia. */
const FALLBACK_FORMATS = ['text/html', 'application/json', 'text/plain', 'application/vnd.ogc.gml', 'text/xml'];

/**
 * El servicio ha rechazado el formato pedido (INFO_FORMAT): ArcGIS responde «Parameter
 * 'InfoFormat' contains unacceptable value», GeoServer y MapServer con InvalidFormat.
 */
export function isInfoFormatError(body: string): boolean {
  const head = body.slice(0, 2000);
  return /exception/i.test(head) && /info_?format|InvalidFormat|unsupported.{0,40}format|format.{0,40}(not supported|unacceptable|invalid)/i.test(head);
}

/**
 * Otros formatos que probar después de `current`: primero los que anuncia el servicio y después los
 * habituales (hay servicios que anuncian formatos que no aceptan, y al revés).
 */
export function alternativeInfoFormats(current: string | undefined, known: string[] | undefined): string[] {
  return [...new Set([...orderInfoFormats(known ?? []), ...FALLBACK_FORMATS])].filter((f) => f !== current);
}

/** Coordenadas en Web Mercator (m). */
export function toMercator([lng, lat]: Position): [number, number] {
  const x = (lng! * HALF_WORLD) / 180;
  const clamped = Math.max(-85.0511287798, Math.min(85.0511287798, lat!));
  const y = (Math.log(Math.tan(((90 + clamped) * Math.PI) / 360)) * HALF_WORLD) / Math.PI;
  return [x, y];
}

/**
 * GetFeatureInfo de un WMS en un punto: una ventana de 101 × 101 px centrada en el punto, con la
 * resolución del mapa en ese zoom (así la tolerancia del servidor equivale a la de la pantalla).
 */
export function wmsFeatureInfoUrl(r: WmsRasterInfo, lngLat: Position, zoom: number, featureCount = 10): string | null {
  if (!r.infoUrl || !r.infoFormat) return null;
  const [x, y] = toMercator(lngLat);
  const size = 101;
  // Metros por píxel de pantalla en ese zoom (MapLibre usa teselas de 512 px)
  const res = (2 * HALF_WORLD) / (512 * 2 ** zoom);
  const half = (size / 2) * res;
  const u = new URL(r.infoUrl);
  for (const k of [...u.searchParams.keys()]) {
    if (['service', 'request', 'version', 'layers', 'query_layers', 'styles', 'format', 'info_format', 'crs', 'srs', 'bbox', 'width', 'height', 'i', 'j', 'x', 'y', 'feature_count', 'transparent'].includes(k.toLowerCase())) u.searchParams.delete(k);
  }
  const p = u.searchParams;
  const v13 = r.version === '1.3.0';
  p.set('SERVICE', 'WMS');
  p.set('REQUEST', 'GetFeatureInfo');
  p.set('VERSION', r.version);
  p.set('LAYERS', r.layers.join(','));
  p.set('QUERY_LAYERS', r.layers.join(','));
  p.set('STYLES', r.styles.join(','));
  p.set('FORMAT', r.format);
  p.set('INFO_FORMAT', r.infoFormat);
  p.set(v13 ? 'CRS' : 'SRS', r.crs);
  p.set('BBOX', [x - half, y - half, x + half, y + half].map((n) => n.toFixed(3)).join(','));
  p.set('WIDTH', String(size));
  p.set('HEIGHT', String(size));
  p.set(v13 ? 'I' : 'X', '50');
  p.set(v13 ? 'J' : 'Y', '50');
  p.set('FEATURE_COUNT', String(featureCount));
  return u.toString();
}

/** GetFeatureInfo de un WMTS: la tesela del nivel que se ve en ese zoom y el píxel dentro de ella. */
export function wmtsFeatureInfoUrl(r: WmtsRasterInfo, lngLat: Position, zoom: number): string | null {
  if (!r.infoUrl) return null;
  // Nivel de las teselas que pide MapLibre (con teselas de 256 px, uno más que el zoom)
  const z = Math.max(r.minzoom, Math.min(r.maxzoom, Math.round(zoom) + (r.tileSize === 256 ? 1 : 0)));
  const n = 2 ** z;
  const [x, y] = toMercator(lngLat);
  const fx = ((x + HALF_WORLD) / (2 * HALF_WORLD)) * n;
  const fy = ((HALF_WORLD - y) / (2 * HALF_WORLD)) * n;
  const col = Math.min(n - 1, Math.max(0, Math.floor(fx)));
  const row = Math.min(n - 1, Math.max(0, Math.floor(fy)));
  const i = Math.min(r.tileSize - 1, Math.floor((fx - col) * r.tileSize));
  const j = Math.min(r.tileSize - 1, Math.floor((fy - row) * r.tileSize));
  return r.infoUrl.replace(/\{z\}/g, String(z)).replace(/\{x\}/g, String(col)).replace(/\{y\}/g, String(row)).replace(/\{i\}/g, String(i)).replace(/\{j\}/g, String(j));
}

/** Texto visible de un HTML (para saber si la respuesta está vacía). */
function htmlText(html: string): string {
  return html
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Interpreta la respuesta de GetFeatureInfo según su tipo. */
export function parseFeatureInfo(body: string, contentType: string): Pick<FeatureInfoResult, 'features' | 'html' | 'text' | 'empty' | 'error'> {
  const type = contentType.toLowerCase();
  const trimmed = body.trim();
  if (!trimmed) return { empty: true };
  if (/ServiceExceptionReport|ExceptionReport/.test(trimmed.slice(0, 500)) && /xml/.test(type)) {
    return { empty: true, error: htmlText(trimmed).slice(0, 300) || tr('core.info.serviceError') };
  }
  if (/json/.test(type) || /^[[{]/.test(trimmed)) {
    try {
      type Item = { id?: string | number; properties?: Record<string, unknown> | null };
      const data = JSON.parse(trimmed) as Item & { features?: Item[]; type?: string };
      const list: Item[] = Array.isArray(data.features) ? data.features : data.type === 'Feature' ? [data] : [];
      const features = list.map((f) => ({ ...(f.id !== undefined ? { id: f.id } : {}), properties: f.properties ?? {} }));
      return { features, empty: !features.length };
    } catch {
      /* no es JSON: se muestra como texto */
    }
  }
  if (/html/.test(type) || /^<(!doctype|html|body|table|div)/i.test(trimmed)) {
    return { html: trimmed, empty: !htmlText(trimmed) };
  }
  // Texto plano o GML: vacío si no hay más que etiquetas y espacios (GML sin miembros)
  const visible = /xml|gml/.test(type) ? htmlText(trimmed) : trimmed;
  const noResults = /no (features|results|data)|no se han encontrado|sin resultados/i.test(visible) && visible.length < 120;
  return { text: trimmed, empty: !visible || noResults };
}
