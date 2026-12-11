/**
 * Reglas de topología: qué capas forman nodo entre sí. Dos vértices de capas que forman nodo y que
 * coinciden en planta (dentro de `tolerance`) son el mismo nodo: al editar uno se editan todos, y
 * cada uno conserva su propia cota.
 *
 * `rules[capa]` lista las capas con las que forma nodo (`'self'` = consigo misma). Una capa sin
 * entrada forma nodo solo consigo misma; con la lista vacía no tiene topología (curvas de nivel,
 * límites, capas de referencia). La relación es simétrica: basta con que una de las dos capas
 * nombre a la otra.
 */
export interface TopologyConfig {
  /** Edición topológica activada. */
  enabled: boolean;
  /** Distancia en planta (metros) por debajo de la cual dos vértices son el mismo nodo. */
  tolerance: number;
  rules: Record<string, string[]>;
}

export const DEFAULT_TOPOLOGY_CONFIG: TopologyConfig = {
  enabled: true,
  tolerance: 0.001,
  rules: {},
};

export function normalizeTopologyConfig(c: Partial<TopologyConfig> | undefined): TopologyConfig {
  const tol = c?.tolerance;
  return {
    enabled: c?.enabled ?? DEFAULT_TOPOLOGY_CONFIG.enabled,
    tolerance: typeof tol === 'number' && Number.isFinite(tol) && tol >= 0 ? tol : DEFAULT_TOPOLOGY_CONFIG.tolerance,
    rules: Object.fromEntries(Object.entries(c?.rules ?? {}).map(([k, v]) => [k, [...v]])),
  };
}

/** Capas con las que forma nodo una capa, tal y como están escritas (`'self'` incluido). */
export function topologyRule(cfg: TopologyConfig, layerId: string): string[] {
  return cfg.rules[layerId] ?? ['self'];
}

/** Si las capas `a` y `b` forman nodo entre sí (simétrico). */
export function layersConnect(cfg: TopologyConfig, a: string, b: string): boolean {
  const ra = topologyRule(cfg, a);
  if (a === b) return ra.includes('self') || ra.includes(a);
  return ra.includes(b) || topologyRule(cfg, b).includes(a);
}

/** Capa sin topología: no forma nodo con ninguna (ni consigo misma). */
export function hasNoTopology(cfg: TopologyConfig, layerId: string, allLayerIds: string[]): boolean {
  return !allLayerIds.some((other) => layersConnect(cfg, layerId, other));
}

/**
 * Cambia si `a` y `b` forman nodo, de forma simétrica: lo escribe o lo quita en las reglas de ambas
 * capas (manteniendo explícita la regla por defecto `'self'` de las que no tenían entrada).
 */
export function setLayersConnect(cfg: TopologyConfig, a: string, b: string, on: boolean): TopologyConfig {
  const rules = { ...cfg.rules };
  const edit = (layer: string, other: string) => {
    const self = layer === other;
    const list = new Set(topologyRule(cfg, layer));
    if (self) {
      list.delete(layer);
      if (on) list.add('self');
      else list.delete('self');
    } else if (on) list.add(other);
    else list.delete(other);
    rules[layer] = [...list];
  };
  edit(a, b);
  if (a !== b) edit(b, a);
  return { ...cfg, rules };
}
