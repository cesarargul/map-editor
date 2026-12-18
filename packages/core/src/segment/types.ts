import type { Polygon } from 'geojson';

/** Opciones del contorno recortado. */
export interface SegmentOptions {
  /** Escuadrar las esquinas (si la forma no lo admite se deja como sale). */
  square?: boolean;
  /** Tolerancia de la simplificación en metros (`null`: automática, algo más de un píxel). */
  tolerance?: number | null;
  /** Pegar los vértices a los existentes cercanos (por defecto sí). */
  snap?: boolean;
}

/** Contorno de un objeto recortado de la imagen. */
export interface SegmentResult {
  polygon: Polygon;
  /** Superficie aproximada en m². */
  area: number;
  /** El objeto llega al borde de la vista: puede seguir fuera. */
  touchesEdge: boolean;
  /** Se han escuadrado las esquinas. */
  squared: boolean;
  /** Vértices pegados a otros existentes. */
  snapped: number;
}
