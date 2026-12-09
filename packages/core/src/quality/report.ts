import type { FeatureCollection, Point } from 'geojson';
import { tr } from '../messages/index.js';
import { RULE_INFO, type ValidationIssue } from './types.js';

export interface IssueReportRow {
  issue: ValidationIssue;
  layerName: string;
  /** Identificador de la entidad en el fichero de origen, si lo tenía. */
  sourceId?: string | number;
}

const csvCell = (v: unknown) => {
  const s = v === undefined || v === null ? '' : String(v);
  return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Informe en CSV (separador `;`, con BOM para que Excel respete los acentos). */
export function issuesToCsv(rows: IssueReportRow[]): string {
  const head = tr('core.report.csvHeader').split(';');
  const lines = rows.map(({ issue: i, layerName, sourceId }) =>
    [
      layerName,
      i.featureId,
      sourceId,
      tr(i.severity === 'error' ? 'core.report.error' : 'core.report.warning'),
      RULE_INFO[i.rule].label,
      i.message,
      i.part?.join('.'),
      i.path?.join('.'),
      i.location?.[0]?.toFixed(8),
      i.location?.[1]?.toFixed(8),
      tr(i.ignored ? 'core.report.yes' : 'core.report.no'),
    ]
      .map(csvCell)
      .join(';'),
  );
  return '﻿' + [head.join(';'), ...lines].join('\r\n') + '\r\n';
}

/** Informe en GeoJSON: un punto por incidencia (las que no tienen posición van sin geometría). */
export function issuesToGeoJson(rows: IssueReportRow[]): FeatureCollection<Point | null> {
  return {
    type: 'FeatureCollection',
    features: rows.map(({ issue: i, layerName, sourceId }) => ({
      type: 'Feature',
      geometry: i.location ? { type: 'Point', coordinates: i.location } : null,
      properties: {
        capa: layerName,
        entidad: i.featureId,
        id_origen: sourceId ?? null,
        nivel: i.severity === 'error' ? 'error' : 'aviso',
        regla: i.rule,
        nombre_regla: RULE_INFO[i.rule].label,
        descripcion: i.message,
        parte: i.part?.join('.') ?? null,
        vertice: i.path?.join('.') ?? null,
        ignorada: !!i.ignored,
      },
    })),
  };
}
