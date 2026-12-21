import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { promises as fs } from 'node:fs';
import { join, resolve } from 'node:path';
import { Logger } from '@nestjs/common';
import { PROBE_TMP_ROOT } from './probe-paths';
import { runCommand } from './probe-command';

const logger = new Logger('ProbePydeps');

const PYDEPS_DIRS = [
  resolve(__dirname, '../../assets/pydeps'),
  resolve(process.cwd(), 'server/assets/pydeps'),
];

interface PydepsManifest {
  packages?: string[];
  bundleSha256?: string;
  parts?: Array<{ name: string; sha256: string; bytes: number }>;
}

export function resolvePydepsDir(): string | null {
  for (const dir of PYDEPS_DIRS) {
    if (existsSync(join(dir, 'manifest.json'))) return dir;
  }
  return null;
}

export async function prepareOfflineWheels(): Promise<string | null> {
  const dir = resolvePydepsDir();
  if (!dir) return null;
  let manifest: PydepsManifest;
  try {
    manifest = JSON.parse(
      await fs.readFile(join(dir, 'manifest.json'), 'utf8'),
    ) as PydepsManifest;
  } catch {
    return null;
  }
  const workRoot = join(PROBE_TMP_ROOT, 'pydeps');
  const wheelsDir = join(workRoot, 'wheels');
  const okMarker = join(
    workRoot,
    `.offline-ok-${manifest.bundleSha256 ?? 'none'}`,
  );
  if (existsSync(okMarker) && existsSync(wheelsDir)) return wheelsDir;
  let parts: string[] = [];
  try {
    parts = readdirSync(dir)
      .filter((name) => /^pydeps[.]tar[.]gz[.]part[0-9]+$/u.test(name))
      .sort()
      .map((name) => join(dir, name));
  } catch {
    return null;
  }
  if (parts.length === 0) return null;
  const archive = join(workRoot, 'pydeps.tar.gz');
  mkdirSync(workRoot, { recursive: true });
  await fs.writeFile(archive, Buffer.alloc(0));
  for (const part of parts) {
    await fs.appendFile(archive, await fs.readFile(part));
  }
  if (manifest.bundleSha256) {
    const digest = createHash('sha256')
      .update(await fs.readFile(archive))
      .digest('hex');
    if (digest !== manifest.bundleSha256) {
      logger.warn('依赖离线包 sha256 不匹配，跳过离线安装');
      return null;
    }
  }
  await fs.rm(wheelsDir, { recursive: true, force: true });
  mkdirSync(wheelsDir, { recursive: true });
  await runCommand('tar', ['-xzf', archive, '-C', wheelsDir], {
    timeout: 120_000,
    cwd: workRoot,
  });
  writeFileSync(okMarker, new Date().toISOString(), 'utf8');
  return wheelsDir;
}
