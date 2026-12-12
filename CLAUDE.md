# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Working with the owner

- Talk to the owner in **Spanish**. Code, comments, UI text (Spanish is the reference language; English translations alongside) and commit/PR text are in Spanish too. The README is in **English**, written for users of the editor (no development phases or internal details).
- The owner usually tests on a **phone**: every UI change must work on a narrow touch screen (see `apps/demo/e2e/mobile.spec.ts`). The owner cannot approve permission prompts from the phone.
- **One PR per delivery.** If two changes are requested, open two PRs (the second after the first is merged when they share the branch).
- Commits and PRs must **not** include a `Claude-Session:` line nor "Generated with Claude Code". A `Co-Authored-By` trailer is fine.
- After opening a PR, watch it and send a **push notification** when its CI finishes (pass or fail). After a merge, watch the `pages.yml` run for the merge commit and notify when the deployment finishes.
- Project skills in `.claude/skills/`: `/entrega` (full PR cycle: checks, docs, commit and push, PR, CI watch, post-merge deploy watch and branch reset) and `/propuesta` (explain a large feature, with cases, Z handling, what is left out and closed questions, before writing code).
- Do not run prettier with its default config (the repo has none; the code is hand-formatted, long lines are normal).
- Do not change how the PostGIS connector download link is built in the web component.
- Snapping/topology phase 2 in progress (see `topology/`): shared vertex editing, noding at crossings (also under drawn/moved points) and the «crossing without node», «dangle» and «point off line» validation rules done. Agreed order for the rest: Z connectivity (rule «node with different Z» + highlight the connected network), then polygon gaps/overlaps, then decide whether declared rules between layers («ends of A must touch B») are still needed.

## Commands

Node 22, pnpm 10. Everything runs from the repo root.

```bash
pnpm install
pnpm build        # packages/**: core (tsc) → web-component (vite + tsc) → angular (ng-packagr), react and vue (tsc)
pnpm typecheck    # packages, demo, proxy, connector, catalog
pnpm test         # Vitest: core, react, vue, proxy, connector, catalog
pnpm dev          # demo at http://localhost:5173 (from sources, hot reload)
pnpm e2e          # builds the demo and runs Playwright against `vite preview` (:4173)
```

- One unit test file: `cd packages/core && npx vitest run test/centerline.test.ts` (same in `catalog/`, `proxy/`, `connector/`; add `-t "name"` for one test).
- One e2e test: `cd apps/demo && pnpm build && npx playwright test e2e/editor.spec.ts -g "Ejes de" --trace off`. Playwright runs against the **built** demo, so rebuild after changing code. The whole e2e suite takes ~6–7 min (one worker); run it in the background.
- `packages/web-component` and `apps/demo` typecheck against `packages/core/dist`: after changing core's public API run `pnpm --filter @map-editor/core build` first.
- Connector tests against a real database need `MAP_EDITOR_PG_TEST=postgres://…` (CI starts a PostGIS service); without it they are skipped.
- Catalog: `pnpm --filter map-editor-catalog collect` (full harvest, ~1 h) or `collect --check` (only new entries of `catalog/sources.json`).
- CI (`.github/workflows/ci.yml`): job `build-test` (build → typecheck → test → Angular, React and Vue demo builds) in parallel with `e2e`, split into 3 shards (`--shard=n/3`, `fullyParallel` so tests, not files, are distributed: keep e2e tests independent of each other). A new push to a PR cancels its previous run; changes to only `.md`/`docs/` skip CI.

## Architecture

Monorepo (pnpm workspaces): `packages/core`, `packages/web-component`, `packages/angular`, `packages/react`, `packages/vue`, `apps/demo`, `apps/angular-demo`, `apps/react-demo`, `apps/vue-demo`, `proxy`, `connector`, `catalog`. Design notes and decisions: `docs/ANALISIS.md`. User-facing behaviour of every feature is documented in `README.md`, in English (keep it updated with each feature).

### `@map-editor/core` (headless)

- `editor.ts` — `MapEditor`, the facade used by every UI: owns the MapLibre map, layers, selection, tools, raster (WMS/WMTS) layers, autosave and all high-level operations (`applyEdit`, `createLayer`, `centerlineSelection`, `identify`, …). It emits typed events (`EditorEvents`: `selection-changed`, `features-changed`, `tool-changed`, `raster-layers-changed`, `feature-info`, `message`, …); UIs re-render from those events only.
- `store/store.ts` — `FeatureStore`: features per layer with status (original / new / modified / deleted) and undo/redo. Every edit goes through `store.transact(label, tx => …)`; geometry tools use `editor.applyEdit({ label, add, update, remove })`, which is one undoable step and selects the result.
- `tools/` — interactive tools (`select`, draw, move, vertices, rotate/scale, cut, measure, info…) implementing a common interface and talking to the editor through `ToolContext`. Pointer events carry `addKey` (Shift **or** the "Añadir a la selección" mode) separate from `shiftKey` (angle/scale snapping).
- `edit/` — pure geometry operations (offset, buffer, centerline, merge, cut, split…), computed in Web Mercator metres with latitude scale correction; `planar.ts` wraps `polygon-clipping`.
- CAD tools: pure functions in `edit/cad.ts` (orthogonalize, fillet, extend/trim, simplify/densify, mirror, rectangle/circle, points along; errors are `CadError` with a `CoreKey`), interactive tools in `tools/cad-tools.ts` (`extend-line`, `trim-line`, `fillet`, `mirror`, `draw-rectangle`, `draw-circle`; numeric/toggle fields through `Tool.inputs()`/`setInput`, shown by `<me-edit-actions>`). Orthogonal mode (`setOrthoMode`/Shift) and the perpendicular/parallel guides live in `editor.constrain()`, applied to any tool with `numericAnchor`; the last snapped edge (`refSegment`) is their reference. Selection operations (`orthogonalizeSelection`, `moveSelectionBy`, `pointsAlongSelection`, `simplifySelection`) open from the geometry menu (`<me-cad-dialog>`).
- `io/` — readers/writers (GeoJSON, Shapefile, KML/KMZ, GPX, GeoPackage via sql.js, FlatGeobuf; GDAL-WASM loaded on demand). Files keep their original CRS and Z on round trip (`crs/`). XML parsing uses an injectable parser: in Node tests call `setXmlParser(DOMParser)` from `@xmldom/xmldom`.
- `processing/` — the «Procesos» toolbox. `algorithms.ts` is the registry (`ALGORITHMS`: id, group, params with QGIS names, output kind, `run`); the dialog builds its forms from it and `editor.runProcess(id, values)` resolves layers/fields/extents, runs it and writes memory layers, a selection or a report (eliminate edits in place with `applyEdit`). Implementations: `geoprocessing.ts` (overlay tools, buffer, dissolve, eliminate), `geometry.ts`, `analysis.ts` (joins, analysis, selection, creation, layer management), `stats.ts`; shared pieces in `core.ts` (`Ticker`/`eachTicked`: cooperative, yield every ~30 ms, `AbortSignal`, `onProgress`; `Frame`: local metres) and `geom.ts` (shapes in metres, spatial predicates). Texts: core messages `core.alg.<id>`, `core.param.<NAME>` (override `core.alg.<id>.<NAME>`), `core.enum.<list>.<value>`; `test/processing.test.ts` runs every algorithm with defaults and checks all texts exist.
- `gps/` — field capture: `GpsFix`/`GpsSettings`, weighted averaging, recording filter (`shouldRecord`) and accuracy circle; the editor owns `watchPosition`, follow mode, wake lock while recording and adds positions through `DrawTool.addPosition`. `feature-drawn` (`gps: true`) lets the UI open the quick attribute form.
- `photos/` — feature photos: paths in a text field (`fotos`, `;`-separated, relative `fotos/IMG_….jpg`), blobs in `PhotoStorage` (IndexedDB namespaced by the autosave key, cleared with `discardSession`), resized/encoded with `preparePhoto` per `PhotoSettings` (`maxSize` 2048, `format` `webp`, `quality` 0.85 by default, JPEG fallback when the browser cannot encode WebP; the element remembers them in `localStorage`). `readFiles` returns loose/zipped images in `images`; `exportLayer({ photos: true })` zips data + photos.
- `map/scale.ts` — scale-dependent visibility: `minScale`/`maxScale` (denominators) in `LayerStyle` and `LabelStyle`, applied by the renderer as MapLibre layer zoom ranges for the latitude of the map centre (recomputed on `moveend`; labels take the stricter of both ranges). Scale at 96 dpi; `editor.getScale()`, `setLayerScaleRange`, `scale-changed`. `setScaleLock(scale)` fixes the map min/max zoom to that scale (reapplied on `moveend` for the new latitude); `<me-scale>` shows the scale (editable with padlock only on desktop, `lockable`).
- `topology/config.ts` — topology rules (`TopologyConfig`, nested in `SnapConfig.topology`): which layers form nodes (`rules[layer]`, symmetric, default `['self']`, `[]` = no topology), node tolerance in metres, `enabled` (`T`). The editor finds coincident vertices/edges through the snapper's R-tree (`sharedVertices`, `sharedEdges` in `ToolContext`); `SelectTool` moves, inserts and deletes shared vertices in one transaction, each vertex keeping its own Z. `setLinkSharedVertices(false)` (checkbox in `<me-edit-actions>` when the selection has shared vertices) edits the selected feature alone without touching the rules. Noding at crossings (`topology/noding.ts`: `segmentNodes`, `applyNodeInserts`): tools of `NODING_TOOLS` get a `ToolContext.store` proxy whose `transact` (and `ctx.applyEdit`) runs `nodeTransaction` inside the same transaction when the «Nodos en cruces» checkbox (`setNodeCrossings`, `EditState.nodeCrossings`) is on, then `renderer.flashNodes` highlights the new nodes for 0.5 s. Validation rules between features (`quality/topology.ts`): `missing-node` (reuses `segmentNodes`; crossings at different Z are not nodes) and `dangle` (end short of, or overshooting, another line/polygon outline of a connected layer within `ValidationConfig.dangleDistance`, 1 m; ends far from everything or beside a parallel line are not flagged) and `point-off-line` (a point within that distance of a line/outline without touching it; fix moves it onto the line keeping its Z and inserts the vertex; a point on a segment interior without a vertex is a `missing-node` of the line, regardless of Z). Drawn or moved points (`draw-point` is in `NODING_TOOLS`) insert a vertex in the lines under them (`pointNode`); a line drawn over an existing point does not. The `Validator` gets a `TopologySource` from the editor (connected layers regardless of visibility, the snapper's R-tree, node tolerance), keeps their issues per feature with neighbour dependencies so an edit re-checks the validated features that touched it, and exposes `topologyFix(id)`; `editor.fixIssues` applies those fixes with `applyTopoFix` on working copies (nodes first, then dangles, each recomputed on the current geometry; a dangle fix also inserts the node in the target feature). Pending: Z connectivity at nodes, polygon gaps/overlaps.
- `snapping/`, `quality/` (validation rules with XY/Z tolerances), `persistence/` (IndexedDB autosave/recovery), `map/` (renderer, basemaps).
- `wms/`, `wmts/`, `ogc/` (OGC API Features), `postgis/` (client of the local connector), `catastro/` (Spanish cadastre services), `catalog.ts` (service catalog search).
- Remote requests go direct first and fall back to the CORS proxy (`wmsProxy`) on network/CORS errors.

### `@map-editor/web-component`

Lit 3 `<map-editor>` (`map-editor-element.ts`) plus `components/` (toolbar, geometry menu, dialogs, panels). Components extend `EditorConsumer` (`base.ts`): they receive the editor as a property and list the events in `this.watch` that trigger a re-render. No decorators: use `static properties` + `declare` (must compile with tsc, esbuild and Angular CLI). Dialogs are opened by kind from `map-editor-element.ts`; geometry tools are registered in `geometry-menu.ts` with an availability check from the editor (`get…Availability()` returns the reason they are disabled).

### `@map-editor/angular`

Standalone `<me-map-editor>` wrapper with signals (Angular ≥ 22.2), built with ng-packagr; example in `apps/angular-demo`.

### `@map-editor/react` and `@map-editor/vue`

`<MapEditorView>` for React (≥ 18, `forwardRef`, hooks `useLayers`/`useSelection`/`useEditorEvent`) and Vue 3 (`defineComponent` with a render function, no SFC build; composables of the same names). Both create `<map-editor>` imperatively on mount (options must be set before the map exists), built with plain `tsc`. Unit tests in jsdom with a fake `<map-editor>` (`vi.mock('@map-editor/web-component')`); examples in `apps/react-demo` and `apps/vue-demo` (built in CI).

### Other workspaces

- `apps/demo` — Vite demo published to GitHub Pages on each push to `main` (`pages.yml`). Each PR from a branch of this repo also gets its own demo at `https://cesarargul.github.io/map-editor/pr-<n>/`: `demo-pr.yml` builds it (with `DEMO_PR=<n>`: separate autosave key and «PR #n» in the header) and `pages.yml`, run from `main` via `workflow_run`, stores it in the `gh-pages` branch (rewritten as a single commit), deploys everything (upload and `deploy-pages` in separate jobs: the artifact is not always listed right after uploading) and comments the link on the PR. Closing the PR runs `demo-pr-cierre.yml` (`pull_request` closed, no environment: with `pull_request_target` it ended in `startup_failure`), which removes `pr-<n>/` from `gh-pages`; `pages.yml` then redeploys via `workflow_run` (the `github-pages` environment only accepts runs from `main`). It can also be run by hand with a PR number. Exposes `window.editor` and `window.mapEditorCore` for e2e tests; e2e mock remote services with `page.context().route(...)`. Labels need no glyph server: MapLibre draws them with the device fonts (`map/labels.ts`). Sample data generated by `pnpm --filter demo samples`.
- `proxy/` — Cloudflare Worker CORS proxy for WMS/WMTS/OGC (`GET /?url=<target>&…`), restricted by `ALLOWED_HOSTS` / `ALLOWED_ORIGINS`.
- `connector/` — `map-editor-pg`, a local Node CLI/HTTP bridge between the browser and PostgreSQL/PostGIS (pairing code; binaries via `bun build --compile`, workflow `connector.yml`).
- `catalog/` — harvester for the WMS/WMTS catalog (`apps/demo/public/catalog.json`, one service per line) from `catalog/sources.json` and the IDEE directory. Workflow `catalog.yml` runs every Monday and opens the PR "Catálogo de servicios: actualización automática". Harvest rules: services that answer with an error and never worked are left out; ones that worked are kept with `error`/`failingSince` and retired after 4 weeks; services that cannot be reached (`UnreachableError`: network failure or timeout — many Spanish servers block datacenter IPs) are kept as `unverified` and never retired.

## Environment notes (cloud sessions)

- Outbound network is an allowlist: many map servers (e.g. `sig.asturias.es`, `wms.miteco.gob.es`) are blocked or reset connections from here. Don't conclude a service is broken from a failed request in this environment.
- GitHub: only `gh api` (REST) works; create PRs with `gh api repos/cesarargul/map-editor/pulls --input body.json`, CI status via `commits/{sha}/check-runs`.
