import { lazy, type ComponentType } from 'react';

const RELOAD_KEY = 'chunk-reload-at';
const RELOAD_GUARD_MS = 10_000;

const shouldReload = (): boolean => {
  const last = Number(sessionStorage.getItem(RELOAD_KEY) ?? '0');
  if (Number.isFinite(last) && Date.now() - last < RELOAD_GUARD_MS) {
    return false;
  }

  sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  return true;
};

export const lazyWithRetry = (
  loader: () => Promise<{ default: ComponentType }>,
) =>
  lazy(async () => {
    try {
      return await loader();
    } catch (error) {
      if (!shouldReload()) {
        throw error;
      }

      window.location.reload();
      return new Promise<never>(() => {});
    }
  });
