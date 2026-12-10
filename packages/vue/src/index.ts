/*
 * API pública de @map-editor/vue
 */
export { MapEditorView, type MapEditorViewExposed } from './map-editor-view.js';
export { useEditorEvent, useLayers, useSelection } from './composables.js';
export type { MapEditor, MapEditorElement, EditorEvents, LayerInfo, FeatureRef, EditorFeature, SnapConfig, ValidationConfig, ExportOptions, BasemapDef, SearchProvider, LayerOrderMode } from '@map-editor/web-component';
