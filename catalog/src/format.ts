import type { ServiceCatalog } from '../../packages/core/src/catalog.js';
import type { CatalogSource, HarvestReport } from './harvest.js';

export interface DiscoveryResult {
  added: CatalogSource[];
  rejected: Array<{ url: string; error: string }>;
  error?: string;
}

/** Un servicio por línea: diferencias legibles en las PR y fichero compacto. */
export function formatCatalog(catalog: ServiceCatalog): string {
  return `{"version":${catalog.version},"services":[\n${catalog.services.map((s) => JSON.stringify(s)).join(',\n')}\n]}\n`;
}

export function formatSources(sources: CatalogSource[]): string {
  return `[\n${sources.map((s) => `  ${JSON.stringify(s).replace(/","/g, '", "').replace(/":/g, '": ')}`).join(',\n')}\n]\n`;
}

/** Resumen para la PR y el resumen del job. */
export function reportMarkdown(catalog: ServiceCatalog, report: HarvestReport, discovery: DiscoveryResult | null): string {
  const layers = catalog.services.reduce((n, s) => n + s.layers.length, 0);
  const lines = [`**${catalog.services.length} servicios · ${layers} capas** (${report.ok.length} responden ahora).`, ''];
  if (discovery) {
    if (discovery.error) lines.push(`Búsqueda con IA: no ha terminado (${discovery.error}).`, '');
    if (discovery.added.length) {
      lines.push('### Servicios nuevos (propuestos por la IA y verificados)', '');
      for (const s of discovery.added) lines.push(`- ${s.kind.toUpperCase()} · ${s.organism} · ${s.url}`);
      lines.push('');
    }
    if (discovery.rejected.length) {
      lines.push('<details><summary>Propuestas descartadas</summary>', '');
      for (const r of discovery.rejected) lines.push(`- ${r.url}: ${r.error}`);
      lines.push('', '</details>', '');
    }
  }
  if (report.failed.length) {
    lines.push('### No responden (se conservan sus datos anteriores, si los había)', '');
    for (const f of report.failed) lines.push(`- ${f.url}: ${f.error}`);
    lines.push('');
  }
  if (report.empty.length) {
    lines.push('### Sin capas en Web Mercator (no se incluyen)', '');
    for (const u of report.empty) lines.push(`- ${u}`);
    lines.push('');
  }
  return lines.join('\n');
}
