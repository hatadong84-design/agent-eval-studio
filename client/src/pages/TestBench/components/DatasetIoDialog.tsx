import { useState, type ChangeEvent } from 'react';
import { Download, FileUp, Upload } from 'lucide-react';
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@client/src/components/ui/select';
import { Textarea } from '@client/src/components/ui/textarea';
import { exportTestCasesDataset } from '@client/src/api/test-bench';
import { useImportTestCasesDataset } from '@client/src/hooks/use-test-bench';
import { getApiErrorMessage } from '@client/src/lib/api-error';
import type {
  ImportTestCasesDatasetResponse,
  TestCaseDatasetFormat,
} from '@shared/api.interface';

const FORMAT_LABELS: Record<TestCaseDatasetFormat, string> = {
  jsonl: 'JSONL（推荐）',
  csv: 'CSV 表格',
  yaml: 'YAML 清单',
};

const DatasetIoDialog = () => {
  const [open, setOpen] = useState(false);
  const [format, setFormat] = useState<TestCaseDatasetFormat>('jsonl');
  const [content, setContent] = useState('');
  const [result, setResult] = useState<ImportTestCasesDatasetResponse | null>(
    null,
  );
  const [exporting, setExporting] = useState(false);
  const importMutation = useImportTestCasesDataset();

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const ext = file.name.split('.').pop()?.toLowerCase();
    if (ext === 'csv' || ext === 'yaml' || ext === 'yml' || ext === 'jsonl') {
      setFormat(ext === 'yml' ? 'yaml' : ext);
    }
    const text = await file.text();
    setContent(text);
    setResult(null);
    event.target.value = '';
  };

  const handleImport = () => {
    if (!content.trim()) {
      toast.error('请先选择文件或粘贴用例集内容');
      return;
    }
    importMutation.mutate(
      { format, content },
      {
        onSuccess: (data) => {
          setResult(data);
          toast.success(
            `导入完成：新增 ${data.added}，更新 ${data.updated}，跳过 ${data.skipped}`,
          );
        },
        onError: (err) => {
          toast.error(getApiErrorMessage(err));
        },
      },
    );
  };

  const handleExport = async () => {
    setExporting(true);
    try {
      const data = await exportTestCasesDataset(format);
      const blob = new Blob([data.content], {
        type: 'text/plain;charset=utf-8',
      });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = data.filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      toast.success(`已导出 ${data.count} 条用例至 ${data.filename}`);
    } catch (err) {
      toast.error(getApiErrorMessage(err));
    } finally {
      setExporting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline" data-ai-section-type="button">
          <Upload className="h-3.5 w-3.5" aria-hidden />
          导入 / 导出
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>导入 / 导出用例集</DialogTitle>
          <DialogDescription>
            支持开源通用的 JSONL、CSV 与 YAML 格式，按 seq 幂等更新并保留声明式断言配置。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-1">
          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={format}
              onValueChange={(value) =>
                setFormat(value as TestCaseDatasetFormat)
              }
            >
              <SelectTrigger className="w-[180px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="jsonl">{FORMAT_LABELS.jsonl}</SelectItem>
                <SelectItem value="csv">{FORMAT_LABELS.csv}</SelectItem>
                <SelectItem value="yaml">{FORMAT_LABELS.yaml}</SelectItem>
              </SelectContent>
            </Select>

            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-input bg-background px-3 py-1.5 text-[12px] font-medium hover:bg-accent">
              <FileUp className="h-3.5 w-3.5" aria-hidden />
              选择本地文件
              <input
                type="file"
                accept=".jsonl,.json,.csv,.yaml,.yml"
                className="hidden"
                onChange={(e) => void handleFileChange(e)}
              />
            </label>

            <Button
              size="sm"
              variant="outline"
              onClick={() => void handleExport()}
              disabled={exporting}
            >
              <Download className="h-3.5 w-3.5" aria-hidden />
              {exporting ? '导出中...' : `导出当前为 .${format}`}
            </Button>
          </div>

          <Textarea
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder='粘贴 JSONL / CSV / YAML 内容，例如：{"seq":1,"content":"查询当前在线节点数量","riskLevel":"Q","assertions":[{"type":"regex","pattern":"\\d+"}]}'
            className="min-h-[180px] font-mono text-[12px]"
          />

          {result ? (
            <div className="space-y-1 rounded-md border border-border bg-muted/40 p-3 text-[12px]">
              <p className="font-medium">
                导入汇总（{result.format.toUpperCase()}）：共 {result.total} 条 · 新增 {result.added} · 更新 {result.updated} · 跳过 {result.skipped}
              </p>
              {result.warnings.length > 0 ? (
                <ul className="list-disc space-y-0.5 pl-4 text-muted-foreground">
                  {result.warnings.slice(0, 5).map((warn, idx) => (
                    <li key={idx}>{warn}</li>
                  ))}
                  {result.warnings.length > 5 ? (
                    <li>另有 {result.warnings.length - 5} 条提示</li>
                  ) : null}
                </ul>
              ) : null}
            </div>
          ) : null}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            关闭
          </Button>
          <Button
            onClick={handleImport}
            disabled={importMutation.isPending || !content.trim()}
          >
            {importMutation.isPending ? '导入中...' : '确认导入'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default DatasetIoDialog;
