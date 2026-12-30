#!/usr/bin/env node
// Stands in for a `claude -p` session that asks before acting: it reads the prompt as one JSON line, asks about
// a tool call on stdout, waits for the answer on stdin, and ends only when stdin is closed.
import { createInterface } from 'node:readline';

const print = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const lines = [];
createInterface({ input: process.stdin }).on('line', (line) => {
  lines.push(JSON.parse(line));
  if (lines.length === 1) {
    print({ type: 'control_request', request_id: 'r0', request: { subtype: 'something_new' } });
    print({ type: 'control_request', request_id: 'r1', request: { subtype: 'can_use_tool', tool_name: 'Bash', tool_use_id: 't1', input: { command: 'git commit' } } });
  }
  if (lines.length === 3) print({ type: 'result', subtype: 'success', is_error: false, session_id: 's1', result: JSON.stringify(lines) });
});
