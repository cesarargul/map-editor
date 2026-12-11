import { describe, expect, it } from 'vitest';
import { hasNoTopology, layersConnect, normalizeTopologyConfig, setLayersConnect } from '../src/topology/config.js';
import { normalizeSnapConfig } from '../src/snapping/config.js';

describe('reglas de topología', () => {
  it('por defecto cada capa forma nodo solo consigo misma', () => {
    const cfg = normalizeTopologyConfig(undefined);
    expect(cfg.enabled).toBe(true);
    expect(layersConnect(cfg, 'a', 'a')).toBe(true);
    expect(layersConnect(cfg, 'a', 'b')).toBe(false);
  });

  it('la relación es simétrica y una lista vacía deja la capa sin topología', () => {
    let cfg = normalizeTopologyConfig({ rules: { lineas: ['self', 'apoyos'], curvas: [] } });
    expect(layersConnect(cfg, 'apoyos', 'lineas')).toBe(true);
    expect(layersConnect(cfg, 'curvas', 'curvas')).toBe(false);
    expect(hasNoTopology(cfg, 'curvas', ['lineas', 'apoyos', 'curvas'])).toBe(true);
    expect(hasNoTopology(cfg, 'apoyos', ['lineas', 'apoyos', 'curvas'])).toBe(false);

    cfg = setLayersConnect(cfg, 'apoyos', 'lineas', false);
    expect(layersConnect(cfg, 'lineas', 'apoyos')).toBe(false);
    expect(layersConnect(cfg, 'lineas', 'lineas')).toBe(true);
    cfg = setLayersConnect(cfg, 'curvas', 'lineas', true);
    expect(layersConnect(cfg, 'lineas', 'curvas')).toBe(true);
    expect(layersConnect(cfg, 'curvas', 'curvas')).toBe(false);
    cfg = setLayersConnect(cfg, 'lineas', 'lineas', false);
    expect(layersConnect(cfg, 'lineas', 'lineas')).toBe(false);
    expect(cfg.rules['lineas']).not.toContain('self');
  });

  it('viaja dentro de la configuración de snap y se normaliza', () => {
    const cfg = normalizeSnapConfig({ topology: { enabled: false, tolerance: -1, rules: { x: [] } } });
    expect(cfg.topology).toEqual({ enabled: false, tolerance: 0.001, rules: { x: [] } });
    expect(normalizeSnapConfig({}).topology.enabled).toBe(true);
  });
});
