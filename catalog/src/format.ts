import type { ServiceCatalog } from '../../packages/core/src/catalog.js';
import type { CatalogSource, CheckResult, HarvestReport } from './harvest.js';

/** Un servicio por línea: diferencias legibles en las PR y fichero compacto. */
export function formatCatalog(catalog: ServiceCatalog): string {
  return `{"version":${catalog.version},"services":[\n${catalog.services.map((s) => JSON.stringify(s)).join(',\n')}\n]}\n`;
}

export function formatSources(sources: CatalogSource[]): string {
  return `[\n${sources.map((s) => `  ${JSON.stringify(s).replace(/","/g, '", "').replace(/":/g, '": ')}`).join(',\n')}\n]\n`;
}

/** Resumen para la PR y el resumen del job. */
export function reportMarkdown(catalog: ServiceCatalog, report: HarvestReport): string {
  const layers = catalog.services.reduce((n, s) => n + s.layers.length, 0);
  const lines = [`**${catalog.services.length} servicios · ${layers} capas** (${report.ok.length} responden ahora).`, ''];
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

/** Informe de la comprobación de servicios nuevos (PR que cambian `sources.json`). */
export function checkMarkdown(results: CheckResult[]): string {
  if (!results.length) return 'No hay servicios nuevos que comprobar.\n';
  const bad = results.filter((r) => r.error);
  const lines = [bad.length ? `**${bad.length} de ${results.length} servicios nuevos no valen:** quítalos de \`catalog/sources.json\` antes de fusionar.` : `**Los ${results.length} servicios nuevos responden.**`, '', '| | Servicio | Organismo | Resultado |', '|---|---|---|---|'];
  for (const r of results) {
    const cell = (s: string) => s.replace(/\|/g, '\\|');
    lines.push(`| ${r.error ? '❌' : '✅'} | ${r.source.kind.toUpperCase()} ${cell(r.source.url)} | ${cell(r.source.organism)} | ${r.error ? cell(r.error) : `${cell(r.title ?? '')} · ${r.layers} capas`} |`);
  }
  return `${lines.join('\n')}\n`;
}
