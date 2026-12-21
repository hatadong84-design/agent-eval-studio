import {
  AI_REVIEW_CAUSE_GROUP_LABELS,
  AI_REVIEW_CAUSE_GROUPS,
  AI_REVIEW_CAUSE_GROUP_SUB_CAUSES,
  AI_REVIEW_DIMENSIONS,
  AI_REVIEW_DIMENSION_LABELS,
  AI_REVIEW_LEGACY_PRIMARY_GROUPS,
  AI_REVIEW_PRIMARY_CAUSE_LABELS,
  AI_REVIEW_RESPONSIBILITY_CAUSES,
  AI_REVIEW_SUB_CAUSE_LABELS,
  isAiReviewCauseGroup,
  isAiReviewDimensionStatus,
  isAiReviewDimensionsAllPass,
  isLegacyIncompleteDiagnosis,
  isAiReviewLegacyPrimaryCause,
  isAiReviewPrimaryCause,
  isAiReviewSubCauseForGroup,
  isTestTraceEvidence,
  resolveAiReviewCause,
  type AiReviewCauseGroup,
  type AiReviewDiagnostics,
  type AiReviewDimension,
  type AiReviewDimensionStatus,
  type AiReviewPrimaryCause,
  type AiReviewQualityCauseGroupStat,
  type AiReviewQualityCauseStat,
  type AiReviewQualityDiagnostics,
  type AiReviewQualityDimensionStat,
  type AiReviewQualitySubCauseStat,
  type AiReviewQualityTextStat,
  type AiReviewSubCause,
  type TestTraceEvidence,
} from '@shared/api.interface';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const cutText = (value: string, limit: number): string =>
  Array.from(value).slice(0, limit).join('');

const cleanText = (
  value: unknown,
  limit: number,
  redact: (text: string) => string,
): string =>
  typeof value === 'string' ? cutText(redact(value.trim()), limit) : '';

export interface AiReviewDiagnosticsOptions {
  evidence?: TestTraceEvidence;
  hasToolCalls?: boolean;
  hasRetrievalContexts?: boolean;
  allowBlackboxToolExecution?: boolean;
  fallbackReason?: string;
  onMissing?: (fields: string[]) => void;
}

const unsupportedCauses = new Set<AiReviewPrimaryCause>([
  'tool_selection',
  'tool_execution',
  'platform_data',
  'case_or_env',
]);

const primaryCauseForGroup = (
  group: AiReviewCauseGroup,
  subCause: AiReviewSubCause | null,
): AiReviewPrimaryCause => {
  if (group === 'none') return 'none';
  if (group === 'prompt_context' || group === 'model_reasoning') {
    return 'prompt_or_model';
  }
  if (group === 'knowledge_rag') {
    return subCause === 'kb_content_gap'
      ? 'knowledge_content'
      : 'retrieval_recall';
  }
  if (group === 'tool_api') {
    return subCause === 'tool_bad_args' || subCause === 'tool_call_error'
      ? 'tool_execution'
      : 'tool_selection';
  }
  return subCause === 'telemetry_gap' || subCause === 'telemetry_delay'
    ? 'platform_data'
    : 'case_or_env';
};

const readCauseGroup = (value: Record<string, unknown>): string =>
  typeof value.causeGroup === 'string'
    ? value.causeGroup
    : typeof value.cause_group === 'string'
      ? value.cause_group
      : '';

const readSubCause = (value: Record<string, unknown>): string =>
  typeof value.subCause === 'string'
    ? value.subCause
    : typeof value.sub_cause === 'string'
      ? value.sub_cause
      : '';

export const parseAiReviewDiagnostics = (
  value: unknown,
  redact: (text: string) => string = (text: string) => text,
  verdict?: string,
  options: AiReviewDiagnosticsOptions = {},
): AiReviewDiagnostics | undefined => {
  if (!isRecord(value) || !isRecord(value.dimensions)) return undefined;
  const dimensions = {} as Record<AiReviewDimension, AiReviewDimensionStatus>;
  for (const key of AI_REVIEW_DIMENSIONS) {
    const status = value.dimensions[key];
    if (typeof status !== 'string' || !isAiReviewDimensionStatus(status)) {
      return undefined;
    }
    dimensions[key] = status;
  }

  const missingFields: string[] = [];
  const noteMissing = (field: string): void => {
    if (!missingFields.includes(field)) missingFields.push(field);
  };

  const rawCause = value.primary_cause;
  let cause: AiReviewPrimaryCause | null = null;
  if (typeof rawCause === 'string') {
    if (isAiReviewPrimaryCause(rawCause)) {
      cause = rawCause;
    } else if (isAiReviewLegacyPrimaryCause(rawCause)) {
      cause = options.hasToolCalls ? 'tool_execution' : 'tool_selection';
    }
  }

  const rawGroup = readCauseGroup(value);
  const hasExplicitGroup =
    rawGroup.length > 0 && isAiReviewCauseGroup(rawGroup);
  let causeGroup: AiReviewCauseGroup | null = hasExplicitGroup
    ? (rawGroup as AiReviewCauseGroup)
    : cause
      ? AI_REVIEW_LEGACY_PRIMARY_GROUPS[cause]
      : null;

  let subCause: AiReviewSubCause | null = null;
  const rawSub = readSubCause(value);
  if (rawSub.length > 0) {
    if (causeGroup && isAiReviewSubCauseForGroup(causeGroup, rawSub)) {
      subCause = rawSub;
    } else {
      noteMissing('subCause');
    }
  }

  if (hasExplicitGroup && causeGroup) {
    cause = primaryCauseForGroup(causeGroup, subCause);
  }
  if (!cause && causeGroup) {
    cause = primaryCauseForGroup(causeGroup, subCause);
  }
  if (!cause || !causeGroup) return undefined;
  if (causeGroup === 'none') cause = 'none';

  const evidence =
    options.evidence ??
    (typeof value.evidence === 'string' && isTestTraceEvidence(value.evidence)
      ? value.evidence
      : undefined);

  if (
    causeGroup === 'knowledge_rag' &&
    options.hasRetrievalContexts === false
  ) {
    return undefined;
  }
  if (
    cause === 'tool_execution' &&
    options.evidence === 'trace' &&
    options.hasToolCalls === false
  ) {
    return undefined;
  }
  if (
    cause === 'tool_execution' &&
    options.evidence === 'blackbox' &&
    options.allowBlackboxToolExecution !== true
  ) {
    return undefined;
  }
  if (verdict === 'unsupported' && !unsupportedCauses.has(cause)) {
    return undefined;
  }

  const cleanShortcomings = Array.isArray(value.shortcomings)
    ? Array.from(
        new Set(
          value.shortcomings
            .map((item: unknown) => cleanText(item, 35, redact))
            .filter((item: string) => item.length > 0),
        ),
      ).slice(0, 3)
    : [];
  let shortcomings = cleanShortcomings;
  const rawBasis = cleanText(value.basis, 50, redact);
  const fallbackText =
    rawBasis || cleanText(options.fallbackReason, 50, redact);
  let basis = rawBasis;
  if (!basis && fallbackText) {
    basis = fallbackText;
    noteMissing('basis');
  }
  const suggestion = cleanText(value.suggestion, 50, redact);

  const allPass = AI_REVIEW_DIMENSIONS.every(
    (key: AiReviewDimension) => dimensions[key] === 'pass',
  );
  if (verdict === 'unsupported') {
    if (causeGroup === 'none') return undefined;
  } else if (allPass) {
    if (missingFields.length > 0) options.onMissing?.(missingFields);
    return {
      dimensions,
      primary_cause: 'none',
      causeGroup: 'none',
      subCause: 'none',
      shortcomings: [],
      suggestion: '',
      ...(evidence ? { evidence } : {}),
    };
  } else if (causeGroup === 'none') {
    return undefined;
  }

  if (!subCause) noteMissing('subCause');
  if (shortcomings.length === 0 && fallbackText) {
    shortcomings = [cutText(fallbackText, 35)];
    noteMissing('shortcomings');
  }
  let finalSuggestion = suggestion;
  if (!finalSuggestion && fallbackText) {
    finalSuggestion = cutText(fallbackText, 50);
    noteMissing('suggestion');
  }
  if (missingFields.length > 0) options.onMissing?.(missingFields);

  return {
    dimensions,
    primary_cause: cause,
    causeGroup,
    ...(subCause ? { subCause } : {}),
    ...(basis ? { basis } : {}),
    shortcomings,
    suggestion: finalSuggestion,
    ...(evidence ? { evidence } : {}),
  };
};

const CONTEXT_LEAK_PATTERN =
  /(第\s*(?:\d+|[一二三四五六七八九十百]+)\s*次[^。！？\n]{0,16}(?:问|核对|确认|重复|讨论|查))|(?:不再重复(?:讨论|说明)?)|(?:同一问题.{0,6}第\s*(?:\d+|[一二三四五六七八九十百]+)\s*次)|(?:顺带说一句)|(?:再查一遍)/u;

export const applyContextLeakDiagnosticGuard = (
  diagnostics: AiReviewDiagnostics | undefined,
  answer: string,
): AiReviewDiagnostics | undefined => {
  if (!diagnostics || !answer) return diagnostics;
  const resolved = resolveAiReviewCause(diagnostics);
  if (resolved.causeGroup !== 'none') return diagnostics;
  if (!CONTEXT_LEAK_PATTERN.test(answer)) return diagnostics;
  const basis = '回答暴露重复提问次数或内部上下文';
  return {
    ...diagnostics,
    dimensions: { ...diagnostics.dimensions, experience: 'flaw' },
    primary_cause: 'prompt_or_model',
    causeGroup: 'prompt_context',
    subCause: 'context_leak',
    basis: diagnostics.basis || basis,
    shortcomings:
      diagnostics.shortcomings.length > 0
        ? diagnostics.shortcomings
        : [basis],
    suggestion:
      diagnostics.suggestion || '移除重复提问与内部上下文表述，保持客观简洁',
  };
};

export interface AiReviewQualityInput {
  seq: number;
  diagnostics?: AiReviewDiagnostics;
}

const uniqueSeqs = (seqs: number[]): number[] =>
  Array.from(new Set(seqs)).sort((left, right) => left - right);

const topTextStats = (
  rows: AiReviewQualityInput[],
  pick: (row: AiReviewQualityInput) => string[],
): AiReviewQualityTextStat[] => {
  const groups = new Map<string, number[]>();
  for (const row of rows) {
    for (const text of pick(row)) {
      const list = groups.get(text) ?? [];
      list.push(row.seq);
      groups.set(text, list);
    }
  }
  return Array.from(groups.entries())
    .map(([text, seqs]) => ({
      text,
      count: seqs.length,
      seqs: uniqueSeqs(seqs),
    }))
    .sort(
      (left, right) =>
        right.count - left.count ||
        (left.seqs[0] ?? 0) - (right.seqs[0] ?? 0) ||
        left.text.localeCompare(right.text, 'zh-CN'),
    )
    .slice(0, 3);
};

const buildCauseGroups = (
  rows: AiReviewQualityInput[],
): AiReviewQualityCauseGroupStat[] => {
  const groups = new Map<
    AiReviewCauseGroup,
    {
      seqs: number[];
      subCauses: Map<
        string,
        { subCause: AiReviewSubCause | null; label: string; seqs: number[] }
      >;
    }
  >();
  for (const row of rows) {
    if (!row.diagnostics) continue;
    const resolved = resolveAiReviewCause(row.diagnostics);
    if (resolved.causeGroup === 'none') continue;
    const entry = groups.get(resolved.causeGroup) ?? {
      seqs: [],
      subCauses: new Map(),
    };
    entry.seqs.push(row.seq);
    const evidence = row.diagnostics.evidence === 'trace' ? 'trace' : 'blackbox';
    const subKey = resolved.subCause ?? `legacy:${evidence}`;
    const subEntry = entry.subCauses.get(subKey) ?? {
      subCause: resolved.subCause,
      label: resolved.subCause
        ? AI_REVIEW_SUB_CAUSE_LABELS[resolved.subCause]
        : evidence === 'trace'
          ? '旧版归因'
          : '历史黑盒',
      seqs: [],
    };
    subEntry.seqs.push(row.seq);
    entry.subCauses.set(subKey, subEntry);
    groups.set(resolved.causeGroup, entry);
  }
  const order = new Map(
    AI_REVIEW_CAUSE_GROUPS.map((group, index) => [group, index] as const),
  );
  return Array.from(groups.entries())
    .map(([causeGroup, entry]) => {
      const subCauses: AiReviewQualitySubCauseStat[] = Array.from(
        entry.subCauses.values(),
      )
        .map((item) => {
          const unique = uniqueSeqs(item.seqs);
          return {
            subCause: item.subCause,
            label: item.label,
            count: unique.length,
            seqs: unique,
            legacy: item.subCause === null,
          };
        })
        .sort(
          (left, right) =>
            right.count - left.count ||
            (left.seqs[0] ?? 0) - (right.seqs[0] ?? 0),
        );
      const seqs = uniqueSeqs(entry.seqs);
      return {
        causeGroup,
        label: AI_REVIEW_CAUSE_GROUP_LABELS[causeGroup],
        count: seqs.length,
        seqs,
        subCauses,
      };
    })
    .sort(
      (left, right) =>
        right.count - left.count ||
        (order.get(left.causeGroup) ?? 0) -
          (order.get(right.causeGroup) ?? 0),
    );
};

export const buildAiReviewQualityDiagnostics = (
  rows: AiReviewQualityInput[],
): AiReviewQualityDiagnostics | null => {
  const reviewedRows = rows.filter((row) => row.diagnostics);
  if (reviewedRows.length === 0) return null;
  const reviewed = reviewedRows.length;
  const legacyIncompleteRows = reviewedRows.filter(
    (row) =>
      isLegacyIncompleteDiagnosis(row.diagnostics) &&
      isAiReviewDimensionsAllPass(row.diagnostics),
  );
  const attributableRows = reviewedRows.filter(
    (row) => !legacyIncompleteRows.includes(row),
  );
  const dimensions: AiReviewQualityDimensionStat[] = AI_REVIEW_DIMENSIONS.map(
    (key: AiReviewDimension) => {
      const pass = reviewedRows.filter(
        (row) => row.diagnostics?.dimensions[key] === 'pass',
      ).length;
      const flaw = reviewedRows.filter(
        (row) => row.diagnostics?.dimensions[key] === 'flaw',
      ).length;
      const fail = reviewedRows.filter(
        (row) => row.diagnostics?.dimensions[key] === 'fail',
      ).length;
      return {
        key,
        label: AI_REVIEW_DIMENSION_LABELS[key],
        reviewed,
        pass,
        flaw,
        fail,
        passRate: pass / reviewed,
        issueCount: flaw + fail,
      };
    },
  );
  const causes: AiReviewQualityCauseStat[] =
    AI_REVIEW_RESPONSIBILITY_CAUSES.map((cause) => {
      const seqs = attributableRows
        .filter((row) => row.diagnostics?.primary_cause === cause)
        .map((row) => row.seq);
      return {
        cause,
        label: AI_REVIEW_PRIMARY_CAUSE_LABELS[cause],
        count: seqs.length,
        seqs: uniqueSeqs(seqs),
      };
    });
  return {
    reviewed,
    dimensions,
    causes,
    causeGroups: buildCauseGroups(attributableRows),
    topShortcomings: topTextStats(
      attributableRows,
      (row) => row.diagnostics?.shortcomings ?? [],
    ),
    topSuggestions: topTextStats(attributableRows, (row) =>
      row.diagnostics?.suggestion ? [row.diagnostics.suggestion] : [],
    ),
    legacyIncompleteCount: legacyIncompleteRows.length,
  };
};

export const diagnosticsFromAiDetail = (
  value: unknown,
  verdict?: string,
  options: AiReviewDiagnosticsOptions = {},
): AiReviewDiagnostics | undefined =>
  parseAiReviewDiagnostics(
    isRecord(value) ? value.diagnostics : undefined,
    (text: string) => text,
    verdict,
    options,
  );

export const aiReviewSubCauseOptions = (
  group: AiReviewCauseGroup,
): readonly AiReviewSubCause[] => AI_REVIEW_CAUSE_GROUP_SUB_CAUSES[group];
