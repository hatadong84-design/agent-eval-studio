import { Logger } from '@nestjs/common';
import type { TestBenchArtifactService } from './test-bench-artifact.service';
import type { ReportScreenshotView } from './test-bench-report-template';

const MAX_IMAGE_BYTES = 500 * 1024;
const MAX_TOTAL_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_SOURCE_IMAGE_BYTES = 3 * 1024 * 1024;
const MAX_IMAGES_PER_ROW = 2;
const MAX_WIDTH = 960;

export interface ReportArtifactMeta {
  id: string;
  label: string;
  sizeBytes: number;
}

export interface ReportImageRow {
  runId: string;
  seq: number;
  verdict: string;
  artifacts: ReportArtifactMeta[];
}

export interface ReportImageResult {
  screenshotsByRun: Map<string, ReportScreenshotView[]>;
  notice: string;
}

interface CompressedImage {
  buffer: Buffer;
  contentType: string;
}

const verdictRank = (verdict: string): number => {
  if (verdict === 'fail') return 0;
  if (verdict === 'review') return 1;
  if (verdict === 'unsupported') return 2;
  return 99;
};

const compressImage = async (buffer: Buffer): Promise<CompressedImage | null> => {
  const webp = await import('sharp');
  const sharp = webp.default;
  const resized = sharp(buffer).rotate().resize({
    width: MAX_WIDTH,
    withoutEnlargement: true,
  });
  const webpBuffer = await resized.webp({ quality: 72 }).toBuffer();
  if (webpBuffer.byteLength <= MAX_IMAGE_BYTES) {
    return { buffer: webpBuffer, contentType: 'image/webp' };
  }
  const jpegBuffer = await sharp(buffer).rotate().resize({
    width: MAX_WIDTH,
    withoutEnlargement: true,
  }).jpeg({ quality: 65 }).toBuffer();
  if (jpegBuffer.byteLength <= MAX_IMAGE_BYTES) {
    return { buffer: jpegBuffer, contentType: 'image/jpeg' };
  }
  return null;
};

export const collectInlineScreenshots = async (
  rows: ReportImageRow[],
  artifacts: TestBenchArtifactService,
  logger: Logger,
): Promise<ReportImageResult> => {
  const screenshotsByRun = new Map<string, ReportScreenshotView[]>();
  const abnormal = rows
    .filter(
      (row) =>
        verdictRank(row.verdict) < 99 && row.artifacts.length > 0,
    )
    .sort((left, right) => {
      const rank = verdictRank(left.verdict) - verdictRank(right.verdict);
      return rank !== 0 ? rank : left.seq - right.seq;
    });
  // 若本批次无异常行但有实拍截图，兜底内联前 2 条代表性截图，确保离线报告完整留痕
  const selected =
    abnormal.length > 0
      ? abnormal
      : rows
          .filter((row) => row.artifacts.length > 0)
          .sort((left, right) => left.seq - right.seq)
          .slice(0, 2);
  let totalBytes = 0;
  let skipped = 0;

  for (const row of selected) {
    const screenshots: ReportScreenshotView[] = [];
    const candidates = row.artifacts
      .filter((artifact) => artifact.sizeBytes <= MAX_SOURCE_IMAGE_BYTES)
      .sort((left, right) => left.label.localeCompare(right.label))
      .slice(0, MAX_IMAGES_PER_ROW);
    if (candidates.length < Math.min(row.artifacts.length, MAX_IMAGES_PER_ROW)) {
      skipped += 1;
    }
    for (const artifact of candidates) {
      try {
        const file = await artifacts.readFile(artifact.id);
        const compressed = await compressImage(file.buffer);
        if (!compressed || compressed.buffer.byteLength > MAX_IMAGE_BYTES) {
          skipped += 1;
          continue;
        }
        if (totalBytes + compressed.buffer.byteLength > MAX_TOTAL_IMAGE_BYTES) {
          skipped += 1;
          continue;
        }
        totalBytes += compressed.buffer.byteLength;
        screenshots.push({
          label: artifact.label,
          dataUrl: `data:${compressed.contentType};base64,${compressed.buffer.toString('base64')}`,
        });
      } catch (error) {
        skipped += 1;
        logger.warn(
          `报告截图内嵌失败 artifact=${artifact.id}`,
          error instanceof Error ? error.message : String(error),
        );
      }
    }
    if (screenshots.length > 0) {
      screenshotsByRun.set(row.runId, screenshots);
    }
  }

  const notice = skipped > 0
    ? `部分截图因体积限制或读取失败未内嵌（${skipped} 张）；异常用例最多内嵌前 2 张，单图上限 500 KB，整份报告图片预算 4 MB。`
    : '';
  return { screenshotsByRun, notice };
};
