import {
  isTestAiConfidence,
  isTestFinalSource,
  isTestManualVerdict,
  isTestSoftRule,
  isTestVerdict,
  type TestAiConfidence,
  type TestFinalSource,
  type TestVerdict,
} from '@shared/api.interface';

/** 规则引擎版本：R06 语境判定上线后为 2 */
export const JUDGE_RULE_VERSION = '2';

export interface FinalVerdictInput {
  autoVerdict: string;
  autoRule: string;
  manualVerdict: string | null;
  aiVerdict: string | null;
  aiConfidence: string | null;
  factCheck?: { status?: string } | null;
}

export interface FinalVerdictResult {
  verdict: TestVerdict;
  source: TestFinalSource;
}

const normalizedVerdict = (value: string): TestVerdict =>
  isTestVerdict(value) ? value : 'not_judged';

const normalizedConfidence = (
  value: string | null,
): TestAiConfidence | null =>
  value && isTestAiConfidence(value) ? value : null;

/**
 * 最终结论按证据强度合并：
 * 人工 > AI 高置信（软规则或原待复核） > 规则。
 * 硬规则（执行异常、附件未送达、明确不支持等）不允许 AI 覆盖。
 */
export const resolveFinalVerdict = (
  input: FinalVerdictInput,
): FinalVerdictResult => {
  const autoVerdict = normalizedVerdict(input.autoVerdict);
  if (input.factCheck?.status === 'mismatch' || input.autoRule === 'FACT01') {
    return { verdict: 'fail', source: 'fact' };
  }
  if (input.manualVerdict && isTestManualVerdict(input.manualVerdict)) {
    return { verdict: input.manualVerdict, source: 'manual' };
  }
  const aiVerdict =
    input.aiVerdict && isTestVerdict(input.aiVerdict)
      ? input.aiVerdict
      : null;
  const confidence = normalizedConfidence(input.aiConfidence);
  if (!aiVerdict) {
    return {
      verdict: autoVerdict,
      source: autoVerdict === 'not_judged' ? 'none' : 'rule',
    };
  }

  const softRule = isTestSoftRule(input.autoRule);
  const aiCanApply =
    confidence === 'high' &&
    (softRule || autoVerdict === 'review' || autoVerdict === 'not_judged');
  const aiCanResolveReview =
    confidence === 'medium' &&
    (autoVerdict === 'review' || autoVerdict === 'not_judged');
  if (aiCanApply || aiCanResolveReview) {
    return { verdict: aiVerdict, source: 'ai' };
  }
  return {
    verdict: autoVerdict,
    source: autoVerdict === 'not_judged' ? 'none' : 'rule',
  };
};

export const finalSourceOf = (value: string): TestFinalSource =>
  isTestFinalSource(value) ? value : 'rule';

export interface FinalizableJudgment {
  autoVerdict: string;
  autoRule: string;
  autoReason: string;
  manualVerdict: string | null;
  manualReason: string | null;
  aiVerdict: string | null;
  aiConfidence: string | null;
  aiReason: string | null;
  factCheck?: { status?: string } | null;
}

export const buildFinalPatch = (row: FinalizableJudgment) => {
  const resolved = resolveFinalVerdict(row);
  return {
    finalVerdict: resolved.verdict,
    finalSource: resolved.source,
    finalReason:
      resolved.source === 'fact'
        ? row.autoReason
        : finalReasonOf({
            source: resolved.source,
            manualReason: row.manualReason,
            aiReason: row.aiReason,
            autoReason: row.autoReason,
          }),
  };
};

export const finalReasonOf = (input: {
  source: TestFinalSource;
  manualReason: string | null;
  aiReason: string | null;
  autoReason: string;
}): string => {
  if (input.source === 'manual') return input.manualReason ?? '';
  if (input.source === 'ai') return input.aiReason ?? '';
  if (input.source === 'rule') return input.autoReason;
  return '';
};
