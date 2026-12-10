import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  EventSchema,
  RunSchema,
  parseArtifact,
  type EventType,
  type GateId,
  type OrcEvent,
  type Run,
} from '../config/schemas.js';

export function defaultRunsRoot(): string {
  return join(homedir(), '.orchestrator', 'runs');
}

// Write to a temp file, then rename: rename is atomic on the same filesystem, so a crash
// leaves either the old file or the new one, never a half-written file.
export function writeFileAtomic(path: string, content: string): void {
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, content, { flush: true });
  renameSync(tmp, path);
}

export class RunStore {
  private readonly nextSeq = new Map<string, number>();

  constructor(
    private readonly root: string = defaultRunsRoot(),
    private readonly now: () => Date = () => new Date(),
  ) {}

  runDir(runId: string): string {
    return join(this.root, runId);
  }

  artifactPath(runId: string, name: string): string {
    return join(this.runDir(runId), 'artifacts', name);
  }

  nextRunId(): string {
    if (!existsSync(this.root)) return '0001';
    const ids = readdirSync(this.root)
      .filter((name) => /^\d+$/.test(name))
      .map(Number);
    return String(Math.max(0, ...ids) + 1).padStart(4, '0');
  }

  create(run: Run): void {
    const dir = this.runDir(run.run_id);
    if (existsSync(dir)) throw new Error(`Run ${run.run_id} already exists at ${dir}`);
    mkdirSync(join(dir, 'artifacts'), { recursive: true });
    this.save(run);
    this.appendEvent(run.run_id, 'run.created', { pipeline: run.pipeline, flavor: run.flavor, mode: run.mode });
  }

  save(run: Run): void {
    const valid = parseArtifact(RunSchema, run, 'run.json');
    writeFileAtomic(join(this.runDir(run.run_id), 'run.json'), `${JSON.stringify(valid, null, 2)}\n`);
  }

  load(runId: string): Run {
    const path = join(this.runDir(runId), 'run.json');
    if (!existsSync(path)) throw new Error(`Run ${runId} not found at ${path}`);
    return parseArtifact(RunSchema, JSON.parse(readFileSync(path, 'utf8')), `${runId}/run.json`);
  }

  writeArtifact(runId: string, name: string, data: unknown): string {
    const path = this.artifactPath(runId, name);
    writeFileAtomic(path, `${JSON.stringify(data, null, 2)}\n`);
    return path;
  }

  writeText(runId: string, name: string, content: string): string {
    const path = this.artifactPath(runId, name);
    writeFileAtomic(path, content);
    return path;
  }

  listArtifacts(runId: string): string[] {
    const dir = join(this.runDir(runId), 'artifacts');
    return existsSync(dir) ? readdirSync(dir).sort() : [];
  }

  readArtifact(runId: string, name: string): unknown {
    return JSON.parse(readFileSync(this.artifactPath(runId, name), 'utf8'));
  }

  appendEvent(runId: string, type: EventType, data: Record<string, unknown> = {}, gate?: GateId): OrcEvent {
    const seq = this.nextSeq.get(runId) ?? this.readEvents(runId).length + 1;
    const event = parseArtifact(
      EventSchema,
      { seq, at: this.now().toISOString(), type, data, ...(gate ? { gate } : {}) },
      'event',
    );
    appendFileSync(join(this.runDir(runId), 'events.jsonl'), `${JSON.stringify(event)}\n`);
    this.nextSeq.set(runId, seq + 1);
    return event;
  }

  readEvents(runId: string): OrcEvent[] {
    const path = join(this.runDir(runId), 'events.jsonl');
    if (!existsSync(path)) return [];
    const lines = readFileSync(path, 'utf8').split('\n');
    const events: OrcEvent[] = [];
    lines.forEach((line, i) => {
      if (line.trim() === '') return;
      try {
        events.push(parseArtifact(EventSchema, JSON.parse(line), 'event'));
      } catch (error) {
        // A crash during append can leave a partial last line; anything earlier is corruption.
        const isLastLine = lines.slice(i + 1).every((rest) => rest.trim() === '');
        if (!isLastLine) throw error;
      }
    });
    return events;
  }
}
