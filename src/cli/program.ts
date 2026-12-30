import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Command, Option } from 'commander';
import {
  abort,
  addBaseline,
  approve,
  addRepoLink,
  clean,
  harnessRoot,
  createRun,
  defaultEnv,
  draft,
  drive,
  formatRun,
  guide,
  initFixture,
  listRuns,
  readBaselines,
  report,
  adoptProject,
  resume,
  shareLesson,
  type Env,
} from './commands.js';
import type { Run } from '../config/schemas.js';
import { addRepo, getRepo, isRepoLink, loadRepos, removeRepo, setAliases } from '../config/repos.js';
import { PIPELINES, proposeFor, requestRepo, type PipelineId, type Proposal, type RepoQuestion } from './intent.js';
import { formatNextIssues, nextIssues } from './issue.js';
import { DEFAULT_PORT, startServer } from '../server/index.js';
import { evalReport, runBaseline, runEval } from '../evals/run-eval.js';
import { approveLesson, listLessons, retireLesson, type Lesson } from '../lessons/lessons.js';
import { formatReport, runChecks, runCommand, type RunCommand } from './doctor.js';
import { ensurePanel, harnessVersion, isGitRepo, panelState, panelUp, recordRepo, requestShutdown, startDetachedServer } from './panel.js';
import { git } from '../maestro/workspace.js';

// Works from both src/cli (tests) and dist/cli (built): package.json is two levels up.
const pkg = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
) as { version: string };

export interface ProgramDeps {
  run: RunCommand;
  nodeVersion: string;
  print: (text: string) => void;
  env?: () => Env;
}

const defaultDeps: ProgramDeps = {
  run: runCommand,
  nodeVersion: process.versions.node,
  print: (text) => console.log(text),
};

export function buildProgram(deps: ProgramDeps = defaultDeps): Command {
  const env = () => (deps.env ?? (() => defaultEnv(deps.print)))();
  const program = new Command()
    .name('orc')
    .description('Orchestrator: personal agentic engineering harness')
    .version(pkg.version);

  program
    .command('doctor')
    .description('Check the required tools and, with --repo, the size of the repo\'s CLAUDE.md')
    .option('--repo <path>', 'target repository whose CLAUDE.md every gate loads')
    .action(async (opts: { repo?: string }) => {
      const results = await runChecks(deps.run, deps.nodeVersion, opts.repo, harnessRoot);
      deps.print(formatReport(results));
      if (results.some((r) => !r.ok)) process.exitCode = 1;
    });

  program
    .command('run')
    .description('Create a run and drive it through the pipeline')
    .argument('[prompt]', 'what to do (or use --task)')
    .requiredOption('--repo <path>', 'target git repository')
    .option('--task <id>', 'golden task from evals/tasks')
    .option('--base <branch>', 'base branch (default: current branch)')
    .addOption(new Option('--mode <mode>', 'pipeline depth').choices(['quick', 'standard', 'full']))
    .option('--acceptance <criteria...>', 'extra acceptance criteria')
    .option('--budget <usd>', 'run budget in USD', parseFloat)
    .action(async (prompt: string | undefined, opts) => {
      const e = env();
      const run = createRun(e, { ...opts, ...(prompt ? { prompt } : {}) });
      deps.print(`Run ${run.run_id} criado (${run.flavor}, branch ${run.branch}).`);
      deps.print(formatRun(await drive(e, run.run_id)));
    });

  // Prints where the deliverable of a plan-only/review-only run was written.
  const printDelivery = (e: Env, run: Run) => {
    deps.print(formatRun(run));
    if (run.status !== 'succeeded') return;
    const delivery = e.store.readArtifact(run.run_id, 'delivery.json') as { path?: string };
    if (delivery.path) deps.print(`\nResultado: ${delivery.path}`);
  };

  program
    .command('plan')
    .description('Plan a change without executing it (writes plan.md)')
    .argument('<prompt>', 'what to plan')
    .requiredOption('--repo <path>', 'target git repository')
    .option('--base <branch>', 'base branch (default: current branch)')
    .option('--acceptance <criteria...>', 'extra acceptance criteria')
    .option('--budget <usd>', 'run budget in USD', parseFloat)
    .action(async (prompt: string, opts) => {
      const e = env();
      const run = createRun(e, { ...opts, prompt, pipeline: 'plan-only' });
      deps.print(`Run ${run.run_id} criado (plano, ${run.flavor}).`);
      printDelivery(e, await drive(e, run.run_id));
    });

  program
    .command('review')
    .description('Review the checked-out branch against a base (writes review-report.md)')
    .argument('[prompt]', 'what the change is meant to do')
    .requiredOption('--repo <path>', 'git repository with the branch checked out')
    .option('--base <branch>', 'base branch', 'main')
    .option('--acceptance <criteria...>', 'acceptance criteria to check')
    .option('--budget <usd>', 'run budget in USD', parseFloat)
    .action(async (prompt: string | undefined, opts) => {
      const e = env();
      const run = createRun(e, { ...opts, ...(prompt ? { prompt } : {}), pipeline: 'review-only' });
      deps.print(`Run ${run.run_id} criado (review de ${run.branch} contra ${run.base}).`);
      printDelivery(e, await drive(e, run.run_id));
    });

  // A question about the repository lists the options under it, one per line.
  const describe = (answer: Proposal | RepoQuestion) =>
    'needs' in answer ? [answer.summary, ...answer.options.map((o) => `- ${o.id} (${o.path})`)].join('\n') : answer.summary;
  const repoRequest = (prompt: string, opts: { repo?: string; chosen?: string; followUp?: string }) => ({
    prompt,
    ...(opts.repo ? { repo: opts.repo } : {}),
    ...(opts.chosen ? { chosen: opts.chosen } : {}),
    ...(opts.followUp ? { followUp: opts.followUp } : {}),
  });

  // The natural-language entry point: the Claude Code skill runs this for the developer, who never types it.
  program
    .command('ask')
    .description('Read a natural-language request, find its repository with evidence, propose what to do and, with --yes, run it')
    .argument('<request>', 'what the developer asked for, verbatim')
    .option('--repo <id>', 'registered repository id; it counts only when the request, --follow-up or --chosen points to it')
    .option('--chosen <id>', 'repository the developer picked among the options')
    .option('--follow-up <run>', 'run this request continues; its repository is the evidence')
    .addOption(new Option('--pipeline <id>', 'override the type read from the request').choices(PIPELINES))
    .option('--json', 'print the proposal as JSON')
    .option('--yes', 'start the run after the person confirmed the proposal')
    .action(async (request: string, opts: { repo?: string; chosen?: string; followUp?: string; pipeline?: PipelineId; json?: boolean; yes?: boolean }) => {
      const e = env();
      const proposal = proposeFor(e, { ...repoRequest(request, opts), ...(opts.pipeline ? { pipeline: opts.pipeline } : {}) });
      if (!opts.yes || !proposal.ready) {
        deps.print(opts.json ? JSON.stringify(proposal, null, 2) : describe(proposal));
        if (opts.yes) process.exitCode = 1;
        return;
      }
      const run = createRun(e, {
        repo: proposal.repo,
        prompt: request,
        pipeline: proposal.pipeline,
        ...(proposal.target ? { target: proposal.target } : {}),
        ...(proposal.issue ? { issue: proposal.issue.number } : {}),
        ...(proposal.repo_evidence ? { repo_evidence: proposal.repo_evidence } : {}),
      });
      deps.print(`Run ${run.run_id} criado: ${proposal.summary}`);
      printDelivery(e, await drive(e, run.run_id));
    });

  // No default repository: each request in the panel shows its repository, or the panel asks.
  program
    .command('serve')
    .description('Open the local panel (runs, approvals, costs) on 127.0.0.1')
    .option('--port <n>', 'port', (v) => parseInt(v, 10), DEFAULT_PORT)
    .option('--open', 'open the panel in the browser')
    .action(async (opts: { port: number; open?: boolean }) => {
      const url = await startServer(env(), opts.port, !!opts.open);
      deps.print(`Painel em ${url} (Ctrl-C para parar).`);
    });

  program
    .command('panel')
    .description('Make sure the panel runs in the background (the plugin calls this when a session starts)')
    .option('--repo <path>', 'repository the session was opened in (kept in repos.json, which the registry imports once)')
    .option('--port <n>', 'port', (v) => parseInt(v, 10), DEFAULT_PORT)
    .action(async (opts: { repo?: string; port: number }) => {
      const e = env();
      if (opts.repo) {
        const top = (() => {
          try {
            return git(resolve(opts.repo), ['rev-parse', '--show-toplevel']);
          } catch {
            return undefined;
          }
        })();
        if (top) recordRepo(e.home, top, e.now());
      }
      // The cockpit works from the harness checkout, so the harness itself is always in the registry.
      if (isGitRepo(e.harnessRoot)) {
        try {
          addRepo(e.home, e.harnessRoot, e.now());
        } catch (error) {
          deps.print(`Orchestrator: não consegui registrar o harness em repos.yaml: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      const logs = join(e.home, 'logs');
      mkdirSync(logs, { recursive: true });
      const log = join(logs, 'panel.log');
      const cli = join(e.harnessRoot, 'dist', 'cli', 'index.js');
      const result = await ensurePanel({
        port: opts.port,
        isUp: (port) => panelUp(port),
        start: (port) => startDetachedServer(cli, port, log),
        wait: (ms) => new Promise((done) => setTimeout(done, ms)),
        version: harnessVersion(e.harnessRoot),
        state: (port) => panelState(port),
        shutdown: (port, token) => requestShutdown(port, token),
      });
      const outdated = result.outdated ? ' (versão anterior do harness: será trocada quando terminar o run que está conduzindo)' : '';
      deps.print(result.up ? `Painel do Orchestrator: ${result.url}${outdated}` : `O painel do Orchestrator não subiu; veja ${log}`);
    });

  // The registry of repositories the harness may send work to; the cockpit skill and the panel use it.
  const repos = program.command('repos').description('Repositories the harness may send work to (~/.orchestrator/repos.yaml)');
  repos
    .command('list')
    .description('List the registered repositories')
    .option('--json', 'print the registry as JSON')
    .action((opts: { json?: boolean }) => {
      const list = loadRepos(env().home);
      if (opts.json) return deps.print(JSON.stringify(list, null, 2));
      if (!list.length) return deps.print('Nenhum repositório registrado.');
      for (const r of list) {
        deps.print(`${r.id}  ${r.path}${r.remote ? `  ${r.remote}` : ''}${r.aliases.length ? `  (apelidos: ${r.aliases.join(', ')})` : ''}`);
      }
    });
  repos
    .command('add')
    .argument('<path-or-link>', 'local path of a git repository, or its GitHub link')
    .description('Register a repository; a GitHub link not on this machine is cloned into projects_dir first')
    .action((target: string) => {
      const e = env();
      const { repo, added, cloned } = isRepoLink(target) ? addRepoLink(e, target) : { ...addRepo(e.home, target, e.now()), cloned: false };
      deps.print(`${cloned ? 'Repositório clonado e registrado' : added ? 'Repositório registrado' : 'Já estava registrado'}: ${repo.id} (${repo.path})`);
    });
  repos
    .command('alias')
    .argument('<id>', 'repository id, as `orc repos list` shows it')
    .argument('<aliases...>', 'names a request may use for it')
    .description('Set the aliases of a repository')
    .action((id: string, aliases: string[]) => {
      const repo = setAliases(env().home, id, aliases);
      deps.print(`Apelidos de ${repo.id}: ${repo.aliases.join(', ')}`);
    });
  repos
    .command('remove')
    .argument('<id>', 'repository id, as `orc repos list` shows it')
    .description('Remove a repository from the registry (its files stay)')
    .action((id: string) => {
      const repo = removeRepo(env().home, id);
      deps.print(`Repositório ${repo.id} removido do registro; os arquivos continuam em ${repo.path}.`);
    });
  repos
    .command('resolve')
    .argument('<request>', 'what the developer asked for, verbatim')
    .option('--chosen <id>', 'repository the developer picked among the options')
    .option('--follow-up <run>', 'run this request continues; its repository is the evidence')
    .option('--json', 'print the answer as JSON')
    .description('Find the repository a request is about, only with evidence; otherwise list up to 3 options')
    .action((request: string, opts: { chosen?: string; followUp?: string; json?: boolean }) => {
      const found = requestRepo(env(), repoRequest(request, opts));
      if ('needs' in found) return deps.print(opts.json ? JSON.stringify(found, null, 2) : describe(found));
      const answer = { ready: true, repo: found.repo, evidence: found.evidence };
      deps.print(opts.json ? JSON.stringify(answer, null, 2) : `${found.repo.id} (${found.repo.path}), pela evidência ${found.evidence.kind}: ${found.evidence.text}`);
    });

  // "Qual a próxima issue?" is answered by code, never by a run: the cockpit skill calls this.
  program
    .command('issues')
    .description('GitHub issues of a registered repository')
    .command('next')
    .description('Suggest up to 3 issues to work on next: ready labels, open dependencies and milestone order')
    .option('--repo <id>', 'registered repository id (default: the harness itself)')
    .option('--json', 'print the candidates as JSON')
    .action((opts: { repo?: string; json?: boolean }) => {
      const e = env();
      const next = nextIssues(opts.repo ? getRepo(e.home, opts.repo).path : e.harnessRoot, e.gh);
      deps.print(opts.json ? JSON.stringify(next, null, 2) : formatNextIssues(next));
    });

  program
    .command('status')
    .description('Show one run, or the latest runs')
    .argument('[id]')
    .action((id?: string) => {
      const e = env();
      if (id) return deps.print(formatRun(e.store.load(id)));
      const runs = listRuns(e);
      if (!runs.length) return deps.print('Nenhum run ainda.');
      for (const r of runs) {
        deps.print(`${r.run_id}  ${r.status.padEnd(17)} ${(r.current_gate ?? '-').padEnd(8)} US$ ${r.budget.spent_usd.toFixed(3)}  ${r.branch}`);
      }
    });

  const continueAfter = async (e: Env, id: string) => deps.print(formatRun(await drive(e, id)));

  program
    .command('resume')
    .argument('<id>')
    .description('Continue a paused or interrupted run')
    .action(async (id: string) => {
      const e = env();
      resume(e, id);
      await continueAfter(e, id);
    });

  program
    .command('approve')
    .argument('<id>')
    .option('--note <text>')
    .description('Approve the pending gate output and continue')
    .action(async (id: string, opts: { note?: string }) => {
      const e = env();
      approve(e, id, 'approved', opts.note);
      await continueAfter(e, id);
    });

  program
    .command('reject')
    .argument('<id>')
    .option('--note <text>')
    .description('Reject the pending gate output (aborts the run)')
    .action((id: string, opts: { note?: string }) => deps.print(formatRun(approve(env(), id, 'rejected', opts.note))));

  program
    .command('guide')
    .argument('<id>')
    .argument('<text>')
    .description('Give guidance to an escalated run and continue')
    .action(async (id: string, text: string) => {
      const e = env();
      guide(e, id, text);
      await continueAfter(e, id);
    });

  program
    .command('draft')
    .argument('<id>')
    .description('Deliver an escalated run as a draft PR')
    .action(async (id: string) => {
      const e = env();
      draft(e, id);
      await continueAfter(e, id);
    });

  program
    .command('abort')
    .argument('<id>')
    .description('Stop a run')
    .action((id: string) => deps.print(formatRun(abort(env(), id))));

  program
    .command('clean')
    .description('Remove worktrees of finished runs (branches are kept)')
    .action(() => {
      const removed = clean(env());
      deps.print(removed.length ? removed.map((p) => `removido ${p}`).join('\n') : 'Nada para limpar.');
    });

  const lessons = program.command('lessons').description('Review lessons proposed by the retro gate');
  lessons
    .command('review')
    .description('List candidate and active lessons')
    .action(() => {
      const home = env().home;
      const show = (title: string, items: Lesson[]) => {
        deps.print(`${title} (${items.length})`);
        for (const l of items) {
          deps.print(`  ${l.id}  [${l.meta.scope}; ${l.meta.gates.join(',')}; carregada ${l.meta.counters.loaded}x]\n    ${l.meta.title}`);
        }
      };
      show('Candidatas', listLessons(home, 'candidate'));
      show('Ativas', listLessons(home, 'active'));
      deps.print('\nAprovar: orc lessons approve <id> [--globs ...] [--keywords ...]  |  Rejeitar/aposentar: orc lessons retire <id> --reason <texto>');
    });
  lessons
    .command('approve')
    .argument('<id>')
    .option('--globs <globs...>', 'load only when the gate touches matching files')
    .option('--keywords <words...>', 'load only when the gate prompt mentions one of these')
    .description('Activate a candidate lesson')
    .action((id: string, opts: { globs?: string[]; keywords?: string[] }) => {
      const when = opts.globs || opts.keywords ? { globs: opts.globs ?? [], keywords: opts.keywords ?? [] } : undefined;
      const lesson = approveLesson(env().home, id, when);
      deps.print(`Lição ativa: ${lesson.meta.title}`);
    });
  lessons
    .command('retire')
    .argument('<id>')
    .requiredOption('--reason <text>', 'why (rejected, obsolete, harmful, promoted...)')
    .description('Reject a candidate or retire an active lesson (the file is kept)')
    .action((id: string, opts: { reason: string }) => {
      const lesson = retireLesson(env().home, id, opts.reason);
      deps.print(`Lição aposentada: ${lesson.meta.title}`);
    });
  lessons
    .command('share')
    .argument('<id>')
    .description("Move a lesson into its repository's .orchestrator/lessons as a branch (and a PR when possible)")
    .action((id: string) => {
      const shared = shareLesson(env(), id);
      deps.print(`Lição levada para a branch ${shared.branch} (a partir de ${shared.base})${shared.pr_url ? `: ${shared.pr_url}` : '.'}${shared.note ? `\n${shared.note}` : ''}`);
    });

  program
    .command('adopt')
    .description('Add .orchestrator/flavor.yaml to a repository: as a branch for the team, or only on this machine')
    .requiredOption('--repo <path>', 'target git repository')
    .option('--machine', 'keep it out of git with .git/info/exclude instead of proposing it to the team')
    .action((opts: { repo: string; machine?: boolean }) => {
      const adoption = adoptProject(env(), opts.repo, opts.machine ? 'machine' : 'team');
      deps.print(adoption.branch ? `Proposto na branch ${adoption.branch}. ${adoption.note ?? ''}` : `Criado ${adoption.file} (fora do git, só nesta máquina).`);
    });

  program
    .command('fixture')
    .argument('<name>', 'fixture under evals/fixtures')
    .argument('<dest>', 'where to create the repository')
    .description('Create a test repository from a fixture')
    .action((name: string, dest: string) => deps.print(`Fixture criado em ${initFixture(env(), name, dest)}`));

  program
    .command('baseline')
    .description('Record the cost of doing a task interactively (for the economy report)')
    .requiredOption('--task <id>')
    .requiredOption('--cost <usd>', 'cost shown by /cost', parseFloat)
    .requiredOption('--tokens <n>', 'total tokens shown by /cost', (v) => parseInt(v, 10))
    .option('--note <text>')
    .action((opts: { task: string; cost: number; tokens: number; note?: string }) => {
      addBaseline(env(), { task: opts.task, cost_usd: opts.cost, tokens: opts.tokens, ...(opts.note ? { note: opts.note } : {}) });
      deps.print('Baseline registrada.');
    });

  const evals = program.command('eval').description('Golden tasks: run them unattended and compare harness commits');
  evals
    .command('run', { isDefault: true })
    .description('Run golden tasks, each on a fresh fixture repo, and grade them (spends Claude quota)')
    .option('--tasks <ids...>', 'only these tasks (default: all in evals/tasks)')
    .addOption(new Option('--mode <mode>', 'pipeline depth').choices(['quick', 'standard', 'full']))
    .option('--budget <usd>', 'budget per run in USD', parseFloat)
    .action(async (opts: { tasks?: string[]; mode?: Run['mode']; budget?: number }) => {
      const results = await runEval(env(), opts);
      deps.print(`${results.filter((r) => r.passed).length}/${results.length} tarefas aprovadas. Veja \`orc eval report\`.`);
    });
  evals
    .command('baseline')
    .description('Run golden tasks in one plain Claude Code session each, with your own settings, to compare with the harness (spends Claude quota)')
    .option('--tasks <ids...>', 'only these tasks (default: all in evals/tasks)')
    .option('--model <id>', 'model for the session (default: the plan model)')
    .option('--budget <usd>', 'budget per session in USD', parseFloat)
    .action(async (opts: { tasks?: string[]; model?: string; budget?: number }) => {
      const results = await runBaseline(env(), opts);
      deps.print(`${results.filter((r) => r.passed).length}/${results.length} tarefas aprovadas sem o harness. Veja \`orc eval report\`.`);
    });
  evals
    .command('report')
    .description('Compare eval results across harness commits and with the baseline')
    .action(() => {
      const e = env();
      deps.print(evalReport(e.harnessRoot, readBaselines(e)));
    });

  program
    .command('report')
    .description('Compare the baseline with Orchestrator runs')
    .action(() => deps.print(report(env())));

  return program;
}
