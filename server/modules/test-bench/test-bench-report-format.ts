import { RULE_DEFINITIONS } from './test-bench-judgment-reason';

export const escapeHtml = (value: unknown): string =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const shanghaiFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

const datePart = (
  parts: Intl.DateTimeFormatPart[],
  type: Intl.DateTimeFormatPartTypes,
): string => parts.find((part) => part.type === type)?.value ?? '00';

export const formatShanghaiTime = (value: Date | string | number): string => {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  const parts = shanghaiFormatter.formatToParts(date);
  const dateText = [
    datePart(parts, 'year'),
    datePart(parts, 'month'),
    datePart(parts, 'day'),
  ].join('-');
  const timeText = [
    datePart(parts, 'hour'),
    datePart(parts, 'minute'),
    datePart(parts, 'second'),
  ].join(':');
  return `${dateText} ${timeText} (UTC+8)`;
};

export interface DurationPoint {
  seq: number;
  seconds: number;
}

export interface DurationSummary {
  count: number;
  average: number;
  median: number;
  p95: number;
  slowest: number;
  slowestSeq: number;
}

export const formatDuration = (seconds: number): string =>
  Number.isFinite(seconds) ? `${seconds.toFixed(1)}s` : '—';

export const summarizeDurations = (
  points: DurationPoint[],
): DurationSummary | null => {
  const valid = points.filter(
    (point) => Number.isFinite(point.seconds) && point.seconds > 0,
  );
  if (valid.length === 0) return null;
  const values = valid.map((point) => point.seconds).sort((a, b) => a - b);
  const total = values.reduce((sum, value) => sum + value, 0);
  const average = total / values.length;
  const middle = Math.floor(values.length / 2);
  const median =
    values.length % 2 === 0
      ? (values[middle - 1] + values[middle]) / 2
      : values[middle];
  const p95Index = Math.max(0, Math.ceil(values.length * 0.95) - 1);
  const slowestPoint = valid.reduce((slowest, point) =>
    point.seconds > slowest.seconds ? point : slowest,
  );
  return {
    count: valid.length,
    average,
    median,
    p95: values[p95Index],
    slowest: slowestPoint.seconds,
    slowestSeq: slowestPoint.seq,
  };
};

export const calculatePassRate = (
  passCount: number,
  failCount: number,
): number | null => {
  const effectiveTotal = passCount + failCount;
  if (effectiveTotal <= 0) return null;
  return Math.round((passCount / effectiveTotal) * 1000) / 10;
};

export const formatRate = (rate: number | null): string =>
  rate === null ? '—' : `${rate.toFixed(1)}%`;

export const answerPreviewText = (raw: string, limit = 120): string => {
  const normalized = String(raw ?? '').replace(/\s+/gu, ' ').trim();
  if (normalized.length <= limit) return normalized;
  return `${normalized.slice(0, limit)}…`;
};

const flushParagraph = (lines: string[]): string =>
  lines.length > 0 ? `<p>${lines.join('<br>')}</p>` : '';

const flushTable = (rows: string[][]): string => {
  if (rows.length === 0) return '';
  const body = rows
    .map(
      (cells) =>
        `<tr>${cells.map((cell) => `<td>${cell}</td>`).join('')}</tr>`,
    )
    .join('');
  return `<div class="answer-table-wrap"><table class="answer-table"><tbody>${body}</tbody></table></div>`;
};

const flushList = (items: string[]): string =>
  items.length > 0
    ? `<ul class="answer-list">${items.map((item) => `<li>${item}</li>`).join('')}</ul>`
    : '';

export const formatAnswerHtml = (raw: string): string => {
  const text = String(raw ?? '').replace(/\r\n/gu, '\n').trim();
  if (!text) return '<p class="answer-empty">暂无回答</p>';
  const escaped = escapeHtml(text).replace(
    /\*\*([^*\n]+?)\*\*/gu,
    '<strong>$1</strong>',
  );
  const lines = escaped.split('\n');
  const html: string[] = [];
  let paragraph: string[] = [];
  let tableRows: string[][] = [];
  let listItems: string[] = [];
  const flushAll = (): void => {
    html.push(flushParagraph(paragraph));
    html.push(flushTable(tableRows));
    html.push(flushList(listItems));
    paragraph = [];
    tableRows = [];
    listItems = [];
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      flushAll();
      continue;
    }
    if (line.includes('\t')) {
      html.push(flushParagraph(paragraph));
      html.push(flushList(listItems));
      paragraph = [];
      listItems = [];
      tableRows.push(line.split('\t').map((cell) => cell.trim()));
      continue;
    }
    html.push(flushTable(tableRows));
    tableRows = [];
    if (/^[一二三四五六七八九十]+、/u.test(trimmed)) {
      html.push(flushParagraph(paragraph));
      html.push(flushList(listItems));
      paragraph = [];
      listItems = [];
      html.push(`<h4 class="answer-subhead">${trimmed}</h4>`);
      continue;
    }
    if (/^[-*•]\s+/u.test(trimmed)) {
      html.push(flushParagraph(paragraph));
      paragraph = [];
      listItems.push(trimmed.replace(/^[-*•]\s+/u, ''));
      continue;
    }
    html.push(flushList(listItems));
    listItems = [];
    paragraph.push(trimmed);
  }
  flushAll();
  return html.filter(Boolean).join('');
};

export const renderTextWithSeqLinks = (raw: string): string => {
  const link = (value: string): string =>
    `<a href="#case-${value}" class="case-ref" data-seq="${value}" data-open-seq="${value}">Q${value}</a>`;
  return escapeHtml(raw)
    .replace(/\bQ\s*(\d+)\b/giu, (_match, value: string) => link(value))
    .replace(
      /(序号|用例|第)\s*(\d+(?:\s*[、,，和]\s*\d+)*)(条)?/gu,
      (_match, prefix: string, numbers: string, suffix: string) => {
        const values = numbers.match(/\d+/gu) ?? [];
        return `${prefix} ${values.map((value) => link(value)).join('、')}${suffix ?? ''}`;
      },
    );
};

export interface ParsedStoredSummary {
  summary: string;
  highlights: string[];
  topIssues: string[];
  suggestions: string[];
}

const splitSummaryItems = (value: string): string[] =>
  value
    .split(/[；;]/u)
    .map((item) => item.trim())
    .filter(Boolean);

export const parseStoredSummary = (raw: string): ParsedStoredSummary => {
  const lines = String(raw ?? '')
    .split(/\n+/u)
    .map((line) => line.trim())
    .filter(Boolean);
  const summary = lines[0] ?? '';
  let highlights: string[] = [];
  let topIssues: string[] = [];
  let suggestions: string[] = [];
  for (const line of lines.slice(1)) {
    if (line.startsWith('要点：')) {
      highlights = splitSummaryItems(line.slice('要点：'.length));
    } else if (line.startsWith('主要问题：')) {
      topIssues = splitSummaryItems(line.slice('主要问题：'.length));
    } else if (line.startsWith('优化建议：')) {
      suggestions = splitSummaryItems(line.slice('优化建议：'.length));
    }
  }
  return { summary, highlights, topIssues, suggestions };
};

export const ruleDescription = (rule: string): string => {
  if (!rule) return '';
  return RULE_DEFINITIONS[rule] ?? `规则 ${rule}`;
};

export const verdictPriority = (
  verdict: string,
  hasDiff: boolean,
): number => {
  if (verdict === 'fail') return 0;
  if (verdict === 'review') return 1;
  if (verdict === 'unsupported') return 2;
  if (hasDiff) return 3;
  if (verdict === 'pass') return 4;
  return 5;
};
