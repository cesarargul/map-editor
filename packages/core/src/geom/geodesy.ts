import type { Position } from 'geojson';

const R = 6371008.8;
const RAD = Math.PI / 180;

/** Rumbo (grados desde el norte, en sentido horario, 0–360) de `a` hacia `b`. */
export function azimuth(a: Position, b: Position): number {
  const φ1 = a[1]! * RAD;
  const φ2 = b[1]! * RAD;
  const Δλ = (b[0]! - a[0]!) * RAD;
  const y = Math.sin(Δλ) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
  return ((Math.atan2(y, x) / RAD) % 360 + 360) % 360;
}

/** Punto a `distance` metros de `from` con rumbo `azimuthDeg`, sobre la esfera (sin Z). */
export function destination(from: Position, distance: number, azimuthDeg: number): Position {
  const δ = distance / R;
  const θ = azimuthDeg * RAD;
  const φ1 = from[1]! * RAD;
  const λ1 = from[0]! * RAD;
  const φ2 = Math.asin(Math.sin(φ1) * Math.cos(δ) + Math.cos(φ1) * Math.sin(δ) * Math.cos(θ));
  const λ2 = λ1 + Math.atan2(Math.sin(θ) * Math.sin(δ) * Math.cos(φ1), Math.cos(δ) - Math.sin(φ1) * Math.sin(φ2));
  const out: Position = [((((λ2 / RAD) + 540) % 360) - 180), φ2 / RAD];
  return out;
}
