#!/usr/bin/env node
/**
 * Idempotently initializes database schema (if needed) and seeds the 8 built-in Demo cases.
 */

import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import pg from 'pg';

const ROOT = process.cwd();
const INIT_SQL = path.join(ROOT, 'database', 'init.sql');
const SEED_SQL = path.join(ROOT, 'database', 'seed-demo.sql');

async function main() {
  const connectionString =
    process.env.DATABASE_URL?.trim() ||
    'postgresql://postgres:postgres@localhost:5432/agent_eval_studio';

  const pool = new pg.Pool({ connectionString });
  try {
    if (process.argv.includes('--with-init')) {
      const initSql = fs.readFileSync(INIT_SQL, 'utf8');
      await pool.query(initSql);
      console.log('Schema initialized from database/init.sql');
    }

    const seedSql = fs.readFileSync(SEED_SQL, 'utf8');
    await pool.query(seedSql);

    const res = await pool.query(
      'SELECT count(*)::int AS total FROM "test_case" WHERE "active" = true',
    );
    const total = res.rows[0]?.total ?? 0;
    console.log(`SEED DEMO OK: ${total} active cases ready (idempotent).`);
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error('SEED DEMO FAILED:', err instanceof Error ? err.message : err);
  process.exit(1);
});
