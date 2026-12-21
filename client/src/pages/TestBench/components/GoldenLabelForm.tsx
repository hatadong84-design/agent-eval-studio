import { useMemo, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@client/src/components/ui/button';
import { Label } from '@client/src/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@client/src/components/ui/select';
import { Textarea } from '@client/src/components/ui/textarea';
import {
  useGoldenAdjudicate,
  useGoldenDecide,
  useGoldenLabel,
} from '@client/src/hooks/use-test-bench';
import { getApiErrorMessage } from '@client/src/lib/api-error';
import {
  GOLDEN_TRUTH_CODE_LABELS,
  GOLDEN_TRUTH_CODES,
  GOLDEN_TRUTH_VERDICT_LABELS,
  GOLDEN_TRUTH_VERDICTS,
  type GoldenItemDetail,
  type GoldenTruthCode,
  type GoldenTruthVerdict,
} from '@shared/api.interface';

interface GoldenLabelFormProps {
  item: GoldenItemDetail;
  onChanged: () => void;
}

const defaultCode = (verdict: GoldenTruthVerdict): GoldenTruthCode => {
  if (verdict === 'pass') return 'meets_requirements';
  if (verdict === 'fail') return 'off_topic';
  return 'unsupported_capability';
};

const GoldenLabelForm = ({ item, onChanged }: GoldenLabelFormProps) => {
  const [verdict, setVerdict] = useState<GoldenTruthVerdict>('pass');
  const [code, setCode] = useState<GoldenTruthCode>('meets_requirements');
  const [reason, setReason] = useState('');
  const label = useGoldenLabel();
  const decide = useGoldenDecide();
  const adjudicate = useGoldenAdjudicate();

  const busy = label.isPending || decide.isPending || adjudicate.isPending;
  const needAdjudicate = item.status === 'labeled';
  const decided = item.status === 'adjudicated';
  const slot = useMemo<'a' | 'b'>(() => {
    if (item.labelA) return 'b';
    return 'a';
  }, [item.labelA]);

  const submit = async (
    action: 'label' | 'decide' | 'adjudicate',
  ): Promise<void> => {
    if (!verdict) return;
    const body = { verdict, code, reason };
    try {
      if (action === 'label') {
        await label.mutateAsync({ id: item.id, body: { ...body, slot } });
        toast.success('标签已保存');
      } else if (action === 'decide') {
        await decide.mutateAsync({ id: item.id, body });
        toast.success('已单人定标');
      } else {
        await adjudicate.mutateAsync({ id: item.id, body });
        toast.success('仲裁结论已保存');
      }
      onChanged();
    } catch (error) {
      toast.error(getApiErrorMessage(error, '标注保存失败'));
    }
  };

  if (decided) {
    return (
      <div className="rounded-lg border border-status-pass/30 bg-status-pass/5 p-4">
        <p className="text-[12px] text-muted-foreground">唯一真值</p>
        <p className="mt-1 text-[18px] font-semibold text-status-pass">
          {item.truthVerdict
            ? GOLDEN_TRUTH_VERDICT_LABELS[item.truthVerdict]
            : '已定标'}
        </p>
        {item.truthCode ? (
          <p className="mt-1 text-[12px] text-muted-foreground">
            {GOLDEN_TRUTH_CODE_LABELS[item.truthCode]}
          </p>
        ) : null}
        {item.truthReason ? (
          <p className="mt-3 border-t border-status-pass/20 pt-3 text-[12px] leading-relaxed text-foreground">
            {item.truthReason}
          </p>
        ) : null}
        <p className="mt-3 text-[11px] text-muted-foreground">
          已由 {item.adjudicatedAt ? '仲裁/定标人' : '操作者'}完成；本条后续不再接受标注。
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-border bg-muted/35 px-3 py-2 text-[11px] leading-relaxed text-muted-foreground">
        {needAdjudicate
          ? '双标已齐：请核对证据后提交唯一仲裁真值。'
          : item.engineRevealed
            ? '你已提交过标签，现在可以查看引擎结论。'
            : '提交本人标签后才会揭示规则/AI 结论，避免锚定。'}
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="golden-verdict">唯一真值</Label>
        <Select
          value={verdict}
          onValueChange={(value) => {
            const next = value as GoldenTruthVerdict;
            setVerdict(next);
            setCode(defaultCode(next));
          }}
          disabled={busy}
        >
          <SelectTrigger id="golden-verdict" aria-label="选择唯一真值">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {GOLDEN_TRUTH_VERDICTS.map((value) => (
              <SelectItem key={value} value={value}>
                {GOLDEN_TRUTH_VERDICT_LABELS[value]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="golden-code">原因分类</Label>
        <Select
          value={code}
          onValueChange={(value) => setCode(value as GoldenTruthCode)}
          disabled={busy}
        >
          <SelectTrigger id="golden-code" aria-label="选择原因分类">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {GOLDEN_TRUTH_CODES.map((value) => (
              <SelectItem key={value} value={value}>
                {GOLDEN_TRUTH_CODE_LABELS[value]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="golden-reason">标注理由</Label>
        <Textarea
          id="golden-reason"
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          placeholder="写清回答缺了什么、错在哪里，或为何满足要求。"
          className="min-h-20 resize-y text-[12px]"
          disabled={busy}
        />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {needAdjudicate ? (
          <Button
            size="sm"
            onClick={() => void submit('adjudicate')}
            disabled={busy}
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
            提交仲裁
          </Button>
        ) : (
          <>
            <Button
              size="sm"
              onClick={() => void submit('label')}
              disabled={busy}
            >
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              提交我的标签
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void submit('decide')}
              disabled={busy}
            >
              单人一键定标
            </Button>
          </>
        )}
      </div>
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        证据缺失且无法核验时，可判为「不支持」并把原因记为「取证缺失」；别把无取证要求的
        Q 级纯文本问答仅因没有截图判为不支持。
      </p>
    </div>
  );
};

export default GoldenLabelForm;
