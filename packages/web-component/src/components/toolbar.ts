import { css, html } from 'lit';
import type { ToolId } from '@map-editor/core';
import { EditorConsumer } from '../base.js';
import { icons } from '../icons.js';
import { controls, theme } from '../styles.js';
import { GEOMETRY_TOOLS } from './geometry-menu.js';

const TOOLS: Array<{ id: ToolId; label: string; key: string; icon: keyof typeof icons; help: string }> = [
  { id: 'select', label: 'Seleccionar y editar vértices', key: 'V', icon: 'select', help: 'Clic: seleccionar · Mayús+clic o botón «Añadir a la selección»: añadir/quitar · Mayús+arrastrar (o arrastrar con ese botón activo): rectángulo · Arrastrar vértice: mover · Alt+clic en vértice: borrar · Arrastrar punto medio: insertar vértice' },
  { id: 'draw-point', label: 'Dibujar punto', key: 'P', icon: 'point', help: 'Clic para añadir un punto' },
  { id: 'draw-line', label: 'Dibujar línea', key: 'L', icon: 'line', help: 'Clic: añadir vértice · Doble clic o Intro: terminar · Retroceso: quitar último · Esc: cancelar' },
  { id: 'draw-polygon', label: 'Dibujar polígono', key: 'G', icon: 'polygon', help: 'Clic: añadir vértice · Clic en el primero, doble clic o Intro: cerrar · Esc: cancelar' },
  { id: 'move', label: 'Mover entidades', key: 'M', icon: 'move', help: 'Arrastrar una entidad o la selección. El vértice más cercano al cursor se engancha.' },
  { id: 'measure', label: 'Medir distancias y áreas', key: 'R', icon: 'ruler', help: 'Toca puntos para medir la longitud (en planta y en 3D con la Z de los enganches) y, con 3 o más, el área. Doble clic, Intro o Terminar acaba la medida.' },
  { id: 'info', label: 'Información de capas WMS/WMTS', key: 'I', icon: 'info', help: 'Toca el mapa para consultar a la vez todas las capas WMS y WMTS visibles (GetFeatureInfo). Los resultados aparecen en un panel, una sección por capa.' },
  { id: 'vertices', label: 'Tabla de vértices', key: 'E', icon: 'vertices', help: 'Selecciona una entidad para listar sus vértices y editar sus coordenadas. Toca un vértice en el mapa o una fila de la tabla para localizarlo; también se pueden arrastrar, insertar y borrar.' },
];

export const TOOL_HELP = Object.fromEntries([...TOOLS, ...GEOMETRY_TOOLS].map((t) => [t.id, t.help])) as Record<ToolId, string>;

/** Barra de herramientas de edición. */
export class MeToolbar extends EditorConsumer {
  static override properties = { ...EditorConsumer.properties, issuesOpen: { type: Boolean }, geometryOpen: { type: Boolean } };
  /** El menú «Geometría» está abierto. */
  declare geometryOpen: boolean;
  /** El panel de validación está abierto (botón pulsado). */
  declare issuesOpen: boolean;
  static override styles = [
    theme,
    controls,
    css`
      :host {
        display: block;
      }
      .bar {
        display: flex;
        flex-direction: column;
        gap: 2px;
        padding: 4px;
      }
      .sep {
        height: 1px;
        background: var(--me-border);
        margin: 4px 2px;
      }
      /* También con el puntero encima: en pantallas táctiles el «hover» se queda tras tocar */
      button[aria-pressed='true'],
      button[aria-pressed='true']:hover:not(:disabled) {
        background: var(--me-primary);
        color: var(--me-primary-contrast);
      }
      button.snap[aria-pressed='false'] {
        opacity: 0.6;
      }
      .issues {
        position: relative;
      }
      .issues .count {
        position: absolute;
        top: 0;
        right: 0;
        min-width: 16px;
        padding: 0 4px;
        border-radius: 8px;
        font-size: 10px;
        line-height: 16px;
        text-align: center;
        color: #fff;
        background: var(--me-modified);
        pointer-events: none;
      }
      .issues .count.error {
        background: var(--me-deleted);
      }
      @media (max-width: 640px) {
        .bar {
          flex-direction: row;
          flex-wrap: nowrap;
          overflow-x: auto;
          scrollbar-width: none;
        }
        button.icon {
          padding: 8px;
          flex: none;
        }
        .sep {
          width: 1px;
          height: auto;
          margin: 2px 4px;
        }
      }
    `,
  ];

  constructor() {
    super();
    this.issuesOpen = false;
    this.geometryOpen = false;
    this.watch = ['validation-changed', 'tool-changed', 'history-changed', 'selection-changed', 'snap-config-changed', 'selection-mode-changed', 'active-layer-changed', 'layers-changed', 'available-tools-changed'];
  }

  override render() {
    const ed = this.editor;
    if (!ed) return html``;
    const tool = ed.getTool();
    const snap = ed.getSnapConfig().enabled;
    const sel = ed.getSelection().length;
    const additive = ed.isAdditiveSelection();
    return html`<div class="bar panel" role="toolbar" aria-label="Herramientas de edición">
      ${TOOLS.filter((t) => ed.isToolAvailable(t.id)).map(
        (t) => html`<button class="icon" title="${t.label} (${t.key})" aria-label=${t.label} aria-pressed=${tool === t.id} @click=${() => ed.setTool(t.id)}>
          ${icons[t.icon]}
        </button>`,
      )}
      <button
        class="icon"
        title="Geometría: invertir, dividir, unir… (menú)"
        aria-label="Herramientas de geometría"
        aria-haspopup="menu"
        aria-expanded=${this.geometryOpen}
        aria-pressed=${this.geometryOpen || GEOMETRY_TOOLS.some((t) => t.id === tool)}
        @click=${() => this.fire('me-toggle-geometry-menu')}
      >
        ${icons.geometry}
      </button>
      <div class="sep"></div>
      <button
        class="icon"
        title="Añadir a la selección ${additive ? 'activado' : 'desactivado'}: cada toque añade o quita entidades y arrastrar dibuja un rectángulo (como Mayús)"
        aria-label="Añadir a la selección"
        aria-pressed=${additive}
        @click=${() => ed.setAdditiveSelection(!additive)}
      >
        ${icons.selectAdd}
      </button>
      <button class="icon" title="Borrar selección (Supr)" aria-label="Borrar selección" ?disabled=${!sel} @click=${() => ed.deleteSelected()}>${icons.trash}</button>
      <button class="icon" title="Deshacer (Ctrl+Z)" aria-label="Deshacer" ?disabled=${!ed.canUndo()} @click=${() => ed.undo()}>${icons.undo}</button>
      <button class="icon" title="Rehacer (Ctrl+Y)" aria-label="Rehacer" ?disabled=${!ed.canRedo()} @click=${() => ed.redo()}>${icons.redo}</button>
      <div class="sep"></div>
      <button class="icon snap" title="Snapping ${snap ? 'activado' : 'desactivado'} (S)" aria-label="Snapping" aria-pressed=${snap} @click=${() => ed.setSnapping(!snap)}>
        ${icons.magnet}
      </button>
      <button class="icon" title="Configurar snapping" aria-label="Configurar snapping" @click=${() => this.fire('me-open-snap-settings')}>${icons.settings}</button>
      <div class="sep"></div>
      ${this.issuesButton()}
    </div>`;
  }

  private issuesButton() {
    const s = this.editor!.getValidationSummary();
    const n = s.errors + s.warnings;
    const title = s.ran ? `Validación: ${s.errors} errores y ${s.warnings} avisos` : 'Validar geometrías';
    return html`<button class="icon issues" title=${title} aria-label="Validar geometrías" aria-pressed=${!!this.issuesOpen} @click=${() => this.fire('me-toggle-issues-panel')}>
      ${icons.shield}${s.ran && n ? html`<span class="count ${s.errors ? 'error' : ''}" aria-hidden="true">${n > 999 ? '999+' : n}</span>` : ''}
    </button>`;
  }
}
