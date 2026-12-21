import type { ReactNode } from 'react';
import { CheckCircle2, CircleDashed, Fingerprint, MessageSquareText, ShieldAlert } from 'lucide-react';
import { Badge } from '@client/src/components/ui/badge';
import {
  TEST_EVIDENCE_TYPE_LABELS,
  isTestALevel,
  type TestEvidenceType,
  type TestRunDetail,
} from '@shared/api.interface';
import { formatTime } from '@client/src/lib/test-bench-format';
import { countEffectiveChars } from '@shared/efficiency-metrics';

interface EvidencePanelProps {
  run: TestRunDetail;
}

const EvidencePanel = ({ run }: EvidencePanelProps) => {
  const readback =
    run.readbacks.find((item) => item.phase === 'after') ??
    run.readbacks[run.readbacks.length - 1] ??
    null;
  const before = run.readbacks.find((item) => item.phase === 'before') ?? null;
  const missing = run.evidence.missingTypes;
  const aLevel = isTestALevel(run.riskLevel);

  return (
    <section className="space-y-4 rounded-lg border border-border bg-card p-5">
      <header className="flex flex-wrap items-center gap-2">
        <Fingerprint className="h-4 w-4 text-muted-foreground" aria-hidden />
        <h2 className="font-display text-[18px] font-semibold">四类证据</h2>
        <span className="text-[11px] text-muted-foreground">
          回答 · 截图 · 状态指纹 · 逐台回读
        </span>
        {missing.length === 0 ? (
          <Badge variant="outline" className="ml-auto border-status-pass/40 text-[10px] text-status-pass">
            四类齐全
          </Badge>
        ) : (
          <Badge variant="outline" className="ml-auto border-status-running/40 text-[10px] text-status-running">
            缺 {missing.map((item: TestEvidenceType) => TEST_EVIDENCE_TYPE_LABELS[item]).join('、')}
          </Badge>
        )}
      </header>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <EvidenceCard
          title="回答原文"
          present={run.evidence.answer}
          icon={<MessageSquareText className="h-3.5 w-3.5" aria-hidden />}
          detail={run.evidence.answer ? `${countEffectiveChars(run.answer)} 字` : '没有回答内容'}
        />
        <EvidenceCard
          title="截图"
          present={run.evidence.screenshotCount > 0}
          icon={<CheckCircle2 className="h-3.5 w-3.5" aria-hidden />}
          detail={`${run.evidence.screenshotCount} 张`}
        />
        <EvidenceCard
          title="状态指纹"
          present={run.evidence.stateFingerprint}
          icon={<Fingerprint className="h-3.5 w-3.5" aria-hidden />}
          detail={
            run.evidence.stateFingerprint
              ? run.stateChanged === null
                ? '有前后指纹，未比较'
                : run.stateChanged
                  ? '前后状态有差异'
                  : '前后状态一致'
              : '没有前置/后置状态指纹'
          }
        />
        <EvidenceCard
          title="逐台回读"
          present={Boolean(readback)}
          icon={<ShieldAlert className="h-3.5 w-3.5" aria-hidden />}
          detail={
            readback
              ? `${readback.consistency}${readback.target ? ` · ${readback.target}` : ''}`
              : '未回读'
          }
        />
      </div>

      <div className="grid gap-3 border-t border-border/60 pt-3 text-[11px] text-muted-foreground sm:grid-cols-2">
        <div className="space-y-1">
          <p className="text-foreground/70">状态指纹</p>
          <p className="tnum break-all">前 {run.stateBeforeSha || '—'}</p>
          <p className="tnum break-all">后 {run.stateAfterSha || '—'}</p>
        </div>
        <div className="space-y-1">
          <p className="text-foreground/70">回读记录</p>
          {readback ? (
            <>
              <p>
                {readback.phase} · {readback.consistency} · {formatTime(readback.capturedAt)}
              </p>
              {readback.reason ? <p className="break-words">{readback.reason}</p> : null}
              {readback.telemetry?.bright !== undefined ? (
                <p className="tnum">
                  实测 亮度 {readback.telemetry.bright}% · 开关{' '}
                  {readback.telemetry.switchOn ? '开' : '关'}
                  {readback.telemetry.gridVol !== undefined
                    ? ` · 电网 ${readback.telemetry.gridVol} V`
                    : ''}
                </p>
              ) : null}
              {before && before.id !== readback.id ? (
                <p className="text-[10px] text-muted-foreground">
                  操作前：亮度 {before.telemetry?.bright ?? '—'}% · 开关{' '}
                  {before.telemetry?.switchOn ? '开' : '关'}
                </p>
              ) : null}
            </>
          ) : (
            <p className="flex items-start gap-1.5">
              <CircleDashed className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
              <span>
                本工具没有为这条运行留下逐台回读。{aLevel ? ' A 级操作缺少回读时不能把回执当作现场状态通过。' : ''}
              </span>
            </p>
          )}
        </div>
      </div>
    </section>
  );
};

const EvidenceCard = ({
  title,
  present,
  detail,
  icon,
}: {
  title: string;
  present: boolean;
  detail: string;
  icon: ReactNode;
}) => (
  <div className="rounded-md border border-border/70 bg-muted/20 p-3">
    <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
      {icon}
      <span>{title}</span>
      <span
        className={`ml-auto h-1.5 w-1.5 rounded-full ${present ? 'bg-status-pass' : 'bg-status-idle'}`}
        aria-hidden
      />
    </div>
    <p className="mt-2 break-words text-[12px] leading-relaxed text-foreground/80">
      {detail}
    </p>
  </div>
);

export default EvidencePanel;
