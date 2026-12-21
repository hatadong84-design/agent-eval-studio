#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const ROOT = process.cwd();
const SCAN_DIRS = ['tests', 'server'];
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git']);

function collectTests(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) collectTests(full, out);
    } else if (
      entry.isFile() &&
      (/\.test\.(?:cjs|mjs|js)$/.test(entry.name) ||
        /^test_.*\.(?:cjs|mjs|js)$/.test(entry.name))
    ) {
      out.push(full);
    }
  }
  return out;
}

const files = SCAN_DIRS.flatMap((d) => collectTests(path.join(ROOT, d))).sort();
if (files.length === 0) {
  console.error('No Node test files found.');
  process.exit(1);
}

const result = spawnSync(process.execPath, ['--test', ...files], {
  stdio: 'inherit',
});
process.exit(result.status ?? 1);
