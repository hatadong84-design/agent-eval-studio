import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  CircleDashed,
  ShieldCheck,
} from 'lucide-react';
import { Badge } from '@client/src/components/ui/badge';
import {
  TEST_FACT_CHECK_STATUS_LABELS,
  type TestFactCheck,
  type TestFactCheckStatus,
  type TestRunDetail,
  type TestTelemetrySnapshot,
} from '@shared/api.interface';
import { formatTime } from '@client/src/lib/test-bench-format';

interface FactCheckPanelProps {
  run: TestRunDetail;
}

const statusTone: Record<TestFactCheckStatus, string> = {
  match: 'border-status-pass/40 text-status-pass',
  mismatch: 'border-status-fail/50 text-status-fail',
  unavailable: 'border-status-review/40 text-status-review',
};

const valueText = (value: unknown): string => {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'boolean') return value ? '是' : '否';
  return String(value);
};

const metricText = (key: string, value: unknown): string => {
  if (value === null || value === undefined || value === '') return '—';
  if (key === 'bright') return `${String(value)}%`;
  if (key === 'gridVol') return `${String(value)} V`;
  if (key === 'gridPower') return `${String(value)} W`;
  if (key === 'lampCur') return `${String(value)} A`;
  if (key === 'switchOn') return value === true ? '开启' : '关闭';
  return valueText(value);
};

const FactIcon = ({ status }: { status: TestFactCheckStatus }) => {
  if (status === 'match') {
    return <CheckCircle2 className="h-4 w-4 text-status-pass" aria-hidden />;
  }
  if (status === 'mismatch') {
    return <AlertTriangle className="h-4 w-4 text-status-fail" aria-hidden />;
  }
  return <CircleDashed className="h-4 w-4 text-status-review" aria-hidden />;
};

const FactTable = ({ fact }: { fact: TestFactCheck }) => (
  <div className="overflow-x-auto rounded-md border border-border/70">
    <table className="w-full min-w-[460px] border-collapse text-left text-[12px]">
      <thead>
        <tr className="border-b border-border/70 bg-muted/30 text-[11px] text-muted-foreground">
          <th className="px-3 py-2 font-medium">字段</th>
          <th className="px-3 py-2 font-medium">真实回读 / 预期</th>
          <th className="px-3 py-2 font-medium">回答 / 实测</th>
          <th className="px-3 py-2 font-medium">结论</th>
        </tr>
      </thead>
      <tbody>
        {fact.items.map((item) => (
          <tr key={item.field} className="border-b border-border/50 last:border-0">
            <td className="px-3 py-2 text-foreground/80">{item.field}</td>
            <td className="tnum px-3 py-2 text-muted-foreground">
              {valueText(item.expected)}
            </td>
            <td className="tnum px-3 py-2 text-foreground/80">
              {valueText(item.actual)}
              {item.tolerance ? (
                <span className="ml-2 text-[10px] text-muted-foreground">
                  {item.tolerance}
                </span>
              ) : null}
            </td>
            <td className="px-3 py-2">
              <span
                className={
                  item.match ? 'text-status-pass' : 'font-medium text-status-fail'
                }
              >
                {item.match ? '一致' : '冲突'}
              </span>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);

const ReadbackSnapshot = ({
  title,
  snapshot,
}: {
  title: string;
  snapshot: TestTelemetrySnapshot;
}) => (
  <div className="rounded-md border border-border/70 bg-muted/20 p-3">
    <p className="text-[11px] text-muted-foreground">{title}</p>
    <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-[12px]">
      <span className="text-muted-foreground">开关状态</span>
      <span>{snapshot.switchOn ? '开启' : '关闭'}</span>
      <span className="text-muted-foreground">亮度</span>
      <span className="tnum">{metricText('bright', snapshot.bright)}</span>
      <span className="text-muted-foreground">电网功率</span>
      <span className="tnum">{metricText('gridPower', snapshot.gridPower)}</span>
      <span className="text-muted-foreground">采集时间</span>
      <span className="tnum text-[11px]">
        {formatTime(snapshot.capturedAt ?? null)}
      </span>
    </div>
  </div>
);

const FactCheckPanel = ({ run }: FactCheckPanelProps) => {
  const after =
    run.readbacks.find((item) => item.phase === 'after') ??
    run.readbacks[run.readbacks.length - 1] ??
    null;
  const before = run.readbacks.find((item) => item.phase === 'before') ?? null;
  const fact = run.judgment?.factCheck ?? after?.factCheck ?? null;
  if (!fact && !after && !before) return null;
  const status: TestFactCheckStatus = fact?.status ?? 'unavailable';
  const hasWriteSnapshot = Boolean(before?.telemetry?.bright !== undefined);

  return (
    <section className="space-y-4 rounded-lg border border-border bg-card p-5">
      <header className="flex flex-wrap items-center gap-2">
        <ShieldCheck className="h-4 w-4 text-muted-foreground" aria-hidden />
        <h2 className="font-display text-[18px] font-semibold">事实对账与控制回读</h2>
        <Badge
          variant="outline"
          className={`ml-auto text-[10px] ${statusTone[status]}`}
        >
          <FactIcon status={status} />
          <span className="ml-1">{TEST_FACT_CHECK_STATUS_LABELS[status]}</span>
        </Badge>
      </header>

      {fact ? (
        <>
          <p className="text-[12px] leading-relaxed text-muted-foreground">
            {fact.reason || '未提供对账说明'}
          </p>
          <FactTable fact={fact} />
          <p className="text-[10px] text-muted-foreground">
            来源 {fact.source || '—'} · 采集 {formatTime(fact.capturedAt || null)}
          </p>
        </>
      ) : (
        <p className="text-[12px] text-muted-foreground">
          这条运行还没有可用的真实遥测，无法完成事实对账。
        </p>
      )}

      {hasWriteSnapshot && before && after ? (
        <div className="space-y-2 border-t border-border/60 pt-3">
          <p className="text-[11px] font-medium text-foreground/80">
            受控写操作前后状态对比
          </p>
          <div className="grid gap-2 sm:grid-cols-[1fr_auto_1fr] sm:items-center">
            <ReadbackSnapshot title="操作前实测" snapshot={before.telemetry} />
            <ArrowRight className="mx-auto h-4 w-4 text-muted-foreground" aria-hidden />
            <ReadbackSnapshot title="操作后实测" snapshot={after.telemetry} />
          </div>
        </div>
      ) : null}
    </section>
  );
};

export default FactCheckPanel;
