#!/usr/bin/env node
/**
 * Release gate for calibration summaries before atomic publish into `docs/calibration-summary.json`.
 *
 * Fails closed (non-zero exit, leaves `docs/` untouched) if ANY integrity invariant fails.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import process from 'node:process';

const ROOT = process.cwd();
const SECRET_PATTERNS = [
  /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b/,
  /\bBearer\s+[A-Za-z0-9._-]{24,}\b/,
  /\bghp_[A-Za-z0-9]{36}\b/,
];

function parseArgs(argv) {
  const args = {
    candidate: path.join(ROOT, 'reports/calibration/calibration-summary.candidate.json'),
    dataset: path.join(ROOT, 'datasets/agent-eval-calibration-36.jsonl'),
    datasetExplicit: false,
    out: path.join(ROOT, 'docs/calibration-summary.json'),
    kind: 'calibration',
    dryRun: false,
    allowSameFamily: false,
    allowMultiModel: false,
    maxParseErrors: 0,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--candidate' && argv[i + 1]) args.candidate = path.resolve(argv[++i]);
    else if (a === '--dataset' && argv[i + 1]) {
      args.dataset = path.resolve(argv[++i]);
      args.datasetExplicit = true;
    }
    else if (a === '--out' && argv[i + 1]) args.out = path.resolve(argv[++i]);
    else if (a === '--kind' && argv[i + 1]) args.kind = String(argv[++i]).trim().toLowerCase();
    else if (a === '--dry-run') args.dryRun = true;
    else if (a === '--allow-multi-model') args.allowMultiModel = true;
    else if (a === '--max-parse-errors' && argv[i + 1]) args.maxParseErrors = Number(argv[++i]);
  }
  return args;
}

const FAMILY_ALIASES = {
  'zai-org': 'zhipu',
  glm: 'zhipu',
  chatglm: 'zhipu',
};

const KNOWN_FAMILIES = {
  deepseek: ['deepseek'],
  qwen: ['qwen'],
  openai: ['gpt-', 'o1-', 'o3-', 'o4-'],
  anthropic: ['claude'],
  google: ['gemini'],
  meta: ['llama'],
  zhipu: ['glm-', 'chatglm', 'zai-org'],
  moonshot: ['kimi', 'moonshot'],
  minimax: ['minimax', 'abab'],
  mistral: ['mistral', 'mixtral'],
  baichuan: ['baichuan'],
  yi: ['yi-'],
};

export function normalizeFamily(family) {
  const low = String(family || '').trim().toLowerCase();
  return FAMILY_ALIASES[low] || low;
}

export function inferFamilyFromModel(modelName) {
  const low = String(modelName || '').trim().toLowerCase();
  if (!low) return null;
  const tail = low.split('/').pop() || low;
  for (const [family, tokens] of Object.entries(KNOWN_FAMILIES)) {
    if (tokens.some((tok) => low.includes(tok) || tail.includes(tok))) {
      return normalizeFamily(family);
    }
  }
  return null;
}

export function computeAnswerSetHash(results) {
  const sorted = [...results].sort((a, b) => Number(a.seq) - Number(b.seq));
  // Match Python json.dumps([[seq, answer], ...], ensure_ascii=False) default separators (", ")
  const serialized = `[${sorted
    .map((r) => `[${JSON.stringify(Number(r.seq))}, ${JSON.stringify(String(r.answer ?? ''))}]`)
    .join(', ')}]`;
  return crypto.createHash('sha256').update(serialized, 'utf8').digest('hex').slice(0, 16);
}

export function computeLfSha256Short(buf) {
  const normalized = Buffer.isBuffer(buf)
    ? buf.toString('utf8').replace(/\r\n/g, '\n')
    : String(buf || '').replace(/\r\n/g, '\n');
  return crypto.createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 16);
}

const HEX16_RE = /^[0-9a-f]{16}$/i;
const HEX64_RE = /^[0-9a-f]{64}$/;

function comb(n, k) {
  if (k < 0 || k > n) return 0;
  if (k === 0 || k === n) return 1;
  let r = 1;
  const kk = Math.min(k, n - k);
  for (let i = 1; i <= kk; i += 1) {
    r = (r * (n - kk + i)) / i;
  }
  return r;
}

function approxEq(a, b, tol = 1e-4) {
  return Number.isFinite(Number(a)) && Number.isFinite(Number(b)) && Math.abs(Number(a) - Number(b)) <= tol;
}

function validateRedactionMetadata(data, errors, label) {
  if (data.sourceSha256 !== undefined && data.sourceSha256 !== null) {
    if (!HEX64_RE.test(String(data.sourceSha256))) {
      errors.push(`${label} sourceSha256 must be 64-char lowercase hex, got ${JSON.stringify(data.sourceSha256)}`);
    }
  }
  if (data.redacted === true) {
    if (!(Number(data.redactedMatches) > 0)) {
      errors.push(`${label} redacted=true requires redactedMatches > 0`);
    }
    if (!Array.isArray(data.redactedPaths) || data.redactedPaths.length === 0) {
      errors.push(`${label} redacted=true requires non-empty redactedPaths`);
    }
  } else if (data.redacted === false) {
    if (Number(data.redactedMatches || 0) !== 0) {
      errors.push(`${label} redacted=false requires redactedMatches === 0`);
    }
    if (Array.isArray(data.redactedPaths) && data.redactedPaths.length !== 0) {
      errors.push(`${label} redacted=false requires empty redactedPaths`);
    }
  }
}

function verifyReliabilitySummaryBlock(declared, caseTrials, k, passedGetter, label, errors) {
  if (!declared || typeof declared !== 'object') {
    errors.push(`${label} missing summary object`);
    return;
  }
  const nCases = caseTrials.length;
  if (Number(declared.caseCount) !== nCases) {
    errors.push(`${label}.caseCount mismatch: declared=${declared.caseCount}, derived=${nCases}`);
  }
  if (Number(declared.k) !== k) {
    errors.push(`${label}.k mismatch: declared=${declared.k}, expected=${k}`);
  }
  const declaredCases = new Map((Array.isArray(declared.cases) ? declared.cases : []).map((c) => [Number(c.seq), c]));
  let sumAt1 = 0;
  let sumAtK = 0;
  let sumPowEmp = 0;
  let sumPowUnb = 0;
  let flippedCases = 0;

  for (const ct of caseTrials) {
    const trials = Array.isArray(ct.trials) ? ct.trials : [];
    const n = trials.length;
    const c = trials.filter((t) => passedGetter(t)).length;
    const p1 = n > 0 ? c / n : 0;
    const pk = n >= k && k > 0 ? 1 - comb(n - c, k) / comb(n, k) : 0;
    const pPowEmp = n > 0 ? (c / n) ** k : 0;
    const pPowUnb = n >= k && k > 0 ? comb(c, k) / comb(n, k) : 0;
    const flipped = c > 0 && c < n;
    if (flipped) flippedCases += 1;
    sumAt1 += p1;
    sumAtK += pk;
    sumPowEmp += pPowEmp;
    sumPowUnb += pPowUnb;

    const dc = declaredCases.get(Number(ct.seq));
    if (dc) {
      if (Number(dc.n) !== n || Number(dc.c) !== c) {
        errors.push(`${label}.cases[Q${ct.seq}] n/c mismatch: declared=${dc.n}/${dc.c}, derived=${n}/${c}`);
      }
      if (!approxEq(dc.passAt1, p1)) errors.push(`${label}.cases[Q${ct.seq}].passAt1 mismatch`);
      if (!approxEq(dc.passAtK, pk)) errors.push(`${label}.cases[Q${ct.seq}].passAtK mismatch`);
      if (!approxEq(dc.passPowerK?.empirical, pPowEmp)) errors.push(`${label}.cases[Q${ct.seq}].passPowerK.empirical mismatch`);
      if (!approxEq(dc.passPowerK?.unbiased, pPowUnb)) errors.push(`${label}.cases[Q${ct.seq}].passPowerK.unbiased mismatch`);
    }
  }

  const meanAt1 = nCases > 0 ? sumAt1 / nCases : 0;
  const meanAtK = nCases > 0 ? sumAtK / nCases : 0;
  const meanPowEmp = nCases > 0 ? sumPowEmp / nCases : 0;
  const meanPowUnb = nCases > 0 ? sumPowUnb / nCases : 0;
  const flipRate = nCases > 0 ? flippedCases / nCases : 0;

  if (!approxEq(declared.meanPassAt1, meanAt1)) {
    errors.push(`${label}.meanPassAt1 mismatch: declared=${declared.meanPassAt1}, derived=${meanAt1.toFixed(4)}`);
  }
  if (!approxEq(declared.meanPassAtK, meanAtK)) {
    errors.push(`${label}.meanPassAtK mismatch: declared=${declared.meanPassAtK}, derived=${meanAtK.toFixed(4)}`);
  }
  if (!approxEq(declared.meanPassPowerKEmpirical, meanPowEmp)) {
    errors.push(`${label}.meanPassPowerKEmpirical mismatch: declared=${declared.meanPassPowerKEmpirical}, derived=${meanPowEmp.toFixed(4)}`);
  }
  if (!approxEq(declared.meanPassPowerKUnbiased, meanPowUnb)) {
    errors.push(`${label}.meanPassPowerKUnbiased mismatch: declared=${declared.meanPassPowerKUnbiased}, derived=${meanPowUnb.toFixed(4)}`);
  }
  if (Number(declared.flippedCases) !== flippedCases) {
    errors.push(`${label}.flippedCases mismatch: declared=${declared.flippedCases}, derived=${flippedCases}`);
  }
  if (!approxEq(declared.flipRate, flipRate)) {
    errors.push(`${label}.flipRate mismatch: declared=${declared.flipRate}, derived=${flipRate.toFixed(4)}`);
  }
}

export function validateCalibrationCandidate(
  data,
  { rawText = '', expectedDatasetHash = null, maxParseErrors = 0, allowMultiModel = false } = {},
) {
  const errors = [];

  if (!data || typeof data !== 'object') return ['candidate JSON is not an object'];
  if (data.mode !== 'live') errors.push(`mode must be "live", got ${JSON.stringify(data.mode)}`);
  if (data.metricsSuppressed === true) errors.push('metricsSuppressed must not be true');
  if (data.blind !== true) errors.push(`blind must be true, got ${JSON.stringify(data.blind)}`);
  if (data.selfJudge !== false) errors.push(`selfJudge must be false, got ${JSON.stringify(data.selfJudge)}`);
  if (data.familySource !== 'explicit') {
    errors.push(`familySource must be "explicit", got ${JSON.stringify(data.familySource)}`);
  }
  if (typeof data.judgePromptVersion !== 'string' || !data.judgePromptVersion.trim()) {
    errors.push(`judgePromptVersion must be a non-empty string, got ${JSON.stringify(data.judgePromptVersion)}`);
  }

  // Derived family & cross-family integrity checks
  const normTarget = normalizeFamily(data.targetFamily);
  const normJudge = normalizeFamily(data.judgeFamily);
  const inferredJudge = data.judgeModel ? inferFamilyFromModel(data.judgeModel) : null;
  if (inferredJudge && normJudge && inferredJudge !== normJudge) {
    errors.push(`judgeModel family mismatch: model=${data.judgeModel} inferred=${inferredJudge}, declared=${normJudge}`);
  }
  if (normTarget && normJudge && normTarget === normJudge) {
    errors.push(`same canonical family rejected: target=${normTarget}, judge=${normJudge}`);
  }
  const derivedCross = Boolean(normTarget && normJudge && normTarget !== normJudge);
  if (data.crossFamily !== true || !derivedCross) {
    errors.push(`crossFamily must be true (target=${normTarget || data.targetFamily}, judge=${normJudge || data.judgeFamily})`);
  }

  if (expectedDatasetHash && data.datasetHash !== expectedDatasetHash) {
    errors.push(`datasetHash mismatch: candidate=${data.datasetHash}, expected=${expectedDatasetHash}`);
  }

  const models = Array.isArray(data.models) ? data.models : [];
  if (models.length < 1) errors.push('models array must contain at least 1 model');
  if (!allowMultiModel && models.length > 1) {
    errors.push(`expected single primary model (found ${models.length}); pass --allow-multi-model to override`);
  }

  // Derived selfJudge check against actual model IDs
  const derivedSelfJudge = Boolean(
    data.judgeModel && models.some((m) => String(m?.model || '').trim() === String(data.judgeModel).trim()),
  );
  if (derivedSelfJudge) {
    errors.push(`selfJudge detected: judgeModel (${data.judgeModel}) matches a target model`);
  }

  const uniqueCases = Number(data.uniqueCases || 0);
  if (uniqueCases < 36) errors.push(`uniqueCases must be >= 36, got ${uniqueCases}`);

  const tc = data.truthCounts || {};
  if (Number(tc.pass || 0) < 18) errors.push(`truth.pass must be >= 18, got ${tc.pass}`);
  if (Number(tc.unsupported || 0) < 6) errors.push(`truth.unsupported must be >= 6, got ${tc.unsupported}`);
  if (Number(tc.fail || 0) < 12) errors.push(`truth.fail must be >= 12, got ${tc.fail}`);
  if (Number(data.holdoutCount || 0) < 4) errors.push(`holdoutCount must be >= 4, got ${data.holdoutCount}`);

  const parseErrorCount = Number(data.parseErrorCount || 0);
  if (parseErrorCount > maxParseErrors) {
    errors.push(`parseErrorCount (${parseErrorCount}) exceeds threshold (${maxParseErrors})`);
  }

  let totalDerivedParseErrors = 0;
  for (const m of models) {
    const inferredTarget = m.model ? inferFamilyFromModel(m.model) : null;
    if (inferredTarget && normTarget && !normTarget.split(',').includes(inferredTarget)) {
      errors.push(`targetModel family mismatch: model=${m.model} inferred=${inferredTarget}, declared=${normTarget}`);
    }
    const results = Array.isArray(m.results) ? m.results : [];
    const seenSeq = new Set();
    let liveTotal = 0;
    let liveEmpty = 0;
    let holdoutDerived = 0;
    let parseErrDerived = 0;
    const truthDerived = { pass: 0, fail: 0, unsupported: 0 };
    const sysPromptHashes = new Set();
    let anySysPromptHash = false;
    let missingSysPromptHash = false;

    for (const r of results) {
      if (seenSeq.has(r.seq)) errors.push(`duplicate seq ${r.seq} in model ${m.model}`);
      seenSeq.add(r.seq);
      if (r.source === 'live_generation') {
        liveTotal += 1;
        if (!String(r.answer || '').trim()) liveEmpty += 1;
      }
      if (r.split === 'holdout') holdoutDerived += 1;
      if (r.expectedVerdict in truthDerived) truthDerived[r.expectedVerdict] += 1;
      if (r.parseError === true) parseErrDerived += 1;
      if (!r.judgePromptHash || r.judgePromptHash === 'mock' || !HEX16_RE.test(String(r.judgePromptHash))) {
        errors.push(`invalid judgePromptHash on ${m.model} Q${r.seq}`);
      }
      if (r.judgeSystemPromptHash) {
        anySysPromptHash = true;
        sysPromptHashes.add(String(r.judgeSystemPromptHash));
      } else {
        missingSysPromptHash = true;
      }
      if (!r.routeReason) {
        errors.push(`missing routeReason on ${m.model} Q${r.seq}`);
      }
    }
    totalDerivedParseErrors += parseErrDerived;

    if (liveTotal < 24) errors.push(`model ${m.model} has only ${liveTotal} live_generation cases (<24)`);
    if (liveEmpty > 0) errors.push(`model ${m.model} has ${liveEmpty} empty live answers`);
    if (seenSeq.size !== uniqueCases) {
      errors.push(`uniqueCases mismatch on ${m.model}: declared=${uniqueCases}, derived=${seenSeq.size}`);
    }
    if (holdoutDerived !== Number(data.holdoutCount || 0)) {
      errors.push(`holdoutCount mismatch on ${m.model}: declared=${data.holdoutCount}, derived=${holdoutDerived}`);
    }
    for (const key of ['pass', 'fail', 'unsupported']) {
      if (truthDerived[key] !== Number(tc[key] || 0)) {
        errors.push(`truthCounts.${key} mismatch on ${m.model}: declared=${tc[key]}, derived=${truthDerived[key]}`);
      }
    }
    if (anySysPromptHash) {
      if (missingSysPromptHash) {
        errors.push(`judgeSystemPromptHash partially missing on ${m.model}`);
      }
      if (sysPromptHashes.size > 1) {
        errors.push(`judgeSystemPromptHash inconsistent on ${m.model}: found ${sysPromptHashes.size} distinct values`);
      }
    }
    if (m.answerSetHash) {
      const recomputed = computeAnswerSetHash(results);
      if (m.answerSetHash !== recomputed) {
        errors.push(`answerSetHash mismatch on ${m.model}: stored=${m.answerSetHash}, recomputed=${recomputed}`);
      }
    }
  }

  if (totalDerivedParseErrors !== parseErrorCount) {
    errors.push(`parseErrorCount mismatch: declared=${parseErrorCount}, derivedFromResults=${totalDerivedParseErrors}`);
  }
  if (Array.isArray(data.parseErrors) && data.parseErrors.length !== parseErrorCount) {
    errors.push(`parseErrors array length mismatch: len=${data.parseErrors.length}, parseErrorCount=${parseErrorCount}`);
  }
  if (data.answerSetHash && models.length === 1 && Array.isArray(models[0].results)) {
    const recomputedTop = computeAnswerSetHash(models[0].results);
    if (data.answerSetHash !== recomputedTop) {
      errors.push(`top-level answerSetHash mismatch: stored=${data.answerSetHash}, recomputed=${recomputedTop}`);
    }
  }

  for (const pat of SECRET_PATTERNS) {
    if (pat.test(rawText)) {
      errors.push(`secret pattern matched in candidate JSON (${pat})`);
      break;
    }
  }

  return errors;
}

export function validateProbeArtifact(data, { rawText = '', maxParseErrors = 0 } = {}) {
  const errors = [];
  if (!data || typeof data !== 'object') return ['probe JSON is not an object'];
  if (!data.judgePromptVersion || typeof data.judgePromptVersion !== 'string') {
    errors.push('probe missing judgePromptVersion');
  }
  if (!data.judgeModel || typeof data.judgeModel !== 'string') {
    errors.push('probe missing judgeModel');
  }
  const results = Array.isArray(data.results) ? data.results : [];
  if (results.length < 1) errors.push('probe results must be non-empty');
  if (Number(data.total) !== results.length) {
    errors.push(`probe total mismatch: declared=${data.total}, derived=${results.length}`);
  }
  let hits = 0;
  let parseErrs = 0;
  const seenSeq = new Set();
  for (const r of results) {
    if (seenSeq.has(r.seq)) errors.push(`probe duplicate seq ${r.seq}`);
    seenSeq.add(r.seq);
    if (r.predictedVerdict === r.expectedVerdict) hits += 1;
    if (r.parseError === true) parseErrs += 1;
    if (!r.judgePromptHash || !HEX16_RE.test(String(r.judgePromptHash))) {
      errors.push(`probe invalid judgePromptHash on Q${r.seq}`);
    }
  }
  if (Number(data.hits) !== hits) {
    errors.push(`probe hits mismatch: declared=${data.hits}, derived=${hits}`);
  }
  if (Number(data.parseErrorCount || 0) !== parseErrs) {
    errors.push(`probe parseErrorCount mismatch: declared=${data.parseErrorCount}, derived=${parseErrs}`);
  }
  if (parseErrs > maxParseErrors) {
    errors.push(`probe parseErrorCount (${parseErrs}) exceeds threshold (${maxParseErrors})`);
  }
  for (const pat of SECRET_PATTERNS) {
    if (pat.test(rawText)) {
      errors.push(`secret pattern matched in probe JSON (${pat})`);
      break;
    }
  }
  return errors;
}

export function validateAblationArtifact(data, { rawText = '' } = {}) {
  const errors = [];
  if (!data || typeof data !== 'object') return ['ablation JSON is not an object'];
  if (!data.baselinePromptVersion) errors.push('ablation missing baselinePromptVersion');
  if (!data.newPromptVersion) errors.push('ablation missing newPromptVersion');
  const matrix = data.ablation3x2 || data.ablation2x2;
  if (!matrix || typeof matrix !== 'object' || Object.keys(matrix).length < 4) {
    errors.push('ablation matrix (ablation2x2 / ablation3x2) must contain at least 4 entries');
  } else {
    for (const [k, row] of Object.entries(matrix)) {
      if (!row || typeof row !== 'object' || !row.hybridStrict3Class || !row.llmStrict3Class) {
        errors.push(`ablation entry "${k}" missing required strict 3-class fields`);
      }
    }
  }
  for (const hashField of ['baselineAnswerSetHash', 'liveAnswerSetHash']) {
    if (data[hashField] && !HEX16_RE.test(String(data[hashField]))) {
      errors.push(`ablation invalid ${hashField}: ${data[hashField]}`);
    }
  }
  if (Array.isArray(data.answerDiffSeqs) && data.answerDiffCount !== null && data.answerDiffCount !== undefined) {
    if (Number(data.answerDiffCount) !== data.answerDiffSeqs.length) {
      errors.push(`ablation answerDiffCount mismatch: declared=${data.answerDiffCount}, len=${data.answerDiffSeqs.length}`);
    }
  }
  for (const pat of SECRET_PATTERNS) {
    if (pat.test(rawText)) {
      errors.push(`secret pattern matched in ablation JSON (${pat})`);
      break;
    }
  }
  return errors;
}

export function validateReliabilityArtifact(
  data,
  { rawText = '', expectedDatasetHash = null, maxParseErrors = 0 } = {},
) {
  const errors = [];
  if (!data || typeof data !== 'object') return ['reliability JSON is not an object'];
  if (data.mode !== 'live') errors.push(`reliability mode must be "live", got ${JSON.stringify(data.mode)}`);
  if (data.diagnosticOnly !== true) errors.push('reliability diagnosticOnly must be true');
  if (data.metricsSuppressed === true) errors.push('reliability metricsSuppressed must not be true');
  if (expectedDatasetHash && data.datasetHash !== expectedDatasetHash) {
    errors.push(`reliability datasetHash mismatch: got ${data.datasetHash}, expected ${expectedDatasetHash}`);
  }

  const caseTrials = Array.isArray(data.caseTrials) ? data.caseTrials : [];
  if (caseTrials.length < 1) errors.push('reliability caseTrials must be non-empty');
  const k = Number(data.k || 0);
  if (!(k >= 1)) errors.push(`reliability k must be >= 1, got ${JSON.stringify(data.k)}`);

  verifyReliabilitySummaryBlock(data.summary, caseTrials, k, (t) => Boolean(t.passed), 'reliability.summary', errors);

  const allTrials = caseTrials.flatMap((ct) => (Array.isArray(ct.trials) ? ct.trials : []));
  if (data.judgeMode === 'hybrid') {
    verifyReliabilitySummaryBlock(
      data.ruleSummary,
      caseTrials,
      k,
      (t) => (t.rulePassed != null ? Boolean(t.rulePassed) : Boolean(t.passed)),
      'reliability.ruleSummary',
      errors,
    );
    const derivedEscalated = allTrials.filter((t) => Boolean(t.escalatedReason)).length;
    if (Number(data.escalatedCalls) !== derivedEscalated) {
      errors.push(`reliability escalatedCalls mismatch: declared=${data.escalatedCalls}, derived=${derivedEscalated}`);
    }
    if (typeof data.judgeParseErrorCount !== 'number' || !Number.isFinite(data.judgeParseErrorCount)) {
      errors.push(`reliability hybrid artifact missing numeric judgeParseErrorCount`);
    } else {
      const derivedParseErrs = allTrials.filter((t) => t.judgeParseError === true).length;
      if (data.judgeParseErrorCount !== derivedParseErrs) {
        errors.push(
          `reliability judgeParseErrorCount mismatch: declared=${data.judgeParseErrorCount}, derived=${derivedParseErrs}`,
        );
      }
      if (derivedParseErrs > maxParseErrors) {
        errors.push(`reliability judgeParseErrorCount (${derivedParseErrs}) exceeds threshold (${maxParseErrors})`);
      }
    }
  }

  validateRedactionMetadata(data, errors, 'reliability');
  for (const pat of SECRET_PATTERNS) {
    if (pat.test(rawText)) {
      errors.push(`secret pattern matched in reliability JSON (${pat})`);
      break;
    }
  }
  return errors;
}

export function validateMultiturnArtifact(data, { rawText = '', expectedDatasetHash = null } = {}) {
  const errors = [];
  if (!data || typeof data !== 'object') return ['multiturn JSON is not an object'];
  if (data.mode !== 'live' && data.mode !== 'offline_replay') {
    errors.push(`multiturn mode must be "live" or "offline_replay", got ${JSON.stringify(data.mode)}`);
  }
  if (data.metricsSuppressed === true) errors.push('multiturn metricsSuppressed must not be true');
  if (data.mode === 'offline_replay') {
    if (data.modelCallsMade !== 0) {
      errors.push(`multiturn offline_replay requires modelCallsMade === 0, got ${JSON.stringify(data.modelCallsMade)}`);
    }
    if (!data.replayedFrom || typeof data.replayedFrom !== 'string') {
      errors.push('multiturn offline_replay requires non-empty replayedFrom');
    }
  }
  if (expectedDatasetHash && data.datasetHash && data.datasetHash !== expectedDatasetHash) {
    errors.push(`multiturn datasetHash mismatch: got ${data.datasetHash}, expected ${expectedDatasetHash}`);
  }

  const sessions = Array.isArray(data.sessions) ? data.sessions : [];
  if (sessions.length < 1) errors.push('multiturn sessions must be non-empty');
  if (Number(data.totalSessions) !== sessions.length) {
    errors.push(`multiturn totalSessions mismatch: declared=${data.totalSessions}, derived=${sessions.length}`);
  }
  let passedCount = 0;
  for (const s of sessions) {
    const turns = Array.isArray(s.turns) ? s.turns : [];
    const derivedAllPassed = turns.length > 0 && turns.every((t) => Boolean(t.passed));
    const firstFailed = turns.find((t) => !t.passed);
    const derivedDrift = firstFailed ? Number(firstFailed.turn) : null;
    if (Boolean(s.allTurnsPassed) !== derivedAllPassed) {
      errors.push(`multiturn MT-${s.seq} allTurnsPassed mismatch: declared=${s.allTurnsPassed}, derived=${derivedAllPassed}`);
    }
    if ((s.firstDriftTurn ?? null) !== derivedDrift) {
      errors.push(`multiturn MT-${s.seq} firstDriftTurn mismatch: declared=${s.firstDriftTurn}, derived=${derivedDrift}`);
    }
    if (derivedAllPassed) passedCount += 1;
  }
  if (Number(data.passedSessions) !== passedCount) {
    errors.push(`multiturn passedSessions mismatch: declared=${data.passedSessions}, derived=${passedCount}`);
  }
  const derivedRate = sessions.length > 0 ? passedCount / sessions.length : 0;
  if (!approxEq(data.sessionPassRate, derivedRate)) {
    errors.push(`multiturn sessionPassRate mismatch: declared=${data.sessionPassRate}, derived=${derivedRate.toFixed(4)}`);
  }

  validateRedactionMetadata(data, errors, 'multiturn');
  for (const pat of SECRET_PATTERNS) {
    if (pat.test(rawText)) {
      errors.push(`secret pattern matched in multiturn JSON (${pat})`);
      break;
    }
  }
  return errors;
}

export function validateWebCaptureArtifact(data, { rawText = '', expectedDatasetHash = null } = {}) {
  const errors = [];
  if (!data || typeof data !== 'object') return ['web capture JSON is not an object'];
  if (data.mode !== 'live_web_capture') {
    errors.push(`web capture mode must be "live_web_capture", got ${JSON.stringify(data.mode)}`);
  }
  if (data.metricsSuppressed === true) {
    errors.push('web capture metricsSuppressed must not be true');
  }
  if (expectedDatasetHash && data.datasetHash !== expectedDatasetHash) {
    errors.push(`web capture datasetHash mismatch: got ${data.datasetHash}, expected ${expectedDatasetHash}`);
  }
  const results = Array.isArray(data.results) ? data.results : [];
  if (results.length < 1) errors.push('web capture results must be non-empty');
  if (Number(data.totalCases) !== results.length) {
    errors.push(`web capture totalCases mismatch: declared=${data.totalCases}, derived=${results.length}`);
  }
  let completedCnt = 0;
  let matchedCnt = 0;
  const seenSeq = new Set();
  for (const r of results) {
    if (seenSeq.has(r.seq)) errors.push(`web capture duplicate seq ${r.seq}`);
    seenSeq.add(r.seq);
    if (typeof r.completed !== 'boolean') {
      errors.push(`web capture W${r.seq} completed must be boolean, got ${typeof r.completed}`);
    } else if (r.completed === true) {
      completedCnt += 1;
    }
    const derivedMatched = String(r.ruleVerdict || '') === String(r.expectedVerdict || '');
    if (typeof r.matched !== 'boolean' || r.matched !== derivedMatched) {
      errors.push(`web capture W${r.seq} matched mismatch: declared=${JSON.stringify(r.matched)}, derived=${derivedMatched}`);
    }
    if (!Number.isInteger(r.sseDeltaEvents) || r.sseDeltaEvents < 0) {
      errors.push(`web capture W${r.seq} sseDeltaEvents must be a non-negative integer, got ${JSON.stringify(r.sseDeltaEvents)}`);
    }
    if (!Number.isInteger(r.sseReadErrors) || r.sseReadErrors < 0) {
      errors.push(`web capture W${r.seq} sseReadErrors must be a non-negative integer, got ${JSON.stringify(r.sseReadErrors)}`);
    }
    if (typeof r.latencySec !== 'number' || !Number.isFinite(r.latencySec) || r.latencySec < 0) {
      errors.push(`web capture W${r.seq} latencySec must be a non-negative finite number, got ${JSON.stringify(r.latencySec)}`);
    }
    if (derivedMatched) matchedCnt += 1;
  }
  if (Number(data.completedCases) !== completedCnt) {
    errors.push(`web capture completedCases mismatch: declared=${data.completedCases}, derived=${completedCnt}`);
  }
  if (Number(data.matchedCases) !== matchedCnt) {
    errors.push(`web capture matchedCases mismatch: declared=${data.matchedCases}, derived=${matchedCnt}`);
  }
  const derivedRate = results.length > 0 ? matchedCnt / results.length : 0;
  if (!approxEq(data.ruleMatchRate, derivedRate)) {
    errors.push(`web capture ruleMatchRate mismatch: declared=${data.ruleMatchRate}, derived=${derivedRate.toFixed(4)}`);
  }
  validateRedactionMetadata(data, errors, 'web capture');
  for (const pat of SECRET_PATTERNS) {
    if (pat.test(rawText)) {
      errors.push(`secret pattern matched in web capture JSON (${pat})`);
      break;
    }
  }
  return errors;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(args.candidate)) {
    console.error(`GATE FAIL: candidate not found: ${args.candidate}`);
    process.exit(1);
  }
  const rawText = fs.readFileSync(args.candidate, 'utf8');
  let data;
  try {
    data = JSON.parse(rawText);
  } catch (err) {
    console.error(`GATE FAIL: invalid JSON: ${err.message}`);
    process.exit(1);
  }

  let resolvedDataset = args.dataset;
  if (!args.datasetExplicit && (args.kind === 'reliability' || args.kind === 'multiturn' || args.kind === 'web') && data?.dataset) {
    resolvedDataset = path.join(ROOT, 'datasets', String(data.dataset));
  }
  let expectedDatasetHash = null;
  if (resolvedDataset && fs.existsSync(resolvedDataset)) {
    expectedDatasetHash = computeLfSha256Short(fs.readFileSync(resolvedDataset));
  }

  let errors;
  if (args.kind === 'probe') {
    errors = validateProbeArtifact(data, { rawText, maxParseErrors: args.maxParseErrors });
  } else if (args.kind === 'ablation') {
    errors = validateAblationArtifact(data, { rawText });
  } else if (args.kind === 'reliability') {
    errors = validateReliabilityArtifact(data, {
      rawText,
      expectedDatasetHash,
      maxParseErrors: args.maxParseErrors,
    });
  } else if (args.kind === 'multiturn') {
    errors = validateMultiturnArtifact(data, { rawText, expectedDatasetHash });
  } else if (args.kind === 'web') {
    errors = validateWebCaptureArtifact(data, { rawText, expectedDatasetHash });
  } else {
    errors = validateCalibrationCandidate(data, {
      rawText,
      expectedDatasetHash,
      maxParseErrors: args.maxParseErrors,
      allowMultiModel: args.allowMultiModel,
    });
  }

  if (errors.length > 0) {
    console.error('GATE FAIL:');
    for (const e of errors) console.error(`  - ${e}`);
    process.exit(1);
  }

  if (!args.dryRun) {
    fs.mkdirSync(path.dirname(args.out), { recursive: true });
    const tmpPath = `${args.out}.tmp-${process.pid}`;
    fs.writeFileSync(tmpPath, rawText, 'utf8');
    fs.renameSync(tmpPath, args.out);
    console.log(`GATE PASS: atomically published -> ${path.relative(ROOT, args.out)}`);
  } else {
    console.log('GATE PASS (dry-run)');
  }
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('verify-calibration-gate.mjs')) {
  main();
}
