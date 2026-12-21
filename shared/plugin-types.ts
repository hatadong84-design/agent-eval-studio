// ---- plugin:test_run_ai_review ----
// ============================================================
// 插件 test_run_ai_review (AI 复核) 的类型定义
// 由 get_plugin_ai_json 自动生成
// ============================================================

export type TestRunAiReviewInput = {
  /** 包含用例内容、回答原文、自动判定与证据摘要的测试运行文本 */
  test_run_text: string;
};

/**
 * const input: TestRunAiReviewInput = { test_run_text };
 * capabilityClient.load('test_run_ai_review').call<TestRunAiReviewOutput>('textToJson', input)
 * 直接返回此类型，无 .data 包装，直接解构使用：
 * const { reviewKind, verdict, reason, ... } = result;
 * 返回值形如：
 *   {"reviewKind":"示例文本","verdict":"示例文本","reason":"示例文本","confidence":"示例文本","quote":"示例文本","answerSummary":"示例文本","missing":"示例文本"}
 */
export type TestRunAiReviewOutput = {
  /** 复核分类，只能是 insufficient_facts / conflict / external_info 之一，非 review 时为空字符串 */
  reviewKind: string;
  /** 复核结论，只能是 pass / fail / review / not_applicable / unsupported / blocked_by_env 六个值之一 */
  verdict: string;
  /** 判定理由，1 句话，不超过 45 个汉字，直接说明缺什么/错在哪/为何符合 */
  reason: string;
  /** 判定置信度，只能是 high / medium / low 三个值之一 */
  confidence: string;
  /** 回答中最能支撑结论的原句，1 句话，不超过 50 个汉字，逐字取自回答原文 */
  quote: string;
  /** 可选，回答要点一句话概括，用于 API 和高置信校验 */
  answerSummary: string;
  /** 缺失的关键事实，verdict 为 review 时必填，非 review 时为空字符串 */
  missing: string;
};
// ---- end:test_run_ai_review ----

// ---- plugin:test_case_access_mode ----
// ============================================================
// 插件 test_case_access_mode (用例类型判定) 的类型定义
// 由 get_plugin_ai_json 自动生成
// ============================================================

export type TestCaseAccessModeInput = {
  /** 待判定的测试用例内容，包含判断口径说明 */
  case_text: string;
};

/**
 * const input: TestCaseAccessModeInput = { case_text };
 * capabilityClient.load('test_case_access_mode').call<TestCaseAccessModeOutput>('textToJson', input)
 * 直接返回此类型，无 .data 包装，直接解构使用：
 * const { accessMode, reason } = result;
 * 返回值形如：
 *   {"accessMode":"示例文本","reason":"示例文本"}
 */
export type TestCaseAccessModeOutput = {
  /** 访问模式，只能是 readonly 或 write */
  accessMode: string;
  /** 判断依据，一句中文说明 */
  reason: string;
};
// ---- end:test_case_access_mode ----

// ---- plugin:batch_summary_1 ----
// ============================================================
// 插件 batch_summary_1 (批次总结) 的类型定义
// 由 get_plugin_ai_json 自动生成
// ============================================================

export type BatchSummaryOneInput = {
  /** 测试批次汇总文本，包含批次统计（总数、通过、失败、不适用、执行异常、未执行）、失败用例清单（序号、用例摘要、失败原因）、上一批同口径通过率、批次安全级别等信息 */
  batch_data: string;
};

/**
 * const input: BatchSummaryOneInput = { batch_data };
 * capabilityClient.load('batch_summary_1').call<BatchSummaryOneOutput>('textToJson', input)
 * 直接返回此类型，无 .data 包装，直接解构使用：
 * const { top_issues, summary, highlights } = result;
 * 返回值形如：
 *   {"top_issues":[],"summary":"示例文本","highlights":[]}
 */
export type BatchSummaryOneOutput = {
  /** 最多3条主要问题，每条为不超过60字的字符串；没有问题时为空数组，items schema: {string} */
  top_issues: unknown[];
  /** 不超过200字的整段中文总结，说明本批整体结果、最需要关注的问题，以及与上一批相比是变好还是变差（没有上一批数据时不提对比） */
  summary: string;
  /** 2到3条关键结论，每条为不超过40字的字符串，items schema: {string} */
  highlights: unknown[];
};
// ---- end:batch_summary_1 ----

// ---- plugin:test_case_quality_check_1 ----
// ============================================================
// 插件 test_case_quality_check_1 (用例质检) 的类型定义
// 由 get_plugin_ai_json 自动生成
// ============================================================

export type TestCaseQualityCheckOneInput = {
  /** 包含用例内容、风险级别、证据模式、访问类型、是否已挂附件、是否已执行过的测试用例文本 */
  test_case_text: string;
};

/**
 * const input: TestCaseQualityCheckOneInput = { test_case_text };
 * capabilityClient.load('test_case_quality_check_1').call<TestCaseQualityCheckOneOutput>('textToJson', input)
 * 直接返回此类型，无 .data 包装，直接解构使用：
 * const { level, issue, suggestion } = result;
 * 返回值形如：
 *   {"level":"示例文本","issue":"示例文本","suggestion":"示例文本"}
 */
export type TestCaseQualityCheckOneOutput = {
  /** 质检等级，只能是 ok、warn、bad 三者之一。ok表示可直接执行且判定明确；warn表示能执行但存在模糊表述或证据不足；bad表示无法判定或描述缺失关键信息。 */
  level: string;
  /** 不超过120字的中文问题描述，简明指出用例存在的主要问题；如果level为ok，则输出空字符串。 */
  issue: string;
  /** 不超过150字的中文改写建议，给出具体可操作的改进方向；如果level为ok，则输出空字符串。 */
  suggestion: string;
};
// ---- end:test_case_quality_check_1 ----

// ---- plugin:test_failure_attribution_1 ----
// ============================================================
// 插件 test_failure_attribution_1 (失败归因) 的类型定义
// 由 get_plugin_ai_json 自动生成
// ============================================================

export type TestFailureAttributionOneInput = {
  /** 失败测试运行的完整文本，包含用例内容、回答原文、自动判定结论与理由、执行状态、执行错误、证据情况等信息 */
  failure_text: string;
};

/**
 * const input: TestFailureAttributionOneInput = { failure_text };
 * capabilityClient.load('test_failure_attribution_1').call<TestFailureAttributionOneOutput>('textToJson', input)
 * 直接返回此类型，无 .data 包装，直接解构使用：
 * const { confidence, category, summary, ... } = result;
 * 返回值形如：
 *   {"confidence":"示例文本","category":"示例文本","summary":"示例文本","suggestion":"示例文本"}
 */
export type TestFailureAttributionOneOutput = {
  /** 置信度，只能是 high、medium、low 之一 */
  confidence: string;
  /** 失败归因类别，只能是 site_defect、case_problem、env_problem、answer_missing、unknown 之一 */
  category: string;
  /** 一句不超过120字的中文结论，说明失败最可能的原因 */
  summary: string;
  /** 不超过150字的中文下一步建议，明确指出是修复站点、改写用例还是重跑 */
  suggestion: string;
};
// ---- end:test_failure_attribution_1 ----

// ---- plugin:ai_generate_test_case_1 ----
// ============================================================
// 插件 ai_generate_test_case_1 (AI 生成用例) 的类型定义
// 由 get_plugin_ai_json 自动生成
// ============================================================

export type AiGenerateTestCaseOneInput = {
  /** 覆盖统计、覆盖较少能力、现有用例摘要、生成条数与约束的完整提示词 */
  generation_input: string;
};

/**
 * const input: AiGenerateTestCaseOneInput = { generation_input };
 * capabilityClient.load('ai_generate_test_case_1').call<AiGenerateTestCaseOneOutput>('textToJson', input)
 * 直接返回此类型，无 .data 包装，直接解构使用：
 * const { cases } = result;
 * 返回值形如：
 *   {"cases":[]}
 */
export type AiGenerateTestCaseOneOutput = {
  /** 测试用例候选列表，items schema: {content: string(用例指令文本), capability: string(业务能力，必须来自给定白名单), category: string(用例分类，必须来自给定白名单), riskLevel: string(风险级别，仅允许 Q 或 B), evidenceMode: string(取证模式，枚举值：none/half/full), accessMode: string(访问模式，枚举值：只读/写入), instrType: string(指令类型), note: string(覆盖理由)} */
  cases: unknown[];
};
// ---- end:ai_generate_test_case_1 ----

// ---- plugin:test_case_module_classification_1 ----
// ============================================================
// 插件 test_case_module_classification_1 (用例模块判定) 的类型定义
// 由 get_plugin_ai_json 自动生成
// ============================================================

export type TestCaseModuleClassificationOneInput = {
  /** 用例指令原文 */
  case_text: string;
  /** 该用例已有的业务能力标签（可空字符串） */
  capability?: string;
  /** 原分类，如信息查询/操作控制（可空字符串） */
  category?: string;
};

/**
 * const input: TestCaseModuleClassificationOneInput = { case_text, capability, category };
 * capabilityClient.load('test_case_module_classification_1').call<TestCaseModuleClassificationOneOutput>('textToJson', input)
 * 直接返回此类型，无 .data 包装，直接解构使用：
 * const { confidence, reason, module } = result;
 * 返回值形如：
 *   {"confidence":0,"reason":"示例文本","module":"示例文本"}
 */
export type TestCaseModuleClassificationOneOutput = {
  /** 置信度，0到1之间的数值 */
  confidence: number;
  /** 判定依据，不超过50字 */
  reason: string;
  /** 功能模块，必须是以下枚举之一：device / lighting / energy / environment / knowledge / multimodal / overview / unclassified */
  module: string;
};
// ---- end:test_case_module_classification_1 ----