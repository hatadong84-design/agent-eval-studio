import {
  isTestTraceEvidence,
  type TestRunTrace,
  type TestTraceEvidence,
  type TestTraceRetrievalContext,
  type TestTraceRetrievalQuery,
  type TestTraceToolCall,
} from '@shared/api.interface';

const MAX_TRACE_BYTES = 32 * 1024;
const MAX_REASONING_CHARS = 1500;
const MAX_TOOL_RESULT_CHARS = 800;
const MAX_RETRIEVAL_SUMMARY_CHARS = 600;
const MAX_CONTEXT_TEXT_CHARS = 250;
const MAX_CONTEXT_COUNT = 8;
const MAX_OBJECT_KEYS = 50;
const MAX_ARRAY_ITEMS = 50;
const MAX_DEPTH = 8;
const TRACE_ENDPOINT = '/agent/api/v1/chat/text';

const FORBIDDEN_KEYS = new Set([
  'authorization',
  'cookie',
  'cookies',
  'headers',
  'raw_headers',
  'request_headers',
  'response_headers',
  'set_cookie',
  'setcookie',
  'llm_prompt',
  'password',
  'passwd',
  'secret',
  'token',
  'access_token',
  'refresh_token',
  'api_key',
  'apikey',
]);

const DEVICE_KEYS = /^(?:sn|serial|serial_no|device_id|device_no|imei|iccid)$/iu;
const SENSITIVE_ASSIGNMENT =
  /((?:password|passwd|pass|token|cookie|authorization|secret|api[_-]?key)\s*[=:]\s*)[^\s,;]+/giu;
const DEVICE_NUMBER = /(^|[^\d])\d{12,15}(?!\d)/gu;
const QUESTION_NUMBER = /\bQ\d+\b/giu;
const LEADING_QUESTION = /^\s*\d+\s*[.、)]\s*/u;
const META_KEYS = new Set([
  'api',
  'attempt',
  'count',
  'duration',
  'duration_ms',
  'durationMs',
  'elapsed',
  'elapsed_ms',
  'elapsedMs',
  'errorType',
  'generation',
  'groupId',
  'hits',
  'latency',
  'latency_ms',
  'latencyMs',
  'match_zone',
  'mode',
  'model',
  'provider',
  'query',
  'retry',
  'source',
  'status',
  'success',
  'tool',
  'total',
  'type',
  'version',
]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const cutText = (value: string, limit: number): string =>
  Array.from(value).slice(0, limit).join('');

const redactText = (value: string): string =>
  value
    .replace(SENSITIVE_ASSIGNMENT, '$1***')
    .replace(DEVICE_NUMBER, '$1[设备号]')
    .replace(QUESTION_NUMBER, 'Q[题号]');

export const redactPromptText = (
  value: string,
  stripLeadingQuestion = false,
): string => {
  const redacted = redactText(value);
  return stripLeadingQuestion
    ? redacted.replace(LEADING_QUESTION, '')
    : redacted;
};

const numberValue = (value: unknown): number | null => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string' || value.trim() === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const textValue = (value: unknown, limit: number): string =>
  typeof value === 'string' ? cutText(redactText(value.trim()), limit) : '';

/** 模型 ID 不是用例题号，保留 Q38 这类原始片段 */
const modelValue = (value: unknown, limit: number): string =>
  typeof value === 'string'
    ? cutText(
        value.replace(/[\u0000-\u001f\u007f]/gu, '').trim(),
        limit,
      )
    : '';

const decodeNested = (value: unknown): unknown => {
  if (typeof value !== 'string') return value;
  const text = value.trim();
  if (!text.startsWith('{') && !text.startsWith('[')) return value;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return value;
  }
};

const sanitizeValue = (value: unknown, depth = 0): unknown => {
  if (typeof value === 'string') return cutText(redactText(value), 1200);
  if (
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    value === null
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    if (depth >= MAX_DEPTH) return '[TRUNCATED]';
    return value
      .slice(0, MAX_ARRAY_ITEMS)
      .map((item: unknown) => sanitizeValue(item, depth + 1));
  }
  if (!isRecord(value) || depth >= MAX_DEPTH) return '[TRUNCATED]';
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value).slice(0, MAX_OBJECT_KEYS)) {
    const normalized = key.toLowerCase().replace(/[\s-]/gu, '_');
    if (FORBIDDEN_KEYS.has(normalized)) continue;
    if (DEVICE_KEYS.test(normalized)) {
      result[key] = '[设备号]';
      continue;
    }
    result[key] = sanitizeValue(item, depth + 1);
  }
  return result;
};

const recordValue = (value: unknown): Record<string, unknown> => {
  const decoded = decodeNested(value);
  const sanitized = sanitizeValue(decoded);
  return isRecord(sanitized) ? sanitized : {};
};

const summaryValue = (value: unknown, limit: number): string => {
  const decoded = decodeNested(value);
  if (typeof decoded === 'string') return textValue(decoded, limit);
  const sanitized = sanitizeValue(decoded);
  const serialized =
    typeof sanitized === 'string' ? sanitized : JSON.stringify(sanitized);
  return textValue(serialized ?? '', limit);
};

const metaValue = (value: unknown): Record<string, unknown> => {
  const record = recordValue(value);
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(record)) {
    if (META_KEYS.has(key)) result[key] = item;
  }
  return result;
};

const toolCallValue = (
  value: unknown,
  turn: number | undefined,
): TestTraceToolCall | null => {
  if (!isRecord(value)) return null;
  const name = textValue(value.name ?? value.toolName ?? value.tool_name, 120);
  if (!name) return null;
  return {
    ...(turn === undefined ? {} : { turn }),
    name,
    arguments: recordValue(value.arguments ?? value.args),
    status: textValue(value.status, 40) || 'unknown',
    metaData: metaValue(value.metaData ?? value.meta_data),
    resultSummary: summaryValue(
      value.resultSummary ?? value.result_summary ?? value.result,
      MAX_TOOL_RESULT_CHARS,
    ),
  };
};

const retrievalQueryValue = (
  value: unknown,
  turn: number | undefined,
): TestTraceRetrievalQuery | null => {
  if (!isRecord(value)) return null;
  const query = textValue(value.query, 600);
  if (!query) return null;
  return {
    ...(turn === undefined ? {} : { turn }),
    query,
    topK: numberValue(value.topK ?? value.top_k),
    hitCount: numberValue(value.hitCount ?? value.hit_count) ?? 0,
    maxScore: numberValue(value.maxScore ?? value.max_score),
    summaryForLlm: textValue(
      value.summaryForLlm ?? value.summary_for_llm,
      MAX_RETRIEVAL_SUMMARY_CHARS,
    ),
  };
};

const contextValue = (value: unknown): TestTraceRetrievalContext | null => {
  if (!isRecord(value)) return null;
  const text = textValue(value.text, MAX_CONTEXT_TEXT_CHARS);
  const fileName = textValue(value.fileName ?? value.file_name, 300);
  const section = textValue(value.section, 300);
  const pageValue = value.page;
  const page =
    typeof pageValue === 'number' && Number.isFinite(pageValue)
      ? pageValue
      : typeof pageValue === 'string'
        ? textValue(pageValue, 80)
        : null;
  const chunkIdValue = value.chunkId ?? value.chunk_id;
  const chunkId =
    typeof chunkIdValue === 'string' && chunkIdValue.trim()
      ? textValue(chunkIdValue, 160)
      : null;
  if (!text && !fileName && !chunkId) return null;
  return {
    chunkId,
    score: numberValue(value.score),
    fileName,
    section,
    page,
    text,
  };
};

const contextKey = (item: TestTraceRetrievalContext): string =>
  item.chunkId ??
  [item.fileName, item.section, String(item.page ?? ''), item.text].join('|');

const normalizeContexts = (value: unknown): TestTraceRetrievalContext[] => {
  if (!Array.isArray(value)) return [];
  const unique = new Map<string, TestTraceRetrievalContext>();
  for (const item of value) {
    const context = contextValue(item);
    if (!context) continue;
    const key = contextKey(context);
    const previous = unique.get(key);
    if (!previous || (context.score ?? -1) > (previous.score ?? -1)) {
      unique.set(key, context);
    }
  }
  return Array.from(unique.values())
    .sort((left, right) => {
      const leftScore = left.score ?? -1;
      const rightScore = right.score ?? -1;
      return rightScore - leftScore || (left.chunkId ?? '').localeCompare(right.chunkId ?? '');
    })
    .slice(0, MAX_CONTEXT_COUNT);
};

const traceSize = (trace: TestRunTrace): number =>
  Buffer.byteLength(JSON.stringify(trace), 'utf8');

const trimTrace = (
  trace: TestRunTrace,
  limits: {
    reasoning: number;
    result: number;
    summary: number;
    text: number;
    contexts: number;
    tools: number;
    queries: number;
  },
): TestRunTrace => ({
  ...trace,
  reasoningSummary: cutText(trace.reasoningSummary, limits.reasoning),
  toolCalls: trace.toolCalls.slice(0, limits.tools).map((item: TestTraceToolCall) => ({
    ...item,
    resultSummary: cutText(item.resultSummary, limits.result),
  })),
  retrievalQueries: trace.retrievalQueries
    .slice(0, limits.queries)
    .map((item: TestTraceRetrievalQuery) => ({
      ...item,
      summaryForLlm: cutText(item.summaryForLlm, limits.summary),
    })),
  retrievalContexts: trace.retrievalContexts
    .slice(0, limits.contexts)
    .map((item: TestTraceRetrievalContext) => ({
      ...item,
      text: cutText(item.text, limits.text),
    })),
  truncated: true,
});

const blackboxTrace = (
  captureError?: string,
  model?: { modelId?: string; reasoningEffort?: string },
): TestRunTrace => ({
  version: 1,
  evidence: 'blackbox',
  endpoint: TRACE_ENDPOINT,
  ...(model?.modelId ? { modelId: model.modelId } : {}),
  ...(model?.reasoningEffort
    ? { reasoningEffort: model.reasoningEffort }
    : {}),
  reasoningSummary: '',
  toolCalls: [],
  retrievalQueries: [],
  retrievalContexts: [],
  truncated: false,
  ...(captureError ? { captureError: textValue(captureError, 160) } : {}),
});

const fitTrace = (trace: TestRunTrace): TestRunTrace => {
  if (traceSize(trace) <= MAX_TRACE_BYTES) return trace;
  const variants: TestRunTrace[] = [
    trimTrace(trace, {
      reasoning: 800,
      result: 400,
      summary: 300,
      text: 120,
      contexts: 4,
      tools: 20,
      queries: 20,
    }),
    trimTrace(trace, {
      reasoning: 400,
      result: 200,
      summary: 200,
      text: 80,
      contexts: 0,
      tools: 10,
      queries: 10,
    }),
    trimTrace(trace, {
      reasoning: 0,
      result: 0,
      summary: 0,
      text: 0,
      contexts: 0,
      tools: 0,
      queries: 0,
    }),
  ];
  for (const variant of variants) {
    if (traceSize(variant) <= MAX_TRACE_BYTES) return variant;
  }
  return {
    ...blackboxTrace('trace-too-large'),
    truncated: true,
  };
};

const endpointValue = (value: unknown): string => {
  const text = textValue(value, 200).split('?')[0]?.trim() ?? '';
  return text.startsWith('/') ? text : TRACE_ENDPOINT;
};

const turnValue = (value: unknown): number | undefined => {
  const parsed = numberValue(value);
  return parsed === null ? undefined : parsed;
};

export const normalizeTrace = (value: unknown): TestRunTrace => {
  if (!isRecord(value)) return blackboxTrace('no-trace');
  const evidenceValue = typeof value.evidence === 'string' ? value.evidence : '';
  const evidence: TestTraceEvidence = isTestTraceEvidence(evidenceValue)
    ? evidenceValue
    : 'blackbox';
  const captureError = textValue(value.captureError ?? value.capture_error, 160);
  const modelId = modelValue(value.modelId ?? value.model_id, 128);
  const reasoningEffort = textValue(
    value.reasoningEffort ?? value.reasoning_effort,
    32,
  );
  const model = {
    ...(modelId ? { modelId } : {}),
    ...(reasoningEffort ? { reasoningEffort } : {}),
  };
  if (evidence === 'blackbox') {
    return blackboxTrace(captureError || 'no-trace', model);
  }
  const toolCalls = Array.isArray(value.toolCalls)
    ? value.toolCalls
        .map((item: unknown) => toolCallValue(item, turnValue(isRecord(item) ? item.turn : undefined)))
        .filter((item: TestTraceToolCall | null): item is TestTraceToolCall => item !== null)
    : [];
  const retrievalQueries = Array.isArray(value.retrievalQueries)
    ? value.retrievalQueries
        .map((item: unknown) =>
          retrievalQueryValue(item, turnValue(isRecord(item) ? item.turn : undefined)),
        )
        .filter(
          (item: TestTraceRetrievalQuery | null): item is TestTraceRetrievalQuery =>
            item !== null,
        )
    : [];
  const trace: TestRunTrace = {
    version: 1,
    evidence,
    endpoint: endpointValue(value.endpoint),
    ...model,
    reasoningSummary: textValue(value.reasoningSummary, MAX_REASONING_CHARS),
    toolCalls,
    retrievalQueries,
    retrievalContexts: normalizeContexts(value.retrievalContexts),
    truncated: value.truncated === true,
    ...(captureError ? { captureError } : {}),
  };
  return fitTrace(trace);
};

export const traceEvidence = (value: unknown): TestTraceEvidence =>
  normalizeTrace(value).evidence;

export const hasToolCalls = (trace: TestRunTrace): boolean =>
  trace.toolCalls.length > 0;

export const hasRetrievalContexts = (trace: TestRunTrace): boolean =>
  trace.retrievalContexts.length > 0;

export const allowsBlackboxToolExecution = (
  answer: string,
  verdict: string,
): boolean =>
  verdict === 'unsupported' &&
  /(不支持|缺少接口|无接口|没有对应能力|未提供该能力|无法调用|接口缺失|能力缺失)/u.test(
    answer,
  );

export const traceSizeBytes = (trace: TestRunTrace): number => traceSize(trace);

export const MAX_TRACE_SIZE_BYTES = MAX_TRACE_BYTES;
