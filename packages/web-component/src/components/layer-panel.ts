import { css, html, nothing, svg } from 'lit';
import { live } from 'lit/directives/live.js';
import type { GeometryKind, LayerGroup, LabelJustify, LabelLinePlacement, LabelPosition, LabelStyle, LayerInfo, LayerStyle, LineDash, RampName, RangeMethod, ThematicStyle } from '@map-editor/core';
import {
  classCounts,
  DEFAULT_LABEL,
  evaluateLabel,
  fieldRef,
  formatNumber,
  labelFields,
  labelTemplateError,
  MAX_CLASSES,
  normalizeLabel,
  RAMPS,
  rampColors,
  SUPPORTED_EXTENSIONS,
  IMAGE_EXTENSIONS,
  getLocale,
  hasScaleRange,
  inScaleRange,
  parseScale,
  roundScale,
  SCALE_PRESETS,
  t as coreT,
  type ScaleRange,
} from '@map-editor/core';
import { EditorConsumer } from '../base.js';
import { icons } from '../icons.js';
import { controls, theme } from '../styles.js';
import { t, type UiKey } from '../i18n/index.js';

/** Escala para mostrar: «1:4 500» con separador de miles del idioma. */
const scaleText = (scale: number) => formatNumber(roundScale(scale));

/** Texto comparable: minúsculas y sin tildes (para filtrar «via» y encontrar «Vía»). */
const fold = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

const kindLabel = (k: GeometryKind) => t(`layers.kind.${k}` as UiKey);

const DASHES: LineDash[] = ['solid', 'dashed', 'dotted', 'dashdot'];

type ColorMode = 'single' | ThematicStyle['kind'];

const POSITIONS: LabelPosition[] = ['auto', 'free', 'center', 'top', 'bottom', 'left', 'right', 'top-left', 'top-right', 'bottom-left', 'bottom-right'];
const JUSTIFY: LabelJustify[] = ['auto', 'left', 'center', 'right'];
const LINE_PLACEMENTS: LabelLinePlacement[] = ['line', 'line-center'];

/** Funciones de las plantillas que se ofrecen para insertar: clave, nombre en español y en inglés, y ejemplo (`f`, `g` = campos). */
const LABEL_SNIPPETS: Array<[string, string, string, (fn: string, f: string, g: string) => string]> = [
  ['MAYUS', 'MAYUS', 'UPPER', (fn, f) => `${fn}(${f})`],
  ['MINUS', 'MINUS', 'LOWER', (fn, f) => `${fn}(${f})`],
  ['REDONDEAR', 'REDONDEAR', 'ROUND', (fn, f) => `${fn}(${f}, 1)`],
  ['IZQUIERDA', 'IZQUIERDA', 'LEFT', (fn, f) => `${fn}(${f}, 3)`],
  ['DERECHA', 'DERECHA', 'RIGHT', (fn, f) => `${fn}(${f}, 3)`],
  ['SI_VACIO', 'SI_VACIO', 'COALESCE', (fn, f) => `${fn}(${f}, "-")`],
  ['CONCATENAR', 'CONCATENAR', 'CONCAT', (fn, f, g) => `${fn}(${f}, " ", ${g})`],
];
/** Nombre de una función de las plantillas en el idioma de la interfaz. */
const fnName = (s: (typeof LABEL_SNIPPETS)[number]) => (getLocale() === 'es' ? s[1] : s[2]);
const snippet = (s: (typeof LABEL_SNIPPETS)[number], f: string, g: string) => s[3](fnName(s), f, g);
/** Referencia a un campo dentro de una función (sin las llaves). */
const innerRef = (name: string) => fieldRef(name).slice(1, -1);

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
  static override properties = { ...EditorConsumer.properties, closable: { type: Boolean }, renaming: { state: true }, renamingGroup: { state: true }, menu: { state: true }, creating: { state: true }, filter: { state: true }, styling: { state: true }, styleTab: { state: true } };
  declare renaming: string | null;
  /** Grupo cuyo nombre se está editando. */
  declare renamingGroup: string | null;
  /** Menú «Mover a grupo» abierto (`l:<capa>`). */
  declare menu: string | null;
  /** Muestra la X de cierre arriba a la derecha (evento `me-close-layers`), como el resto de paneles. */
  declare closable: boolean;
  /** Pestaña del editor de estilo: el estilo de la capa o sus etiquetas. */
  declare styleTab: 'style' | 'labels';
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
        flex-wrap: wrap;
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
      /* Capa fuera de su rango de escalas: atenuada, con un botón para ir a verla */
      li.out-of-scale .name {
        color: var(--me-fg-muted);
      }
      li.out-of-scale button.symbol {
        opacity: 0.55;
      }
      button.out-of-scale {
        display: inline-block;
        margin-top: 4px;
        padding: 4px 10px;
        min-height: 0;
        font-size: 12px;
        border-radius: 12px;
        border: 1px dashed var(--me-fg-muted);
        background: none;
        color: var(--me-fg);
      }
      .style .scale-input {
        display: flex;
        align-items: center;
        gap: 2px;
        min-width: 0;
        color: var(--me-fg-muted);
      }
      .style .scale-input input {
        flex: 1 1 auto;
        min-width: 0;
        width: 100%;
        font-size: 16px;
        font-variant-numeric: tabular-nums;
      }
      .style .use-current {
        padding: 4px 8px;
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
      .style .tabs {
        grid-column: 1 / -1;
        display: flex;
        gap: 2px;
        border-bottom: 1px solid var(--me-border);
        margin: -2px 0 2px;
      }
      .style .tabs button {
        flex: 1 1 0;
        border: 0;
        border-bottom: 2px solid transparent;
        border-radius: 4px 4px 0 0;
        background: none;
        padding: 8px 6px;
        text-align: center;
        justify-content: center;
        color: var(--me-fg-muted);
        font-weight: 600;
      }
      .style .tabs button[aria-selected='true'] {
        color: var(--me-primary);
        border-bottom-color: var(--me-primary);
      }
      .style .tabpanel,
      .style .group .grid {
        grid-column: 1 / -1;
        display: grid;
        grid-template-columns: auto minmax(0, 1fr) auto;
        align-items: center;
        gap: 6px 8px;
      }
      .style .wide,
      .style .checks,
      .style .reset,
      .style .remove-label {
        grid-column: 1 / -1;
      }
      .style label.wide {
        display: block;
      }
      .style textarea {
        width: 100%;
        min-width: 0;
        box-sizing: border-box;
        resize: vertical;
        font: 16px / 1.35 ui-monospace, Menlo, Consolas, monospace;
        padding: 6px 8px;
        border: 1px solid var(--me-border);
        border-radius: 4px;
        background: var(--me-bg);
        color: var(--me-fg);
      }
      .style .inserts {
        display: grid;
        grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
        gap: 6px;
      }
      .style .status {
        margin: 0;
        font-size: 12px;
        color: var(--me-fg-muted);
        overflow-wrap: anywhere;
      }
      .style .status.error {
        color: var(--me-deleted);
      }
      .style .status q {
        color: var(--me-fg);
        white-space: pre-line;
      }
      .style .checks {
        display: flex;
        flex-wrap: wrap;
        gap: 4px 16px;
      }
      .style label.check {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        min-height: 32px;
      }
      .style details.group {
        border-top: 1px solid var(--me-border);
        padding-top: 4px;
      }
      .style details > summary {
        cursor: pointer;
        font-weight: 600;
        padding: 6px 0;
      }
      .style details.group[open] > summary {
        margin-bottom: 4px;
      }
      .style .help {
        font-size: 12px;
        color: var(--me-fg-muted);
      }
      .style .help summary {
        font-weight: normal;
        padding: 2px 0;
      }
      .style .help p {
        margin: 4px 0;
      }
      .style .help ul {
        margin: 0;
        padding-left: 16px;
      }
      .style .help li {
        display: list-item;
        padding: 2px 0;
        border: 0;
      }
      .style .help code {
        overflow-wrap: anywhere;
      }
      .style .reset,
      .style .remove-label {
        justify-self: start;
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
      /* Los botones, siempre en una fila: si no caben, se recorta el título */
      header h3 {
        flex: 1 1 auto;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      header .tools {
        display: flex;
        flex: none;
        justify-content: flex-end;
      }
      /* Con la X (arriba a la derecha, como el resto de paneles) los botones de añadir no caben al
         lado del título: van en una segunda fila */
      header.closable .close {
        order: 2;
      }
      header.closable .tools {
        order: 3;
        flex-basis: 100%;
        justify-content: space-between;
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
      /* Grupos: cabecera con su ojo de tres estados y las capas del grupo sangradas debajo */
      li.group-row {
        background: var(--me-bg-alt);
        margin-top: 2px;
      }
      .actions button.danger {
        color: var(--me-deleted);
      }
      li.group-row .name {
        font-weight: 600;
      }
      li.group-row .name small {
        font-weight: normal;
      }
      li.group-row button.caret {
        padding: 3px;
      }
      li.group-row button.caret svg {
        width: 22px;
        height: 22px;
      }
      button.partial svg {
        opacity: 0.45;
      }
      li.in-group {
        margin-left: 14px;
        border-left: 2px solid var(--me-border);
        border-radius: 0 6px 6px 0;
      }
      li.in-group.active {
        border-left-color: var(--me-primary);
      }
      .menu-list {
        grid-column: 1 / -1;
        display: flex;
        flex-direction: column;
        gap: 2px;
        padding: 4px;
        margin: 0 0 2px;
        border-radius: 6px;
        background: var(--me-bg-alt);
      }
      .menu-list button {
        justify-content: flex-start;
        gap: 8px;
        min-height: 40px;
        border: 0;
        background: none;
        text-align: left;
      }
      .menu-list button:hover {
        background: color-mix(in srgb, var(--me-primary) 10%, transparent);
      }
      .menu-list button.danger {
        color: var(--me-deleted);
      }
      .menu-list svg {
        width: 18px;
        height: 18px;
        flex: none;
      }
      /* Visibilidad de todas las capas: tres botones en una fila bajo el filtro */
      .visibility {
        display: flex;
        gap: 4px;
        padding: 0 8px 2px;
      }
      .visibility button {
        flex: 1 1 0;
        min-width: 0;
        justify-content: center;
        gap: 4px;
        padding: 4px 6px;
        font-size: 13px;
        white-space: nowrap;
      }
      .visibility button span {
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .visibility svg {
        width: 16px;
        height: 16px;
        flex: none;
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
    this.renamingGroup = null;
    this.menu = null;
    this.closable = false;
    this.styling = null;
    this.styleTab = 'style';
    this.creating = false;
    this.filter = '';
    this.watch = ['raster-layers-changed', 'dems-changed', 'layers-changed', 'layer-groups-changed', 'active-layer-changed', 'features-changed', 'scale-changed'];
  }

  override render() {
    const ed = this.editor;
    if (!ed) return html``;
    const layers = ed.getLayers().slice().reverse();
    const active = ed.getActiveLayerId();
    const q = fold(this.filter.trim());
    const groups = new Map(ed.getLayerGroups().map((g) => [g.id, g]));
    // Con filtro: las capas que coinciden y todas las de los grupos cuyo nombre coincide
    const groupMatch = (id: string | undefined) => !!id && groups.has(id) && fold(groups.get(id)!.name).includes(q);
    const shown = q ? layers.filter((l) => fold(l.name).includes(q) || groupMatch(l.group)) : layers;
    return html`
      <header class=${this.closable ? 'closable' : ''}>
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
        ${this.closable ? html`<button class="icon close" title=${t('layers.close')} aria-label=${t('layers.close')} @click=${() => this.fire('me-close-layers')}>${icons.close}</button>` : nothing}
        <input type="file" multiple accept=${[...SUPPORTED_EXTENSIONS, ...IMAGE_EXTENSIONS].map((e) => '.' + e).join(',')} @change=${this.onFiles} />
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
        <!-- Dentro del scroll: en pantallas bajas no quitan sitio a la lista -->
        ${layers.length || ed.getRasterLayers().length || ed.getDems().length ? this.renderVisibility() : nothing}
        ${layers.length && !shown.length ? html`<p class="empty muted">${t('layers.noMatch', { filter: this.filter.trim() })}</p>` : nothing}
      ${shown.length ? html`<ul>${this.renderList(layers, shown, groups, active, !!q)}</ul>`
        : layers.length
          ? nothing
          : html`<p class="empty muted">${t('layers.empty')}</p>`}
        ${this.renderDefaultZ(layers.find((l) => l.id === active))} ${this.renderDems(q)} ${this.renderRasters(q)}
      </div>
    `;
  }

  /**
   * MDT cargados (GeoTIFF/COG, ASC): el ojo apaga su sombreado y su relieve en la vista 3D; la
   * opacidad es la del sombreado. El de arriba de la lista manda donde se solapan.
   */
  private renderDems(q: string) {
    const ed = this.editor!;
    const all = ed.getDems().slice().reverse();
    const dems = q ? all.filter((d) => fold(d.name).includes(q)) : all;
    if (!dems.length) return nothing;
    const m = (v: number) => formatNumber(v, { maximumFractionDigits: Math.abs(v) >= 100 ? 0 : 1 });
    return html`<h4 class="sub">${t('layers.dems')}</h4>
      <ul class="rasters dems">
        ${dems.map(
          (d) => html`<li data-dem=${d.id}>
            <button class="icon" title=${t(d.visible ? 'layers.hide' : 'layers.show')} aria-label=${t(d.visible ? 'layers.dem.hide' : 'layers.dem.show', { name: d.name })} @click=${() => ed.updateDem(d.id, { visible: !d.visible })}>
              ${d.visible ? icons.eye : icons.eyeOff}
            </button>
            <span class="wms-icon" aria-hidden="true">${icons.terrain}</span>
            <div class="name" title=${`${d.name} · ${d.crs}`}>
              ${d.name}
              <small>${t('layers.dem.info', { cell: m(d.cellSize), min: m(d.min), max: m(d.max) })}${d.reduced ? ` · ${t('layers.dem.reduced')}` : ''}</small>
            </div>
            <div class="actions">
              <input
                type="range"
                min="0"
                max="1"
                step="0.05"
                .value=${String(d.opacity)}
                title=${t('layers.raster.opacityValue', { value: Math.round(d.opacity * 100) })}
                aria-label=${t('layers.dem.opacity', { name: d.name })}
                @input=${(e: Event) => ed.updateDem(d.id, { opacity: Number((e.target as HTMLInputElement).value) })}
              />
              <button title=${t('layers.zoom')} aria-label=${t('layers.dem.zoom', { name: d.name })} @click=${() => ed.zoomToDem(d.id)}>${icons.zoom}</button>
              <button title=${t('layers.remove')} aria-label=${t('layers.dem.remove', { name: d.name })} @click=${() => ed.removeDem(d.id)}>${icons.close}</button>
            </div>
          </li>`,
        )}
      </ul>`;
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
    const scale = ed.getScale();
    const outOfScale = l.visible && !inScaleRange(l.style, scale);
    return html`<li class="${active ? 'active' : ''} ${outOfScale ? 'out-of-scale' : ''} ${l.group ? 'in-group' : ''}" data-layer=${l.id}>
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
        ${outOfScale
          ? html`<button class="out-of-scale" title=${t('layers.outOfScale.title', { scale: scaleText(scale) })} @click=${(e: Event) => (e.stopPropagation(), this.zoomIntoScale(l.style, scale))}>
              ${t('layers.outOfScale')}
            </button>`
          : nothing}
      </div>
      <div class="actions">
        <button title=${t('layers.up')} aria-label=${t('layers.upLayer')} ?disabled=${top} @click=${() => ed.moveLayer(l.id, 1)}>${icons.up}</button>
        <button title=${t('layers.down')} aria-label=${t('layers.downLayer')} ?disabled=${bottom} @click=${() => ed.moveLayer(l.id, -1)}>${icons.down}</button>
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
        <button title=${t('layers.moveToGroup')} aria-label=${t('layers.moveToGroup')} aria-haspopup="menu" aria-expanded=${this.menu === 'l:' + l.id ? 'true' : 'false'} @click=${() => this.toggleMenu('l:' + l.id)}>${icons.folder}</button>
        <button title=${t('layers.remove')} aria-label=${t('layers.remove')} @click=${() => this.removeLayer(l)}>${icons.close}</button>
      </div>
      ${this.menu === 'l:' + l.id ? this.renderMoveMenu(l) : nothing}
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
    const tab = (id: 'style' | 'labels', text: string) =>
      html`<button role="tab" id="tab-${id}" aria-selected=${this.styleTab === id ? 'true' : 'false'} aria-controls="tabpanel" @click=${() => (this.styleTab = id)}>${text}</button>`;
    return html`<div class="style" role="group" aria-label=${t('style.of', { name: l.name })}>
      <div class="tabs" role="tablist">${tab('style', t('style.tab.style'))}${tab('labels', t('style.tab.labels'))}</div>
      <div class="tabpanel" id="tabpanel" role="tabpanel" aria-labelledby="tab-${this.styleTab}">
        ${this.styleTab === 'labels' ? this.renderLabels(l, color, range) : this.renderLayerStyle(l, color, range, pct, px, opacityLabel, mode, poly, lines, points)}
      </div>
      <button class="outline close" @click=${() => (this.styling = null)}>${t('common.close')}</button>
    </div>`;
  }

  private renderLayerStyle(
    l: LayerInfo,
    color: (label: string, v: string, on: (v: string) => void) => unknown,
    range: (label: string, v: number, min: number, max: number, step: number, fmt: (v: number) => string, on: (v: number) => void) => unknown,
    pct: (v: number) => string,
    px: (v: number) => string,
    opacityLabel: string,
    mode: ColorMode,
    poly: boolean,
    lines: boolean,
    points: boolean,
  ) {
    const ed = this.editor!;
    const st = l.style;
    const kind = l.geometryKind;
    const set = (style: Partial<LayerStyle>) => ed.updateLayer(l.id, { style });
    const value = (e: Event) => (e.target as HTMLInputElement).value;
    return html`<label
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
      ${this.renderScaleRange(l, 'layer')}`;
  }

  /**
   * Visibilidad por escala de la capa o de sus etiquetas: escala más alejada y más cercana (1:N, vacío
   * = sin límite), cada una con un botón para tomar la escala actual del mapa.
   */
  private renderScaleRange(l: LayerInfo, target: 'layer' | 'labels') {
    const ed = this.editor!;
    const range: ScaleRange = (target === 'layer' ? l.style : l.style.label) ?? {};
    const scale = ed.getScale();
    const shown = ed.isLayerInScale(l.id, target);
    const apply = (patch: ScaleRange) => {
      try {
        ed.setLayerScaleRange(l.id, { minScale: range.minScale, maxScale: range.maxScale, ...patch }, target);
      } catch (err) {
        ed.message('error', err instanceof Error ? err.message : String(err));
      }
    };
    const row = (key: 'minScale' | 'maxScale') => {
      const label = t(key === 'minScale' ? 'style.scale.min' : 'style.scale.max');
      const v = range[key];
      return html`<span>${label}</span>
        <span class="scale-input"
          >1:<input
            type="text"
            inputmode="numeric"
            autocomplete="off"
            list="scale-presets"
            class=${key}
            aria-label=${t('style.scale.input', { limit: label })}
            placeholder=${t('style.scale.none')}
            .value=${live(v ? formatNumber(v) : '')}
            @change=${(e: Event) => {
              const n = parseScale((e.target as HTMLInputElement).value);
              apply({ [key]: n });
              (e.target as HTMLInputElement).value = n ? formatNumber(n) : '';
            }}
        /></span>
        <button class="outline use-current" title=${t('style.scale.useCurrent.title', { scale: scaleText(scale) })} @click=${() => apply({ [key]: roundScale(scale) })}>${t('style.scale.useCurrent')}</button>`;
    };
    return html`<details class="wide group scale" ?open=${hasScaleRange(range)}>
      <summary>${t(target === 'layer' ? 'style.scale' : 'style.scale.labels')}</summary>
      <div class="grid">
        <p class="wide status ${shown ? '' : 'error'}" aria-live="polite">
          ${t('style.scale.now', { scale: scaleText(scale) })} · ${t(shown ? (target === 'layer' ? 'style.scale.visible' : 'style.scale.labelsVisible') : target === 'layer' ? 'style.scale.hidden' : 'style.scale.labelsHidden')}
        </p>
        ${row('minScale')} ${row('maxScale')}
        <datalist id="scale-presets">${SCALE_PRESETS.map((p) => html`<option value=${formatNumber(p)}></option>`)}</datalist>
        <p class="wide status">${t(target === 'layer' ? 'style.scale.hint' : 'style.scale.labelsHint')}</p>
      </div>
    </details>`;
  }

  /** Acerca o aleja el mapa hasta la escala más próxima a la que se ve la capa. */
  private zoomIntoScale(range: ScaleRange, scale: number) {
    const ed = this.editor!;
    if (range.minScale && scale > range.minScale) ed.zoomToScale(range.minScale * 0.98);
    else if (range.maxScale && scale < range.maxScale) ed.zoomToScale(range.maxScale * 1.02);
  }

  /** Pestaña de etiquetas: texto (plantilla con campos y funciones), fuente, halo y colocación. */
  private renderLabels(
    l: LayerInfo,
    color: (label: string, v: string, on: (v: string) => void) => unknown,
    range: (label: string, v: number, min: number, max: number, step: number, fmt: (v: number) => string, on: (v: number) => void) => unknown,
  ) {
    const ed = this.editor!;
    const lb = l.style.label ? normalizeLabel(l.style.label) : null;
    const kind = l.geometryKind;
    const lines = kind === 'LineString' || kind === 'Mixed';
    const notLines = kind !== 'LineString';
    const set = (patch: Partial<LabelStyle>) => ed.setLayerLabel(l.id, patch);
    const value = (e: Event) => (e.target as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement).value;
    const px = (v: number) => `${formatNumber(v)} px`;
    const em = (v: number) => `${formatNumber(v)} em`;
    const deg = (v: number) => `${formatNumber(v)}°`;
    const pct = (v: number) => `${Math.round(v * 100)} %`;
    const check = (label: string, v: boolean, on: (v: boolean) => void) =>
      html`<label class="check"><input type="checkbox" .checked=${v} @change=${(e: Event) => on((e.target as HTMLInputElement).checked)} /><span>${label}</span></label>`;
    const select = <T extends string>(label: string, options: Array<[T, string]>, selected: T, on: (v: T) => void) =>
      html`<label
        ><span>${label}</span
        ><select aria-label=${label} @change=${(e: Event) => on(value(e) as T)}>
          ${options.map(([v, text]) => html`<option value=${v} ?selected=${v === selected}>${text}</option>`)}
        </select><span></span
      ></label>`;
    const text = lb?.text ?? '';
    const err = text ? labelTemplateError(text) : null;
    const fields = new Set(l.fields.map((f) => f.name));
    const unknown = err || !text ? [] : labelFields(text).filter((f) => !fields.has(f));
    let example = '';
    if (text && !err) {
      for (const f of ed.store.getFeatures(l.id).slice(0, 500)) {
        example = evaluateLabel(text, f.properties);
        if (example.trim()) break;
      }
    }
    const ex = (k: 'name' | 'code' | 'spaced' | 'number' | 'none') => t(`style.label.example.${k}`);
    const fn = (key: string) => fnName(LABEL_SNIPPETS.find((s) => s[0] === key)!);
    const first = l.fields[0]?.name ?? 'campo';
    const second = l.fields[1]?.name ?? first;
    return html`<label class="wide" for="label-text">${t('style.label.text')}</label>
      <textarea
        id="label-text"
        class="wide"
        rows="2"
        spellcheck="false"
        autocapitalize="off"
        placeholder=${t('style.label.text.placeholder', { example: `{${ex('name')}} ({${ex('code')}})` })}
        aria-describedby="label-status"
        .value=${live(text)}
        @input=${(e: Event) => set({ text: value(e) })}
      ></textarea>
      <div class="inserts wide">
        <select
          aria-label=${t('style.label.insertField')}
          @change=${(e: Event) => {
            const sel = e.target as HTMLSelectElement;
            if (sel.value) this.insertInLabel(l, sel.value, true);
            sel.value = '';
          }}
        >
          <option value="">${t('style.label.insertField')}</option>
          ${l.fields.map((f) => html`<option value=${f.name}>${f.name}</option>`)}
        </select>
        <select
          aria-label=${t('style.label.insertFunction')}
          @change=${(e: Event) => {
            const sel = e.target as HTMLSelectElement;
            const s = LABEL_SNIPPETS.find(([n]) => n === sel.value);
            if (s) this.insertInLabel(l, snippet(s, innerRef(first), innerRef(second)), false);
            sel.value = '';
          }}
        >
          <option value="">${t('style.label.insertFunction')}</option>
          ${LABEL_SNIPPETS.map((s) => html`<option value=${s[0]}>${fnName(s)} · ${t(`style.label.fn.${s[0]}` as UiKey)}</option>`)}
        </select>
      </div>
      <p id="label-status" class="wide status ${err ? 'error' : ''}" aria-live="polite">
        ${err
          ? coreT(err.key, err.params)
          : unknown.length
            ? t('style.label.unknownFields', { fields: unknown.join(', ') })
            : example
              ? html`${t('style.label.example')} <q>${example}</q>`
              : text
                ? t('style.label.noExample')
                : t('style.label.hint')}
      </p>
      <details class="wide help">
        <summary>${t('style.label.help')}</summary>
        <p>
          ${t('style.label.help.text', {
            field: `{${ex('name')}}`,
            spaced: `{[${ex('spaced')}]}`,
            upper: `{${fn('MAYUS')}(${ex('name')})}`,
            coalesce: `{${fn('SI_VACIO')}(${ex('number')}, "${ex('none')}")}`,
          })}
        </p>
        <ul>
          ${LABEL_SNIPPETS.map((s) => html`<li><code>${snippet(s, t('style.label.help.arg1'), t('style.label.help.arg2'))}</code> — ${t(`style.label.fn.${s[0]}` as UiKey)}</li>`)}
        </ul>
      </details>
      ${lb
        ? html`<details class="wide group" open>
              <summary>${t('style.label.font')}</summary>
              <div class="grid">
                ${select(t('style.label.typeface'), ed.labelFonts.map((f) => [f.id, f.name ?? (['sans', 'serif', 'condensed', 'mono'].includes(f.id) ? t(`style.label.font.${f.id}` as UiKey) : f.id)] as [string, string]), lb.font, (font) => set({ font }))}
                <div class="checks">${check(t('style.label.bold'), lb.bold, (bold) => set({ bold }))} ${check(t('style.label.italic'), lb.italic, (italic) => set({ italic }))}</div>
                ${range(t('style.label.size'), lb.size, 6, 40, 1, px, (size) => set({ size }))}
                ${color(t('style.label.color'), lb.color, (c) => set({ color: c }))}
                ${range(t('style.label.opacity'), lb.opacity, 0.1, 1, 0.05, pct, (opacity) => set({ opacity }))}
              </div>
            </details>
            <details class="wide group">
              <summary>${t('style.label.halo')}</summary>
              <div class="grid">
                ${color(t('style.label.halo.color'), lb.haloColor, (haloColor) => set({ haloColor }))}
                ${range(t('style.label.halo.width'), lb.haloWidth, 0, 10, 0.5, px, (haloWidth) => set({ haloWidth }))}
                ${range(t('style.label.halo.blur'), lb.haloBlur, 0, 5, 0.5, px, (haloBlur) => set({ haloBlur }))}
              </div>
            </details>
            <details class="wide group">
              <summary>${t('style.label.placement')}</summary>
              <div class="grid">
                ${notLines ? select(t('style.label.position'), POSITIONS.map((p) => [p, t(`style.label.position.${p}` as UiKey)]), lb.position, (position) => set({ position })) : nothing}
                ${notLines && lb.position !== 'center' ? range(t('style.label.distance'), lb.distance, 0, 3, 0.1, em, (distance) => set({ distance })) : nothing}
                ${lb.position !== 'free' || !notLines
                  ? html`${range(t('style.label.offsetX'), lb.offsetX, -5, 5, 0.1, em, (offsetX) => set({ offsetX }))}
                    ${range(t('style.label.offsetY'), lb.offsetY, -5, 5, 0.1, em, (offsetY) => set({ offsetY }))}`
                  : nothing}
                ${lines
                  ? html`${select(t('style.label.linePlacement'), LINE_PLACEMENTS.map((p) => [p, t(`style.label.linePlacement.${p}` as UiKey)]), lb.linePlacement, (linePlacement) => set({ linePlacement }))}
                    ${lb.linePlacement === 'line' ? range(t('style.label.lineSpacing'), lb.lineSpacing, 50, 1000, 50, px, (lineSpacing) => set({ lineSpacing })) : nothing}`
                  : nothing}
                ${range(t('style.label.rotate'), lb.rotate, -180, 180, 5, deg, (rotate) => set({ rotate }))}
                ${select(t('style.label.justify'), JUSTIFY.map((j) => [j, t(`style.label.justify.${j}` as UiKey)]), lb.justify, (justify) => set({ justify }))}
                ${range(t('style.label.maxWidth'), lb.maxWidth, 2, 40, 1, em, (maxWidth) => set({ maxWidth }))}
                ${range(t('style.label.lineHeight'), lb.lineHeight, 0.8, 3, 0.1, em, (lineHeight) => set({ lineHeight }))}
                ${range(t('style.label.letterSpacing'), lb.letterSpacing, 0, 1, 0.05, em, (letterSpacing) => set({ letterSpacing }))}
                <div class="checks">${check(t('style.label.allowOverlap'), lb.allowOverlap, (allowOverlap) => set({ allowOverlap }))}</div>
                <button class="outline reset" @click=${() => set({ ...DEFAULT_LABEL, text: lb.text, font: lb.font, bold: lb.bold, italic: lb.italic, size: lb.size, color: lb.color, opacity: lb.opacity, haloColor: lb.haloColor, haloWidth: lb.haloWidth, haloBlur: lb.haloBlur })}>
                  ${t('style.label.placement.reset')}
                </button>
              </div>
            </details>
            ${this.renderScaleRange(l, 'labels')}
            <button class="outline remove-label" @click=${() => ed.setLayerLabel(l.id, null)}>${t('style.label.remove')}</button>`
        : nothing}`;
  }

  /** Inserta un campo o una función en el texto de la etiqueta, donde está el cursor (o al final). */
  private insertInLabel(l: LayerInfo, what: string, isField: boolean) {
    const area = this.renderRoot.querySelector<HTMLTextAreaElement>('#label-text');
    const text = area?.value ?? l.style.label?.text ?? '';
    const focused = area && this.renderRoot instanceof ShadowRoot && this.renderRoot.activeElement === area;
    const start = area && (focused || area.selectionStart || area.selectionEnd) ? area.selectionStart : text.length;
    const end = area && (focused || area.selectionStart || area.selectionEnd) ? area.selectionEnd : text.length;
    const before = text.slice(0, start);
    // Dentro de unas llaves ya abiertas (p. ej. en los argumentos de una función) no se añaden otras
    const inside = (before.match(/\{/g)?.length ?? 0) > (before.match(/\}/g)?.length ?? 0);
    const piece = inside ? (isField ? innerRef(what) : what) : isField ? fieldRef(what) : `{${what}}`;
    const next = before + piece + text.slice(end);
    this.editor!.setLayerLabel(l.id, { text: next });
    if (area) {
      area.value = next;
      const pos = start + piece.length;
      area.focus();
      area.setSelectionRange(pos, pos);
    }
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

  private toggleMenu(key: string) {
    this.menu = this.menu === key ? null : key;
  }

  /**
   * Capas (de arriba abajo) con la cabecera de cada grupo delante de las suyas. Las flechas se
   * deshabilitan en los extremos: dentro del grupo para sus capas y entre bloques para el resto.
   */
  private renderList(layers: LayerInfo[], shown: LayerInfo[], groups: Map<string, LayerGroup>, active: string | null, filtering: boolean) {
    // Bloques de arriba abajo: capas sueltas o grupos enteros
    const units: Array<{ group: string | null; ids: string[] }> = [];
    for (const l of layers) {
      const last = units.at(-1);
      if (l.group && last?.group === l.group) last.ids.push(l.id);
      else units.push({ group: l.group ?? null, ids: [l.id] });
    }
    const unitOf = (l: LayerInfo) => units.findIndex((u) => u.ids.includes(l.id));
    const out: unknown[] = [];
    let current: string | null = null;
    for (const l of shown) {
      const g = l.group && groups.has(l.group) ? groups.get(l.group)! : null;
      const u = unitOf(l);
      if (g && g.id !== current) {
        out.push(this.renderGroup(g, units[u]!.ids.length, u === 0, u === units.length - 1, filtering));
      }
      current = g?.id ?? null;
      if (g && g.collapsed && !filtering) continue;
      const ids = units[u]!.ids;
      const top = g ? ids[0] === l.id : u === 0;
      const bottom = g ? ids.at(-1) === l.id : u === units.length - 1;
      out.push(this.renderLayer(l, l.id === active, top, bottom));
    }
    return out;
  }

  /** Cabecera de un grupo: ojo de tres estados, plegar, nombre (doble clic: renombrar) y acciones. */
  private renderGroup(g: LayerGroup, count: number, top: boolean, bottom: boolean, filtering: boolean) {
    const ed = this.editor!;
    const vis = ed.getLayerGroupVisibility(g.id);
    const open = !g.collapsed || filtering;
    return html`<li class="group-row" data-group=${g.id}>
      <button
        class="icon ${vis === 'some' ? 'partial' : ''}"
        title=${t(vis === 'all' ? 'group.hide' : 'group.show', { name: g.name })}
        aria-label=${t(vis === 'all' ? 'group.hide' : 'group.show', { name: g.name })}
        aria-pressed=${vis === 'all' ? 'true' : vis === 'none' ? 'false' : 'mixed'}
        @click=${() => ed.setLayerGroupVisible(g.id, vis !== 'all')}
      >
        ${vis === 'none' ? icons.eyeOff : icons.eye}
      </button>
      <button
        class="icon caret"
        title=${t(open ? 'group.collapse' : 'group.expand', { name: g.name })}
        aria-label=${t(open ? 'group.collapse' : 'group.expand', { name: g.name })}
        aria-expanded=${open ? 'true' : 'false'}
        ?disabled=${filtering}
        @click=${() => ed.setLayerGroupCollapsed(g.id, !g.collapsed)}
      >
        ${open ? icons.caret : icons.caretRight}
      </button>
      <div class="name" title=${g.name} @dblclick=${() => (this.renamingGroup = g.id)}>
        ${this.renamingGroup === g.id
          ? html`<input
              class="group-name"
              aria-label=${t('group.name')}
              .value=${g.name}
              @click=${(e: Event) => e.stopPropagation()}
              @keydown=${(e: KeyboardEvent) => {
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                if (e.key === 'Escape') this.renamingGroup = null;
              }}
              @blur=${(e: Event) => {
                if (this.renamingGroup) ed.renameLayerGroup(g.id, (e.target as HTMLInputElement).value);
                this.renamingGroup = null;
              }}
            />`
          : g.name}
        <small>${t('group.count', { count })}</small>
      </div>
      <div class="actions">
        <button title=${t('group.up')} aria-label=${t('group.up')} ?disabled=${top} @click=${() => ed.moveLayerGroup(g.id, 1)}>${icons.up}</button>
        <button title=${t('group.down')} aria-label=${t('group.down')} ?disabled=${bottom} @click=${() => ed.moveLayerGroup(g.id, -1)}>${icons.down}</button>
        <button title=${t('group.zoom')} aria-label=${t('group.zoom')} @click=${() => ed.zoomToLayerGroup(g.id)}>${icons.zoom}</button>
        <button title=${t('group.download')} aria-label=${t('group.download')} @click=${() => this.fire('me-open-export', { groupId: g.id })}>${icons.download}</button>
        <button title=${t('group.ungroup')} aria-label=${t('group.ungroup')} @click=${() => confirm(t('group.ungroup.confirm', { name: g.name, count })) && ed.ungroupLayers(g.id)}>${icons.ungroup}</button>
        <button class="danger" title=${t('group.remove')} aria-label=${t('group.remove')} @click=${() => this.removeGroup(g)}>${icons.trash}</button>
      </div>
    </li>`;
  }

  /** Menú «Mover a grupo» de una capa: grupo nuevo, los existentes y «Sin grupo». */
  private renderMoveMenu(l: LayerInfo) {
    const ed = this.editor!;
    const groups = ed.getLayerGroups().filter((g) => g.id !== l.group);
    const pick = (fn: () => void) => () => {
      this.menu = null;
      fn();
    };
    return html`<div class="menu-list" role="menu" aria-label=${t('layers.moveToGroup')} @keydown=${this.menuKey}>
      <button role="menuitem" @click=${pick(() => this.newGroup(l.id))}>${icons.plus} ${t('group.new')}</button>
      ${groups.map((g) => html`<button role="menuitem" @click=${pick(() => ed.setLayerGroup(l.id, g.id))}>${icons.folder} ${g.name}</button>`)}
      ${l.group ? html`<button role="menuitem" @click=${pick(() => ed.setLayerGroup(l.id, null))}>${icons.close} ${t('group.none')}</button>` : nothing}
    </div>`;
  }

  /** Visibilidad de todas las capas (también las WMS/WMTS). */
  private renderVisibility() {
    const ed = this.editor!;
    const btn = (icon: unknown, text: string, title: string, fn: () => void) => html`<button class="outline" title=${title} aria-label=${title} @click=${fn}>${icon}<span>${text}</span></button>`;
    return html`<div class="visibility" role="group" aria-label=${t('layers.visibility')}>
      ${btn(icons.eye, t('layers.showAll'), t('layers.showAll.title'), () => ed.setAllLayersVisible(true))}
      ${btn(icons.eyeOff, t('layers.hideAll'), t('layers.hideAll.title'), () => ed.setAllLayersVisible(false))}
      ${btn(icons.selectInvert, t('layers.invert'), t('layers.invert.title'), () => ed.invertLayersVisibility())}
    </div>`;
  }

  private menuKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      this.menu = null;
    }
  };

  /** Crea un grupo con la capa y deja su nombre listo para escribir. */
  private newGroup(layerId: string) {
    const ed = this.editor!;
    const names = new Set(ed.getLayerGroups().map((g) => g.name));
    let n = 1;
    while (names.has(t('group.newName', { n }))) n++;
    const g = ed.createLayerGroup(t('group.newName', { n }), [layerId]);
    if (g) this.renamingGroup = g.id;
  }

  private removeGroup(g: LayerGroup) {
    const ed = this.editor!;
    const ids = ed.getLayerGroupLayers(g.id);
    const pending = ids.reduce((n, id) => {
      const ch = ed.store.changeSummary(id);
      return n + ch.new + ch.modified + ch.deleted;
    }, 0);
    const msg = pending ? t('group.remove.unsaved', { name: g.name, count: pending }) : t('group.remove.confirm', { name: g.name, count: ids.length });
    if (!confirm(msg)) return;
    ed.removeLayerGroup(g.id);
  }

  override updated() {
    // El campo del nombre del grupo, listo para escribir al abrirlo
    const input = this.renderRoot.querySelector<HTMLInputElement>('input.group-name');
    if (input && this.renderRoot.ownerDocument && (this.renderRoot as ShadowRoot).activeElement !== input) {
      input.focus();
      input.select();
    }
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
