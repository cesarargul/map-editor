import { css, html, nothing } from 'lit';
import type { CommandId, ToolId } from '@map-editor/core';
import { EditorConsumer } from '../base.js';
import { icons } from '../icons.js';
import { controls, theme } from '../styles.js';

/** Herramientas de operación sobre geometrías (se activan y se usan en el mapa). */
export const GEOMETRY_TOOLS: Array<{ id: ToolId; label: string; icon: keyof typeof icons; help: string }> = [
  {
    id: 'continue-line',
    label: 'Continuar línea',
    icon: 'continueLine',
    help: 'Añade vértices a una línea desde uno de sus extremos. Toca la línea, su extremo y los vértices nuevos; termina con doble clic, Intro o Aplicar.',
  },
  {
    id: 'split-line',
    label: 'Dividir línea',
    icon: 'split',
    help: 'Toca una línea donde quieras cortarla: queda dividida en dos entidades con los mismos atributos.',
  },
  {
    id: 'rotate',
    label: 'Rotar',
    icon: 'rotate',
    help: 'Gira la selección arrastrando en el mapa alrededor de su centro (toca para mover el centro). Mayús: de 15 en 15°.',
  },
  {
    id: 'scale',
    label: 'Escalar',
    icon: 'scale',
    help: 'Agranda o reduce la selección arrastrando en el mapa respecto a su centro (toca para moverlo). Mayús: de décima en décima.',
  },
  {
    id: 'cut-polygon',
    label: 'Cortar polígono',
    icon: 'cut',
    help: 'Toca el polígono y dibuja una línea que lo atraviese; al aplicar, cada trozo pasa a ser una entidad con los mismos atributos.',
  },
];

const COMMAND_ICON: Record<CommandId, keyof typeof icons> = {
  'reverse-line': 'reverse',
  merge: 'merge',
};

/**
 * Menú «Geometría»: acciones inmediatas sobre la selección (invertir, unir…) y herramientas de
 * operación (dividir, cortar…). Muestra por qué no se puede usar cada una en este momento.
 */
export class MeGeometryMenu extends EditorConsumer {
  static override styles = [
    theme,
    controls,
    css`
      :host {
        display: block;
      }
      .menu {
        padding: 6px 0;
        max-height: inherit;
        overflow: auto;
      }
      header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 0 6px 4px 12px;
      }
      h4 {
        margin: 8px 12px 4px;
        font-size: 11px;
        font-weight: 600;
        color: var(--me-fg-muted);
      }
      ul {
        list-style: none;
        margin: 0;
        padding: 0 4px;
      }
      .item {
        width: 100%;
        text-align: left;
        align-items: flex-start;
        padding: 8px;
        gap: 10px;
      }
      .item svg {
        flex: none;
        width: 20px;
        height: 20px;
        margin-top: 1px;
      }
      .item span {
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
      }
      .item strong {
        font-weight: 600;
      }
      .item small {
        color: var(--me-fg-muted);
        font-size: 12px;
        white-space: normal;
      }
      .item[aria-pressed='true'] {
        background: color-mix(in srgb, var(--me-primary) 14%, transparent);
      }
      /* Las no disponibles se ven atenuadas pero se lee el motivo */
      .item:disabled {
        opacity: 1;
      }
      .item:disabled strong,
      .item:disabled svg {
        opacity: 0.45;
      }
    `,
  ];

  constructor() {
    super();
    this.watch = ['clipboard-changed', 'commands-changed', 'selection-changed', 'tool-changed', 'available-tools-changed', 'active-layer-changed', 'layers-changed'];
  }

  override render() {
    const ed = this.editor;
    if (!ed) return nothing;
    const commands = ed.getCommands();
    const tool = ed.getTool();
    return html`<div class="menu" role="menu" aria-label="Herramientas de geometría" @keydown=${(e: KeyboardEvent) => e.key === 'Escape' && this.fire('me-close-geometry-menu')}>
      <header>
        <h3>Geometría</h3>
        <button class="icon" aria-label="Cerrar el menú de geometría" @click=${() => this.fire('me-close-geometry-menu')}>${icons.close}</button>
      </header>
      ${GEOMETRY_TOOLS.length
        ? html`<h4>Herramientas</h4>
            <ul>
              ${GEOMETRY_TOOLS.map((t) => {
                const ok = ed.isToolAvailable(t.id);
                return html`<li>
                  <button
                    class="item"
                    role="menuitem"
                    data-tool=${t.id}
                    aria-pressed=${tool === t.id}
                    ?disabled=${!ok}
                    @click=${() => {
                      ed.setTool(t.id);
                      this.fire('me-close-geometry-menu');
                    }}
                  >
                    ${icons[t.icon]}<span><strong>${t.label}</strong><small>${ok ? t.help : this.toolReason(t.id)}</small></span>
                  </button>
                </li>`;
              })}
            </ul>`
        : nothing}
      ${this.renderClipboard()}
      <h4>Sobre la selección</h4>
      <ul>
        ${commands.map(
          (c) => html`<li>
            <button
              class="item"
              role="menuitem"
              data-command=${c.id}
              ?disabled=${!c.available}
              @click=${() => {
                if (ed.runCommand(c.id)) this.fire('me-close-geometry-menu');
              }}
            >
              ${icons[COMMAND_ICON[c.id]]}<span><strong>${c.label}</strong><small>${c.available ? c.description : c.reason}</small></span>
            </button>
          </li>`,
        )}
        ${this.distanceItem('offset', 'offset', 'Desplazar en paralelo…', ed.getOffsetAvailability(), 'Crea (o mueve) una paralela de las líneas seleccionadas a la distancia que indiques.')}
        ${this.distanceItem('buffer', 'buffer', 'Zona de influencia (buffer)…', ed.getBufferAvailability(), 'Crea polígonos a una distancia de la selección (en polígonos, una distancia negativa los encoge).')}
        ${this.distanceItem('centerline', 'centerline', 'Ejes de polígonos…', ed.getCenterlineAvailability(), 'Crea la línea central de los polígonos alargados seleccionados (calles, ríos, canales…).')}
      </ul>
    </div>`;
  }

  /** Opción que pide una distancia en un diálogo (paralela, zona de influencia). */
  private distanceItem(kind: 'offset' | 'buffer' | 'centerline', icon: keyof typeof icons, label: string, reason: string | null, help: string) {
    return html`<li>
      <button
        class="item"
        role="menuitem"
        data-action=${kind}
        ?disabled=${!!reason}
        @click=${() => {
          this.fire('me-close-geometry-menu');
          this.fire('me-open-distance-dialog', { kind });
        }}
      >
        ${icons[icon]}<span><strong>${label}</strong><small>${reason ?? help}</small></span>
      </button>
    </li>`;
  }

  /** Copiar la selección y pegar en la capa activa (con emparejamiento de atributos si hace falta). */
  private renderClipboard() {
    const ed = this.editor!;
    const sel = ed.getSelection().length;
    const plan = ed.getPastePlan();
    const clip = ed.getClipboardInfo();
    const n = (k: number) => (k === 1 ? '1 entidad' : `${k} entidades`);
    return html`<h4>Copiar y pegar</h4>
      <ul>
        <li>
          <button
            class="item"
            role="menuitem"
            data-action="copy"
            ?disabled=${!sel}
            @click=${() => {
              if (ed.copySelection()) this.fire('me-close-geometry-menu');
            }}
          >
            ${icons.copy}<span><strong>Copiar</strong><small>${sel ? `Copia ${n(sel)} seleccionada${sel === 1 ? '' : 's'} (Ctrl+C).` : 'Selecciona las entidades que quieres copiar.'}</small></span>
          </button>
        </li>
        <li>
          <button
            class="item"
            role="menuitem"
            data-action="paste"
            ?disabled=${!!plan.reason}
            @click=${() => {
              ed.requestPaste();
              this.fire('me-close-geometry-menu');
            }}
          >
            ${icons.paste}<span
              ><strong>Pegar${plan.targetLayerName ? ` en «${plan.targetLayerName}»` : ''}</strong
              ><small
                >${plan.reason ??
                `${n(plan.count)} de «${clip?.layerName}» en la misma posición (Ctrl+V)${plan.rejected ? `; ${plan.rejected} no encaja${plan.rejected === 1 ? '' : 'n'} en la capa` : ''}${plan.needsMapping ? '. Elegirás cómo pasar los atributos.' : '.'}`}</small
              ></span
            >
          </button>
        </li>
      </ul>`;
  }

  private toolReason(id: ToolId): string {
    return this.editor?.getToolUnavailableReason(id) || 'No disponible con la capa activa.';
  }
}
