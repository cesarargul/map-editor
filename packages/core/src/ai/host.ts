import type { ServiceCatalog } from '../catalog.js';
import type { MapEditor } from '../editor.js';
import type { AssistantHost } from './tools.js';

/**
 * Las operaciones del editor que usan las herramientas del asistente. `catalog` carga el catálogo
 * de servicios WMS/WMTS (lo da la interfaz, que conoce su URL); sin él no se puede buscar en él.
 */
export function assistantHost(ed: MapEditor, opts: { catalog?: () => Promise<ServiceCatalog> } = {}): AssistantHost {
  return {
    editor: ed,
    ...(opts.catalog ? { catalog: opts.catalog } : {}),
    store: ed.store,
    getLayers: () => ed.getLayers(),
    getLayer: (id) => ed.getLayer(id),
    getActiveLayerId: () => ed.getActiveLayerId(),
    setActiveLayer: (id) => ed.setActiveLayer(id),
    getSelection: () => ed.getSelection(),
    setSelection: (refs) => ed.setSelection(refs),
    createLayer: (name, kind, opts) => ed.createLayer(name, kind, opts),
    removeLayer: (id) => ed.removeLayer(id),
    setLayerVisible: (id, v) => ed.setLayerVisible(id, v),
    getLayerGroups: () => ed.getLayerGroups().map((g) => ({ id: g.id, name: g.name, layers: ed.getLayerGroupLayers(g.id) })),
    setLayerGroupVisible: (id, v) => ed.setLayerGroupVisible(id, v),
    getRasterLayers: () => ed.getRasterLayers().map((r) => ({ id: r.id, title: r.title, kind: r.kind, visible: r.visible, opacity: r.opacity })),
    setRasterVisible: (id, v) => ed.updateRasterLayer(id, { visible: v }),
    setLayerFields: (id, fields) => ed.setLayerFields(id, fields),
    applyEdit: (ops) => ed.applyEdit(ops),
    runProcess: (id, values, ctx) => ed.runProcess(id, values, ctx),
    selectConnected: () => ed.selectConnected(),
    undo: () => ed.undo(),
    redo: () => ed.redo(),
    canUndo: () => ed.canUndo(),
    canRedo: () => ed.canRedo(),
    onMessage: (fn) => ed.on('message', fn),
    getViewExtent: () => {
      const b = ed.map.getBounds();
      return [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
    },
    getScale: () => ed.getScale(),
    zoomTo: (e) => {
      if (e[0] === e[2] && e[1] === e[3]) ed.map.easeTo({ center: [e[0], e[1]], zoom: Math.max(ed.map.getZoom(), 17) });
      else ed.map.fitBounds(e, { padding: 60, maxZoom: 18, duration: 600 });
    },
  };
}
