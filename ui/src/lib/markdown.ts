const CODE = /(```[\s\S]*?(?:```|$)|`[^`\n]+`)/;
// src/**, ui/src/**/*.ts, **/*.md, *.json
const GLOB = /(?<![\w`*/])((?:[\w.@-]+\/|\*\*\/)+\*{1,2}[\w.*/-]*|\*\.[a-z]\w*)(?![\w*])/g;

// Models write globs as plain text, and Markdown would read their asterisks as bold: "src/**, ui/**" loses
// them. Shown as code instead; what already is code stays as it is.
export function protectGlobs(text: string): string {
  return text
    .split(CODE)
    .map((part, i) => (i % 2 ? part : part.replace(GLOB, '`$1`')))
    .join('');
}

// A single line cut at its `code` spans, for text where nothing else is Markdown.
export function codeSpans(text: string): { code: boolean; text: string }[] {
  return text
    .split(/`([^`\n]+)`/)
    .map((part, i) => ({ code: i % 2 === 1, text: part }))
    .filter((part) => part.text);
}
