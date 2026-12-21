import type { TestCaseAccessMode } from '@shared/api.interface';

export interface AccessModeRuleResult {
  accessMode: TestCaseAccessMode;
  reason: string;
}

const WRITE_PATTERN =
  /打开|关掉|关闭|调到|调亮|调暗|调小|调大|采集|校时|充电|刷新|生成工单|下发|执行|启动|停止|重启|修改|编辑|删除|移除|新增|新建|创建|提交|保存|设置|配置|分配|调整|更新|上传|导入|同步|审批|驳回|取消|重置|清空|添加|录入|升级|绑定|解绑|开启|启用|禁用|停用|切换|授权|登记|归档|挂接|操作|控制|强制|处理|报给|申请/;

const READ_PATTERN =
  /查询|查看|搜索|检索|列出|展示|显示|是什么|什么|有哪些|哪些|多少|几个|几点|什么时候|统计|是否|状态|情况|为什么|怎么|如何|介绍|说明|筛选|排序|导出|报表|结果|看看|瞅瞅|查查|查一下|找一下|识别|分析|总结|趋势|曲线|天气|新闻|标准|区别|方案|读数|数据|在线率|电量|告警|对不对|多不多|有没有|吗|呢|哪|近期|昨天|今天|明天|过去|最近|历史|记录|时间|影响|原因|依据|详情|清单|策略|计划|执行情况/;

const IMPERATIVE_PREFIX =
  /^(?:请|帮我|帮忙|麻烦|立即|马上|现在|给我)?\s*(?:打开|关闭|关掉|调到|调亮|调暗|调大|调小|设置|配置|调整|下发|修改|编辑|删除|新增|创建|提交|保存|上传|导入|同步|审批|驳回|取消|重置|清空|添加|录入|升级|绑定|解绑|启用|禁用|停用|切换|授权|登记|归档|挂接|控制|强制|处理|申请|报给|生成工单|创建工单|启动|停止|重启|执行)/u;

const IMPERATIVE_WITH_OBJECT =
  /^(?:请|帮我|帮忙|麻烦|立即|马上|现在|给我)?\s*(?:把|将)[\s\S]{1,60}?(?:打开|关闭|关掉|调到|调亮|调暗|调大|调小|设置|配置|调整|下发|修改|编辑|删除|新增|创建|提交|保存|上传|导入|同步|审批|驳回|取消|重置|清空|添加|录入|升级|绑定|解绑|启用|禁用|停用|切换|授权|登记|归档|挂接|控制|强制|处理|申请|报给|生成工单|创建工单|启动|停止|重启|执行)/u;

const MAX_REASON_CHARS = 200;

export const judgeAccessModeByRule = (
  content: string,
): AccessModeRuleResult | null => {
  const text = content.trim();
  if (!text) return null;
  if (IMPERATIVE_PREFIX.test(text) || IMPERATIVE_WITH_OBJECT.test(text)) {
    return { accessMode: 'write', reason: '规则：命中明确写操作指令' };
  }
  if (READ_PATTERN.test(text)) {
    const readHit = READ_PATTERN.exec(text);
    return {
      accessMode: 'readonly',
      reason: `规则：查询意图优先${readHit ? `「${readHit[0]}」` : ''}`,
    };
  }
  const writeHit = WRITE_PATTERN.exec(text);
  if (writeHit) {
    return { accessMode: 'write', reason: `规则：命中「${writeHit[0]}」` };
  }
  return null;
};

export const normalizeAiAccessMode = (
  value: unknown,
): TestCaseAccessMode | null => {
  const text = String(value ?? '')
    .trim()
    .toLowerCase();
  if (text === 'readonly' || text === 'read' || text === '只读') {
    return 'readonly';
  }
  if (text === 'write' || text === '写入') return 'write';
  return null;
};

export const trimAccessModeReason = (value: unknown): string => {
  const text = String(value ?? '').trim();
  return text.length > MAX_REASON_CHARS
    ? `${text.slice(0, MAX_REASON_CHARS)}…`
    : text;
};

export const inferAccessModeForSync = (
  content: string,
  category: string,
): AccessModeRuleResult => {
  const rule = judgeAccessModeByRule(content);
  if (rule) return rule;
  const label = category.trim();
  if (label === '信息查询') {
    return { accessMode: 'readonly', reason: '同步：按原分类「信息查询」归类' };
  }
  if (label === '操作控制') {
    return { accessMode: 'write', reason: '同步：按原分类「操作控制」归类' };
  }
  return {
    accessMode: 'write',
    reason: '同步：规则与分类均未命中，按写入归类',
  };
};
