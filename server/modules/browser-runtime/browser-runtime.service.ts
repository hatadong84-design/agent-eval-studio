import {
  existsSync,
  promises as fs,
  mkdirSync,
  readdirSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { describeCommandError, runCommand } from '../runtime-env/probe-command';
import {
  PROBE_BROWSERS_DIR,
  resolveChromeExecutable,
  resolvePlaywrightBrowsersRoot,
  resolvePlaywrightChromiumExecutable,
} from '../runtime-env/probe-paths';

const BUNDLE_DIRS = [
  join(__dirname, '../../assets/browser'),
  join(process.cwd(), 'server/assets/browser'),
];
const RUNTIME_ROOT = process.env.TEST_RUNTIME_ROOT
  ? join(process.env.TEST_RUNTIME_ROOT, 'browser-runtime')
  : join(tmpdir(), 'agent-eval-studio', 'browser-runtime');
const BROWSERS_DIR = join(RUNTIME_ROOT, 'browsers');

export interface BrowserRuntimePaths {
  root: string;
  executable: string;
  libPath: string;
  nssPath: string;
  fontConfigFile: string;
  fontsDir: string;
  version: string;
  bundleSha256: string;
}

interface BundleManifest {
  sha256?: string;
  builtAt?: string;
  source?: string;
}

@Injectable()
export class BrowserRuntimeService {
  private readonly logger = new Logger('BrowserRuntime');
  private cached: BrowserRuntimePaths | null = null;
  private localBrowsersPath: string | null = null;

  get browsersPath(): string {
    return (
      process.env.PLAYWRIGHT_BROWSERS_PATH ||
      this.localBrowsersPath ||
      BROWSERS_DIR
    );
  }

  async ensure(): Promise<BrowserRuntimePaths> {
    if (this.cached) {
      return this.cached;
    }
    const localExecutable = resolvePlaywrightChromiumExecutable();
    const localBrowsersRoot = resolvePlaywrightBrowsersRoot();
    const systemChrome = resolveChromeExecutable();
    if (systemChrome) {
      if (localExecutable && systemChrome === localExecutable) {
        this.localBrowsersPath = localBrowsersRoot;
      }
      const checked = await this.verify(systemChrome);
      if (checked.ok) {
        this.logger.log(`使用系统浏览器作为执行内核：${systemChrome}`);
        return this.cache({
          executable: systemChrome,
          libPath: join(RUNTIME_ROOT, 'lib'),
          bundleSha256: '',
          version: checked.version,
        });
      }
      this.logger.warn(
        `系统浏览器不可用，改用内置运行库：${checked.output.slice(0, 300)}`,
      );
    }
    const manifest = await this.readManifest();
    const markerFile = join(RUNTIME_ROOT, '.bundle.sha256');
    const libPath = join(RUNTIME_ROOT, 'lib');
    const storedSha = manifest.sha256
      ? await this.readMarker(markerFile)
      : null;
    const currentShell = this.findShell();
    if (
      storedSha &&
      storedSha === manifest.sha256 &&
      currentShell &&
      existsSync(libPath)
    ) {
      const cachedVerify = await this.verify(currentShell);
      if (cachedVerify.ok) {
        return this.cache({
          executable: currentShell,
          libPath,
          bundleSha256: storedSha,
          version: cachedVerify.version,
        });
      }
    }
    const bundleFile = await this.resolveBundleArchive();
    if (!bundleFile) {
      throw new ServiceUnavailableException(
        `内置浏览器运行库缺失（查找目录：${BUNDLE_DIRS.join('、')}）`,
      );
    }
    try {
      rmSync(join(RUNTIME_ROOT, 'lib'), { recursive: true, force: true });
      rmSync(join(RUNTIME_ROOT, 'nss'), { recursive: true, force: true });
      rmSync(join(RUNTIME_ROOT, 'fonts'), { recursive: true, force: true });
      rmSync(join(RUNTIME_ROOT, 'fonts.conf'), { force: true });
      mkdirSync(RUNTIME_ROOT, { recursive: true });
      await runCommand('tar', ['-xzf', bundleFile, '-C', RUNTIME_ROOT], {
        timeout: 120000,
      });
    } catch (error) {
      throw new ServiceUnavailableException(
        `内置浏览器运行库解包失败：${describeCommandError(error).slice(0, 800)}`,
      );
    }
    const executable = this.findShell();
    if (!executable) {
      throw new ServiceUnavailableException(
        `内置运行库未包含 headless shell（${BROWSERS_DIR}），需要安装 chromium-headless-shell`,
      );
    }
    if (executable.startsWith(RUNTIME_ROOT)) {
      await fs.chmod(executable, 0o755);
    }
    const verified = await this.verify(executable);
    if (!verified.ok) {
      throw new ServiceUnavailableException(
        `内置浏览器自检失败：${verified.output}`,
      );
    }
    if (manifest.sha256) {
      await fs.writeFile(markerFile, manifest.sha256, 'utf8');
    }
    this.logger.log(`内置浏览器运行库就绪：${verified.version}`);
    return this.cache({
      executable,
      libPath,
      bundleSha256: manifest.sha256 ?? '',
      version: verified.version,
    });
  }

  kernelPresent(): boolean {
    return this.resolveShell() !== null;
  }

  async verifyKernel(): Promise<{ ok: boolean; detail: string }> {
    try {
      const paths = await this.ensure();
      const result = await this.verify(paths.executable);
      return {
        ok: result.ok,
        detail: result.ok
          ? `内核可用：${result.version}`
          : `内核自检失败：${result.output.slice(0, 400)}`,
      };
    } catch (error) {
      return {
        ok: false,
        detail: describeCommandError(error).slice(0, 400),
      };
    }
  }

  getEnvPatch(): Record<string, string> {
    if (!this.cached) {
      return {};
    }
    const { executable, libPath, nssPath, fontConfigFile, root } = this.cached;
    const libraryPath = [libPath, nssPath, process.env.LD_LIBRARY_PATH ?? '']
      .filter((item) => item.length > 0)
      .join(':');
    const localRuntime =
      !existsSync(libPath) && !existsSync(fontConfigFile);
    const env: Record<string, string> = {
      PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH: executable,
      CHROME_PATH: executable,
      PLAYWRIGHT_BROWSERS_PATH: this.browsersPath,
    };
    if (!localRuntime) {
      env.LD_LIBRARY_PATH = libraryPath;
      env.FONTCONFIG_FILE = fontConfigFile;
      env.FONTCONFIG_PATH = root;
    }
    return env;
  }

  async verify(
    executable: string,
  ): Promise<{ ok: boolean; output: string; version: string }> {
    const libPath = join(RUNTIME_ROOT, 'lib');
    const nssPath = join(RUNTIME_ROOT, 'nss');
    const fontConfigFile = join(RUNTIME_ROOT, 'fonts.conf');
    const env: NodeJS.ProcessEnv = { ...process.env };
    if (existsSync(libPath) || existsSync(fontConfigFile)) {
      env.LD_LIBRARY_PATH = [libPath, nssPath, process.env.LD_LIBRARY_PATH ?? '']
        .filter((item) => item.length > 0)
        .join(':');
      env.FONTCONFIG_FILE = fontConfigFile;
      env.FONTCONFIG_PATH = RUNTIME_ROOT;
    }
    try {
      const { stdout } = await runCommand(executable, ['--version'], {
        timeout: 20000,
        env,
      });
      const version = stdout.trim() || '（无输出）';
      return { ok: true, output: version, version };
    } catch (error) {
      return {
        ok: false,
        output: describeCommandError(error).slice(0, 1200),
        version: '',
      };
    }
  }

  private cache(
    input: Pick<
      BrowserRuntimePaths,
      'executable' | 'libPath' | 'bundleSha256' | 'version'
    >,
  ): BrowserRuntimePaths {
    this.cached = {
      root: RUNTIME_ROOT,
      executable: input.executable,
      libPath: input.libPath,
      nssPath: join(RUNTIME_ROOT, 'nss'),
      fontConfigFile: join(RUNTIME_ROOT, 'fonts.conf'),
      fontsDir: join(RUNTIME_ROOT, 'fonts'),
      version: input.version,
      bundleSha256: input.bundleSha256,
    };
    return this.cached;
  }

  private resolveShell(): string | null {
    return this.findShell() ?? resolveChromeExecutable();
  }

  private findShell(): string | null {
    return (
      this.findShellIn(BROWSERS_DIR) ?? this.findShellIn(PROBE_BROWSERS_DIR)
    );
  }

  private findShellIn(root: string): string | null {
    try {
      const entries = readdirSync(root, { withFileTypes: true });
      for (const entry of entries) {
        if (
          !entry.isDirectory() ||
          !entry.name.startsWith('chromium_headless_shell-')
        ) {
          continue;
        }
        const candidate = join(
          root,
          entry.name,
          'chrome-headless-shell-linux64',
          'chrome-headless-shell',
        );
        if (existsSync(candidate)) {
          return candidate;
        }
      }
    } catch {
      return null;
    }
    return null;
  }

  private async resolveBundleArchive(): Promise<string | null> {
    const parts = this.resolveBundleParts();
    if (parts.length > 0) {
      const target = join(RUNTIME_ROOT, '.bundle.tar.gz');
      mkdirSync(RUNTIME_ROOT, { recursive: true });
      await fs.writeFile(target, Buffer.alloc(0));
      for (const part of parts) {
        const chunk = await fs.readFile(part);
        await fs.appendFile(target, chunk);
      }
      return target;
    }
    return this.resolveBundleFile('browser-runtime.tar.gz');
  }

  private resolveBundleParts(): string[] {
    for (const dir of BUNDLE_DIRS) {
      try {
        const names = readdirSync(dir)
          .filter((name) =>
            /^browser-runtime[.]tar[.]gz[.]part[0-9]+$/u.test(name),
          )
          .sort();
        if (names.length > 0) {
          return names.map((name) => join(dir, name));
        }
      } catch {
        continue;
      }
    }
    return [];
  }

  private resolveBundleFile(name: string): string | null {
    for (const dir of BUNDLE_DIRS) {
      const candidate = join(dir, name);
      if (existsSync(candidate)) {
        return candidate;
      }
    }
    return null;
  }

  private async readManifest(): Promise<BundleManifest> {
    const file = this.resolveBundleFile('manifest.json');
    if (!file) {
      throw new ServiceUnavailableException(
        `内置运行库清单缺失（查找目录：${BUNDLE_DIRS.join('、')}）`,
      );
    }
    try {
      const raw = await fs.readFile(file, 'utf8');
      return JSON.parse(raw) as BundleManifest;
    } catch (error) {
      throw new ServiceUnavailableException(
        `内置运行库清单不可读：${describeCommandError(error).slice(0, 400)}`,
      );
    }
  }

  private async readMarker(path: string): Promise<string | null> {
    try {
      return (await fs.readFile(path, 'utf8')).trim();
    } catch {
      return null;
    }
  }
}
