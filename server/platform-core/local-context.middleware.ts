import { AsyncLocalStorage } from 'node:async_hooks';
import { Injectable, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

export interface LocalUserContext {
  userId: string;
  tenantId: string;
  username: string;
  roles: string[];
  env: string;
  appId?: string;
  bucket?: string;
  internalToken?: string;
}

export const DEFAULT_LOCAL_CONTEXT: LocalUserContext = {
  userId: 'local-admin',
  tenantId: 'local-workspace',
  username: 'Admin',
  roles: ['test_operator', 'admin'],
  env: 'local',
};

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      localContext?: LocalUserContext;
      userContext: LocalUserContext;
    }
  }
}

@Injectable()
export class RequestContextService {
  private readonly storage = new AsyncLocalStorage<Record<string, unknown>>();

  run<T>(initial: Record<string, unknown>, fn: () => T): T {
    return this.storage.run({ ...initial }, fn);
  }

  get<T = unknown>(key: string): T | undefined {
    return this.storage.getStore()?.[key] as T | undefined;
  }

  setContext(patch: Record<string, unknown>): void {
    const store = this.storage.getStore();
    if (!store) return;
    Object.assign(store, patch);
  }
}

@Injectable()
export class LocalContextMiddleware implements NestMiddleware {
  constructor(private readonly requestContext: RequestContextService) {}

  use(req: Request, _res: Response, next: NextFunction): void {
    const context: LocalUserContext = { ...DEFAULT_LOCAL_CONTEXT };
    req.localContext = context;
    req.userContext = context;
    this.requestContext.run({ ...context }, () => next());
  }
}
