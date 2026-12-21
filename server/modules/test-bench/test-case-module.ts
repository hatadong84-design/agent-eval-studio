import type { TestCaseModule } from '@shared/api.interface';
import {
  TEST_CASE_MODULES,
  TEST_CASE_MODULE_LABELS,
} from '@shared/api.interface';

export interface TestCaseModuleRuleResult {
  module: TestCaseModule;
  source: 'rule' | 'default';
  reason: string;
}

interface ModuleRule {
  module: Exclude<TestCaseModule, 'unclassified'>;
  pattern: RegExp;
}

const MODULE_RULES: ModuleRule[] = [
  {
    module: 'multimodal',
    pattern: /发送图片|发送文件|图片|照片|电表读数|总结这个文件/u,
  },
  {
    module: 'knowledge',
    pattern: /新闻|标准|规范|照度|区别|主流|方案是哪种|行业/u,
  },
  {
    module: 'environment',
    pattern: /天气|下雨|气温|日出|日落/u,
  },
  {
    module: 'overview',
    pattern:
      /在线率|运行率|总数|在线数|运行数|账号|权限|能看到哪些|数据范围|告警/u,
  },
  {
    module: 'lighting',
    pattern:
      /打开|关掉|关闭|开一下|关一下|调到|调高|调低|调小|调大|充电|校时|刷新|采集|转向|转到|地图上选中|按顺序|先[^，。]{0,20}再|执行控制|切换模式/u,
  },
  {
    module: 'energy',
    pattern: /能耗|用电|电量|耗电|度电|节能|电费|用电量|占比/u,
  },
  {
    module: 'device',
    pattern:
      /设备|节点|终端|巡检|挂在哪个区域|编号|尾号|序列号|功率|状态|查找|找一下|漏电|线路|电网|所在位置/u,
  },
];

const MAX_REASON_CHARS = 200;

export const judgeTestCaseModuleByRule = (
  content: string,
): TestCaseModuleRuleResult | null => {
  const text = content.trim();
  if (!text) return null;
  for (const rule of MODULE_RULES) {
    const hit = rule.pattern.exec(text);
    if (hit) {
      return {
        module: rule.module,
        source: 'rule',
        reason: `规则：命中「${hit[0]}」`,
      };
    }
  }
  return null;
};

export const inferModuleForSync = (
  content: string,
): TestCaseModuleRuleResult => {
  const rule = judgeTestCaseModuleByRule(content);
  if (rule) return rule;
  return {
    module: 'unclassified',
    source: 'default',
    reason: '同步：规则未命中，保留待归类',
  };
};

export const normalizeAiModule = (value: unknown): TestCaseModule | null => {
  const text = String(value ?? '').trim();
  if (!text) return null;
  if ((TEST_CASE_MODULES as readonly string[]).includes(text)) {
    return text as TestCaseModule;
  }
  const entry = Object.entries(TEST_CASE_MODULE_LABELS).find(
    ([, label]) => label === text,
  );
  return entry ? (entry[0] as TestCaseModule) : null;
};

export const normalizeAiConfidence = (value: unknown): number => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 0;
  return Math.min(1, Math.max(0, parsed));
};

export const trimModuleReason = (value: unknown): string => {
  const text = String(value ?? '').trim();
  return text.length > MAX_REASON_CHARS
    ? `${text.slice(0, MAX_REASON_CHARS)}…`
    : text;
};
