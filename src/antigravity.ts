// Antigravity CLI (`agy`) Sessions. No VS Code API here, so the unit tests can load it.
// Data sources (all local; see docs/adr/0002):
//   ~/.gemini/antigravity-cli/daemon/cli_<port>.json  one file per running agy process: pid, local port, CSRF token
//   ~/.gemini/antigravity-cli/log/cli-<time>.log      one log per agy process: its pid, its folder, its model,
//                                                     the conversation it shows
//   http://127.0.0.1:<port>/product.v1.ConversationService/GetConversation
//                                                     title, summary and run state of that conversation
// The conversation store is shared by every agy process, so the API alone cannot say which conversation
// runs in which terminal: the log of each process does.
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';

export const AGY_DIR = path.join(os.homedir(), '.gemini', 'antigravity-cli');

/** One file of the daemon folder: a running agy process and how to reach its local server. */
export interface AgyDaemon {
  pid: number;
  httpPort: number;
  csrfToken: string;
  version?: string;
}

/** What the API says about one conversation. */
export interface AgyConversation {
  id: string;
  title?: string;
  summary?: string;
  running: boolean;
  updatedAt?: number;
}

/** One agy process of the machine and what is known about it. */
export interface AgySession {
  pid: number;
  cwd: string;
  startedAt?: number;
  version?: string;
  /** The model the process uses, as agy names it, e.g. "Gemini 4 Hydrogen (High)". */
  model?: string;
  conversationId?: string;
  /** The person's title of the conversation (annotations.title). */
  title?: string;
  /** The summary that Antigravity writes of the conversation: the Topic. */
  summary?: string;
  status: 'busy' | 'idle';
  statusUpdatedAt: number;
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
// The log lines that name the conversation on screen: a new one, a resumed one, or a print-mode run.
const CONVERSATION_LINE = new RegExp(
  `(?:Streaming conversation|Created conversation|Print mode: conversation=)\\s*(${UUID})`,
  'g'
);
// agy writes the model label at start and again when the person changes the model.
const MODEL_LINE = /Propagating selected model override to backend: label="((?:[^"\\]|\\.)*)"/g;
const LOG_NAME = /^cli-(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})\.log$/;
const LOG_HEAD_BYTES = 64 * 1024;

// The daemon files of running agy terminal sessions (cli_<port>.json). Unreadable files are skipped.
export function readDaemons(dir: string): AgyDaemon[] {
  let files: string[] = [];
  try {
    files = fs.readdirSync(dir).filter((f) => /^cli_\d+\.json$/.test(f));
  } catch {
    return [];
  }
  const out: AgyDaemon[] = [];
  for (const f of files) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      if (typeof j.pid === 'number' && typeof j.httpPort === 'number' && j.httpPort > 0 && typeof j.csrfToken === 'string') {
        out.push({ pid: j.pid, httpPort: j.httpPort, csrfToken: j.csrfToken, version: j.lsVersion || undefined });
      }
    } catch {
      // partial or removed file
    }
  }
  return out;
}

// Start time of the process from the log name cli-YYYYMMDD_HHMMSS.log (local time).
export function logStartTime(name: string): number | undefined {
  const m = LOG_NAME.exec(name);
  if (!m) return undefined;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number);
  return new Date(y, mo - 1, d, h, mi, s).getTime();
}

// The pid and the folder of an agy process, from the start of its log.
export function parseLogHead(text: string): { pid?: number; cwd?: string } {
  const pid = /Starting language server process with pid (\d+)/.exec(text);
  // "for workspace <path>" holds one path to the end of the line; workspaceDirs=[...] can hold several.
  const ws = /Initializing CLI store manager for workspace (.+?)\r?$/m.exec(text);
  const dirs = /workspaceDirs=\[([^\]]*)\]/.exec(text);
  return {
    pid: pid ? Number(pid[1]) : undefined,
    cwd: ws ? ws[1].trim() : dirs && dirs[1].trim() ? dirs[1].trim() : undefined,
  };
}

// The last conversation that a piece of log shows, or undefined.
export function lastConversationId(text: string): string | undefined {
  let last: string | undefined;
  for (const m of text.matchAll(CONVERSATION_LINE)) last = m[1];
  return last;
}

// The last model that a piece of log names, or undefined.
export function lastModel(text: string): string | undefined {
  let last: string | undefined;
  for (const m of text.matchAll(MODEL_LINE)) last = m[1].replace(/\\(.)/g, '$1').trim() || last;
  return last;
}

// A GetConversation answer -> the fields the card reads. Undefined when it is not a conversation.
export function parseConversation(j: unknown): AgyConversation | undefined {
  const c = j as {
    id?: unknown;
    annotations?: { title?: unknown };
    state?: { summary?: unknown; runState?: unknown; updateTime?: unknown };
  };
  if (!c || typeof c.id !== 'string' || !c.id) return undefined;
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  const state = c.state || {};
  const updated = typeof state.updateTime === 'string' ? Date.parse(state.updateTime) : NaN;
  return {
    id: c.id,
    title: text(c.annotations && c.annotations.title),
    summary: text(state.summary),
    // RUN_STATE_RUNNING and RUN_STATE_CANCELLING: the agent still works. RUN_STATE_IDLE: it waits for the person.
    running: /RUNNING|CANCELLING/.test(String(state.runState || '')),
    updatedAt: Number.isFinite(updated) ? updated : undefined,
  };
}

// Asks the local server of one agy process about a conversation. Undefined on any error.
export function getConversation(daemon: AgyDaemon, id: string, timeoutMs = 2000): Promise<AgyConversation | undefined> {
  return new Promise((resolve) => {
    const body = JSON.stringify({ conversationId: id });
    const req = http.request(
      {
        host: '127.0.0.1',
        port: daemon.httpPort,
        method: 'POST',
        path: '/product.v1.ConversationService/GetConversation',
        timeout: timeoutMs,
        headers: {
          'Content-Type': 'application/json',
          'Connect-Protocol-Version': '1',
          'x-antigravity-csrf-token': daemon.csrfToken,
          'Content-Length': Buffer.byteLength(body),
        },
      },
      (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (d: string) => (data += d));
        res.on('end', () => {
          if (res.statusCode !== 200) return resolve(undefined);
          try {
            resolve(parseConversation(JSON.parse(data)));
          } catch {
            resolve(undefined);
          }
        });
      }
    );
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(undefined));
    req.end(body);
  });
}

/** What one log file says, kept between reads. */
interface LogEntry {
  pid?: number;
  cwd?: string;
  startedAt?: number;
  /** Bytes already read: the next read starts here, at the start of a line. */
  offset: number;
  conversationId?: string;
  model?: string;
}

type Fetch = (daemon: AgyDaemon, id: string) => Promise<AgyConversation | undefined>;

// The agy processes of the machine and their conversations. refresh() reads the files and asks the
// local servers; list() returns the last result at once, so the cards can redraw every second
// without waiting for the network.
export class AgySessions {
  private readonly logs = new Map<string, LogEntry>(); // log file name -> what it says
  private readonly sessions = new Map<number, AgySession>(); // pid -> session
  private daemons: AgyDaemon[] = [];
  private refreshing: Promise<void> | undefined;

  constructor(
    private readonly dir = AGY_DIR,
    private readonly fetch: Fetch = getConversation,
    private readonly now: () => number = Date.now
  ) {}

  list(): AgySession[] {
    return [...this.sessions.values()];
  }

  get(pid: number): AgySession | undefined {
    return this.sessions.get(pid);
  }

  /** The folders to watch for new and ended agy processes. */
  watchDirs(): string[] {
    return [path.join(this.dir, 'daemon')];
  }

  refresh(): Promise<void> {
    if (this.refreshing) return this.refreshing;
    this.refreshing = this._refresh().finally(() => (this.refreshing = undefined));
    return this.refreshing;
  }

  private async _refresh(): Promise<void> {
    this.daemons = readDaemons(path.join(this.dir, 'daemon'));
    const pids = new Set(this.daemons.map((d) => d.pid));
    const byPid = this._readLogs(pids);
    for (const pid of this.sessions.keys()) if (!pids.has(pid)) this.sessions.delete(pid);
    await Promise.all(this.daemons.map((d) => this._update(d, byPid.get(d.pid))));
  }

  private async _update(d: AgyDaemon, log: LogEntry | undefined): Promise<void> {
    const now = this.now();
    const prev = this.sessions.get(d.pid);
    const conversationId = log && log.conversationId;
    const conv = conversationId ? await this.fetch(d, conversationId) : undefined;
    // A failed call keeps what the card showed, unless the conversation changed.
    const keep = !conv && prev && prev.conversationId === conversationId ? prev : undefined;
    const status: AgySession['status'] = conv ? (conv.running ? 'busy' : 'idle') : keep ? keep.status : 'idle';
    let since: number;
    if (prev && prev.status === status && prev.conversationId === conversationId) since = prev.statusUpdatedAt;
    else if (!prev && status === 'idle') since = (conv && conv.updatedAt) || (log && log.startedAt) || now;
    else since = now;
    this.sessions.set(d.pid, {
      pid: d.pid,
      cwd: (log && log.cwd) || '',
      startedAt: log && log.startedAt,
      version: d.version,
      model: log && log.model,
      conversationId,
      title: conv ? conv.title : keep && keep.title,
      summary: conv ? conv.summary : keep && keep.summary,
      status,
      statusUpdatedAt: since,
    });
  }

  // Reads the start of every new log once (for its pid), then only the new bytes of the logs of running
  // processes (for the conversation). Returns pid -> log entry for the pids asked.
  private _readLogs(pids: Set<number>): Map<number, LogEntry> {
    const dir = path.join(this.dir, 'log');
    const out = new Map<number, LogEntry>();
    let names: string[] = [];
    try {
      names = fs.readdirSync(dir).filter((f) => LOG_NAME.test(f));
    } catch {
      return out;
    }
    for (const name of names) {
      let entry = this.logs.get(name);
      if (!entry) {
        const head = readPart(path.join(dir, name), 0, LOG_HEAD_BYTES);
        if (head === undefined) continue;
        entry = { ...parseLogHead(head), startedAt: logStartTime(name), offset: 0 };
        this.logs.set(name, entry);
      }
      if (entry.pid === undefined || !pids.has(entry.pid)) continue;
      readNew(path.join(dir, name), entry);
      // A pid can come back on a later process: the newest log wins (names sort by time).
      const before = out.get(entry.pid);
      if (!before || (entry.startedAt || 0) >= (before.startedAt || 0)) out.set(entry.pid, entry);
    }
    for (const name of this.logs.keys()) if (!names.includes(name)) this.logs.delete(name);
    return out;
  }
}

// Up to `max` bytes of a file from `start`, as text. Undefined when the file cannot be read.
function readPart(file: string, start: number, max: number): string | undefined {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const len = Math.max(0, Math.min(max, size - start));
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, start);
    return buf.toString('utf8');
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

// Reads the bytes of the log added since the last read, up to the last full line, and keeps the last
// conversation named in them.
function readNew(file: string, entry: LogEntry): void {
  let size: number;
  try {
    size = fs.statSync(file).size;
  } catch {
    return;
  }
  if (size < entry.offset) entry.offset = 0; // the file was cut: read it again
  if (size === entry.offset) return;
  const text = readPart(file, entry.offset, size - entry.offset);
  if (text === undefined) return;
  const end = text.lastIndexOf('\n');
  if (end < 0) return; // no full line yet
  const full = text.slice(0, end + 1);
  entry.offset += Buffer.byteLength(full, 'utf8');
  const id = lastConversationId(full);
  if (id) entry.conversationId = id;
  const model = lastModel(full);
  if (model) entry.model = model;
}
