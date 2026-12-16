// Antigravity CLI (`agy`) Sessions, and their Session snapshot (agySnapshot). No VS Code API here, so the unit
// tests can load it.
// Data sources (all local; see docs/adr/0002 and 0003):
//   ~/.gemini/antigravity-cli/daemon/cli_<port>.json  one file per running agy process: pid, local port, CSRF token
//   ~/.gemini/antigravity-cli/log/cli-<time>.log      one log per agy process: its pid, its folder, its model,
//                                                     the conversation it shows
//   http://127.0.0.1:<port>/...                       read-only calls to the local server of each agy process:
//     product.v1.ConversationService/GetConversation  automatic title, last request and run state
//     ...LanguageServerService/GetCascadeTrajectorySteps   the steps of the conversation (Activity, last reply)
//     ...LanguageServerService/GetCascadeTrajectory        the whole trajectory (context use)
//     ...LanguageServerService/GetAllCascadeTrajectories   a summary of every conversation (running subagents)
// The conversation store is shared by every agy process, so the API alone cannot say which conversation
// runs in which terminal: the log of each process does.
// The answer shapes of the LanguageServerService come from the protobuf descriptors in the agy 1.5.32 binary,
// not from a live run. So every field may be missing, uint64 values may come as strings, enums come as names.
import { availOf, have, missing, type SessionSnapshot } from './card';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import type { Activity } from './protocol';
import { cardText, replyText } from './transcript';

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
  /** The automatic title of the conversation (annotations.title): the Topic. */
  title?: string;
  /** The last request that the person typed (state.summary). It is not a Topic. */
  summary?: string;
  running: boolean;
  updatedAt?: number;
}

/** One step of a conversation, as the reader keeps it. */
export interface AgyStep {
  /** The step type as agy names it, e.g. CORTEX_STEP_TYPE_RUN_COMMAND. */
  type: string;
  /** The step status as agy names it, e.g. CORTEX_STEP_STATUS_RUNNING. Empty when not given. */
  status: string;
  /** A short label from the type, e.g. "run command". */
  title: string;
  /** The tool summary, or a fallback from the type (command line, file name), or ''. */
  detail: string;
  /** True for a step that the person typed. */
  userInput: boolean;
  /** The reply text of a planner response step. */
  text?: string;
  /**
   * True when the step waits for the person to approve a tool: status WAITING with a requested permission.
   * A question to the person (askQuestion, elicitation) is a wait for a reply, not a permission.
   */
  permission: boolean;
}

/** The context use of a conversation, as estimated by agy. */
export interface AgyContextUse {
  tokens: number;
  window: number;
}

/** The read-only calls to the local server of one agy process. Each gives undefined on any error. */
export interface AgyApi {
  conversation(d: AgyDaemon, id: string): Promise<AgyConversation | undefined>;
  /** The steps from `offset`. An empty list when there is none. */
  steps(d: AgyDaemon, id: string, offset: number): Promise<(AgyStep | undefined)[] | undefined>;
  /** The last context use of the trajectory. Undefined also when the trajectory has none. */
  trajectory(d: AgyDaemon, id: string): Promise<AgyContextUse | undefined>;
  /** Conversation id -> true when subagents run in it. */
  summaries(d: AgyDaemon): Promise<Map<string, boolean> | undefined>;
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
  /** The automatic title of the conversation (annotations.title): the Topic. */
  title?: string;
  /** The last request that the person typed (state.summary of GetConversation). It is not a Topic. */
  summary?: string;
  /** True once GetConversation answered for this conversation: no summary then means no request yet. */
  conversationRead?: boolean;
  /** 'permission' when the newest step waits for an approval: agy then says RUN_STATE_RUNNING. */
  status: 'busy' | 'idle' | 'permission';
  statusUpdatedAt: number;
  /** True when the daemon file of the process is gone. The session keeps its last values until retain() drops it. */
  gone: boolean;
  /** True once a steps call succeeded for this conversation: tells "could not be read" from "no steps yet". */
  stepsRead: boolean;
  /** The number of steps of the conversation seen so far. */
  stepCount?: number;
  /** The newest step that is not a user input. type 'text' for a model reply, 'tool' for any other step. */
  step?: { type: 'tool' | 'text'; title: string; detail: string };
  /** The whole text of the last model reply. */
  reply?: string;
  /** The tool that asks, while the newest step waits for an approval: its tool name and what it does. */
  permission?: { title: string; detail: string };
  /** The context use of the last model call, as estimated by agy. */
  context?: AgyContextUse;
  /** True when subagents run in the conversation, false when none; undefined when not known. */
  subagents?: boolean;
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
  const state = c.state || {};
  const updated = typeof state.updateTime === 'string' ? Date.parse(state.updateTime) : NaN;
  return {
    id: c.id,
    title: textOf(c.annotations && c.annotations.title),
    summary: textOf(state.summary),
    // RUN_STATE_RUNNING and RUN_STATE_CANCELLING: the agent still works. RUN_STATE_IDLE: it waits for the person.
    running: /RUNNING|CANCELLING/.test(String(state.runState || '')),
    updatedAt: Number.isFinite(updated) ? updated : undefined,
  };
}

// Text of a value, trimmed, or undefined when it is not a string with text.
const textOf = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

// A number from a JSON value: uint64 values can come as strings. Undefined when it is not a number.
function numberOf(v: unknown): number | undefined {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
}

// An object field of a JSON value, or an empty object.
function objOf(v: unknown, key: string): Record<string, unknown> {
  const o = v && typeof v === 'object' ? (v as Record<string, unknown>)[key] : undefined;
  return o && typeof o === 'object' && !Array.isArray(o) ? (o as Record<string, unknown>) : {};
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

// The last part of a path or a file URI, e.g. file:///c%3A/x/a.ts -> a.ts.
function baseName(uri: string): string {
  let p = uri;
  try {
    p = decodeURIComponent(uri);
  } catch {
    // keep it as it is
  }
  const parts = p.split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : '';
}

// Sends one read-only call (Connect protocol, JSON) to the local server of an agy process.
// Gives the parsed answer, or undefined on any error: status not 200, bad JSON, timeout, no server.
export function rpc(daemon: AgyDaemon, urlPath: string, body: unknown, timeoutMs = 2000): Promise<unknown> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: unknown) => {
      if (!done) {
        done = true;
        resolve(v);
      }
    };
    try {
      const data = JSON.stringify(body);
      const req = http.request(
        {
          host: '127.0.0.1', // the CSRF token never leaves the machine
          port: daemon.httpPort,
          method: 'POST',
          path: urlPath,
          timeout: timeoutMs,
          headers: {
            'Content-Type': 'application/json',
            'Connect-Protocol-Version': '1',
            'x-antigravity-csrf-token': daemon.csrfToken,
            'Content-Length': Buffer.byteLength(data),
          },
        },
        (res) => {
          let text = '';
          res.setEncoding('utf8');
          res.on('data', (d: string) => (text += d));
          res.on('error', () => finish(undefined));
          res.on('aborted', () => finish(undefined));
          res.on('end', () => {
            if (res.statusCode !== 200) return finish(undefined);
            try {
              finish(JSON.parse(text));
            } catch {
              finish(undefined);
            }
          });
        }
      );
      req.on('timeout', () => req.destroy());
      req.on('error', () => finish(undefined));
      req.end(data);
    } catch {
      finish(undefined);
    }
  });
}

const LANGUAGE_SERVER = '/exa.language_server_pb.LanguageServerService';

// Asks the local server of one agy process about a conversation. Undefined on any error.
export async function getConversation(
  daemon: AgyDaemon,
  id: string,
  timeoutMs = 2000
): Promise<AgyConversation | undefined> {
  const j = await rpc(daemon, '/product.v1.ConversationService/GetConversation', { conversationId: id }, timeoutMs);
  return j === undefined ? undefined : parseConversation(j);
}

// A short label from a step type: CORTEX_STEP_TYPE_RUN_COMMAND -> "run command".
export function stepTitle(type: string): string {
  return type.replace(/^CORTEX_STEP_TYPE_/, '').toLowerCase().replace(/_/g, ' ').trim();
}

// One step of a GetCascadeTrajectorySteps answer. Undefined when it has no known shape (no type).
export function stepOf(raw: unknown): AgyStep | undefined {
  if (!isObj(raw)) return undefined;
  const type = textOf(raw.type);
  if (!type || type === 'CORTEX_STEP_TYPE_UNSPECIFIED') return undefined;
  const status = textOf(raw.status) || '';
  const meta = objOf(raw, 'metadata');
  const planner = objOf(raw, 'plannerResponse');
  const command = objOf(raw, 'runCommand');
  const file = textOf(objOf(raw, 'viewFile').absolutePathUri);
  // A step that waits for an approval is CORTEX_STEP_TYPE_GENERIC: its tool and arguments are in
  // metadata.toolCall and generic.args (seen live with agy 1.5.32, see docs/adr/0002).
  const args = objOf(objOf(raw, 'generic'), 'args');
  const asked = objOf(raw, 'requestedInteraction');
  const userInput = type === 'CORTEX_STEP_TYPE_USER_INPUT' || isObj(raw.userInput);
  const text = textOf(planner.modifiedResponse) || textOf(planner.response);
  const detail =
    textOf(meta.toolSummary) ||
    textOf(args.toolSummary) ||
    textOf(command.commandLine) ||
    textOf(command.proposedCommandLine) ||
    textOf(args.CommandLine) ||
    textOf(objOf(asked, 'permission').actionDescription) ||
    (file && baseName(file)) ||
    '';
  const tool = textOf(objOf(meta, 'toolCall').name);
  const question = isObj(asked.askQuestion) || isObj(asked.elicitation);
  return {
    type,
    status,
    title: type === 'CORTEX_STEP_TYPE_GENERIC' && tool ? tool : stepTitle(type),
    detail,
    userInput,
    text,
    permission: /WAITING/.test(status) && Object.keys(asked).length > 0 && !question,
  };
}

// A GetCascadeTrajectorySteps answer -> its steps, one entry per step (undefined for an unknown shape),
// so the count stays right. Connect leaves out an empty list: {} gives []. Undefined when it is not an answer.
export function parseSteps(j: unknown): (AgyStep | undefined)[] | undefined {
  if (!isObj(j)) return undefined;
  if (j.steps === undefined) return [];
  if (!Array.isArray(j.steps)) return undefined;
  return j.steps.map(stepOf);
}

// A GetCascadeTrajectory answer -> the context use of the last generator metadata that has both numbers.
export function parseContextUse(j: unknown): AgyContextUse | undefined {
  const list = objOf(j, 'trajectory').generatorMetadata;
  if (!Array.isArray(list)) return undefined;
  for (let i = list.length - 1; i >= 0; i--) {
    const w = objOf(objOf(objOf(list[i], 'chatModel'), 'chatStartMetadata'), 'contextWindowMetadata');
    const tokens = numberOf(w.estimatedTokensUsed);
    const window = numberOf(w.maxContextTokens);
    if (tokens !== undefined && tokens >= 0 && window !== undefined && window > 0) return { tokens, window };
  }
  return undefined;
}

// A GetAllCascadeTrajectories answer -> conversation id -> true when subagents run in it.
// Connect leaves out an empty map: {} gives an empty map. Undefined when it is not an answer.
export function parseRunningSubagents(j: unknown): Map<string, boolean> | undefined {
  if (!isObj(j)) return undefined;
  const out = new Map<string, boolean>();
  const all = j.trajectorySummaries;
  if (all === undefined) return out;
  if (!isObj(all)) return undefined;
  for (const [id, summary] of Object.entries(all)) {
    if (isObj(summary)) out.set(id, summary.hasRunningSubagents === true);
  }
  return out;
}

// The steps of a conversation from `offset`. Undefined on any error.
export async function getSteps(daemon: AgyDaemon, id: string, offset: number, timeoutMs = 2000) {
  const j = await rpc(daemon, `${LANGUAGE_SERVER}/GetCascadeTrajectorySteps`, { cascadeId: id, stepOffset: offset }, timeoutMs);
  return j === undefined ? undefined : parseSteps(j);
}

// The context use of a conversation. Undefined on any error, or when the trajectory has none.
export async function getContextUse(daemon: AgyDaemon, id: string, timeoutMs = 2000) {
  const j = await rpc(daemon, `${LANGUAGE_SERVER}/GetCascadeTrajectory`, { cascadeId: id }, timeoutMs);
  return j === undefined ? undefined : parseContextUse(j);
}

// Conversation id -> true when subagents run in it, for every conversation of the store. Undefined on any error.
export async function getRunningSubagents(daemon: AgyDaemon, timeoutMs = 2000) {
  const j = await rpc(daemon, `${LANGUAGE_SERVER}/GetAllCascadeTrajectories`, { excludeSubtrajectories: true }, timeoutMs);
  return j === undefined ? undefined : parseRunningSubagents(j);
}

/** The real calls, to the local server of each agy process. */
export const AGY_API: AgyApi = {
  conversation: (d, id) => getConversation(d, id),
  steps: (d, id, offset) => getSteps(d, id, offset),
  trajectory: (d, id) => getContextUse(d, id),
  summaries: (d) => getRunningSubagents(d),
};

/** GetAllCascadeTrajectories returns every conversation: ask it at most this often per agy process. */
export const SUMMARIES_EVERY_MS = 5000;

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

/** What the steps and the other calls said about the conversation of one process, kept between refreshes. */
interface Track {
  conversationId?: string;
  read: boolean;
  count: number;
  step?: AgySession['step'];
  reply?: string;
  permission?: AgySession['permission'];
  /** The step count at the last trajectory call. */
  contextAt?: number;
  context?: AgyContextUse;
  subagents?: boolean;
  /** The time of the last GetAllCascadeTrajectories call of this process. */
  summariesAt?: number;
}

// The agy processes of the machine and their conversations. refresh() reads the files and asks the
// local servers; list() returns the last result at once, so the cards can redraw every second
// without waiting for the network.
export class AgySessions {
  private readonly logs = new Map<string, LogEntry>(); // log file name -> what it says
  private readonly sessions = new Map<number, AgySession>(); // pid -> session
  private readonly tracks = new Map<number, Track>(); // pid -> steps and other values
  private readonly api: AgyApi;
  private daemons: AgyDaemon[] = [];
  private refreshing: Promise<void> | undefined;

  constructor(
    private readonly dir = AGY_DIR,
    api: Partial<AgyApi> = {},
    private readonly now: () => number = Date.now
  ) {
    this.api = { ...AGY_API, ...api };
  }

  /** Every session, also the gone ones that retain() has not dropped. */
  list(): AgySession[] {
    return [...this.sessions.values()];
  }

  get(pid: number): AgySession | undefined {
    return this.sessions.get(pid);
  }

  /** Drops the gone sessions whose pid is not in `pids` (the pids that still have a Card). */
  retain(pids: Iterable<number>): void {
    const keep = new Set(pids);
    for (const [pid, s] of this.sessions) {
      if (s.gone && !keep.has(pid)) {
        this.sessions.delete(pid);
        this.tracks.delete(pid);
      }
    }
  }

  /** The folders to watch for new and ended agy processes. */
  watchDirs(): string[] {
    return [path.join(this.dir, 'daemon')];
  }

  refresh(): Promise<void> {
    if (this.refreshing) return this.refreshing;
    this.refreshing = this._refresh()
      .catch(() => undefined)
      .finally(() => (this.refreshing = undefined));
    return this.refreshing;
  }

  private async _refresh(): Promise<void> {
    this.daemons = readDaemons(path.join(this.dir, 'daemon'));
    const pids = new Set(this.daemons.map((d) => d.pid));
    const byPid = this._readLogs(pids);
    // A process whose daemon file is gone keeps its last values, and its server is not asked again.
    for (const [pid, s] of this.sessions) if (!pids.has(pid) && !s.gone) this.sessions.set(pid, { ...s, gone: true });
    await Promise.all(this.daemons.map((d) => this._update(d, byPid.get(d.pid)).catch(() => undefined)));
  }

  private async _update(d: AgyDaemon, log: LogEntry | undefined): Promise<void> {
    const now = this.now();
    const prev = this.sessions.get(d.pid);
    const conversationId = log && log.conversationId;
    const [conv, track] = await Promise.all([
      conversationId ? this.api.conversation(d, conversationId) : Promise.resolve(undefined),
      this._track(d, conversationId),
    ]);
    // A failed call keeps what the card showed, unless the conversation changed.
    const keep = !conv && prev && prev.conversationId === conversationId ? prev : undefined;
    let status: AgySession['status'] = conv ? (conv.running ? 'busy' : 'idle') : keep ? keep.status : 'idle';
    if (track.permission && status !== 'idle') status = 'permission';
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
      conversationRead: !!conv || !!(keep && keep.conversationRead),
      status,
      statusUpdatedAt: since,
      gone: false,
      stepsRead: track.read,
      stepCount: track.read ? track.count : undefined,
      step: track.step,
      reply: track.reply,
      permission: status === 'permission' ? track.permission : undefined,
      context: track.context,
      subagents: track.subagents,
    });
  }

  // Reads the new steps of the conversation of one process, then the context use when the step count
  // changed, and the subagents flag at most every SUMMARIES_EVERY_MS. A failed call keeps the last values.
  private async _track(d: AgyDaemon, conversationId: string | undefined): Promise<Track> {
    let t = this.tracks.get(d.pid);
    if (!t || t.conversationId !== conversationId) {
      // A new conversation in the same process starts from 0, without the values of the old one.
      t = { conversationId, read: false, count: 0, summariesAt: t && t.summariesAt };
      this.tracks.set(d.pid, t);
    }
    if (!conversationId) return t;
    const [, running] = await Promise.all([this._readSteps(d, t, conversationId), this._readSubagents(d, t)]);
    if (running) {
      const v = running.get(conversationId);
      if (v !== undefined) t.subagents = v;
    }
    if (t.read && t.count > 0 && t.contextAt !== t.count) {
      t.contextAt = t.count; // a failed call is not asked again before the next step
      const context = await this.api.trajectory(d, conversationId);
      if (context) t.context = context;
    }
    return t;
  }

  private async _readSteps(d: AgyDaemon, t: Track, conversationId: string): Promise<void> {
    // Ask again from the newest step seen: it may still run, or its text may still grow.
    const offset = Math.max(0, t.count - 1);
    const steps = await this.api.steps(d, conversationId, offset);
    if (!steps || this.tracks.get(d.pid) !== t) return;
    t.read = true;
    t.count = Math.max(t.count, offset + steps.length);
    for (const s of steps) {
      if (!s || s.userInput) continue;
      if (s.text !== undefined) t.reply = s.text;
      const reply = s.text !== undefined || s.type === 'CORTEX_STEP_TYPE_PLANNER_RESPONSE';
      t.step = reply ? { type: 'text', title: s.title, detail: s.text || '' } : { type: 'tool', title: s.title, detail: s.detail };
    }
    if (steps.length) {
      const newest = steps[steps.length - 1];
      t.permission = newest && newest.permission ? { title: newest.title, detail: newest.detail } : undefined;
    }
  }

  private async _readSubagents(d: AgyDaemon, t: Track): Promise<Map<string, boolean> | undefined> {
    const now = this.now();
    if (t.summariesAt !== undefined && now - t.summariesAt < SUMMARIES_EVERY_MS) return undefined;
    t.summariesAt = now;
    return this.api.summaries(d);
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
        entry = { startedAt: logStartTime(name), offset: 0 };
        this.logs.set(name, entry);
      }
      // agy writes the head over its first second: read it again until it names the pid and the folder.
      // Only complete lines: a half-written "pid 12" must not bind the log to pid 12.
      if (entry.pid === undefined || entry.cwd === undefined) {
        const head = readPart(path.join(dir, name), 0, LOG_HEAD_BYTES);
        const end = head === undefined ? -1 : head.lastIndexOf('\n');
        if (end >= 0) {
          const h = parseLogHead(head!.slice(0, end + 1));
          if (entry.pid === undefined) entry.pid = h.pid;
          if (entry.cwd === undefined) entry.cwd = h.cwd;
        }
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

// Antigravity: what the agy reader knows of the process. A process whose daemon file is gone keeps its last values.
// The Topic is the automatic title of the conversation; the summary of GetConversation is the last request.
export function agySnapshot(base: SessionSnapshot, a: AgySession | undefined): SessionSnapshot {
  if (!a) return base;
  // No conversation yet: nothing was asked. Steps not read yet: the server did not answer.
  const none = a.conversationId ? 'unreadable' : 'no-request';
  // The step in progress: a tool step as it is; a model reply as Compact text, the original in the tooltip.
  // While it waits for an approval: the tool that asks.
  let step: Activity | undefined;
  if (a.permission) step = { type: 'tool', title: a.permission.title, detail: a.permission.detail };
  else if (a.step && a.step.type === 'tool') step = { type: 'tool', title: a.step.title, detail: a.step.detail };
  else if (a.step && a.step.detail) {
    const r = replyText(a.step.detail);
    step = { type: 'text', detail: r.text, full: r.full };
  }
  return {
    ...base,
    topic: availOf(a.title, a.summary ? 'pending' : 'no-request'),
    prompt: a.summary ? have(cardText(a.summary)) : missing(a.conversationRead ? 'no-request' : none),
    step: step ? have(step) : missing(a.stepsRead ? 'pending' : none),
    reply: a.reply ? have(replyText(a.reply)) : missing(a.stepsRead ? 'no-reply' : none),
    context: a.context
      ? have({ pct: (a.context.tokens / a.context.window) * 100, exact: false, window: a.context.window })
      : missing(a.stepsRead ? 'no-reply' : none),
    model: availOf(a.model, 'unreadable'),
    subagents: a.subagents && !a.gone ? 'some' : 0, // a process that is gone runs no subagents
  };
}

// After "Resume", a new agy process (a new pid) shows the conversation of a gone one: the gone one leaves the list.
// `moved` gives [gone pid, live pid] for each, so the caller can move the Card's place.
export function dropResumed(list: AgySession[]): { list: AgySession[]; moved: [number, number][] } {
  const live = new Map(list.filter((a) => !a.gone && a.conversationId).map((a) => [a.conversationId, a.pid]));
  const moved: [number, number][] = [];
  const kept = list.filter((a) => {
    const to = a.gone && a.conversationId ? live.get(a.conversationId) : undefined;
    if (to === undefined) return true;
    moved.push([a.pid, to]);
    return false;
  });
  return { list: kept, moved };
}
