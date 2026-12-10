import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

export const testAuthor = { name: 'Test', email: 'test@example.com' };

// Creates a throwaway git repository with one commit on main.
export function makeRepo(files: Record<string, string> = { 'README.md': '# test\n' }): string {
  const repo = mkdtempSync(join(tmpdir(), 'orc-repo-'));
  const run = (args: string[]) =>
    execFileSync('git', ['-c', `user.name=${testAuthor.name}`, '-c', `user.email=${testAuthor.email}`, ...args], {
      cwd: repo,
      stdio: 'ignore',
    });
  run(['init', '-q', '-b', 'main']);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), content);
  }
  run(['add', '-A']);
  run(['commit', '-q', '-m', 'initial']);
  return repo;
}
