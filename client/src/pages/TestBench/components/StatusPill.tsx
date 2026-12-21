import type { ReactNode } from 'react';
import { cn } from '@client/src/lib/utils';
import {
  STATUS_TONE_DOT,
  STATUS_TONE_PILL,
  type StatusTone,
} from '@client/src/lib/test-bench-format';

interface StatusPillProps {
  label: string;
  tone: StatusTone;
  className?: string;
  icon?: ReactNode;
}

const StatusPill = ({ label, tone, className, icon }: StatusPillProps) => (
  <span
    className={cn(
      'inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-[3px] text-[11px] font-medium',
      STATUS_TONE_PILL[tone],
      className,
    )}
  >
    <span
      aria-hidden
      className={cn(
        'h-1.5 w-1.5 rounded-full',
        STATUS_TONE_DOT[tone],
        tone === 'running' ? 'probe-pulse' : '',
      )}
    />
    {icon}
    {label}
  </span>
);

export default StatusPill;
