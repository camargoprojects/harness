import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

export interface RunnerOptions {
  cwd: string;
  prompt: string;
  model: string;
  maxBudgetUsd: number;
  appendSystemPrompt?: string;
  jsonSchema?: object;
  resume?: string;
  tools?: string[];
  allowedTools?: string[];
  disallowedTools?: string[];
  pluginDirs?: string[];
  mcpConfig?: string;
  settingSources?: string;
  // Extra settings for this session only (--settings), e.g. turning off built-in plugins.
  settings?: Record<string, unknown>;
  permissionMode?: 'default' | 'acceptEdits' | 'dontAsk' | 'plan';
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  advisor?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
  onMessage?: (message: StreamMessage) => void;
}

export interface StreamMessage {
  type: string;
  subtype?: string;
  [key: string]: unknown;
}

export interface InitInfo {
  sessionId: string;
  model: string;
  tools: string[];
  mcpServers: string[];
  plugins: string[];
  skills: string[];
  claudeCodeVersion?: string;
}

export interface RunnerResult {
  ok: boolean;
  subtype: string;
  sessionId?: string;
  costUsd: number;
  numTurns: number;
  durationMs: number;
  text: string;
  structuredOutput?: unknown;
  errors: string[];
  usage?: Record<string, unknown>;
  // Cost per model of the session (result.modelUsage), e.g. to separate the advisor's share.
  modelCosts?: Record<string, number>;
  init?: InitInfo;
  exitCode: number | null;
  timedOut: boolean;
  aborted: boolean;
  // Time the machine slept during the session (not counted against the timeout).
  sleptMs?: number;
}

// Builds the argv for `claude -p`. The prompt goes through stdin, never through argv or a shell.
export function buildArgs(options: RunnerOptions): string[] {
  const args = ['-p', '--output-format', 'stream-json', '--verbose'];
  args.push('--model', options.model);
  args.push('--max-budget-usd', String(options.maxBudgetUsd));
  args.push('--setting-sources', options.settingSources ?? 'project,local');
  if (options.settings) args.push('--settings', JSON.stringify(options.settings));
  args.push('--strict-mcp-config');
  if (options.mcpConfig) args.push('--mcp-config', options.mcpConfig);
  // Keeps the system prompt identical across machines and runs, so the prompt cache is reused.
  args.push('--exclude-dynamic-system-prompt-sections');
  args.push('--permission-mode', options.permissionMode ?? 'dontAsk');
  if (options.tools) args.push('--tools', options.tools.join(','));
  if (options.allowedTools?.length) args.push('--allowedTools', options.allowedTools.join(','));
  if (options.disallowedTools?.length) args.push('--disallowedTools', options.disallowedTools.join(','));
  for (const dir of options.pluginDirs ?? []) args.push('--plugin-dir', dir);
  if (options.appendSystemPrompt) args.push('--append-system-prompt', options.appendSystemPrompt);
  if (options.jsonSchema) {
    // claude 2.1.148 silently drops the StructuredOutput tool when the schema carries a "$schema" key.
    const schema: Record<string, unknown> = { ...(options.jsonSchema as Record<string, unknown>) };
    delete schema.$schema;
    args.push('--json-schema', JSON.stringify(schema));
  }
  if (options.resume) args.push('--resume', options.resume);
  if (options.effort) args.push('--effort', options.effort);
  if (options.advisor) args.push('--advisor', options.advisor);
  return args;
}

function names(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  return list
    .map((item) => (typeof item === 'string' ? item : (item as { name?: unknown })?.name))
    .filter((name): name is string => typeof name === 'string');
}

export function parseInit(message: StreamMessage): InitInfo {
  return {
    sessionId: String(message.session_id ?? ''),
    model: String(message.model ?? ''),
    tools: names(message.tools),
    mcpServers: names(message.mcp_servers),
    plugins: names(message.plugins),
    skills: names(message.skills),
    ...(typeof message.claude_code_version === 'string' ? { claudeCodeVersion: message.claude_code_version } : {}),
  };
}

export type ClaudeBinary = [command: string, ...prefixArgs: string[]];

const KILL_GRACE_MS = 5_000;
const HEARTBEAT_MS = 5_000;

// No JS runs while the machine sleeps, so a heartbeat tick that arrives far later than scheduled
// means the machine was asleep in between. Returns the time it slept, or 0.
export function sleptBetween(previousTick: number, now: number, intervalMs = HEARTBEAT_MS): number {
  const late = now - previousTick - intervalMs;
  return late > 3 * intervalMs ? late : 0;
}

// How much longer the session may run once its timer fires: the timeout counts awake time only.
export function awakeTimeLeft(timeoutMs: number, elapsedMs: number, sleptMs: number): number {
  return Math.max(0, timeoutMs - (elapsedMs - sleptMs));
}

export async function runClaude(options: RunnerOptions, binary: ClaudeBinary = ['claude']): Promise<RunnerResult> {
  const [command, ...prefix] = binary;
  const child = spawn(command, [...prefix, ...buildArgs(options)], {
    cwd: options.cwd,
    env: options.env ?? process.env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let timedOut = false;
  let aborted = false;
  let stderr = '';
  let init: InitInfo | undefined;
  let result: StreamMessage | undefined;

  const stop = () => {
    if (child.exitCode !== null) return;
    child.kill('SIGTERM');
    setTimeout(() => child.exitCode === null && child.kill('SIGKILL'), KILL_GRACE_MS).unref();
  };
  // Sleep does not count against the gate's time: after waking, the session goes on (M2-17: two eval
  // runs were cut by the timeout while the Mac slept, although claude itself resumed on wake).
  const started = Date.now();
  let slept = 0;
  let lastTick = started;
  const tick = () => {
    const now = Date.now();
    slept += sleptBetween(lastTick, now);
    lastTick = now;
  };
  const heartbeat = setInterval(tick, HEARTBEAT_MS);
  heartbeat.unref();
  let timer: NodeJS.Timeout | undefined;
  const arm = (ms: number) => {
    timer = setTimeout(() => {
      tick();
      const left = awakeTimeLeft(options.timeoutMs ?? 0, Date.now() - started, slept);
      if (left > 0) return arm(left);
      timedOut = true;
      stop();
    }, ms);
  };
  if (options.timeoutMs) arm(options.timeoutMs);
  const onAbort = () => {
    aborted = true;
    stop();
  };
  options.signal?.addEventListener('abort', onAbort, { once: true });

  child.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  child.stdin.on('error', () => {
    // The process may exit before reading stdin (e.g. bad flags); the exit code reports it.
  });
  child.stdin.end(options.prompt);

  const lines = createInterface({ input: child.stdout });
  lines.on('line', (line) => {
    if (!line.trim()) return;
    let message: StreamMessage;
    try {
      message = JSON.parse(line) as StreamMessage;
    } catch {
      return;
    }
    if (message.type === 'system' && message.subtype === 'init') init = parseInit(message);
    if (message.type === 'result') result = message;
    options.onMessage?.(message);
  });

  const exitCode = await new Promise<number | null>((resolve) => {
    child.on('close', (code) => resolve(code));
    child.on('error', () => resolve(null));
  });
  if (timer) clearTimeout(timer);
  clearInterval(heartbeat);
  options.signal?.removeEventListener('abort', onAbort);

  const errors = Array.isArray(result?.errors) ? result.errors.map(String) : [];
  // API errors (e.g. "model not supported") arrive as subtype "success" with is_error and the message in `result`.
  if (result?.is_error && errors.length === 0 && typeof result.result === 'string' && result.result) {
    errors.push(result.result);
  }
  if (!result && stderr.trim()) errors.push(stderr.trim());
  if (timedOut) errors.push(`Timed out after ${options.timeoutMs} ms`);
  if (aborted) errors.push('Aborted');

  return {
    ok: !!result && result.is_error === false && !timedOut && !aborted,
    subtype: String(result?.subtype ?? (timedOut ? 'timeout' : aborted ? 'aborted' : 'no_result')),
    ...(typeof result?.session_id === 'string' ? { sessionId: result.session_id } : init ? { sessionId: init.sessionId } : {}),
    costUsd: Number(result?.total_cost_usd ?? 0),
    numTurns: Number(result?.num_turns ?? 0),
    durationMs: Number(result?.duration_ms ?? 0),
    text: typeof result?.result === 'string' ? result.result : '',
    ...structuredOf(result, options.jsonSchema),
    errors,
    ...(result?.usage && typeof result.usage === 'object' ? { usage: result.usage as Record<string, unknown> } : {}),
    ...modelCostsOf(result?.modelUsage),
    ...(init ? { init } : {}),
    exitCode,
    timedOut,
    aborted,
    ...(slept > 0 ? { sleptMs: slept } : {}),
  };
}

function modelCostsOf(modelUsage: unknown): Pick<RunnerResult, 'modelCosts'> {
  if (!modelUsage || typeof modelUsage !== 'object') return {};
  const costs: Record<string, number> = {};
  for (const [model, usage] of Object.entries(modelUsage as Record<string, { costUSD?: unknown }>)) {
    if (typeof usage?.costUSD === 'number') costs[model] = usage.costUSD;
  }
  return { modelCosts: costs };
}

// Some models answer with the JSON in their final text instead of calling the StructuredOutput tool
// (seen with Opus 4.7 on claude 2.1.148). Accept a whole-JSON text or a single ```json block; callers validate it.
export function jsonFromText(text: string): unknown {
  const trimmed = text.trim();
  const fenced = [...trimmed.matchAll(/```json\s*\n([\s\S]*?)\n```/g)];
  const candidate = trimmed.startsWith('{') ? trimmed : fenced.length === 1 ? fenced[0]?.[1] : undefined;
  if (candidate === undefined) return undefined;
  try {
    return JSON.parse(candidate) as unknown;
  } catch {
    return undefined;
  }
}

function structuredOf(result: StreamMessage | undefined, jsonSchema: object | undefined): { structuredOutput?: unknown } {
  if (!result) return {};
  if ('structured_output' in result) return { structuredOutput: result.structured_output };
  if (!jsonSchema || typeof result.result !== 'string') return {};
  const parsed = jsonFromText(result.result);
  return parsed === undefined ? {} : { structuredOutput: parsed };
}
