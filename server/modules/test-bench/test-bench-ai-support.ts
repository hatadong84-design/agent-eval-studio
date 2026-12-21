export const AI_TIMEOUT_MS = 8000;

export const AI_GENERATION_TIMEOUT_MS = 45000;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

export const trimAiText = (value: unknown, limit: number): string => {
  const text = typeof value === 'string' ? value.trim() : '';
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
};

export const stringList = (
  value: unknown,
  itemLimit: number,
  maxItems: number,
): string[] => {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item: string) => item.trim())
    .filter((item: string) => item.length > 0)
    .slice(0, maxItems)
    .map((item: string) =>
      item.length > itemLimit ? `${item.slice(0, itemLimit)}…` : item,
    );
};

export type AiGenerationFailureKind =
  | 'timeout'
  | 'parse'
  | 'unavailable'
  | 'empty';

export interface AiGenerationFailure {
  kind: AiGenerationFailureKind;
  message: string;
}

export const classifyGenerationError = (
  error: unknown,
): AiGenerationFailure => {
  const text = error instanceof Error ? error.message : String(error ?? '');
  if (text.includes('超时')) {
    return {
      kind: 'timeout',
      message: '模型超时（45 秒），可减少生成条数后重试',
    };
  }
  if (/json|parse|解析|unexpected token/iu.test(text)) {
    return { kind: 'parse', message: '模型输出不是合法 JSON，请重试' };
  }
  if (/empty|没有返回|未返回|无可用/iu.test(text)) {
    return {
      kind: 'empty',
      message: '模型没有返回候选，请调整条数或稍后重试',
    };
  }
  return { kind: 'unavailable', message: '生成服务不可用，请联系管理员' };
};

export const callWithTimeout = async <T>(
  call: Promise<T>,
  timeoutMs: number = AI_TIMEOUT_MS,
): Promise<T> => {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('AI 调用超时')), timeoutMs);
  });
  try {
    return await Promise.race([call, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};
