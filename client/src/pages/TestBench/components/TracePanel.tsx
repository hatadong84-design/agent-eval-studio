import type { ReactNode } from 'react';
import { ChevronRight, FileText, Wrench } from 'lucide-react';
import { cn } from '@client/src/lib/utils';
import {
  TEST_TRACE_EVIDENCE_LABELS,
  type TestRunTrace,
  type TestTraceRetrievalContext,
  type TestTraceRetrievalQuery,
  type TestTraceToolCall,
} from '@shared/api.interface';

interface TracePanelProps {
  trace: TestRunTrace;
  className?: string;
  showEvidence?: boolean;
}

const MAX_VALUE_LENGTH = 140;
const MAX_CONTEXT_ITEMS = 8;
const SENSITIVE_KEY =
  /(pass(word)?|pwd|secret|token|auth|cookie|session|api[-_]?key|credential)/i;
const RAW_FIELD_KEY = /(^|_)(headers?|llm_?prompt|prompt)$/i;

const DEVICE_MASK = /\[sn\]/gi;
const maskDevice = (text: string): string =>
  text.replace(DEVICE_MASK, '[设备号已脱敏]');

const FIELD_LABELS: Record<string, string> = {
  query: '检索词',
  top_k: '召回上限',
  topK: '召回上限',
  chunk: '片段编号',
  chunk_id: '片段编号',
};

const fieldLabel = (key: string): string => FIELD_LABELS[key] ?? key;

const truncate = (text: string, max = MAX_VALUE_LENGTH): string =>
  text.length > max ? `${text.slice(0, max)}…` : text;

const formatValue = (value: unknown, depth = 0): string => {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'string') {
    const text = value.trim();
    return text.length ? truncate(maskDevice(text)) : '—';
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (Array.isArray(value)) {
    if (!value.length) return '—';
    const parts = value.map((item) => formatValue(item, depth + 1));
    return truncate(parts.join('、'));
  }
  if (typeof value === 'object') {
    if (depth >= 2) return '（嵌套结构）';
    const parts = Object.entries(value as Record<string, unknown>)
      .filter(([key]) => !RAW_FIELD_KEY.test(key))
      .map(([key, item]) =>
        SENSITIVE_KEY.test(key)
          ? `${fieldLabel(key)}=（已脱敏）`
          : `${fieldLabel(key)}=${formatValue(item, depth + 1)}`,
      );
    return parts.length ? truncate(parts.join('；')) : '—';
  }
  return truncate(String(value));
};

interface TraceArgument {
  key: string;
  value: string;
}

const toArguments = (args?: Record<string, unknown>): TraceArgument[] =>
  Object.entries(args ?? {})
    .filter(([key]) => !RAW_FIELD_KEY.test(key))
    .map(([key, value]) => ({
      key: fieldLabel(key),
      value: SENSITIVE_KEY.test(key) ? '（已脱敏）' : formatValue(value),
    }));

const toolStatusLabel = (status: string): string => {
  const normalized = status.toLowerCase();
  if (/success|succeed|ok|completed|pass|done/.test(normalized)) return '成功';
  if (/timeout/.test(normalized)) return '超时';
  if (/error|fail|denied|abort|reject/.test(normalized)) return '失败';
  if (/running/.test(normalized)) return '执行中';
  return '已记录';
};

const toolStatusTone = (status: string): string => {
  const label = toolStatusLabel(status);
  if (label === '成功') return 'border-status-pass/40 text-status-pass';
  if (label === '失败' || label === '超时') {
    return 'border-status-fail/40 text-status-fail';
  }
  if (label === '执行中') return 'border-status-running/40 text-status-running';
  return 'border-border bg-muted text-muted-foreground';
};

const scoreText = (score: number | null): string =>
  typeof score === 'number' ? score.toFixed(3) : '—';

const ToolCallItem = ({ call }: { call: TestTraceToolCall }) => {
  const args = toArguments(call.arguments);
  return (
    <div className="space-y-1.5 rounded-md border border-border/60 bg-background/40 px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <code className="tnum text-[12px] font-medium break-all text-foreground">
          {call.name || '未命名工具'}
        </code>
        <span
          className={cn(
            'inline-flex shrink-0 items-center rounded-full border px-2 py-[2px] text-[10px]',
            toolStatusTone(call.status ?? ''),
          )}
        >
          {toolStatusLabel(call.status ?? '')}
        </span>
        {typeof call.turn === 'number' ? (
          <span className="tnum text-[11px] text-muted-foreground">
            第 {call.turn} 轮
          </span>
        ) : null}
      </div>
      {args.length ? (
        <dl className="space-y-0.5">
          {args.map((item) => (
            <div
              key={item.key}
              className="grid grid-cols-[84px_minmax(0,1fr)] items-baseline gap-2"
            >
              <dt className="truncate text-[11px] text-muted-foreground" title={item.key}>
                {item.key}
              </dt>
              <dd className="text-[11px] leading-relaxed break-words text-foreground/75">
                {item.value}
              </dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="text-[11px] text-muted-foreground">没有传入参数</p>
      )}
      <p className="text-[11px] leading-relaxed break-words text-foreground/75">
        <span className="text-muted-foreground">出参摘要 </span>
        {call.resultSummary?.trim().length
          ? maskDevice(call.resultSummary)
          : '无出参摘要'}
      </p>
    </div>
  );
};

const RetrievalQueryItem = ({ query }: { query: TestTraceRetrievalQuery }) => (
  <div className="space-y-1 rounded-md border border-border/60 bg-background/40 px-3 py-2">
    <p className="text-[12px] leading-relaxed break-words text-foreground/85">
      <span className="text-muted-foreground">检索词 </span>
      {query.query?.trim().length ? maskDevice(query.query) : '—'}
    </p>
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
      <span className="tnum">
        召回上限 {typeof query.topK === 'number' ? query.topK : '—'}
      </span>
      <span className="tnum">命中 {query.hitCount}</span>
      <span className="tnum">最高分 {scoreText(query.maxScore)}</span>
      {typeof query.turn === 'number' ? (
        <span className="tnum">第 {query.turn} 轮</span>
      ) : null}
    </div>
    {query.summaryForLlm?.trim().length ? (
      <p className="line-clamp-3 text-[11px] leading-relaxed break-words text-foreground/70">
        {maskDevice(query.summaryForLlm)}
      </p>
    ) : null}
  </div>
);

const RetrievalContextItem = ({
  context,
}: {
  context: TestTraceRetrievalContext;
}) => (
  <div className="space-y-1 rounded-md border border-border/60 bg-background/40 px-3 py-2">
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
      <span className="break-all text-foreground/80">
        {context.fileName || '未标注文件'}
      </span>
      {context.section ? <span className="break-all">· {context.section}</span> : null}
      {context.page !== null && context.page !== undefined && context.page !== '' ? (
        <span className="tnum">第 {String(context.page)} 页</span>
      ) : null}
      <span className="tnum">分数 {scoreText(context.score)}</span>
      {context.chunkId ? (
        <span className="tnum break-all">片段编号 {context.chunkId}</span>
      ) : null}
    </div>
    {context.text?.trim().length ? (
      <p className="line-clamp-3 text-[11px] leading-relaxed break-words text-foreground/70">
        {maskDevice(context.text)}
      </p>
    ) : null}
  </div>
);

const SectionHeading = ({
  icon,
  title,
  count,
}: {
  icon: ReactNode;
  title: string;
  count: number;
}) => (
  <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
    {icon}
    <span>{title}</span>
    <span className="tnum rounded-full border border-border bg-muted px-1.5 py-[1px] text-[10px]">
      {count}
    </span>
  </div>
);

const TracePanel = ({
  trace,
  className,
  showEvidence = true,
}: TracePanelProps) => {
  const toolCalls = trace.toolCalls ?? [];
  const queries = trace.retrievalQueries ?? [];
  const contexts = trace.retrievalContexts ?? [];
  const shownContexts = contexts.slice(0, MAX_CONTEXT_ITEMS);
  const retrievalCount = contexts.length || queries.length;

  return (
    <details
      className={cn(
        'group rounded-lg border border-border bg-muted/15 px-3 py-2.5',
        className,
      )}
    >
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 text-[12px] text-foreground/85 [&::-webkit-details-marker]:hidden">
        <ChevronRight
          className="h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-90"
          aria-hidden
        />
        <span className="font-medium">
          查看执行过程（工具 {toolCalls.length} 次 / 检索 {retrievalCount}{' '}
          条）
        </span>
        {showEvidence ? (
          <span className="inline-flex shrink-0 items-center rounded-full border border-border bg-card px-2 py-[2px] text-[10px] text-muted-foreground">
            {TEST_TRACE_EVIDENCE_LABELS[trace.evidence]}
          </span>
        ) : null}
      </summary>

      <div className="mt-2.5 space-y-3 border-t border-border/60 pt-2.5">
        {trace.truncated ? (
          <p className="text-[11px] leading-relaxed break-words text-status-running">
            执行过程记录已截断，仅展示采样片段
          </p>
        ) : null}
        {trace.captureError ? (
          <p className="text-[11px] leading-relaxed break-words text-status-fail">
            采集异常：{trace.captureError}
          </p>
        ) : null}

        <section className="space-y-1.5">
          <SectionHeading
            icon={<Wrench className="h-3.5 w-3.5" aria-hidden />}
            title="工具调用与入参/出参摘要"
            count={toolCalls.length}
          />
          {toolCalls.length ? (
            <div className="space-y-1.5">
              {toolCalls.map((call, index) => (
                <ToolCallItem key={`${call.name}-${index}`} call={call} />
              ))}
            </div>
          ) : (
            <p className="text-[11px] text-muted-foreground">
              本次执行没有记录到工具调用。
            </p>
          )}
        </section>

        <section className="space-y-1.5">
          <SectionHeading
            icon={<FileText className="h-3.5 w-3.5" aria-hidden />}
            title="知识库检索与命中文件/分数/片段"
            count={queries.length}
          />
          {queries.length ? (
            <div className="space-y-1.5">
              {queries.map((query, index) => (
                <RetrievalQueryItem key={`${query.query}-${index}`} query={query} />
              ))}
            </div>
          ) : (
            <p className="text-[11px] text-muted-foreground">
              本次执行没有记录到知识库检索。
            </p>
          )}
          {shownContexts.length ? (
            <div className="space-y-1.5 pt-1">
              {shownContexts.map((context, index) => (
                <RetrievalContextItem
                  key={`${context.chunkId ?? context.fileName}-${index}`}
                  context={context}
                />
              ))}
              {contexts.length > shownContexts.length ? (
                <p className="tnum text-[11px] text-muted-foreground">
                  另有 {contexts.length - shownContexts.length} 条片段未展示
                </p>
              ) : null}
            </div>
          ) : null}
        </section>
      </div>
    </details>
  );
};

export default TracePanel;
