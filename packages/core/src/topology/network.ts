import type { Geometry, Position } from 'geojson';
import { getVertices } from '../geom/coords.js';
import { featureKey, metreBox, metres, type TopologySource } from '../quality/topology.js';

export interface NetworkRef {
  layerId: string;
  featureId: string;
}

export interface NetworkOptions {
  /** Distancia (m) por debajo de la cual dos vértices son el mismo nodo. */
  tolerance: number;
  /** Diferencia de cota (m) por encima de la cual dos vértices coincidentes en planta no están conectados. */
  zTolerance: number;
  signal?: AbortSignal;
}

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const isPoint = (g: Geometry | null) => g?.type === 'Point' || g?.type === 'MultiPoint';

/**
 * Red conectada a las entidades de partida: las que comparten un vértice (en planta, dentro de la
 * tolerancia de nodo) con ellas, y así sucesivamente, en las capas que forman nodo entre sí (estén
 * visibles o no). Si los dos vértices tienen cota y difieren más que `zTolerance` no están
 * conectados (un paso a distinto nivel); con un punto o un vértice sin cota no se mira la cota.
 * Cede el hilo cada ~30 ms. Devuelve las entidades de la red (también las de partida).
 */
export async function traceNetwork(start: NetworkRef[], src: Pick<TopologySource, 'connectedLayers' | 'verticesIn'>, getGeometry: (ref: NetworkRef) => Geometry | null, opts: NetworkOptions): Promise<NetworkRef[]> {
  const seen = new Map<string, NetworkRef>();
  const queue: NetworkRef[] = [];
  for (const r of start) {
    const k = featureKey(r.layerId, r.featureId);
    if (seen.has(k) || !getGeometry(r)) continue;
    seen.set(k, r);
    queue.push(r);
  }
  const tol = opts.tolerance;
  let last = now();
  for (let qi = 0; qi < queue.length; qi++) {
    if (now() - last > 30) {
      await new Promise((r) => setTimeout(r, 0));
      last = now();
    }
    if (opts.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const ref = queue[qi]!;
    const g = getGeometry(ref);
    const layers = src.connectedLayers(ref.layerId);
    if (!g || !layers.length) continue;
    const fromPoint = isPoint(g);
    for (const v of getVertices(g)) {
      const z: number | undefined = fromPoint ? undefined : (v.coord[2] as number | undefined);
      for (const w of src.verticesIn(layers, metreBox(v.coord as Position, tol))) {
        const k = featureKey(w.layerId, w.featureId);
        if (seen.has(k) || metres(w.coord, v.coord) > tol) continue;
        const wz = w.point ? undefined : w.coord[2];
        if (z !== undefined && wz !== undefined && Math.abs(z - wz) > opts.zTolerance) continue;
        const next = { layerId: w.layerId, featureId: w.featureId };
        seen.set(k, next);
        queue.push(next);
      }
    }
  }
  return [...seen.values()];
}
