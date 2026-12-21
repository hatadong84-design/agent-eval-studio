import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface ProcessTreeMemory {
  treeRssMb: number;
  totalRssMb: number;
  processCount: number;
}

export interface CgroupMemory {
  /** 容器内存当前用量，含可回收的 page cache，不能直接当占用判据 */
  currentMb: number;
  /** 匿名内存，最接近真实内存需求，用作闸门判据 */
  anonMb: number;
  fileMb: number;
  /** 0 表示读不到上限或未设上限 */
  limitMb: number;
  source: 'cgroup-v2' | 'cgroup-v1' | 'none';
}

const roundMb = (value: number): number => Math.round(value * 10) / 10;

const CGROUP_CANDIDATES: {
  source: 'cgroup-v2' | 'cgroup-v1';
  limit: string;
  current: string;
  stat: string;
}[] = [
  {
    source: 'cgroup-v2',
    limit: '/sys/fs/cgroup/memory.max',
    current: '/sys/fs/cgroup/memory.current',
    stat: '/sys/fs/cgroup/memory.stat',
  },
  {
    source: 'cgroup-v1',
    limit: '/sys/fs/cgroup/memory/memory.limit_in_bytes',
    current: '/sys/fs/cgroup/memory/memory.usage_in_bytes',
    stat: '/sys/fs/cgroup/memory/memory.stat',
  },
];

const readOptional = async (path: string): Promise<string | null> => {
  try {
    return await readFile(path, 'utf8');
  } catch {
    return null;
  }
};

/** 'max' 或超过 1 TiB 视为未设上限 */
const parseLimitMb = (raw: string): number => {
  const value = raw.trim();
  if (value === 'max') {
    return 0;
  }
  const bytes = Number(value);
  if (!Number.isFinite(bytes) || bytes <= 0 || bytes > 1099511627776) {
    return 0;
  }
  return roundMb(bytes / (1024 * 1024));
};

const statValueMb = (raw: string, key: string): number => {
  for (const line of raw.split('\n')) {
    const [name, value] = line.trim().split(/\s+/u);
    if (name === key) {
      const bytes = Number(value);
      return Number.isFinite(bytes) ? roundMb(bytes / (1024 * 1024)) : 0;
    }
  }
  return 0;
};

/** 采样容器 cgroup 内存；非 cgroup 环境返回 source='none'，调用方不得据此声称内存安全 */
export async function sampleCgroupMemory(): Promise<CgroupMemory> {
  for (const candidate of CGROUP_CANDIDATES) {
    const [limitRaw, currentRaw, statRaw] = await Promise.all([
      readOptional(candidate.limit),
      readOptional(candidate.current),
      readOptional(candidate.stat),
    ]);
    if (limitRaw === null || currentRaw === null) {
      continue;
    }
    const currentBytes = Number(currentRaw.trim());
    return {
      currentMb: Number.isFinite(currentBytes)
        ? roundMb(currentBytes / (1024 * 1024))
        : 0,
      anonMb: statRaw === null ? 0 : statValueMb(statRaw, 'anon'),
      fileMb: statRaw === null ? 0 : statValueMb(statRaw, 'file'),
      limitMb: parseLimitMb(limitRaw),
      source: candidate.source,
    };
  }
  return { currentMb: 0, anonMb: 0, fileMb: 0, limitMb: 0, source: 'none' };
}

export async function sampleProcessTreeMemory(
  rootPid: number | null | undefined,
): Promise<ProcessTreeMemory | null> {
  if (!rootPid || rootPid <= 0) {
    return null;
  }
  const { stdout } = await execFileAsync('ps', ['-eo', 'pid=,ppid=,rss='], {
    timeout: 3_000,
    maxBuffer: 8 * 1024 * 1024,
  });
  const children = new Map<number, number[]>();
  const rssKbByPid = new Map<number, number>();
  for (const line of stdout.split('\n')) {
    const parts = line.trim().split(/\s+/u);
    if (parts.length < 3) continue;
    const pid = Number(parts[0] ?? '');
    const ppid = Number(parts[1] ?? '');
    const rssKb = Number(parts[2] ?? '');
    if (!Number.isFinite(pid) || !Number.isFinite(ppid) || !Number.isFinite(rssKb)) {
      continue;
    }
    rssKbByPid.set(pid, rssKb);
    const siblings = children.get(ppid);
    if (siblings) {
      siblings.push(pid);
    } else {
      children.set(ppid, [pid]);
    }
  }

  let treeRssKb = 0;
  let processCount = 0;
  const queue: number[] = [rootPid];
  const seen = new Set<number>();
  while (queue.length > 0) {
    const pid = queue.pop();
    if (pid === undefined || seen.has(pid)) continue;
    seen.add(pid);
    treeRssKb += rssKbByPid.get(pid) ?? 0;
    processCount += 1;
    for (const childPid of children.get(pid) ?? []) {
      queue.push(childPid);
    }
  }

  const nodeRssMb = process.memoryUsage().rss / (1024 * 1024);
  return {
    treeRssMb: roundMb(treeRssKb / 1024),
    totalRssMb: roundMb(nodeRssMb + treeRssKb / 1024),
    processCount,
  };
}
