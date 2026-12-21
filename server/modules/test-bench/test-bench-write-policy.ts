import {
  isTestALevel,
  isTestWriteAction,
  type TestCase,
  type TestWritePolicy,
} from '@shared/api.interface';

const DEFAULT_ALLOWED_SNS = ['DEMO-TARGET-001'];
const FORBIDDEN_WRITE_TEXT =
  /强制断电|电流|过放|阈值|群控|所有|批量全开|批量全关|全开|全关/u;

const envList = (name: string, fallback: string[]): string[] => {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const values = raw
    .split(',')
    .map((item: string) => item.trim())
    .filter((item: string) => item.length > 0);
  return values.length > 0 ? values : fallback;
};

export const allowedWriteSns = (): string[] =>
  envList('ALLOWED_WRITE_SNS', DEFAULT_ALLOWED_SNS);

export const allowedWriteActions = (): string[] =>
  envList('ALLOWED_WRITE_ACTIONS', ['dim_single']);

export const getWritePolicy = (): TestWritePolicy => ({
  allowedSns: allowedWriteSns(),
  allowedActions: allowedWriteActions().filter(isTestWriteAction),
  settleSec: Number(process.env.WRITE_SETTLE_SEC ?? 12) || 12,
  scheduleGuardMin: Number(process.env.WRITE_SCHEDULE_GUARD_MIN ?? 5) || 5,
});

export const isWriteCase = (item: TestCase): boolean =>
  Boolean(item.writeSpec);

export const validateWriteCases = (cases: TestCase[]): string[] => {
  const blockers: string[] = [];
  const aWriteCases = cases.filter(
    (item) => isTestALevel(item.riskLevel) && item.accessMode === 'write',
  );
  if (aWriteCases.length === 0) return blockers;
  const writeCases = aWriteCases.filter(isWriteCase);
  if (writeCases.length !== aWriteCases.length) {
    blockers.push('A 级写操作仅允许已配置 write_spec 的受控写操作用例');
    return blockers;
  }
  if (writeCases.length > 3) {
    blockers.push('受控写批次最多 3 条');
  }
  const sns = new Set<string>();
  for (const item of writeCases) {
    const spec = item.writeSpec;
    if (!spec) continue;
    if (!allowedWriteActions().includes(spec.action)) {
      blockers.push(`Q${item.seq} 动作不在白名单：${spec.action}`);
    }
    if (!isTestWriteAction(spec.action)) {
      blockers.push(`Q${item.seq} 写操作动作不合法`);
    }
    if (!allowedWriteSns().includes(spec.sn)) {
      blockers.push(`Q${item.seq} 目标设备不在白名单：${spec.sn}`);
    }
    if (!spec.restoreToInitial) {
      const brightness = spec.brightness;
      if (
        typeof brightness !== 'number' ||
        !Number.isInteger(brightness) ||
        brightness < 1 ||
        brightness > 100
      ) {
        blockers.push(`Q${item.seq} 目标亮度必须是 1–100 的整数`);
      }
    }
    if (FORBIDDEN_WRITE_TEXT.test(item.content)) {
      blockers.push(`Q${item.seq} 指令包含首版禁止的控制动作`);
    }
    sns.add(spec.sn);
  }
  if (sns.size > 1) {
    blockers.push('同一受控写批次只允许一个目标 SN');
  }
  return Array.from(new Set(blockers));
};
