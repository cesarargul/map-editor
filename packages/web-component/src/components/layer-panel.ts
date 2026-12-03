import { css, html, nothing } from "lit";
import type { GeometryKind, LayerInfo } from "@map-editor/core";
import { SUPPORTED_EXTENSIONS } from "@map-editor/core";
import { EditorConsumer } from "../base.js";
import { icons } from "../icons.js";
import { controls, theme } from "../styles.js";

/** Texto comparable: minúsculas y sin tildes (para filtrar «via» y encontrar «Vía»). */
const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

const KIND_LABEL: Record<GeometryKind, string> = {
  Point: "Puntos",
  LineString: "Líneas",
  Polygon: "Polígonos",
  Mixed: "Mixta",
};

/** Panel de capas: visibilidad, capa activa, color, orden, exportar y abrir ficheros. */
export class MeLayerPanel extends EditorConsumer {
  static override properties = {
    ...EditorConsumer.properties,
    renaming: { state: true },
    creating: { state: true },
    filter: { state: true },
    addMenu: { state: true },
  };
  declare renaming: string | null;
  declare creating: boolean;
  /** Menú «Añadir capas» abierto (archivos o servicio). */
  declare addMenu: boolean;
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
      input[type="color"] {
        width: 22px;
        height: 22px;
        padding: 0;
        border: none;
        background: none;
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
      .actions svg {
        width: 18px;
        height: 18px;
      }
      .empty {
        padding: 12px;
        text-align: center;
      }
      .add-menu {
        display: flex;
        flex-direction: column;
        gap: 4px;
        padding: 0 8px 8px;
      }
      .add-menu button {
        justify-content: flex-start;
      }
      .create {
        display: flex;
        gap: 4px;
        padding: 0 8px 8px;
        flex-wrap: wrap;
      }
      input[type="file"] {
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
      .actions input[type="range"] {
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
    this.creating = false;
    this.addMenu = false;
    this.filter = "";
    this.watch = [
      "raster-layers-changed",
      "layers-changed",
      "active-layer-changed",
      "features-changed",
    ];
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
        <h3>Capas${q ? ` (${shown.length} de ${layers.length})` : ""}</h3>
        <div>
          <button
            class="icon"
            title="Añadir capas: archivos o servicios"
            aria-label="Añadir capas"
            aria-haspopup="menu"
            aria-expanded=${this.addMenu}
            @click=${() => (this.addMenu = !this.addMenu)}
          >
            ${icons.upload}
          </button>
          <button
            class="icon"
            title="Nueva capa"
            aria-label="Nueva capa"
            @click=${() => (this.creating = !this.creating)}
          >
            ${icons.plus}
          </button>
          <button
            class="icon"
            title="Añadir servicio WMS"
            aria-label="Añadir servicio WMS"
            @click=${() => this.fire("me-open-wms")}
          >
            ${icons.globe}
          </button>
        </div>
        <input
          type="file"
          multiple
          accept=${SUPPORTED_EXTENSIONS.map((e) => "." + e).join(",")}
          @change=${this.onFiles}
        />
      </header>
      ${this.addMenu
        ? html`<div class="add-menu" role="menu" aria-label="Añadir capas">
            <button
              class="outline"
              role="menuitem"
              @click=${() => {
                this.addMenu = false;
                this.renderRoot
                  .querySelector<HTMLInputElement>("input[type=file]")!
                  .click();
              }}
            >
              ${icons.upload} Seleccionar archivos
            </button>
            <button
              class="outline"
              role="menuitem"
              @click=${() => {
                this.addMenu = false;
                this.fire("me-open-ogc");
              }}
            >
              ${icons.globe} Servicio OGC API Features…
            </button>
            <button
              class="outline"
              role="menuitem"
              @click=${() => {
                this.addMenu = false;
                this.fire("me-open-postgis");
              }}
            >
              ${icons.database} Base de datos (PostGIS)…
            </button>
          </div>`
        : nothing}
      ${this.creating
        ? html`<div class="create">
            ${(["Point", "LineString", "Polygon"] as const).map(
              (k) =>
                html`<button class="outline" @click=${() => this.create(k)}>
                  ${KIND_LABEL[k]}
                </button>`,
            )}
          </div>`
        : nothing}
      ${layers.length ? this.renderFilter() : nothing}
      <div class="scroll">
        ${layers.length && !shown.length
          ? html`<p class="empty muted">
              Ninguna capa coincide con «${this.filter.trim()}».
            </p>`
          : nothing}
        ${shown.length
          ? html`<ul>
              ${shown.map((l) => {
                const i = layers.indexOf(l);
                return this.renderLayer(
                  l,
                  l.id === active,
                  i === 0,
                  i === layers.length - 1,
                );
              })}
            </ul>`
          : layers.length
            ? nothing
            : html`<p class="empty muted">
                Arrastra aquí ficheros GeoJSON, Shapefile (.zip), KML, GPX,
                GeoPackage o FlatGeobuf, o crea una capa nueva. También puedes
                añadir un servicio WMS (botón del globo).
              </p>`}
        ${this.renderDefaultZ(layers.find((l) => l.id === active))}
        ${this.renderRasters(q)}
      </div>
    `;
  }

  /** Servicios WMS: imágenes por debajo de las capas vectoriales (la de arriba de la lista, encima). */
  private renderRasters(q: string) {
    const ed = this.editor!;
    const all = ed.getRasterLayers().slice().reverse();
    const rasters = q ? all.filter((r) => fold(r.title).includes(q)) : all;
    if (!rasters.length) return nothing;
    return html`<h4 class="sub">Servicios WMS</h4>
      <ul class="rasters">
        ${rasters.map(
          (r) =>
            html`<li data-raster=${r.id}>
              <button
                class="icon"
                title=${r.visible ? "Ocultar" : "Mostrar"}
                aria-label=${r.visible
                  ? "Ocultar capa WMS"
                  : "Mostrar capa WMS"}
                @click=${() =>
                  ed.updateRasterLayer(r.id, { visible: !r.visible })}
              >
                ${r.visible ? icons.eye : icons.eyeOff}
              </button>
              <span class="wms-icon" aria-hidden="true">${icons.globe}</span>
              <div class="name" title=${`${r.title} · ${r.serviceTitle ?? ""}`}>
                ${r.title}
                <small
                  >WMS ·
                  ${r.serviceTitle ?? new URL(r.url).hostname}${r.useProxy
                    ? " · a través del proxy"
                    : ""}</small
                >
              </div>
              <div class="actions">
                <input
                  type="range"
                  min="0"
                  max="1"
                  step="0.05"
                  .value=${String(r.opacity)}
                  title=${`Opacidad ${Math.round(r.opacity * 100)} %`}
                  aria-label="Opacidad de la capa WMS"
                  @input=${(e: Event) =>
                    ed.updateRasterLayer(r.id, {
                      opacity: Number((e.target as HTMLInputElement).value),
                    })}
                />
                <button
                  title="Subir"
                  aria-label="Subir capa WMS"
                  ?disabled=${all.indexOf(r) === 0}
                  @click=${() => ed.moveRasterLayer(r.id, 1)}
                >
                  ${icons.up}
                </button>
                <button
                  title="Bajar"
                  aria-label="Bajar capa WMS"
                  ?disabled=${all.indexOf(r) === all.length - 1}
                  @click=${() => ed.moveRasterLayer(r.id, -1)}
                >
                  ${icons.down}
                </button>
                ${r.bbox
                  ? html`<button
                      title="Zoom a la capa"
                      aria-label="Zoom a la capa WMS"
                      @click=${() => ed.zoomToRasterLayer(r.id)}
                    >
                      ${icons.zoom}
                    </button>`
                  : nothing}
                <button
                  title="Quitar capa"
                  aria-label="Quitar capa WMS"
                  @click=${() => ed.removeRasterLayer(r.id)}
                >
                  ${icons.close}
                </button>
              </div>
              ${r.legendUrl && r.visible
                ? html`<img
                    class="legend"
                    src=${r.legendUrl}
                    alt=${`Leyenda de ${r.title}`}
                    loading="lazy"
                  />`
                : nothing}
            </li>`,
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
        @input=${(e: Event) =>
          (this.filter = (e.target as HTMLInputElement).value)}
        @keydown=${(e: KeyboardEvent) => {
          if (e.key === "Escape" && this.filter) {
            e.stopPropagation();
            this.filter = "";
          }
        }}
      />
      ${this.filter
        ? html`<button
            class="icon clear"
            title="Limpiar el filtro"
            aria-label="Limpiar el filtro"
            @click=${() => {
              this.filter = "";
              this.renderRoot
                .querySelector<HTMLInputElement>(".filter input")
                ?.focus();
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
    return html`<label
      class="defz"
      title="Z de los vértices nuevos que no se enganchan a ningún elemento con cota"
    >
      Z por defecto
      <input
        type="number"
        step="any"
        aria-label="Z por defecto de los vértices nuevos"
        .value=${String(layer.defaultZ)}
        @change=${(e: Event) => {
          const v = Number((e.target as HTMLInputElement).value);
          if (Number.isFinite(v))
            this.editor!.updateLayer(layer.id, { defaultZ: v });
        }}
      />
    </label>`;
  }

  private renderLayer(
    l: LayerInfo,
    active: boolean,
    top: boolean,
    bottom: boolean,
  ) {
    const ed = this.editor!;
    const count = ed.store.featureCount(l.id);
    const ch = ed.store.changeSummary(l.id);
    const crs = l.source.crs + (l.source.crsGuessed ? " (supuesto)" : "");
    return html`<li class=${active ? "active" : ""}>
      <button
        class="icon"
        title=${l.visible ? "Ocultar" : "Mostrar"}
        aria-label=${l.visible ? "Ocultar capa" : "Mostrar capa"}
        @click=${() => ed.setLayerVisible(l.id, !l.visible)}
      >
        ${l.visible ? icons.eye : icons.eyeOff}
      </button>
      <input
        type="color"
        .value=${l.style.color}
        title="Color"
        aria-label="Color de la capa"
        @input=${(e: Event) =>
          ed.updateLayer(l.id, {
            style: { ...l.style, color: (e.target as HTMLInputElement).value },
          })}
      />
      <div
        class="name"
        title="${l.name} · ${crs}${l.source.hasZ ? " · 3D" : ""}"
        @click=${() => ed.setActiveLayer(l.id)}
        @dblclick=${() => (this.renaming = l.id)}
      >
        ${this.renaming === l.id
          ? html`<input
              .value=${l.name}
              @keydown=${(e: KeyboardEvent) => {
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                if (e.key === "Escape") this.renaming = null;
              }}
              @blur=${(e: Event) => {
                const v = (e.target as HTMLInputElement).value.trim();
                if (v && this.renaming) ed.updateLayer(l.id, { name: v });
                this.renaming = null;
              }}
            />`
          : html`${l.name}`}
        <small>
          ${KIND_LABEL[l.geometryKind]} · ${count}
          ${l.source.hasZ ? "· 3D" : ""} · ${l.source.crs}
          ${l.source.format === "ogcapi"
            ? html`·
                <span
                  title=${`Colección «${String(l.source.formatOptions?.["collection"] ?? "")}» de ${String(l.source.formatOptions?.["service"] ?? "")}`}
                  >OGC API</span
                >`
            : nothing}
          ${ch.new
            ? html`<span class="badge new" title="Nuevas">+${ch.new}</span>`
            : nothing}
          ${ch.modified
            ? html`<span class="badge modified" title="Modificadas"
                >~${ch.modified}</span
              >`
            : nothing}
          ${ch.deleted
            ? html`<span class="badge deleted" title="Borradas"
                >−${ch.deleted}</span
              >`
            : nothing}
        </small>
      </div>
      <div class="actions">
        <button
          title="Subir"
          aria-label="Subir capa"
          ?disabled=${top}
          @click=${() => this.move(l.id, 1)}
        >
          ${icons.up}
        </button>
        <button
          title="Bajar"
          aria-label="Bajar capa"
          ?disabled=${bottom}
          @click=${() => this.move(l.id, -1)}
        >
          ${icons.down}
        </button>
        <button
          title="Zoom a la capa"
          aria-label="Zoom a la capa"
          @click=${() => ed.zoomToLayer(l.id)}
        >
          ${icons.zoom}
        </button>
        <button
          title=${l.editable ? "Bloquear edición" : "Permitir edición"}
          aria-label="Bloquear edición"
          @click=${() => ed.updateLayer(l.id, { editable: !l.editable })}
        >
          ${l.editable ? icons.unlock : icons.lock}
        </button>
        <button
          title="Descargar"
          aria-label="Descargar capa"
          @click=${() => this.fire("me-open-export", { layerId: l.id })}
        >
          ${icons.download}
        </button>
        <button
          title="Quitar capa"
          aria-label="Quitar capa"
          @click=${() => this.removeLayer(l)}
        >
          ${icons.close}
        </button>
      </div>
    </li>`;
  }

  private onFiles = (e: Event) => {
    const input = e.target as HTMLInputElement;
    const files = [...(input.files ?? [])];
    input.value = "";
    if (files.length) void this.editor?.loadFiles(files);
  };

  private create(kind: Exclude<GeometryKind, "Mixed">) {
    const name = {
      Point: "Puntos",
      LineString: "Líneas",
      Polygon: "Polígonos",
    }[kind];
    const n = (this.editor?.getLayers().length ?? 0) + 1;
    this.editor?.createLayer(`${name} ${n}`, kind);
    this.editor?.setTool(
      kind === "Point"
        ? "draw-point"
        : kind === "LineString"
          ? "draw-line"
          : "draw-polygon",
    );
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

  private removeLayer(l: LayerInfo) {
    const ch = this.editor!.store.changeSummary(l.id);
    const pending = ch.new + ch.modified + ch.deleted;
    if (
      pending &&
      !confirm(
        `La capa "${l.name}" tiene ${pending} cambios sin descargar. ¿Quitarla igualmente?`,
      )
    )
      return;
    this.editor!.removeLayer(l.id);
  }
}
