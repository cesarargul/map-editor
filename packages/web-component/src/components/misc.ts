import { css, html, nothing } from 'lit';
import { formatNumber, getLocale, type EditState, type GpsState, type Position, type SnapResult, type ToolId } from '@map-editor/core';
import { EditorConsumer } from '../base.js';
import { icons } from '../icons.js';
import { controls, theme } from '../styles.js';
import { toolText } from './toolbar.js';
import { accuracyText } from './gps.js';
import { t, type UiKey } from '../i18n/index.js';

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
      <button class="trigger panel" aria-haspopup="menu" aria-expanded=${this.open} title=${t('basemap.title')} @click=${() => (this.open = !this.open)}>
        ${icons.map} ${current?.name ?? t('basemap.title')}
      </button>
    `;
  }
}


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
          ? html`<span class="conflict" title=${t('status.zConflict.title')}>${t('status.zConflict', { z1: fmt(zv?.[0], 2), z2: fmt(zv?.[1], 2) })}</span>`
          : html`<span class="snap">⌖ ${t(`snap.${s.type}` as UiKey)} · ${ed.getLayer(s.layerId)?.name ?? ''}</span>`
        : nothing}
      <span class="help muted">${toolText(ed.getTool() as ToolId, 'help')}</span>
      ${this.savedAt ? html`<span class="muted" title=${t('status.autosaved')}>${t('status.saved', { time: new Date(this.savedAt).toLocaleTimeString(getLocale()) })}</span>` : nothing}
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
          min-width: 0;
        }
        form.num input[type='text'] {
          flex: 1 1 0;
          min-width: 0;
        }
      }
      form.num input[type='text'] {
        width: 8.5em;
        min-height: 40px;
      }
      .acc {
        font-variant-numeric: tabular-nums;
        padding: 0 4px;
      }
      .acc.bad {
        color: var(--me-modified);
        font-weight: 600;
      }
      .nodes .short {
        display: none;
      }
      @media (max-width: 640px) {
        .nodes .long {
          display: none;
        }
        .nodes .short {
          display: inline;
        }
      }
      .tin {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        flex: none;
      }
      .tin input[type='text'] {
        width: 6.5em;
        min-height: 40px;
      }
      button.ortho[aria-pressed='true'] {
        background: var(--me-primary);
        color: var(--me-primary-contrast);
        border-color: var(--me-primary);
      }
      button.rec svg {
        color: var(--me-deleted);
      }
      button.rec[aria-pressed='true'] svg {
        color: inherit;
      }
    `,
  ];

  constructor() {
    super();
    this.watch = ['edit-state-changed', 'tool-changed', 'selection-changed', 'gps-changed', 'features-changed', 'snap-config-changed', 'active-layer-changed', 'layers-changed'];
  }

  /** Lleva el foco a la distancia con un primer carácter (p. ej. al empezar a teclear un número mientras se dibuja). */
  focusNumeric(initial = ''): boolean {
    const input = this.renderRoot.querySelector<HTMLInputElement>('form.num input.len');
    if (!input) return false;
    input.focus();
    input.value = initial;
    return true;
  }

  private numericForm(extra: unknown = nothing) {
    return html`<form
      class="num"
      title=${t('numeric.title')}
      @submit=${(e: Event) => {
        e.preventDefault();
        const form = e.target as HTMLFormElement;
        const len = form.querySelector<HTMLInputElement>('input.len')!;
        const az = form.querySelector<HTMLInputElement>('input.az')!;
        const d = Number.parseFloat(len.value.replace(',', '.'));
        const raw = az.value.trim().replace(',', '.');
        // «+30» o «-30»: giro respecto al tramo anterior (positivo a la derecha); sin signo, rumbo
        const relative = raw.startsWith('+') || raw.startsWith('-');
        const a = raw === '' ? null : Number.parseFloat(raw);
        if (this.editor!.addVertexByDistance(d, a, relative)) {
          len.value = '';
          az.value = '';
          len.focus();
        }
      }}
    >
      <input class="len" type="text" inputmode="decimal" placeholder=${t('numeric.distance')} aria-label=${t('numeric.distance.label')} autocomplete="off" />
      <input class="az" type="text" inputmode="text" placeholder=${t('numeric.bearing')} aria-label=${t('numeric.bearing.label')} title=${t('numeric.bearing.title')} autocomplete="off" />
      <button class="outline" type="submit" title=${t('numeric.add.title')} aria-label=${t('numeric.add')}>${icons.plus}</button>
      ${extra}
    </form>`;
  }

  /** Botón de ortogonalidad (tramos a 90°), cuando la herramienta añade vértices desde un ancla. */
  private orthoButton(s: EditState) {
    if (!s.constrainable) return nothing;
    return html`<button type="button" class="outline ortho" aria-pressed=${s.ortho} title=${t('actions.ortho.title')} @click=${() => this.editor!.setOrthoMode(!s.ortho)}>${icons.orthogonal} ${t('actions.ortho')}</button>`;
  }

  /** Datos de la herramienta activa (radio, ancho, distancia, copia…). */
  private toolInputs(s: EditState) {
    const ed = this.editor!;
    return s.inputs.map((i) =>
      i.kind === 'toggle'
        ? html`<label class="tin check"><input type="checkbox" data-input=${i.id} .checked=${i.value} @change=${(e: Event) => ed.setToolInput(i.id, (e.target as HTMLInputElement).checked)} /> ${i.label}</label>`
        : html`<label class="tin"
            >${i.label}
            <input
              type="text"
              inputmode="decimal"
              autocomplete="off"
              data-input=${i.id}
              .value=${i.value === null ? '' : String(i.value)}
              placeholder=${i.placeholder ?? ''}
              @change=${(e: Event) => {
                const raw = (e.target as HTMLInputElement).value.trim().replace(',', '.');
                const v = raw === '' ? null : Number.parseFloat(raw);
                ed.setToolInput(i.id, v !== null && Number.isFinite(v) ? v : null);
              }}
              @keydown=${(e: KeyboardEvent) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
            />
            ${i.unit}</label
          >`,
    );
  }

  /** Captura con el GPS mientras se dibuja: punto o vértice en la posición, grabar el recorrido y promedio en curso. */
  private gpsControls(g: GpsState, linear: boolean) {
    const ed = this.editor!;
    const fix = g.fix;
    const accuracy = fix
      ? html`<span class="acc ${fix.accuracy > g.settings.maxAccuracy ? 'bad' : ''}" title=${t('gps.accuracy', { accuracy: accuracyText(fix.accuracy) })}>${accuracyText(fix.accuracy)}</span>`
      : html`<span class="acc">${t('gps.searching')}</span>`;
    if (g.averaging) {
      return html`<span class="acc" role="status">${t('gps.averaging', { done: g.averaging.done, total: g.averaging.total })}</span>
        <button class="outline" @click=${() => ed.cancelGpsAverage()}>${icons.close} ${t('common.cancel')}</button>`;
    }
    return html`${accuracy}
      <button class=${linear ? 'outline' : 'primary'} ?disabled=${!fix} @click=${() => ed.captureGpsPosition()}>${icons.location} ${t(linear ? 'gps.vertexHere' : 'gps.pointHere')}</button>
      ${linear
        ? html`<button class="outline rec" aria-pressed=${g.recording} title=${t(g.recording ? 'gps.pause.title' : 'gps.record.title', { distance: formatNumber(g.settings.minDistance) })} @click=${() => ed.setGpsRecording(!g.recording)}>
            ${g.recording ? icons.pause : icons.record} ${t(g.recording ? 'gps.pause' : 'gps.record')}
          </button>`
        : nothing}`;
  }

  /** Casilla «Nodos en cruces» de las herramientas que la admiten. */
  private nodeToggle(s: EditState) {
    if (s.nodeCrossings === null) return nothing;
    return html`<label class="tin check nodes" title=${t('actions.nodeCrossings.title')}
      ><input type="checkbox" data-input="nodeCrossings" aria-label=${t('actions.nodeCrossings')} .checked=${s.nodeCrossings} @change=${(e: Event) => this.editor!.setNodeCrossings((e.target as HTMLInputElement).checked)} />
      <span class="long">${t('actions.nodeCrossings')}</span><span class="short" aria-hidden="true">${t('actions.nodeCrossings.short')}</span></label
    >`;
  }

  override render() {
    const ed = this.editor;
    if (!ed) return nothing;
    const s = ed.getEditState();
    const drawing = s.tool === 'draw-line' || s.tool === 'draw-polygon';
    const gps = ed.getGpsState();
    const withGps = gps.status !== 'off' && (drawing || s.tool === 'draw-point');
    if (drawing && s.sketchVertices > 0) {
      return html`<div class="bar panel op" role="toolbar" aria-label=${t('actions.drawing')}>
        ${withGps ? this.gpsControls(gps, drawing) : nothing}
        ${s.numericInput && !(withGps && gps.recording) ? this.numericForm(html`${this.orthoButton(s)}${this.nodeToggle(s)}`) : html`${this.orthoButton(s)}${this.nodeToggle(s)}`}
        <button class="primary" ?disabled=${!s.canFinish} @click=${() => ed.finishSketch()}>✓ ${t('actions.finish')}</button>
        <button class="outline" @click=${() => ed.undoSketchVertex()}>${icons.undo} ${t('actions.removeVertex')}</button>
        <button class="outline" @click=${() => ed.cancelSketch()}>${icons.close} ${t('common.cancel')}</button>
      </div>`;
    }
    if (withGps) {
      return html`<div class="bar panel op gps" role="toolbar" aria-label=${t('gps.actions')}>${this.gpsControls(gps, drawing)}</div>`;
    }
    // Herramientas de operación (dividir, cortar, rotar…): instrucción, Aplicar y Cancelar
    if (s.hint || s.canApply || s.canCancel || s.inputs.length) {
      return html`<div class="bar panel op" role="toolbar" aria-label=${t('actions.operation')}>
        ${s.hint ? html`<span class="hint">${s.hint}</span>` : nothing}
        ${this.toolInputs(s)}
        ${s.numericInput ? this.numericForm(this.orthoButton(s)) : this.orthoButton(s)}
        ${s.canApply ? html`<button class="primary" @click=${() => ed.applyOperation()}>✓ ${s.applyLabel ?? t('common.apply')}</button>` : nothing}
        ${s.sketchVertices > 0 ? html`<button class="outline" @click=${() => ed.undoSketchVertex()}>${icons.undo} ${t('actions.removeVertex')}</button>` : nothing}
        ${s.canCancel ? html`<button class="outline" @click=${() => ed.cancelOperation()}>${icons.close} ${t('common.cancel')}</button>` : nothing}
        ${this.nodeToggle(s)}
      </div>`;
    }
    const canDelete = s.tool === 'select' && s.activeVertex;
    if (canDelete || s.sharedVertices || s.nodeCrossings !== null) {
      return html`<div class="bar panel op" role="toolbar" aria-label=${t('actions.vertex')}>
        ${this.nodeToggle(s)}
        ${s.sharedVertices
          ? html`<label class="tin check" title=${t('actions.linkShared.title')}
              ><input type="checkbox" data-input="linkShared" .checked=${s.linkShared} @change=${(e: Event) => ed.setLinkSharedVertices((e.target as HTMLInputElement).checked)} />
              ${t('actions.linkShared')}</label
            >`
          : nothing}
        ${canDelete ? html`<button class="outline" @click=${() => ed.deleteActiveVertex()}>${icons.trash} ${t('actions.deleteVertex')}</button>` : nothing}
      </div>`;
    }
    return nothing;
  }
}
