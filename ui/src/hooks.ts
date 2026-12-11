import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { api } from './api';

const listeners = new Set<() => void>();
window.addEventListener('popstate', () => listeners.forEach((l) => l()));

export function navigate(path: string): void {
  window.history.pushState(null, '', path);
  listeners.forEach((l) => l());
}

export function usePath(): string {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => window.location.pathname,
  );
}

// Loads now and every `everyMs` (0 = once); `reload` refetches on demand, e.g. after an action.
export function usePolling<T>(load: () => Promise<T>, everyMs: number, deps: unknown[]) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string>();
  const reload = useCallback(() => load().then(setData, (e: unknown) => setError(e instanceof Error ? e.message : String(e))), deps);
  useEffect(() => {
    void reload();
    if (!everyMs) return;
    const timer = setInterval(() => void reload(), everyMs);
    return () => clearInterval(timer);
  }, [reload, everyMs]);
  return { data, error, reload };
}

export type Theme = 'dark' | 'light';
const themeListeners = new Set<() => void>();

export function setTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
  localStorage.setItem('orc.theme', theme);
  themeListeners.forEach((l) => l());
}

export function useTheme(): Theme {
  return useSyncExternalStore(
    (listener) => {
      themeListeners.add(listener);
      return () => themeListeners.delete(listener);
    },
    () => (document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'),
  );
}

// Parsed JSON artifacts of a run, reloaded when `version` changes (e.g. the artifact list grows).
export function useArtifacts<T>(id: string, names: string[], version: unknown): { data: T[] | undefined; error: string | undefined } {
  const key = names.join('|');
  const [state, setState] = useState<{ data?: T[]; error?: string }>({});
  useEffect(() => {
    let live = true;
    Promise.all(names.map((n) => api.artifact(id, n).then((t) => JSON.parse(t) as T))).then(
      (data) => live && setState({ data }),
      (e: unknown) => live && setState({ error: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      live = false;
    };
  }, [id, key, version]);
  return { data: state.data, error: state.error };
}
