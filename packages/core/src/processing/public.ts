/** Funciones de los procesos para usarlas sin el editor (sobre `ProcessLayer` en lon/lat). */
export * from './geometry.js';
export * from './analysis.js';
export { bufferLayer, convexHullLayer, differenceLayer, dissolveLayer, eliminatePolygons, intersectLayers, maskLayer, symDifferenceLayers, unionLayers } from './geoprocessing.js';
