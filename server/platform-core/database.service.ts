import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from '../database/schema';

export const PG_POOL = Symbol('PG_POOL');
export const DRIZZLE_DATABASE = Symbol('DRIZZLE_DATABASE');

export type Database = NodePgDatabase<typeof schema>;
/** 兼容既有服务类型标注的别名，底层为标准 node-postgres Drizzle 实例 */
export type PostgresJsDatabase = Database;

export function createPgPool(): Pool {
  const connectionString =
    process.env.DATABASE_URL?.trim() ||
    'postgresql://postgres:postgres@localhost:5432/agent_eval_studio';
  return new Pool({
    connectionString,
    max: Number(process.env.PG_POOL_MAX || '10'),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });
}

export function createDrizzleDatabase(pool: Pool): Database {
  return drizzle(pool, { schema });
}

@Injectable()
export class DatabaseHealthService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DatabaseHealthService.name);

  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  async onModuleInit(): Promise<void> {
    if (process.env.SKIP_DB_HEALTH_CHECK === 'true') {
      return;
    }
    const result = await this.checkConnection();
    if (result.ok) {
      this.logger.log(`PostgreSQL connected (${result.latencyMs}ms)`);
    } else {
      this.logger.warn(
        `PostgreSQL initial ping failed (will retry on demand): ${result.error}`,
      );
    }
  }

  async checkConnection(): Promise<{
    ok: boolean;
    latencyMs: number;
    error?: string;
  }> {
    const start = Date.now();
    try {
      await this.pool.query('SELECT 1');
      return { ok: true, latencyMs: Date.now() - start };
    } catch (error) {
      return {
        ok: false,
        latencyMs: Date.now() - start,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end().catch(() => undefined);
  }
}
