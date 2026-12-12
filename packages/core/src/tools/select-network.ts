import type { Feature } from 'geojson';
import type { Tool, ToolContext, ToolPointerEvent } from './tool.js';
import { tr } from '../messages/index.js';

/**
 * Seleccionar red conectada: cada toque sobre una entidad selecciona toda su red (lo unido por
 * vértices comunes en las capas que forman nodo). Con Mayús o «Añadir a la selección», la añade a
 * lo que ya había. Tocar fuera vacía la selección.
 */
export class SelectNetworkTool implements Tool {
  readonly id = 'select-network' as const;
  private ctx!: ToolContext;

  activate(ctx: ToolContext): void {
    this.ctx = ctx;
  }

  deactivate(): void {}

  snapRequest(): null {
    return null;
  }

  onClick(e: ToolPointerEvent): void {
    const hit = this.ctx.hitTest(e.point, 4)[0];
    if (!hit) {
      if (!e.addKey) this.ctx.setSelection([]);
      return;
    }
    void this.ctx.selectNetwork(hit, e.addKey);
  }

  onKeyDown(e: KeyboardEvent): boolean {
    if (e.key !== 'Escape') return false;
    this.ctx.setTool('select');
    return true;
  }

  overlay(): Feature[] {
    return [];
  }

  cursor(): string {
    return 'pointer';
  }

  editState() {
    return { hint: tr('core.hint.selectNetwork') };
  }
}
