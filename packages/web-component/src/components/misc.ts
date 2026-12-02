import { css, html, nothing } from 'lit';
import type { Position, SnapResult, ToolId } from '@map-editor/core';
import { EditorConsumer } from '../base.js';
import { icons } from '../icons.js';
import { controls, theme } from '../styles.js';
import { TOOL_HELP } from './toolbar.js';

/** Selector de mapa base. */
export class MeBasemapSwitcher extends EditorConsumer {
  static override properties = { ...EditorConsumer.properties, open: { state: true } };
  declare open: boolean;
  static override styles = [
    theme,
    controls,
    css`
      :host {
        display: block;
        position: relative;
      }
      .menu {
        position: absolute;
        bottom: calc(100% + 6px);
        left: 0;
        min-width: 230px;
        padding: 6px;
        z-index: 5;
      }
      .group {
        margin: 6px 6px 2px;
      }
      .menu button {
        width: 100%;
        justify-content: flex-start;
      }
      .menu button[aria-checked='true'] {
        font-weight: 600;
        color: var(--me-primary);
      }
      .trigger {
        padding: 6px 10px;
      }
    `,
  ];

  constructor() {
    super();
    this.open = false;
    this.watch = ['basemap-changed'];
  }

  override render() {
    const ed = this.editor;
    if (!ed) return nothing;
    const current = ed.basemaps.find((b) => b.id === ed.getBasemap());
    const groups = [...new Set(ed.basemaps.map((b) => b.group))];
    return html`
      ${this.open
        ? html`<div class="menu panel" role="menu" @keydown=${(e: KeyboardEvent) => e.key === 'Escape' && (this.open = false)}>
            ${groups.map(
              (g) => html`<h3 class="group">${g}</h3>
                ${ed.basemaps
                  .filter((b) => b.group === g)
                  .map(
                    (b) => html`<button role="menuitemradio" aria-checked=${b.id === current?.id} @click=${() => ((this.open = false), ed.setBasemap(b.id))}>${b.name}</button>`,
                  )}`,
            )}
          </div>`
        : nothing}
      <button class="trigger panel" aria-haspopup="menu" aria-expanded=${this.open} title="Mapa base" @click=${() => (this.open = !this.open)}>
        ${icons.map} ${current?.name ?? 'Mapa base'}
      </button>
    `;
  }
}

const SNAP_TEXT: Record<SnapResult['type'], string> = {
  vertex: 'vértice',
  endpoint: 'extremo',
  edge: 'arista',
  midpoint: 'punto medio',
  intersection: 'intersección',
};

const fmt = (n: number | undefined, d: number) => (n === undefined || !Number.isFinite(n) ? '—' : n.toFixed(d));

/** Barra de estado: coordenadas, Z, snap, ayuda de la herramienta y autoguardado. */
export class MeStatusBar extends EditorConsumer {
  static override properties = { ...EditorConsumer.properties, coord: { state: true }, snap: { state: true }, savedAt: { state: true } };
  declare coord: Position | null;
  declare snap: SnapResult | null;
  declare savedAt: number | null;

  static override styles = [
    theme,
    controls,
    css`
      :host {
        display: block;
      }
      .bar {
        display: flex;
        gap: 14px;
        align-items: center;
        padding: 4px 10px;
        font-size: 12px;
        font-variant-numeric: tabular-nums;
        overflow: hidden;
        white-space: nowrap;
      }
      .help {
        flex: 1;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .snap {
        color: var(--me-primary);
      }
      .conflict {
        color: var(--me-deleted);
        font-weight: 600;
      }
      @media (max-width: 640px) {
        .help {
          display: none;
        }
      }
    `,
  ];

  constructor() {
    super();
    this.coord = null;
    this.snap = null;
    this.savedAt = null;
    this.watch = ['tool-changed'];
  }

  protected override editorBound(ed: NonNullable<this['editor']>): void {
    let frame = 0;
    this.track(
      ed.on('pointer-move', (e) => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => {
          this.coord = e.lngLat;
          this.snap = e.snap;
        });
      }),
    );
    this.track(ed.on('autosaved', (e) => (this.savedAt = e.savedAt)));
  }

  override render() {
    const ed = this.editor;
    if (!ed) return nothing;
    const c = this.coord;
    const s = this.snap;
    const z = c?.[2];
    const zv = s?.zValues;
    return html`<div class="bar panel">
      <span>${c ? `${fmt(c[1], 6)}, ${fmt(c[0], 6)}` : '—'}${z !== undefined ? html` · Z ${fmt(z, 2)}` : nothing}</span>
      ${s
        ? s.zConflict
          ? html`<span class="conflict" title="Las geometrías se cruzan en planta pero no a la misma cota">Cruce sin conexión 3D (Z ${fmt(zv?.[0], 2)} / ${fmt(zv?.[1], 2)})</span>`
          : html`<span class="snap">⌖ ${SNAP_TEXT[s.type]} · ${ed.getLayer(s.layerId)?.name ?? ''}</span>`
        : nothing}
      <span class="help muted">${TOOL_HELP[ed.getTool() as ToolId]}</span>
      ${this.savedAt ? html`<span class="muted" title="Autoguardado en este navegador">Guardado ${new Date(this.savedAt).toLocaleTimeString()}</span>` : nothing}
    </div>`;
  }
}

/**
 * Acciones de edición contextuales: terminar/cancelar el dibujo, quitar el último vértice o borrar
 * el vértice tocado. Imprescindible en pantallas táctiles (sin teclado ni doble clic fiable).
 */
export class MeEditActions extends EditorConsumer {
  static override styles = [
    theme,
    controls,
    css`
      :host {
        display: block;
      }
      .bar {
        display: flex;
        gap: 6px;
        padding: 6px;
        flex-wrap: nowrap;
        justify-content: center;
        white-space: nowrap;
      }
      @media (max-width: 400px) {
        button {
          padding: 8px;
        }
      }
      button {
        padding: 8px 12px;
        min-height: 40px;
      }
      .bar.op {
        flex-wrap: wrap;
        align-items: center;
        white-space: normal;
      }
      .hint {
        flex: 1 1 14em;
        padding: 0 6px;
        text-align: center;
      }
      /* Entrada numérica: distancia y rumbo del siguiente tramo */
      form.num {
        display: flex;
        gap: 4px;
        align-items: center;
        flex: none;
        justify-content: center;
      }
      /* En pantallas estrechas, en su propia fila para no ensanchar la barra */
      @media (max-width: 640px) {
        form.num {
          flex: 1 1 100%;
        }
      }
      form.num input {
        width: 8.5em;
        min-height: 40px;
      }
    `,
  ];

  constructor() {
    super();
    this.watch = ['edit-state-changed', 'tool-changed', 'selection-changed'];
  }

  /** Lleva el foco a la distancia con un primer carácter (p. ej. al empezar a teclear un número mientras se dibuja). */
  focusNumeric(initial = ''): boolean {
    const input = this.renderRoot.querySelector<HTMLInputElement>('form.num input.len');
    if (!input) return false;
    input.focus();
    input.value = initial;
    return true;
  }

  private numericForm() {
    return html`<form
      class="num"
      title="Distancia en metros desde el último vértice y rumbo en grados desde el norte, en sentido horario. Sin rumbo, hacia el cursor (o siguiendo el último tramo)."
      @submit=${(e: Event) => {
        e.preventDefault();
        const form = e.target as HTMLFormElement;
        const len = form.querySelector<HTMLInputElement>('input.len')!;
        const az = form.querySelector<HTMLInputElement>('input.az')!;
        const d = Number.parseFloat(len.value.replace(',', '.'));
        const a = az.value.trim() === '' ? null : Number.parseFloat(az.value.replace(',', '.'));
        if (this.editor!.addVertexByDistance(d, a)) {
          len.value = '';
          az.value = '';
          len.focus();
        }
      }}
    >
      <input class="len" type="text" inputmode="decimal" placeholder="Distancia (m)" aria-label="Distancia del siguiente tramo (m)" autocomplete="off" />
      <input class="az" type="text" inputmode="decimal" placeholder="Rumbo (°)" aria-label="Rumbo (grados desde el norte)" autocomplete="off" />
      <button class="outline" type="submit" title="Añadir el vértice a esa distancia (Intro)" aria-label="Añadir vértice a esa distancia">${icons.plus}</button>
    </form>`;
  }

  override render() {
    const ed = this.editor;
    if (!ed) return nothing;
    const s = ed.getEditState();
    const drawing = s.tool === 'draw-line' || s.tool === 'draw-polygon';
    if (drawing && s.sketchVertices > 0) {
      return html`<div class="bar panel op" role="toolbar" aria-label="Acciones de dibujo">
        ${s.numericInput ? this.numericForm() : nothing}
        <button class="primary" ?disabled=${!s.canFinish} @click=${() => ed.finishSketch()}>✓ Terminar</button>
        <button class="outline" @click=${() => ed.undoSketchVertex()}>${icons.undo} Quitar vértice</button>
        <button class="outline" @click=${() => ed.cancelSketch()}>${icons.close} Cancelar</button>
      </div>`;
    }
    // Herramientas de operación (dividir, cortar, rotar…): instrucción, Aplicar y Cancelar
    if (s.hint || s.canApply || s.canCancel) {
      return html`<div class="bar panel op" role="toolbar" aria-label="Acciones de la operación">
        ${s.hint ? html`<span class="hint">${s.hint}</span>` : nothing}
        ${s.numericInput ? this.numericForm() : nothing}
        ${s.canApply ? html`<button class="primary" @click=${() => ed.applyOperation()}>✓ ${s.applyLabel ?? 'Aplicar'}</button>` : nothing}
        ${s.sketchVertices > 0 ? html`<button class="outline" @click=${() => ed.undoSketchVertex()}>${icons.undo} Quitar vértice</button>` : nothing}
        ${s.canCancel ? html`<button class="outline" @click=${() => ed.cancelOperation()}>${icons.close} Cancelar</button>` : nothing}
      </div>`;
    }
    if (s.tool === 'select' && s.activeVertex) {
      return html`<div class="bar panel" role="toolbar" aria-label="Acciones de vértice">
        <button class="outline" @click=${() => ed.deleteActiveVertex()}>${icons.trash} Borrar vértice</button>
      </div>`;
    }
    return nothing;
  }
}
