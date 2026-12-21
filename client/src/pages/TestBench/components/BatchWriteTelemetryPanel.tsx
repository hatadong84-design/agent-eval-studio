import { useMemo } from 'react';
import ReactECharts from 'echarts-for-react';
import type { EChartsOption } from 'echarts';
import { Activity, ArrowRight } from 'lucide-react';
import { Badge } from '@client/src/components/ui/badge';
import { formatTime } from '@client/src/lib/test-bench-format';
import type {
  TestReadback,
  TestRunSummary,
  TestTelemetrySnapshot,
} from '@shared/api.interface';

interface BatchWriteTelemetryPanelProps {
  readbacks: TestReadback[];
  runs: TestRunSummary[];
}

interface WriteStep {
  seq: number;
  content: string;
  before: TestReadback;
  after: TestReadback;
}

const switchText = (value: unknown): string => {
  if (typeof value !== 'boolean') return '—';
  return value ? '开启' : '关闭';
};

const numberText = (value: unknown, unit: string): string => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return `${value}${unit === '%' ? '' : ' '}${unit}`;
};

const capturedAt = (readback: TestReadback): string =>
  readback.telemetry.capturedAt ?? readback.capturedAt;

const snapshotTime = (readback: TestReadback): string =>
  formatTime(capturedAt(readback));

const telemetryValue = (
  telemetry: TestTelemetrySnapshot,
  key: 'switchOn' | 'bright' | 'gridPower' | 'lampCur',
): unknown => telemetry[key];

const expectedValue = (
  readback: TestReadback,
  key: 'switchOn' | 'bright',
): unknown => readback.factCheck?.expected?.[key];

const chartTime = (iso: string): string => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleTimeString('zh-CN', { hour12: false });
};

const BatchWriteTelemetryPanel = ({
  readbacks,
  runs,
}: BatchWriteTelemetryPanelProps) => {
  const steps = useMemo<WriteStep[]>(() => {
    const grouped = new Map<
      number,
      { before?: TestReadback; after?: TestReadback }
    >();
    for (const readback of readbacks) {
      const current = grouped.get(readback.seq) ?? {};
      if (readback.phase === 'before') current.before = readback;
      if (readback.phase === 'after') current.after = readback;
      grouped.set(readback.seq, current);
    }
    const contentBySeq = new Map(runs.map((run) => [run.seq, run.content]));
    return Array.from(grouped.entries())
      .filter((entry) => entry[1].before && entry[1].after)
      .map(([seq, item]) => ({
        seq,
        content: contentBySeq.get(seq) ?? `用例 ${seq}`,
        before: item.before as TestReadback,
        after: item.after as TestReadback,
      }))
      .sort((left, right) => left.seq - right.seq);
  }, [readbacks, runs]);

  const chartPoints = useMemo(
    () =>
      steps
        .flatMap((step) => [
          {
            label: `seq ${step.seq} 前`,
            capturedAt: capturedAt(step.before),
            value: step.before.telemetry.gridPower,
          },
          {
            label: `seq ${step.seq} 后`,
            capturedAt: capturedAt(step.after),
            value: step.after.telemetry.gridPower,
          },
        ])
        .filter(
          (point): point is { label: string; capturedAt: string; value: number } =>
            typeof point.value === 'number' && Number.isFinite(point.value),
        )
        .sort(
          (left, right) =>
            new Date(left.capturedAt).getTime() -
            new Date(right.capturedAt).getTime(),
        ),
    [steps],
  );

  const option = useMemo<EChartsOption>(
    () => ({
      tooltip: { trigger: 'axis' },
      legend: { bottom: 0, data: ['电网功率'] },
      grid: { left: '3%', right: '4%', bottom: '22%', containLabel: true },
      xAxis: {
        type: 'category',
        boundaryGap: false,
        data: chartPoints.map(
          (point) => `${point.label} ${chartTime(point.capturedAt)}`,
        ),
        axisLabel: { interval: 0, rotate: 20 },
      },
      yAxis: { type: 'value', name: 'W' },
      series: [
        {
          name: '电网功率',
          type: 'line',
          data: chartPoints.map((point) => point.value),
          symbolSize: 8,
          lineStyle: { width: 2, color: '#0f766e' },
          itemStyle: { color: '#0f766e' },
        },
      ],
    }),
    [chartPoints],
  );

  if (steps.length === 0) return null;

  const target = steps[0].after.target || steps[0].before.target;

  return (
    <section className="space-y-4 rounded-lg border border-border bg-card p-5">
      <header className="flex flex-wrap items-center gap-2">
        <Activity className="h-4 w-4 text-muted-foreground" aria-hidden />
        <h2 className="font-display text-[18px] font-semibold">
          写操作遥测与功率曲线
        </h2>
        <Badge variant="outline" className="text-[10px]">
          {steps.length} 步
        </Badge>
        <span className="tnum ml-auto text-[11px] break-all text-muted-foreground">
          设备 {target}
        </span>
      </header>

      <div className="overflow-x-auto rounded-md border border-border/70">
        <table className="w-full min-w-[980px] border-collapse text-left text-[12px]">
          <thead>
            <tr className="border-b border-border/70 bg-muted/30 text-[11px] text-muted-foreground">
              <th className="px-3 py-2 font-medium">步骤</th>
              <th className="px-3 py-2 font-medium">开关 前→预期→后</th>
              <th className="px-3 py-2 font-medium">亮度 前→预期→后</th>
              <th className="px-3 py-2 font-medium">电网功率 前→后</th>
              <th className="px-3 py-2 font-medium">灯电流 前→后</th>
              <th className="px-3 py-2 font-medium">采集时间 前→后</th>
            </tr>
          </thead>
          <tbody>
            {steps.map((step) => (
              <tr
                key={step.seq}
                className="border-b border-border/50 last:border-0"
              >
                <td className="max-w-[260px] px-3 py-2 align-top">
                  <p className="tnum font-medium text-foreground/85">
                    seq {step.seq}
                  </p>
                  <p className="mt-1 break-words text-[11px] leading-relaxed text-muted-foreground">
                    {step.content}
                  </p>
                </td>
                <td className="tnum px-3 py-2 align-top text-foreground/80">
                  {switchText(telemetryValue(step.before.telemetry, 'switchOn'))}
                  <ArrowRight className="mx-1 inline h-3 w-3 text-muted-foreground" aria-hidden />
                  {switchText(expectedValue(step.after, 'switchOn'))}
                  <ArrowRight className="mx-1 inline h-3 w-3 text-muted-foreground" aria-hidden />
                  {switchText(telemetryValue(step.after.telemetry, 'switchOn'))}
                </td>
                <td className="tnum px-3 py-2 align-top text-foreground/80">
                  {numberText(telemetryValue(step.before.telemetry, 'bright'), '%')}
                  <ArrowRight className="mx-1 inline h-3 w-3 text-muted-foreground" aria-hidden />
                  {numberText(expectedValue(step.after, 'bright'), '%')}
                  <ArrowRight className="mx-1 inline h-3 w-3 text-muted-foreground" aria-hidden />
                  {numberText(telemetryValue(step.after.telemetry, 'bright'), '%')}
                </td>
                <td className="tnum px-3 py-2 align-top text-foreground/80">
                  {numberText(telemetryValue(step.before.telemetry, 'gridPower'), 'W')}
                  <ArrowRight className="mx-1 inline h-3 w-3 text-muted-foreground" aria-hidden />
                  {numberText(telemetryValue(step.after.telemetry, 'gridPower'), 'W')}
                </td>
                <td className="tnum px-3 py-2 align-top text-foreground/80">
                  {numberText(telemetryValue(step.before.telemetry, 'lampCur'), 'A')}
                  <ArrowRight className="mx-1 inline h-3 w-3 text-muted-foreground" aria-hidden />
                  {numberText(telemetryValue(step.after.telemetry, 'lampCur'), 'A')}
                </td>
                <td className="tnum px-3 py-2 align-top text-[11px] text-muted-foreground">
                  {snapshotTime(step.before)}
                  <ArrowRight className="mx-1 inline h-3 w-3" aria-hidden />
                  {snapshotTime(step.after)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {chartPoints.length > 0 ? (
        <div className="space-y-2">
          <p className="text-[11px] text-muted-foreground">
            按真实采集时间排序；每一步包含操作前与稳定窗口后的操作后功率。
          </p>
          <ReactECharts option={option} theme="ud" className="h-[300px] w-full" />
        </div>
      ) : null}
    </section>
  );
};

export default BatchWriteTelemetryPanel;
