import { useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { Button } from '@client/src/components/ui/button';
import { cn } from '@client/src/lib/utils';

interface JsonBlockProps {
  value: unknown;
  title?: string;
  defaultOpen?: boolean;
}

/** 可折叠的结果 JSON，留痕用；默认收起，避免长 JSON 撑高页面 */
const JsonBlock = ({ value, title = '结果 JSON', defaultOpen = false }: JsonBlockProps) => {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <section className="rounded-lg border border-border bg-card">
      <Button
        type="button"
        variant="ghost"
        className="flex w-full items-center justify-start gap-2 rounded-lg px-5 py-3 text-[13px] font-medium"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        <ChevronRight
          aria-hidden
          className={cn('h-4 w-4 transition-transform', open ? 'rotate-90' : '')}
        />
        {title}
        <span className="ml-auto text-[11px] font-normal text-muted-foreground">
          {open ? '收起' : '展开'}
        </span>
      </Button>
      {open ? (
        <pre className="tnum max-h-96 overflow-auto border-t border-border px-5 py-4 text-[11px] leading-relaxed break-all whitespace-pre-wrap text-foreground/80">
          {JSON.stringify(value, null, 2)}
        </pre>
      ) : null}
    </section>
  );
};

export default JsonBlock;
