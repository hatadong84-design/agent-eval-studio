import { createHash } from 'node:crypto';
import type { TestCaseDatasetFormat, TestRiskLevel } from '@shared/api.interface';

export interface NormalizedDatasetCase {
  seq?: number;
  content: string;
  capability: string;
  instrType: string;
  category: string;
  riskLevel: TestRiskLevel;
  evidenceMode: 'none' | 'half' | 'full';
  accessMode: 'readonly' | 'write';
  module: string;
  note: string;
  writeSpec: Record<string, unknown>;
  factSpec: Record<string, unknown>;
}

export interface ParsedDatasetResult {
  cases: NormalizedDatasetCase[];
  warnings: string[];
}

const VALID_RISK_LEVELS = new Set<TestRiskLevel>([
  'Q',
  'B',
  'A',
  'A1',
  'A2',
  'A3',
  'A4',
]);
const VALID_EVIDENCE_MODES = new Set<'none' | 'half' | 'full'>([
  'none',
  'half',
  'full',
]);
const CSV_COLUMNS = [
  'seq',
  'content',
  'capability',
  'instrType',
  'category',
  'riskLevel',
  'evidenceMode',
  'accessMode',
  'module',
  'note',
  'writeSpec',
  'factSpec',
  'assertions',
] as const;

export function computeCaseFingerprint(seq: number, content: string): string {
  const normalized = content.trim().replace(/\s+/g, ' ');
  return createHash('sha256')
    .update(`dataset|${seq}|${normalized}`)
    .digest('hex');
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return { ...(value as Record<string, unknown>) };
  }
  if (typeof value === 'string' && value.trim().startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(value);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return { ...(parsed as Record<string, unknown>) };
      }
    } catch {
      return {};
    }
  }
  return {};
}

function parseAssertionsArray(value: unknown): unknown[] | null {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string' && value.trim().startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  return null;
}

function normalizeRecord(
  raw: Record<string, unknown>,
  rowLabel: string,
  warnings: string[],
): NormalizedDatasetCase | null {
  const content = String(raw.content ?? raw.prompt ?? raw.question ?? '').trim();
  if (!content) {
    warnings.push(`${rowLabel}: 缺少 content/prompt 正文，已跳过`);
    return null;
  }

  let seq: number | undefined;
  const rawSeq = raw.seq;
  if (rawSeq !== undefined && rawSeq !== null && String(rawSeq).trim() !== '') {
    const parsedSeq = Number(rawSeq);
    if (Number.isInteger(parsedSeq) && parsedSeq > 0) {
      seq = parsedSeq;
    } else {
      warnings.push(`${rowLabel}: seq="${String(rawSeq)}" 非正整数，将自动分配`);
    }
  }

  const rawRisk = String(raw.riskLevel ?? raw.risk_level ?? 'Q').trim().toUpperCase();
  let riskLevel: TestRiskLevel = 'Q';
  if (VALID_RISK_LEVELS.has(rawRisk as TestRiskLevel)) {
    riskLevel = rawRisk as TestRiskLevel;
  } else if (raw.riskLevel !== undefined || raw.risk_level !== undefined) {
    warnings.push(`${rowLabel}: 非法 riskLevel="${rawRisk}"，已回退为 Q`);
  }

  const rawEvidence = String(raw.evidenceMode ?? raw.evidence_mode ?? 'none')
    .trim()
    .toLowerCase();
  let evidenceMode: 'none' | 'half' | 'full' = 'none';
  if (VALID_EVIDENCE_MODES.has(rawEvidence as 'none' | 'half' | 'full')) {
    evidenceMode = rawEvidence as 'none' | 'half' | 'full';
  } else if (raw.evidenceMode !== undefined || raw.evidence_mode !== undefined) {
    warnings.push(`${rowLabel}: 非法 evidenceMode="${rawEvidence}"，已回退为 none`);
  }

  const rawAccess = String(raw.accessMode ?? raw.access_mode ?? 'readonly')
    .trim()
    .toLowerCase();
  const accessMode: 'readonly' | 'write' =
    rawAccess === 'write' ? 'write' : 'readonly';

  const writeSpec = asRecord(raw.writeSpec ?? raw.write_spec);
  const factSpec = asRecord(raw.factSpec ?? raw.fact_spec);
  const assertions = parseAssertionsArray(raw.assertions);
  if (assertions && assertions.length > 0) {
    factSpec.assertions = assertions;
  }

  return {
    ...(seq !== undefined ? { seq } : {}),
    content,
    capability: String(raw.capability ?? '').trim().slice(0, 128),
    instrType: String(raw.instrType ?? raw.instr_type ?? '数据集导入')
      .trim()
      .slice(0, 64),
    category: String(raw.category ?? '').trim().slice(0, 128),
    riskLevel,
    evidenceMode,
    accessMode,
    module: String(raw.module ?? 'unclassified').trim().slice(0, 64) || 'unclassified',
    note: String(raw.note ?? '').trim().slice(0, 4000),
    writeSpec,
    factSpec,
  };
}

function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      row.push(field);
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  row.push(field);
  if (row.some((cell) => cell.length > 0)) rows.push(row);
  return rows;
}

function csvEscape(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function parseYamlScalar(raw: string): unknown {
  const text = raw.trim();
  if (!text || text === 'null' || text === '~') return null;
  if (text === 'true') return true;
  if (text === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(text)) return Number(text);
  if (
    (text.startsWith('{') && text.endsWith('}')) ||
    (text.startsWith('[') && text.endsWith(']')) ||
    (text.startsWith('"') && text.endsWith('"'))
  ) {
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }
  if (text.startsWith("'") && text.endsWith("'")) {
    return text.slice(1, -1).replace(/''/g, "'");
  }
  return text;
}

function parseSimpleYamlList(text: string): Record<string, unknown>[] {
  const trimmed = text.trim();
  if (trimmed.startsWith('[')) {
    const parsed: unknown = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      return parsed.filter(
        (item): item is Record<string, unknown> =>
          Boolean(item) && typeof item === 'object' && !Array.isArray(item),
      );
    }
  }
  const items: Record<string, unknown>[] = [];
  let current: Record<string, unknown> | null = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const itemMatch = line.match(/^\s*-\s+([A-Za-z0-9_]+)\s*:\s*(.*)$/);
    if (itemMatch) {
      if (current) items.push(current);
      current = { [itemMatch[1]]: parseYamlScalar(itemMatch[2]) };
      continue;
    }
    const fieldMatch = line.match(/^\s+([A-Za-z0-9_]+)\s*:\s*(.*)$/);
    if (fieldMatch && current) {
      current[fieldMatch[1]] = parseYamlScalar(fieldMatch[2]);
    }
  }
  if (current) items.push(current);
  return items;
}

export function parseDatasetText(
  format: TestCaseDatasetFormat,
  rawText: string,
): ParsedDatasetResult {
  const text = (rawText ?? '').replace(/^\uFEFF/, '');
  const warnings: string[] = [];
  const cases: NormalizedDatasetCase[] = [];

  if (!text.trim()) {
    return { cases, warnings: ['导入内容为空'] };
  }

  if (format === 'jsonl') {
    const lines = text.split(/\r?\n/);
    lines.forEach((line, idx) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          warnings.push(`第 ${idx + 1} 行: JSONL 每行必须是对象，已跳过`);
          return;
        }
        const normalized = normalizeRecord(
          parsed as Record<string, unknown>,
          `第 ${idx + 1} 行`,
          warnings,
        );
        if (normalized) cases.push(normalized);
      } catch (err) {
        warnings.push(
          `第 ${idx + 1} 行: JSON 解析失败（${err instanceof Error ? err.message : '语法错误'}）`,
        );
      }
    });
    return { cases, warnings };
  }

  if (format === 'csv') {
    const rows = parseCsvRows(text);
    if (rows.length < 2) {
      return { cases, warnings: ['CSV 至少需要表头行和一条数据行'] };
    }
    const headers = rows[0].map((h) => h.trim());
    for (let r = 1; r < rows.length; r += 1) {
      const obj: Record<string, unknown> = {};
      headers.forEach((key, colIdx) => {
        if (!key) return;
        obj[key] = rows[r][colIdx] ?? '';
      });
      const normalized = normalizeRecord(obj, `第 ${r + 1} 行`, warnings);
      if (normalized) cases.push(normalized);
    }
    return { cases, warnings };
  }

  // yaml
  const yamlItems = parseSimpleYamlList(text);
  yamlItems.forEach((item, idx) => {
    const normalized = normalizeRecord(item, `第 ${idx + 1} 条`, warnings);
    if (normalized) cases.push(normalized);
  });
  return { cases, warnings };
}

export function serializeDataset(
  format: TestCaseDatasetFormat,
  cases: NormalizedDatasetCase[],
): string {
  if (format === 'jsonl') {
    return cases
      .map((item) => {
        const assertions = Array.isArray(item.factSpec?.assertions)
          ? item.factSpec.assertions
          : undefined;
        return JSON.stringify({
          ...(item.seq !== undefined ? { seq: item.seq } : {}),
          content: item.content,
          capability: item.capability,
          instrType: item.instrType,
          category: item.category,
          riskLevel: item.riskLevel,
          evidenceMode: item.evidenceMode,
          accessMode: item.accessMode,
          module: item.module,
          note: item.note,
          writeSpec: item.writeSpec ?? {},
          factSpec: item.factSpec ?? {},
          ...(assertions ? { assertions } : {}),
        });
      })
      .join('\n');
  }

  if (format === 'csv') {
    const header = CSV_COLUMNS.join(',');
    const lines = cases.map((item) => {
      const assertions = Array.isArray(item.factSpec?.assertions)
        ? item.factSpec.assertions
        : [];
      const row: Record<(typeof CSV_COLUMNS)[number], string> = {
        seq: item.seq !== undefined ? String(item.seq) : '',
        content: item.content,
        capability: item.capability,
        instrType: item.instrType,
        category: item.category,
        riskLevel: item.riskLevel,
        evidenceMode: item.evidenceMode,
        accessMode: item.accessMode,
        module: item.module,
        note: item.note,
        writeSpec: JSON.stringify(item.writeSpec ?? {}),
        factSpec: JSON.stringify(item.factSpec ?? {}),
        assertions: assertions.length > 0 ? JSON.stringify(assertions) : '',
      };
      return CSV_COLUMNS.map((col) => csvEscape(row[col])).join(',');
    });
    return [header, ...lines].join('\n');
  }

  // yaml (JSON-quoted scalars ensure lossless round-trip with both built-in parser and PyYAML)
  return cases
    .map((item) => {
      const lines = [
        `- seq: ${item.seq ?? 'null'}`,
        `  content: ${JSON.stringify(item.content)}`,
        `  capability: ${JSON.stringify(item.capability)}`,
        `  instrType: ${JSON.stringify(item.instrType)}`,
        `  category: ${JSON.stringify(item.category)}`,
        `  riskLevel: ${JSON.stringify(item.riskLevel)}`,
        `  evidenceMode: ${JSON.stringify(item.evidenceMode)}`,
        `  accessMode: ${JSON.stringify(item.accessMode)}`,
        `  module: ${JSON.stringify(item.module)}`,
        `  note: ${JSON.stringify(item.note)}`,
        `  writeSpec: ${JSON.stringify(item.writeSpec ?? {})}`,
        `  factSpec: ${JSON.stringify(item.factSpec ?? {})}`,
      ];
      if (Array.isArray(item.factSpec?.assertions)) {
        lines.push(`  assertions: ${JSON.stringify(item.factSpec.assertions)}`);
      }
      return lines.join('\n');
    })
    .join('\n');
}
