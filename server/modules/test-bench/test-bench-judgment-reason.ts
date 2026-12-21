import type { TestJudgmentBrief } from '@shared/api.interface';

export interface JudgmentReasonInput {
  rule: string;
  reason: string;
  answer?: string;
}

/** 面向用户的规则口径，S01–S04 对应 runner 规则引擎结构断言定义 */
export const RULE_DEFINITIONS: Record<string, string> = {
  S01: '询问数量时必须给出数字',
  S02: '状态类回答须涉及设备或在线/运行口径',
  S03: '操作类回执须有明确完成语义',
  S04: 'B 级只读/刷新类须有明确的已执行或打开语义',
  R01: '附件或必需输入缺失，无法执行该用例',
  R01A: '附件解析失败或未送达',
  R02: '回答为空或明显过短',
  R03: '回答缺少必需的关键信息',
  R04: '页面状态未达到预期',
  R05: '执行回执与预期不符',
  R06: '命中设备未建档、不存在或查不到等软失败关键词',
  R09: '结构断言全部通过',
  R10: '结构断言未全部满足',
  R12: '回答内容为空或无效',
  R18: '语义与结构核对（规则层）',
};

const QUOTE_LIMIT = 56;

const RECEIPT_WORDS = [
  '已开启',
  '已关闭',
  '下发成功',
  '操作成功',
  '执行成功',
  '已完成',
  '已执行',
  '成功',
  '已',
];

const ASSERTION_WORDS: Record<string, string[]> = {
  S02: ['设备', '在线', '运行', '节点', '台', '个'],
  S03: ['成功', '已', '完成', '下发', '执行'],
  S04: ['已', '成功', '完成', '刷新', '采集', '打开', '更新', '读取', '获取'],
};

const DOMAIN_WORDS: Record<string, string[]> = {
  F01: ['天气', '气温', '温度', '下雨', '风速', '日出', '日落', '湿度'],
  F02: ['新闻', '资讯', '报道', '政策', '标准', '行业', '市场'],
  F03: ['能耗', '用电', '电量', '千瓦', 'kWh', '电费', '功率', '节能', '占比', '趋势'],
  F04: ['告警', '报警', '异常'],
  F05: ['区域', '站点', '园区', '工厂', '项目'],
  F06: ['数据', '页面', '刷新', '统计', '权限'],
  F07: ['几点', '什么时候', '昨天', '刚才', '记录', '历史'],
  F08: ['标准', '指标', '方案', '能效', '控制', '智能'],
  F09: ['文件', '文档', '内容', '总结'],
  F10: ['漏电', '隐患', '安全', '线路', '风险'],
};

const FALLBACK_DOMAIN_WORDS = [
  '能耗',
  '用电',
  '电量',
  '告警',
  '天气',
  '标准',
  '站点',
  '数据',
  '风险',
];

const FAILURE_HINTS = [
  '没有序列号',
  '没有该设备',
  '没有设备',
  '设备不存在',
  '序列号不存在',
  '目标不存在',
  '节点不存在',
  '未在平台建档',
  '未建档',
  '匹配为空',
  '查不到',
  '未找到',
  '没有找到',
  '无此设备',
  '不存在',
];

const normalize = (value: string): string => value.replace(/\s+/gu, ' ').trim();

const stripAnswerSuffix = (value: string): string =>
  value.replace(/；回答「[^」]*」$/u, '').trim();

const quoteSuffix = (quote: string): string => (quote ? `；原句“${quote}”` : '');

const sentenceAround = (answer: string, keyword: string): string => {
  const text = String(answer).replace(/\r\n/gu, '\n').trim();
  const index = text.indexOf(keyword);
  if (index < 0) return '';
  const isBoundary = (char: string): boolean => /[。！？；\n]/u.test(char);
  let start = index;
  while (start > 0 && !isBoundary(text[start - 1])) start -= 1;
  let end = index + keyword.length;
  while (end < text.length && !isBoundary(text[end])) end += 1;
  const sentence = text.slice(start, end).replace(/\s+/gu, ' ').trim();
  if (!sentence) return '';
  return sentence.length > QUOTE_LIMIT ? `${sentence.slice(0, QUOTE_LIMIT)}…` : sentence;
};

const firstSentence = (answer: string): string => {
  const text = String(answer).replace(/\r\n/gu, '\n').trim();
  if (!text) return '';
  const line = text.split('\n').map((item) => item.trim()).find(Boolean) ?? '';
  const match = line.match(/^.*?[。！？；]/u);
  const sentence = (match?.[0] ?? line).trim();
  return sentence.length > QUOTE_LIMIT ? `${sentence.slice(0, QUOTE_LIMIT)}…` : sentence;
};

const quoteFor = (answer: string, keyword: string): string => {
  const quote = keyword ? sentenceAround(answer, keyword) : '';
  return quote || firstSentence(answer);
};

const assertionIds = (reason: string): string[] =>
  Array.from(new Set(reason.match(/S\d{2}/gu) ?? []));

const firstMatch = (answer: string, words: string[]): string =>
  words.find((word) => answer.includes(word)) ?? '';

const assertionName = (id: string): string => {
  const definition = RULE_DEFINITIONS[id];
  return definition ? `${id} ${definition}` : `断言 ${id}`;
};

const assertionFailure = (id: string): string => {
  if (id === 'S01') return '未给出数字';
  if (id === 'S02') return '未涉及设备/在线/运行';
  if (id === 'S03') return '缺少完成语义';
  if (id === 'S04') return '缺少已执行或打开语义';
  return '条件未满足';
};

const assertionEvidence = (id: string, answer: string): string => {
  const name = assertionName(id);
  if (id === 'S01') {
    const match = answer.match(/\d+|[一二三四五六七八九十百千]+/u);
    if (!match) return `${name}：回答未给出数字`;
    return `${name}：回答给出“${quoteFor(answer, match[0])}”`;
  }
  const words = (ASSERTION_WORDS[id] ?? []).filter((word) => answer.includes(word));
  if (words.length === 0) return `${name}：${assertionFailure(id)}`;
  return `${name}：回答提到“${words.slice(0, 3).join('、')}”等`;
};

const failureConclusion = (phrase: string): string => {
  if (/未建档|未在平台建档/u.test(phrase)) return '设备未建档';
  if (/匹配为空|查不到|未找到|没有找到/u.test(phrase)) return '未查到设备';
  if (/不存在|没有序列号|没有该设备|没有设备|无此设备/u.test(phrase)) return '设备不存在';
  return '命中软失败表达';
};

const failureSentence = (conclusion: string): string => {
  if (conclusion === '设备未建档') return '设备或序列号不存在、未建档或查不到';
  if (conclusion === '设备不存在') return '设备不存在';
  if (conclusion === '未查到设备') return '未查到设备';
  return '';
};

const findFailure = (
  answer: string,
  preferred = '',
): { phrase: string; quote: string } => {
  const text = String(answer).replace(/\r\n/gu, '\n').trim();
  if (preferred && text.includes(preferred)) {
    return { phrase: preferred, quote: quoteFor(text, preferred) };
  }
  let best: { phrase: string; index: number } | null = null;
  for (const phrase of FAILURE_HINTS) {
    const index = text.indexOf(phrase);
    if (index >= 0 && (best === null || index < best.index)) {
      best = { phrase, index };
    }
  }
  if (best === null) return { phrase: '', quote: firstSentence(text) };
  return { phrase: best.phrase, quote: quoteFor(text, best.phrase) };
};

const isErrorEvidence = (reason: string): boolean =>
  reason.startsWith('命中错误证据词') || reason.startsWith('错误证据');

const errorWord = (reason: string): string => {
  if (reason.startsWith('命中错误证据词')) {
    return reason.replace(/^命中错误证据词[：:]?/u, '').trim();
  }
  return reason
    .replace(/^错误证据/u, '')
    .replace(/^[「“]/u, '')
    .replace(/[」”]$/u, '')
    .trim();
};

export const formatJudgmentReason = ({
  rule,
  reason,
  answer = '',
}: JudgmentReasonInput): string => {
  const raw = normalize(reason);
  if (!raw) return rule ? `${rule}：没有判定依据` : '';
  const base = stripAnswerSuffix(raw);
  const answerText = String(answer).replace(/\r\n/gu, '\n').trim();

  if (rule === 'R09' || base.startsWith('结构断言通过')) {
    const ids = assertionIds(base);
    if (ids.length > 0) {
      const evidence = ids.map((id) => assertionEvidence(id, answerText)).join('；');
      return `通过依据（结构校验）：${evidence}`;
    }
    return `${base}${base.includes('原句') ? '' : quoteSuffix(firstSentence(answerText))}`;
  }

  if (
    rule === 'R10'
    || base.startsWith('结构断言未全部满足')
    || base.startsWith('结构断言未满足')
  ) {
    const ids = assertionIds(base);
    if (ids.length > 0) {
      const details = ids.map(
        (id) => `${assertionName(id)}：${assertionFailure(id)}`,
      );
      return `结构断言未满足：${details.join('；')}${quoteSuffix(firstSentence(answerText))}`;
    }
    return `结构断言未满足：条件不满足${quoteSuffix(firstSentence(answerText))}`;
  }

  if (
    rule === 'R06'
    || base.startsWith('命中软失败表达')
    || base.startsWith('软失败')
    || isErrorEvidence(base)
  ) {
    if (isErrorEvidence(base)) {
      const word = errorWord(base);
      return `错误证据${word ? `「${word}」` : ''}${quoteSuffix(quoteFor(answerText, word))}`;
    }
    const preferred = base.match(/命中软失败表达[「“]([^」”]+)[」”]/u)?.[1] ?? '';
    const failure = findFailure(answerText, preferred);
    const phrase = failureSentence(failureConclusion(failure.phrase));
    const quote = failure.quote ? `；原文：“${failure.quote}”` : '';
    return phrase
      ? `失败原因：回答表示${phrase}，未完成查询${quote}`
      : `失败原因：回答未完成查询${quote}`;
  }

  if (rule === 'R05') return '回答正文为空，无法判定';
  if (rule === 'R03') {
    const detail = base.replace(/^执行态异常[：:]?/u, '').trim();
    return `执行异常：${detail || '未拿到有效回答'}`;
  }
  if (rule === 'R04') {
    const detail = base.replace(/^等待超时[：:]?/u, '').trim();
    return `等待超时：${detail || '未拿到有效回答'}`;
  }
  if (rule === 'R11') return '没有匹配到可用结构断言，无法自动判定';
  if (rule === 'R12') return '平台明确说明不支持该能力';
  if (rule === 'R18') {
    let detail = base;
    for (let depth = 0; depth < 3; depth += 1) {
      if (/^命中非设备域问答[：:]/u.test(detail)) {
        detail = detail.replace(/^命中非设备域问答[：:]\s*/u, '');
        continue;
      }
      const wrapped = detail.match(/^命中非设备域问答[（(]([^）)]*)[）)]/u);
      if (wrapped) {
        detail = wrapped[1].trim();
        continue;
      }
      break;
    }
    detail = detail.replace(/^非设备域问答命中\s*/u, '').trim();
    const subject = detail ? `（${detail}）` : '';
    const domainId = detail.match(/F\d{2}/u)?.[0] ?? '';
    const words = DOMAIN_WORDS[domainId] ?? FALLBACK_DOMAIN_WORDS;
    const domainWord = firstMatch(answerText, words);
    const quote = domainWord ? quoteFor(answerText, domainWord) : firstSentence(answerText);
    return `命中非设备域问答${subject}${quoteSuffix(quote)}`;
  }

  const receipt = firstMatch(answerText, RECEIPT_WORDS);
  const quote = receipt ? quoteFor(answerText, receipt) : firstSentence(answerText);
  const detail = base.replace(/^操作类/u, '').trim();
  return `${detail}${detail.includes('原句') ? '' : quoteSuffix(quote)}`;
};

const briefHit = (id: string, answer: string): string => {
  if (id === 'S01') {
    const match = answer.match(/\d+|[一二三四五六七八九十百千]+/u);
    return match ? quoteFor(answer, match[0]) : '';
  }
  const words = (ASSERTION_WORDS[id] ?? []).filter((word) => answer.includes(word));
  return words.slice(0, 3).join('、');
};

const briefCause = (phrase: string): string => {
  if (/未建档|不存在|没有序列号|没有该设备|没有设备|无此设备/u.test(phrase)) {
    return '设备未建档/不存在';
  }
  if (/匹配为空|查不到|未找到|没有找到/u.test(phrase)) return '查询无结果';
  return '未完成查询';
};

/** 运行结果表依据列的精简版；无法归类时返回 null，前端回退到完整文案 */
export const formatJudgmentReasonBrief = ({
  rule,
  reason,
  answer = '',
}: JudgmentReasonInput): TestJudgmentBrief | null => {
  const raw = normalize(reason);
  if (!raw) return null;
  const base = stripAnswerSuffix(raw);
  const answerText = String(answer).replace(/\r\n/gu, '\n').trim();

  if (
    rule === 'R09'
    || base.startsWith('结构断言通过')
    || base.startsWith('通过依据')
  ) {
    const ids = assertionIds(base);
    if (ids.length === 0) return null;
    return {
      kind: 'pass',
      parts: ids.map((id) => ({
        rule: id,
        definition: RULE_DEFINITIONS[id] ?? '',
        hit: briefHit(id, answerText),
      })),
      cause: '',
      quote: '',
    };
  }

  if (
    rule === 'R06'
    || base.startsWith('命中软失败表达')
    || base.startsWith('软失败')
  ) {
    const preferred = base.match(/命中软失败表达[「“]([^」”]+)[」”]/u)?.[1] ?? '';
    const failure = findFailure(answerText, preferred);
    return {
      kind: 'fail',
      parts: [],
      cause: briefCause(failure.phrase),
      quote: failure.quote,
    };
  }

  return null;
};
