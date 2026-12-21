export type ExecutorMode = 'inline' | 'worker' | 'local';

export const WORKER_OFFLINE_MS = 45_000;

let effectiveMode: ExecutorMode | null = null;

export const configuredExecutorMode = (): ExecutorMode => {
  const mode = process.env.TEST_EXECUTOR_MODE;
  if (mode === 'worker') return 'worker';
  if (mode === 'inline') return 'inline';
  return 'local';
};

export const pinExecutorMode = (mode: ExecutorMode): void => {
  effectiveMode = mode;
};

export const effectiveExecutorMode = (): ExecutorMode =>
  effectiveMode ?? configuredExecutorMode();

export const isWorkerMode = (): boolean => effectiveExecutorMode() === 'worker';

export const isInlineMode = (): boolean => effectiveExecutorMode() === 'inline';
