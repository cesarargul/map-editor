# Map Editor

A web editor for vector layers built on **MapLibre GL JS** and written in **TypeScript**. Drop files onto the map, edit them with configurable snapping (including 3D connectivity by elevation) and download them again in their original format and coordinate reference system.

**Live demo:** https://cesarargul.github.io/map-editor/ (works on desktop and on phones).

It comes as several packages, so it can be used in Angular, React, Vue or any other web application:

| Package | What it is | When to use it |
|---|---|---|
| `@map-editor/core` | *Headless* core (no UI): map, editing, snapping, import/export, autosave | To build your own interface |
| `@map-editor/web-component` | `<map-editor>` (Lit) with a complete interface | In any framework or plain HTML |
| `@map-editor/angular` | Standalone `<me-map-editor>` with signals (Angular ≥ 22.2) | In Angular applications |
| `@map-editor/react` | `<MapEditorView>` and hooks (React ≥ 18) | In React applications |
| `@map-editor/vue` | `<MapEditorView>` and composables (Vue ≥ 3.3) | In Vue applications |

## Features

- **Open files by drag and drop** (files or whole folders): GeoJSON, Shapefile (loose or zipped), KML/KMZ, GPX, GeoPackage and FlatGeobuf; DXF, GML, CSV, MapInfo, DGN, FileGDB and more through GDAL-WASM, loaded only when needed.
- **Round trip without losses:** the original CRS (e.g. ETRS89 / UTM 30N) and the Z coordinate are kept; UTM is inferred when a file declares no CRS. Download the whole layer or only the changes, in the same or another format and CRS.
- **Change tracking** per feature (new / modified / deleted), unlimited undo/redo and **autosave** in the browser (IndexedDB): layers, changes, undo history and map view are recovered when the page is reopened.
- **Editing:** select (click, Shift, rectangle, connected network, all, invert), draw points, lines and polygons, edit vertices, move, delete, attributes (form, table and fields), vertex table with editable coordinates.
- **Attribute table:** search, sort by any column, filter by selection, changes or map view, select the rows shown and calculate a field in many rows at once (fixed value, another field, length, area, Z or vertex count).
- **Geometry tools:** reverse, continue and split lines, rotate, scale, merge, cut polygons, parallel offset, buffer, polygon centerlines, copy and paste between layers with attribute mapping, distance and bearing input while drawing, measure.
- **CAD tools:** orthogonal drawing, perpendicular and parallel guides, relative angles, extend and trim lines, fillet, orthogonalize, mirror, rectangles and circles, cut out objects from the orthophoto, points along a line, simplify and densify, move by distance and bearing.
- **Snapping** to vertices, endpoints, edges, midpoints and intersections, with a configurable matrix of source and target layers. In 3D, new vertices inherit or interpolate the Z of what they snap to, and crossings in plan that do not match in elevation are flagged.
- **Geometry validation** with an issues panel, automatic fixes and XY and Z tolerances.
- **Layer styles** by geometry type: colour, width, dash, opacity and point size.
- **Colour by attribute**: by category (one colour per value) or by numeric range, with a legend.
- **Labels** composed from fields and text functions, with font, bold, italic, halo and placement options.
- **Scale-dependent visibility** for layers and their labels (show a layer or its labels only between two scales).
- **Map scale** always visible (1:N); on desktop it can be typed and **locked** so you work at a fixed scale.
- **Processing toolbox** with about 85 tools modelled on QGIS, with their options: geoprocessing (buffer, clip, difference, intersection, union, dissolve…), geometry tools, spatial joins and analysis, selection by location or attribute, grids and random points, and layer management, over whole layers or the selection; plus **Set Z from surface** from an elevation model or a triangulation of your own data, with saved terrain configurations.
- **Remote data:** OGC API Features collections and PostgreSQL/PostGIS tables as editable layers (saving back to the database with conflict detection), WMS and WMTS services as background layers, GetFeatureInfo queries and Spanish Cadastre (Catastro) data.
- **Place search:** addresses, place names and points of interest (CartoCiudad and the Spanish gazetteer NGBE, OpenStreetMap's Nominatim for the rest of the world), coordinates in decimal degrees, degrees-minutes-seconds or UTM, and Spanish cadastral references. A found place can be added as a point to the active layer.
- **Photos of features:** take them with the phone camera or pick them from the gallery, view them full screen, and export them in a ZIP next to the data (`fotos/` folder, relative paths in a `fotos` field, as used by QGIS), stored as WebP or JPEG at a chosen resolution.
- **Field capture with the phone's GPS:** your location on the map with its accuracy, points and vertices at your position (optionally averaged), lines and polygons recorded as you walk, and a quick attribute form.
- **3D view:** layers with Z drawn at their real elevation over the terrain relief (or above a flat map), with vertical exaggeration and drop lines to the ground. Load your own terrain model (GeoTIFF/COG or ASC, for example the 2 m LiDAR DEM of the Spanish CNIG) for a detailed relief.
- **Service catalogue:** a search box for thousands of public WMS and WMTS layers (Spanish SDI directory and others).
- **AI assistant:** ask in plain language and it queries, selects, draws features and parametric shapes, looks at the map and traces what it sees on the orthophoto, edits attributes and geometries, styles and labels layers, validates and fixes topology, adds services from the catalogue, runs the processing tools, prepares exports and undoes, with the AI provider and model of your choice (Anthropic, OpenAI, Gemini, OpenRouter, OpenCode Go and Console, Ollama, LM Studio or any OpenAI-compatible API) and your own key.
- **Mobile friendly:** touch-sized handles, on-screen buttons instead of keyboard shortcuts, collapsible panels.
- **Languages:** English and Spanish, following the browser language by default.

## Installation and usage

### HTML / any framework (Web Component)

```bash
npm i @map-editor/web-component maplibre-gl
```

```html
<map-editor storage-key="my-project" basemap="osm" style="height: 600px"></map-editor>

<script type="module">
  import { setMapLibreWorkerUrl } from '@map-editor/web-component';
  // Vite: MapLibre 6 loads its worker from a separate file
  import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
  setMapLibreWorkerUrl(workerUrl);

  const el = document.querySelector('map-editor');
  el.addEventListener('editor-ready', (e) => {
    const editor = e.detail.editor; // full core API
  });
</script>
```

| | |
|---|---|
| **Attributes** | `basemap`, `center` (`"lon,lat"`), `zoom`, `storage-key`, `no-autosave`, `osm-tile-url`, `glyphs` (optional glyph server for labels), `sql-wasm-url`, `gdal-path`, `worker-url`, `ui` (visible parts: `toolbar layers attributes table basemaps status search view3d gps scale assistant`), `theme` (`light` \| `dark`), `lang` (`en`, `es`), `layer-order` (`geometry` \| `load`), `search-sources` (`cartociudad ngbe nominatim`), `terrain-url`, `terrain-encoding` (`terrarium` \| `mapbox`), `wms-proxy`, `wms-proxy-mode` (`auto` \| `always` \| `never`), `catalog-url` |
| **Properties** | `snapping`, `basemaps`, `validation`, `segment` (*Cut out from image*: `{ enabled: false }` turns it off; `model` and `moduleUrl` load another model or host it yourself), `editor` (read only), `whenReady` (promise), `loadFiles(files)` |
| **Events** | `editor-ready`, `editor-change`, `selection-change`, `layers-change`, `editor-message` |

The look can be customised with CSS variables: `--me-primary`, `--me-bg`, `--me-fg`, `--me-border`, `--me-radius`, `--me-font`…

### Angular

```bash
npm i @map-editor/angular @map-editor/web-component maplibre-gl sql.js
```

In `angular.json`, copy the MapLibre worker and the sql.js wasm:

```json
"assets": [
  { "glob": "maplibre-gl-worker.mjs", "input": "node_modules/maplibre-gl/dist", "output": "maplibre" },
  { "glob": "sql-wasm.wasm", "input": "node_modules/sql.js/dist", "output": "sqljs" }
],
"allowedCommonJsDependencies": ["jszip", "sql.js", "gdal3.js", "proj4"]
```

```ts
// main.ts
bootstrapApplication(App, {
  providers: [provideMapEditor({ workerUrl: '/maplibre/maplibre-gl-worker.mjs', sqlWasmUrl: '/sqljs/sql-wasm.wasm', lang: 'en' })],
});
```

```ts
@Component({
  imports: [MapEditorComponent],
  template: `<me-map-editor storageKey="works" (ready)="onReady($event)" (selectionChange)="sel.set($event)" />`,
})
export class Works {
  private readonly mapEditor = viewChild.required(MapEditorComponent);
  readonly layers = computed(() => this.mapEditor().layers()); // also editor() and selection()
}
```

The component also has the inputs `lang`, `layerOrder`, `searchSources`, `terrainUrl`, `terrainEncoding`, `wmsProxy` and `wmsProxyMode` (or the same options in `provideMapEditor`).

### React

```bash
npm i @map-editor/react @map-editor/web-component maplibre-gl sql.js
```

```tsx
import { MapEditorView, useLayers, useSelection, type MapEditor } from '@map-editor/react';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'; // Vite; other bundlers have their own way to get a file URL
import sqlWasmUrl from 'sql.js/dist/sql-wasm.wasm?url';

export function Works() {
  const [editor, setEditor] = useState<MapEditor | null>(null);
  const layers = useLayers(editor);       // re-rendered when layers change
  const selection = useSelection(editor); // re-rendered when the selection changes
  return (
    <MapEditorView style={{ height: '100vh' }} storageKey="works" workerUrl={workerUrl} sqlWasmUrl={sqlWasmUrl}
      onReady={setEditor} onSelectionChange={(sel) => console.log(sel)} onMessage={(m) => console.log(m.text)} />
  );
}
```

`<MapEditorView>` takes the same options as the web component attributes, in camelCase (`basemap`, `center` as `[lon, lat]`, `zoom`, `storageKey`, `autosave`, `ui`, `theme`, `lang`, `layerOrder`, `searchSources`, `snapping`, `validation`, `basemaps`, `wmsProxy`, `wmsProxyMode`, `catalogUrl`, `terrainUrl`, `terrainEncoding`, `osmTileUrl`, `glyphs`, `gdalPath`), plus `className` and `style`. `basemap`, `ui`, `theme`, `lang`, `layerOrder`, `searchSources`, `snapping` and `validation` can change at any time; the rest are read when the editor is created. Events: `onReady`, `onFeaturesChange`, `onSelectionChange`, `onLayersChange` and `onMessage`. A `ref` gives `element`, `editor` and `loadFiles(files)`. `useEditorEvent(editor, 'features-changed', handler)` listens to any editor event while the component is mounted. Works with React 18 and 19.

### Vue

```bash
npm i @map-editor/vue @map-editor/web-component maplibre-gl sql.js
```

```vue
<script setup lang="ts">
import { shallowRef } from 'vue';
import { MapEditorView, useLayers, useSelection, type MapEditor } from '@map-editor/vue';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import sqlWasmUrl from 'sql.js/dist/sql-wasm.wasm?url';

const editor = shallowRef<MapEditor | null>(null);
const layers = useLayers(editor);
const selection = useSelection(editor);
</script>

<template>
  <MapEditorView style="height: 100vh" storage-key="works" :worker-url="workerUrl" :sql-wasm-url="sqlWasmUrl"
    @ready="editor = $event" @selection-change="console.log($event)" @message="console.log($event.text)" />
</template>
```

The props are the same as in React (kebab-case in templates) and the events are `ready`, `features-change`, `selection-change`, `layers-change` and `message`. A template `ref` exposes `element`, `editor`, `layers`, `selection` and `loadFiles(files)`. The composables `useLayers`, `useSelection` and `useEditorEvent` take a ref to the editor and stop listening when the component is unmounted. Vue 3.3 or newer.

### Headless core (your own interface)

```ts
import { MapEditor } from '@map-editor/core';

const editor = new MapEditor({ container: 'map', workerUrl, snapping: { tolerancePx: 10 } });
await editor.ready;

const [layer] = await editor.loadFiles(files);            // File[] or { name, data }[]
editor.setTool('draw-line');                              // select | draw-point | draw-line | draw-polygon | move
editor.on('selection-changed', ({ selection }) => …);
editor.setFeatureProperties(layer.id, featureId, { status: 'reviewed' });
editor.undo();
await editor.downloadLayer(layer.id);                     // same format and CRS as the original
await editor.exportLayer(layer.id, { format: 'gpkg', crs: 'EPSG:25830', scope: 'changes' });
```

The editor emits typed events (`selection-changed`, `features-changed`, `tool-changed`, `raster-layers-changed`, `busy-changed`, `validation-changed`, `message`…), so any interface can re-render from them.

## Supported formats

| Format | Read | Write | Notes |
|---|---|---|---|
| GeoJSON | ✅ | ✅ | Honours the `crs` member (GeoJSON 2008) |
| Shapefile | ✅ | ✅ | With Z; encoding from `.cpg` or detected (UTF-8 / Windows-1252); one file per geometry type for mixed layers |
| GeoPackage | ✅ | ✅ | sql.js (wasm, ~600 KB, loaded on use) |
| FlatGeobuf | ✅ | ✅ | |
| KML / KMZ | ✅ | ✅ | Always WGS84 |
| GPX | ✅ | ✅ | Points and tracks; no polygons |
| DXF, GML, CSV, MapInfo, DGN, FileGDB… | ✅ | DXF, GML, CSV | GDAL-WASM (~10 MB, only if needed) |
| Elevation models: GeoTIFF / COG, ESRI ASCII Grid (`.asc`) | ✅ | | Single band; loaded as a [terrain model](#your-own-terrain-model-dem), not as a layer |

## Editing

### Drawing and the active layer

Drawing tools always draw on the **active layer** and are only available when it is editable, visible and of the right type: *point* on point layers, *line* on line layers, *polygon* on polygon layers (mixed layers accept all three). The toolbar only shows the tools that apply.

While drawing a line or polygon, the bottom bar has **Distance** (metres from the previous vertex) and **Bearing** (degrees clockwise from north) fields to place the next vertex precisely. On a computer, just start typing a number with the focus on the map. A bearing with a leading sign is a **turn from the previous segment**: `+90` turns right, `-45` turns left.

**Orthogonal drawing:** the **90°** button in the bottom bar (or holding **Shift**) keeps every new segment at a right angle to the previous one; for the first segment, to the last edge touched with snapping. Snapping to an edge places the vertex where that direction crosses it. It also works in *Continue line*, *Mirror*, *Rectangle* and *Circle*.

**Guides:** while drawing, besides the usual snaps the cursor also catches the **perpendicular foot** on the edge under it (a right angle from the previous vertex) and the directions **parallel and perpendicular** to the last edge touched. A dashed guide shows the direction in use. Both can be turned off per layer in the snapping settings (*Perpendicular*, *Parallel*).

### Elevation (Z) while drawing and editing

- When snapping to a feature with elevation, the new vertex inherits its Z (or interpolates it along an edge).
- Otherwise it **continues at the elevation of the previous vertex**. With no snap at all, the layer's **Default Z** is used (set in the layers panel for 3D layers).
- A **new** 2D layer that snaps to features with elevation becomes 3D; a 2D layer **from a file** discards the elevation (with a warning).

### Attribute table

The **Table** button opens the attributes of the active layer, 100 rows per page. Double-click (or double-tap) a cell to edit it; click a row to select the feature and double-click it to zoom to it.

- **Search:** the box finds rows with any value containing the text, ignoring case and accents (`fundicion` finds *Fundición*).
- **Sort:** tap a column header to sort ascending, again for descending, and a third time to go back to the original order. Numbers sort as numbers, text in natural order (*T-2* before *T-10*), and empty values always go last.
- **Filter:** all rows, the selected ones, the ones with changes, or the ones **in the map view** (the table follows the map while you move it).
- **Select rows** selects on the map every row shown with the current filter and search, on every page.
- **Calculate field** sets a field in the selected features or in every row shown, in a single undo step. The value can be fixed, copied from another field, or measured from the geometry: length of lines or perimeter of polygons (m), area (m²), minimum or maximum Z, or number of vertices, with the chosen number of decimals. Values are converted to the field type; those that do not fit are left empty.

From code: `editor.calculateField(layerId, featureIds, 'longitud', { kind: 'length' }, { decimals: 2 })` returns how many features changed. The helpers `searchRows`, `sortRows`, `intersectsBounds` and `computeFieldValue` are exported too.

### Vertex table

The **Vertex table** tool (`E`) lists the vertices of the selected feature: X, Y and Z, type, distance from the previous vertex and cumulative distance, and the total length or perimeter. Coordinates can be edited in the layer CRS or in WGS84, vertices can be inserted and deleted, and tapping a row locates the vertex on the map (and vice versa). Multi-part geometries and polygons with holes have a part selector using OGC Simple Features terms (exterior ring, interior rings…).

### Geometry menu

The **Geometry** button groups the geometry operations. Each option explains why it cannot be used at that moment (no selection, locked layer…). Every operation is a single undo step.

**On the selection:**
- **Reverse line** — the last vertex becomes the first; Z is kept.
- **Merge** — joins two or more features of the same layer into the first one selected. Lines touching at their ends are chained, adjacent polygons are dissolved, the rest form multi-geometries. Original vertices and Z are kept exactly.
- **Parallel offset…** — a parallel line at the given distance (positive to the left, negative to the right), as a copy or moving the original.
- **Buffer…** — polygons around points, lines or polygons (a negative distance shrinks polygons), into a new layer or an existing one, optionally dissolved.
- **Polygon centerlines…** — the centre line of elongated polygons (streets, rivers, canals) computed from the medial axis, with options to prune short branches, merge touching polygons, keep only the main axis and extend to the edge.
- **Orthogonalize** — squares the selected polygons and lines (buildings, plots): every angle becomes a right angle, keeping the dominant direction. Features whose angles are far from 0° or 90° (more than 20°) are left as they are, with a warning.
- **Move by distance and bearing…** — moves the selection an exact distance in a direction, or creates a moved copy with the same attributes.
- **Points along line…** — evenly spaced points along the selected lines, every *X* metres or in *N* equal parts, with or without the ends, into a new point layer or an existing one. Each point stores its distance from the start of the line in a `distancia` field (when the layer has it).
- **Simplify…** — removes vertices that deviate less than a tolerance in metres (Douglas–Peucker), never degenerating a ring.
- **Densify…** — adds vertices so that no segment is longer than a given length; Z is interpolated.
- **Copy / Paste** (`Ctrl+C` / `Ctrl+V`) — pastes into the active layer in the same position. Attributes are matched by name (ignoring case, accents and underscores); when some fields have no match, a dialog lets you map them. Also copies GeoJSON to the system clipboard when the browser allows it.

**Map tools** (with *Apply*, *Remove vertex* and *Cancel* buttons in the bottom bar):
- **Continue line** — add vertices from either end of a line.
- **Split line** — cut a line where you tap; the new feature copies the attributes and Z is interpolated.
- **Rotate** and **Scale** — drag on the map around the selection centre (tap to move the centre). Shift snaps to 15° or to tenths.
- **Cut polygon** — draw a line across a polygon; each piece becomes a feature with the same attributes.
- **Extend line** — tap near the end of a line: it is extended to the first line or polygon edge it reaches (a dashed preview shows the result before you tap). With a value in *Extend by*, it is extended that many metres instead.
- **Trim line** — tap a piece of a line between two crossings (or between a crossing and its end) to remove it; the piece is previewed in red. If the piece is in the middle, the line is split in two features with the same attributes.
- **Fillet** — tap a corner of a line or polygon to round it with an arc of the given *Radius*.
- **Mirror** — reflects the selection across an axis defined by two taps (or one tap plus distance and bearing); with *Copy*, the originals are kept and mirrored copies are added.
- **Rectangle** — on a polygon layer: two taps for one side and a third for the opposite side, or type the *Width* and tap on which side it goes.
- **Circle** — on a polygon layer: tap the centre and a point on the edge, or type the *Radius* and tap the centre.
- **Cut out from image** — on a polygon layer, over an orthophoto or another image layer: tap an object (a building, a pond, a field…) and a segmentation model finds its outline, shown as a preview. Tap more points inside to complete it; with *Remove area* on (or holding **Alt**), a tap marks an area that must be left out (a neighbouring roof, a shadow). *Apply* creates the polygon in one undo step: corners squared (*Square corners*, on by default; shapes that cannot be squared are kept as found), simplified (*Simplify*, in metres; automatic by default) and joined to nearby vertices. The model runs in the browser and is downloaded the first time (about 15 MB, then cached); each view is analysed once, without your vector layers (the first tap after moving the map takes a few seconds), so the following taps are almost instant. It needs a 2D view.

All of them, and the operations above, are also available from code: `editor.orthogonalizeSelection()`, `editor.moveSelectionBy({ distance, azimuth, copy })`, `editor.pointsAlongSelection({ spacing | count, endpoints, targetLayerId })`, `editor.simplifySelection({ tolerance } | { maxLength })`, `editor.setTool('extend-line' | 'trim-line' | 'fillet' | 'mirror' | 'draw-rectangle' | 'draw-circle' | 'segment')`, `editor.segmentAt(points, { square, tolerance, snap })`, `editor.setToolInput(id, value)` and `editor.setOrthoMode(true)`. The pure geometry functions (`orthogonalize`, `filletCoords`, `extendLine`, `trimLine`, `simplifyGeometry`, `densifyGeometry`, `mirrorGeometry`, `rectangleFrom`, `circleRing`, `pointsAlong`…) are exported by the core.

### Measure

The ruler tool (`R`) measures without changing data: length in plan, 3D length and height difference when points have elevation, and area and perimeter with three or more points. Measurements are geodesic and points snap. The attributes panel also shows the length or area of the selected feature.

### Snapping

```ts
editor.setSnapConfig({
  tolerancePx: 12,
  defaultTypes: ['vertex', 'endpoint', 'edge', 'midpoint', 'intersection', 'perpendicular', 'parallel'],
  defaultTargets: ['*'],                      // layers to snap to when there is no rule
  rules: { pipes: ['self', 'connections'] },  // layer being edited → target layers
  targets: { parcels: { types: ['vertex'], priority: 1 } },
  inheritZ: true,                              // inherit/interpolate the target Z
  zTolerance: 0.01,                            // same elevation = connected in 3D
});
```

The configuration is serialisable JSON and can also be edited from the ⚙ button on the toolbar.

### Topology (shared vertices)

With **topological editing** on (the default; toggle it with `T` or in the *Topology* tab of the ⚙ dialog), vertices that coincide in plan are the **same node**:

- **Moving** a shared vertex moves it in every feature that shares it (adjacent parcels, connected pipes…), in a single undo step.
- **Dragging the midpoint** of a shared edge inserts the new vertex in both features.
- **Deleting** a shared vertex (Alt+click or *Delete vertex*) removes it from all of them; a feature that would be left with too few vertices keeps it, with a warning.
- **Elevation:** only the position in plan is shared. Each vertex keeps its own Z, so lines crossing at different levels can share a node. A vertex that had the same Z as the one you drag follows it when it inherits a new Z by snapping.
- Shared vertices are drawn with a purple outline when the feature is selected.
- **Editing one feature on its own:** when the selected feature has shared vertices, the action bar shows *Move shared vertices together*. Untick it to move, insert or delete a vertex in that feature only (detaching it from its neighbours); tick it again to go back to joint editing. It only affects editing: the layer rules stay as they are. From code: `editor.setLinkSharedVertices(false)`.

**Nodes at crossings.** While a drawing or editing tool is active (draw point, line or polygon, vertex editing, move, rotate/scale, continue/extend/trim line, fillet, mirror, rectangle, circle) the action bar shows *Nodes at crossings*, ticked by default. When you finish an edit, a vertex is inserted wherever the geometry crosses or touches another one of the layers it forms nodes with, in both of them and in the same undo step:

- **X crossing:** a new vertex in each line at the crossing point.
- **T junction:** a line end resting on another line's segment (for example after snapping to an edge) adds a vertex to that line.
- **Overlapping segments:** nodes where the common stretch starts and ends.
- **Point on a line:** drawing or moving a point onto a line or polygon outline (for example a pole snapped to its power line) adds a vertex to the line under the point, which then moves along with the point as a shared node. Drawing a line over an existing point does not.
- **Elevation:** the node is shared in plan; each feature gets the Z interpolated along its own segment, so a crossing at different levels becomes a node with two elevations.
- New nodes flash in purple for half a second. Untick the box to draw or edit without creating nodes (`editor.setNodeCrossings(false)` from code).

Which layers form nodes is set per layer in the *Topology* tab. By default each layer forms nodes only with itself. Tick a pair of layers to connect them (for example power lines with their poles), or untick a layer's whole row to leave it **without topology** (contour lines, boundaries, reference layers): you can still snap to it, but it never moves along. Rules are symmetric, and only editable and visible layers are changed. The rules travel with the snapping configuration:

```ts
editor.setSnapConfig({
  topology: {
    enabled: true,
    tolerance: 0.001,                        // metres in plan to be the same node
    rules: { lines: ['self', 'poles'], contours: [] },
  },
});
```

### Selection menu

The small arrow next to the *Select* button opens the selection menu:

- **Select** — the selection tool.
- **Add to selection** — a mode that replaces Shift (handy on a phone): each tap adds or removes a feature and dragging draws a selection rectangle. While it is on, the *Select* button shows a cursor with a plus sign; tapping *Select* (or pressing V) turns it off and goes back to the normal selection, with vertex editing.
- **Select connected network** — a tool: tap a feature to select its whole network, everything joined to it through shared vertices, and so on (a whole pipe network from one pipe), in the layers that form nodes (*Topology* tab). Hidden layers are followed in the search, but only features of visible layers are selected. Each tap replaces the selection; with Shift or *Add to selection* the network is added to it, and tapping an empty spot clears it. In 3D, two vertices at different elevations (more than the snapping Z tolerance, 1 cm) are not connected, so a crossing at different levels stops the network; points and vertices without Z connect regardless of elevation. A line passing over another one without a vertex is not connected (validation flags it as a *crossing without node*). While it is active, the *Select* button shows its icon; Esc or *Select* goes back to the normal selection.
- **Select all** and **Invert selection** — in the active layer.

Each option explains why it cannot be used at that moment. From code: `editor.setTool('select-network')`, or `await editor.selectConnected()` to add the network of the current selection, `editor.selectAll()`, `editor.invertSelection()`.

## Geometry validation

The shield button opens the **Validation** panel. Choose what to validate (active layer, visible layers, all layers or the selection) and press *Validate*. From then on, every edit re-checks only the features that change, so fixed issues disappear by themselves.

| Rule | Level | Automatic fix |
|---|---|---|
| Empty geometry | Error | Delete the feature |
| Invalid coordinates (non-numeric or out of range) | Error | — |
| Too few vertices (line < 2 distinct, ring < 3) | Error | Remove the part |
| Unclosed ring (in plan or in elevation) | Error | Close the ring |
| Self-intersecting or self-touching ring | Error | — |
| Crossing rings or parts | Error | — |
| Hole outside the exterior or inside another hole | Error | — |
| Multipolygon part inside another | Error | — |
| Ring orientation (RFC 7946: exterior counter-clockwise, holes clockwise) | Warning | Reverse the ring |
| Repeated vertex (within the XY and Z tolerances) | Warning | Remove the vertex |
| Vertices overlapping in plan with different Z | Warning | — |
| Spike (the path doubles back on itself) | Warning | Remove the vertex |
| Self-crossing line | Warning | — |
| Tiny element (length or area below the minimum) | Warning | Remove the part |
| Incomplete Z in a 3D layer | Warning | Complete the Z |
| Elevation jump (a vertex above or below both neighbours by more than the threshold, 10 m by default) | Warning | Interpolate the elevation from the neighbours |
| Duplicate feature in the same layer | Warning | Delete the copy |
| Crossing without node: two features of layers that form nodes cross, touch or overlap without a shared vertex | Warning | Add the vertex |
| Dangle: a line end stops short of, or overshoots, another line or polygon outline of a layer it forms nodes with | Warning | Join the end |
| Point off line: a point stops short of a line or polygon outline of a layer it forms nodes with | Warning | Move it onto the line |
| Node with different elevations: a line end meets a vertex of a layer it forms nodes with at another Z | Warning | Match the elevation |
| Overlapping polygons ! : two polygons of layers that form nodes overlap | Warning | Choose which polygon keeps the area |
| Gap between polygons ! : a narrow uncovered strip between neighbouring polygons | Warning | Choose which polygon fills it |

**Topology rules.** *Crossing without node*, *Dangle*, *Point off line*, *Node with different elevations*, *Overlapping polygons* and *Gap between polygons* compare each feature with the features of the layers it forms nodes with (the *Topology* tab of the ⚙ dialog; by default each layer only with itself, hidden layers included). A layer without topology is not checked.

- **Crossing without node:** X crossings, T junctions (only the feature whose segment is touched is flagged) and overlapping stretches. Lines crossing at different elevations (more than the Z tolerance apart) are a crossing at different levels, not a missing node. The fix inserts the vertex in that feature, with the Z interpolated along its own segment; fixing all inserts it in both.
- **Dangle:** a line end that stops closer than the *dangle distance* (1 m by default) to another line or polygon outline without touching it, or that crosses it and sticks out less than that distance. Ends far from everything (dead ends) and lines running alongside another one are not flagged, nor are closed lines. The fix moves the end onto the other line (keeping its own Z) or trims it at the crossing, and inserts the node in the other feature with its interpolated Z. When two dangling ends face each other, one is joined to the other's end without moving it.
- **Point off line:** a point closer than the dangle distance to a line or polygon outline, without touching it (for example a pole next to its power line, or a valve next to its pipe). The fix moves the point onto the nearest place of the line (keeping its own Z) and inserts the vertex in the line. A point lying on a line with no vertex under it is a *crossing without node* of the line. Points far from everything are not flagged.
- **Node with different elevations:** a line end that coincides in plan with a vertex of another line or polygon (a node) but whose Z differs by more than the Z tolerance, so they are not connected in 3D (for example a service pipe whose end was captured 2 m above the main). Where two lines pass over each other and neither ends there, it is a crossing at different levels and is not flagged, so the two-elevation nodes created by *Nodes at crossings* are fine. Points are not compared with lines. The fix gives the end the Z of the line passing through (a T junction); when only line ends meet, all of them take the mean (or the Z of one in a locked layer). Only the Z of those vertices changes.
- **Overlapping polygons:** two polygons cover the same area (for example two parcels that overlap by a metre, or a building drawn inside a parcel when the buildings layer forms nodes with the parcels layer). It is flagged once, on the smaller polygon, and the overlapping area is highlighted in yellow on the map. Two identical polygons are a duplicate feature, not an overlap.
- **Gap between polygons:** an uncovered strip between neighbouring polygons narrower than the *maximum gap width* (1 m by default), either enclosed or open to the outside (a slit between two parcels). Streets, squares and courtyards wider than that are not flagged, nor is a courtyard inside a single polygon, nor the corners left where the outlines of two overlapping polygons cross. The gap is highlighted in yellow on the map.
- These two rules are marked with **!** and a yellow background in the issues panel because they are never fixed automatically, and *Fix all* skips them. *Fix…* lists the polygons involved and you choose one by one: for an overlap, which polygon keeps the area (the other one loses it); for a gap, which polygon it is added to (ordered by the length of border they share with it). Polygons in locked layers cannot be chosen to change. Both polygons end up sharing the vertices of their common border, each keeping its own Z (new vertices get an interpolated Z). Each choice is one undoable step.
- Example: walls that end at buildings. Make the walls layer form nodes with the buildings layer: walls that stop short of a façade or slightly enter it are flagged and fixed onto the outline, which gets the new vertex. Remember that the same rule also links shared vertices when editing.

The elevation jump rule finds isolated vertices with a wrong Z (typical of 3D captures, they show up as spikes in the 3D view). Steady slopes and steps are not flagged, nor are the ends of a line, which only have one neighbour.

Tap an issue to go to it on the map; fix one issue or all issues of a rule in one undoable step; ignore issues you accept as valid. Settings include XY and Z tolerances (1 mm by default), minimum length and area, spike angle, elevation jump threshold, dangle distance, maximum gap width and active rules. The report can be downloaded as CSV or GeoJSON, and downloading a layer with errors asks for confirmation.

The rules can also be used without a map: `checkGeometry(geometry, { config, hasZ })` and the `Validator` class.

## Remote data

The header of the layers panel has one button for each way to add layers: **new layer**, **open files**, **WMS service**, **WMTS service**, **OGC API Features service**, **PostGIS database** and **service catalogue**.

### OGC API Features

Enter the service URL (landing page, collections page or a single collection), choose the collections to load, whether to load only the visible area, and the maximum number of features (10,000 by default). Each collection becomes a normal editable layer. `next` links are followed for paging; Z, the storage CRS (`storageCrs`) and feature ids and versions are kept. Works with GeoServer, QGIS Server, pg_featureserv, ldproxy and pygeoapi.

### PostgreSQL / PostGIS

Browsers cannot connect to PostgreSQL directly, so the **PostGIS connector** (`map-editor-pg`) is used: a small program for Windows, macOS or Linux that exposes your tables as OGC API Features. The editor finds it on your computer (or offers the download), asks for a pairing code the first time, and then lets you log in with your PostgreSQL user (the password is not stored in the browser) and pick tables. A network connector over HTTPS can be used from other devices, including phones. Details in [connector/README.md](connector/README.md).

**Saving to the database** (disk button on the layer):
- **All or nothing:** changes are saved in a single transaction; if anything fails, nothing is saved and the changes stay in the editor.
- **Conflicts:** if someone else changed or deleted those rows since you loaded the layer (checked with `xmin`), nothing is saved and the conflicting features are selected.
- **Clear errors:** database errors (required field, duplicate value, wrong geometry type, missing permission…) are explained and the offending feature is selected.
- Geometry is transformed to the table SRID, with or without Z and to multi as the column requires; attribute-only changes leave the stored geometry untouched.
- Only tables with a single-column primary key can be saved, and you need `INSERT`, `UPDATE` or `DELETE` permission.

### WMS and WMTS

Enter the service URL (or pick an example) and choose layers from its GetCapabilities (WMS 1.1.1 and 1.3.0, WMTS 1.0.0 in KVP or REST). They appear in their own section of the layers panel with visibility, opacity, order, zoom to extent, legend and removal, and are saved with the session. Only layers available in Web Mercator (EPSG:3857 or equivalent) can be shown; the others are listed as disabled with the reason.

**CORS proxy.** Many map servers do not allow browsers to read their responses. With a proxy configured (`wms-proxy="https://…"`), the editor first connects directly and falls back to the proxy when that fails (`auto` mode, the default; `always` and `never` are also available). A ready-to-deploy Cloudflare Worker is included in [`proxy/`](proxy/README.md): it only serves allowed origins (`ALLOWED_ORIGINS`), only calls allowed hosts (`ALLOWED_HOSTS`) and never requests internal addresses.

### Feature information (GetFeatureInfo)

The **Information** tool (ⓘ, key `I`) queries every visible, queryable WMS and WMTS layer at the tapped point at once. Results appear in a panel with one section per layer: an attribute table for GeoJSON/JSON, sandboxed HTML (no scripts), or plain text/GML. The most useful format the service offers is requested, with automatic fallback when a server rejects a format it advertises.

**Spanish Cadastre.** When a Catastro layer is visible, the query adds a **Catastro** section with public, non-protected data: cadastral reference and address, property data (class, use, built area, year, units, crops), building data, façade photo, links to the Cadastre's online office, and a button to load the parcel polygon as a layer.

### Service catalogue

The book-and-magnifier button opens a search box for public WMS and WMTS layers, including every service in the Spanish SDI directory (IDEE, about 3,000 services from national, regional and local bodies) and others. Words are matched ignoring case and accents against layer and service titles, organisations, topics, regions and municipalities (e.g. "orthophoto andalucía"). Choosing a result opens the WMS/WMTS dialog already connected with that layer selected. Services that were not responding at the last check are marked. A different catalogue can be set with the `catalog-url` attribute.

## Place search

The magnifier button (next to the toolbar; on a phone, under the layers button) opens a search box. One box understands everything:

| You type | What is found |
|---|---|
| An address, street, road and kilometre point, town, municipality, province or postcode (`calle mayor 5 madrid`, `A-2 272`) | **CartoCiudad** (Spanish National Geographic Institute) |
| A natural or geographic place name (`peñalara`, `río tajo`) | **NGBE**, the Spanish Basic Geographic Gazetteer (served by CartoCiudad) |
| Anything, anywhere in the world, after pressing **Enter** | **Nominatim** (OpenStreetMap) |
| Decimal degrees: `40.4168, -3.7038`, `40,4168 -3,7038` | Latitude, longitude. When both orders are valid, both readings are offered (the one that falls in Spain first, so `-3.7038, 40.4168` also works) |
| Degrees, minutes and seconds: `40°24'59"N 3°42'13"W` (W or O for west) | The point |
| UTM with its zone: `30T 440291 4474254`, `UTM 30 440291 4474254`, `440291 4474254 30N` | The point (ETRS89/WGS84) |
| A cadastral reference (urban `9872023VH5797S` or rural `28079A00100001`, 14 or 20 characters) | The parcel outline from the Spanish Cadastre |

Suggestions appear while typing, grouped by source. Nominatim's usage policy does not allow search-as-you-type, so it is only asked when Enter (or the blue search button) is pressed, and at most once per second.

Choosing a result moves the map to it and marks it in pink: a point for addresses and place names, and the outline for streets, municipalities, parcels and other areas. The result card then offers:

- **Add as point:** adds the place to the active point (or mixed) layer and selects it. If the layer has a text field called `nombre`, `name`, `etiqueta`, `label`, `toponimo` or `direccion`, it is filled with the place name.
- **Add parcel** (cadastral references): loads the parcel polygon into the *Cadastral parcels* layer, with its reference and area.
- **Remove from map.**

The services used can be chosen with `search-sources` (e.g. `search-sources="cartociudad ngbe"` for Spain only); `ui` without `search` hides the button. From code:

```ts
const { results, errors } = await editor.searchPlaces('calle mayor 5 madrid', { complete: true });
await editor.showSearchResult(results[0]);   // zooms and marks it (fetching its geometry if needed)
editor.addSearchResultAsPoint();             // into the active layer
editor.setSearchOptions({ providers: ['cartociudad', 'ngbe'], nominatimUrl: 'https://my-nominatim.example' });
```

The parsers (`parseCoordinates`, `parseCadastralReference`, `parseCartociudadCandidates`, `parseNominatim`…) are exported too. CartoCiudad and Cadastre requests fall back to the CORS proxy (`wms-proxy`) when the browser blocks them.

## 3D view

The **3D** button (on the right, under the map controls) tilts the map and draws the layers that have Z at their elevation:

- **Terrain on** (default): the relief is shown with hillshading and features are placed at their **absolute** Z, so pipes, wells or cables can be compared with the ground. Features are visible through the terrain, so buried networks are not hidden.
- **Terrain off:** a flat map where Z is measured from the lowest elevation of the 3D layers, useful when the data has relative heights or no terrain service is available.
- **Vertical exaggeration** (any value from ×0.1 to ×50; type it or pick ×0.5 to ×10 from the suggestions) applies to both the terrain and the features.
- **Base relief:** *World (AWS)* or *Custom*, your own elevation tiles: a `{z}/{x}/{y}` template, the encoding (Terrarium or Mapbox Terrain-RGB) and the maximum zoom. [Loaded terrain models](#your-own-terrain-model-dem) are placed over it.
- **Drop lines** join points and the ends of lines to the ground (to the terrain, or to the flat map), so it is easy to see where each one stands. Points come first; with very large layers, only the first 5,000 are drawn.

The gear button next to **3D** opens these settings. With large layers on a phone (thousands of features over steep relief), turning the relief off is the lightest option. Layers without Z keep being drawn on the map as usual. The flat footprint of the 3D layers is dimmed while the view is on and is still the place where features are selected and edited: the 3D drawing follows every change, and the selection is shown in yellow in both. To rotate and tilt, drag with the right mouse button (or Ctrl + drag); on a phone, twist two fingers to rotate and drag two fingers up or down to tilt.

Spikes going up or down usually come from vertices with a wrong Z (0, -9999 or a value in other units) in the data: the attributes panel shows the Z range of the selected feature, and the vertex table lets you fix it.

The relief comes from the public [Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) on AWS (Tilezen Joerd, maximum detail at zoom 15, roughly 5–30 m resolution depending on the area). To use your own elevation tiles, set `terrain-url` (a `{z}/{x}/{y}` template) and `terrain-encoding` (`terrarium` or `mapbox` Terrain-RGB). The 3D view needs WebGL 2; its drawing library ([deck.gl](https://deck.gl)) is downloaded the first time it is opened. `ui` without `view3d` hides the button.

From code:

```ts
await editor.set3DView(true);                       // false to go back to the flat map
editor.set3DSettings({ terrain: false, exaggeration: 3, dropLines: true });
editor.get3DSettings();                             // current settings
editor.is3DView();
editor.on('view3d-changed', ({ enabled, settings }) => { /* ... */ });
new MapEditor({ container, view3d: { terrainUrl: 'https://tiles.example/{z}/{x}/{y}.png', terrainEncoding: 'mapbox' } });
```

### Your own terrain model (DEM)

For a relief more detailed than the world tiles, load an elevation model as a file: drag it onto the map or open it with the *Open files* button of the layers panel, like any other file. **GeoTIFF** (also Cloud Optimized GeoTIFF, such as the 2 m PNOA-LiDAR DEM sheets of the Spanish [CNIG download centre](https://centrodedescargas.cnig.es)) and **ESRI ASCII Grid** (`.asc`, with its `.prj` next to it) are read, loose or inside a ZIP. A surface model (DSM, with buildings and trees) works the same way.

- **Coordinate system:** read from the GeoTIFF keys or the `.prj`. An `.asc` without `.prj` is taken as ETRS89 / UTM 30 (REGCAN95 / UTM 28 in the Canary Islands) when its coordinates fit, with a warning. Single-band files only: an orthophoto is rejected.
- **Layers panel:** loaded models are listed under *Terrain models (DEM)*, with their cell size and elevation range, and are drawn on the map as a soft hillshade under the WMS/WMTS layers. The eye turns off both the hillshade and its use as 3D relief; the slider sets the hillshade opacity; the magnifier zooms to it; the cross removes it.
- **3D view:** where a model is loaded, the relief is taken from it, and outside it from the base relief, without gaps. With several models, the one on top of the list wins where they overlap. The relief goes up to zoom 16 for a 2 m model (zoom 17 at most).
- **Set Z from surface:** the *Loaded DEM* surface takes the elevation of the loaded models (all of them, visible or not), also as fallback of a triangulation.
- **Size:** about 60 million cells in total (some 240 MB of memory). A larger file is read at a lower resolution, using the overviews of a COG when it has them, and a warning says so.
- **Session:** models are saved with the session in the browser and come back when it is recovered; *Discard* removes them.

Elevations are used as they come in the file (in metres). The Spanish IGN/CNIG models give orthometric heights; the world tiles may differ by a few metres, so a small step can show at the edge of a loaded model.

From code:

```ts
await editor.loadDems(files);                       // File[] or { name, data }[]: GeoTIFF/COG, .asc (+ .prj)
editor.getDems();                                   // [{ id, name, crs, bbox, cellSize, min, max, visible, opacity }]
editor.updateDem(id, { visible: false, opacity: 0.4 });
editor.removeDem(id);
editor.demHeightAt([lng, lat]);                     // elevation of the loaded models, or null
editor.on('dems-changed', ({ dems }) => { /* ... */ });
```

## Photos

Each feature can have photos. With one feature selected, the attributes panel shows its thumbnails and two buttons: **Camera** (opens the phone camera) and **Gallery** (pick one or more images). Photos are reduced to 2048 px on the longer side and saved as WebP named after the date and time (`IMG_20261211_103012.webp`). The gear button next to them sets the **resolution** (longer side from 1024 to 4096 px, or *Original* to keep the file as it is, with its EXIF data), the **format** (WebP, smaller, or JPEG, readable by any program; if the browser cannot produce WebP, JPEG is used) and the **quality** of the compression with a slider from 50 % to 100 % (85 % by default). The text under the slider explains each level: from 90 % the loss is not visible even when zooming in; at 100 % WebP is lossless in Chromium-based browsers (Chrome, Edge, Android) and several times larger, while JPEG always keeps a small loss. A small photo already in the chosen format is stored as it is. These settings are remembered in the browser and only apply to new photos. Their paths are stored in a text field called `fotos`, separated by `;` (`fotos/IMG_20261211_103012.webp;fotos/IMG_20261211_103101.webp`); the field is added to the layer with the first photo and is shown as the gallery, not as a text box. Tapping a thumbnail opens a full-screen viewer with previous/next, download and **Remove the photo**. Adding and removing photos can be undone.

The images are stored in the browser (IndexedDB) next to the autosaved session, so they are there after reloading or restoring the session; discarding the session deletes them. When downloading a layer that has photos, **Include the photos** (checked by default) produces a ZIP with the data file and the photos at the paths of the `fotos` field (relative paths, ready for QGIS's attachment widget; unsafe or absolute paths go to `fotos/<name>`). Images loaded together with data files, loose or inside a ZIP (for example one exported by the editor), are matched to the features by file name.

From code: `editor.addPhotos(ref, files)`, `getFeaturePhotos(ref)`, `removePhoto(ref, path)`, `getPhoto(path)` (a `Blob`), `getLayerPhotos(layerId)` and `exportLayer(id, { photos: true })`. `getPhotoSettings()` / `setPhotoSettings({ maxSize, format, quality })` change the resolution and format, with the `photo-settings-changed` event. The `photos` option of `MapEditor` sets the field name, the initial `maxSize` (`0` keeps the original), `format` (`webp` or `jpeg`) and `quality` (0.1–1), and the storage (`PhotoStorage`).

## Field capture (GPS)

The target button under **3D** and the processing toolbox turns on the device location (the browser asks for permission; it only works on `https` pages). Your position is drawn as a blue dot with a circle showing its accuracy, and the map follows it until you move the map by hand. The gear button below shows the current accuracy and altitude and the capture settings:

- **Centre on my location** and **Follow my location**.
- **Maximum accuracy** (default 10 m): when recording, readings worse than this are ignored; when capturing by hand you get a warning.
- **Average** (default off): a point or vertex is taken from the weighted mean of the next 5–30 readings, which reduces the jitter of a phone GPS while standing still.
- **When recording, a vertex every** (default 5 m).
- **GPS altitude as Z** (default off, only for 3D layers). This is the altitude given by the device, usually above the ellipsoid (in Spain about 50 m higher than the orthometric heights of terrain models), and its error is 2–3 times the horizontal one. When it is off, Z is filled in as when drawing by hand.
- **Ask for attributes when creating** (default on): the attribute form of the new feature opens without leaving the drawing tool, so you can fill it in and capture the next one. Closing the form brings back the capture buttons.

With the GPS on, the drawing tools show extra buttons in the bottom bar:

- **Point** tool: **Point here** adds a point at your position, with the current accuracy next to it.
- **Line** and **Polygon** tools: **Vertex here** adds a vertex at your position, and **Record** adds one automatically each time you move the set distance (with acceptable accuracy). **Pause** stops adding vertices; you can still tap the map or use **Vertex here**. **Finish** saves the feature and stops recording. GPS vertices and tapped vertices can be mixed in the same feature.

While recording, the screen is kept on (where the browser supports it): with the screen off or the browser in the background, browsers stop giving the location. From code: `editor.startGps()`, `stopGps()`, `getGpsState()`, `setGpsSettings({ … })`, `captureGpsPosition()`, `setGpsRecording(true)`, the `gps-changed` event, and `feature-drawn` (with `gps: true` for features taken with the GPS). The initial settings can be passed in the `gps` option of `MapEditor`. `ui` without `gps` hides the button.

## Layers panel and styles

- **Automatic drawing order:** loaded layers (files, OGC API Features collections, PostGIS tables) are placed by geometry type, so nothing gets hidden under a polygon: polygons at the bottom, then mixed layers and lines, and points on top. Each new layer goes above the highest existing layer of its type (or a lower one); layers already on the map are never moved, so a manual order is kept. To keep the plain loading order (last loaded on top), use `layer-order="load"` (Angular: `layerOrder`; core: `layerOrder` option or `editor.setLayerOrderMode('load')`). The helper `orderByGeometry(layers, addedIds)` computes the order without a map.
- The panel opens with the layers button at the top right of the map and closes with the **×** at the top right of the panel itself, like the other panels.
- If the map cannot draw a layer's style (for example, a colour rule with repeated range limits), the layer is drawn with a basic style instead of disappearing, and a warning names the layer and the reason. When the assistant applies such a style, the previous one is kept.
- The **attributes panel** is independent of the layers panel: it appears when you select features, whether the layers panel is open or closed, and closes with its own **×** (selecting again opens it). With both open on a computer, the layers list takes at most about half of the column, so the attributes always have room even with many layers.
- A filter box above the list filters layers by name as you type, ignoring case and accents.
- Under the filter, the **Show**, **Hide** and **Invert** buttons change the visibility of all layers at once, WMS/WMTS layers included.

- Each layer shows its **symbol** like a legend: a point, a line or a rectangle with its colours, width and dash. Tapping it opens the style editor; changes are shown immediately and saved with the session.

| Type | Options |
|---|---|
| Points | colour, opacity, size, border colour and width |
| Lines | colour, width, dash (solid, dashed, dotted, dash-dot) and opacity |
| Polygons | fill and fill opacity, outline colour, width (0 = no outline), dash and opacity |
| Mixed | all of the above |

Selected features are drawn in yellow, and new or modified features keep a green or orange halo. From code: `editor.updateLayer(id, { style: { lineWidth: 4, lineDash: 'dashed' } })` changes only the given properties.

### Layer groups

- Opening a file that contains several layers (a ZIP with several shapefiles or GeoJSON files, a GeoPackage with several tables…) puts them in a **group** named after the file. Loading several collections at once from an OGC API Features service, or several tables from a PostGIS database, groups them under the service name. New layers you draw or create from processes stay ungrouped.
- To group layers by hand, use the folder button of a layer (**Move to group**): *New group*, one of the existing groups or *No group*. A new group starts with its name ready to type.
- The group header has an **eye** that hides all its layers when all are visible and shows them all otherwise (a dimmed eye means some are visible), a caret to **collapse** the group, and its name (double-click it to rename the group) with the number of layers. Its buttons move the whole group up or down, zoom to all its layers, **download** the group, **ungroup** it (folder with a cross; asks first, and the layers stay where they are) and **remove the group and its layers** (red bin; asks first and warns about unsaved changes).
- The layers of a group are always together in the drawing order: their arrows move them inside the group, and a loose layer jumps over a whole group. With the automatic drawing order, the order by geometry type applies inside the group.
- **Download group** (the download button of the group) gives a ZIP with one file per layer. By default each layer keeps its own format and CRS; you can also choose one format and CRS for all of them, *Only changes* (layers without changes are left out) and the photos. Shapefiles and photos go loose inside the ZIP, and opening that ZIP again brings the layers back as a group.
- The name filter also matches group names and shows matching groups expanded.
- Groups are saved and restored with the session. Downloading a single layer is not affected by its group. Groups are not part of undo/redo, and nested groups are not supported.
- From code: `editor.createLayerGroup(name, layerIds)`, `getLayerGroups()`, `getLayerGroupLayers(id)`, `renameLayerGroup`, `setLayerGroupCollapsed`, `setLayerGroupVisible`, `getLayerGroupVisibility` (`'all' | 'none' | 'some'`), `moveLayer(id, ±1)`, `moveLayerGroup(id, ±1)`, `setLayerGroup(layerId, groupId | null)`, `ungroupLayers`, `removeLayerGroup`, `zoomToLayerGroup`, `exportLayerGroup(id, options)` / `downloadLayerGroup`, `setAllLayersVisible(visible)` and `invertLayersVisibility()`; event `layer-groups-changed`.

### Colour by attribute

In the style editor, **Colour by** can be *Single*, *By category* or *By range*:

- **By category:** one colour per value of a field, for the 12 most frequent values. Empty values form their own class, and any other value goes to *Other* (grey).
- **By range:** for fields with numeric values (numbers stored as text count too). Choose the number of classes (2 to 12), the method (*equal intervals* or *quantiles*, with about the same number of features in each class) and a colour ramp. Values that are empty, not numeric or outside the ranges go to *Other*.

Each class shows how many features it has, and its colour can be changed. Classes are calculated from the values when you choose the field; after editing, *Recalculate classes* updates them. With the style editor closed, a folding legend appears under the layer, and the layer symbol shows the first colours. The colouring is saved with the session. The 3D view keeps using the single layer colour.

From code: `editor.setLayerThematic(id, { kind: 'categories', field: 'material' })`, `editor.setLayerThematic(id, { kind: 'ranges', field: 'diameter', classes: 5, method: 'quantile', ramp: 'blues' })` or `null` to go back to a single colour. The style is stored in `style.thematic`, and helpers such as `distinctValues`, `rangeBreaks`, `classCounts` and `thematicExpression` are exported.

### Labels

The style editor has two tabs: **Style** and **Labels**. In **Labels**, **Label text** is a small template: text is written as is, and field values go in braces.

- `{name}` inserts a field; a field whose name has spaces or symbols goes in brackets as well: `{[my field]}`.
- `{name} ({code})` mixes fields and fixed text, and a line break in the text splits the label into several lines.
- Functions go inside the braces, with texts in quotes. Spanish and English names are both accepted:

| Function | Result |
|---|---|
| `UPPER(x)` / `MAYUS(x)` | upper case |
| `LOWER(x)` / `MINUS(x)` | lower case |
| `ROUND(x, n)` / `REDONDEAR(x, n)` | number with `n` decimals |
| `LEFT(x, n)` / `IZQUIERDA(x, n)` | first `n` characters |
| `RIGHT(x, n)` / `DERECHA(x, n)` | last `n` characters |
| `COALESCE(x, "-")` / `SI_VACIO(x, "-")` | another value when `x` is empty |
| `CONCAT(a, " ", b)` / `CONCATENAR(a, " ", b)` | joins several values (for use inside other functions) |

For example, `{UPPER(street)}, {number}` or `Ø {ROUND(diameter, 0)} mm`. **Insert field** and **Insert function** add them where the cursor is, and the editor shows the label of the first feature as an example, or what is wrong with the text. Numbers use the format of the interface language.

The rest of the options are grouped:

- **Font**: typeface (sans serif, serif, condensed or monospace), bold, italic, size, colour and opacity.
- **Halo**: colour, width and blur of the outline that makes text readable over any background.
- **Position and alignment**:
  - Points and polygons: automatic (below points, centred in polygons), wherever it fits (several positions are tried around the point), centred, or above, below, left, right and the corners. Also the distance from the point.
  - Lines: along the line (repeated every so many pixels) or once at its centre.
  - All layers: horizontal and vertical offset, rotation, text alignment, maximum width before wrapping, line height and letter spacing.
  - **Show all, even if they overlap**. Otherwise, labels that would overlap are hidden.

Labels always stay above all layers.

### Map scale and scale lock

The current map scale (1:N) is always shown: on desktop at the bottom, next to the status bar, and on a phone below the buttons on the right of the map. It updates while you zoom.

On desktop you can also type a scale (`5000`, `1:5000` or `1:5.000`) or pick one of the suggested values, and the map zooms to it. The **padlock** next to it locks the scale: zooming in or out is disabled (mouse wheel, pinch, the + and − buttons, the keyboard and zooming to a layer), and you can only pan. This keeps work at the intended scale, without zooming in further than needed or capturing more detail than required. Typing another scale while locked locks the new one; click the padlock again to unlock. The lock is only offered on desktop.

From code: `editor.setScaleLock(5000)` (or `true` for the current scale, `null` to unlock) and `editor.getScaleLock()`; the `scale-changed` event carries `{ scale, locked }`.

### Scale-dependent visibility

Both tabs of the style editor end with a **Scale-dependent visibility** section, for the layer and for its labels. It shows the current map scale and whether the layer (or its labels) is shown at it.

- **Farthest** (1:N): when you zoom out beyond this scale the layer is hidden. For example, with 1:50,000 the layer disappears at 1:100,000.
- **Closest** (1:N): when you zoom in beyond this scale the layer is hidden.
- Type a scale as `5000`, `1:5000` or `1:5.000`, pick one of the suggested values, or tap **Current** to use the scale the map is at. Leave it empty for no limit.
- Labels are never shown where their layer is hidden; a typical use is showing labels only up close (farthest 1:5,000).
- A layer hidden by its scale range is dimmed in the list with an **Out of scale: go to it** button, which zooms in or out until it shows.
- Hidden layers cannot be selected by tapping on the map, and snapping to visible layers only ignores them. Editing, the table and processing tools still work on them.

The scale is the screen scale at 96 pixels per inch, measured at the centre of the map (like QGIS); in Web Mercator the same zoom level is a different scale at each latitude, and the editor takes that into account. The limits are saved with the session. From code: `editor.setLayerScaleRange(id, { minScale: 50000, maxScale: 500 })` (add `'labels'` as the third argument for the labels), `editor.getScale()`, `editor.zoomToScale(5000)`, `editor.isLayerInScale(id)` and the `scale-changed` event; the helpers `scaleForZoom(zoom, lat)` and `zoomForScale(scale, lat)` convert between both.

From code: `editor.setLayerLabel(id, { text: '{UPPER(name)} ({code})', font: 'serif', bold: true, position: 'top' })` changes only the options given, and `null` removes the labels. `evaluateLabel(text, properties)` returns the text of a feature and `labelTemplateError(text)` reports syntax errors.

Text is drawn with the **fonts of the device**, so no glyph server is needed. The `labelFonts` core option replaces the list of typefaces (`{ id, name, families }`, where `families` are CSS font families). The optional `glyphs` attribute (core option `glyphs`) sets a glyph server instead; its fonts must follow the `<Family> Regular`, `Bold`, `Italic` and `Bold Italic` naming, and missing fonts fall back to the device fonts. Basemaps defined as a full style keep their own glyph server.

## Processing toolbox

The toolbox button on the map, below the 3D button, opens **Processing**: about 85 tools modelled on the QGIS Processing toolbox, with the same options, grouped in collapsible sections and searchable (in Spanish or English, also by the QGIS name). Every layer input lists, in alphabetical order, **all the layers of a suitable geometry type** (for example, an intersection overlay can be a polygon, line or point layer) and can be limited to the layer's **selected features**. Secondary options are folded under *Advanced options*. Tools show their progress and can be cancelled.

Results are written to a **new layer** (in the CRS of the input layer, keeping Z) that becomes the active one and can be styled, edited or downloaded like any other; you can type its name or leave it automatic ("Tool · input layer"). Selection tools change the selection instead, statistics tools show a **table** that can be downloaded as CSV, and *Eliminate selected polygons* edits the layer itself in one undo step. Distances are in metres.

**Geoprocessing**

- **Buffer** — fixed distance or distance from a field (negative shrinks polygons), segments per quarter circle, end cap style (round, flat, square), join style (round, miter with miter limit, bevel), dissolve result and keep disjoint parts separate.
- **Clip**, **Difference** — the part of each feature inside / outside the other layer (difference with lines or points only removes features of the same or lower dimension, as in QGIS). Lines are cut exactly at the border, with Z interpolated.
- **Intersection** — the shared pieces with the attributes of both layers; the result has the lower dimension (polygons × lines give lines, anything × points gives points). Fields to keep from each layer and a prefix for the overlay fields (a repeated name otherwise gets `_2`).
- **Union** — with an overlay, both polygon layers split where they overlap; without one, the overlaps within the layer itself are split.
- **Symmetric difference**, **Dissolve** (by fields, keeping the first feature's attributes, with disjoint parts separate and an optional count), **Convex hull** (per feature or for the whole layer, with area and perimeter), **Eliminate selected polygons** (into the neighbour with the longest shared border, the largest or the smallest).

**Geometry**: centroids and point on surface (optionally per part), extract vertices (with index, part, distance and angle), extract specific vertices (`0,-1`…), explode lines, multipart to singleparts, collect geometries, polygons to lines, lines to polygons, reverse line direction, merge lines, simplify (Douglas-Peucker distance, snap to grid or Visvalingam area), smooth (iterations, offset, maximum angle), densify by count or by interval, remove duplicate vertices (tolerance, Z), delete holes (minimum area), bounding boxes, oriented minimum bounding box, minimum enclosing circle, minimum bounding geometry (per field: envelope, oriented rectangle, circle or convex hull), fix geometries, add geometry attributes (layer CRS or ellipsoidal), Voronoi polygons (extent buffer), Delaunay triangulation, concave hull (threshold, holes, single part), points along geometry (distance, start and end offsets), split lines by maximum length, line substring, offset lines, translate (X, Y, Z), rotate (around each feature or the layer centre), set Z value (fixed or from a field), drop Z values, extract layer extent, polygonize and split with lines.

**Analysis**: join attributes by location (intersects, contains, equals, touches, overlaps, within, crosses, disjoint; one-to-many, first match or largest overlap; fields to add, discard non-matching, prefix), join attributes by location (summary) with count, unique, empty, filled, min, max, range, sum, mean, median, standard deviation, coefficient of variation, minority, majority, quartiles, IQR and text lengths, join attributes by nearest (number of neighbours, maximum distance, distance and nearest point coordinates), join attributes by field value, count points in polygon (weight field, distinct classes), sum line lengths, distance to nearest hub (points or lines, metres or kilometres), shortest line between features (to the nearest point or the centroid, neighbours, maximum distance), line intersections, mean coordinates (weight, unique ID), hub lines, nearest neighbour analysis, basic statistics for fields, statistics by categories, list unique values, K-means clustering and DBSCAN clustering (DBSCAN* option).

**Set Z from surface** (in *Geometry*) gives the vertices of the selected features, or of whole layers, the height of the ground:

- **Surface:** a [terrain model loaded from a file](#your-own-terrain-model-dem) (GeoTIFF/COG or ASC, such as the 2 m LiDAR DEM), the Spanish IGN elevation model (5 m or 25 m, only in Spain), the world relief tiles of the 3D view, or a **triangulation of your own map data**: the 3D layers you choose (contour lines, spot heights, platforms…), each one optionally limited by a **condition** on its attributes, for example `tipo = 'explanada'` to use only the platforms stored in the buildings layer. Their segments are kept as **breaklines** (triangle edges follow them; a checkbox per layer turns it off, for example for scattered spot heights). Triangles with a side longer than the chosen maximum are dropped, and where the triangulation does not reach you can fall back to one of the elevation models.
- **Terrain configurations:** the list of layers and conditions is saved by name in the browser (*New*, *Edit*, *Delete*), so next time you just pick it; *Export* and *Import* move them between browsers as a JSON file. You can also triangulate a list of layers just for one run, and save it as a configuration later. While you write a condition, the number of features it matches (or the error) is shown below it. Conditions use SQL syntax: `= <> < > <= >=`, `AND`, `OR`, `NOT`, `IN (…)`, `LIKE`/`ILIKE` with `%` and `_`, `IS [NOT] NULL` and `BETWEEN`.
- **Options:** a height to add (for example the height of a pipe above the ground), only vertices without elevation (or with the layer's default Z), and the result: **change the layer itself** (3D layers, one undo step) or **create a 3D copy** (also for 2D layers). Under *Advanced options*, the triangulation can be added as a layer of 3D triangles to check it.
- **Vertices:** by default none are added or removed; only the elevation of the existing ones changes. Vertices outside the surface keep their elevation, and the final message says how many.
- **Follow the terrain between vertices** (under *Advanced options*, off by default): adds vertices along each segment where the ground changes slope, so that a long segment does not cut through a hill or float over a valley. With a triangulation they go where the segment crosses triangle edges; with an elevation model, one sample per cell (5 m, 25 m, or a tile pixel for the world relief). Added vertices that stay within 10 cm of the straight line between their neighbours are dropped, and the drawn vertices are always kept. Only segments whose two ends are being set are followed. The final message says how many vertices were added. Features used as terrain are not changed if they are also among the ones being set.

**Selection**: select and extract by location, within a distance, by attribute (=, ≠, >, ≥, <, ≤, begins with, contains, does not contain, is empty, is not empty; text compared ignoring case and accents) and at random (number or percentage, optional seed). Selection tools create a new selection, add to it, remove from it or select within it.

**Creation**: create grid (points, lines, rectangles, diamonds or hexagons over the map view or a layer extent, with horizontal and vertical spacing and overlay, in an automatic UTM zone or a chosen CRS), random points in an extent, in polygons (count or count field) and on lines (minimum distance, seed), regular points (spacing, inset, random offset) and points to path (order and group fields, closed path).

**Layer management**: merge vector layers, split vector layer by a field, reproject layer, delete duplicate geometries, add autoincremental field (start, groups, sort order), drop fields, retain fields and order by field.

Set Z from surface is `runProcess('setzfromsurface', { TARGET, INPUT, SURFACE, CONFIG, ROWS, MAX_EDGE, FALLBACK, OFFSET, ONLY_MISSING, OUTPUT, TRIANGLES })`; the configurations are handled with `getTerrainConfigs`, `saveTerrainConfig`, `deleteTerrainConfig`, `exportTerrainConfigs` and `importTerrainConfigs` (stored in `localStorage`, or wherever the `terrainConfigs` option says), and `countWhere(layer, where)` checks a condition.

From code: `await editor.runProcess('intersection', { INPUT: zones.id, OVERLAY: { layer: pipes.id, selectedOnly: true }, PREFIX: 'b_' }, { signal, onProgress, name })` takes the QGIS parameter names (layers as ids, extents as `'view'`, a layer id or `[west, south, east, north]`) and returns the created layers, the new selection count or the report (or `null` if it was cancelled or could not run). `ALGORITHMS` lists every tool with its parameters, so a custom interface can build its own forms; the functions behind them work without a map on plain feature lists (`processing.joinByLocation`, `processing.createGrid`, `intersectLayers`…).

## AI assistant

The **Assistant** button (next to place search; on a phone, under *Processing*) opens a chat where you ask for operations in plain language, for example *"select the parcels larger than 1 ha"*, *"fill the `use` field with 'urban' in the selected ones"* or *"buffer the pipes 5 m"*. The assistant reads the layers, fields and selection, and acts through the same operations as the interface; every change is one undo step (and it can undo itself).

**Settings** (gear button): choose the provider, the API key and the model. Supported providers: Anthropic (Claude), OpenAI, Google Gemini, OpenRouter, OpenCode Go (subscription) and OpenCode Console (pay per use), Ollama and LM Studio (local, no key) and any OpenAI-compatible API (custom URL). With OpenCode every text model is used through its OpenAI-compatible API; its free models only work inside the OpenCode app and are not listed. OpenCode does not accept chat requests from browsers, so it needs the CORS proxy (`wms-proxy`); the public demo has one. *See models* lists the models of the provider so you can pick any of them; models that cannot use tools are flagged, since the assistant needs them. The key is stored only in this browser (`localStorage`) and sent only to the chosen provider; *Forget key* removes it.

**Confirmation:** deleting features, a layer or a layer group and saving to the source (PostGIS, OGC API Features) always ask first; other edits ask when they affect more features than the configured number (50 by default). The tool card shows what will change, with *Cancel* and *Apply*.

What it can do:

- **Data:** describe the map, read features and attributes, select by conditions on fields, area or length (new, add, remove, within the selection), select connected networks, set attributes (fixed values, measures, copies of other fields), add fields, delete features, copy and paste features between layers (with field mapping), undo and redo.
- **Layers:** create, rename, remove, reorder, lock and unlock layers, set the active layer and its default Z; show and hide layers, groups and image layers; create, rename, fill, move, zoom to and remove layer groups.
- **Style:** colours, opacity, line width and dash, point size, thematic maps by categories or ranges (classes, method and colour ramp), labels (text template from fields, size, colours, halo, bold/italic, position) and the scale ranges of the layer and its labels.
- **Quality:** run the validation, list the issues by rule, layer or severity, apply the automatic fixes, choose the option of overlaps and gaps, ignore issues and show one on the map; change tolerances and enabled rules, the topology rules (which layers connect, node tolerance, nodes at crossings) and snapping.
- **Services and map:** search the service catalogue and add WMS/WMTS layers or OGC API Features collections from a URL; change opacity, order, name or remove image layers; change the basemap, zoom to or lock a scale; find places (and add them as a point); query a point (features there, image layer information and the Spanish cadastre) and load a cadastre parcel.
- **Drawing:** it draws new features from coordinates (taken from other features, a place search, the GPS or a point you tap) and parametric shapes in metres: rectangles (width × height, rotated), squares, circles, regular polygons and lines by length and bearing, at one point or one on each selected feature (*"a 5 m circle on each hydrant"*), copying fields from them if you ask. In a line layer shapes are drawn as outlines. New features take the Z of the point they are placed on (or the layer's default Z), get their nodes at crossings when *Nodes at crossings* is on, and are selected; each request is one undo step.
- **"Here":** when you say *here* or *this point*, the assistant asks you to tap the map: a banner shows what to tap, with *Cancel* (on a phone the chat steps aside meanwhile). The tap snaps to vertices and edges like drawing does, and the selection is not changed.
- **Seeing the map:** with a model that understands images, the assistant can look at the map: it takes a picture of the current view from above (basemap or orthophoto, image layers and visible layers) with a numbered grid, and the chat shows it as a thumbnail (tap to enlarge). It uses it to answer questions about what is visible and to **draw what it sees**, for example *"draw the buildings of this block"* over an orthophoto: the outlines are placed on the map as they were in the picture even if you move the map meanwhile, corners closer than the snapping tolerance join existing vertices, and building corners are squared (not for natural shapes such as fields or ponds). For objects that stand out in the image (buildings, ponds, pools, fields) it can instead **cut them out** with the same model as the *Cut out from image* tool, giving just one point inside each one: the outlines follow the image far more closely than when it traces them. Gemini and Qwen models are asked for positions on the 0–1000 scale they were trained with (the grid is labelled that way for them) and the editor converts them; other models use pixels. Zoom in close enough first (about 0.3 m per pixel or less for buildings); then ask it to look again to check and fix what it drew. Each picture is sent to the provider and costs tokens; older pictures are removed from the conversation when the provider allows it (with Claude models that reason step by step they stay, and the provider's cache makes repeating them cheaper). With models that cannot see images these abilities are not offered.
- **Geometry:** on the selection, offset, buffer, orthogonalize, move by distance and bearing, rotate, scale, replace the shape of one feature (keeping its attributes and photos), simplify, densify, points along lines, centerline, reverse lines and merge. If you prefer to draw by hand, it activates the right tool (draw, vertices, split, rotate, measure…) or the GPS and tells you what to tap.
- **Processing:** list and run any tool of the processing toolbox with its options.
- **Terrain:** create, change, list and delete the terrain configurations of *Set Z from surface* (it checks each condition and tells you how many features match), and run the tool with a configuration, a list of layers or an elevation model.
- **Export:** it prepares the file of a layer, a layer group or the validation report (format, CRS, only changes, photos) and the chat shows a *Download* button; nothing is saved until you tap it.

Answers are shown with their formatting (bold, lists, tables, code). The **×** in the message box clears it. While it works, a line at the end of the chat says what it is doing (thinking, writing, preparing or running a tool, waiting for your confirmation) with an animation and the time elapsed; long processes show a progress bar. With the panel closed (its conversation is kept) the Assistant button pulses while it works and keeps a dot when it has finished. When each request is finished, a small line under the answer shows how long it took, the tokens used (input, of which cached, and output, added up over all the calls to the model it needed) and the number of calls; some providers do not report tokens, and then only the time is shown.

The conversation lasts while the page is open; *New chat* clears it, and *Stop* interrupts the current answer. When a provider does not allow browser requests (CORS), the request is retried through the CORS proxy (`wms-proxy`), which must allow the provider host. The assistant can be hidden by leaving `assistant` out of `ui`.

From code, `AssistantSession`, `createProvider` and `assistantHost(editor, { catalog })` build the same chat for your own interface.

### Voice dictation

With the assistant configured, the attribute form has a **Dictate** button: describe the feature out loud (*"holm oak, twelve metres, healthy"*) and the AI fills in the fields. Field names may be abbreviated or in another language; numbers, yes/no and dates are converted to the field type, and text values reuse the spelling already used in the layer. A line under the button shows what was understood and how many fields were filled; the filled fields are highlighted and *Undo* reverts the whole dictation in one step (it is also a single entry in the undo history). The photo field is never dictated.

Three ways to turn voice into values, chosen in *Settings → Voice dictation* (*Automatic* picks the first one available, in this order):

- **Audio to the model**: the recording goes straight to models that understand audio (Gemini, OpenAI audio models, Voxtral…; OpenRouter says which ones do).
- **Provider transcription**: the recording is transcribed with the provider's speech-to-text model (`gpt-4o-mini-transcribe` for OpenAI; any model name for OpenAI-compatible APIs that offer `/audio/transcriptions`) and then interpreted by the chat model.
- **Browser speech recognition**: the browser listens and shows the text live. It needs a connection and the browser may send the voice to Google or Apple servers.

The assistant chat has a **microphone** next to *Send* that uses the same way: tap it, speak, and tap it again to finish. The text is written into the message box (after anything already typed) without sending it, so you can check it first; *Cancel* in the line above leaves the message as it was, and sending while still dictating stops the dictation. Setting dictation to *Off* hides both microphones.

Recordings stop after 60 s. When no way is available (for example Anthropic, which accepts neither audio nor transcription, in a browser without speech recognition) the button is shown greyed out and the settings say why. Without a connection, recordings made with the first two ways wait in the browser (IndexedDB) and are processed when the connection comes back; the form shows how many are pending and a message tells which fields were filled.

## On a phone

- Tapping adds vertices. While drawing, a bar shows **Finish**, **Remove vertex** and **Cancel** (instead of double-click, Enter, Backspace and Esc), and the **90°** button for orthogonal drawing (instead of Shift).
- With *Select*, tap a feature and then one of its vertices to drag it or delete it with **Delete vertex**.
- **Add to selection** (in the menu of the arrow next to *Select*) replaces Shift: each tap adds or removes a feature, and dragging draws a selection rectangle.
- Handles are larger and snapping and selection tolerances are doubled on touch screens.
- On narrow screens the layers panel starts collapsed and the attributes of the selected feature open in a collapsible bottom sheet.
- With the GPS on, points and vertices can be taken at your position and lines recorded while walking (see [Field capture](#field-capture-gps)).
- The GPS button and the map scale sit at the bottom right, just above the attribution; the AI assistant button is under *Processing* and the assistant opens as a bottom sheet (the × closes it and keeps the conversation).

## Keyboard shortcuts

| Key | Action |
|---|---|
| V · P · L · G · M · E · R · I | Select · Point · Line · Polygon · Move · Vertex table · Measure · WMS/WMTS information (P, L and G only when the active layer has that type) |
| Ctrl+C · Ctrl+V | Copy the selection · Paste into the active layer |
| S | Toggle snapping |
| T | Toggle topological editing (shared vertices) |
| Ctrl+Z · Ctrl+Y (Ctrl+Shift+Z) | Undo · Redo |
| Delete / Backspace | Delete the selection (while drawing: remove the last vertex) |
| Enter · double-click | Finish line or polygon |
| Esc | Cancel drawing or dragging · clear the selection |
| Shift+click · Shift+drag | Add to the selection · Rectangle selection |
| Shift while drawing | Orthogonal segment (90° to the previous one) |
| Alt+click on a vertex | Delete the vertex |

## Languages

The interface is available in **English** and **Spanish**. By default it follows the browser language, falling back to English. To set it:

- Web Component: `<map-editor lang="en">` (can be changed at any time: `el.lang = 'es'`).
- Angular: the `lang` input of `<me-map-editor>` or `provideMapEditor({ lang: 'en' })`.
- React and Vue: the `lang` prop of `<MapEditorView>`.
- Core: `setLocale('en')`; `t(key, params)` translates, `detectLocale()` picks the browser language and `i18nEvents.on('locale-changed', …)` reports changes.

Everything produced by the core is translated too: warnings, errors, reasons why a tool or action is disabled, bottom-bar instructions, validation rules and issues, basemap names, undo labels and length/area formats. When switching language, validation issues and instructions are regenerated; messages already shown do not change. The validation CSV report uses the active language (headers included); the GeoJSON report keeps its field names so other programs can read it the same way.

Other languages or custom texts can be added with `registerMessages('fr', { … })` (the interface keys are in `packages/web-component/src/i18n/`, the core keys in `packages/core/src/messages/`). Plurals follow each language's `Intl.PluralRules` and numbers are formatted with `Intl`.

## Known limitations

- Editing is done on the flat footprint: the 3D view is for viewing, and vertices cannot be dragged in height (use the vertex table or the Z fields).
- WMS and WMTS layers can only be shown when the service offers them in Web Mercator.
- Terrain models are read whole into memory (up to about 60 million cells in total, reduced beyond that); LiDAR point clouds (LAZ) are not read: use the DEM derived from them.
- ED50 is transformed with approximate parameters (±1–2 m); centimetre accuracy needs the NTv2 grid.
- Layer autosave serialises every layer on each save (debounced 1.5 s). With layers of hundreds of thousands of features, disable it or provide your own `SessionStorage`.
- Photos live in the browser where they were taken until the layer is exported with them; another device or browser only sees their paths. Browser storage has a quota (usually a share of the free disk space).
- GPS capture uses the browser location, so its accuracy is that of the device (typically 3–10 m on a phone); there is no support for external RTK receivers. Recording stops if the screen turns off or the browser goes to the background.
- The `tile.openstreetmap.org` usage policy does not allow heavy use: in production, set `osm-tile-url` to your own tile provider.
