import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

// Invariants of the harness design (CLAUDE.md "Architecture invariants"), checked on the source text.
const root = new URL('..', import.meta.url).pathname;

function sources(dir: string): string[] {
  return readdirSync(join(root, dir), { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts'))
    .map((file) => join(dir, file));
}

const all = sources('src').map((file) => ({ file, text: readFileSync(join(root, file), 'utf8') }));

function importsOf(text: string): string[] {
  return [...text.matchAll(/^import[^;]*?from '([^']+)'/gms)].map((m) => m[1]!);
}

function offenders(predicate: (entry: { file: string; text: string }) => boolean): string[] {
  return all.filter(predicate).map((entry) => relative(root, join(root, entry.file)));
}

describe('architecture', () => {
  it('the Maestro depends only on the config schemas: it never reaches the runner, gates or CLI', () => {
    const bad = offenders(
      ({ file, text }) =>
        file.startsWith('src/maestro/') &&
        importsOf(text).some((spec) => spec.startsWith('../') && !spec.startsWith('../config/schemas')),
    );
    expect(bad).toEqual([]);
  });

  it('the panel (ui/) takes only types from src/: no server, Maestro or runner code ships to the browser', () => {
    const ui = readdirSync(join(root, 'ui/src'), { recursive: true, encoding: 'utf8' })
      .filter((file) => /\.tsx?$/.test(file))
      .map((file) => ({ file, text: readFileSync(join(root, 'ui/src', file), 'utf8') }));
    const bad = ui.filter(({ text }) =>
      [...text.matchAll(/^import (type )?[^;]*?from '([^']+)'/gms)].some((m) => m[2]!.includes('/src/') && !m[1]),
    );
    expect(bad.map((entry) => entry.file)).toEqual([]);
  });

  it('only the runner spawns Claude; gates receive it as a dependency', () => {
    expect(offenders(({ text }) => /import \{[^}]*\bspawn\b[^}]*\} from 'node:child_process'/.test(text))).toEqual([
      'src/runner/gate-runner.ts',
    ]);
    // cli/commands.ts is the composition root that wires runClaude into the gates.
    expect(offenders(({ text }) => /import \{[^}]*\brunClaude\b[^}]*\} from/.test(text))).toEqual(['src/cli/commands.ts']);
  });

  it('subprocesses never go through a shell', () => {
    const shellImports = offenders(({ text }) =>
      /import \{[^}]*\b(exec|execSync)\b[^}]*\} from 'node:child_process'/.test(text),
    );
    expect(shellImports).toEqual([]);
    expect(offenders(({ text }) => /shell:\s*true/.test(text))).toEqual([]);
  });

  it('model ids live only in the config defaults (flavors and config.yaml override them)', () => {
    expect(offenders(({ file, text }) => file !== 'src/config/config.ts' && /claude-(opus|sonnet|haiku|fable)/.test(text))).toEqual(
      [],
    );
  });
});
