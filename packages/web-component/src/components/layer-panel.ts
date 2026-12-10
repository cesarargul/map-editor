import { css, html, nothing, svg } from 'lit';
import type { GeometryKind, LayerInfo, LayerStyle, LineDash, RampName, RangeMethod, ThematicStyle } from '@map-editor/core';
import { classCounts, formatNumber, MAX_CLASSES, RAMPS, rampColors, SUPPORTED_EXTENSIONS } from '@map-editor/core';
import { EditorConsumer } from '../base.js';
import { icons } from '../icons.js';
import { controls, theme } from '../styles.js';
import { t, type UiKey } from '../i18n/index.js';

/** Texto comparable: minúsculas y sin tildes (para filtrar «via» y encontrar «Vía»). */
const fold = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

const kindLabel = (k: GeometryKind) => t(`layers.kind.${k}` as UiKey);

const DASHES: LineDash[] = ['solid', 'dashed', 'dotted', 'dashdot'];

type ColorMode = 'single' | ThematicStyle['kind'];

/** Texto de una clase de la leyenda. */
function classLabel(th: ThematicStyle, i: number): string {
  if (th.kind === 'categories') return th.classes[i]!.value === '' ? t('style.thematic.empty') : th.classes[i]!.value;
  const c = th.classes[i]!;
  return c.min === c.max ? formatNumber(c.min) : `${formatNumber(c.min)} – ${formatNumber(c.max)}`;
}
/** Mismo patrón que en el mapa (múltiplos del grosor, con extremos redondeados). */
const DASH: Record<LineDash, number[]> = { solid: [], dashed: [2, 3], dotted: [0, 2], dashdot: [3, 3, 0, 3] };
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
const dashArray = (dash: LineDash, w: number) => DASH[dash].map((d) => d * w).join(' ') || 'none';

/** Símbolo de la capa según su tipo (punto, línea o rectángulo) con su estilo, como en una leyenda. */
function layerSymbol(l: LayerInfo) {
  const th = l.style.thematic;
  if (th) {
    // Color por atributo: los tres primeros colores de la leyenda
    const colors = th.classes.length ? th.classes.slice(0, 3).map((c) => c.color) : [th.otherColor];
    const w = 18 / colors.length;
    return html`<svg viewBox="0 0 22 22" width="22" height="22" aria-hidden="true">
      ${colors.map((c, i) => svg`<rect x=${2 + i * w} y="4" width=${w} height="14" fill=${c} />`)}
    </svg>`;
  }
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
  /** Opciones de los rangos (no se guardan en el estilo: solo sirven para calcular las clases). */
  private rangeOpts: { classes: number; method: RangeMethod; ramp: RampName } = { classes: 5, method: 'equal', ramp: 'green-red' };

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
      .style .recalc {
        grid-column: 1 / -1;
        justify-self: start;
      }
      .style .ramp {
        width: 40px;
        height: 14px;
        border-radius: 3px;
      }
      ul.classes,
      .legend ul {
        grid-column: 1 / -1;
        display: grid;
        gap: 4px;
        padding: 0;
        margin: 0;
      }
      ul.classes li,
      .legend li {
        display: grid;
        grid-template-columns: auto minmax(0, 1fr) auto;
        align-items: center;
        gap: 8px;
        padding: 0;
        border: 0;
      }
      ul.classes li span,
      .legend li span {
        overflow-wrap: anywhere;
      }
      ul.classes small,
      .legend small {
        color: var(--me-fg-muted);
        font-variant-numeric: tabular-nums;
      }
      .legend {
        grid-column: 1 / -1;
        font-size: 12px;
        padding: 0 4px 2px 34px;
      }
      .legend summary {
        cursor: pointer;
        color: var(--me-fg-muted);
        padding: 2px 0;
      }
      .legend ul {
        padding-top: 2px;
      }
      .legend .swatch {
        width: 14px;
        height: 14px;
        border-radius: 3px;
        border: 1px solid color-mix(in srgb, var(--me-fg) 25%, transparent);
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
        <h3>${q ? t('layers.titleFiltered', { shown: shown.length, total: layers.length }) : t('layers.title')}</h3>
        <!-- Un botón por cada forma de añadir capas -->
        <div class="tools">
          <button class="icon" title=${t('layers.new')} aria-label=${t('layers.new')} @click=${() => (this.creating = !this.creating)}>${icons.plus}</button>
          <button class="icon" title=${t('layers.open')} aria-label=${t('layers.open')} @click=${() => this.renderRoot.querySelector<HTMLInputElement>('input[type=file]')!.click()}>${icons.upload}</button>
          <button class="icon" title=${t('layers.addWms')} aria-label=${t('layers.addWms')} @click=${() => this.fire('me-open-wms')}>${icons.globe}</button>
          <button class="icon" title=${t('layers.addWmts')} aria-label=${t('layers.addWmts')} @click=${() => this.fire('me-open-wmts')}>${icons.tiles}</button>
          <button class="icon" title=${t('layers.ogc')} aria-label=${t('layers.ogc')} @click=${() => this.fire('me-open-ogc')}>${icons.cloud}</button>
          <button class="icon" title=${t('layers.postgis')} aria-label=${t('layers.postgis')} @click=${() => this.fire('me-open-postgis')}>${icons.database}</button>
          <button class="icon" title=${t('layers.catalog')} aria-label=${t('layers.catalog')} @click=${() => this.fire('me-open-catalog')}>${icons.catalog}</button>
        </div>
        <input type="file" multiple accept=${SUPPORTED_EXTENSIONS.map((e) => '.' + e).join(',')} @change=${this.onFiles} />
      </header>
      ${this.creating
        ? html`<div class="create">
            ${(['Point', 'LineString', 'Polygon'] as const).map(
              (k) => html`<button class="outline" @click=${() => this.create(k)}>${kindLabel(k)}</button>`,
            )}
          </div>`
        : nothing}
      ${layers.length ? this.renderFilter() : nothing}
      <div class="scroll">
        ${layers.length && !shown.length ? html`<p class="empty muted">${t('layers.noMatch', { filter: this.filter.trim() })}</p>` : nothing}
      ${shown.length
        ? html`<ul>
            ${shown.map((l) => {
              const i = layers.indexOf(l);
              return this.renderLayer(l, l.id === active, i === 0, i === layers.length - 1);
            })}
          </ul>`
        : layers.length
          ? nothing
          : html`<p class="empty muted">${t('layers.empty')}</p>`}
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
    return html`<h4 class="sub">${t('layers.rasters')}</h4>
      <ul class="rasters">
        ${rasters.map(
          (r) => {
            // «WMS» o «WMTS» en textos y etiquetas
            const k = r.kind.toUpperCase();
            return html`<li data-raster=${r.id} data-kind=${r.kind}>
            <button class="icon" title=${t(r.visible ? 'layers.hide' : 'layers.show')} aria-label=${t(r.visible ? 'layers.raster.hide' : 'layers.raster.show', { kind: k })} @click=${() => ed.updateRasterLayer(r.id, { visible: !r.visible })}>
              ${r.visible ? icons.eye : icons.eyeOff}
            </button>
            <span class="wms-icon" aria-hidden="true">${r.kind === 'wmts' ? icons.tiles : icons.globe}</span>
            <div class="name" title=${`${r.title} · ${r.serviceTitle ?? ''}`}>
              ${r.title}
              <small>${k} · ${r.serviceTitle ?? new URL(r.kind === 'wms' ? r.url : r.template).hostname}${r.useProxy ? ` · ${t('layers.raster.proxy')}` : ''}</small>
            </div>
            <div class="actions">
              <input
                type="range"
                min="0"
                max="1"
                step="0.05"
                .value=${String(r.opacity)}
                title=${t('layers.raster.opacityValue', { value: Math.round(r.opacity * 100) })}
                aria-label=${t('layers.raster.opacity', { kind: k })}
                @input=${(e: Event) => ed.updateRasterLayer(r.id, { opacity: Number((e.target as HTMLInputElement).value) })}
              />
              <button title=${t('layers.up')} aria-label=${t('layers.raster.up', { kind: k })} ?disabled=${all.indexOf(r) === 0} @click=${() => ed.moveRasterLayer(r.id, 1)}>${icons.up}</button>
              <button title=${t('layers.down')} aria-label=${t('layers.raster.down', { kind: k })} ?disabled=${all.indexOf(r) === all.length - 1} @click=${() => ed.moveRasterLayer(r.id, -1)}>${icons.down}</button>
              ${r.bbox ? html`<button title=${t('layers.zoom')} aria-label=${t('layers.raster.zoom', { kind: k })} @click=${() => ed.zoomToRasterLayer(r.id)}>${icons.zoom}</button>` : nothing}
              <button title=${t('layers.remove')} aria-label=${t('layers.raster.remove', { kind: k })} @click=${() => ed.removeRasterLayer(r.id)}>${icons.close}</button>
            </div>
            ${r.legendUrl && r.visible ? html`<img class="legend" src=${r.legendUrl} alt=${t('layers.raster.legend', { title: r.title })} loading="lazy" />` : nothing}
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
        placeholder=${t('layers.filter')}
        aria-label=${t('layers.filter')}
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
            title=${t('layers.filter.clear')}
            aria-label=${t('layers.filter.clear')}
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
    return html`<label class="defz" title=${t('layers.defaultZ.title')}>
      ${t('layers.defaultZ')}
      <input
        type="number"
        step="any"
        aria-label=${t('layers.defaultZ.label')}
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
      <button class="icon" title=${t(l.visible ? 'layers.hide' : 'layers.show')} aria-label=${t(l.visible ? 'layers.hideLayer' : 'layers.showLayer')} @click=${() => ed.setLayerVisible(l.id, !l.visible)}>
        ${l.visible ? icons.eye : icons.eyeOff}
      </button>
      <button
        class="symbol"
        title=${t('layers.style')}
        aria-label=${t('layers.style')}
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
          ${kindLabel(l.geometryKind)} · ${formatNumber(count)} ${l.source.hasZ ? '· 3D' : ''} · ${l.source.crs}
          ${l.source.format === 'ogcapi' ? html`· <span title=${t('layers.ogcCollection', { collection: String(l.source.formatOptions?.['collection'] ?? ''), service: String(l.source.formatOptions?.['service'] ?? '') })}>OGC API</span>` : nothing}
          ${ch.new ? html`<span class="badge new" title=${t('layers.badge.new')}>+${ch.new}</span>` : nothing}
          ${ch.modified ? html`<span class="badge modified" title=${t('layers.badge.modified')}>~${ch.modified}</span>` : nothing}
          ${ch.deleted ? html`<span class="badge deleted" title=${t('layers.badge.deleted')}>−${ch.deleted}</span>` : nothing}
        </small>
      </div>
      <div class="actions">
        <button title=${t('layers.up')} aria-label=${t('layers.upLayer')} ?disabled=${top} @click=${() => this.move(l.id, 1)}>${icons.up}</button>
        <button title=${t('layers.down')} aria-label=${t('layers.downLayer')} ?disabled=${bottom} @click=${() => this.move(l.id, -1)}>${icons.down}</button>
        <button title=${t('layers.zoom')} aria-label=${t('layers.zoom')} @click=${() => ed.zoomToLayer(l.id)}>${icons.zoom}</button>
        <button title=${t(l.editable ? 'layers.lock' : 'layers.unlock')} aria-label=${t('layers.lock')} @click=${() => ed.updateLayer(l.id, { editable: !l.editable })}>
          ${l.editable ? icons.unlock : icons.lock}
        </button>
        ${ed.canSaveToSource(l.id)
          ? html`<button
              class="save"
              title=${pending ? t('layers.save.pending', { count: pending }) : t('layers.save.none')}
              aria-label=${t('layers.save')}
              ?disabled=${!pending}
              @click=${() => this.saveToSource(l)}
            >
              ${icons.save}
            </button>`
          : nothing}
        <button title=${t('layers.download')} aria-label=${t('layers.downloadLayer')} @click=${() => this.fire('me-open-export', { layerId: l.id })}>${icons.download}</button>
        <button title=${t('layers.remove')} aria-label=${t('layers.remove')} @click=${() => this.removeLayer(l)}>${icons.close}</button>
      </div>
      ${this.styling === l.id ? this.renderStyle(l) : l.style.thematic ? this.renderLegend(l, l.style.thematic) : nothing}
    </li>`;
  }

  /** Leyenda plegable del color por atributo, debajo de la capa. */
  private renderLegend(l: LayerInfo, th: ThematicStyle) {
    const counts = classCounts(th, this.editor!.store.getFeatures(l.id).map((f) => f.properties));
    const other = counts[th.classes.length]!;
    return html`<details class="legend">
      <summary>${t('style.thematic.legend', { field: th.field })}</summary>
      <ul>
        ${th.classes.map((c, i) => html`<li><span class="swatch" style="background:${c.color}"></span><span>${classLabel(th, i)}</span><small>${formatNumber(counts[i]!)}</small></li>`)}
        ${other ? html`<li><span class="swatch" style="background:${th.otherColor}"></span><span>${t('style.thematic.other')}</span><small>${formatNumber(other)}</small></li>` : nothing}
      </ul>
    </details>`;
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
    const opacityLabel = t(`style.opacity.${kind}` as UiKey);
    const mode: ColorMode = st.thematic?.kind ?? 'single';
    return html`<div class="style" role="group" aria-label=${t('style.of', { name: l.name })}>
      <label
        ><span>${t('style.thematic.mode')}</span
        ><select aria-label=${t('style.thematic.mode')} @change=${(e: Event) => this.setMode(l, value(e) as ColorMode)}>
          ${(['single', 'categories', 'ranges'] as const).map((m) => html`<option value=${m} ?selected=${mode === m} ?disabled=${m !== 'single' && !this.fieldsFor(l, m).length}>${t(`style.thematic.mode.${m}`)}</option>`)}
        </select><span></span
      ></label>
      ${st.thematic ? this.renderThematic(l, st.thematic) : color(t(kind === 'Polygon' ? 'style.fill' : 'style.color'), st.color, (color) => set({ color }))}
      ${poly ? range(t('style.fillOpacity'), st.fillOpacity, 0, 1, 0.05, pct, (fillOpacity) => set({ fillOpacity })) : nothing}
      ${poly ? color(t('style.stroke'), st.strokeColor ?? st.color, (strokeColor) => set({ strokeColor })) : nothing}
      ${poly || lines
        ? html`${range(t(lines ? 'style.lineWidth' : 'style.strokeWidth'), st.lineWidth, lines ? 0.5 : 0, 12, 0.5, px, (lineWidth) => set({ lineWidth }))}
            <label
              ><span>${t('style.dash')}</span
              ><select aria-label=${t('style.dash')} @change=${(e: Event) => set({ lineDash: value(e) as LineDash })}>
                ${DASHES.map((d) => html`<option value=${d} ?selected=${st.lineDash === d}>${t(`style.dash.${d}` as UiKey)}</option>`)}
              </select><span></span
            ></label>`
        : nothing}
      ${range(opacityLabel, st.opacity, 0.05, 1, 0.05, pct, (opacity) => set({ opacity }))}
      ${points
        ? html`${range(t('style.pointSize'), st.pointRadius * 2, 2, 40, 1, px, (d) => set({ pointRadius: d / 2 }))}
          ${color(t('style.pointStroke'), st.pointStrokeColor, (pointStrokeColor) => set({ pointStrokeColor }))}
          ${range(t('style.pointStrokeWidth'), st.pointStrokeWidth, 0, 6, 0.5, px, (pointStrokeWidth) => set({ pointStrokeWidth }))}`
        : nothing}
      ${this.renderLabel(l, color, range, px)}
      <button class="outline close" @click=${() => (this.styling = null)}>${t('common.close')}</button>
    </div>`;
  }

  /** Etiqueta: campo (o ninguna), tamaño, color y halo. */
  private renderLabel(
    l: LayerInfo,
    color: (label: string, v: string, on: (v: string) => void) => unknown,
    range: (label: string, v: number, min: number, max: number, step: number, fmt: (v: number) => string, on: (v: number) => void) => unknown,
    px: (v: number) => string,
  ) {
    const ed = this.editor!;
    if (!ed.canLabel()) return nothing;
    const lb = l.style.label;
    const set = (patch: { field?: string; size?: number; color?: string; haloColor?: string }) => ed.setLayerLabel(l.id, { field: lb?.field ?? '', ...patch });
    return html`<label
        ><span>${t('style.label')}</span
        ><select
          aria-label=${t('style.label')}
          @change=${(e: Event) => {
            const field = (e.target as HTMLSelectElement).value;
            ed.setLayerLabel(l.id, field ? { field } : null);
          }}
        >
          <option value="" ?selected=${!lb}>${t('style.label.none')}</option>
          ${l.fields.map((f) => html`<option value=${f.name} ?selected=${lb?.field === f.name}>${f.name}</option>`)}
        </select><span></span
      ></label>
      ${lb
        ? html`${range(t('style.label.size'), lb.size, 8, 28, 1, px, (size) => set({ size }))}
          ${color(t('style.label.color'), lb.color, (c) => set({ color: c }))} ${color(t('style.label.halo'), lb.haloColor, (haloColor) => set({ haloColor }))}`
        : nothing}`;
  }

  /** Campos que se pueden usar para colorear: cualquiera por categorías; con valores numéricos, por rangos. */
  private fieldsFor(l: LayerInfo, mode: ThematicStyle['kind']): string[] {
    if (mode === 'categories') return l.fields.map((f) => f.name);
    const rows = this.editor!.store.getFeatures(l.id);
    return l.fields
      .filter((f) => f.type === 'number' || f.type === 'integer' || rows.some((r) => { const v = r.properties[f.name]; return typeof v === 'number' || (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))); }))
      .map((f) => f.name);
  }

  private setMode(l: LayerInfo, mode: ColorMode, field?: string) {
    const ed = this.editor!;
    if (mode === 'single') return void ed.setLayerThematic(l.id, null);
    const fields = this.fieldsFor(l, mode);
    const current = l.style.thematic?.field;
    const f = field ?? (current && fields.includes(current) ? current : fields[0]);
    if (!f) return;
    if (mode === 'categories') ed.setLayerThematic(l.id, { kind: 'categories', field: f });
    else ed.setLayerThematic(l.id, { kind: 'ranges', field: f, ...this.rangeOpts });
  }

  /** Campo, opciones de los rangos y colores de cada clase. */
  private renderThematic(l: LayerInfo, th: ThematicStyle) {
    const ed = this.editor!;
    const value = (e: Event) => (e.target as HTMLInputElement | HTMLSelectElement).value;
    const fields = this.fieldsFor(l, th.kind);
    const counts = classCounts(th, ed.store.getFeatures(l.id).map((f) => f.properties));
    const other = counts[th.classes.length]!;
    const setThematic = (next: ThematicStyle) => ed.updateLayer(l.id, { style: { thematic: next } });
    const setColor = (i: number, color: string) =>
      setThematic(i < 0 ? { ...th, otherColor: color } : ({ ...th, classes: th.classes.map((c, j) => (j === i ? { ...c, color } : c)) } as ThematicStyle));
    const setRange = (patch: Partial<typeof this.rangeOpts>) => {
      this.rangeOpts = { ...this.rangeOpts, ...patch };
      this.setMode(l, 'ranges', th.field);
    };
    const opts = this.rangeOpts;
    const select = (label: string, options: Array<[string, string]>, selected: string, on: (v: string) => void) =>
      html`<label
        ><span>${label}</span
        ><select aria-label=${label} @change=${(e: Event) => on(value(e))}>
          ${options.map(([v, text]) => html`<option value=${v} ?selected=${v === selected}>${text}</option>`)}
        </select><span></span
      ></label>`;
    const swatch = (i: number, c: string, label: string, count: number) =>
      html`<li>
        <input type="color" aria-label=${t('style.thematic.classColor', { label })} .value=${c} @input=${(e: Event) => setColor(i, value(e))} />
        <span>${label}</span><small>${formatNumber(count)}</small>
      </li>`;
    return html`${select(t('style.thematic.field'), fields.map((f) => [f, f]), th.field, (f) => this.setMode(l, th.kind, f))}
      ${th.kind === 'ranges'
        ? html`${select(
            t('style.thematic.classes'),
            Array.from({ length: MAX_CLASSES - 1 }, (_, i) => [String(i + 2), String(i + 2)]),
            String(th.classes.length > 1 ? th.classes.length : opts.classes),
            (v) => setRange({ classes: Number(v) }),
          )}
          ${select(t('style.thematic.method'), (['equal', 'quantile'] as const).map((m) => [m, t(`style.thematic.method.${m}`)]), opts.method, (v) => setRange({ method: v as RangeMethod }))}
          <label
            ><span>${t('style.thematic.ramp')}</span
            ><select aria-label=${t('style.thematic.ramp')} @change=${(e: Event) => setRange({ ramp: value(e) as RampName })}>
              ${RAMPS.map((r) => html`<option value=${r} ?selected=${r === opts.ramp}>${t(`style.thematic.ramp.${r}`)}</option>`)}
            </select><span class="ramp" style="background:linear-gradient(90deg, ${rampColors(opts.ramp, 5).join(', ')})"></span
          ></label>`
        : nothing}
      <ul class="classes" aria-label=${t('style.thematic.legend', { field: th.field })}>
        ${th.classes.map((c, i) => swatch(i, c.color, classLabel(th, i), counts[i]!))}
        ${th.kind === 'categories' || other ? swatch(-1, th.otherColor, t('style.thematic.other'), other) : nothing}
      </ul>
      <button class="outline recalc" title=${t('style.thematic.recalc.title')} @click=${() => this.setMode(l, th.kind, th.field)}>${t('style.thematic.recalc')}</button>`;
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
    const n = (this.editor?.getLayers().length ?? 0) + 1;
    this.editor?.createLayer(`${kindLabel(kind)} ${n}`, kind);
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
    const parts = [ch.new && t('changes.new', { count: ch.new }), ch.modified && t('changes.modified', { count: ch.modified }), ch.deleted && t('changes.deleted', { count: ch.deleted })].filter(Boolean);
    if (!confirm(t('layers.save.confirm', { name: l.name, changes: parts.join(', ') }))) return;
    try {
      await ed.saveToSource(l.id);
    } catch (err) {
      ed.message('error', err instanceof Error ? err.message : String(err));
    }
  }

  private removeLayer(l: LayerInfo) {
    const ch = this.editor!.store.changeSummary(l.id);
    const pending = ch.new + ch.modified + ch.deleted;
    if (pending && !confirm(t(this.editor!.canSaveToSource(l.id) ? 'layers.remove.unsaved' : 'layers.remove.undownloaded', { name: l.name, count: pending }))) return;
    this.editor!.removeLayer(l.id);
  }
}
