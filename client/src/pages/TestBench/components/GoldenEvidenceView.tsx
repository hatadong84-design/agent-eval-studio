import { Image } from '@client/src/components/ui/image';
import { Skeleton } from '@client/src/components/ui/skeleton';
import { useArtifactImage } from '@client/src/hooks/use-artifact-image';
import {
  GOLDEN_EVIDENCE_STATUS_LABELS,
  GOLDEN_ITEM_STATUS_LABELS,
  GOLDEN_SPLIT_LABELS,
  GOLDEN_STRATUM_LABELS,
  GOLDEN_TRUTH_VERDICT_LABELS,
  TEST_VERDICT_LABELS,
  type GoldenItemDetail,
} from '@shared/api.interface';

interface GoldenEvidenceViewProps {
  item: GoldenItemDetail;
}

const GoldenShot = ({ artifactId }: { artifactId: string }) => {
  const { url, failed, loading } = useArtifactImage(artifactId);
  if (loading) return <Skeleton className="h-36 w-full" />;
  if (failed || !url) {
    return (
      <div className="flex h-36 items-center justify-center rounded-md border border-dashed border-border bg-muted/30 px-3 text-center text-[11px] text-muted-foreground">
        截图已清理或无法读取
      </div>
    );
  }
  return (
    <button
      type="button"
      className="block overflow-hidden rounded-md border border-border text-left"
      onClick={() => window.open(url, '_blank', 'noopener,noreferrer')}
      aria-label={`查看凭据截图 ${artifactId.slice(0, 8)}`}
    >
      <Image
        src={url}
        alt="金标准凭据截图"
        sizes="(max-width: 768px) 100vw, 480px"
        className="max-h-56 w-full object-contain"
      />
      <span className="block px-2 py-1.5 text-[10px] text-muted-foreground">
        点击查看原图
      </span>
    </button>
  );
};

const GoldenEvidenceView = ({ item }: GoldenEvidenceViewProps) => (
  <div className="space-y-5">
    <section className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
        <span className="tnum rounded-full border border-border px-2 py-0.5">
          Q{item.seq}
        </span>
        <span>{GOLDEN_STRATUM_LABELS[item.stratum]}</span>
        <span>·</span>
        <span>{GOLDEN_SPLIT_LABELS[item.split]}</span>
        <span>·</span>
        <span>{GOLDEN_ITEM_STATUS_LABELS[item.status]}</span>
        <span>·</span>
        <span>{GOLDEN_EVIDENCE_STATUS_LABELS[item.evidenceStatus]}</span>
      </div>
      <h3 className="text-[16px] leading-relaxed font-semibold">
        {item.question}
      </h3>
    </section>

    <section className="space-y-2">
      <h4 className="text-[11px] font-medium tracking-wide text-muted-foreground">
        回答原文
      </h4>
      <div className="max-h-[360px] overflow-auto rounded-lg border border-border bg-muted/20 p-3">
        <pre className="font-sans text-[12px] leading-relaxed whitespace-pre-wrap break-words text-foreground">
          {item.answer || '暂无回答'}
        </pre>
      </div>
    </section>

    {item.engineRevealed ? (
      <section className="rounded-lg border border-border bg-card p-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
          <span className="text-muted-foreground">规则</span>
          <span className="font-medium">
            {TEST_VERDICT_LABELS[item.autoVerdict ?? 'not_judged']}
          </span>
          <span className="tnum text-muted-foreground">{item.autoRule || '—'}</span>
          <span className="text-muted-foreground">·</span>
          <span className="text-muted-foreground">AI 快照</span>
          <span className="font-medium">
            {item.aiVerdictSnapshot
              ? TEST_VERDICT_LABELS[item.aiVerdictSnapshot]
              : '未复核'}
          </span>
        </div>
        {item.autoReason ? (
          <p className="mt-2 border-t border-border pt-2 text-[11px] leading-relaxed text-muted-foreground">
            {item.autoReason}
          </p>
        ) : null}
      </section>
    ) : (
      <div className="rounded-lg border border-dashed border-border bg-muted/30 px-3 py-2 text-[11px] leading-relaxed text-muted-foreground">
        当前为盲标阶段。提交本人标签后，这里会揭示规则与 AI 结论；先独立判断，避免被引擎锚定。
      </div>
    )}

    {item.truthVerdict ? (
      <section className="rounded-lg border border-status-pass/30 bg-status-pass/5 p-3">
        <p className="text-[11px] text-muted-foreground">已定标唯一真值</p>
        <p className="mt-1 text-[14px] font-semibold text-status-pass">
          {GOLDEN_TRUTH_VERDICT_LABELS[item.truthVerdict]}
        </p>
        {item.truthReason ? (
          <p className="mt-1 text-[12px] leading-relaxed">{item.truthReason}</p>
        ) : null}
      </section>
    ) : null}

    <section className="space-y-2">
      <h4 className="text-[11px] font-medium tracking-wide text-muted-foreground">
        截图画廊（{item.artifactIds.length}）
      </h4>
      {item.artifactIds.length > 0 ? (
        <div className="grid gap-3 sm:grid-cols-2">
          {item.artifactIds.map((artifactId) => (
            <GoldenShot key={artifactId} artifactId={artifactId} />
          ))}
        </div>
      ) : (
        <div className="rounded-lg border border-dashed border-border px-3 py-6 text-center text-[12px] text-muted-foreground">
          这条样本没有可读截图；只要用例不要求取证，可依据提问与完整回答标注。
        </div>
      )}
      {item.shotCount > item.artifactIds.length ? (
        <p className="text-[11px] text-muted-foreground">
          执行器记录 {item.shotCount} 张截图，当前可读取 {item.artifactIds.length} 张。
        </p>
      ) : null}
    </section>
  </div>
);

export default GoldenEvidenceView;
