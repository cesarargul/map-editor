import { tr } from '../messages/index.js';
import { RULE_INFO, RULES, isRuleEnabled, type RuleId, type ValidationConfig, type ValidationIssue } from '../quality/types.js';
import { layersConnect, setLayersConnect, topologyRule } from '../topology/config.js';
import { asNumber, bool, layerParam, needEditor, num, resolveLayer, round, str, strList, ToolError, type AssistantEditor, type AssistantHost, type AssistantTool } from './tool-kit.js';

/** Herramientas de calidad: validar, revisar y arreglar incidencias, reglas de validación, topología y ajuste. */

const RULE_IDS = RULES.map((r) => r.id);
const MAX_ISSUES = 50;

function ruleOf(v: unknown): RuleId {
  const r = str(v)?.trim() as RuleId | undefined;
  if (!r || !RULE_IDS.includes(r)) throw new ToolError(`Unknown rule "${str(v) ?? ''}". Rules: ${RULE_IDS.join(', ')}.`);
  return r;
}

/** Incidencias según los filtros (`ids`, `rule`, `layer`, `severity`). */
function filterIssues(host: AssistantHost, ed: AssistantEditor, a: Record<string, unknown>, includeIgnored = false): ValidationIssue[] {
  let list = ed.getIssues({ includeIgnored });
  const ids = strList(a['ids']);
  if (ids.length) list = list.filter((i) => ids.includes(i.id));
  if (a['rule'] !== undefined) {
    const r = ruleOf(a['rule']);
    list = list.filter((i) => i.rule === r);
  }
  if (a['layer'] !== undefined) {
    const l = resolveLayer(host, a['layer']);
    list = list.filter((i) => i.layerId === l.id);
  }
  const sev = str(a['severity']);
  if (sev) list = list.filter((i) => i.severity === sev);
  return list;
}

function issueRow(host: AssistantHost, i: ValidationIssue): Record<string, unknown> {
  return {
    id: i.id,
    rule: i.rule,
    severity: i.severity,
    layer: host.getLayer(i.layerId)?.name ?? i.layerId,
    feature: i.featureId,
    message: i.message,
    ...(i.location ? { location: [round(i.location[0]!, 6), round(i.location[1]!, 6)] } : {}),
    fix: !i.fixable ? 'none' : RULE_INFO[i.rule].manual ? 'choose an option' : 'automatic',
    ...(i.ignored ? { ignored: true } : {}),
  };
}

/** Resumen de la validación con el recuento por regla. */
function summary(ed: AssistantEditor) {
  const s = ed.getValidationSummary();
  const byRule: Record<string, number> = {};
  for (const i of ed.getIssues()) byRule[i.rule] = (byRule[i.rule] ?? 0) + 1;
  return { ran: s.ran, errors: s.errors, warnings: s.warnings, fixable: s.fixable, ignored: s.ignored, layers: s.layerIds.length, by_rule: byRule };
}

/** Incidencias con arreglo automático entre las elegidas (las manuales se arreglan eligiendo una opción). */
const autoFixable = (list: ValidationIssue[]) => list.filter((i) => i.fixable && !i.ignored && !RULE_INFO[i.rule].manual);

const TOLERANCES: Array<[string, keyof ValidationConfig, string]> = [
  ['xy_tolerance', 'xyTolerance', 'metres: positions closer than this are the same'],
  ['z_tolerance', 'zTolerance', 'metres: elevations closer than this are the same'],
  ['min_length', 'minLength', 'metres: shorter lines are flagged as tiny'],
  ['min_area', 'minArea', 'm²: smaller rings are flagged as tiny'],
  ['spike_angle', 'spikeAngle', 'degrees: sharper vertices are spikes'],
  ['z_jump', 'zJump', 'metres: a vertex above/below both neighbours by more is a Z spike'],
  ['dangle_distance', 'dangleDistance', 'metres: line ends (and points) this close to another line without touching it are dangles'],
  ['max_gap_width', 'maxGapWidth', 'metres: uncovered strips between polygons narrower than this are gaps'],
];

const tools: AssistantTool[] = [
  {
    spec: {
      name: 'validation',
      description: `Quality control of geometries and topology. Actions: "run" validates (scope all/visible/active/selection, or "layers") and returns the counts by rule; "summary" gives the counts of the last run; "list" lists issues (filter by rule, layer, severity, ids; at most ${MAX_ISSUES} per call with offset); "fix" applies the automatic fixes of the chosen issues (ids, rule, layer, or all=true) in one undoable step; "options" lists the choices for an issue whose fix is "choose an option" (polygon overlaps and gaps: which polygon keeps the area) and "choose" applies one; "ignore"/"unignore" mark issues as accepted; "focus" selects the feature and shows the issue on the map; "clear" forgets the validation. Rules: ${RULE_IDS.join(', ')}.`,
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['run', 'summary', 'list', 'fix', 'options', 'choose', 'ignore', 'unignore', 'focus', 'clear'] },
          scope: { type: 'string', enum: ['all', 'visible', 'active', 'selection'], description: 'run: what to validate (default visible).' },
          layers: { type: 'array', items: { type: 'string' }, description: 'run: these layers (instead of scope).' },
          ids: { type: 'array', items: { type: 'string' }, description: 'Issue ids (from list).' },
          issue: { type: 'string', description: 'One issue id (options, choose, focus).' },
          option: { type: 'integer', minimum: 0, description: 'choose: the option number from "options".' },
          rule: { type: 'string', enum: RULE_IDS },
          layer: layerParam,
          severity: { type: 'string', enum: ['error', 'warning'] },
          all: { type: 'boolean', description: 'fix: every automatic fix.' },
          include_ignored: { type: 'boolean' },
          offset: { type: 'integer', minimum: 0 },
          limit: { type: 'integer', minimum: 1, maximum: MAX_ISSUES },
        },
        required: ['action'],
      },
    },
    confirm: (a, ctx) => {
      if (str(a['action']) !== 'fix' || !ctx.host.editor) return null;
      const n = autoFixable(filterIssues(ctx.host, ctx.host.editor, a)).length;
      return n > ctx.confirmAbove ? tr('core.ai.confirm.fix', { count: n }) : null;
    },
    run: async (a, { host }) => {
      const ed = needEditor(host);
      const action = str(a['action']);
      switch (action) {
        case 'run': {
          const layers = strList(a['layers']).map((r) => resolveLayer(host, r).id);
          const scope = (str(a['scope']) ?? 'visible') as 'all' | 'visible' | 'active' | 'selection';
          if (!['all', 'visible', 'active', 'selection'].includes(scope)) throw new ToolError('Unknown scope.');
          await ed.validate(layers.length ? { layerIds: layers } : { scope });
          const s = summary(ed);
          return { data: s, summary: tr('core.ai.sum.validated', { errors: s.errors, warnings: s.warnings }) };
        }
        case 'summary': {
          const s = summary(ed);
          return { data: s, summary: s.ran ? tr('core.ai.sum.validated', { errors: s.errors, warnings: s.warnings }) : tr('core.ai.sum.notValidated') };
        }
        case 'list': {
          if (!ed.getValidationSummary().ran) throw new ToolError('Run the validation first (action "run").');
          const all = filterIssues(host, ed, a, bool(a['include_ignored']));
          const offset = Math.max(0, Math.floor(asNumber(a['offset']) ?? 0));
          const limit = Math.min(MAX_ISSUES, Math.max(1, Math.floor(asNumber(a['limit']) ?? 20)));
          const page = all.slice(offset, offset + limit).map((i) => issueRow(host, i));
          return { data: { total: all.length, offset, issues: page }, summary: tr('core.ai.sum.issues', { count: all.length }) };
        }
        case 'fix': {
          if (!ed.getValidationSummary().ran) throw new ToolError('Run the validation first (action "run").');
          const chosen = filterIssues(host, ed, a);
          if (!bool(a['all']) && !strList(a['ids']).length && a['rule'] === undefined && a['layer'] === undefined) throw new ToolError('Say which issues: ids, rule, layer or all=true.');
          const fixable = autoFixable(chosen);
          const manual = chosen.filter((i) => i.fixable && RULE_INFO[i.rule].manual).length;
          if (!fixable.length) throw new ToolError(manual ? 'Those issues are fixed by choosing an option: use "options" and "choose" for each.' : 'None of those issues has an automatic fix.');
          const fixed = ed.fixIssues(fixable.map((i) => i.id));
          return { data: { fixed, need_choice: manual, now: summary(ed) }, summary: tr('core.ai.sum.fixed', { count: fixed }) };
        }
        case 'options':
        case 'choose': {
          const id = str(a['issue']);
          const issue = id ? ed.getIssue(id) : null;
          if (!issue) throw new ToolError('Unknown issue: give "issue" with an id from "list".');
          const options = ed.getIssueFixOptions(issue.id);
          if (!options.length) throw new ToolError(issue.fixable ? 'This issue has an automatic fix: use "fix".' : 'This issue has no fix.');
          if (action === 'options') return { data: { issue: issue.id, rule: issue.rule, options: options.map((o, i) => ({ option: i, label: o.label, ...(o.disabled ? { not_possible: o.disabled } : {}) })) }, summary: tr('core.ai.sum.options', { count: options.length }) };
          const n = asNumber(a['option']);
          const opt = n === null ? undefined : options[n];
          if (!opt) throw new ToolError(`Give "option" between 0 and ${options.length - 1}.`);
          if (opt.disabled) throw new ToolError(opt.disabled);
          if (!ed.applyIssueFixOption(issue.id, n!)) throw new ToolError('The fix could not be applied.');
          return { data: { fixed: issue.id, option: opt.label }, summary: tr('core.ai.sum.fixed', { count: 1 }) };
        }
        case 'ignore':
        case 'unignore': {
          const list = filterIssues(host, ed, a, true);
          if (!strList(a['ids']).length && a['rule'] === undefined && a['layer'] === undefined) throw new ToolError('Say which issues: ids, rule or layer.');
          for (const i of list) ed.setIssueIgnored(i.id, action === 'ignore');
          return { data: { changed: list.length }, summary: tr(action === 'ignore' ? 'core.ai.sum.ignored' : 'core.ai.sum.unignored', { count: list.length }) };
        }
        case 'focus': {
          const id = str(a['issue']);
          if (!id || !ed.getIssue(id)) throw new ToolError('Unknown issue: give "issue" with an id from "list".');
          ed.focusIssue(id);
          return { data: { focused: id }, summary: tr('core.ai.sum.zoom') };
        }
        case 'clear':
          ed.clearValidation();
          return { data: { cleared: true }, summary: tr('core.ai.sum.validationCleared') };
        default:
          throw new ToolError('Unknown action.');
      }
    },
  },
  {
    spec: {
      name: 'validation_settings',
      description: `Reads or changes the validation rules: tolerances (${TOLERANCES.map(([k, , d]) => `${k} — ${d}`).join('; ')}) and which rules are on ("enable" / "disable" lists of rule ids). Without changes it returns the current settings. The last validation is redone with the new settings.`,
      parameters: {
        type: 'object',
        properties: {
          ...Object.fromEntries(TOLERANCES.map(([k]) => [k, { type: 'number', minimum: 0 }])),
          enable: { type: 'array', items: { type: 'string', enum: RULE_IDS } },
          disable: { type: 'array', items: { type: 'string', enum: RULE_IDS } },
        },
      },
    },
    run: async (a, { host }) => {
      const ed = needEditor(host);
      const cfg = ed.getValidationConfig();
      const patch: Partial<ValidationConfig> = {};
      for (const [k, key] of TOLERANCES) {
        const n = num(a[k]);
        if (n === undefined) continue;
        if (n < 0) throw new ToolError(`"${k}" cannot be negative.`);
        (patch as Record<string, number>)[key] = n;
      }
      const rules = { ...cfg.rules };
      for (const r of strList(a['enable'])) rules[ruleOf(r)] = true;
      for (const r of strList(a['disable'])) rules[ruleOf(r)] = false;
      const changedRules = strList(a['enable']).length + strList(a['disable']).length > 0;
      if (changedRules) patch.rules = rules;
      if (Object.keys(patch).length) await ed.setValidationConfig(patch);
      const now = ed.getValidationConfig();
      const data = {
        ...Object.fromEntries(TOLERANCES.map(([k, key]) => [k, now[key]])),
        rules_off: RULE_IDS.filter((r) => !isRuleEnabled(now, r)),
        ...(Object.keys(patch).length ? { before: Object.fromEntries(Object.keys(patch).map((k) => [k, cfg[k as keyof ValidationConfig]])) } : {}),
      };
      return { data, summary: Object.keys(patch).length ? tr('core.ai.sum.settingsChanged') : tr('core.ai.sum.settings') };
    },
  },
  {
    spec: {
      name: 'topology_settings',
      description:
        'Reads or changes topology and snapping. Topology: "enabled" (editing a shared vertex moves it in every feature), "tolerance" (metres within which vertices are the same node), "connect" pairs of layers that form nodes with each other (a layer with itself = its own features connect), "disconnect" pairs, "node_crossings" (insert a vertex where a new or edited geometry crosses another). Snapping: "snapping" on/off and "snap_tolerance" in screen pixels. Without changes it returns the current settings, with the connections between layers.',
      parameters: {
        type: 'object',
        properties: {
          enabled: { type: 'boolean' },
          tolerance: { type: 'number', minimum: 0 },
          connect: { type: 'array', items: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 2 }, description: 'Pairs [layer, layer] (ids or names).' },
          disconnect: { type: 'array', items: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 2 } },
          node_crossings: { type: 'boolean' },
          snapping: { type: 'boolean' },
          snap_tolerance: { type: 'number', minimum: 1, maximum: 50 },
        },
      },
    },
    run: (a, { host }) => {
      const ed = needEditor(host);
      const before = ed.getTopologyConfig();
      let cfg = { ...before };
      let changed = false;
      if (a['enabled'] !== undefined) {
        cfg = { ...cfg, enabled: bool(a['enabled']) };
        changed = true;
      }
      const tol = num(a['tolerance']);
      if (tol !== undefined) {
        if (tol < 0) throw new ToolError('"tolerance" cannot be negative.');
        cfg = { ...cfg, tolerance: tol };
        changed = true;
      }
      for (const [key, on] of [
        ['connect', true],
        ['disconnect', false],
      ] as const) {
        const pairs = a[key];
        if (pairs === undefined) continue;
        if (!Array.isArray(pairs)) throw new ToolError(`"${key}" must be a list of [layer, layer] pairs.`);
        for (const p of pairs) {
          if (!Array.isArray(p) || p.length !== 2) throw new ToolError(`"${key}" must be a list of [layer, layer] pairs.`);
          cfg = setLayersConnect(cfg, resolveLayer(host, p[0]).id, resolveLayer(host, p[1]).id, on);
          changed = true;
        }
      }
      if (changed) ed.setTopologyConfig(cfg);
      const snap = ed.getSnapConfig();
      const snapPatch: { enabled?: boolean; tolerancePx?: number } = {};
      if (a['snapping'] !== undefined) snapPatch.enabled = bool(a['snapping']);
      const st = num(a['snap_tolerance']);
      if (st !== undefined) snapPatch.tolerancePx = Math.min(50, Math.max(1, Math.round(st)));
      if (Object.keys(snapPatch).length) ed.setSnapConfig(snapPatch);
      if (a['node_crossings'] !== undefined) ed.setNodeCrossings(bool(a['node_crossings']));
      const now = ed.getTopologyConfig();
      const layers = host.getLayers();
      const connections: string[] = [];
      for (let i = 0; i < layers.length; i++)
        for (let j = i; j < layers.length; j++) if (layersConnect(now, layers[i]!.id, layers[j]!.id)) connections.push(i === j ? `${layers[i]!.name} (with itself)` : `${layers[i]!.name} ↔ ${layers[j]!.name}`);
      const noTopology = layers.filter((l) => topologyRule(now, l.id).length === 0 && !layers.some((o) => layersConnect(now, l.id, o.id))).map((l) => l.name);
      const snapNow = ed.getSnapConfig();
      const any = changed || Object.keys(snapPatch).length > 0 || a['node_crossings'] !== undefined;
      return {
        data: {
          enabled: now.enabled,
          tolerance: now.tolerance,
          connections: connections.slice(0, 200),
          without_topology: noTopology,
          snapping: snapNow.enabled,
          snap_tolerance_px: snapNow.tolerancePx,
          ...(any ? { before: { enabled: before.enabled, tolerance: before.tolerance, snapping: snap.enabled, snap_tolerance_px: snap.tolerancePx } } : {}),
        },
        summary: any ? tr('core.ai.sum.settingsChanged') : tr('core.ai.sum.settings'),
      };
    },
  },
];

export const QUALITY_TOOLS: readonly AssistantTool[] = tools;
