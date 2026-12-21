import { Link } from 'react-router-dom';
import {
  ArrowUpRight,
  Database,
  GitCompareArrows,
  LockKeyhole,
  RefreshCw,
  Server,
  ShieldCheck,
} from 'lucide-react';
import { Badge } from '@client/src/components/ui/badge';
import { Button } from '@client/src/components/ui/button';
import { Skeleton } from '@client/src/components/ui/skeleton';
import { getApiErrorMessage } from '@client/src/lib/api-error';
import { formatTime } from '@client/src/lib/test-bench-format';
import {
  useTestSettings,
  useTestSyncRuns,
} from '@client/src/hooks/use-test-bench';
import DataLifecycleCard from './components/DataLifecycleCard';
import {
  TEST_BATCH_SCOPE_LABELS,
  TEST_SAFETY_LABELS,
  TEST_WORKER_STATUS_LABELS,
  type TestSyncRun,
} from '@shared/api.interface';

const SettingsPage = () => {
  const settingsQuery = useTestSettings();
  const syncQuery = useTestSyncRuns();
  const settings = settingsQuery.data ?? null;
  const syncRuns: TestSyncRun[] = syncQuery.data ?? [];

  return (
    <div className="space-y-5">
      <header className="space-y-1.5">
        <h1 className="font-display text-[24px] leading-tight font-semibold">设置</h1>
        <p className="max-w-[76ch] text-[13px] leading-relaxed text-muted-foreground">
          查看当前执行端、目标站点适配器、脱敏凭据状态与安全边界策略；可通过项目根目录
          <code className="mx-1 rounded bg-muted px-1 py-0.5 text-[12px]">.env</code>
          与站点配置管理目标地址和认证信息。
        </p>
      </header>

      {settingsQuery.isLoading ? (
        <div className="grid gap-4 sm:grid-cols-2">
          {Array.from({ length: 4 }).map((_, index) => (
            <Skeleton key={index} className="h-36 w-full" />
          ))}
        </div>
      ) : null}

      {settingsQuery.isError ? (
        <div className="rounded-lg border border-border bg-card px-5 py-4">
          <p className="text-[13px] text-status-fail">
            {getApiErrorMessage(settingsQuery.error, '设置读取失败')}
          </p>
        </div>
      ) : null}

      {settings ? (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            <section className="space-y-3 rounded-lg border border-border bg-card p-5">
              <div className="flex items-center gap-2">
                <Server className="h-4 w-4 text-muted-foreground" aria-hidden />
                <h2 className="font-display text-[18px] font-semibold">执行端</h2>
              </div>
              <div className="space-y-2 text-[12px]">
                <Row
                  label="模式"
                  value={
                    settings.executorMode === 'worker'
                      ? '外部 Worker'
                      : settings.executorMode === 'inline'
                        ? '应用内执行（inline）'
                        : '本地执行'
                  }
                />
                <Row
                  label="Worker"
                  value={
                    settings.worker
                      ? `${settings.worker.name} · ${TEST_WORKER_STATUS_LABELS[settings.worker.status]}`
                      : '未注册'
                  }
                />
                <Row label="最后心跳" value={formatTime(settings.worker?.lastHeartbeatAt ?? null)} />
                <Row label="批次上限" value={`${settings.maxLimit} 条`} />
                <Row label="单条超时" value={`${settings.caseTimeoutSec} 秒`} />
              </div>
            </section>

            <section className="space-y-3 rounded-lg border border-border bg-card p-5">
              <div className="flex items-center gap-2">
                <Database className="h-4 w-4 text-muted-foreground" aria-hidden />
                <h2 className="font-display text-[18px] font-semibold">站点与凭据</h2>
              </div>
              <div className="space-y-2 text-[12px]">
                <Row label="站点" value={settings.siteKey} />
                <Row label="地址" value={settings.baseUrl} />
                <Row label="登录账号" value={settings.loginUserMasked || '未配置'} />
                <Row label="密码状态" value={settings.loginPassSet ? '已配置（masked）' : '未配置'} />
                <Row label="环境" value={`${settings.env} · boot ${settings.bootId.slice(0, 8)}`} />
              </div>
            </section>

            <section className="space-y-3 rounded-lg border border-border bg-card p-5">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-muted-foreground" aria-hidden />
                <h2 className="font-display text-[18px] font-semibold">A 级策略</h2>
              </div>
              <p className="text-[12px] leading-relaxed text-foreground/80">{settings.aPolicy}</p>
              <div className="flex flex-wrap gap-2">
                <Badge variant="outline">{TEST_SAFETY_LABELS[settings.defaultSafety]}</Badge>
                <Badge variant="outline">默认范围 {TEST_BATCH_SCOPE_LABELS.pending}</Badge>
              </div>
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                {settings.sessionStrategy}
              </p>
            </section>

            <section className="space-y-3 rounded-lg border border-border bg-card p-5">
              <div className="flex items-center gap-2">
                <LockKeyhole className="h-4 w-4 text-muted-foreground" aria-hidden />
                <h2 className="font-display text-[18px] font-semibold">数据边界</h2>
              </div>
              <ul className="space-y-2 text-[12px] leading-relaxed text-muted-foreground">
                {settings.dataBoundary.map((item) => (
                  <li key={item} className="flex gap-2">
                    <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-primary" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </section>
          </div>

          <section className="space-y-3 rounded-lg border border-border bg-card p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <GitCompareArrows className="h-4 w-4 text-muted-foreground" aria-hidden />
                <h2 className="font-display text-[18px] font-semibold">站点配置</h2>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" asChild>
                  <a href="/demo-agent" target="_blank" rel="noreferrer">
                    内置演示靶场
                    <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
                  </a>
                </Button>
                <Button size="sm" variant="outline" asChild>
                  <Link to="/baseline">
                    基线对照
                    <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
                  </Link>
                </Button>
              </div>
            </div>
            <div className="divide-y divide-border/60">
              {settings.profiles.map((profile) => (
                <div key={profile.id} className="flex flex-wrap items-center gap-3 py-2.5 text-[12px]">
                  <span className="font-medium">{profile.name}</span>
                  <span className="tnum break-all text-muted-foreground">{profile.baseUrl}</span>
                  <Badge variant="outline" className="ml-auto text-[10px]">
                    {profile.selected ? '当前' : '未选'}
                  </Badge>
                </div>
              ))}
            </div>
          </section>
        </>
      ) : null}

      <DataLifecycleCard />

      <section className="space-y-3">
        <header className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 className="font-display text-[18px] font-semibold">同步留痕</h2>
            <p className="mt-1 text-[12px] text-muted-foreground">
              指纹增量按 seq 比对；内容变更会重置为待执行，不会把历史结果一起覆盖。
            </p>
          </div>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void syncQuery.refetch()}
            disabled={syncQuery.isFetching}
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${syncQuery.isFetching ? 'animate-spin' : ''}`}
              aria-hidden
            />
            刷新
          </Button>
        </header>

        {syncQuery.isLoading ? (
          <Skeleton className="h-24 w-full" />
        ) : null}

        {!syncQuery.isLoading && syncRuns.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border bg-card px-5 py-8 text-center">
            <p className="text-[13px] text-muted-foreground">还没有同步记录</p>
            <p className="mt-1 text-[12px] text-muted-foreground">
              在用例页点“同步用例”后会生成一条指纹增量留痕。
            </p>
          </div>
        ) : null}

        {syncRuns.length > 0 ? (
          <div className="overflow-x-auto rounded-lg border border-border bg-card">
            <table className="w-full min-w-[760px] border-collapse text-left text-[12px]">
              <thead>
                <tr className="border-b border-border bg-muted/40 text-[11px] text-muted-foreground">
                  <th className="px-3 py-2.5 font-medium">时间</th>
                  <th className="px-3 py-2.5 font-medium">来源</th>
                  <th className="px-3 py-2.5 font-medium">总数</th>
                  <th className="px-3 py-2.5 font-medium">新增</th>
                  <th className="px-3 py-2.5 font-medium">变更</th>
                  <th className="px-3 py-2.5 font-medium">下线</th>
                  <th className="px-3 py-2.5 font-medium">未变</th>
                  <th className="px-3 py-2.5 font-medium">指纹头</th>
                </tr>
              </thead>
              <tbody>
                {syncRuns.map((item) => (
                  <tr key={item.id} className="border-b border-border/60 last:border-b-0">
                    <td className="tnum px-3 py-2.5 text-muted-foreground">
                      {formatTime(item.startedAt)}
                    </td>
                    <td className="max-w-[260px] break-all px-3 py-2.5 text-muted-foreground">
                      {item.source}
                    </td>
                    <td className="tnum px-3 py-2.5">{item.total}</td>
                    <td className="tnum px-3 py-2.5 text-status-pass">{item.added}</td>
                    <td className="tnum px-3 py-2.5 text-status-running">{item.changed}</td>
                    <td className="tnum px-3 py-2.5 text-status-fail">{item.removed}</td>
                    <td className="tnum px-3 py-2.5 text-muted-foreground">{item.unchanged}</td>
                    <td className="tnum px-3 py-2.5 text-[10px] break-all text-muted-foreground">
                      {item.fingerprintHead.slice(0, 12) || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </section>
    </div>
  );
};

const Row = ({ label, value }: { label: string; value: string }) => (
  <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border/60 py-1.5 last:border-b-0">
    <span className="shrink-0 text-[11px] text-muted-foreground">{label}</span>
    <span className="break-all text-right text-[12px] text-foreground/85">{value}</span>
  </div>
);

export default SettingsPage;
