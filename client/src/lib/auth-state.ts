export interface AuthSnapshot {
  unauthorized: boolean;
  loginUrl: string;
}

let snapshot: AuthSnapshot = { unauthorized: false, loginUrl: '' };
const listeners = new Set<() => void>();

function emit(): void {
  listeners.forEach((listener: () => void) => {
    listener();
  });
}

export function getAuthSnapshot(): AuthSnapshot {
  return snapshot;
}

export function subscribeAuthState(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function markUnauthorized(loginUrl?: string | null): void {
  if (snapshot.unauthorized) return;
  snapshot = {
    unauthorized: true,
    loginUrl: typeof loginUrl === 'string' ? loginUrl : '',
  };
  emit();
}

export function resetAuthState(): void {
  if (!snapshot.unauthorized) return;
  snapshot = { unauthorized: false, loginUrl: '' };
  emit();
}
