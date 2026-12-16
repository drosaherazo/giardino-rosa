// The process tree, to find which terminal a Claude Code process runs in. No VS Code API here.

// Output of `ps -A -o pid=,ppid=` (or the PowerShell equivalent), one "pid ppid" per line -> pid -> parent pid.
export function parseProcessTable(out: string): Map<number, number> {
  const table = new Map<number, number>();
  for (const line of String(out).split(/\r?\n/)) {
    const m = line.trim().match(/^(\d+)\s+(\d+)$/);
    if (m) table.set(Number(m[1]), Number(m[2]));
  }
  return table;
}

// The value of the first process in `targets` found walking up from `pid` (the process itself first).
// Stops after `maxDepth` steps, so a loop in a broken table cannot hang.
export function findAncestor<T>(
  pid: number,
  parents: Map<number, number>,
  targets: Map<number, T>,
  maxDepth = 16
): T | undefined {
  let p: number | undefined = pid;
  for (let depth = 0; p && depth < maxDepth; depth++) {
    const hit = targets.get(p);
    if (hit !== undefined) return hit;
    p = parents.get(p);
  }
  return undefined;
}
