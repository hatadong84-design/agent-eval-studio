export const PLATFORM_USAGE_ENTRIES = ['legacy', 'console'] as const;
export type PlatformUsageEntry = (typeof PLATFORM_USAGE_ENTRIES)[number];

export const PLATFORM_USAGE_ENTRY_LABELS: Record<PlatformUsageEntry, string> = {
  legacy: '原控制台',
  console: 'React 控制台',
};

export const isPlatformUsageEntry = (
  value: string,
): value is PlatformUsageEntry =>
  (PLATFORM_USAGE_ENTRIES as readonly string[]).includes(value);

export const PLATFORM_USAGE_RANGES = ['7d', '30d', 'all'] as const;
export type PlatformUsageRange = (typeof PLATFORM_USAGE_RANGES)[number];

export const PLATFORM_USAGE_RANGE_LABELS: Record<PlatformUsageRange, string> = {
  '7d': '近 7 天',
  '30d': '近 30 天',
  all: '全部',
};

export const isPlatformUsageRange = (
  value: string,
): value is PlatformUsageRange =>
  (PLATFORM_USAGE_RANGES as readonly string[]).includes(value);

export interface PlatformUsageVisitRequest {
  page: string;
  entry: PlatformUsageEntry;
}

export interface PlatformUsageVisitResponse {
  recorded: boolean;
}

export interface PlatformUsageAccessResponse {
  allowed: boolean;
}

export interface PlatformUsageUserSummary {
  userId: string;
  actorName: string | null;
  visitCount: number;
  batchCount: number;
  reviewCount: number;
  caseCreateCount: number;
  reportCount: number;
  actionCount: number;
  lastVisitAt: string | null;
  lastActionAt: string | null;
  lastActionLabel: string | null;
}

export interface PlatformUsageRecentVisit {
  id: string;
  userId: string;
  actorName: string | null;
  entry: PlatformUsageEntry;
  page: string;
  visitedAt: string;
}

export interface PlatformUsageTotals {
  users: number;
  visits: number;
  actions: number;
}

export interface PlatformUsageSummaryResponse {
  range: PlatformUsageRange;
  since: string | null;
  totals: PlatformUsageTotals;
  users: PlatformUsageUserSummary[];
  recentVisits: PlatformUsageRecentVisit[];
}
