import type { Polygon, Position } from 'geojson';
import { destination } from '../geom/geodesy.js';
import { haversine } from '../geom/vertex-info.js';

/** Posición del dispositivo (API de geolocalización del navegador). */
export interface GpsFix {
  /** Longitud y latitud WGS84. */
  lngLat: [number, number];
  /** Radio de precisión horizontal en metros (95 % según el navegador). */
  accuracy: number;
  /** Altitud en metros tal como la da el dispositivo (normalmente elipsoidal), o `null`. */
  altitude: number | null;
  /** Precisión de la altitud en metros, o `null`. */
  altitudeAccuracy: number | null;
  /** Rumbo del movimiento (grados desde el norte) o `null` si está parado o no se sabe. */
  heading: number | null;
  /** Velocidad en m/s o `null`. */
  speed: number | null;
  /** Hora de la lectura (ms desde 1970). */
  timestamp: number;
}

export type GpsStatus = 'off' | 'searching' | 'active' | 'error';

export interface GpsSettings {
  /** Mantener el mapa centrado en la posición (se desactiva al mover el mapa a mano). */
  follow: boolean;
  /** Precisión máxima aceptada (m): al grabar se descartan las lecturas peores; al capturar se avisa. */
  maxAccuracy: number;
  /** Lecturas que se promedian al capturar un punto o un vértice (1: sin promedio). */
  average: number;
  /** Distancia mínima (m) entre vértices al grabar un recorrido. */
  minDistance: number;
  /** Usar la altitud del GPS como Z (si no, la Z se completa como al dibujar). */
  useAltitude: boolean;
  /** Abrir el formulario de atributos al crear una entidad con el GPS. */
  askAttributes: boolean;
}

export const DEFAULT_GPS_SETTINGS: GpsSettings = { follow: true, maxAccuracy: 10, average: 1, minDistance: 5, useAltitude: false, askAttributes: true };

export function normalizeGpsSettings(s: Partial<GpsSettings>, base: GpsSettings = DEFAULT_GPS_SETTINGS): GpsSettings {
  const num = (v: unknown, def: number, min: number, max: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : def);
  return {
    follow: typeof s.follow === 'boolean' ? s.follow : base.follow,
    maxAccuracy: num(s.maxAccuracy, base.maxAccuracy, 1, 1000),
    average: Math.round(num(s.average, base.average, 1, 100)),
    minDistance: num(s.minDistance, base.minDistance, 0.1, 1000),
    useAltitude: typeof s.useAltitude === 'boolean' ? s.useAltitude : base.useAltitude,
    askAttributes: typeof s.askAttributes === 'boolean' ? s.askAttributes : base.askAttributes,
  };
}

/** Estado del GPS que la interfaz necesita para pintarse. */
export interface GpsState {
  status: GpsStatus;
  fix: GpsFix | null;
  /** Motivo del error (permiso denegado, sin señal…) o `null`. */
  error: string | null;
  /** Grabando un recorrido (añade vértices al moverse). */
  recording: boolean;
  /** Captura con promedio en curso: lecturas tomadas y total. */
  averaging: { done: number; total: number } | null;
  settings: GpsSettings;
}

/** Lectura del navegador (`GeolocationPosition`) a `GpsFix`. */
export function toGpsFix(p: { coords: { longitude: number; latitude: number; accuracy: number; altitude?: number | null; altitudeAccuracy?: number | null; heading?: number | null; speed?: number | null }; timestamp: number }): GpsFix {
  const c = p.coords;
  const finite = (v: number | null | undefined) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  return {
    lngLat: [c.longitude, c.latitude],
    accuracy: c.accuracy,
    altitude: finite(c.altitude),
    altitudeAccuracy: finite(c.altitudeAccuracy),
    heading: finite(c.heading),
    speed: finite(c.speed),
    timestamp: p.timestamp,
  };
}

/**
 * Promedio de varias lecturas, ponderado por la precisión (las mejores pesan más). La precisión
 * del resultado es la media de las precisiones: los errores del GPS no son independientes entre
 * lecturas seguidas y no conviene prometer más de lo que hay.
 */
export function averageFixes(fixes: readonly GpsFix[]): GpsFix | null {
  if (!fixes.length) return null;
  if (fixes.length === 1) return fixes[0]!;
  let w = 0;
  let x = 0;
  let y = 0;
  let zw = 0;
  let z = 0;
  for (const f of fixes) {
    const k = 1 / Math.max(f.accuracy, 0.1) ** 2;
    w += k;
    x += f.lngLat[0] * k;
    y += f.lngLat[1] * k;
    if (f.altitude !== null) {
      const kz = 1 / Math.max(f.altitudeAccuracy ?? f.accuracy, 0.1) ** 2;
      zw += kz;
      z += f.altitude * kz;
    }
  }
  const last = fixes[fixes.length - 1]!;
  const withZ = fixes.filter((f) => f.altitudeAccuracy !== null);
  return {
    lngLat: [x / w, y / w],
    accuracy: fixes.reduce((s, f) => s + f.accuracy, 0) / fixes.length,
    altitude: zw ? z / zw : null,
    altitudeAccuracy: withZ.length ? withZ.reduce((s, f) => s + f.altitudeAccuracy!, 0) / withZ.length : null,
    heading: last.heading,
    speed: last.speed,
    timestamp: last.timestamp,
  };
}

/** Al grabar un recorrido: si una lectura nueva debe añadirse como vértice tras `last`. */
export function shouldRecord(last: Position | null, fix: GpsFix, settings: Pick<GpsSettings, 'maxAccuracy' | 'minDistance'>): boolean {
  if (fix.accuracy > settings.maxAccuracy) return false;
  if (!last) return true;
  return haversine(last, fix.lngLat) >= settings.minDistance;
}

/** Coordenada de una lectura para una geometría (con la altitud como Z si se pide y la hay). */
export function fixPosition(fix: GpsFix, useAltitude: boolean): Position {
  return useAltitude && fix.altitude !== null ? [fix.lngLat[0], fix.lngLat[1], Math.round(fix.altitude * 1000) / 1000] : [fix.lngLat[0], fix.lngLat[1]];
}

/** Círculo de precisión alrededor de una lectura. */
export function accuracyCircle(fix: GpsFix, steps = 64): Polygon {
  const ring: Position[] = [];
  for (let i = 0; i < steps; i++) ring.push(destination(fix.lngLat, fix.accuracy, (i * 360) / steps));
  ring.push(ring[0]!);
  return { type: 'Polygon', coordinates: [ring] };
}
