import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { RequestContextService } from '@server/platform-core';
import type { Request } from 'express';

const MAX_CLOCK_SKEW_SECONDS = 300;

function sortForSignature(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item: unknown) => sortForSignature(item));
  }
  if (value !== null && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      sorted[key] = sortForSignature(source[key]);
    }
    return sorted;
  }
  return value;
}

export function canonicalJson(body: unknown): string {
  if (body === undefined || body === null) {
    return '';
  }
  return JSON.stringify(sortForSignature(body));
}

export function signWorkerRequest(
  secret: string,
  timestamp: string,
  method: string,
  pathWithQuery: string,
  body: unknown,
): string {
  const payload = `${timestamp}.${method.toUpperCase()}.${pathWithQuery}.${canonicalJson(body)}`;
  return createHmac('sha256', secret).update(payload, 'utf8').digest('hex');
}

function safeEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left, 'utf8');
  const rightBuffer = Buffer.from(right, 'utf8');
  if (leftBuffer.length !== rightBuffer.length) {
    return false;
  }
  return timingSafeEqual(leftBuffer, rightBuffer);
}

@Injectable()
export class TestBenchWorkerGuard implements CanActivate {
  private readonly logger = new Logger('TestBenchWorkerGuard');

  constructor(private readonly requestContext: RequestContextService) {}

  canActivate(context: ExecutionContext): boolean {
    const token = process.env.TEST_WORKER_TOKEN ?? '';
    const secret = process.env.TEST_WORKER_SIGNING_SECRET ?? '';
    if (!token || !secret) {
      throw new ServiceUnavailableException(
        'Worker 鉴权未配置：缺少 TEST_WORKER_TOKEN / TEST_WORKER_SIGNING_SECRET',
      );
    }

    const request = context.switchToHttp().getRequest<Request>();
    const authorization = request.header('authorization') ?? '';
    const bearerToken = authorization.startsWith('Bearer ')
      ? authorization.slice('Bearer '.length).trim()
      : '';
    const suppliedToken =
      request.header('x-worker-token')?.trim() || bearerToken;
    if (!safeEqual(suppliedToken, token)) {
      throw new UnauthorizedException('Worker token 无效');
    }

    const rawBody = request.body;
    const body =
      rawBody !== null && typeof rawBody === 'object' && !Array.isArray(rawBody)
        ? { ...(rawBody as Record<string, unknown>) }
        : {};
    const bodyTimestamp =
      typeof body.workerTimestamp === 'string' ? body.workerTimestamp : '';
    const bodySignature =
      typeof body.workerSignature === 'string' ? body.workerSignature : '';
    delete body.workerTimestamp;
    delete body.workerSignature;
    const timestamp = request.header('x-worker-timestamp') || bodyTimestamp;
    const signature = request.header('x-worker-signature') || bodySignature;
    const timestampSeconds = Number(timestamp);
    if (
      !timestamp ||
      !Number.isFinite(timestampSeconds) ||
      Math.abs(Date.now() / 1000 - timestampSeconds) > MAX_CLOCK_SKEW_SECONDS
    ) {
      throw new UnauthorizedException('Worker 时间窗无效');
    }

    const pathWithQuery = request.originalUrl || request.url;
    const expected = signWorkerRequest(
      secret,
      timestamp,
      request.method,
      pathWithQuery,
      body,
    );
    if (!safeEqual(signature, expected)) {
      this.logger.warn(
        `Worker 签名不匹配：${request.method} ${pathWithQuery}`,
      );
      throw new UnauthorizedException('Worker 签名无效');
    }
    this.requestContext.setContext({
      appId: process.env.APP_ID ?? this.requestContext.get('appId'),
      bucket:
        process.env.STORAGE_BUCKET ??
        this.requestContext.get('bucket'),
    });
    return true;
  }
}
