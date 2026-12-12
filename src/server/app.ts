import { timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { Hono, type Context } from 'hono';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';
import {
  abort as abortRun,
  approve,
  createRun,
  draft,
  drive,
  guide,
  listRuns,
  adoptProject,
  resume,
  shareLesson,
  type Env,
  type RunArgs,
} from '../cli/commands.js';
import type { CheckResult } from '../cli/doctor.js';
import { proposeRequest } from '../cli/intent.js';
import { harnessVersion, knownRepoDetails, type KnownRepo } from '../cli/panel.js';
import { KnowledgeEdgeSchema, RequestSchema, type Run } from '../config/schemas.js';
import { knowledgeCatalog } from '../knowledge/knowledge.js';
import { approveLesson, listLessons, retireLesson, type Lesson, type LessonMeta } from '../lessons/lessons.js';
import { loadPipeline } from '../maestro/pipeline.js';
import { branchDiff, worktreeDiff } from '../maestro/workspace.js';
import { costSummary } from './costs.js';

// A lesson as the panel's memory page shows it; origin is the run whose retro proposed it.
export interface LessonView {
  id: string;
  meta: LessonMeta;
  body: string;
  origin: { run_id: string; title: string | null } | null;
}

export interface ServerDeps {
  env: Env;
  port: number;
  // Random per `orc serve`; the panel gets it inside the HTML it is served.
  token: string;
  uiDir?: string;
  // Repository for runs started from the panel when the request names none (`orc serve --repo`, or its
  // cwd when that is a repository). Without it, the most recent known repository is the default.
  defaultRepo?: string;
  // `orc doctor` checks, for the panel's checklist; with a repository, its CLAUDE.md is measured too.
  checks?: (repo?: string) => Promise<CheckResult[]>;
  // Stops this server; asked by `orc panel` when a newer build of the harness exists.
  shutdown?: () => void;
  pollMs?: number;
  driveFn?: typeof drive;
}

const RUN_ID = /^\d+$/;
const LESSON_ID = /^[A-Za-z0-9][\w-]*$/;
const FILE_NAME = /^[A-Za-z0-9][\w.-]*$/;
const PIPELINE_ID = /^[a-z][a-z-]*$/;
const TERMINAL: Run['status'][] = ['succeeded', 'failed', 'aborted'];
const MAX_DIFF_BYTES = 4 * 1024 * 1024;
const DOCTOR_TTL_MS = 5 * 60_000;


const NewRunSchema = z.object({
  prompt: z.string().trim().min(1).optional(),
  repo: z.string().min(1).optional(),
  pipeline: z.enum(['feature', 'plan-only', 'review-only']).default('feature'),
  base: z.string().min(1).optional(),
  mode: z.enum(['quick', 'standard', 'full']).optional(),
  acceptance: z.array(z.string().min(1)).default([]),
  budget: z.number().positive().optional(),
  target: z.enum(['commits', 'worktree']).optional(),
  // The links chosen in the knowledge map; absent = the defaults.
  knowledge: z.array(KnowledgeEdgeSchema).max(300).optional(),
  // A GitHub issue of the repository: it becomes the request (read with gh when the run is created).
  issue: z.int().positive().optional(),
});
const IntentSchema = z.object({
  prompt: z.string().trim().min(1),
  repo: z.string().min(1).optional(),
  pipeline: z.enum(['feature', 'plan-only', 'review-only']).optional(),
});
const NoteSchema = z.object({ note: z.string().optional() });
const Patterns = z.array(z.string().trim().min(1).max(200)).max(20).default([]);
const ApproveLessonSchema = z.object({ globs: Patterns, keywords: Patterns });
const RetireLessonSchema = z.object({ reason: z.string().trim().min(1).max(500) });
const GuideSchema = z.object({ text: z.string().trim().min(1) });
const AdoptSchema = z.object({ repo: z.string().min(1), mode: z.enum(['team', 'machine']) });

const CONTENT_TYPES: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sameToken(given: string | undefined, expected: string): boolean {
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

// Runs driven by this server, one per repository (the repo lock does not tell runs of one process apart).
class Driver {
  private readonly active = new Map<string, { repo: string; controller: AbortController }>();

  constructor(
    private readonly env: Env,
    private readonly driveFn: typeof drive,
  ) {}

  activeRun(): string | undefined {
    return this.active.keys().next().value;
  }

  busyWith(repo: string): string | undefined {
    for (const [runId, entry] of this.active) if (entry.repo === repo) return runId;
    return undefined;
  }

  start(run: Run): void {
    const controller = new AbortController();
    this.active.set(run.run_id, { repo: run.repo, controller });
    this.driveFn(this.env, run.run_id, controller.signal)
      .catch((error: unknown) => {
        // drive() already records gate failures in the run; this is an environment error (e.g. lock).
        console.error(`run ${run.run_id}: ${error instanceof Error ? error.message : String(error)}`);
      })
      .finally(() => this.active.delete(run.run_id));
  }

  abort(runId: string): boolean {
    const entry = this.active.get(runId);
    entry?.controller.abort();
    return !!entry;
  }

  isActive(runId: string): boolean {
    return this.active.has(runId);
  }
}

export function createApp(deps: ServerDeps): Hono {
  const { env } = deps;
  const app = new Hono();
  const startedAt = env.now().toISOString();
  // The build this process runs; the files in dist/ may be newer after an update.
  const version = harnessVersion(env.harnessRoot);
  const driver = new Driver(env, deps.driveFn ?? drive);
  const hosts = new Set([`127.0.0.1:${deps.port}`, `localhost:${deps.port}`]);
  const origins = new Set([...hosts].map((h) => `http://${h}`));

  // Host and Origin checks stop DNS rebinding and cross-site requests from other pages in the browser.
  app.use('*', async (c, next) => {
    if (!hosts.has(c.req.header('host') ?? '')) return c.text('Forbidden host', 403);
    const origin = c.req.header('origin');
    if (origin && !origins.has(origin)) return c.text('Forbidden origin', 403);
    await next();
  });
  app.use('/api/*', async (c, next) => {
    // EventSource cannot send headers, so the SSE route also accepts the token as a query parameter.
    const token = c.req.header('x-orc-token') || c.req.query('token');
    if (!sameToken(token, deps.token)) return c.json({ error: 'missing or invalid token' }, 401);
    await next();
  });

  const loadRun = (c: Context) => {
    const id = c.req.param('id') ?? '';
    if (!RUN_ID.test(id) || !existsSync(join(env.home, 'runs', id, 'run.json'))) return undefined;
    return env.store.load(id);
  };
  const promptOf = (runId: string): string | null => {
    try {
      return RequestSchema.parse(env.store.readArtifact(runId, 'request.json')).prompt;
    } catch {
      return null;
    }
  };
  const view = (run: Run) => ({ ...run, active: driver.isActive(run.run_id) });
  const fail = (c: Context, error: unknown) => c.json({ error: error instanceof Error ? error.message : String(error) }, 409);

  app.get('/api/runs', (c) => c.json(listRuns(env, 100).map((run) => ({ ...view(run), prompt: promptOf(run.run_id) }))));

  app.get('/api/runs/:id', (c) => {
    const run = loadRun(c);
    if (!run) return c.json({ error: 'run not found' }, 404);
    return c.json({
      run: view(run),
      prompt: promptOf(run.run_id),
      artifacts: env.store.listArtifacts(run.run_id),
      gate_caps: env.config.budget.gate_usd,
    });
  });

  app.get('/api/runs/:id/diff', (c) => {
    const run = loadRun(c);
    if (!run) return c.json({ error: 'run not found' }, 404);
    try {
      return c.json(
        run.target === 'worktree' ? worktreeDiff(run.repo, run.base, MAX_DIFF_BYTES) : branchDiff(run.repo, run.base, run.branch, MAX_DIFF_BYTES),
      );
    } catch (error) {
      return fail(c, error);
    }
  });

  app.get('/api/runs/:id/artifacts/:name', (c) => {
    const run = loadRun(c);
    const name = c.req.param('name');
    if (!run || !FILE_NAME.test(name) || !env.store.listArtifacts(run.run_id).includes(name)) {
      return c.json({ error: 'artifact not found' }, 404);
    }
    const text = readFileSync(env.store.artifactPath(run.run_id, name), 'utf8');
    return name.endsWith('.json') ? c.body(text, 200, { 'content-type': 'application/json' }) : c.text(text);
  });

  app.get('/api/runs/:id/events', (c) => {
    const run = loadRun(c);
    if (!run) return c.json({ error: 'run not found' }, 404);
    const runId = run.run_id;
    let after = Number(c.req.header('last-event-id') ?? c.req.query('after') ?? 0) || 0;
    return streamSSE(c, async (stream) => {
      let open = true;
      stream.onAbort(() => {
        open = false;
      });
      while (open) {
        for (const event of env.store.readEvents(runId).filter((e) => e.seq > after)) {
          await stream.writeSSE({ id: String(event.seq), event: event.type, data: JSON.stringify(event) });
          after = event.seq;
        }
        await stream.sleep(deps.pollMs ?? 500);
      }
    });
  });

  const lessonView = (lesson: Lesson): LessonView => {
    const runId = lesson.meta.evidence.runs[0];
    const known = runId && RUN_ID.test(runId) && existsSync(join(env.home, 'runs', runId, 'run.json'));
    return {
      id: lesson.id,
      meta: lesson.meta,
      body: lesson.body,
      origin: known ? { run_id: runId, title: env.store.load(runId).task ?? promptOf(runId)?.split('\n')[0] ?? null } : null,
    };
  };
  const lessonId = (c: Context) => {
    const id = c.req.param('id') ?? '';
    return LESSON_ID.test(id) ? id : undefined;
  };

  app.get('/api/lessons', (c) =>
    c.json((['candidate', 'active', 'retired'] as const).flatMap((status) => listLessons(env.home, status).map(lessonView))),
  );

  app.post('/api/lessons/:id/approve', async (c) => {
    const id = lessonId(c);
    if (!id) return c.json({ error: 'lesson not found' }, 404);
    const input = await body(c, ApproveLessonSchema);
    if (input instanceof Response) return input;
    // No pattern means the lesson applies to every session of its gates.
    const when = input.globs.length || input.keywords.length ? input : undefined;
    try {
      return c.json(lessonView(approveLesson(env.home, id, when)));
    } catch (error) {
      return fail(c, error);
    }
  });

  app.post('/api/lessons/:id/retire', async (c) => {
    const id = lessonId(c);
    if (!id) return c.json({ error: 'lesson not found' }, 404);
    const input = await body(c, RetireLessonSchema);
    if (input instanceof Response) return input;
    try {
      return c.json(lessonView(retireLesson(env.home, id, input.reason)));
    } catch (error) {
      return fail(c, error);
    }
  });

  // Turns the lesson into a branch (and a pull request, when possible) in its repository.
  app.post('/api/lessons/:id/share', (c) => {
    const id = lessonId(c);
    if (!id) return c.json({ error: 'lesson not found' }, 404);
    try {
      return c.json(shareLesson(env, id));
    } catch (error) {
      return fail(c, error);
    }
  });

  const repoDetails = (): KnownRepo[] => {
    const known = knownRepoDetails(env.home, listRuns(env, Number.MAX_SAFE_INTEGER));
    if (!deps.defaultRepo) return known;
    const fixed = known.find((r) => r.path === deps.defaultRepo) ?? {
      path: deps.defaultRepo,
      name: basename(deps.defaultRepo),
      used_at: startedAt,
      via: 'session' as const,
      run_id: null,
    };
    return [fixed, ...known.filter((r) => r.path !== deps.defaultRepo)];
  };
  const repos = (): string[] => repoDetails().map((r) => r.path);

  app.get('/api/info', (c) => {
    const details = repoDetails();
    return c.json({ repo: details[0]?.path ?? null, repos: details.map((r) => r.path), details });
  });

  let lastChecks: { repo: string | undefined; at: number; checks: CheckResult[] } | undefined;

  // A server whose code is older than dist/ serves a UI it cannot answer: `orc panel` asks it to stop
  // and starts the new build, but never while this server drives a run.
  app.post('/api/shutdown', (c) => {
    if (!deps.shutdown) return c.json({ error: 'shutdown not available' }, 501);
    const busy = driver.activeRun();
    if (busy) return c.json({ error: `Driving run ${busy}` }, 409);
    setTimeout(deps.shutdown, 50);
    return c.json({ stopping: true }, 202);
  });

  // Only a repository the panel offered; the file is written in the checkout or proposed as a branch.
  app.post('/api/project/adopt', async (c) => {
    const input = await body(c, AdoptSchema);
    if (input instanceof Response) return input;
    if (!repos().includes(input.repo)) return c.json({ error: `Unknown repository: ${input.repo}` }, 400);
    try {
      const adoption = adoptProject(env, input.repo, input.mode);
      lastChecks = undefined;
      return c.json(adoption);
    } catch (error) {
      return fail(c, error);
    }
  });

  // Every knowledge base declared in a repository the panel offered, as committed at HEAD: the choices
  // of the knowledge map. Broken files come as problems, never as bases.
  app.get('/api/knowledge', (c) => {
    const known = repos();
    const asked = c.req.query('repo');
    if (asked && !known.includes(asked)) return c.json({ error: `Unknown repository: ${asked}` }, 400);
    const repo = asked ?? known[0];
    if (!repo) return c.json({ error: 'No repository: open Claude Code in a repository or start the panel with `orc serve --repo <path>`.' }, 400);
    try {
      return c.json({ repo, ...knowledgeCatalog(repo, 'HEAD') });
    } catch (error) {
      return fail(c, error);
    }
  });

  // The checks run commands (gh may reach the network), so the result is kept a few minutes.
  app.get('/api/doctor', async (c) => {
    if (!deps.checks) return c.json({ error: 'checks not available' }, 501);
    const repo = repos()[0];
    const now = env.now().getTime();
    if (c.req.query('fresh') || !lastChecks || lastChecks.repo !== repo || now - lastChecks.at > DOCTOR_TTL_MS) {
      lastChecks = { repo, at: now, checks: await deps.checks(repo) };
    }
    return c.json({
      repo: repo ?? null,
      checked_at: new Date(lastChecks.at).toISOString(),
      checks: lastChecks.checks,
      panel: { started_at: startedAt, version, port: deps.port },
    });
  });

  app.get('/api/costs', (c) => c.json(costSummary(listRuns(env, Number.MAX_SAFE_INTEGER), env.now())));

  app.get('/api/pipelines/:id', (c) => {
    const id = c.req.param('id');
    const path = join(env.harnessRoot, 'pipelines', `${id}.yaml`);
    if (!PIPELINE_ID.test(id) || !existsSync(path)) return c.json({ error: 'pipeline not found' }, 404);
    return c.json(loadPipeline(path));
  });

  const body = async <T>(c: Context, schema: z.ZodType<T>): Promise<T | Response> => {
    const parsed = schema.safeParse(await c.req.json().catch(() => ({})));
    return parsed.success ? parsed.data : c.json({ error: z.prettifyError(parsed.error) }, 400);
  };
  const startIfFree = (c: Context, run: Run) => {
    const busy = driver.busyWith(run.repo);
    if (busy) return c.json({ error: `Repository busy with run ${busy}` }, 409);
    driver.start(run);
    return c.json(view(env.store.load(run.run_id)), 202);
  };

  // What the harness would do with a request typed in the panel; nothing runs until the person confirms.
  app.post('/api/intent', async (c) => {
    const input = await body(c, IntentSchema);
    if (input instanceof Response) return input;
    const known = repos();
    // Only a repository the panel offered: a typed path never reaches git from here.
    if (input.repo && !known.includes(input.repo)) return c.json({ error: `Unknown repository: ${input.repo}` }, 400);
    const repo = input.repo ?? known[0];
    if (!repo) return c.json({ error: 'No repository: open Claude Code in a repository or start the panel with `orc serve --repo <path>`.' }, 400);
    try {
      return c.json(proposeRequest(env, { prompt: input.prompt, repo, ...(input.pipeline ? { pipeline: input.pipeline } : {}) }));
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : String(error) }, 400);
    }
  });

  app.post('/api/runs', async (c) => {
    const input = await body(c, NewRunSchema);
    if (input instanceof Response) return input;
    const repo = input.repo ?? repos()[0];
    if (!repo) return c.json({ error: 'No repository: open Claude Code in a repository or start the panel with `orc serve --repo <path>`.' }, 400);
    const busy = driver.busyWith(repo);
    if (busy) return c.json({ error: `Repository busy with run ${busy}` }, 409);
    try {
      const args: RunArgs = {
        repo,
        pipeline: input.pipeline,
        ...(input.prompt ? { prompt: input.prompt } : {}),
        ...(input.base ? { base: input.base } : {}),
        ...(input.mode ? { mode: input.mode } : {}),
        ...(input.budget ? { budget: input.budget } : {}),
        ...(input.acceptance.length ? { acceptance: input.acceptance } : {}),
        ...(input.target ? { target: input.target } : {}),
        ...(input.knowledge ? { knowledge: input.knowledge } : {}),
        ...(input.issue ? { issue: input.issue } : {}),
      };
      return startIfFree(c, createRun(env, args));
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : String(error) }, 400);
    }
  });

  const action = (name: string, act: (run: Run, c: Context) => Promise<Run | Response>) =>
    app.post(`/api/runs/:id/${name}`, async (c) => {
      const run = loadRun(c);
      if (!run) return c.json({ error: 'run not found' }, 404);
      if (driver.isActive(run.run_id) && name !== 'abort') return c.json({ error: 'run is already being driven' }, 409);
      try {
        const next = await act(run, c);
        if (next instanceof Response) return next;
        return TERMINAL.includes(next.status) ? c.json(view(next)) : startIfFree(c, next);
      } catch (error) {
        return fail(c, error);
      }
    });

  action('approve', async (run, c) => {
    const input = await body(c, NoteSchema);
    return input instanceof Response ? input : approve(env, run.run_id, 'approved', input.note);
  });
  action('reject', async (run, c) => {
    const input = await body(c, NoteSchema);
    return input instanceof Response ? input : approve(env, run.run_id, 'rejected', input.note);
  });
  action('guide', async (run, c) => {
    const input = await body(c, GuideSchema);
    return input instanceof Response ? input : guide(env, run.run_id, input.text);
  });
  action('draft', async (run) => draft(env, run.run_id));
  action('resume', async (run) => resume(env, run.run_id));

  // An active run stops through its own session (drive marks it aborted); an idle one is marked here.
  app.post('/api/runs/:id/abort', (c) => {
    const run = loadRun(c);
    if (!run) return c.json({ error: 'run not found' }, 404);
    if (driver.abort(run.run_id)) return c.json(view(run), 202);
    return c.json(view(abortRun(env, run.run_id)));
  });

  app.all('/api/*', (c) => c.json({ error: 'not found' }, 404));

  app.get('/assets/:file', (c) => {
    const file = c.req.param('file');
    const path = deps.uiDir ? join(deps.uiDir, 'assets', file) : '';
    if (!FILE_NAME.test(file) || !deps.uiDir || !existsSync(path)) return c.notFound();
    return c.body(readFileSync(path), 200, { 'content-type': CONTENT_TYPES[extname(file)] ?? 'application/octet-stream' });
  });

  // Every other GET is the single-page panel, with the session token in a meta tag.
  app.get('*', (c) => {
    const index = deps.uiDir ? join(deps.uiDir, 'index.html') : '';
    if (!index || !existsSync(index)) return c.text('Panel not built: run `npm run build:ui`.', 404);
    const html = readFileSync(index, 'utf8').replace(
      '</head>',
      `<meta name="orc-version" content="${version}"><meta name="orc-token" content="${deps.token}"></head>`,
    );
    return c.html(html, 200, { 'cache-control': 'no-store' });
  });

  return app;
}
