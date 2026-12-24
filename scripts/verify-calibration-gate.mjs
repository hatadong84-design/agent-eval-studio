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
    else if (a === '--dataset' && argv[i + 1]) args.dataset = path.resolve(argv[++i]);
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

  let expectedDatasetHash = null;
  if (fs.existsSync(args.dataset)) {
    expectedDatasetHash = computeLfSha256Short(fs.readFileSync(args.dataset));
  }

  let errors;
  if (args.kind === 'probe') {
    errors = validateProbeArtifact(data, { rawText, maxParseErrors: args.maxParseErrors });
  } else if (args.kind === 'ablation') {
    errors = validateAblationArtifact(data, { rawText });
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
