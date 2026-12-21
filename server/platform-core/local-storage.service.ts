import { mkdirSync } from 'node:fs';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';

export interface StoredFileUploadResult {
  filePath: string;
  publicUrl: string;
  sizeBytes: number;
}

export interface StoredFileDownloadResult {
  content: {
    arrayBuffer: () => Promise<ArrayBuffer>;
  };
  metadata: {
    metadata: {
      mimeType: string;
    };
  };
}

function guessMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  if (ext === '.svg') return 'image/svg+xml';
  if (ext === '.pdf') return 'application/pdf';
  if (ext === '.json') return 'application/json';
  return 'image/png';
}

function sanitizeSegment(input: string): string {
  return input
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .split('/')
    .filter((seg) => seg.length > 0 && seg !== '.' && seg !== '..')
    .join('/');
}

@Injectable()
export class LocalStorageService implements OnModuleInit {
  private readonly logger = new Logger(LocalStorageService.name);
  readonly rootDir: string;

  constructor() {
    const raw = process.env.LOCAL_STORAGE_DIR?.trim() || './storage/uploads';
    this.rootDir = path.resolve(process.cwd(), raw);
  }

  onModuleInit(): void {
    mkdirSync(this.rootDir, { recursive: true });
    this.logger.log(`Local storage ready at ${this.rootDir} (mounted at /uploads)`);
  }

  resolveAbsolutePath(relativePath: string): string {
    const clean = sanitizeSegment(relativePath);
    const full = path.resolve(this.rootDir, clean);
    if (!full.startsWith(this.rootDir)) {
      throw new Error(`Invalid storage path traversal attempt: ${relativePath}`);
    }
    return full;
  }

  publicUrl(relativePath: string): string {
    const clean = sanitizeSegment(relativePath);
    return `/uploads/${clean}`;
  }

  async saveBuffer(
    relativePath: string,
    buffer: Buffer,
  ): Promise<StoredFileUploadResult> {
    const clean = sanitizeSegment(relativePath);
    const full = this.resolveAbsolutePath(clean);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, buffer);
    return {
      filePath: clean,
      publicUrl: this.publicUrl(clean),
      sizeBytes: buffer.byteLength,
    };
  }

  async readBuffer(relativePath: string): Promise<Buffer> {
    const full = this.resolveAbsolutePath(relativePath);
    return fs.readFile(full);
  }

  /**
   * 将本地存储的图片读取为 Base64 Data URI，供离线单文件 HTML 报告直接内联。
   */
  async readAsBase64DataUri(
    relativePath: string,
    mimeType?: string,
  ): Promise<string> {
    const buffer = await this.readBuffer(relativePath);
    const resolvedMime = mimeType || guessMimeType(relativePath);
    return `data:${resolvedMime};base64,${buffer.toString('base64')}`;
  }

  // ---- 兼容原 FileService 调用签名 ----

  async getDefaultBucket(): Promise<string> {
    return 'local';
  }

  from(bucket: string) {
    const prefix = sanitizeSegment(bucket || 'local');
    return {
      upload: async (
        buffer: Buffer,
        options: { fileName: string; contentType?: string },
      ): Promise<StoredFileUploadResult> => {
        const rel = `${prefix}/${sanitizeSegment(options.fileName)}`;
        return this.saveBuffer(rel, buffer);
      },
      download: async (filePath: string): Promise<StoredFileDownloadResult> => {
        const clean = sanitizeSegment(filePath);
        const rel = clean.startsWith(`${prefix}/`) ? clean : `${prefix}/${clean}`;
        return this.download(rel);
      },
    };
  }

  async download(filePath: string): Promise<StoredFileDownloadResult> {
    const buffer = await this.readBuffer(filePath);
    const arrayBuffer = buffer.buffer.slice(
      buffer.byteOffset,
      buffer.byteOffset + buffer.byteLength,
    ) as ArrayBuffer;
    return {
      content: {
        arrayBuffer: async () => arrayBuffer,
      },
      metadata: {
        metadata: {
          mimeType: guessMimeType(filePath),
        },
      },
    };
  }
}

/** 兼容既有业务服务的类引用别名 */
export { LocalStorageService as FileService };
