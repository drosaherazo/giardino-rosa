// Small pure helpers for the cards: session kind, durations, sizes, names. No VS Code API here,
// so the unit tests can load this module with plain Node.
import type { Kind } from './protocol';

// Order in the list: what needs you first.
export const RANK: Record<Kind, number> = { permission: 0, waiting: 1, working: 2, dead: 3 };

// Session status from the registry -> one of the four kinds above.
export function kindOf(status: string | undefined, alive: boolean): Kind {
  if (!alive) return 'dead';
  const s = String(status || '').toLowerCase();
  if (s === 'busy' || s === 'running' || s === 'working') return 'working';
  if (/perm|approv|confirm/.test(s)) return 'permission';
  return 'waiting';
}

export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h) return `${h}h ${String(m).padStart(2, '0')}m`;
  if (m) return `${m}m`; // seconds only during the first minute
  return `${s}s`;
}

// Minutes resolution, for the session age.
export function formatAge(ms: number): string {
  const m = Math.max(0, Math.floor(ms / 60000));
  if (m < 1) return '<1m';
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

export function formatWindow(tokens: number | undefined): string {
  if (!tokens) return '';
  return tokens >= 1000000 ? `${+(tokens / 1000000).toFixed(1)}M` : `${Math.round(tokens / 1000)}k`;
}

// claude-opus-5-5 -> Opus 5.5; anything else unchanged.
export function modelName(model: string | undefined): string {
  const m = /claude-([a-z]+)-(\d+)(?:-(\d+))?/i.exec(model || '');
  if (!m) return model || '';
  return `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? '.' + m[3] : ''}`;
}

// Folder name Claude Code uses under ~/.claude/projects for a working directory.
export function projectSlug(cwd: string): string {
  return String(cwd).replace(/[^a-zA-Z0-9]/g, '-');
}

// Rough window size for the fallback only; the status line copy carries the exact one.
export function guessWindow(model: string | undefined): number {
  return /\[1m\]|opus-5|sonnet-5|fable/i.test(model || '') ? 1000000 : 200000;
}
