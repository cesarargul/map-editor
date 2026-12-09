import { css, html, nothing, svg } from 'lit';
import type { GeometryKind, LayerInfo, LayerStyle, LineDash } from '@map-editor/core';
import { SUPPORTED_EXTENSIONS } from '@map-editor/core';
import { EditorConsumer } from '../base.js';
import { icons } from '../icons.js';
import { controls, theme } from '../styles.js';

/** Texto comparable: minúsculas y sin tildes (para filtrar «via» y encontrar «Vía»). */
const fold = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

const KIND_LABEL: Record<GeometryKind, string> = { Point: 'Puntos', LineString: 'Líneas', Polygon: 'Polígonos', Mixed: 'Mixta' };

const DASH_LABEL: Record<LineDash, string> = { solid: 'Continuo', dashed: 'Discontinuo', dotted: 'Punteado', dashdot: 'Raya y punto' };
/** Mismo patrón que en el mapa (múltiplos del grosor, con extremos redondeados). */
const DASH: Record<LineDash, number[]> = { solid: [], dashed: [2, 3], dotted: [0, 2], dashdot: [3, 3, 0, 3] };
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
const dashArray = (dash: LineDash, w: number) => DASH[dash].map((d) => d * w).join(' ') || 'none';

/** Símbolo de la capa según su tipo (punto, línea o rectángulo) con su estilo, como en una leyenda. */
function layerSymbol(l: LayerInfo) {
  const st = l.style;
  const w = clamp(st.lineWidth, 0, 4);
  const point = (cx: number, cy: number, r: number) =>
    svg`<circle cx=${cx} cy=${cy} r=${r} fill=${st.color} fill-opacity=${st.opacity} stroke=${st.pointStrokeColor} stroke-opacity=${st.opacity} stroke-width=${clamp(st.pointStrokeWidth, 0, 2.5)} />`;
  const rect = (x: number, y: number, size: number) =>
    svg`<rect x=${x} y=${y} width=${size} height=${size - 2} rx="1" fill=${st.color} fill-opacity=${st.fillOpacity} stroke=${st.strokeColor ?? st.color} stroke-opacity=${st.opacity} stroke-width=${w} stroke-dasharray=${dashArray(st.lineDash, w)} stroke-linecap="round" />`;
  const line = svg`<path d="M2 18 L8 8 L14 15 L20 4" fill="none" stroke=${st.color} stroke-opacity=${st.opacity} stroke-width=${clamp(st.lineWidth, 1, 4)} stroke-dasharray=${dashArray(st.lineDash, clamp(st.lineWidth, 1, 4))} stroke-linecap="round" stroke-linejoin="round" />`;
  const body = {
    Point: point(11, 11, clamp(st.pointRadius, 2, 8)),
    LineString: line,
    Polygon: rect(3, 5, 16),
    Mixed: svg`${rect(2, 2, 12)}${point(15, 15, clamp(st.pointRadius, 2, 5))}`,
  }[l.geometryKind];
  return html`<svg viewBox="0 0 22 22" width="22" height="22" aria-hidden="true">${body}</svg>`;
}

/** Panel de capas: visibilidad, capa activa, estilo, orden, exportar y abrir ficheros. */
export class MeLayerPanel extends EditorConsumer {
  static override properties = { ...EditorConsumer.properties, renaming: { state: true }, creating: { state: true }, filter: { state: true }, styling: { state: true } };
  declare renaming: string | null;
  /** Capa cuyo editor de estilo está abierto. */
  declare styling: string | null;
  declare creating: boolean;
  /** Texto del filtro por nombre (se aplica según se escribe). */
  declare filter: string;

  static override styles = [
    theme,
    controls,
    css`
      :host {
        display: flex;
        flex-direction: column;
        min-height: 0;
        overflow: hidden;
      }
      header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 4px;
        padding: 8px 8px 4px 12px;
      }
      /* Un único scroll para capas, Z por defecto y servicios WMS (en el móvil, con el dedo) */
      .scroll {
        flex: 1 1 auto;
        min-height: 0;
        overflow-y: auto;
        overscroll-behavior: contain;
        touch-action: pan-y;
        -webkit-overflow-scrolling: touch;
      }
      ul {
        list-style: none;
        margin: 0;
        padding: 4px;
      }
      li {
        display: grid;
        /* Fila 1: visibilidad, color y nombre (puede ocupar varias líneas). Fila 2: acciones. */
        grid-template-columns: auto auto minmax(0, 1fr);
        align-items: center;
        gap: 4px 6px;
        padding: 4px 6px;
        border-radius: 6px;
        border: 1px solid transparent;
      }
      li.active {
        border-color: var(--me-primary);
        background: color-mix(in srgb, var(--me-primary) 8%, transparent);
      }
      .name {
        cursor: pointer;
        white-space: normal;
        overflow-wrap: anywhere;
        line-height: 1.3;
        min-width: 0;
      }
      .name input {
        width: 100%;
      }
      .name small {
        display: block;
        color: var(--me-fg-muted);
        font-size: 11px;
        white-space: normal;
      }
      button.symbol {
        padding: 3px;
        line-height: 0;
        border-color: var(--me-border);
      }
      button.symbol[aria-expanded='true'] {
        border-color: var(--me-primary);
      }
      .style {
        grid-column: 1 / -1;
        display: grid;
        grid-template-columns: auto minmax(0, 1fr) auto;
        align-items: center;
        gap: 6px 8px;
        padding: 8px;
        margin: 2px 0;
        border-radius: 6px;
        background: var(--me-bg-alt);
      }
      .style label {
        display: contents;
      }
      .style input[type='color'] {
        width: 40px;
        height: 28px;
        padding: 0;
        border: 1px solid var(--me-border);
        border-radius: 4px;
        background: none;
        justify-self: start;
      }
      .style input[type='range'],
      .style select {
        width: 100%;
        min-width: 0;
      }
      .style output {
        min-width: 3.5em;
        text-align: right;
        font-variant-numeric: tabular-nums;
        color: var(--me-fg-muted);
      }
      .style .close {
        grid-column: 1 / -1;
        justify-self: end;
      }
      .actions {
        grid-column: 1 / -1;
        display: flex;
        flex-wrap: wrap;
        justify-content: flex-end;
        gap: 2px;
      }
      .actions button {
        padding: 6px;
      }
      .actions button.save:not(:disabled) {
        color: var(--me-primary);
        border-color: var(--me-primary);
      }
      .actions svg {
        width: 18px;
        height: 18px;
      }
      .empty {
        padding: 12px;
        text-align: center;
      }
      header .tools {
        display: flex;
        flex-wrap: wrap;
        justify-content: flex-end;
      }
      .create {
        display: flex;
        gap: 4px;
        padding: 0 8px 8px;
        flex-wrap: wrap;
      }
      input[type='file'] {
        display: none;
      }
      .filter {
        position: relative;
        padding: 0 8px 6px;
      }
      .filter input {
        width: 100%;
        padding-right: 34px;
        -webkit-appearance: none;
        appearance: none;
      }
      .filter input::-webkit-search-cancel-button {
        display: none;
      }
      .filter .clear {
        position: absolute;
        right: 10px;
        top: 50%;
        transform: translateY(calc(-50% - 3px));
        padding: 4px;
        color: var(--me-fg-muted);
      }
      .filter .clear svg {
        width: 16px;
        height: 16px;
      }
      h4.sub {
        margin: 6px 12px 2px;
        font-size: 11px;
        font-weight: 600;
        color: var(--me-fg-muted);
        text-transform: uppercase;
        letter-spacing: 0.04em;
      }
      .wms-icon svg {
        width: 18px;
        height: 18px;
        color: var(--me-fg-muted);
      }
      .actions input[type='range'] {
        width: 90px;
        margin-right: auto;
      }
      img.legend {
        grid-column: 1 / -1;
        max-width: 100%;
        justify-self: start;
        background: #fff;
        border-radius: 4px;
      }
      .defz {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 0 12px 10px;
        color: var(--me-fg-muted);
      }
      .defz input {
        width: 7em;
      }
    `,
  ];

  constructor() {
    super();
    this.renaming = null;
    this.styling = null;
    this.creating = false;
    this.filter = '';
    this.watch = ['raster-layers-changed', 'layers-changed', 'active-layer-changed', 'features-changed'];
  }

  override render() {
    const ed = this.editor;
    if (!ed) return html``;
    const layers = ed.getLayers().slice().reverse();
    const active = ed.getActiveLayerId();
    const q = fold(this.filter.trim());
    const shown = q ? layers.filter((l) => fold(l.name).includes(q)) : layers;
    return html`
      <header>
        <h3>Capas${q ? ` (${shown.length} de ${layers.length})` : ''}</h3>
        <!-- Un botón por cada forma de añadir capas -->
        <div class="tools">
          <button class="icon" title="Nueva capa" aria-label="Nueva capa" @click=${() => (this.creating = !this.creating)}>${icons.plus}</button>
          <button class="icon" title="Abrir archivos" aria-label="Abrir archivos" @click=${() => this.renderRoot.querySelector<HTMLInputElement>('input[type=file]')!.click()}>${icons.upload}</button>
          <button class="icon" title="Añadir servicio WMS" aria-label="Añadir servicio WMS" @click=${() => this.fire('me-open-wms')}>${icons.globe}</button>
          <button class="icon" title="Añadir servicio WMTS" aria-label="Añadir servicio WMTS" @click=${() => this.fire('me-open-wmts')}>${icons.tiles}</button>
          <button class="icon" title="Servicio OGC API Features" aria-label="Servicio OGC API Features" @click=${() => this.fire('me-open-ogc')}>${icons.cloud}</button>
          <button class="icon" title="Base de datos PostGIS" aria-label="Base de datos PostGIS" @click=${() => this.fire('me-open-postgis')}>${icons.database}</button>
          <button class="icon" title="Catálogo de servicios" aria-label="Catálogo de servicios" @click=${() => this.fire('me-open-catalog')}>${icons.catalog}</button>
        </div>
        <input type="file" multiple accept=${SUPPORTED_EXTENSIONS.map((e) => '.' + e).join(',')} @change=${this.onFiles} />
      </header>
      ${this.creating
        ? html`<div class="create">
            ${(['Point', 'LineString', 'Polygon'] as const).map(
              (k) => html`<button class="outline" @click=${() => this.create(k)}>${KIND_LABEL[k]}</button>`,
            )}
          </div>`
        : nothing}
      ${layers.length ? this.renderFilter() : nothing}
      <div class="scroll">
        ${layers.length && !shown.length ? html`<p class="empty muted">Ninguna capa coincide con «${this.filter.trim()}».</p>` : nothing}
      ${shown.length
        ? html`<ul>
            ${shown.map((l) => {
              const i = layers.indexOf(l);
              return this.renderLayer(l, l.id === active, i === 0, i === layers.length - 1);
            })}
          </ul>`
        : layers.length
          ? nothing
          : html`<p class="empty muted">Arrastra aquí ficheros GeoJSON, Shapefile (.zip), KML, GPX, GeoPackage o FlatGeobuf, o usa los botones de arriba: nueva capa, abrir archivos, servicio WMS o WMTS, OGC API Features, base de datos PostGIS o catálogo de servicios.</p>`}
        ${this.renderDefaultZ(layers.find((l) => l.id === active))} ${this.renderRasters(q)}
      </div>
    `;
  }

  /** Servicios WMS y WMTS: imágenes por debajo de las capas vectoriales (la de arriba de la lista, encima). */
  private renderRasters(q: string) {
    const ed = this.editor!;
    const all = ed.getRasterLayers().slice().reverse();
    const rasters = q ? all.filter((r) => fold(r.title).includes(q)) : all;
    if (!rasters.length) return nothing;
    return html`<h4 class="sub">Servicios WMS / WMTS</h4>
      <ul class="rasters">
        ${rasters.map(
          (r) => {
            // «WMS» o «WMTS» en textos y etiquetas
            const k = r.kind.toUpperCase();
            return html`<li data-raster=${r.id} data-kind=${r.kind}>
            <button class="icon" title=${r.visible ? 'Ocultar' : 'Mostrar'} aria-label=${r.visible ? `Ocultar capa ${k}` : `Mostrar capa ${k}`} @click=${() => ed.updateRasterLayer(r.id, { visible: !r.visible })}>
              ${r.visible ? icons.eye : icons.eyeOff}
            </button>
            <span class="wms-icon" aria-hidden="true">${r.kind === 'wmts' ? icons.tiles : icons.globe}</span>
            <div class="name" title=${`${r.title} · ${r.serviceTitle ?? ''}`}>
              ${r.title}
              <small>${k} · ${r.serviceTitle ?? new URL(r.kind === 'wms' ? r.url : r.template).hostname}${r.useProxy ? ' · a través del proxy' : ''}</small>
            </div>
            <div class="actions">
              <input
                type="range"
                min="0"
                max="1"
                step="0.05"
                .value=${String(r.opacity)}
                title=${`Opacidad ${Math.round(r.opacity * 100)} %`}
                aria-label=${`Opacidad de la capa ${k}`}
                @input=${(e: Event) => ed.updateRasterLayer(r.id, { opacity: Number((e.target as HTMLInputElement).value) })}
              />
              <button title="Subir" aria-label=${`Subir capa ${k}`} ?disabled=${all.indexOf(r) === 0} @click=${() => ed.moveRasterLayer(r.id, 1)}>${icons.up}</button>
              <button title="Bajar" aria-label=${`Bajar capa ${k}`} ?disabled=${all.indexOf(r) === all.length - 1} @click=${() => ed.moveRasterLayer(r.id, -1)}>${icons.down}</button>
              ${r.bbox ? html`<button title="Zoom a la capa" aria-label=${`Zoom a la capa ${k}`} @click=${() => ed.zoomToRasterLayer(r.id)}>${icons.zoom}</button>` : nothing}
              <button title="Quitar capa" aria-label=${`Quitar capa ${k}`} @click=${() => ed.removeRasterLayer(r.id)}>${icons.close}</button>
            </div>
            ${r.legendUrl && r.visible ? html`<img class="legend" src=${r.legendUrl} alt=${`Leyenda de ${r.title}`} loading="lazy" />` : nothing}
          </li>`;
          },
        )}
      </ul>`;
  }

  /** Filtro por nombre, siempre visible; se aplica según se escribe. */
  private renderFilter() {
    return html`<div class="filter" role="search">
      <input
        type="search"
        placeholder="Filtrar capas por nombre"
        aria-label="Filtrar capas por nombre"
        enterkeyhint="search"
        autocomplete="off"
        .value=${this.filter}
        @input=${(e: Event) => (this.filter = (e.target as HTMLInputElement).value)}
        @keydown=${(e: KeyboardEvent) => {
          if (e.key === 'Escape' && this.filter) {
            e.stopPropagation();
            this.filter = '';
          }
        }}
      />
      ${this.filter
        ? html`<button
            class="icon clear"
            title="Limpiar el filtro"
            aria-label="Limpiar el filtro"
            @click=${() => {
              this.filter = '';
              this.renderRoot.querySelector<HTMLInputElement>('.filter input')?.focus();
            }}
          >
            ${icons.close}
          </button>`
        : nothing}
    </div>`;
  }

  /** Cota de los vértices nuevos que no se enganchan a nada (solo en la capa activa si es 3D). */
  private renderDefaultZ(layer: LayerInfo | undefined) {
    if (!layer?.source.hasZ || !layer.editable) return nothing;
    return html`<label class="defz" title="Z de los vértices nuevos que no se enganchan a ningún elemento con cota">
      Z por defecto
      <input
        type="number"
        step="any"
        aria-label="Z por defecto de los vértices nuevos"
        .value=${String(layer.defaultZ)}
        @change=${(e: Event) => {
          const v = Number((e.target as HTMLInputElement).value);
          if (Number.isFinite(v)) this.editor!.updateLayer(layer.id, { defaultZ: v });
        }}
      />
    </label>`;
  }

  private renderLayer(l: LayerInfo, active: boolean, top: boolean, bottom: boolean) {
    const ed = this.editor!;
    const count = ed.store.featureCount(l.id);
    const ch = ed.store.changeSummary(l.id);
    const pending = ch.new + ch.modified + ch.deleted;
    const crs = l.source.crs + (l.source.crsGuessed ? ' (supuesto)' : '');
    return html`<li class=${active ? 'active' : ''}>
      <button class="icon" title=${l.visible ? 'Ocultar' : 'Mostrar'} aria-label=${l.visible ? 'Ocultar capa' : 'Mostrar capa'} @click=${() => ed.setLayerVisible(l.id, !l.visible)}>
        ${l.visible ? icons.eye : icons.eyeOff}
      </button>
      <button
        class="symbol"
        title="Estilo de la capa"
        aria-label="Estilo de la capa"
        aria-expanded=${this.styling === l.id ? 'true' : 'false'}
        @click=${() => this.toggleStyle(l.id)}
      >
        ${layerSymbol(l)}
      </button>
      <div class="name" title="${l.name} · ${crs}${l.source.hasZ ? ' · 3D' : ''}" @click=${() => ed.setActiveLayer(l.id)} @dblclick=${() => (this.renaming = l.id)}>
        ${this.renaming === l.id
          ? html`<input
              .value=${l.name}
              @keydown=${(e: KeyboardEvent) => {
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                if (e.key === 'Escape') this.renaming = null;
              }}
              @blur=${(e: Event) => {
                const v = (e.target as HTMLInputElement).value.trim();
                if (v && this.renaming) ed.updateLayer(l.id, { name: v });
                this.renaming = null;
              }}
            />`
          : html`${l.name}`}
        <small>
          ${KIND_LABEL[l.geometryKind]} · ${count} ${l.source.hasZ ? '· 3D' : ''} · ${l.source.crs}
          ${l.source.format === 'ogcapi' ? html`· <span title=${`Colección «${String(l.source.formatOptions?.['collection'] ?? '')}» de ${String(l.source.formatOptions?.['service'] ?? '')}`}>OGC API</span>` : nothing}
          ${ch.new ? html`<span class="badge new" title="Nuevas">+${ch.new}</span>` : nothing}
          ${ch.modified ? html`<span class="badge modified" title="Modificadas">~${ch.modified}</span>` : nothing}
          ${ch.deleted ? html`<span class="badge deleted" title="Borradas">−${ch.deleted}</span>` : nothing}
        </small>
      </div>
      <div class="actions">
        <button title="Subir" aria-label="Subir capa" ?disabled=${top} @click=${() => this.move(l.id, 1)}>${icons.up}</button>
        <button title="Bajar" aria-label="Bajar capa" ?disabled=${bottom} @click=${() => this.move(l.id, -1)}>${icons.down}</button>
        <button title="Zoom a la capa" aria-label="Zoom a la capa" @click=${() => ed.zoomToLayer(l.id)}>${icons.zoom}</button>
        <button title=${l.editable ? 'Bloquear edición' : 'Permitir edición'} aria-label="Bloquear edición" @click=${() => ed.updateLayer(l.id, { editable: !l.editable })}>
          ${l.editable ? icons.unlock : icons.lock}
        </button>
        ${ed.canSaveToSource(l.id)
          ? html`<button
              class="save"
              title=${pending ? `Guardar ${pending} cambio${pending === 1 ? '' : 's'} en la base de datos` : 'Sin cambios que guardar en la base de datos'}
              aria-label="Guardar en la base de datos"
              ?disabled=${!pending}
              @click=${() => this.saveToSource(l)}
            >
              ${icons.save}
            </button>`
          : nothing}
        <button title="Descargar" aria-label="Descargar capa" @click=${() => this.fire('me-open-export', { layerId: l.id })}>${icons.download}</button>
        <button title="Quitar capa" aria-label="Quitar capa" @click=${() => this.removeLayer(l)}>${icons.close}</button>
      </div>
      ${this.styling === l.id ? this.renderStyle(l) : nothing}
    </li>`;
  }

  /** Estilo de la capa: los controles dependen del tipo de geometría y se aplican al momento. */
  private renderStyle(l: LayerInfo) {
    const ed = this.editor!;
    const st = l.style;
    const kind = l.geometryKind;
    const poly = kind === 'Polygon' || kind === 'Mixed';
    const lines = kind === 'LineString' || kind === 'Mixed';
    const points = kind === 'Point' || kind === 'Mixed';
    const set = (style: Partial<LayerStyle>) => ed.updateLayer(l.id, { style });
    const value = (e: Event) => (e.target as HTMLInputElement).value;
    const num = (e: Event) => Number(value(e));
    const pct = (v: number) => `${Math.round(v * 100)} %`;
    const px = (v: number) => `${v} px`;
    const color = (label: string, v: string, on: (v: string) => void) =>
      html`<label><span>${label}</span><input type="color" aria-label=${label} .value=${v} @input=${(e: Event) => on(value(e))} /><span></span></label>`;
    const range = (label: string, v: number, min: number, max: number, step: number, fmt: (v: number) => string, on: (v: number) => void) =>
      html`<label
        ><span>${label}</span><input type="range" aria-label=${label} min=${min} max=${max} step=${step} .value=${String(v)} @input=${(e: Event) => on(num(e))} /><output>${fmt(v)}</output></label
      >`;
    const opacityLabel = { Point: 'Opacidad', LineString: 'Opacidad', Polygon: 'Opacidad del contorno', Mixed: 'Opacidad de líneas y puntos' }[kind];
    return html`<div class="style" role="group" aria-label=${`Estilo de ${l.name}`}>
      ${color(kind === 'Polygon' ? 'Relleno' : 'Color', st.color, (color) => set({ color }))}
      ${poly ? range('Opacidad del relleno', st.fillOpacity, 0, 1, 0.05, pct, (fillOpacity) => set({ fillOpacity })) : nothing}
      ${poly ? color('Contorno', st.strokeColor ?? st.color, (strokeColor) => set({ strokeColor })) : nothing}
      ${poly || lines
        ? html`${range(lines ? 'Grosor de línea' : 'Grosor del contorno', st.lineWidth, lines ? 0.5 : 0, 12, 0.5, px, (lineWidth) => set({ lineWidth }))}
            <label
              ><span>Trazo</span
              ><select aria-label="Trazo" @change=${(e: Event) => set({ lineDash: value(e) as LineDash })}>
                ${(Object.keys(DASH_LABEL) as LineDash[]).map((d) => html`<option value=${d} ?selected=${st.lineDash === d}>${DASH_LABEL[d]}</option>`)}
              </select><span></span
            ></label>`
        : nothing}
      ${range(opacityLabel, st.opacity, 0.05, 1, 0.05, pct, (opacity) => set({ opacity }))}
      ${points
        ? html`${range('Tamaño del punto', st.pointRadius * 2, 2, 40, 1, px, (d) => set({ pointRadius: d / 2 }))}
          ${color('Borde del punto', st.pointStrokeColor, (pointStrokeColor) => set({ pointStrokeColor }))}
          ${range('Grosor del borde', st.pointStrokeWidth, 0, 6, 0.5, px, (pointStrokeWidth) => set({ pointStrokeWidth }))}`
        : nothing}
      <button class="outline close" @click=${() => (this.styling = null)}>Cerrar</button>
    </div>`;
  }

  /** Abre o cierra el editor de estilo y, al abrirlo, lo desplaza a la vista (en el móvil queda por debajo). */
  private async toggleStyle(id: string) {
    this.styling = this.styling === id ? null : id;
    if (!this.styling) return;
    await this.updateComplete;
    this.renderRoot.querySelector('.style')?.scrollIntoView({ block: 'nearest' });
  }

  private onFiles = (e: Event) => {
    const input = e.target as HTMLInputElement;
    const files = [...(input.files ?? [])];
    input.value = '';
    if (files.length) void this.editor?.loadFiles(files);
  };

  private create(kind: Exclude<GeometryKind, 'Mixed'>) {
    const name = { Point: 'Puntos', LineString: 'Líneas', Polygon: 'Polígonos' }[kind];
    const n = (this.editor?.getLayers().length ?? 0) + 1;
    this.editor?.createLayer(`${name} ${n}`, kind);
    this.editor?.setTool(kind === 'Point' ? 'draw-point' : kind === 'LineString' ? 'draw-line' : 'draw-polygon');
    this.creating = false;
  }

  private move(id: string, dir: 1 | -1) {
    const ed = this.editor!;
    const order = ed.getLayers().map((l) => l.id);
    const i = order.indexOf(id);
    const j = i + dir;
    if (j < 0 || j >= order.length) return;
    [order[i], order[j]] = [order[j]!, order[i]!];
    ed.reorderLayers(order);
  }

  private async saveToSource(l: LayerInfo) {
    const ed = this.editor!;
    const ch = ed.store.changeSummary(l.id);
    const parts = [ch.new && `${ch.new} nueva${ch.new === 1 ? '' : 's'}`, ch.modified && `${ch.modified} modificada${ch.modified === 1 ? '' : 's'}`, ch.deleted && `${ch.deleted} borrada${ch.deleted === 1 ? '' : 's'}`].filter(Boolean);
    if (!confirm(`¿Guardar en la base de datos los cambios de «${l.name}» (${parts.join(', ')})?\n\nDespués no se podrán deshacer desde el editor.`)) return;
    try {
      await ed.saveToSource(l.id);
    } catch (err) {
      ed.message('error', err instanceof Error ? err.message : String(err));
    }
  }

  private removeLayer(l: LayerInfo) {
    const ch = this.editor!.store.changeSummary(l.id);
    const pending = ch.new + ch.modified + ch.deleted;
    if (pending && !confirm(`La capa "${l.name}" tiene ${pending} cambios sin ${this.editor!.canSaveToSource(l.id) ? 'guardar' : 'descargar'}. ¿Quitarla igualmente?`)) return;
    this.editor!.removeLayer(l.id);
  }
}
