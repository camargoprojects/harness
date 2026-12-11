import type { Finding } from '../../../src/config/schemas.js';

export interface DiffLine {
  kind: 'add' | 'del' | 'ctx';
  old?: number;
  new?: number;
  text: string;
}

export interface DiffHunk {
  header: string;
  lines: DiffLine[];
}

export interface DiffFile {
  path: string;
  // Set when the file was renamed or deleted.
  oldPath?: string;
  status: 'added' | 'deleted' | 'modified' | 'renamed';
  binary: boolean;
  additions: number;
  deletions: number;
  hunks: DiffHunk[];
}

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
const stripPrefix = (path: string) => path.replace(/^[ab]\//, '');

// Parses `git diff` output (unified format, no color).
export function parseDiff(text: string): DiffFile[] {
  const files: DiffFile[] = [];
  let file: DiffFile | undefined;
  let hunk: DiffHunk | undefined;
  let oldLine = 0;
  let newLine = 0;
  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git ')) {
      const match = / b\/(.+)$/.exec(line);
      file = { path: match?.[1] ?? '', status: 'modified', binary: false, additions: 0, deletions: 0, hunks: [] };
      files.push(file);
      hunk = undefined;
      continue;
    }
    if (!file) continue;
    const header = HUNK.exec(line);
    if (header) {
      hunk = { header: line, lines: [] };
      file.hunks.push(hunk);
      oldLine = Number(header[1]);
      newLine = Number(header[2]);
      continue;
    }
    if (!hunk) {
      if (line.startsWith('new file mode')) file.status = 'added';
      else if (line.startsWith('deleted file mode')) file.status = 'deleted';
      else if (line.startsWith('rename from ')) {
        file.status = 'renamed';
        file.oldPath = line.slice('rename from '.length);
      } else if (line.startsWith('Binary files')) file.binary = true;
      else if (line.startsWith('--- ') && file.status === 'deleted') file.oldPath = stripPrefix(line.slice(4));
      continue;
    }
    if (line.startsWith('+')) {
      hunk.lines.push({ kind: 'add', new: newLine++, text: line.slice(1) });
      file.additions++;
    } else if (line.startsWith('-')) {
      hunk.lines.push({ kind: 'del', old: oldLine++, text: line.slice(1) });
      file.deletions++;
    } else if (line.startsWith(' ')) {
      hunk.lines.push({ kind: 'ctx', old: oldLine++, new: newLine++, text: line.slice(1) });
    }
    // "\ No newline at end of file" and the empty last line carry no content.
  }
  return files;
}

export interface Anchored<T> {
  // Findings shown under a line of the new file, keyed by that line number.
  byLine: Map<number, T[]>;
  // Findings whose lines are not in any hunk (the code moved, or the line is unchanged context).
  loose: T[];
}

// A finding goes under the last line of its range, when that line is shown in the diff.
export function anchorFindings<T extends Pick<Finding, 'file' | 'lines'>>(file: DiffFile, findings: T[]): Anchored<T> {
  const shown = new Set(file.hunks.flatMap((h) => h.lines.map((l) => l.new)).filter((n): n is number => n !== undefined));
  const byLine = new Map<number, T[]>();
  const loose: T[] = [];
  for (const f of findings.filter((x) => x.file === file.path)) {
    const end = f.lines[1] ?? f.lines[0] ?? 0;
    if (shown.has(end)) byLine.set(end, [...(byLine.get(end) ?? []), f]);
    else loose.push(f);
  }
  return { byLine, loose };
}
