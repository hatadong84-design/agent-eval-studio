import { Filter, RotateCcw, Search } from 'lucide-react';
import { Button } from '@client/src/components/ui/button';
import { Input } from '@client/src/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@client/src/components/ui/select';

export interface CaseFilterOption {
  value: string;
  label: string;
}

export interface CaseFilterSelect {
  key: string;
  value: string;
  placeholder?: string;
  ariaLabel: string;
  options: CaseFilterOption[];
  onChange: (value: string) => void;
}

export interface CaseFilterBarProps {
  searchValue: string;
  onSearchChange: (value: string) => void;
  onSearch: () => void;
  searchPlaceholder?: string;
  searchAriaLabel?: string;
  selects?: CaseFilterSelect[];
  onReset?: () => void;
}

const CaseFilterBar = ({
  searchValue,
  onSearchChange,
  onSearch,
  searchPlaceholder = '搜索指令、备注或历史结果',
  searchAriaLabel = '搜索用例',
  selects = [],
  onReset,
}: CaseFilterBarProps) => {
  return (
    <section className="space-y-3 rounded-lg border border-border bg-card p-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[220px] flex-1">
          <Search
            className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            value={searchValue}
            onChange={(event) => onSearchChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                onSearch();
              }
            }}
            placeholder={searchPlaceholder}
            className="h-9 pl-9"
            aria-label={searchAriaLabel}
          />
        </div>
        <Button size="sm" variant="outline" onClick={onSearch}>
          <Filter className="h-3.5 w-3.5" aria-hidden />
          查询
        </Button>
        {selects.map((item: CaseFilterSelect) => (
          <Select
            key={item.key}
            value={item.value}
            onValueChange={item.onChange}
          >
            <SelectTrigger size="sm" aria-label={item.ariaLabel}>
              <SelectValue placeholder={item.placeholder} />
            </SelectTrigger>
            <SelectContent>
              {item.options.map((option: CaseFilterOption) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ))}
        {onReset ? (
          <Button size="sm" variant="outline" onClick={onReset}>
            <RotateCcw className="h-3.5 w-3.5" aria-hidden />
            重置
          </Button>
        ) : null}
      </div>
    </section>
  );
};

export default CaseFilterBar;
