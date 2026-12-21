import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  DRIZZLE_DATABASE,
  type PostgresJsDatabase,
} from '@server/platform-core';
import { and, asc, eq, inArray } from 'drizzle-orm';
import {
  testCase,
  testCaseGroup,
} from '../../database/schema';
import {
  isTestALevel,
  type AssignTestCaseGroupResponse,
  type DeleteTestCaseGroupResponse,
  type TestCaseGroup,
  type TestCaseGroupListResponse,
} from '@shared/api.interface';

const isUniqueViolation = (error: unknown): boolean => {
  let current: unknown = error;
  for (let depth = 0; current && depth < 5; depth += 1) {
    const record = current as { code?: string; cause?: unknown };
    if (record.code === '23505') return true;
    current = record.cause;
  }
  return false;
};

@Injectable()
export class TestBenchCaseGroupService {
  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
  ) {}

  async listGroups(): Promise<TestCaseGroupListResponse> {
    const [groups, cases] = await Promise.all([
      this.db
        .select()
        .from(testCaseGroup)
        .orderBy(asc(testCaseGroup.createdAt), asc(testCaseGroup.name)),
      this.db
        .select({
          groupId: testCase.groupId,
          riskLevel: testCase.riskLevel,
        })
        .from(testCase)
        .where(eq(testCase.active, true)),
    ]);
    const stats = new Map<
      string,
      { caseCount: number; aLevelCount: number }
    >();
    let ungroupedCount = 0;
    for (const item of cases) {
      if (!item.groupId) {
        ungroupedCount += 1;
        continue;
      }
      const current = stats.get(item.groupId) ?? {
        caseCount: 0,
        aLevelCount: 0,
      };
      current.caseCount += 1;
      if (isTestALevel(item.riskLevel)) current.aLevelCount += 1;
      stats.set(item.groupId, current);
    }
    return {
      items: groups.map((group) => ({
        id: group.id,
        name: group.name,
        caseCount: stats.get(group.id)?.caseCount ?? 0,
        aLevelCount: stats.get(group.id)?.aLevelCount ?? 0,
        createdAt: group.createdAt.toISOString(),
      })),
      ungroupedCount,
    };
  }

  async getGroup(id: string): Promise<TestCaseGroup> {
    const [group] = await this.db
      .select()
      .from(testCaseGroup)
      .where(eq(testCaseGroup.id, id))
      .limit(1);
    if (!group) throw new NotFoundException('用例批次不存在');
    const cases = await this.db
      .select({ riskLevel: testCase.riskLevel })
      .from(testCase)
      .where(and(eq(testCase.active, true), eq(testCase.groupId, id)));
    return {
      id: group.id,
      name: group.name,
      caseCount: cases.length,
      aLevelCount: cases.filter((item) => isTestALevel(item.riskLevel)).length,
      createdAt: group.createdAt.toISOString(),
    };
  }

  async createGroup(name: string, userId: string): Promise<TestCaseGroup> {
    const normalized = this.normalizeName(name);
    try {
      const [row] = await this.db
        .insert(testCaseGroup)
        .values({
          name: normalized,
          createdBy: userId,
          updatedBy: userId,
        })
        .returning();
      return {
        id: row.id,
        name: row.name,
        caseCount: 0,
        aLevelCount: 0,
        createdAt: row.createdAt.toISOString(),
      };
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException('用例批次名称已存在');
      }
      throw error;
    }
  }

  async renameGroup(
    id: string,
    name: string,
    userId: string,
  ): Promise<TestCaseGroup> {
    const normalized = this.normalizeName(name);
    try {
      const [row] = await this.db
        .update(testCaseGroup)
        .set({
          name: normalized,
          updatedAt: new Date(),
          updatedBy: userId,
        })
        .where(eq(testCaseGroup.id, id))
        .returning({ id: testCaseGroup.id });
      if (!row) throw new NotFoundException('用例批次不存在');
      return this.getGroup(id);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException('用例批次名称已存在');
      }
      throw error;
    }
  }

  async deleteGroup(id: string): Promise<DeleteTestCaseGroupResponse> {
    return this.db.transaction(async (tx) => {
      const detached = await tx
        .update(testCase)
        .set({
          groupId: null,
          updatedAt: new Date(),
        })
        .where(eq(testCase.groupId, id))
        .returning({ seq: testCase.seq });
      const [deleted] = await tx
        .delete(testCaseGroup)
        .where(eq(testCaseGroup.id, id))
        .returning({ id: testCaseGroup.id });
      if (!deleted) throw new NotFoundException('用例批次不存在');
      return {
        deleted: true,
        detachedCases: detached.length,
      };
    });
  }

  async assignCases(
    groupId: string | null,
    seqs: number[],
    userId: string,
  ): Promise<AssignTestCaseGroupResponse> {
    if (groupId) await this.assertExists(groupId);
    const normalized = Array.from(
      new Set(seqs.filter((seq) => Number.isInteger(seq) && seq > 0)),
    );
    if (normalized.length === 0) {
      throw new BadRequestException('请选择至少一条用例');
    }
    if (normalized.length > 500) {
      throw new BadRequestException('一次最多设置 500 条用例');
    }
    const rows = await this.db
      .update(testCase)
      .set({
        groupId,
        updatedAt: new Date(),
        updatedBy: userId,
      })
      .where(inArray(testCase.seq, normalized))
      .returning({ seq: testCase.seq });
    return { updated: rows.length };
  }

  async assertExists(id: string): Promise<void> {
    const [row] = await this.db
      .select({ id: testCaseGroup.id })
      .from(testCaseGroup)
      .where(eq(testCaseGroup.id, id))
      .limit(1);
    if (!row) throw new NotFoundException('用例批次不存在');
  }

  async getNames(ids: string[]): Promise<Map<string, string>> {
    const unique = Array.from(new Set(ids.filter(Boolean)));
    if (unique.length === 0) return new Map();
    const rows = await this.db
      .select({ id: testCaseGroup.id, name: testCaseGroup.name })
      .from(testCaseGroup)
      .where(inArray(testCaseGroup.id, unique));
    return new Map(rows.map((row) => [row.id, row.name]));
  }

  private normalizeName(value: string): string {
    const name = value.trim().replace(/\s+/g, ' ');
    if (!name) throw new BadRequestException('用例批次名称不能为空');
    if (name.length > 64) {
      throw new BadRequestException('用例批次名称不能超过 64 个字符');
    }
    return name;
  }
}
