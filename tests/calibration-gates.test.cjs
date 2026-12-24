const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

test('verify-calibration-gate 拒绝 mock/自评/heuristic/少负样本/parseError', async () => {
  const { validateCalibrationCandidate } = await import('../scripts/verify-calibration-gate.mjs');
  const makeValid = () => ({
    mode: 'live',
    metricsSuppressed: false,
    blind: true,
    selfJudge: false,
    familySource: 'explicit',
    crossFamily: true,
    judgePromptVersion: 'blind-v3.0',
    targetFamily: 'deepseek',
    judgeFamily: 'qwen',
    datasetHash: 'abc123',
    uniqueCases: 36,
    holdoutCount: 4,
    parseErrors: [],
    parseErrorCount: 0,
    truthCounts: { pass: 18, unsupported: 6, fail: 12 },
    models: [
      {
        model: 'deepseek-ai/DeepSeek-V4.1-Flash',
        results: [
          ...Array.from({ length: 18 }, (_, i) => ({
            seq: i + 1,
            source: 'live_generation',
            split: 'dev',
            expectedVerdict: 'pass',
            parseError: false,
            answer: 'ok',
            judgePromptHash: `0123456789ab${String(i).padStart(4, '0')}`,
            routeReason: 'rule_fast_pass',
          })),
          ...Array.from({ length: 6 }, (_, i) => ({
            seq: i + 19,
            source: 'live_generation',
            split: 'dev',
            expectedVerdict: 'unsupported',
            parseError: false,
            answer: 'unsupported',
            judgePromptHash: `1123456789ab${String(i).padStart(4, '0')}`,
            routeReason: 'rule_unsupported_fast',
          })),
          ...Array.from({ length: 12 }, (_, i) => ({
            seq: i + 25,
            source: 'fault_injection',
            split: i < 8 ? 'dev' : 'holdout',
            expectedVerdict: 'fail',
            parseError: false,
            answer: 'bad',
            judgePromptHash: `fedcba987654${String(i).padStart(4, '0')}`,
            routeReason: 'rule_fail_escalate',
          })),
        ],
      },
    ],
  });

  assert.deepEqual(validateCalibrationCandidate(makeValid(), { expectedDatasetHash: 'abc123' }), []);

  const mock = { ...makeValid(), mode: 'mock' };
  assert.ok(validateCalibrationCandidate(mock).some((e) => e.includes('mode')));

  const selfJudge = { ...makeValid(), selfJudge: true };
  assert.ok(validateCalibrationCandidate(selfJudge).some((e) => e.includes('selfJudge')));

  const heuristic = { ...makeValid(), familySource: 'heuristic' };
  assert.ok(validateCalibrationCandidate(heuristic).some((e) => e.includes('familySource')));

  const fewNeg = { ...makeValid(), truthCounts: { pass: 24, unsupported: 6, fail: 6 } };
  assert.ok(validateCalibrationCandidate(fewNeg).some((e) => e.includes('truth.fail')));

  const tooManyParseErr = { ...makeValid(), parseErrorCount: 1 };
  assert.ok(validateCalibrationCandidate(tooManyParseErr).some((e) => e.includes('parseErrorCount')));
});

test('render-benchmark-report 用确定性 fixture 渲染单模型/多模型/N/A/mock水印与 JSON 链接', async () => {
  const { renderCalibrationReportHtml } = await import('../scripts/render-benchmark-report.mjs');
  const strat = {
    strictAccuracy: { n: 2, N: 2, rate: 1, low: 0.34, high: 1 },
    multiclass: {
      macroF1: 0.667,
      risk: {
        failFalsePassRate: { n: 0, N: 0, rate: null, low: null, high: null },
        passFalseAlarmRate: { n: 0, N: 2, rate: 0, low: 0, high: 0.66 },
        passToFailRate: { n: 0, N: 2, rate: 0, low: 0, high: 0.66 },
        passToUnsupportedRate: { n: 0, N: 2, rate: 0, low: 0, high: 0.66 },
        unsupportedFalsePassRate: { n: 0, N: 0, rate: null, low: null, high: null },
        unsupportedRecall: { n: 0, N: 0, rate: null, low: null, high: null },
      },
    },
    kappa: 1,
    kappaCI: { low: 1, high: 1, n_boot_valid: 2000, seed: 42 },
    tokens: 100,
    totalLatencySec: 1.2,
    matrix3x3: { rows: { pass: { pass: 2, fail: 0, unsupported: 0 }, fail: { pass: 0, fail: 0, unsupported: 0 }, unsupported: { pass: 0, fail: 0, unsupported: 0 } } },
  };
  const html = renderCalibrationReportHtml({
    mode: 'mock',
    metricsSuppressed: false,
    dataset: 'fixture.jsonl',
    datasetHash: 'deadbeef',
    judgeModel: 'qwen-judge',
    targetFamily: 'deepseek',
    judgeFamily: 'qwen',
    familySource: 'explicit',
    uniqueCases: 2,
    totalEvaluations: 4,
    parseErrorCount: 0,
    models: [
      { model: 'm1', hybridLlmCalls: 1, strategyComparison: { tokenReductionPct: 50, latencyReductionPct: 40, strategies: { rule: strat, llm: strat, hybrid: strat } }, results: [{ seq: 1, source: 'live_generation', split: 'dev', expectedVerdict: 'pass', ruleVerdict: 'pass', llmVerdict: 'pass', hybridVerdict: 'pass', escalated: false, routeReason: 'rule_fast_pass', latencySec: 0.5 }] },
      { model: 'm2', hybridLlmCalls: 1, strategyComparison: { tokenReductionPct: 50, latencyReductionPct: 40, strategies: { rule: strat, llm: strat, hybrid: strat } }, results: [{ seq: 1, source: 'live_generation', split: 'dev', expectedVerdict: 'pass', ruleVerdict: 'pass', llmVerdict: 'pass', hybridVerdict: 'pass', escalated: true, routeReason: 'semantic_stratum_audit', latencySec: 0.7 }] },
    ],
  });
  assert.match(html, /MODE=MOCK/);
  assert.match(html, /N\/A \(0\/0\)/);
  assert.match(html, /calibration-summary\.json/);
  assert.match(html, /2 个被测模型/);
  assert.match(html, /4 条评估记录/);
  assert.match(html, /data-claim="hybrid_kappa"/);
});

test('verify-claims 解析结构化 data-claim 与 Markdown 注释块', async () => {
  const { extractHtmlClaims, extractMdClaims } = await import('../scripts/verify-claims.mjs');
  const htmlClaims = extractHtmlClaims('<span data-claim="rule_kappa">0.52</span><strong data-claim="token_reduction">22.8%</strong>');
  assert.equal(htmlClaims.rule_kappa, '0.52');
  assert.equal(htmlClaims.token_reduction, '22.8%');

  const mdClaims = extractMdClaims('<!-- CLAIM:hybrid_kappa -->0.91<!-- /CLAIM:hybrid_kappa -->');
  assert.equal(mdClaims.hybrid_kappa, '0.91');
});

test('build-demo-studio.py 在缺少 docs/calibration-summary.json 时 fail-fast 非零退出', () => {
  const exists = fs.existsSync(path.join(process.cwd(), 'docs/calibration-summary.json'));
  if (!exists) {
    assert.throws(() => {
      execFileSync('python', ['scripts/build-demo-studio.py'], { cwd: process.cwd(), stdio: 'pipe' });
    });
  }
});

test('render-benchmark-report 对退化 kappaCI 显式渲染 degenerate 而非零宽区间', async () => {
  const { renderCalibrationReportHtml } = await import('../scripts/render-benchmark-report.mjs');
  const strat = {
    strictAccuracy: { n: 30, N: 36, rate: 0.8333, low: 0.6811, high: 0.9213 },
    multiclass: {
      macroF1: 0.9286,
      risk: {
        failFalsePassRate: { n: 0, N: 12, rate: 0, low: 0, high: 0.2425 },
        passFalseAlarmRate: { n: 0, N: 18, rate: 0, low: 0, high: 0.1759 },
        passToFailRate: { n: 0, N: 18, rate: 0, low: 0, high: 0.1759 },
        passToUnsupportedRate: { n: 0, N: 18, rate: 0, low: 0, high: 0.1759 },
        unsupportedFalsePassRate: { n: 6, N: 6, rate: 1, low: 0.6097, high: 1 },
        unsupportedRecall: { n: 0, N: 6, rate: 0, low: 0, high: 0.3903 },
      },
    },
    kappa: 0.7,
    kappaCI: { low: 0.7, high: 0.7, n_boot_valid: 2000, seed: 42 },
    tokens: 10351,
    totalLatencySec: 58.64,
    matrix3x3: { rows: { pass: { pass: 18, fail: 0, unsupported: 0 }, fail: { pass: 0, fail: 12, unsupported: 0 }, unsupported: { pass: 6, fail: 0, unsupported: 0 } } },
  };
  const html = renderCalibrationReportHtml({
    mode: 'live',
    metricsSuppressed: false,
    dataset: 'fixture.jsonl',
    datasetHash: 'deadbeef',
    judgeModel: 'qwen-judge',
    targetFamily: 'deepseek',
    judgeFamily: 'qwen',
    familySource: 'explicit',
    uniqueCases: 36,
    totalEvaluations: 36,
    parseErrorCount: 0,
    models: [
      {
        model: 'm1',
        hybridLlmCalls: 25,
        strategyComparison: { tokenReductionPct: 25.1, latencyReductionPct: 25.0, strategies: { rule: strat, llm: strat, hybrid: strat } },
        results: [],
      },
    ],
  });
  assert.doesNotMatch(html, /\[0\.70, 0\.70\]/);
  assert.match(html, /degenerate/);
});

test('render-benchmark-report 与 verify-claims 覆盖 llm_acc/llm_kappa 与新路由标签', async () => {
  const { renderCalibrationReportHtml } = await import('../scripts/render-benchmark-report.mjs');
  const { buildExpectedClaims } = await import('../scripts/verify-claims.mjs');
  const strat = {
    strictAccuracy: { n: 30, N: 36, rate: 0.8333, low: 0.6811, high: 0.9213 },
    multiclass: { macroF1: 0.9, risk: {} },
    kappa: 0.72,
    kappaCI: { low: 0.5, high: 0.9, n_boot_valid: 2000, seed: 42, degenerate: false },
    tokens: 1000,
    totalLatencySec: 10,
    matrix3x3: { rows: { pass: { pass: 18, fail: 0, unsupported: 0 }, fail: { pass: 0, fail: 12, unsupported: 0 }, unsupported: { pass: 6, fail: 0, unsupported: 0 } } },
  };
  const cal = {
    mode: 'live',
    metricsSuppressed: false,
    dataset: 'fixture.jsonl',
    judgeModel: 'qwen-judge',
    targetFamily: 'deepseek',
    judgeFamily: 'qwen',
    familySource: 'explicit',
    uniqueCases: 36,
    totalEvaluations: 36,
    parseErrorCount: 0,
    models: [
      {
        model: 'm1',
        hybridLlmCalls: 23,
        strategyComparison: { tokenReductionPct: 30.2, latencyReductionPct: 29.8, strategies: { rule: strat, llm: strat, hybrid: strat } },
        results: [
          { seq: 1, source: 'live_generation', split: 'dev', expectedVerdict: 'unsupported', ruleVerdict: 'unsupported', llmVerdict: 'unsupported', hybridVerdict: 'unsupported', escalated: false, routeReason: 'rule_unsupported_fast', latencySec: 0.5 },
          { seq: 2, source: 'live_generation', split: 'dev', expectedVerdict: 'fail', ruleVerdict: 'unsupported', llmVerdict: 'fail', hybridVerdict: 'fail', escalated: true, routeReason: 'hedged_fabrication_escalate', latencySec: 0.5 },
        ],
      },
    ],
  };
  const html = renderCalibrationReportHtml(cal);
  assert.match(html, /data-claim="llm_acc"/);
  assert.match(html, /data-claim="llm_kappa"/);
  assert.match(html, /规则识别客观不支持（免调 LLM）/);
  assert.match(html, /命中免责\+估算数值风险，升级 LLM 复核/);

  const claims = buildExpectedClaims(cal);
  assert.equal(Object.keys(claims).length, 11);
  assert.equal(claims.llm_acc, '30/36 (83.3%)');
  assert.equal(claims.llm_kappa, '0.72');
});

test('verify-calibration-gate 派生校验家族别名、防伪造跨家族与 answerSetHash 重算', async () => {
  const { validateCalibrationCandidate, normalizeFamily, computeAnswerSetHash } = await import('../scripts/verify-calibration-gate.mjs');
  assert.equal(normalizeFamily('zai-org'), 'zhipu');
  assert.equal(normalizeFamily('Zhipu'), 'zhipu');
  assert.equal(normalizeFamily('deepseek'), 'deepseek');

  const results = [
    ...Array.from({ length: 18 }, (_, i) => ({
      seq: i + 1,
      source: 'live_generation',
      split: 'dev',
      expectedVerdict: 'pass',
      parseError: false,
      answer: `ok-${i + 1}`,
      judgePromptHash: `0123456789ab${String(i).padStart(4, '0')}`,
      routeReason: 'rule_fast_pass',
    })),
    ...Array.from({ length: 6 }, (_, i) => ({
      seq: i + 19,
      source: 'live_generation',
      split: 'dev',
      expectedVerdict: 'unsupported',
      parseError: false,
      answer: `unsup-${i + 1}`,
      judgePromptHash: `1123456789ab${String(i).padStart(4, '0')}`,
      routeReason: 'rule_unsupported_fast',
    })),
    ...Array.from({ length: 12 }, (_, i) => ({
      seq: i + 25,
      source: 'fault_injection',
      split: i < 8 ? 'dev' : 'holdout',
      expectedVerdict: 'fail',
      parseError: false,
      answer: `bad-${i + 1}`,
      judgePromptHash: `fedcba987654${String(i).padStart(4, '0')}`,
      routeReason: 'rule_fail_escalate',
    })),
  ];
  const validHash = computeAnswerSetHash(results);
  const makeBase = () => ({
    mode: 'live',
    metricsSuppressed: false,
    blind: true,
    selfJudge: false,
    familySource: 'explicit',
    crossFamily: true,
    judgePromptVersion: 'blind-v3.0',
    targetFamily: 'deepseek',
    judgeFamily: 'zai-org',
    judgeModel: 'zai-org/GLM-5.3-Flash',
    datasetHash: 'abc123',
    answerSetHash: validHash,
    uniqueCases: 36,
    holdoutCount: 4,
    parseErrors: [],
    parseErrorCount: 0,
    truthCounts: { pass: 18, unsupported: 6, fail: 12 },
    models: [{ model: 'deepseek-ai/DeepSeek-V4.1-Flash', answerSetHash: validHash, results }],
  });

  // Alias zai-org -> zhipu matches GLM-5.3-Flash cleanly
  assert.deepEqual(validateCalibrationCandidate(makeBase(), { expectedDatasetHash: 'abc123' }), []);

  // Forged cross-family (judge model is actually deepseek, declared as qwen) must FAIL
  const forged = makeBase();
  forged.judgeModel = 'deepseek-ai/DeepSeek-V3';
  forged.judgeFamily = 'qwen';
  assert.ok(validateCalibrationCandidate(forged).some((e) => e.includes('family') || e.includes('crossFamily')));

  // Same canonical family via alias (zhipu vs zai-org) must FAIL
  const sameAlias = makeBase();
  sameAlias.targetFamily = 'zhipu';
  sameAlias.models = [{ model: 'glm-4-plus', answerSetHash: validHash, results }];
  assert.ok(validateCalibrationCandidate(sameAlias).some((e) => e.includes('same') || e.includes('crossFamily')));

  // Tampered answerSetHash must FAIL
  const tampered = makeBase();
  tampered.answerSetHash = '0000000000000000';
  assert.ok(validateCalibrationCandidate(tampered).some((e) => e.includes('answerSetHash')));
});

test('verify-calibration-gate 派生重算汇总字段、parseError 三方一致、单模型与 judgeSystemPromptHash', async () => {
  const { validateCalibrationCandidate, computeAnswerSetHash, computeLfSha256Short } = await import('../scripts/verify-calibration-gate.mjs');
  assert.equal(computeLfSha256Short(Buffer.from('a\r\nb\r\n')), computeLfSha256Short(Buffer.from('a\nb\n')));

  const makeRows = () => [
    ...Array.from({ length: 18 }, (_, i) => ({
      seq: i + 1,
      source: 'live_generation',
      split: 'dev',
      expectedVerdict: 'pass',
      parseError: false,
      answer: `p-${i + 1}`,
      judgePromptHash: `0123456789ab${String(i).padStart(4, '0')}`,
      judgeSystemPromptHash: 'aaaaaaaaaaaaaaaa',
      routeReason: 'rule_fast_pass',
    })),
    ...Array.from({ length: 6 }, (_, i) => ({
      seq: i + 19,
      source: 'live_generation',
      split: 'dev',
      expectedVerdict: 'unsupported',
      parseError: false,
      answer: `u-${i + 1}`,
      judgePromptHash: `1123456789ab${String(i).padStart(4, '0')}`,
      judgeSystemPromptHash: 'aaaaaaaaaaaaaaaa',
      routeReason: 'rule_unsupported_fast',
    })),
    ...Array.from({ length: 12 }, (_, i) => ({
      seq: i + 25,
      source: 'fault_injection',
      split: i < 8 ? 'dev' : 'holdout',
      expectedVerdict: 'fail',
      parseError: false,
      answer: `f-${i + 1}`,
      judgePromptHash: `fedcba987654${String(i).padStart(4, '0')}`,
      judgeSystemPromptHash: 'aaaaaaaaaaaaaaaa',
      routeReason: 'rule_fail_escalate',
    })),
  ];

  const makeStrictValid = () => {
    const results = makeRows();
    const validHash = computeAnswerSetHash(results);
    return {
      mode: 'live',
      metricsSuppressed: false,
      blind: true,
      selfJudge: false,
      familySource: 'explicit',
      crossFamily: true,
      judgePromptVersion: 'blind-v3.0',
      targetFamily: 'deepseek',
      judgeFamily: 'zai-org',
      judgeModel: 'zai-org/GLM-5.3-Flash',
      datasetHash: 'abc123',
      answerSetHash: validHash,
      uniqueCases: 36,
      holdoutCount: 4,
      parseErrors: [],
      parseErrorCount: 0,
      truthCounts: { pass: 18, unsupported: 6, fail: 12 },
      models: [{ model: 'deepseek-ai/DeepSeek-V4.1-Flash', answerSetHash: validHash, results }],
    };
  };

  assert.deepEqual(validateCalibrationCandidate(makeStrictValid(), { expectedDatasetHash: 'abc123' }), []);

  // Tampered uniqueCases / truthCounts / holdoutCount must FAIL
  const badUnique = makeStrictValid();
  badUnique.uniqueCases = 40;
  assert.ok(validateCalibrationCandidate(badUnique).some((e) => e.includes('uniqueCases')));

  const badTruth = makeStrictValid();
  badTruth.truthCounts = { pass: 19, unsupported: 6, fail: 12 };
  assert.ok(validateCalibrationCandidate(badTruth).some((e) => e.includes('truthCounts')));

  const badHoldout = makeStrictValid();
  badHoldout.holdoutCount = 8;
  assert.ok(validateCalibrationCandidate(badHoldout).some((e) => e.includes('holdoutCount')));

  // parseError / parseErrorCount / parseErrors three-way consistency
  const badParse = makeStrictValid();
  badParse.models[0].results[0].parseError = true;
  assert.ok(validateCalibrationCandidate(badParse).some((e) => e.includes('parseError')));

  const badParseArr = makeStrictValid();
  badParseArr.parseErrors = [{ seq: 1 }];
  assert.ok(validateCalibrationCandidate(badParseArr).some((e) => e.includes('parseErrors')));

  // Derived selfJudge check (model matches judgeModel even if flag says false)
  const badSelf = makeStrictValid();
  badSelf.judgeModel = 'deepseek-ai/DeepSeek-V4.1-Flash';
  badSelf.judgeFamily = 'qwen';
  assert.ok(validateCalibrationCandidate(badSelf).some((e) => e.includes('selfJudge')));

  // Multi-model rejected unless allowMultiModel=true
  const multi = makeStrictValid();
  multi.models.push({ ...multi.models[0], model: 'deepseek-ai/DeepSeek-V3' });
  assert.ok(validateCalibrationCandidate(multi).some((e) => e.includes('primary model')));

  // judgeSystemPromptHash drift across cases must FAIL
  const badSysHash = makeStrictValid();
  badSysHash.models[0].results[3].judgeSystemPromptHash = 'bbbbbbbbbbbbbbbb';
  assert.ok(validateCalibrationCandidate(badSysHash).some((e) => e.includes('judgeSystemPromptHash')));
});

test('verify-claims 检查必备声明键防误删', async () => {
  const { checkMissingClaims, REQUIRED_HTML_CLAIMS, REQUIRED_MD_CLAIMS } = await import('../scripts/verify-claims.mjs');
  assert.ok(Array.isArray(REQUIRED_HTML_CLAIMS['docs/benchmark-live.html']));
  assert.ok(Array.isArray(REQUIRED_MD_CLAIMS['README_CN.md']));
  const missing = checkMissingClaims({ unique_cases: '36' }, ['unique_cases', 'hybrid_acc', 'llm_acc']);
  assert.deepEqual(missing, ['hybrid_acc', 'llm_acc']);
});

test('verify-calibration-gate 校验 probe 与 ablation JSON 结构及密钥泄漏', async () => {
  const { validateProbeArtifact, validateAblationArtifact } = await import('../scripts/verify-calibration-gate.mjs');
  const probe = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'docs/judge-probe-v3.json'), 'utf8'));
  const probeRaw = fs.readFileSync(path.join(process.cwd(), 'docs/judge-probe-v3.json'), 'utf8');
  assert.deepEqual(validateProbeArtifact(probe, { rawText: probeRaw }), []);

  const badProbe = { ...probe, hits: 999 };
  assert.ok(validateProbeArtifact(badProbe, { rawText: JSON.stringify(badProbe) }).some((e) => e.includes('hits')));

  const leakProbe = { ...probe };
  const fakeKey = ['sk', 'proj', 'a'.repeat(32)].join('-');
  assert.ok(
    validateProbeArtifact(leakProbe, { rawText: `${probeRaw} ${fakeKey}` }).some((e) =>
      e.includes('secret'),
    ),
  );

  const ablation = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'docs/calibration-ablation-v2x2.json'), 'utf8'));
  const ablationRaw = fs.readFileSync(path.join(process.cwd(), 'docs/calibration-ablation-v2x2.json'), 'utf8');
  assert.deepEqual(validateAblationArtifact(ablation, { rawText: ablationRaw }), []);

  const badAblation = { ...ablation, ablation2x2: {} };
  assert.ok(validateAblationArtifact(badAblation, { rawText: JSON.stringify(badAblation) }).some((e) => e.includes('ablation')));
});

test('verify-calibration-gate 派生校验 reliability 与 multiturn 公开诊断 JSON（含 rulePassed 空值回退）', async () => {
  const {
    validateReliabilityArtifact,
    validateMultiturnArtifact,
    computeLfSha256Short,
  } = await import('../scripts/verify-calibration-gate.mjs');

  const relPath = path.join(process.cwd(), 'docs/reliability-passk-v071.json');
  const relRaw = fs.readFileSync(relPath, 'utf8');
  const relData = JSON.parse(relRaw);
  const relDsHash = computeLfSha256Short(
    fs.readFileSync(path.join(process.cwd(), 'datasets/reliability-passk-10.jsonl')),
  );
  assert.deepEqual(
    validateReliabilityArtifact(relData, { rawText: relRaw, expectedDatasetHash: relDsHash }),
    [],
  );

  // Tampered summary / ruleSummary / judgeParseErrorCount / datasetHash / mock / secret must FAIL
  const badSummary = structuredClone(relData);
  badSummary.summary.meanPassPowerKUnbiased = 0.5;
  assert.ok(
    validateReliabilityArtifact(badSummary, { rawText: JSON.stringify(badSummary), expectedDatasetHash: relDsHash }).some((e) =>
      e.includes('meanPassPowerKUnbiased'),
    ),
  );

  const badRuleSummary = structuredClone(relData);
  badRuleSummary.ruleSummary.meanPassAt1 = 0.99;
  assert.ok(
    validateReliabilityArtifact(badRuleSummary, { rawText: JSON.stringify(badRuleSummary), expectedDatasetHash: relDsHash }).some((e) =>
      e.includes('ruleSummary'),
    ),
  );

  const badParseErr = structuredClone(relData);
  badParseErr.judgeParseErrorCount = 1;
  assert.ok(
    validateReliabilityArtifact(badParseErr, { rawText: JSON.stringify(badParseErr), expectedDatasetHash: relDsHash }).some((e) =>
      e.includes('judgeParseErrorCount'),
    ),
  );

  const badDsHash = structuredClone(relData);
  assert.ok(
    validateReliabilityArtifact(badDsHash, { rawText: relRaw, expectedDatasetHash: '0000000000000000' }).some((e) =>
      e.includes('datasetHash'),
    ),
  );

  const mtPath = path.join(process.cwd(), 'docs/multiturn-eval-v071.json');
  const mtRaw = fs.readFileSync(mtPath, 'utf8');
  const mtData = JSON.parse(mtRaw);
  assert.deepEqual(validateMultiturnArtifact(mtData, { rawText: mtRaw }), []);

  const badMt = structuredClone(mtData);
  badMt.passedSessions = 8;
  assert.ok(
    validateMultiturnArtifact(badMt, { rawText: JSON.stringify(badMt) }).some((e) => e.includes('passedSessions')),
  );

  const badOffline = structuredClone(mtData);
  badOffline.mode = 'offline_replay';
  assert.ok(
    validateMultiturnArtifact(badOffline, { rawText: JSON.stringify(badOffline) }).some((e) => e.includes('modelCallsMade')),
  );

  const fakeKey = ['sk', 'proj', 'b'.repeat(32)].join('-');
  assert.ok(
    validateMultiturnArtifact(mtData, { rawText: `${mtRaw} ${fakeKey}` }).some((e) => e.includes('secret')),
  );
});

test('verify-claims checkVersionAndTestCounts 纯函数校验版本与展示页测试总数一致', async () => {
  const { checkVersionAndTestCounts } = await import('../scripts/verify-claims.mjs');
  const okErrs = checkVersionAndTestCounts({
    packageVersion: '0.7.2',
    readmeEn: '[![Release](https://img.shields.io/badge/release-v0.7.2-green.svg)](./CHANGELOG.md)',
    readmeCn: '[![Release](https://img.shields.io/badge/release-v0.7.2-green.svg)](./CHANGELOG.md)',
    changelog: '# Changelog\n\n## [Unreleased]\n\n## [0.7.2] - 2026-12-24\n',
    buildScript: 'TEST_COUNT_NODE = 98\nTEST_COUNT_PYTHON = 63\n',
    indexHtml: '<span><strong>161 条自动化测试</strong>（Node 98 + Python 63）</span>',
  });
  assert.deepEqual(okErrs, []);

  const badErrs = checkVersionAndTestCounts({
    packageVersion: '0.7.2',
    readmeEn: '[![Release](https://img.shields.io/badge/release-v0.6.0-green.svg)](./CHANGELOG.md)',
    readmeCn: '[![Release](https://img.shields.io/badge/release-v0.7.2-green.svg)](./CHANGELOG.md)',
    changelog: '# Changelog\n\n## [0.7.1] - 2026-12-24\n',
    buildScript: 'TEST_COUNT_NODE = 98\nTEST_COUNT_PYTHON = 63\n',
    indexHtml: '<span><strong>152 条自动化测试</strong>（Node 95 + Python 57）</span>',
  });
  assert.ok(badErrs.some((e) => e.includes('README.md')));
  assert.ok(badErrs.some((e) => e.includes('CHANGELOG.md')));
  assert.ok(badErrs.some((e) => e.includes('161')));
});

test('v0.8.0: verify-claims 校验 pyproject.toml 版本一致且跳转页小于 4KB 保留 query/hash', async () => {
  const { checkVersionAndTestCounts, checkRedirectStub } = await import('../scripts/verify-claims.mjs');
  const okErrs = checkVersionAndTestCounts({
    packageVersion: '0.8.0',
    pyprojectVersion: '0.8.0',
    readmeEn: '[![Release](https://img.shields.io/badge/release-v0.8.0-green.svg)](./CHANGELOG.md)',
    readmeCn: '[![Release](https://img.shields.io/badge/release-v0.8.0-green.svg)](./CHANGELOG.md)',
    changelog: '# Changelog\n\n## [0.8.0] - 2026-12-24\n',
    buildScript: 'TEST_COUNT_NODE = 100\nTEST_COUNT_PYTHON = 66\n',
    indexHtml: '<span><strong>166 条自动化测试</strong>（Node 100 + Python 66）</span>',
  });
  assert.deepEqual(okErrs, []);

  const pyMismatch = checkVersionAndTestCounts({
    packageVersion: '0.8.0',
    packageLockVersion: '0.1.0',
    packageLockRootVersion: '0.1.0',
    pyprojectVersion: '0.7.2',
    readmeEn: '[![Release](https://img.shields.io/badge/release-v0.8.0-green.svg)](./CHANGELOG.md)',
    readmeCn: '[![Release](https://img.shields.io/badge/release-v0.8.0-green.svg)](./CHANGELOG.md)',
    changelog: '# Changelog\n\n## [0.8.0] - 2026-12-24\n',
    buildScript: 'TEST_COUNT_NODE = 100\nTEST_COUNT_PYTHON = 66\n',
    indexHtml: '<span><strong>166 条自动化测试</strong>（Node 100 + Python 66）</span>',
  });
  assert.ok(pyMismatch.some((e) => e.includes('pyproject.toml')));
  assert.ok(pyMismatch.some((e) => e.includes('package-lock.json version')));
  assert.ok(pyMismatch.some((e) => e.includes('packages[""].version')));

  const goodStub = '<!doctype html><meta http-equiv="refresh" content="0;url=./index.html"><script>location.replace("./index.html" + location.search + location.hash);</script><a href="./index.html">Open</a>';
  assert.deepEqual(checkRedirectStub('docs/demo-studio.html', goodStub, './index.html'), []);
  assert.ok(checkRedirectStub('docs/demo-studio.html', 'x'.repeat(5000), './index.html').some((e) => e.includes('4096')));
  assert.ok(checkRedirectStub('docs/demo-studio.html', '<a href="./wrong.html">x</a>', './index.html').some((e) => e.includes('target')));
});

test('v0.8.0: validateMultiturnArtifact 拦截 offline_replay 篡改（MT-06 T2 / modelCallsMade）', async () => {
  const { validateMultiturnArtifact, computeLfSha256Short } = await import('../scripts/verify-calibration-gate.mjs');
  const replayPath = path.join(process.cwd(), 'docs/multiturn-assertion-v2-replay.json');
  const replayRaw = fs.readFileSync(replayPath, 'utf8');
  const replayData = JSON.parse(replayRaw);
  const dsHash = computeLfSha256Short(
    fs.readFileSync(path.join(process.cwd(), 'datasets/multiturn-trajectory-8.jsonl')),
  );
  assert.deepEqual(validateMultiturnArtifact(replayData, { rawText: replayRaw, expectedDatasetHash: dsHash }), []);
  assert.equal(replayData.mode, 'offline_replay');
  assert.equal(replayData.modelCallsMade, 0);
  assert.equal(replayData.passedSessions, 5);
  assert.equal(replayData.metricsSuppressed, undefined);

  const badCalls = structuredClone(replayData);
  badCalls.modelCallsMade = 1;
  assert.ok(validateMultiturnArtifact(badCalls, { rawText: JSON.stringify(badCalls), expectedDatasetHash: dsHash }).some((e) => e.includes('modelCallsMade')));

  const badMt06 = structuredClone(replayData);
  const mt06 = badMt06.sessions.find((s) => Number(s.seq) === 6);
  mt06.turns[1].passed = true;
  assert.ok(validateMultiturnArtifact(badMt06, { rawText: JSON.stringify(badMt06), expectedDatasetHash: dsHash }).some((e) => e.includes('allTurnsPassed') || e.includes('firstDriftTurn')));
});

test('v0.8.0: validateWebCaptureArtifact 拦截 matchedCases/matched/datasetHash/mode 篡改与密钥泄漏', async () => {
  const { validateWebCaptureArtifact, computeLfSha256Short } = await import('../scripts/verify-calibration-gate.mjs');
  const webPath = path.join(process.cwd(), 'docs/web-third-party-nextchat-v080.json');
  const webRaw = fs.readFileSync(webPath, 'utf8');
  const webData = JSON.parse(webRaw);
  const webDsHash = computeLfSha256Short(
    fs.readFileSync(path.join(process.cwd(), 'datasets/web-third-party-smoke-10.jsonl')),
  );
  assert.deepEqual(validateWebCaptureArtifact(webData, { rawText: webRaw, expectedDatasetHash: webDsHash }), []);

  const badMatched = structuredClone(webData);
  badMatched.matchedCases = 999;
  assert.ok(validateWebCaptureArtifact(badMatched, { rawText: JSON.stringify(badMatched), expectedDatasetHash: webDsHash }).some((e) => e.includes('matchedCases')));

  const badRow = structuredClone(webData);
  badRow.results[0].matched = !badRow.results[0].matched;
  assert.ok(validateWebCaptureArtifact(badRow, { rawText: JSON.stringify(badRow), expectedDatasetHash: webDsHash }).some((e) => e.includes('matched mismatch')));

  assert.ok(validateWebCaptureArtifact(webData, { rawText: webRaw, expectedDatasetHash: '0000000000000000' }).some((e) => e.includes('datasetHash')));

  const badMode = structuredClone(webData);
  badMode.mode = 'mock';
  assert.ok(validateWebCaptureArtifact(badMode, { rawText: JSON.stringify(badMode), expectedDatasetHash: webDsHash }).some((e) => e.includes('mode')));

  const fakeKey = ['sk', 'proj', 'c'.repeat(32)].join('-');
  assert.ok(validateWebCaptureArtifact(webData, { rawText: `${webRaw} ${fakeKey}`, expectedDatasetHash: webDsHash }).some((e) => e.includes('secret')));

  const badSseType = structuredClone(webData);
  badSseType.results[0].sseDeltaEvents = 'lots';
  assert.ok(validateWebCaptureArtifact(badSseType, { rawText: JSON.stringify(badSseType), expectedDatasetHash: webDsHash }).some((e) => e.includes('sseDeltaEvents')));

  const badBoolStr = structuredClone(webData);
  badBoolStr.results[0].matched = 'false';
  assert.ok(validateWebCaptureArtifact(badBoolStr, { rawText: JSON.stringify(badBoolStr), expectedDatasetHash: webDsHash }).some((e) => e.includes('matched mismatch')));
});
