// The retro writes a lesson body as "**Rule:** ...", "**Why:** ..." and optionally "**Example:** ...".
export function lessonParts(body: string): { rule: string; why: string; example: string } {
  const field = (name: string) => new RegExp(`\\*\\*${name}:\\*\\*\\s*([\\s\\S]*?)(?=\\n\\*\\*\\w+:\\*\\*|$)`).exec(body)?.[1]?.trim() ?? '';
  const rule = field('Rule');
  return { rule: rule || body.trim(), why: field('Why'), example: field('Example') };
}

// "src/**, test/*.ts" -> ["src/**", "test/*.ts"]
export const splitPatterns = (text: string) =>
  text
    .split(/[,\n]/)
    .map((s) => s.trim())
    .filter(Boolean);


// "projeto demo-repo", "flavor node" or "global", for the scope chip.
export function scopeLabel(scope: string, repo: string | undefined): string {
  if (scope === 'project') return `projeto ${repo?.split('/').filter(Boolean).pop() ?? ''}`.trim();
  if (scope === 'repo') return 'repositório';
  return scope.startsWith('flavor:') ? `flavor ${scope.slice(7)}` : scope;
}
