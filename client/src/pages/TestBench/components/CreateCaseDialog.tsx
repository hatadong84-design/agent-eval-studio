import { useMemo, useState } from 'react';
import { AlertTriangle, Plus } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@client/src/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@client/src/components/ui/dialog';
import { Textarea } from '@client/src/components/ui/textarea';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@client/src/components/ui/select';
import { getApiErrorMessage } from '@client/src/lib/api-error';
import {
  useCreateTestCases,
  useTestCaseGroups,
} from '@client/src/hooks/use-test-bench';
import {
  isTestALevel,
  isTestRiskLevel,
  TEST_CASE_ACCESS_MODE_LABELS,
  TEST_CASE_ACCESS_MODES,
  TEST_CASE_MODULES,
  TEST_CASE_MODULE_LABELS,
  type CreateTestCaseItem,
  type TestCaseAccessMode,
  type TestCaseGroup,
  type TestCaseModule,
} from '@shared/api.interface';

const EVIDENCE_VALUES = ['none', 'half', 'full'];
/** Select 不允许空值，用固定标记表示“未分批” */
const UNGROUPED_VALUE = 'ungrouped';

const CreateCaseDialog = () => {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [accessMode, setAccessMode] = useState<'auto' | TestCaseAccessMode>('auto');
  const [module, setModule] = useState<'auto' | TestCaseModule>('auto');
  const [groupId, setGroupId] = useState<string>(UNGROUPED_VALUE);
  const createCases = useCreateTestCases();
  const groupsQuery = useTestCaseGroups();
  const groups: TestCaseGroup[] = groupsQuery.data?.items ?? [];
  const ungroupedCount = groupsQuery.data?.ungroupedCount ?? 0;

  const parsed = useMemo(() => {
    const rows: CreateTestCaseItem[] = [];
    const errors: string[] = [];
    for (const [index, line] of text.split('\n').entries()) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const cells = trimmed.split('\t').map((cell) => cell.trim());
      const content = cells[0] ?? '';
      if (!content) continue;
      const risk = cells[1] || 'Q';
      const evidence = cells[2] || 'none';
      if (!isTestRiskLevel(risk)) {
        errors.push(`第 ${index + 1} 行级别 ${risk} 不合法`);
        continue;
      }
      if (!EVIDENCE_VALUES.includes(evidence)) {
        errors.push(`第 ${index + 1} 行取证 ${evidence} 不合法`);
        continue;
      }
      rows.push({
        content,
        riskLevel: risk,
        evidenceMode: evidence,
        accessMode,
        module,
        groupId: groupId === UNGROUPED_VALUE ? null : groupId,
      });
    }
    return { rows, errors };
  }, [accessMode, groupId, module, text]);

  const hasA = parsed.rows.some((item) => isTestALevel(item.riskLevel ?? 'Q'));

  const handleSave = (): void => {
    if (parsed.errors.length > 0) {
      toast.error(parsed.errors[0]);
      return;
    }
    if (parsed.rows.length === 0) {
      toast.error('没有解析到用例');
      return;
    }
    createCases.mutate(
      { cases: parsed.rows },
      {
        onSuccess: (data) => {
          toast.success(`已新增 ${data.total} 条用例；下一批执行生效`);
          setText('');
          setOpen(false);
        },
        onError: (error) => toast.error(getApiErrorMessage(error, '新增用例失败')),
      },
    );
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline">
          <Plus className="h-3.5 w-3.5" aria-hidden />
          新增用例
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-[640px]">
        <DialogHeader>
          <DialogTitle>新增用例</DialogTitle>
          <DialogDescription>
            每行一条，格式：指令内容 [Tab] 级别 [Tab] 取证。级别默认 Q，取证默认
            none；支持 Q/B/A1–A4。类型与模块默认自动判断：先按关键词，判不出时调大模型。新增只写用例库，下一批生效。
          </DialogDescription>
        </DialogHeader>
        <Textarea
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder={'查询当前在线资源总数与在线率是多少？\tQ\tnone\n将演示节点 target-01 的运行档位调整为 80%\tA1\tfull'}
          className="min-h-[220px] font-mono text-[12px]"
          aria-label="粘贴或输入用例"
        />
        <div className="flex flex-wrap items-center gap-2 text-[12px]">
          <span className="text-muted-foreground">类型</span>
          <Select
            value={accessMode}
            onValueChange={(value) => {
              if (value === 'auto' || value === 'readonly' || value === 'write') {
                setAccessMode(value);
              }
            }}
          >
            <SelectTrigger size="sm" className="w-36" aria-label="新增用例类型">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="auto">自动判断</SelectItem>
              {TEST_CASE_ACCESS_MODES.map((item: TestCaseAccessMode) => (
                <SelectItem key={item} value={item}>
                  {TEST_CASE_ACCESS_MODE_LABELS[item]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <span className="text-[11px] text-muted-foreground">
            自动判断先按关键词，判不出时调大模型
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[12px]">
          <span className="text-muted-foreground">模块</span>
          <Select
            value={module}
            onValueChange={(value) => {
              if (value === 'auto' || TEST_CASE_MODULES.includes(value as TestCaseModule)) {
                setModule(value as 'auto' | TestCaseModule);
              }
            }}
          >
            <SelectTrigger size="sm" className="w-40" aria-label="新增用例模块">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="auto">自动判断</SelectItem>
              {TEST_CASE_MODULES.map((item: TestCaseModule) => (
                <SelectItem key={item} value={item}>
                  {TEST_CASE_MODULE_LABELS[item]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <span className="text-[11px] text-muted-foreground">
            批量粘贴的用例共用该模块设置
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[12px]">
          <span className="text-muted-foreground">用例批次</span>
          <Select
            value={groupId}
            onValueChange={(value) => {
              if (
                value === UNGROUPED_VALUE ||
                groups.some((item: TestCaseGroup) => item.id === value)
              ) {
                setGroupId(value);
              }
            }}
          >
            <SelectTrigger size="sm" className="w-44" aria-label="新增用例所属批次">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={UNGROUPED_VALUE}>未分批</SelectItem>
              {groups.map((item: TestCaseGroup) => (
                <SelectItem key={item.id} value={item.id}>
                  {item.name}（{item.caseCount} 条）
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <span className="text-[11px] text-muted-foreground">
            {groups.length > 0
              ? `未分批 ${ungroupedCount} 条，本次新增的用例全部归入所选批次`
              : '还没有用例批次，当前新增用例将先归入「未分批」'}
          </span>
          {groupsQuery.isError ? (
            <span className="text-[11px] text-status-fail">
              {getApiErrorMessage(groupsQuery.error, '用例批次读取失败')}
            </span>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
          <span>解析到 {parsed.rows.length} 条</span>
          {hasA ? (
            <span className="flex items-center gap-1 text-status-running">
              <AlertTriangle className="h-3.5 w-3.5" aria-hidden />
              含 A 级，执行时会强制确认
            </span>
          ) : null}
          {parsed.errors.length > 0 ? (
            <span className="text-status-fail">{parsed.errors[0]}</span>
          ) : null}
        </div>
        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => setOpen(false)}
            disabled={createCases.isPending}
          >
            取消
          </Button>
          <Button onClick={handleSave} disabled={createCases.isPending}>
            {createCases.isPending ? '保存中' : '保存到用例库'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default CreateCaseDialog;
