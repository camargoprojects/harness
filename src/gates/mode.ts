import type { Run } from '../config/schemas.js';

// D21: the mode is decided twice, and only goes up. Thresholds are a first guess; calibrate them with the baseline.

const SENSITIVE_WORDS =
  /\b(auth\w*|login|password\w*|secrets?|tokens?|credentials?|permissions?|billing|payments?|invoices?|migrations?|security|crypto\w*|encrypt\w*)\b/i;
const SENSITIVE_PATH = /(^|\/)(auth|billing|payments?|migrations?|security|secrets?)(\/|\.|$)/i;
const FILE_MENTION = /[\w./-]+\.(ts|tsx|js|jsx|mjs|cjs|json|ya?ml|md|py|css|scss|html|sql)\b/g;

export const QUICK_MAX = { words: 30, acceptance: 2, files: 1 };
export const STANDARD_MIN = { words: 80, acceptance: 4, files: 3 };

export type RequestClass =
  | { mode: 'quick' | 'standard'; reason: string }
  // The rules cannot tell; the intake asks the classifier model.
  | { mode: 'ambiguous'; reason: string };

export function classifyRequest(prompt: string, acceptance: string[]): RequestClass {
  const text = [prompt, ...acceptance].join('\n');
  const words = prompt.trim().split(/\s+/).filter(Boolean).length;
  const files = new Set(text.match(FILE_MENTION) ?? []).size;
  const sensitive = text.match(SENSITIVE_WORDS);
  const size = `${words} words, ${acceptance.length} criteria, ${files} files mentioned`;

  if (sensitive) return { mode: 'standard', reason: `mentions a sensitive area ("${sensitive[0]}")` };
  if (words > STANDARD_MIN.words || acceptance.length > STANDARD_MIN.acceptance || files > STANDARD_MIN.files) {
    return { mode: 'standard', reason: `large request (${size})` };
  }
  if (words <= QUICK_MAX.words && acceptance.length <= QUICK_MAX.acceptance && files <= QUICK_MAX.files) {
    return { mode: 'quick', reason: `small request (${size})` };
  }
  return { mode: 'ambiguous', reason: `medium request (${size})` };
}

export interface DiffStats {
  files: string[];
  lines: number;
}

export const SKIP_REVIEW_MAX = { files: 3, lines: 40 };
export const DEEP_REVIEW_MIN = { files: 10, lines: 300 };

export type ReviewDepth = NonNullable<Run['review_depth']>['depth'];
const ORDER: ReviewDepth[] = ['skip', 'standard', 'deep'];

// Decided from the real diff after execute (D21, second moment).
export function reviewDepth(run: Pick<Run, 'mode' | 'loop' | 'review_depth'>, diff: DiffStats): { depth: ReviewDepth; reason: string } {
  const size = `${diff.files.length} files, ${diff.lines} lines`;
  const sensitive = diff.files.find((file) => SENSITIVE_PATH.test(file));
  let decision: { depth: ReviewDepth; reason: string };
  if (run.mode === 'full') decision = { depth: 'deep', reason: 'mode full' };
  else if (sensitive) decision = { depth: 'deep', reason: `touches a sensitive path (${sensitive})` };
  else if (diff.files.length > DEEP_REVIEW_MIN.files || diff.lines > DEEP_REVIEW_MIN.lines) {
    decision = { depth: 'deep', reason: `large diff (${size})` };
  } else if (
    run.mode === 'quick' &&
    run.loop.fix_iterations === 0 &&
    diff.files.length <= SKIP_REVIEW_MAX.files &&
    diff.lines <= SKIP_REVIEW_MAX.lines
  ) {
    decision = { depth: 'skip', reason: `small diff with green checks on the first try (${size})` };
  } else {
    decision = { depth: 'standard', reason: `diff of ${size}` };
  }
  // Only goes up: a later iteration never gets a lighter review than an earlier one.
  const previous = run.review_depth;
  if (previous && ORDER.indexOf(previous.depth) > ORDER.indexOf(decision.depth)) return previous;
  return decision;
}

// The mode a review depth implies; the mode only goes up.
export function raisedMode(mode: Run['mode'], depth: ReviewDepth): Run['mode'] {
  const order: Run['mode'][] = ['quick', 'standard', 'full'];
  const implied: Run['mode'] = depth === 'deep' ? 'full' : depth === 'standard' ? 'standard' : 'quick';
  return order.indexOf(implied) > order.indexOf(mode) ? implied : mode;
}
