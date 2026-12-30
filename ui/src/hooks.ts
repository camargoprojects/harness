import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import type { PlanOutput, Review, Verify } from '../../src/config/schemas.js';
import { api } from './api';
import type { Delivery, RunDocs } from './lib/answer';
import { parseDiff } from './lib/diff';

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

// What the run view answers with; undefined until the first load ends. A document that fails to load is left
// out: its panel shows the error when it is opened.
export function useRunDocs(id: string, artifacts: string[] | undefined, status: string | undefined, withDiff: boolean): RunDocs | undefined {
  const [docs, setDocs] = useState<RunDocs>();
  const key = artifacts?.join('|');
  useEffect(() => {
    if (!artifacts) return;
    let live = true;
    const text = (name: string) => (artifacts.includes(name) ? api.artifact(id, name).catch(() => undefined) : Promise.resolve(undefined));
    const json = <T,>(name: string) => text(name).then((t) => (t === undefined ? undefined : (JSON.parse(t) as T)));
    const diff = withDiff
      ? api.diff(id).then(
          ({ diff: patch }) => {
            const files = parseDiff(patch);
            return { files: files.length, additions: files.reduce((n, f) => n + f.additions, 0), deletions: files.reduce((n, f) => n + f.deletions, 0) };
          },
          () => undefined,
        )
      : Promise.resolve(undefined);
    void Promise.all([json<PlanOutput>('plan.json'), json<Review>('review.json'), json<Verify>('verify.json'), json<Delivery>('delivery.json'), text('review-report.md'), diff]).then(
      ([plan, review, verify, delivery, report, stat]) =>
        live &&
        setDocs({
          ...(plan ? { plan } : {}),
          ...(review ? { review } : {}),
          ...(verify ? { verify } : {}),
          ...(delivery ? { delivery } : {}),
          ...(report ? { report } : {}),
          ...(stat ? { diff: stat } : {}),
        }),
    );
    return () => {
      live = false;
    };
  }, [id, key, status, withDiff]);
  return docs;
}
