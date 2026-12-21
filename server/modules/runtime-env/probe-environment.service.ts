import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  DRIZZLE_DATABASE,
  type PostgresJsDatabase,
} from '@server/platform-core';
import { appBoot } from '../../database/schema';
import type { ProbeEnvironment } from '@shared/api.interface';
import { describeCommandError, runCommand } from './probe-command';
import {
  PROBE_TMP_ROOT,
  ensureProbeDirs,
  resolveChromeExecutable,
} from './probe-paths';

const logger = new Logger('ProbeEnvironment');

@Injectable()
export class ProbeEnvironmentService {
  readonly bootId: string = randomUUID();
  readonly processStartedAt: Date = new Date();

  private bootRegistered = false;
  private cache: ProbeEnvironment | null = null;

  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
  ) {}

  async ensureBoot(env: string): Promise<ProbeEnvironment> {
    if (this.bootRegistered && this.cache) {
      return this.cache;
    }

    ensureProbeDirs();
    const chromePath = resolveChromeExecutable();
    const environment: ProbeEnvironment = {
      bootId: this.bootId,
      env,
      pid: process.pid,
      nodeVersion: process.version,
      cwd: process.cwd(),
      cwdWritable: await this.checkWritable(join(process.cwd(), '.probe-write-test')),
      tmpWritable: await this.checkWritable(join(PROBE_TMP_ROOT, '.write-test')),
      chromePath,
      chromeVersion: await this.readChromeVersion(chromePath),
      startedAt: this.processStartedAt.toISOString(),
    };

    try {
      await this.db
        .insert(appBoot)
        .values({
          bootId: this.bootId,
          startedAt: this.processStartedAt,
          pid: process.pid,
          nodeEnv: process.env.NODE_ENV ?? 'development',
          cwd: process.cwd(),
          chromePath: environment.chromePath,
          chromeVersion: environment.chromeVersion,
        })
        .onConflictDoNothing({ target: appBoot.bootId });
    } catch (error) {
      logger.error('登记实例启动信息失败', describeCommandError(error));
    }

    this.bootRegistered = true;
    this.cache = environment;
    return environment;
  }

  async readChromeVersion(chromePath: string | null): Promise<string | null> {
    if (!chromePath) {
      return null;
    }
    try {
      const { stdout } = await runCommand(chromePath, ['--version'], { timeout: 10000 });
      return stdout.trim() || null;
    } catch {
      return null;
    }
  }

  private async checkWritable(target: string): Promise<boolean> {
    try {
      await fs.writeFile(target, 'probe', 'utf8');
      await fs.unlink(target);
      return true;
    } catch {
      return false;
    }
  }
}
