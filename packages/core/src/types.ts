import type { ThematicStyle } from './map/thematic.js';
import type { LabelStyle } from './map/labels.js';
import type { Geometry, Position } from 'geojson';

export type { Geometry, Position };

/** Estado de una entidad respecto al fichero original. */
export type FeatureStatus = 'original' | 'new' | 'modified' | 'deleted';

/** Tipo de geometría dominante de una capa. */
export type GeometryKind = 'Point' | 'LineString' | 'Polygon' | 'Mixed';

/** Formatos de origen soportados. `gdal` agrupa los formatos leídos con GDAL-WASM. */
/** Formatos de origen. `ogcapi`: colección de un servicio OGC API Features. */
export type SourceFormat = 'geojson' | 'shapefile' | 'kml' | 'gpx' | 'gpkg' | 'flatgeobuf' | 'gdal' | 'memory' | 'ogcapi';

/** Formatos de exportación. */
export type ExportFormat = Exclude<SourceFormat, 'memory' | 'ogcapi'>;

export type FieldType = 'string' | 'number' | 'integer' | 'boolean' | 'date';

export interface FieldDef {
  name: string;
  type: FieldType;
}

/**
 * Entidad tal y como la guarda el editor. Las coordenadas están siempre en WGS84 (lon, lat[, z]);
 * el CRS original se conserva en la capa y se usa al exportar.
 */
export interface EditorFeature {
  /** Identificador interno estable. */
  id: string;
  geometry: Geometry | null;
  properties: Record<string, unknown>;
  status: FeatureStatus;
  /** Identificador en el fichero de origen (fid de GeoPackage, id de GeoJSON…), si existía. */
  sourceId?: string | number;
  /** Versión de la entidad en el servidor (p. ej. xmin de PostGIS), para detectar cambios ajenos al guardar. */
  sourceVersion?: string;
}

/** Metadatos del fichero de origen, necesarios para devolver la capa en el mismo formato y CRS. */
export interface LayerSource {
  format: SourceFormat;
  fileName?: string;
  /** Código del CRS original, p. ej. `EPSG:25830`. */
  crs: string;
  /** WKT original (p. ej. del `.prj`), si se conocía. */
  crsWkt?: string;
  /** Verdadero si el CRS se ha deducido por heurística y no venía declarado. */
  crsGuessed?: boolean;
  /** Las geometrías tienen coordenada Z. */
  hasZ: boolean;
  /** Codificación de texto original (Shapefile). */
  encoding?: string;
  /** Opciones propias del formato (nombre de tabla GPKG, driver GDAL…). */
  formatOptions?: Record<string, unknown>;
}

/** Trazo de líneas y contornos. */
export type LineDash = 'solid' | 'dashed' | 'dotted' | 'dashdot';

export interface LayerStyle {
  /** Color de las líneas y del relleno de polígonos y puntos. */
  color: string;
  /** Opacidad del relleno de polígonos (0-1). */
  fillOpacity: number;
  /** Grosor de las líneas y del contorno de los polígonos (px; 0 = sin contorno). */
  lineWidth: number;
  /** Trazo de las líneas y del contorno de los polígonos. */
  lineDash: LineDash;
  /** Opacidad de las líneas, contornos y puntos (0-1). */
  opacity: number;
  /** Color del contorno de los polígonos; sin definir, el mismo que `color`. */
  strokeColor?: string;
  /** Radio de los puntos (px). */
  pointRadius: number;
  /** Color del borde de los puntos. */
  pointStrokeColor: string;
  /** Grosor del borde de los puntos (px; 0 = sin borde). */
  pointStrokeWidth: number;
  /** Color según el valor de un campo (en lugar de `color`). */
  thematic?: ThematicStyle;
  /** Etiquetas: texto compuesto con los valores de los campos. */
  label?: LabelStyle;
  /** Escala más alejada a la que se ve la capa (denominador: 50000 = 1:50 000; sin definir, sin límite). */
  minScale?: number;
  /** Escala más cercana a la que se ve la capa (denominador: 500 = 1:500; sin definir, sin límite). */
  maxScale?: number;
}

export interface LayerInfo {
  id: string;
  name: string;
  geometryKind: GeometryKind;
  source: LayerSource;
  fields: FieldDef[];
  style: LayerStyle;
  visible: boolean;
  editable: boolean;
  /** Z que se asigna a los vértices nuevos sin Z en capas 3D. */
  defaultZ: number;
  /** Grupo al que pertenece (id de `LayerGroup`). Las capas de un grupo van siempre seguidas. */
  group?: string;
}

/** Grupo de capas del panel: solo organiza y muestra u oculta a la vez; no afecta a los datos. */
export interface LayerGroup {
  id: string;
  name: string;
  /** Plegado en el panel de capas. */
  collapsed: boolean;
}

export interface FeatureRef {
  layerId: string;
  featureId: string;
}

/** Resumen de cambios de una capa. */
export interface ChangeSummary {
  new: number;
  modified: number;
  deleted: number;
}

export interface ScreenPoint {
  x: number;
  y: number;
}

/** Conversión entre coordenadas geográficas y píxeles de pantalla. */
export interface Projector {
  project(coord: Position): ScreenPoint;
  unproject(point: ScreenPoint): Position;
}
