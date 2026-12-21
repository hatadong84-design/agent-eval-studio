import { Inject, Injectable } from '@nestjs/common';
import {
  DRIZZLE_DATABASE,
  type PostgresJsDatabase,
} from '@server/platform-core';
import { eq, sql } from 'drizzle-orm';
import { testSiteLock } from '../../database/schema';
import { TEST_SITE_KEY } from './test-bench-paths';

const LOCK_TTL_MS = 120_000;

@Injectable()
export class TestSiteLockService {
  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
  ) {}

  async acquire(batchId: string, ownerBootId: string): Promise<boolean> {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + LOCK_TTL_MS);
    const [row] = await this.db
      .insert(testSiteLock)
      .values({
        siteKey: TEST_SITE_KEY,
        batchId,
        ownerBootId,
        acquiredAt: now,
        heartbeatAt: now,
        expiresAt,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: testSiteLock.siteKey,
        set: {
          batchId,
          ownerBootId,
          acquiredAt: now,
          heartbeatAt: now,
          expiresAt,
          updatedAt: now,
        },
        where: sql`${testSiteLock.expiresAt} < now() OR ${testSiteLock.batchId} = ${batchId}`,
      })
      .returning({ batchId: testSiteLock.batchId });
    return row?.batchId === batchId;
  }

  async renew(batchId: string): Promise<boolean> {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + LOCK_TTL_MS);
    const rows = await this.db
      .update(testSiteLock)
      .set({ heartbeatAt: now, expiresAt, updatedAt: now })
      .where(eq(testSiteLock.batchId, batchId))
      .returning({ batchId: testSiteLock.batchId });
    return rows.length > 0;
  }

  async release(batchId: string): Promise<void> {
    await this.db
      .delete(testSiteLock)
      .where(eq(testSiteLock.batchId, batchId));
  }

  async getHolder(): Promise<{ batchId: string | null; expiresAt: Date } | null> {
    const [row] = await this.db
      .select({
        batchId: testSiteLock.batchId,
        expiresAt: testSiteLock.expiresAt,
      })
      .from(testSiteLock)
      .where(eq(testSiteLock.siteKey, TEST_SITE_KEY))
      .limit(1);
    return row ?? null;
  }
}
