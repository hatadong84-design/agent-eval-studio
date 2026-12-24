#!/usr/bin/env node
/**
 * Structured claim verifier (NEVER regex-crawls full 400KB HTML).
 *
 * Reads canonical numbers from `docs/calibration-summary.json` (single rounding source)
 * and compares ONLY structured markers:
 * - HTML: `data-claim="<key>"...><value></...>`
 * - Markdown: `<!-- CLAIM:<key> -->value<!-- /CLAIM:<key> -->`
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const ROOT = process.cwd();

export function buildExpectedClaims(cal) {
  const m0 = cal?.models?.[0];
  const cmp = m0?.strategyComparison || cal?.strategyComparison;
  if (!m0 || !cmp) return null;
  const rule = cmp.strategies?.rule || {};
  const llm = cmp.strategies?.llm || {};
  const hybrid = cmp.strategies?.hybrid || {};
  const fmtPct1 = (v) => (v === null || v === undefined ? 'N/A' : `${(Number(v) * 100).toFixed(1)}%`);
  const fmtKappa = (v) => (v === null || v === undefined ? 'N/A' : Number(v).toFixed(2));
  return {
    unique_cases: String(cal.uniqueCases ?? cal.caseCountPerModel ?? 0),
    rule_acc: `${rule.strictAccuracy?.n ?? 0}/${rule.strictAccuracy?.N ?? 0} (${fmtPct1(rule.strictAccuracy?.rate)})`,
    rule_kappa: fmtKappa(rule.kappa),
    llm_acc: `${llm.strictAccuracy?.n ?? 0}/${llm.strictAccuracy?.N ?? 0} (${fmtPct1(llm.strictAccuracy?.rate)})`,
    llm_kappa: fmtKappa(llm.kappa),
    hybrid_acc: `${hybrid.strictAccuracy?.n ?? 0}/${hybrid.strictAccuracy?.N ?? 0} (${fmtPct1(hybrid.strictAccuracy?.rate)})`,
    hybrid_kappa: fmtKappa(hybrid.kappa),
    token_reduction: `${Number(cmp.tokenReductionPct ?? 0).toFixed(1)}%`,
    latency_reduction: `${Number(cmp.latencyReductionPct ?? 0).toFixed(1)}%`,
    target_model: String(m0.model || ''),
    judge_model: String(cal.judgeModel || ''),
  };
}

export function extractHtmlClaims(html) {
  const out = {};
  const re = /data-claim="([a-z0-9_]+)"[^>]*>([^<]*)</gi;
  let match;
  while ((match = re.exec(html)) !== null) {
    out[match[1]] = match[2].trim();
  }
  return out;
}

export function extractMdClaims(md) {
  const out = {};
  const re = /<!--\s*CLAIM:([a-z0-9_]+)\s*-->([\s\S]*?)<!--\s*\/CLAIM:\1\s*-->/gi;
  let match;
  while ((match = re.exec(md)) !== null) {
    out[match[1]] = match[2].trim();
  }
  return out;
}

export const ALL_CANONICAL_CLAIMS = [
  'unique_cases',
  'rule_acc',
  'rule_kappa',
  'llm_acc',
  'llm_kappa',
  'hybrid_acc',
  'hybrid_kappa',
  'token_reduction',
  'latency_reduction',
  'target_model',
  'judge_model',
];

const SHOWCASE_REQUIRED_CLAIMS = [
  'rule_acc',
  'rule_kappa',
  'llm_acc',
  'llm_kappa',
  'hybrid_acc',
  'hybrid_kappa',
  'token_reduction',
  'latency_reduction',
];

export const REQUIRED_HTML_CLAIMS = {
  'docs/benchmark-live.html': ALL_CANONICAL_CLAIMS,
  'docs/index.html': SHOWCASE_REQUIRED_CLAIMS,
};

export const REDIRECT_STUBS = {
  'docs/demo-studio.html': './index.html',
  'demo-studio.html': './docs/index.html',
};

export const REQUIRED_MD_CLAIMS = {
  'README.md': ALL_CANONICAL_CLAIMS,
  'README_CN.md': ALL_CANONICAL_CLAIMS,
};

export function checkRedirectStub(relPath, html, expectedTarget, maxBytes = 4096) {
  const errors = [];
  const raw = String(html || '');
  const size = Buffer.byteLength(raw, 'utf8');
  if (size >= maxBytes) {
    errors.push(`${relPath}: redirect stub too large (${size} bytes >= ${maxBytes})`);
  }
  if (!raw.includes(`href="${expectedTarget}"`) || !raw.includes(`url=${expectedTarget}`)) {
    errors.push(`${relPath}: redirect stub missing target "${expectedTarget}"`);
  }
  if (!raw.includes('location.search') || !raw.includes('location.hash')) {
    errors.push(`${relPath}: redirect stub must preserve location.search and location.hash`);
  }
  return errors;
}

export function checkMissingClaims(found, requiredKeys) {
  return (requiredKeys || []).filter((k) => !(k in found));
}

export function checkVersionAndTestCounts({
  packageVersion = '',
  packageLockVersion = '',
  packageLockRootVersion = '',
  pyprojectVersion = '',
  readmeEn = '',
  readmeCn = '',
  changelog = '',
  buildScript = '',
  indexHtml = '',
} = {}) {
  const errors = [];
  const pkgVer = String(packageVersion || '').trim();
  if (!pkgVer) {
    errors.push('package.json missing version');
  } else {
    if (packageLockVersion && String(packageLockVersion).trim() !== pkgVer) {
      errors.push(`package-lock.json version (${packageLockVersion}) != package.json version (${pkgVer})`);
    }
    if (packageLockRootVersion && String(packageLockRootVersion).trim() !== pkgVer) {
      errors.push(`package-lock.json packages[""].version (${packageLockRootVersion}) != package.json version (${pkgVer})`);
    }
    if (pyprojectVersion && String(pyprojectVersion).trim() !== pkgVer) {
      errors.push(`pyproject.toml version (${pyprojectVersion}) != package.json version (${pkgVer})`);
    }
    const enMatch = String(readmeEn).match(/release-v(\d+\.\d+\.\d+)/);
    const cnMatch = String(readmeCn).match(/release-v(\d+\.\d+\.\d+)/);
    const clMatch = String(changelog).match(/^##\s+\[(\d+\.\d+\.\d+)\]/m);
    if (!enMatch || enMatch[1] !== pkgVer) {
      errors.push(`README.md release badge (${enMatch?.[1] || 'missing'}) != package.json version (${pkgVer})`);
    }
    if (!cnMatch || cnMatch[1] !== pkgVer) {
      errors.push(`README_CN.md release badge (${cnMatch?.[1] || 'missing'}) != package.json version (${pkgVer})`);
    }
    if (!clMatch || clMatch[1] !== pkgVer) {
      errors.push(`CHANGELOG.md latest release (${clMatch?.[1] || 'missing'}) != package.json version (${pkgVer})`);
    }
  }

  const nodeMatch = String(buildScript).match(/TEST_COUNT_NODE\s*=\s*(\d+)/);
  const pyMatch = String(buildScript).match(/TEST_COUNT_PYTHON\s*=\s*(\d+)/);
  if (nodeMatch && pyMatch) {
    const nNode = Number(nodeMatch[1]);
    const nPy = Number(pyMatch[1]);
    const total = nNode + nPy;
    const expectedSnippet = `${total} 条自动化测试`;
    const expectedBreakdown = `Node ${nNode} + Python ${nPy}`;
    if (!String(indexHtml).includes(expectedSnippet) || !String(indexHtml).includes(expectedBreakdown)) {
      errors.push(
        `docs/index.html test count mismatch: expected "${expectedSnippet}" and "${expectedBreakdown}" from build-demo-studio.py`,
      );
    }
  }
  return errors;
}

function main() {
  const calPath = path.join(ROOT, 'docs/calibration-summary.json');
  if (!fs.existsSync(calPath)) {
    if (process.argv.includes('--allow-missing')) {
      console.log('CLAIM CHECK SKIPPED: docs/calibration-summary.json not yet published (Phase A1).');
      process.exit(0);
    }
    console.error('CLAIM CHECK FAIL: docs/calibration-summary.json is missing.');
    process.exit(1);
  }
  const cal = JSON.parse(fs.readFileSync(calPath, 'utf8'));
  const expected = buildExpectedClaims(cal);
  if (!expected) {
    console.error('CLAIM CHECK FAIL: unable to derive expected claims from docs/calibration-summary.json.');
    process.exit(1);
  }

  const errors = [];
  const htmlTargets = Object.keys(REQUIRED_HTML_CLAIMS);
  for (const rel of htmlTargets) {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) {
      errors.push(`${rel}: file missing`);
      continue;
    }
    const found = extractHtmlClaims(fs.readFileSync(abs, 'utf8'));
    for (const missingKey of checkMissingClaims(found, REQUIRED_HTML_CLAIMS[rel])) {
      errors.push(`${rel}: missing required data-claim="${missingKey}"`);
    }
    for (const [k, v] of Object.entries(found)) {
      if (k in expected && v !== expected[k]) {
        errors.push(`${rel} [data-claim="${k}"]: got "${v}", expected "${expected[k]}"`);
      }
    }
  }

  const mdTargets = Object.keys(REQUIRED_MD_CLAIMS);
  for (const rel of mdTargets) {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) {
      errors.push(`${rel}: file missing`);
      continue;
    }
    const found = extractMdClaims(fs.readFileSync(abs, 'utf8'));
    for (const missingKey of checkMissingClaims(found, REQUIRED_MD_CLAIMS[rel])) {
      errors.push(`${rel}: missing required CLAIM:${missingKey}`);
    }
    for (const [k, v] of Object.entries(found)) {
      if (k in expected && v !== expected[k]) {
        errors.push(`${rel} [CLAIM:${k}]: got "${v}", expected "${expected[k]}"`);
      }
    }
  }

  for (const [rel, expectedTarget] of Object.entries(REDIRECT_STUBS)) {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) {
      errors.push(`${rel}: redirect stub file missing`);
      continue;
    }
    errors.push(...checkRedirectStub(rel, fs.readFileSync(abs, 'utf8'), expectedTarget));
  }

  const pkgPath = path.join(ROOT, 'package.json');
  const lockPath = path.join(ROOT, 'package-lock.json');
  const pyprojectPath = path.join(ROOT, 'pyproject.toml');
  const buildPath = path.join(ROOT, 'scripts/build-demo-studio.py');
  const indexPath = path.join(ROOT, 'docs/index.html');
  const clPath = path.join(ROOT, 'CHANGELOG.md');
  const enPath = path.join(ROOT, 'README.md');
  const cnPath = path.join(ROOT, 'README_CN.md');
  if (
    fs.existsSync(pkgPath) &&
    fs.existsSync(buildPath) &&
    fs.existsSync(indexPath) &&
    fs.existsSync(clPath) &&
    fs.existsSync(enPath) &&
    fs.existsSync(cnPath)
  ) {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    let packageLockVersion = '';
    let packageLockRootVersion = '';
    if (fs.existsSync(lockPath)) {
      const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
      packageLockVersion = String(lock.version || '');
      packageLockRootVersion = String(lock.packages?.['']?.version || '');
    }
    let pyprojectVersion = '';
    if (fs.existsSync(pyprojectPath)) {
      const pyText = fs.readFileSync(pyprojectPath, 'utf8');
      const mVer = pyText.match(/^\s*version\s*=\s*"([^"]+)"/m);
      pyprojectVersion = mVer ? mVer[1] : '';
    }
    errors.push(
      ...checkVersionAndTestCounts({
        packageVersion: pkg.version,
        packageLockVersion,
        packageLockRootVersion,
        pyprojectVersion,
        readmeEn: fs.readFileSync(enPath, 'utf8'),
        readmeCn: fs.readFileSync(cnPath, 'utf8'),
        changelog: fs.readFileSync(clPath, 'utf8'),
        buildScript: fs.readFileSync(buildPath, 'utf8'),
        indexHtml: fs.readFileSync(indexPath, 'utf8'),
      }),
    );
  }

  if (errors.length > 0) {
    console.error('CLAIM CHECK FAIL:');
    for (const e of errors) console.error(`  - ${e}`);
    process.exit(1);
  }
  console.log(`CLAIM CHECK PASS (checked ${Object.keys(expected).length} canonical claims + required keys).`);
}

if (process.argv[1]?.endsWith('verify-claims.mjs')) {
  main();
}
