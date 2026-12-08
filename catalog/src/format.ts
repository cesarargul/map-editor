import type { ServiceCatalog } from '../../packages/core/src/catalog.js';
import type { CatalogSource, CheckResult, HarvestReport } from './harvest.js';

/** Un servicio por línea: diferencias legibles en las PR y fichero compacto. */
export function formatCatalog(catalog: ServiceCatalog): string {
  return `{"version":${catalog.version},"services":[\n${catalog.services.map((s) => JSON.stringify(s)).join(',\n')}\n]}\n`;
}

export function formatSources(sources: CatalogSource[]): string {
  return `[\n${sources.map((s) => `  ${JSON.stringify(s).replace(/","/g, '", "').replace(/":/g, '": ')}`).join(',\n')}\n]\n`;
}

/** Máximo de servicios que se listan en cada apartado del informe (el cuerpo de una PR tiene un límite). */
const MAX_LISTED = 150;

const listed = (items: string[]) => [...items.slice(0, MAX_LISTED), ...(items.length > MAX_LISTED ? [`- … y ${items.length - MAX_LISTED} más`] : [])];

/** Resumen para la PR y el resumen del job. */
export function reportMarkdown(catalog: ServiceCatalog, report: HarvestReport, info: { sources?: number; idee?: number; ideeError?: string; bytes?: number } = {}): string {
  const layers = catalog.services.reduce((n, s) => n + s.layers.length, 0);
  const lines = [`**${catalog.services.length} servicios · ${layers} capas** (${report.ok.length} responden ahora).`, ''];
  if (info.sources !== undefined) {
    lines.push(`Revisados ${info.sources} servicios: los de \`catalog/sources.json\` y ${info.idee ?? 0} del directorio de la IDEE.${info.bytes ? ` Tamaño del catálogo: ${(info.bytes / 1048576).toFixed(1)} MB.` : ''}`, '');
  }
  if (info.ideeError) lines.push(`⚠️ El directorio de la IDEE no ha respondido (${info.ideeError}): se han usado sus servicios del catálogo anterior.`, '');
  if (report.failed.length) {
    lines.push(`### No responden: ${report.failed.length} (con error del servicio: se conservan sus datos anteriores durante 4 semanas, si los había; sin conexión: se mantienen)`, '');
    // Agrupados por motivo, que con miles de servicios es lo que interesa
    const byError = new Map<string, number>();
    for (const f of report.failed) byError.set(f.error, (byError.get(f.error) ?? 0) + 1);
    const top = [...byError].sort((a, b) => b[1] - a[1]).slice(0, 10);
    if (report.failed.length > 20) lines.push(...top.map(([e, n]) => `- ${n} × ${e}`), '', '<details><summary>Lista</summary>', '');
    lines.push(...listed(report.failed.map((f) => `- ${f.url}: ${f.error}`)));
    if (report.failed.length > 20) lines.push('', '</details>');
    lines.push('');
  }
  if (report.unreachable.length) {
    lines.push(`### Sin conexión: ${report.unreachable.length} (se mantienen sin comprobar)`, '', 'No se ha podido conectar desde GitHub Actions. Muchos servidores cortan las conexiones desde centros de datos o desde fuera de España y desde un navegador funcionan, así que no se quitan.', '');
  }
  if (report.retired.length) {
    lines.push(`### Retirados: ${report.retired.length} (llevan más de 4 semanas sin responder; vuelven solos si responden otra vez)`, '');
    if (report.retired.length > 20) lines.push('<details><summary>Lista</summary>', '');
    lines.push(...listed(report.retired.map((r) => `- ${r.url} (sin responder desde ${r.since})`)));
    if (report.retired.length > 20) lines.push('', '</details>');
    lines.push('');
  }
  if (report.empty.length) {
    lines.push(`### Sin capas en Web Mercator: ${report.empty.length} (no se incluyen)`, '');
    if (report.empty.length > 20) lines.push('<details><summary>Lista</summary>', '');
    lines.push(...listed(report.empty.map((u) => `- ${u}`)));
    if (report.empty.length > 20) lines.push('', '</details>');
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
