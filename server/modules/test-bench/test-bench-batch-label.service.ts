import { Inject, Injectable } from '@nestjs/common';
import {
  DRIZZLE_DATABASE,
  type PostgresJsDatabase,
} from '@server/platform-core';
import { asc, inArray } from 'drizzle-orm';
import { testBatch, testCaseGroup } from '../../database/schema';

const shortBatchId = (id: string): string => id.slice(0, 8);

@Injectable()
export class TestBenchBatchLabelService {
  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
  ) {}

  async labelsFor(batchIds: string[]): Promise<Map<string, string>> {
    const ids = Array.from(
      new Set(batchIds.filter((id: string): boolean => Boolean(id))),
    );
    const labels = new Map<string, string>();
    if (ids.length === 0) return labels;

    const batches = await this.db
      .select({ id: testBatch.id, groupId: testBatch.groupId })
      .from(testBatch)
      .where(inArray(testBatch.id, ids));
    const groupIds = Array.from(
      new Set(
        batches
          .map((batch) => batch.groupId)
          .filter((groupId): groupId is string => Boolean(groupId)),
      ),
    );
    if (groupIds.length === 0) {
      batches.forEach((batch) => {
        labels.set(batch.id, `未分组批次 · ${shortBatchId(batch.id)}`);
      });
      return labels;
    }

    const [groups, groupedBatches] = await Promise.all([
      this.db
        .select({ id: testCaseGroup.id, name: testCaseGroup.name })
        .from(testCaseGroup)
        .where(inArray(testCaseGroup.id, groupIds)),
      this.db
        .select({ id: testBatch.id, groupId: testBatch.groupId })
        .from(testBatch)
        .where(inArray(testBatch.groupId, groupIds))
        .orderBy(asc(testBatch.createdAt), asc(testBatch.id)),
    ]);
    const names = new Map(groups.map((group) => [group.id, group.name]));
    const ordinalByBatch = new Map<string, number>();
    const counts = new Map<string, number>();
    for (const batch of groupedBatches) {
      if (!batch.groupId) continue;
      const ordinal = (counts.get(batch.groupId) ?? 0) + 1;
      counts.set(batch.groupId, ordinal);
      ordinalByBatch.set(batch.id, ordinal);
    }

    for (const batch of batches) {
      const name = batch.groupId ? names.get(batch.groupId) : undefined;
      const ordinal = ordinalByBatch.get(batch.id) ?? 0;
      if (!name || ordinal === 0) {
        labels.set(batch.id, `未分组批次 · ${shortBatchId(batch.id)}`);
        continue;
      }
      labels.set(batch.id, ordinal > 1 ? `${name}-${ordinal}` : name);
    }
    return labels;
  }
}
