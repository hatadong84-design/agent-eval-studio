import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

export const PROBE_TMP_ROOT =
  process.env.PROBE_TMP_ROOT || join(tmpdir(), 'agent-eval-runtime');
export const PROBE_PYLIBS_DIR = join(PROBE_TMP_ROOT, 'pylib');
export const PROBE_SCRIPTS_DIR = join(PROBE_TMP_ROOT, 'scripts');
export const PROBE_SHOTS_DIR = join(PROBE_TMP_ROOT, 'shots');
export const PROBE_BROWSERS_DIR = join(PROBE_TMP_ROOT, 'browsers');
export const PROBE_PLAYWRIGHT_VERSION = '1.65.2';

export const PROBE_LAUNCH_ARGS = [
  '--no-sandbox',
  '--disable-dev-shm-usage',
  '--disable-gpu',
  '--hide-scrollbars',
];

const CHROME_CANDIDATES = [
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  process.env.PROGRAMFILES
    ? join(process.env.PROGRAMFILES, 'Google', 'Chrome', 'Application', 'chrome.exe')
    : '',
  process.env['PROGRAMFILES(X86)']
    ? join(
        process.env['PROGRAMFILES(X86)'],
        'Google',
        'Chrome',
        'Application',
        'chrome.exe',
      )
    : '',
  process.env.LOCALAPPDATA
    ? join(
        process.env.LOCALAPPDATA,
        'Google',
        'Chrome',
        'Application',
        'chrome.exe',
      )
    : '',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
].filter((item): item is string => Boolean(item));

export function ensureProbeDirs(): void {
  for (const dir of [
    PROBE_TMP_ROOT,
    PROBE_PYLIBS_DIR,
    PROBE_SCRIPTS_DIR,
    PROBE_SHOTS_DIR,
    PROBE_BROWSERS_DIR,
  ]) {
    mkdirSync(dir, { recursive: true });
  }
}

export function resolvePlaywrightBrowsersRoot(): string | null {
  const configured = process.env.PLAYWRIGHT_BROWSERS_PATH?.trim();
  const candidates = [
    configured,
    process.platform === 'win32' && process.env.LOCALAPPDATA
      ? join(process.env.LOCALAPPDATA, 'ms-playwright')
      : null,
    process.platform === 'darwin'
      ? join(homedir(), 'Library', 'Caches', 'ms-playwright')
      : null,
    join(homedir(), '.cache', 'ms-playwright'),
    '/root/.cache/ms-playwright',
  ].filter((item): item is string => Boolean(item));
  for (const root of candidates) {
    if (existsSync(root)) return root;
  }
  return null;
}

function findPlaywrightExecutable(root: string): string | null {
  try {
    const entries = readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()
      .reverse();
    const relativePaths = [
      'chrome-headless-shell-linux64/chrome-headless-shell',
      'chrome-linux/headless_shell',
      'chrome-linux/chrome-headless-shell',
      'chrome-headless-shell-mac-arm64/chrome-headless-shell',
      'chrome-headless-shell-mac-x64/chrome-headless-shell',
      'chrome-headless-shell-win64/chrome-headless-shell.exe',
      'chrome-linux/chrome',
      'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
      'chrome-win/chrome.exe',
      'chrome-win64/chrome.exe',
    ];
    for (const entry of entries) {
      if (
        !entry.startsWith('chromium_headless_shell-') &&
        !entry.startsWith('chromium-')
      ) {
        continue;
      }
      for (const relativePath of relativePaths) {
        const candidate = join(root, entry, relativePath);
        if (existsSync(candidate)) return candidate;
      }
    }
  } catch {
    return null;
  }
  return null;
}

export function resolvePlaywrightChromiumExecutable(): string | null {
  const root = resolvePlaywrightBrowsersRoot();
  return root ? findPlaywrightExecutable(root) : null;
}

export function resolveChromeExecutable(): string | null {
  const envCandidates = [
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    process.env.CHROME_PATH,
  ].filter((item): item is string => Boolean(item));
  for (const candidate of envCandidates) {
    if (existsSync(candidate)) return candidate;
  }
  for (const candidate of CHROME_CANDIDATES) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return resolvePlaywrightChromiumExecutable();
}

export function resolveHeadlessShellExecutable(): string | null {
  return findPlaywrightExecutable(PROBE_BROWSERS_DIR) ?? resolveChromeExecutable();
}

export function resolveBrowserExecutable(): string | null {
  return resolveHeadlessShellExecutable() ?? resolveChromeExecutable();
}

export function isPlaywrightInstalled(): boolean {
  return existsSync(join(PROBE_PYLIBS_DIR, 'playwright', '__init__.py'));
}
