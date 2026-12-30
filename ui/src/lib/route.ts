export type Route =
  | { view: 'runs' }
  | { view: 'conversation'; id: string }
  | { view: 'run'; id: string }
  | { view: 'gate'; id: string; gate: string }
  | { view: 'approvals' }
  | { view: 'costs' }
  | { view: 'memory' }
  | { view: 'environment' }
  | { view: 'not_found' };

export function parseRoute(path: string): Route {
  const parts = path.split('/').filter(Boolean);
  if (parts.length === 0) return { view: 'runs' };
  if (parts.length === 1 && parts[0] === 'approvals') return { view: 'approvals' };
  if (parts.length === 1 && parts[0] === 'costs') return { view: 'costs' };
  if (parts.length === 1 && parts[0] === 'memory') return { view: 'memory' };
  if (parts.length === 1 && parts[0] === 'environment') return { view: 'environment' };
  if (parts.length === 2 && parts[0] === 'conversations' && /^\d+$/.test(parts[1]!)) return { view: 'conversation', id: parts[1]! };
  if (parts[0] === 'runs' && parts[1] && /^\d+$/.test(parts[1])) {
    if (parts.length === 2) return { view: 'run', id: parts[1] };
    if (parts.length === 4 && parts[2] === 'gates' && parts[3]) return { view: 'gate', id: parts[1], gate: parts[3] };
  }
  return { view: 'not_found' };
}

export const conversationPath = (id: string) => `/conversations/${id}`;
export const runPath = (id: string) => `/runs/${id}`;
export const gatePath = (id: string, gate: string) => `/runs/${id}/gates/${gate}`;
