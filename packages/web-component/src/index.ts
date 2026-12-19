import { MeAttributePanel, MeAttributeTable } from './components/attributes.js';
import { MeCadDialog, type CadDialogKind } from './components/cad.js';
import { MeCenterlineDialog, MeDistanceDialog, MeExportDialog, MePasteDialog, MeSnapSettings } from './components/dialogs.js';
import { MeLayerPanel } from './components/layer-panel.js';
import { MeBasemapSwitcher, MeEditActions, MeStatusBar } from './components/misc.js';
import { MeToolbar } from './components/toolbar.js';
import { MeVertexTable } from './components/vertices.js';
import { MeIssuesPanel, MeValidationSettings } from './components/issues.js';
import { GEOMETRY_TOOLS, MeGeometryMenu } from './components/geometry-menu.js';
import { MeSelectionMenu } from './components/selection-menu.js';
import { MeWmsDialog, WMS_EXAMPLES } from './components/wms.js';
import { MeOgcDialog, OGC_EXAMPLES } from './components/ogc.js';
import { MeWmtsDialog, WMTS_EXAMPLES } from './components/wmts.js';
import { MePostgisDialog } from './components/postgis.js';
import { MeFeatureInfo } from './components/feature-info.js';
import { DEFAULT_CATALOG_URL, MeCatalogDialog } from './components/catalog.js';
import { MeSearch } from './components/search.js';
import { MeView3D } from './components/view3d.js';
import { MeGps } from './components/gps.js';
import { MeScale } from './components/scale.js';
import { MeFeaturePhotos } from './components/photos.js';
import { MeProcessingDialog } from './components/processing.js';
import { MeTerrainRows } from './components/terrain.js';
import { ASSISTANT_STORAGE_KEY, MeAssistant } from './components/assistant.js';
import { DictationController, MeDictation } from './components/dictation.js';
import { MapEditorElement } from './map-editor-element.js';

export type { CadDialogKind };
export { MapEditorElement, MeToolbar, MeLayerPanel, MeAttributePanel, MeAttributeTable, MeExportDialog, MeSnapSettings, MeBasemapSwitcher, MeStatusBar, MeEditActions, MeVertexTable, MeIssuesPanel, MeValidationSettings, MeGeometryMenu, MeSelectionMenu, GEOMETRY_TOOLS, MePasteDialog, MeDistanceDialog, MeCenterlineDialog, MeCadDialog, MeWmsDialog, WMS_EXAMPLES, MeWmtsDialog, WMTS_EXAMPLES, MeOgcDialog, OGC_EXAMPLES, MePostgisDialog, MeFeatureInfo, MeCatalogDialog, DEFAULT_CATALOG_URL, MeSearch, MeView3D, MeGps, MeScale, MeFeaturePhotos, MeProcessingDialog, MeTerrainRows, MeAssistant, ASSISTANT_STORAGE_KEY, MeDictation, DictationController };
export type { OpenServiceDetail } from './components/catalog.js';
export { EditorConsumer } from './base.js';
export * from '@map-editor/core';

const ELEMENTS: Record<string, CustomElementConstructor> = {
  'map-editor': MapEditorElement,
  'me-toolbar': MeToolbar,
  'me-search': MeSearch,
  'me-view3d': MeView3D,
  'me-gps': MeGps,
  'me-scale': MeScale,
  'me-feature-photos': MeFeaturePhotos,
  'me-layer-panel': MeLayerPanel,
  'me-attribute-panel': MeAttributePanel,
  'me-attribute-table': MeAttributeTable,
  'me-export-dialog': MeExportDialog,
  'me-snap-settings': MeSnapSettings,
  'me-basemap-switcher': MeBasemapSwitcher,
  'me-status-bar': MeStatusBar,
  'me-edit-actions': MeEditActions,
  'me-vertex-table': MeVertexTable,
  'me-issues-panel': MeIssuesPanel,
  'me-validation-settings': MeValidationSettings,
  'me-geometry-menu': MeGeometryMenu,
  'me-selection-menu': MeSelectionMenu,
  'me-paste-dialog': MePasteDialog,
  'me-distance-dialog': MeDistanceDialog,
  'me-centerline-dialog': MeCenterlineDialog,
  'me-cad-dialog': MeCadDialog,
  'me-wms-dialog': MeWmsDialog,
  'me-wmts-dialog': MeWmtsDialog,
  'me-ogc-dialog': MeOgcDialog,
  'me-postgis-dialog': MePostgisDialog,
  'me-feature-info': MeFeatureInfo,
  'me-catalog-dialog': MeCatalogDialog,
  'me-processing-dialog': MeProcessingDialog,
  'me-terrain-rows': MeTerrainRows,
  'me-assistant': MeAssistant,
  'me-dictation': MeDictation,
};

for (const [tag, ctor] of Object.entries(ELEMENTS)) {
  if (!customElements.get(tag)) customElements.define(tag, ctor);
}

declare global {
  interface HTMLElementTagNameMap {
    'map-editor': MapEditorElement;
    'me-toolbar': MeToolbar;
    'me-layer-panel': MeLayerPanel;
    'me-attribute-panel': MeAttributePanel;
    'me-attribute-table': MeAttributeTable;
    'me-export-dialog': MeExportDialog;
    'me-snap-settings': MeSnapSettings;
    'me-basemap-switcher': MeBasemapSwitcher;
    'me-status-bar': MeStatusBar;
    'me-edit-actions': MeEditActions;
    'me-vertex-table': MeVertexTable;
    'me-issues-panel': MeIssuesPanel;
    'me-validation-settings': MeValidationSettings;
    'me-geometry-menu': MeGeometryMenu;
    'me-selection-menu': MeSelectionMenu;
    'me-paste-dialog': MePasteDialog;
    'me-distance-dialog': MeDistanceDialog;
    'me-centerline-dialog': MeCenterlineDialog;
    'me-cad-dialog': MeCadDialog;
    'me-wms-dialog': MeWmsDialog;
    'me-wmts-dialog': MeWmtsDialog;
    'me-ogc-dialog': MeOgcDialog;
    'me-postgis-dialog': MePostgisDialog;
    'me-feature-info': MeFeatureInfo;
    'me-catalog-dialog': MeCatalogDialog;
    'me-search': MeSearch;
    'me-view3d': MeView3D;
    'me-gps': MeGps;
    'me-scale': MeScale;
    'me-feature-photos': MeFeaturePhotos;
    'me-assistant': MeAssistant;
    'me-dictation': MeDictation;
    'me-processing-dialog': MeProcessingDialog;
  }
}
