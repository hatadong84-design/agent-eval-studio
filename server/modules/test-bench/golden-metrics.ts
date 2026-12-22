import {
  GOLDEN_TRUTH_VERDICTS,
  type GoldenBoundaryMetrics,
  type GoldenBinaryMetrics,
  type GoldenEngineMetrics,
  type GoldenGroupMetric,
  type GoldenMatrix3,
  type GoldenMetrics,
  type GoldenRate,
  type GoldenRuleCoverage,
  type GoldenSplit,
  type GoldenStratum,
  type GoldenTruthVerdict,
  type TestVerdict,
} from '@shared/api.interface';

export interface GoldenMetricPoint {
  truth: GoldenTruthVerdict;
  pred: TestVerdict | 'error';
  stratum?: GoldenStratum;
  split?: GoldenSplit;
  module?: string;
}

export interface GoldenMetricItem {
  truth: GoldenTruthVerdict;
  stratum: GoldenStratum;
  split: GoldenSplit;
  module: string;
}

export interface GoldenMetricBundleInput {
  items: GoldenMetricItem[];
  aiPoints: GoldenMetricPoint[];
  rulePoints: GoldenMetricPoint[];
  errors: number;
  generatedAt?: string;
}

export const wilsonInterval = (
  successes: number,
  total: number,
  z = 1.96,
): { low: number | null; high: number | null } => {
  if (total <= 0) return { low: null, high: null };
  const p = Math.min(1, Math.max(0, successes / total));
  const z2 = z * z;
  const denominator = 1 + z2 / total;
  const center = (p + z2 / (2 * total)) / denominator;
  const margin =
    (z * Math.sqrt((p * (1 - p) + z2 / (4 * total)) / total)) / denominator;
  return {
    low: Math.max(0, center - margin),
    high: Math.min(1, center + margin),
  };
};

export const goldenRate = (
  successes: number,
  total: number,
): GoldenRate => {
  const interval = wilsonInterval(successes, total);
  return {
    value: total > 0 ? successes / total : null,
    n: successes,
    total,
    ciLow: interval.low,
    ciHigh: interval.high,
  };
};

const emptyMatrix3 = (): GoldenMatrix3 => ({
  rows: {
    pass: { pass: 0, fail: 0, unsupported: 0 },
    fail: { pass: 0, fail: 0, unsupported: 0 },
    unsupported: { pass: 0, fail: 0, unsupported: 0 },
  },
  other: 0,
  total: 0,
});

export const computeMatrix3 = (
  points: GoldenMetricPoint[],
): GoldenMatrix3 => {
  const matrix = emptyMatrix3();
  for (const point of points) {
    matrix.total += 1;
    if (
      point.pred === 'pass' ||
      point.pred === 'fail' ||
      point.pred === 'unsupported'
    ) {
      matrix.rows[point.truth][point.pred] += 1;
    } else {
      matrix.other += 1;
    }
  }
  return matrix;
};

export const computeBoundary = (
  points: GoldenMetricPoint[],
): GoldenBoundaryMetrics => ({
  unsupportedPredPass: points.filter(
    (point) => point.truth === 'unsupported' && point.pred === 'pass',
  ).length,
  failPredUnsupported: points.filter(
    (point) => point.truth === 'fail' && point.pred === 'unsupported',
  ).length,
});

export const computeBinaryMetrics = (
  points: GoldenMetricPoint[],
): GoldenBinaryMetrics => {
  const decided = points.filter(
    (point) =>
      (point.truth === 'pass' || point.truth === 'fail') &&
      (point.pred === 'pass' || point.pred === 'fail'),
  );
  let tp = 0;
  let fp = 0;
  let tn = 0;
  let fn = 0;
  for (const point of decided) {
    if (point.truth === 'pass' && point.pred === 'pass') tp += 1;
    if (point.truth === 'fail' && point.pred === 'pass') fp += 1;
    if (point.truth === 'fail' && point.pred === 'fail') tn += 1;
    if (point.truth === 'pass' && point.pred === 'fail') fn += 1;
  }
  const truthFail = decided.filter((point) => point.truth === 'fail').length;
  const truthPass = decided.filter((point) => point.truth === 'pass').length;
  return {
    accuracy: goldenRate(tp + tn, decided.length),
    fpr: goldenRate(fp, truthFail),
    fnr: goldenRate(fn, truthPass),
    matrix: { tp, fp, tn, fn },
    decided: decided.length,
    excluded: points.length - decided.length,
  };
};

export const computeRuleCoverage = (
  points: GoldenMetricPoint[],
): GoldenRuleCoverage => {
  const decided = points.filter((point) =>
    ['pass', 'fail', 'unsupported'].includes(point.pred),
  );
  const strict = points.filter((point) => point.pred === point.truth).length;
  return {
    decided: decided.length,
    total: points.length,
    coverage: goldenRate(decided.length, points.length),
    strictAccuracy: goldenRate(strict, points.length),
    reviewCount: points.filter((point) => point.pred === 'review').length,
    errorCount: points.filter((point) => point.pred === 'error').length,
  };
};

export const computeEngineMetrics = (
  points: GoldenMetricPoint[],
  total = points.length,
): GoldenEngineMetrics => {
  const correct = points.filter((point) => point.pred === point.truth).length;
  return {
    reviewed: points.length,
    binary: computeBinaryMetrics(points),
    threeClass: goldenRate(correct, total),
    matrix3: computeMatrix3(points),
    boundary: computeBoundary(points),
    reviewCount: points.filter((point) => point.pred === 'review').length,
    reviewRate: goldenRate(
      points.filter((point) => point.pred === 'review').length,
      total,
    ),
    errorCount: points.filter((point) => point.pred === 'error').length,
  };
};

const groupMetrics = (
  points: GoldenMetricPoint[],
  key: (point: GoldenMetricPoint) => string,
  label: (key: string) => string,
): GoldenGroupMetric[] => {
  const groups = new Map<string, GoldenGroupMetric>();
  for (const point of points) {
    const itemKey = key(point) || '未标注';
    const current = groups.get(itemKey) ?? {
      key: itemKey,
      label: label(itemKey),
      n: 0,
      correct: 0,
      rate: 0,
    };
    current.n += 1;
    if (point.pred === point.truth) current.correct += 1;
    groups.set(itemKey, current);
  }
  return Array.from(groups.values())
    .map((group) => ({
      ...group,
      rate: group.n > 0 ? group.correct / group.n : 0,
    }))
    .sort((a, b) => b.n - a.n || a.label.localeCompare(b.label, 'zh-CN'));
};

export const computeGoldenMetrics = (
  input: GoldenMetricBundleInput,
): GoldenMetrics => {
  const total = input.items.length;
  const aiPoints = input.aiPoints;
  const rulePoints = input.rulePoints;
  const perStratum = groupMetrics(
    aiPoints,
    (point) => point.stratum ?? 'random',
    (key) => key,
  );
  const perModule = groupMetrics(
    aiPoints,
    (point) => point.module ?? '未标注',
    (key) => key,
  );
  const perSplit = groupMetrics(
    aiPoints,
    (point) => point.split ?? 'dev',
    (key) => key,
  );
  return {
    reviewed: aiPoints.length,
    total,
    ai: computeEngineMetrics(aiPoints, total),
    rule: computeEngineMetrics(rulePoints, total),
    ruleCoverage: computeRuleCoverage(rulePoints),
    perStratum,
    perModule,
    perSplit,
    errors: input.errors,
    generatedAt: input.generatedAt ?? new Date().toISOString(),
  };
};

export const cohenKappa = (
  pairs: Array<{ a: GoldenTruthVerdict; b: GoldenTruthVerdict }>,
): number | null => {
  if (pairs.length === 0) return null;
  const countsA = new Map<GoldenTruthVerdict, number>();
  const countsB = new Map<GoldenTruthVerdict, number>();
  let observed = 0;
  for (const pair of pairs) {
    countsA.set(pair.a, (countsA.get(pair.a) ?? 0) + 1);
    countsB.set(pair.b, (countsB.get(pair.b) ?? 0) + 1);
    if (pair.a === pair.b) observed += 1;
  }
  const n = pairs.length;
  let expected = 0;
  for (const verdict of GOLDEN_TRUTH_VERDICTS) {
    expected +=
      ((countsA.get(verdict) ?? 0) / n) *
      ((countsB.get(verdict) ?? 0) / n);
  }
  if (expected >= 1) return null;
  return (observed / n - expected) / (1 - expected);
};

export const createSeededRandom = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
};

export const shuffleWithRandom = <T>(
  items: T[],
  random: () => number,
): T[] => {
  const result = items.slice();
  for (let index = result.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random() * (index + 1));
    [result[index], result[swap]] = [result[swap], result[index]];
  }
  return result;
};
