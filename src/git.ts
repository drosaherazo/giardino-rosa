// The branch of a Session folder, from git: the same source for every Service (ADR 0003).
// It reads the HEAD file of the repository that holds the folder; it does not start a git process, so it is
// cheap enough for the tick. No VS Code API here, so the unit tests can load it.
import * as fs from 'fs';
import * as path from 'path';
import { have, missing, type Avail } from './card';

const LOCATE_TTL_MS = 30000; // look for the repository of a folder again at most this often

// The git folder of the repository that holds `dir`, or undefined. A `.git` file (worktree, submodule)
// points to the real git folder with a "gitdir:" line.
export function findGitDir(dir: string): string | undefined {
  let at = path.resolve(dir);
  for (;;) {
    const dotGit = path.join(at, '.git');
    try {
      const st = fs.statSync(dotGit);
      if (st.isDirectory()) return dotGit;
      if (st.isFile()) {
        const m = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(dotGit, 'utf8'));
        if (m) return path.resolve(at, m[1]);
      }
    } catch {
      // no .git here
    }
    const up = path.dirname(at);
    if (up === at) return undefined;
    at = up;
  }
}

// The content of a HEAD file -> the branch, or the short commit for a detached HEAD. Undefined for junk.
export function branchOfHead(head: string): string | undefined {
  const text = head.trim();
  const ref = /^ref:\s*(\S+)$/.exec(text);
  if (ref) return ref[1].replace(/^refs\/heads\//, '');
  if (/^[0-9a-f]{40,64}$/i.test(text)) return text.slice(0, 7);
  return undefined;
}

// The branch of a folder. "Not a git repository" when no repository holds it; "Could not be read" when
// the folder is unknown or HEAD cannot be read. Never throws.
export class GitBranches {
  private readonly located = new Map<string, { gitDir: string | undefined; at: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  branch(cwd: string): Avail<string> {
    if (!cwd) return missing('unreadable');
    const now = this.now();
    let hit = this.located.get(cwd);
    if (!hit || now - hit.at > LOCATE_TTL_MS) {
      hit = { gitDir: findGitDir(cwd), at: now };
      this.located.set(cwd, hit);
    }
    if (!hit.gitDir) return missing('not-repository');
    let head: string;
    try {
      head = fs.readFileSync(path.join(hit.gitDir, 'HEAD'), 'utf8');
    } catch {
      this.located.delete(cwd); // the repository may be gone: look again next time
      return missing('unreadable');
    }
    const branch = branchOfHead(head);
    return branch ? have(branch) : missing('unreadable');
  }
}
