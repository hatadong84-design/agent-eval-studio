import { Inject, Injectable, Logger } from '@nestjs/common';
import { CapabilityService } from '@server/platform-core';
import type { TestCaseAccessMode, TestCaseModule } from '@shared/api.interface';
import type {
  TestCaseAccessModeInput,
  TestCaseModuleClassificationOneInput,
} from '@shared/plugin-types';
import {
  judgeAccessModeByRule,
  normalizeAiAccessMode,
  trimAccessModeReason,
} from './test-case-access-mode';
import {
  judgeTestCaseModuleByRule,
  normalizeAiConfidence,
  normalizeAiModule,
  trimModuleReason,
} from './test-case-module';

const ACCESS_MODE_INSTANCE = 'test_case_access_mode';
const MODULE_INSTANCE = 'test_case_module_classification_1';
const ACCESS_MODE_ACTION = 'textToJson';
const AI_TIMEOUT_MS = 8000;
const MODULE_MIN_CONFIDENCE = 0.6;

export interface AccessModeDecision {
  accessMode: TestCaseAccessMode;
  reason: string;
}

export interface ModuleDecision {
  module: TestCaseModule;
  source: 'rule' | 'ai' | 'default' | 'manual';
  reason: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

@Injectable()
export class TestCaseClassifierService {
  private readonly logger = new Logger(TestCaseClassifierService.name);

  constructor(
    @Inject(CapabilityService) private readonly capability: CapabilityService,
  ) {}

  async resolve(content: string, useAi = true): Promise<AccessModeDecision> {
    const rule = judgeAccessModeByRule(content);
    if (rule) return rule;

    if (!useAi) {
      return {
        accessMode: 'write',
        reason: '规则未命中且批量模式未走大模型，按写入归类',
      };
    }

    let output: unknown;
    try {
      output = await this.callAi(content);
    } catch (error) {
      this.logger.warn(
        `用例类型判定调用大模型失败 instance=${ACCESS_MODE_INSTANCE}`,
        error instanceof Error ? error.stack : String(error),
      );
      return { accessMode: 'write', reason: '大模型判定失败，按写入归类' };
    }

    const record: Record<string, unknown> = isRecord(output) ? output : {};
    const accessMode = normalizeAiAccessMode(record.accessMode);
    if (!accessMode) {
      this.logger.warn(
        `用例类型判定返回非法结果 output=${JSON.stringify(output).slice(0, 300)}`,
      );
      return { accessMode: 'write', reason: '大模型返回无效类型，按写入归类' };
    }
    const reason = trimAccessModeReason(record.reason);
    return {
      accessMode,
      reason: reason ? `大模型：${reason}` : '大模型：未给出理由',
    };
  }

  async resolveModule(
    content: string,
    capability = '',
    category = '',
  ): Promise<ModuleDecision> {
    const rule = judgeTestCaseModuleByRule(content);
    if (rule) {
      return { module: rule.module, source: rule.source, reason: rule.reason };
    }

    let output: unknown;
    try {
      output = await this.callAiModule(content, capability, category);
    } catch (error) {
      this.logger.warn(
        `用例模块判定调用大模型失败 instance=${MODULE_INSTANCE}`,
        error instanceof Error ? error.stack : String(error),
      );
      return {
        module: 'unclassified',
        source: 'ai',
        reason: '大模型判定失败，保留待归类',
      };
    }

    const record: Record<string, unknown> = isRecord(output) ? output : {};
    const module = normalizeAiModule(record.module);
    const confidence = normalizeAiConfidence(record.confidence);
    const reason = trimModuleReason(record.reason);
    if (!module || confidence < MODULE_MIN_CONFIDENCE) {
      return {
        module: 'unclassified',
        source: 'ai',
        reason: reason
          ? `大模型置信度 ${confidence.toFixed(2)}：${reason}`
          : '大模型未给出可靠模块，保留待归类',
      };
    }
    return {
      module,
      source: 'ai',
      reason: reason ? `大模型：${reason}` : '大模型：未给出理由',
    };
  }

  private async callAiModule(
    content: string,
    capability: string,
    category: string,
  ): Promise<unknown> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error('大模型判定超时')),
        AI_TIMEOUT_MS,
      );
    });
    try {
      const call = this.capability
        .load(MODULE_INSTANCE)
        .call(ACCESS_MODE_ACTION, {
          case_text: content,
          capability,
          category,
        } satisfies TestCaseModuleClassificationOneInput);
      return await Promise.race([call, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async callAi(content: string): Promise<unknown> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error('大模型判定超时')),
        AI_TIMEOUT_MS,
      );
    });
    try {
      const call = this.capability
        .load(ACCESS_MODE_INSTANCE)
        .call(ACCESS_MODE_ACTION, {
          case_text: content,
        } satisfies TestCaseAccessModeInput);
      return await Promise.race([call, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
