#!/usr/bin/env node
// Stands in for `claude -p` in tests. Usage: node fake-claude.mjs <stream.jsonl|--hang|--argv> [claude args...]
import { readFileSync, writeFileSync } from 'node:fs';

const [mode] = process.argv.slice(2);
let stdin = '';
process.stdin.on('data', (chunk) => (stdin += chunk));
process.stdin.on('end', () => {
  if (process.env.FAKE_CLAUDE_CAPTURE) {
    writeFileSync(process.env.FAKE_CLAUDE_CAPTURE, JSON.stringify({ argv: process.argv.slice(3), stdin }));
  }
  if (mode === '--hang') {
    setInterval(() => {}, 1000);
    return;
  }
  const text = readFileSync(mode, 'utf8');
  process.stdout.write(text);
  const result = text
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))
    .find((m) => m.type === 'result');
  process.exit(result?.is_error ? 1 : 0);
});
