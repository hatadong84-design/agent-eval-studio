import { ZoomIn } from 'lucide-react';
import { Image } from '@client/src/components/ui/image';
import { Skeleton } from '@client/src/components/ui/skeleton';
import { useArtifactImage } from '@client/src/hooks/use-artifact-image';
import type { TestArtifact } from '@shared/api.interface';

interface ShotCardProps {
  artifact: TestArtifact;
}

const ShotCard = ({ artifact }: ShotCardProps) => {
  const archived = Boolean(artifact.archivedAt);
  const { url, failed, loading } = useArtifactImage(
    archived ? null : artifact.id,
  );

  const openInNewTab = (): void => {
    if (!url) {
      return;
    }
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  return (
    <li className="space-y-2 rounded-md border border-border bg-card p-3">
      <div className="flex items-center gap-2">
        <span className="truncate text-[12px] font-medium" title={artifact.label}>
          {artifact.label}
        </span>
        <span className="tnum ml-auto shrink-0 text-[11px] text-muted-foreground">
          {artifact.sizeBytes} bytes
        </span>
      </div>

      {archived ? (
        <div className="flex h-32 items-center justify-center rounded-md border border-dashed border-border bg-muted/40 px-3 text-center text-[11px] leading-relaxed text-muted-foreground">
          大体积截图已按冷数据策略归档，原图不再加载
        </div>
      ) : null}

      {!archived && failed ? (
        <div className="flex h-32 items-center justify-center rounded-md border border-dashed border-border bg-muted/40 px-3 text-center text-[11px] text-muted-foreground">
          截图读取失败
        </div>
      ) : null}

      {!archived && !failed && url ? (
        <button
          type="button"
          onClick={openInNewTab}
          aria-label={`在新窗口查看截图 ${artifact.label}`}
          className="group relative block w-full overflow-hidden rounded-md border border-border"
        >
          <Image
            src={url}
            alt={artifact.label}
            sizes="(max-width: 640px) 100vw, 480px"
            className="max-h-52 w-full object-contain"
          />
          <span className="absolute right-2 bottom-2 inline-flex items-center gap-1 rounded bg-background/90 px-1.5 py-1 text-[11px] text-foreground/80 opacity-0 transition-opacity group-hover:opacity-100">
            <ZoomIn className="h-3 w-3" aria-hidden />
            查看大图
          </span>
        </button>
      ) : null}

      {!archived && !failed && !url ? (
        loading ? <Skeleton className="h-40 w-full" /> : null
      ) : null}

      <p className="tnum break-all text-[11px] text-muted-foreground">
        sha256 {artifact.sha256.slice(0, 16)}… · {artifact.storage}
      </p>
    </li>
  );
};

interface ShotGridProps {
  artifacts: TestArtifact[];
}

const ShotGrid = ({ artifacts }: ShotGridProps) => {
  const shots = artifacts.filter((item) => item.kind === 'screenshot');

  if (shots.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-border bg-card px-5 py-8 text-center">
        <p className="text-[13px] text-muted-foreground">这条运行没有截图产物</p>
        <p className="mt-1 text-[12px] text-muted-foreground/80">
          服务端未落库截图时不会伪造图片，可在运行 JSON 里核对产物清单。
        </p>
      </div>
    );
  }

  return (
    <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {shots.map((artifact) => (
        <ShotCard key={artifact.id} artifact={artifact} />
      ))}
    </ul>
  );
};

export default ShotGrid;
