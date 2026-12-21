import { NavLink, Outlet, useLocation } from 'react-router-dom';
import {
  Activity,
  ChevronDown,
  ExternalLink,
  FileText,
  LayoutGrid,
  ListChecks,
  SlidersHorizontal,
} from 'lucide-react';
import { useTestOverview } from '@client/src/hooks/use-test-bench';
import { cn } from '@client/src/lib/utils';
import { shortId } from '@client/src/lib/test-bench-format';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@client/src/components/ui/dropdown-menu';

interface PrimaryNavItem {
  to: string;
  label: string;
  icon: typeof Activity;
  end?: boolean;
}

interface SecondaryNavItem {
  to: string;
  label: string;
  end?: boolean;
}

const PRIMARY_NAV: PrimaryNavItem[] = [
  { to: '/', label: '总览', icon: LayoutGrid, end: true },
  { to: '/results', label: '运行结果', icon: Activity },
  { to: '/cases', label: '用例库', icon: ListChecks },
  { to: '/reports', label: '报告', icon: FileText },
  { to: '/settings', label: '设置', icon: SlidersHorizontal },
];

const INLINE_NAV: SecondaryNavItem[] = [{ to: '/compare', label: '批次对比' }];

const MORE_NAV: SecondaryNavItem[] = [
  { to: '/golden', label: '金标准校准' },
  { to: '/baseline', label: '基线管理' },
];

const resolvePageTitle = (pathname: string): string => {
  if (pathname === '/' || pathname === '/console') return '总览';
  if (pathname.startsWith('/results')) return '运行结果';
  if (pathname.startsWith('/cases')) return '用例库';
  if (pathname.startsWith('/reports')) return '报告';
  if (pathname.startsWith('/settings')) return '设置';
  if (pathname.startsWith('/compare')) return '批次对比';
  if (pathname.startsWith('/golden')) return '金标准校准';
  if (pathname.startsWith('/baseline')) return '基线管理';
  if (pathname.startsWith('/batches')) return '批次详情';
  if (pathname.startsWith('/plans')) return '长跑计划';
  if (pathname.startsWith('/test-runs')) return '执行明细';
  return '总览';
};

const tabClass = ({ isActive }: { isActive: boolean }): string =>
  cn(
    'inline-flex shrink-0 items-center gap-[6px] whitespace-nowrap border-b-2 px-[15px] pt-[12px] pb-[10px] text-[15px] leading-snug transition-colors duration-150',
    isActive
      ? 'border-[#2563EB] bg-[#EFF6FF] font-semibold text-[#2563EB]'
      : 'border-transparent bg-transparent font-normal text-[#1E293B] hover:bg-[#F8FAFC]',
  );

const Layout = () => {
  const { data, isError } = useTestOverview();
  const location = useLocation();
  const pageTitle = resolvePageTitle(location.pathname);

  const isRunning = Boolean(
    data?.activeBatch &&
      ['queued', 'running', 'stopping'].includes(data.activeBatch.status),
  );
  const envLabel = isError
    ? '后端未连接'
    : data
      ? isRunning
        ? '执行中'
        : data.env === 'runtime'
          ? '本地执行 · 就绪'
          : '本地执行 · 就绪'
      : '连接中';
  const envTitle = data
    ? `boot ${shortId(data.bootId)} · 排队 ${data.queuedCount}`
    : isError
      ? '执行环境信息读取失败'
      : '正在读取执行环境信息';

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-[#1E293B]">
      {/* 第一行：品牌标题 + 当前页副标题 + 右侧状态胶囊 */}
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E2E8F0] bg-white px-6 py-[14px]">
        <div className="flex min-w-0 items-baseline gap-3">
          <NavLink
            to="/"
            end
            className="whitespace-nowrap text-[18px] leading-snug font-semibold text-[#1E293B] no-underline"
          >
            Agent Eval Studio
          </NavLink>
          <span className="whitespace-nowrap text-[14px] text-[#64748B]">
            {pageTitle}
          </span>
        </div>

        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <a
            href="/demo-agent"
            target="_blank"
            rel="noreferrer"
            title="在新标签页打开内置演示靶场 (/demo-agent)"
            className="inline-flex h-[26px] items-center gap-1 rounded-full bg-[#EFF6FF] px-[11px] text-[13px] whitespace-nowrap text-[#2563EB] transition-colors hover:bg-[#DBEAFE]"
          >
            <span>演示靶场</span>
            <ExternalLink className="h-3 w-3 opacity-80" aria-hidden />
          </a>
          <span
            className={cn(
              'inline-flex h-[26px] items-center gap-1.5 rounded-full px-[11px] text-[13px] whitespace-nowrap',
              isError
                ? 'bg-[#FEE2E2] text-[#B91C1C]'
                : isRunning
                  ? 'bg-[#DBEAFE] text-[#1D4ED8]'
                  : data
                    ? 'bg-[#DCFCE7] text-[#15803D]'
                    : 'bg-[#F1F5F9] text-[#475569]',
            )}
            title={envTitle}
          >
            {envLabel}
          </span>
        </div>
      </header>

      {/* 第二行：独立标签导航栏 */}
      <nav
        className="flex items-center overflow-x-auto border-b border-[#E2E8F0] bg-white px-6"
        aria-label="控制台导航"
      >
        <div className="flex items-center gap-[2px]">
          {PRIMARY_NAV.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                className={tabClass}
              >
                {({ isActive }) => (
                  <>
                    <Icon
                      className={cn(
                        'h-4 w-4 shrink-0',
                        isActive ? 'text-[#2563EB]' : 'text-[#64748B]',
                      )}
                      aria-hidden
                    />
                    <span>{item.label}</span>
                  </>
                )}
              </NavLink>
            );
          })}
        </div>

        <div className="ml-auto hidden shrink-0 items-center gap-3 pl-4 lg:flex">
          <span className="h-4 w-px bg-[#E2E8F0]" aria-hidden />
          {INLINE_NAV.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) =>
                cn(
                  'whitespace-nowrap text-[13px] transition-colors hover:text-[#2563EB]',
                  isActive ? 'font-medium text-[#2563EB]' : 'text-[#64748B]',
                )
              }
            >
              {item.label}
            </NavLink>
          ))}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="flex items-center gap-0.5 whitespace-nowrap text-[13px] text-[#64748B] transition-colors hover:text-[#2563EB]"
              >
                更多
                <ChevronDown className="h-3.5 w-3.5" aria-hidden />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-[136px]">
              {MORE_NAV.map((item) => (
                <DropdownMenuItem key={item.to} asChild>
                  <NavLink
                    to={item.to}
                    end={item.end}
                    className="w-full text-[13px]"
                  >
                    {item.label}
                  </NavLink>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </nav>

      <main className="mx-auto w-full max-w-[1600px] px-6 pt-6 pb-12">
        <Outlet />
      </main>
    </div>
  );
};

export default Layout;
