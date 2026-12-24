#!/usr/bin/env node
/**
 * Open-source repository hygiene & secret-leakage gate.
 *
 * Cross-platform (Windows / macOS / Linux), zero external dependencies.
 * - Always runs built-in generic security regex rules (safe to publish).
 * - Optionally loads a local private blocklist (.hygiene-blocklist.local.json by default, gitignored).
 * - Never prints raw matched secret values (always masked).
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const ROOT = process.cwd();

const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  '.vite',
  '.venv',
  'venv',
  '__pycache__',
  'storage',
]);

const SKIP_FILES = new Set([
  '.hygiene-blocklist.local.json',
  'package-lock.json',
]);

const TEXT_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.mjs',
  '.cjs',
  '.json',
  '.jsonl',
  '.sql',
  '.md',
  '.html',
  '.css',
  '.scss',
  '.yaml',
  '.yml',
  '.py',
  '.sh',
  '.ps1',
]);

const ALLOWED_EMAIL_DOMAINS = new Set([
  'example.com',
  'example.org',
  'example.net',
  'example.invalid',
  'localhost',
]);

const PLACEHOLDER_VALUE_RE =
  /^(?:""|''|\s*|your_[a-z0-9_]+|changeme|placeholder|example[_-]?[a-z0-9_-]*|replace[_-]?me|dummy[_-]?[a-z0-9_-]*|test[_-]?[a-z0-9_-]*|mock[_-]?[a-z0-9_-]*|\*+|x+|\$\{[^}]+\}|<[^>]+>)$/i;

const GENERIC_RULES = [
  {
    id: 'SECRET_PREFIX',
    pattern:
      /\b(?:sk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{35}|ghp_[A-Za-z0-9]{36}|gho_[A-Za-z0-9]{36}|AKIA[0-9A-Z]{16}|xox[bp]-[0-9A-Za-z-]{20,}|SG\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,})\b/g,
  },
  {
    id: 'PRIVATE_KEY_HEADER',
    pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |)PRIVATE KEY-----/g,
  },
  {
    id: 'JWT_OR_BEARER_LITERAL',
    pattern:
      /(?:\bBearer\s+[A-Za-z0-9._-]{24,}\b|\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b)/g,
  },
  {
    id: 'PRIVATE_IPV4',
    pattern:
      /\b(?:10\.(?:\d{1,3}\.){2}\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3})\b/g,
  },
  {
    id: 'HARDCODED_SENSITIVE_ASSIGNMENT',
    pattern:
      /\b(?:API_KEY|SECRET_KEY|APP_SECRET|ACCESS_TOKEN|PRIVATE_KEY|LOGIN_PASS|DB_PASSWORD|SIGNING_SECRET)\s*[:=]\s*(['"]?)([^\s'"`,;]{6,})\1/gi,
    filterMatch(match, relPath) {
      const quote = match[1] || '';
      const value = (match[2] || '').trim();
      if (!value || PLACEHOLDER_VALUE_RE.test(value)) return false;
      if (relPath === '.env.example' && PLACEHOLDER_VALUE_RE.test(value)) return false;
      // Ignore unquoted code expressions / identifiers (not string literals) in source files
      const isCodeFile = /\.(?:ts|tsx|js|mjs|cjs|py)$/i.test(relPath);
      if (isCodeFile && !quote) {
        if (
          /^(?:process\.env\.|os\.environ|env\.|req\.|options\.|config\.|this\.|input\.|dto\.|body\.|String\(|Boolean\()/.test(
            value,
          )
        ) {
          return false;
        }
        if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(value)) {
          return false;
        }
      }
      // Ignore TypeScript type annotations such as `API_KEY: string`
      if (/^(?:string|number|boolean|unknown|null|undefined)$/i.test(value)) {
        return false;
      }
      return true;
    },
  },
  {
    id: 'NON_PLACEHOLDER_EMAIL',
    pattern: /\b[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g,
    filterMatch(match) {
      const domain = (match[1] || '').toLowerCase();
      return !ALLOWED_EMAIL_DOMAINS.has(domain);
    },
  },
  {
    id: 'CN_MOBILE_LITERAL',
    pattern: /(?<!\d)1[3-9]\d{9}(?!\d)/g,
  },
  {
    id: 'INTERNAL_CORP_DOMAIN',
    pattern: /\bhttps?:\/\/[a-z0-9.-]+\.(?:internal|corp|intranet|lan|localdomain)(?::\d+)?\b/gi,
  },
  {
    id: 'PRIVATE_COLLAB_URL',
    pattern:
      /\bhttps?:\/\/[a-z0-9.-]*(?:feishu\.cn|larksuite\.com|dingtalk\.com|kdocs\.cn|yuque\.com)\/[^\s'"`)]+/gi,
  },
];

function parseArgs(argv) {
  let blocklistPath = null;
  let noLocalBlocklist = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--no-local-blocklist') {
      noLocalBlocklist = true;
    } else if (arg === '--blocklist' && argv[i + 1]) {
      blocklistPath = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--blocklist=')) {
      blocklistPath = arg.slice('--blocklist='.length);
    }
  }
  return { blocklistPath, noLocalBlocklist };
}

function loadBlocklistEntries(filePath) {
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  const entries = [];
  if (Array.isArray(raw)) {
    for (const term of raw) {
      if (typeof term === 'string' && term.trim()) {
        entries.push({ category: 'BLOCKLIST', term: term.trim() });
      }
    }
  } else if (raw && typeof raw === 'object') {
    const groups = raw.categories && typeof raw.categories === 'object' ? raw.categories : raw;
    for (const [category, items] of Object.entries(groups)) {
      if (!Array.isArray(items)) continue;
      for (const term of items) {
        if (typeof term === 'string' && term.trim()) {
          entries.push({
            category: `BLOCKLIST:${category.toUpperCase()}`,
            term: term.trim(),
          });
        }
      }
    }
  }
  return entries;
}

function isBinaryBuffer(buf) {
  const limit = Math.min(buf.length, 4096);
  for (let i = 0; i < limit; i += 1) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function shouldScanFile(filePath, fileName) {
  if (SKIP_FILES.has(fileName)) return false;
  if (fileName === '.env.example') return true;
  const ext = path.extname(fileName).toLowerCase();
  return TEXT_EXTENSIONS.has(ext);
}

function walkFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walkFiles(path.join(dir, entry.name), out);
    } else if (entry.isFile()) {
      const full = path.join(dir, entry.name);
      if (shouldScanFile(full, entry.name)) {
        out.push(full);
      }
    }
  }
  return out;
}

function maskHit(ruleId) {
  return `[MATCH:${ruleId}]`;
}

function main() {
  const { blocklistPath, noLocalBlocklist } = parseArgs(process.argv.slice(2));
  let blocklistEntries = [];
  let blocklistSummary = 'none';

  if (noLocalBlocklist) {
    blocklistSummary = 'disabled (--no-local-blocklist)';
    console.log(
      'INFO: Running generic hygiene rules only (--no-local-blocklist).',
    );
  } else {
    const resolved = blocklistPath
      ? path.resolve(ROOT, blocklistPath)
      : path.join(ROOT, '.hygiene-blocklist.local.json');
    if (fs.existsSync(resolved)) {
      blocklistEntries = loadBlocklistEntries(resolved);
      blocklistSummary = `${path.basename(resolved)} (${blocklistEntries.length} terms)`;
    } else if (blocklistPath) {
      console.error(`ERROR: Specified blocklist not found: ${resolved}`);
      process.exit(2);
    } else {
      blocklistSummary = 'generic rules only (no .hygiene-blocklist.local.json)';
      console.log(
        'INFO: .hygiene-blocklist.local.json not found; running generic security hygiene rules only.',
      );
    }
  }

  const files = walkFiles(ROOT);
  const findings = [];

  for (const fullPath of files) {
    const relPath = path.relative(ROOT, fullPath).split(path.sep).join('/');
    // Never fail on the hygiene script's own regex definitions
    const isSelfScript = relPath === 'scripts/check-open-source-hygiene.mjs';
    const buf = fs.readFileSync(fullPath);
    if (isBinaryBuffer(buf)) continue;
    const text = buf.toString('utf8');
    const lines = text.split(/\r?\n/);

    for (let idx = 0; idx < lines.length; idx += 1) {
      const line = lines[idx];
      const lineNo = idx + 1;

      if (!isSelfScript) {
        for (const rule of GENERIC_RULES) {
          rule.pattern.lastIndex = 0;
          let match;
          while ((match = rule.pattern.exec(line)) !== null) {
            if (rule.filterMatch && !rule.filterMatch(match, relPath)) {
              continue;
            }
            findings.push({
              rule: rule.id,
              file: relPath,
              line: lineNo,
            });
            break;
          }
        }
      }

      if (blocklistEntries.length > 0) {
        const lowered = line.toLowerCase();
        const hitCategories = new Set();
        for (const entry of blocklistEntries) {
          if (hitCategories.has(entry.category)) continue;
          if (lowered.includes(entry.term.toLowerCase())) {
            hitCategories.add(entry.category);
            findings.push({
              rule: entry.category,
              file: relPath,
              line: lineNo,
            });
          }
        }
      }
    }
  }

  if (findings.length > 0) {
    for (const item of findings) {
      console.error(
        `[${item.rule}] ${item.file}:${item.line} (${maskHit(item.rule)})`,
      );
    }
    console.error(
      `HYGIENE FAIL (${findings.length} findings across ${files.length} files; blocklist: ${blocklistSummary})`,
    );
    process.exit(1);
  }

  console.log(
    `HYGIENE PASS (0 findings, scanned ${files.length} files; blocklist: ${blocklistSummary})`,
  );
  process.exit(0);
}

main();
