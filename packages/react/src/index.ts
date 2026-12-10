/*
 * API pública de @map-editor/react
 */
export { MapEditorView, type MapEditorViewHandle, type MapEditorViewProps } from './map-editor-view.js';
export { useEditorEvent, useLayers, useSelection } from './hooks.js';
export type { MapEditor, MapEditorElement, EditorEvents, LayerInfo, FeatureRef, EditorFeature, SnapConfig, ValidationConfig, ExportOptions, BasemapDef, SearchProvider, LayerOrderMode } from '@map-editor/web-component';
