// Giardino Rosa: one card per live Claude Code session in this VS Code window.
// Data sources (all local, read-only except where noted):
//   ~/.claude/sessions/<pid>.json             live session registry (status, name, times)
//   ~/.claude/state/giardino-rosa/<id>.json   exact context % copied by the status line script
//   ~/.claude/projects/<slug>/<id>.jsonl      transcript: model, branch, last request, last activity, Topic, Recap,
//                                             context % fallback
//   ~/.claude/projects/<slug>/<id>/subagents  subagent transcripts, for the active agent count

import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as crypto from 'crypto';
import { execFile } from 'child_process';
import { compact } from './compact';
import type { Activity, CardData, CardMenuContext, Kind, SessionsMessage, WebviewMessage } from './protocol';

/** One record of ~/.claude/sessions/<pid>.json. Only the fields the view reads. */
interface RegistrySession {
  pid: number;
  sessionId: string;
  cwd: string;
  name?: string;
  status?: string;
  statusUpdatedAt?: number;
  updatedAt?: number;
  startedAt?: number;
  version?: string;
}

/** Text for a Card: `text` is the Compact text, `full` the original for the tooltip. */
interface CardText {
  text: string;
  full: string;
}

/** What the transcript tail says about a Session. A field is undefined when the tail does not have it. */
interface TranscriptInfo {
  branch?: string;
  tokens?: number;
  model?: string;
  prompt?: CardText;
  activity?: Activity;
  reply?: CardText;
  /** The Fresh Recap, or null when a request came after the last Recap. */
  recap?: CardText | null;
  topic?: string;
}

interface ContextUsage {
  pct: number;
  exact: boolean;
  window?: number;
}

/** A live Session of this window and what is known about it. */
interface SessionItem {
  session: RegistrySession;
  terminal: vscode.Terminal | undefined;
  alive: boolean;
  kind: Kind;
  info: TranscriptInfo | undefined;
  context: ContextUsage | undefined;
  agents: number;
}

interface KindChange {
  item: SessionItem;
  from: Kind;
  to: Kind;
}

interface Agent {
  id: string;
  label: string;
  vendor: string;
  command: string;
  /** Executable looked up on PATH (known agents only). */
  bin?: string;
  variant?: 'continue';
  path?: string;
}

/** One entry of the giardinoRosa.agents setting. */
interface CustomAgentSetting {
  label?: string;
  command?: string;
  description?: string;
}

/** The content blocks of a transcript message that the view reads. */
interface ContentBlock {
  type: string;
  text?: string;
  name?: string;
  input?: ToolInput;
}

type ToolInput = Partial<
  Record<
    | 'description'
    | 'file_path'
    | 'notebook_path'
    | 'pattern'
    | 'query'
    | 'url'
    | 'skill'
    | 'subject'
    | 'command'
    | 'prompt',
    string
  >
>;

/** One line of a transcript (.jsonl). Only the fields the view reads. */
interface TranscriptLine {
  type?: string;
  isSidechain?: boolean;
  isMeta?: boolean;
  message?: {
    id?: string;
    model?: string;
    content?: string | ContentBlock[];
    usage?: { input_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number };
  };
}

const CLAUDE_DIR = path.join(os.homedir(), '.claude');
const SESSIONS_DIR = path.join(CLAUDE_DIR, 'sessions');
const STATE_DIR = path.join(CLAUDE_DIR, 'state', 'giardino-rosa');
const PROJECTS_DIR = path.join(CLAUDE_DIR, 'projects');

const TICK_MS = 1000; // redraw timers
const PROC_TABLE_TTL_MS = 30000; // re-read the process tree at most this often unless pids change
const AGENT_ACTIVE_MS = 30000; // a subagent transcript written this recently counts as active
const TEXT_MAX = 280; // longest request or reply text sent to the card
const FULL_MAX = 1000; // longest original text in a card tooltip

// Agent CLIs the launcher knows. `bin` is looked up on PATH; only the ones found show.
// More can be added with the giardinoRosa.agents setting.
const KNOWN_AGENTS: Agent[] = [
  { id: 'claude', label: 'Claude Code', vendor: 'Anthropic', bin: 'claude', command: 'claude' },
  { id: 'claude-continue', label: 'Claude Code', vendor: 'Anthropic', bin: 'claude', command: 'claude --continue', variant: 'continue' },
  { id: 'gemini', label: 'Gemini CLI', vendor: 'Google', bin: 'gemini', command: 'gemini' },
  { id: 'codex', label: 'Codex CLI', vendor: 'OpenAI', bin: 'codex', command: 'codex' },
  { id: 'copilot', label: 'Copilot CLI', vendor: 'GitHub', bin: 'copilot', command: 'copilot' },
  { id: 'cursor-agent', label: 'Cursor Agent', vendor: 'Cursor', bin: 'cursor-agent', command: 'cursor-agent' },
  { id: 'opencode', label: 'OpenCode', vendor: 'SST', bin: 'opencode', command: 'opencode' },
  { id: 'qwen', label: 'Qwen Code', vendor: 'Alibaba', bin: 'qwen', command: 'qwen' },
  { id: 'aider', label: 'Aider', vendor: 'Aider', bin: 'aider', command: 'aider' },
  { id: 'amp', label: 'Amp', vendor: 'Sourcegraph', bin: 'amp', command: 'amp' },
  { id: 'goose', label: 'Goose', vendor: 'Block', bin: 'goose', command: 'goose' },
];

// Order in the list: what needs you first.
const RANK: Record<Kind, number> = { permission: 0, waiting: 1, working: 2, dead: 3 };

function readJson<T>(file: string): T | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

// Session status from the registry -> one of the four kinds above.
function kindOf(status: string | undefined, alive: boolean): Kind {
  if (!alive) return 'dead';
  const s = String(status || '').toLowerCase();
  if (s === 'busy' || s === 'running' || s === 'working') return 'working';
  if (/perm|approv|confirm/.test(s)) return 'permission';
  return 'waiting';
}

function formatDuration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h) return `${h}h ${String(m).padStart(2, '0')}m`;
  if (m) return `${m}m`; // seconds only during the first minute
  return `${s}s`;
}

// Minutes resolution, for the session age.
function formatAge(ms: number): string {
  const m = Math.max(0, Math.floor(ms / 60000));
  if (m < 1) return '<1m';
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

function formatWindow(tokens: number | undefined): string {
  if (!tokens) return '';
  return tokens >= 1000000 ? `${+(tokens / 1000000).toFixed(1)}M` : `${Math.round(tokens / 1000)}k`;
}

// claude-opus-5-5 -> Opus 5.5; anything else unchanged.
function modelName(model: string | undefined): string {
  const m = /claude-([a-z]+)-(\d+)(?:-(\d+))?/i.exec(model || '');
  if (!m) return model || '';
  return `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? '.' + m[3] : ''}`;
}

function projectSlug(cwd: string): string {
  return String(cwd).replace(/[^a-zA-Z0-9]/g, '-');
}

function transcriptPath(session: RegistrySession): string {
  return path.join(PROJECTS_DIR, projectSlug(session.cwd), `${session.sessionId}.jsonl`);
}

// Name on the card: the session name (/rename), else the Topic, else the folder, else the start of the id.
function sessionName(s: RegistrySession, info: TranscriptInfo | undefined): string {
  return s.name || (info && info.topic) || path.basename(s.cwd || '') || s.sessionId.slice(0, 8);
}

function stateLabelOf(kind: Kind): string {
  const labels: Record<Kind, string> = {
    working: vscode.l10n.t('Working'),
    waiting: vscode.l10n.t('Waiting for you'),
    permission: vscode.l10n.t('Needs permission'),
    dead: vscode.l10n.t('Process down'),
  };
  return labels[kind];
}

function clip(text: string): string {
  const t = String(text).replace(/\s+/g, ' ').trim();
  return t.length > TEXT_MAX ? t.slice(0, TEXT_MAX - 1) + '…' : t;
}

// Text for a card: `text` is the Compact text, `full` the original for the tooltip.
function cardText(raw: string): CardText {
  const full = cut(String(raw).replace(/\s+/g, ' '), FULL_MAX);
  return { text: clip(compact(full)), full };
}

// The same text, whole.
function promptRaw(content: string | ContentBlock[] | undefined): string {
  let text = '';
  if (typeof content === 'string') text = content;
  else if (Array.isArray(content)) {
    if (content.some((b) => b && b.type === 'tool_result')) return '';
    text = content
      .filter((b) => b && b.type === 'text')
      .map((b) => b.text || '')
      .join(' ');
  }
  text = text.trim();
  if (!text || text.startsWith('<')) return '';
  return text;
}

// Last paragraph of a reply, light markdown removed: usually the question for the person.
// Single underscores stay: they are part of identifiers.
function replyText(text: string): CardText {
  const paras = String(text)
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  const last = paras[paras.length - 1] || '';
  return cardText(
    last
      .replace(/\*\*|__|[*`]/g, '')
      .replace(/^\s*(?:#+|>)\s*/gm, '')
      .replace(/^\s*[-•]\s+/gm, '')
  );
}

function toolLabel(name: string | undefined): string {
  const parts = String(name).split('__'); // mcp__server__tool -> tool
  return parts[parts.length - 1];
}

function toolDetail(input: ToolInput | undefined): string {
  const i: ToolInput = input || {};
  const d =
    i.description ||
    (i.file_path && path.basename(i.file_path)) ||
    (i.notebook_path && path.basename(i.notebook_path)) ||
    i.pattern ||
    i.query ||
    i.url ||
    i.skill ||
    i.subject ||
    i.command ||
    i.prompt ||
    '';
  const t = String(d).replace(/\s+/g, ' ').trim();
  return t.length > 90 ? t.slice(0, 89) + '…' : t;
}

// What the transcript tail says about the session. Cached by file mtime.
const transcriptCache = new Map<string, { mtime: number; value: TranscriptInfo }>();
function transcriptInfo(file: string): TranscriptInfo | undefined {
  let mtime: number;
  try {
    mtime = fs.statSync(file).mtimeMs;
  } catch {
    return undefined;
  }
  const hit = transcriptCache.get(file);
  if (hit && hit.mtime === mtime) return hit.value;
  const value = readTranscriptTail(file);
  // The Topic repeats every few turns; keep the last one known when it is not in the tail now.
  if (value.topic === undefined && hit && hit.value.topic) value.topic = hit.value.topic;
  transcriptCache.set(file, { mtime, value });
  return value;
}

// Reads only the last 512 KB, newest line first, and stops when every field is found.
// Only lines that can hold a missing field are parsed.
// recap: the Fresh Recap, or null when a request came after the last Recap (it describes a past state).
function readTranscriptTail(file: string): TranscriptInfo {
  let fd: number | undefined;
  const out: TranscriptInfo = {};
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, 512 * 1024);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString('utf8').split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i];
      if (out.branch === undefined) {
        const m = /"gitBranch":"((?:[^"\\]|\\.)*)"/.exec(line);
        if (m) {
          try {
            out.branch = JSON.parse(`"${m[1]}"`);
          } catch {
            out.branch = m[1];
          }
        }
      }
      // Claude Code repeats the last request in a short "last-prompt" record near the end of the file:
      // it is still there when big tool results push the request itself out of the tail.
      const wantLastPrompt = out.prompt === undefined && line.startsWith('{"type":"last-prompt"');
      const wantUsage = out.tokens === undefined && line.includes('"usage"');
      const wantUser =
        (out.prompt === undefined || out.recap === undefined) &&
        line.includes('"type":"user"') &&
        !line.includes('"tool_result"');
      if (wantLastPrompt) {
        try {
          const raw = promptRaw(JSON.parse(line).lastPrompt || '');
          if (raw) out.prompt = cardText(raw);
        } catch {
          // partial line
        }
        continue;
      }
      if (out.topic === undefined && line.startsWith('{"type":"ai-title"')) {
        try {
          const t = String(JSON.parse(line).aiTitle || '').trim();
          if (t) out.topic = t;
        } catch {
          // partial line
        }
        continue;
      }
      if (out.recap === undefined && line.includes('"subtype":"away_summary"')) {
        try {
          const j = JSON.parse(line);
          const raw = String(j.content || '')
            .replace(/\s*\((?:turn off|disable) recaps in \/config\)\s*$/i, '')
            .trim();
          if (raw && !j.isSidechain) out.recap = cardText(raw);
        } catch {
          // partial line
        }
        continue;
      }
      const wantAssistant =
        (out.activity === undefined || out.reply === undefined) && line.includes('"type":"assistant"');
      if (wantUsage || wantUser || wantAssistant) {
        let j: TranscriptLine | undefined;
        try {
          j = JSON.parse(line);
        } catch {
          j = undefined;
        }
        if (j && !j.isSidechain && j.message) {
          if (wantUsage && j.message.usage) {
            const u = j.message.usage;
            out.tokens =
              (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
            out.model = j.message.model || '';
          }
          if (wantUser && j.type === 'user' && !j.isMeta) {
            const raw = promptRaw(j.message.content);
            if (raw) {
              if (out.prompt === undefined) out.prompt = cardText(raw);
              if (out.recap === undefined) out.recap = null; // a request after the last Recap
            }
          }
          if (wantAssistant && j.type === 'assistant' && Array.isArray(j.message.content)) {
            if (!out.model && j.message.model) out.model = j.message.model;
            for (let b = j.message.content.length - 1; b >= 0; b--) {
              const block = j.message.content[b];
              if (block.type === 'tool_use' && out.activity === undefined) {
                out.activity = { type: 'tool', title: toolLabel(block.name), detail: toolDetail(block.input) };
              } else if (block.type === 'text' && block.text && block.text.trim()) {
                const reply = replyText(block.text);
                if (out.activity === undefined) out.activity = { type: 'text', detail: reply.text, full: reply.full };
                if (out.reply === undefined) out.reply = reply;
              }
            }
          }
        }
      }
      if (
        out.branch !== undefined &&
        out.tokens !== undefined &&
        out.prompt !== undefined &&
        out.activity !== undefined &&
        out.reply !== undefined &&
        out.recap !== undefined &&
        out.topic !== undefined
      )
        break;
    }
  } catch {
    // no transcript yet
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  return out;
}

// Rough window size for the fallback only; the status line copy carries the exact one.
function guessWindow(model: string | undefined): number {
  return /\[1m\]|opus-5|sonnet-5|fable/i.test(model || '') ? 1000000 : 200000;
}

function contextPercent(session: RegistrySession, info: TranscriptInfo | undefined): ContextUsage | undefined {
  const exact = readJson<{ pct?: unknown; window?: number }>(path.join(STATE_DIR, `${session.sessionId}.json`));
  if (exact && typeof exact.pct === 'number') return { pct: exact.pct, exact: true, window: exact.window };
  if (!info || info.tokens === undefined) return undefined;
  const window = guessWindow(info.model);
  return { pct: (info.tokens / window) * 100, exact: false, window };
}

function activeAgents(session: RegistrySession): number {
  const dir = path.join(PROJECTS_DIR, projectSlug(session.cwd), session.sessionId, 'subagents');
  let n = 0;
  try {
    const now = Date.now();
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.jsonl')) continue;
      if (now - fs.statSync(path.join(dir, f)).mtimeMs < AGENT_ACTIVE_MS) n++;
    }
  } catch {
    // no subagents
  }
  return n;
}

// pid -> parent pid for every process on the machine.
function readProcessTable(): Promise<Map<number, number>> {
  return new Promise((resolve) => {
    const done = (err: Error | null, out: string) => {
      const table = new Map<number, number>();
      if (!err) {
        for (const line of String(out).split(/\r?\n/)) {
          const m = line.trim().match(/^(\d+)\s+(\d+)$/);
          if (m) table.set(Number(m[1]), Number(m[2]));
        }
      }
      resolve(table);
    };
    if (process.platform === 'win32') {
      execFile(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }',
        ],
        { windowsHide: true, timeout: 15000, maxBuffer: 8 * 1024 * 1024 },
        done
      );
    } else {
      execFile('ps', ['-A', '-o', 'pid=,ppid='], { timeout: 15000, maxBuffer: 8 * 1024 * 1024 }, done);
    }
  });
}

// Full path of an executable on PATH, or undefined. Also looks in the usual per-user install folders,
// because the extension host can have an older PATH than a new terminal.
function findOnPath(bin: string): string | undefined {
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  dirs.push(path.join(os.homedir(), '.local', 'bin'));
  if (process.platform === 'win32' && process.env.APPDATA) dirs.push(path.join(process.env.APPDATA, 'npm'));
  const exts =
    process.platform === 'win32'
      ? String(process.env.PATHEXT || '.EXE;.CMD;.BAT;.PS1').split(';').filter(Boolean).concat('.ps1')
      : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const file = path.join(dir, bin + ext.toLowerCase());
      try {
        if (fs.statSync(file).isFile()) return file;
      } catch {
        // not here
      }
    }
  }
  return undefined;
}

// Agents the launcher offers: the known CLIs found on PATH, then the ones from the setting.
function availableAgents(): Agent[] {
  const found = new Map<string, string | undefined>();
  const out: Agent[] = [];
  for (const a of KNOWN_AGENTS) {
    const bin = a.bin || a.command;
    if (!found.has(bin)) found.set(bin, findOnPath(bin));
    if (found.get(bin)) out.push({ ...a, path: found.get(bin) });
  }
  const custom = vscode.workspace.getConfiguration('giardinoRosa').get<CustomAgentSetting[]>('agents') || [];
  for (const c of custom) {
    if (c && typeof c.command === 'string' && c.command.trim()) {
      out.push({ id: `custom:${c.command}`, label: c.label || c.command, vendor: c.description || '', command: c.command });
    }
  }
  return out;
}

// The agent of the giardinoRosa.defaultAgent setting: a known id (claude, codex…), or the
// label or command of a custom agent. Undefined when the setting is empty or the agent is not found.
function defaultAgent(agents: Agent[]): Agent | undefined {
  const want = String(vscode.workspace.getConfiguration('giardinoRosa').get<string>('defaultAgent', '') || '').trim();
  if (!want) return undefined;
  return agents.find((a) => a.id === want || (a.id.startsWith('custom:') && (a.label === want || a.command === want)));
}

// Start an agent in a new terminal. Without ask, it uses the default agent and the only
// workspace folder when there are, and asks only for what is missing. With ask, it always asks.
async function newSession({ ask = false }: { ask?: boolean } = {}): Promise<void> {
  const agents = availableAgents();
  if (!agents.length) {
    vscode.window.showInformationMessage(
      vscode.l10n.t('No agent CLI was found on PATH. Install one, or add it with the giardinoRosa.agents setting.')
    );
    return;
  }
  const fast = ask ? undefined : defaultAgent(agents);
  const agent = fast ? { agent: fast } : await vscode.window.showQuickPick(
    agents.map((a) => ({
      label: a.variant === 'continue' ? vscode.l10n.t('{0}: continue the last session', a.label) : a.label,
      description: a.vendor,
      detail: a.command,
      agent: a,
    })),
    { title: vscode.l10n.t('New agent session'), placeHolder: vscode.l10n.t('Which agent do you want to start?') }
  );
  if (!agent) return;

  type FolderPick = vscode.QuickPickItem & { uri?: vscode.Uri; other?: boolean };
  const other: FolderPick = { label: `$(folder-opened) ${vscode.l10n.t('Other folder…')}`, other: true };
  const folders = (vscode.workspace.workspaceFolders || []).map((f): FolderPick => ({
    label: `$(root-folder) ${f.name}`,
    description: f.uri.fsPath,
    uri: f.uri,
  }));
  let cwd: vscode.Uri;
  const pick: FolderPick | undefined = !ask && folders.length === 1 ? folders[0] : await vscode.window.showQuickPick(folders.concat(other), {
    title: vscode.l10n.t('New agent session'),
    placeHolder: vscode.l10n.t('In which folder?'),
  });
  if (!pick) return;
  if (pick.other) {
    const chosen = await vscode.window.showOpenDialog({
      canSelectFolders: true,
      canSelectFiles: false,
      canSelectMany: false,
      openLabel: vscode.l10n.t('Start here'),
    });
    if (!chosen || !chosen.length) return;
    cwd = chosen[0];
  } else if (pick.uri) cwd = pick.uri;
  else return;

  const terminal = vscode.window.createTerminal({
    name: `${agent.agent.label} · ${path.basename(cwd.fsPath)}`,
    cwd,
    iconPath: new vscode.ThemeIcon('sparkle'),
    location: terminalLocation(),
  });
  terminal.show(false);
  terminal.sendText(agent.agent.command, true);
}

// Where a new session's terminal opens. Setting giardinoRosa.sessionLocation:
// "panel" (terminal panel), "split" (next to the active terminal), "editor" (editor area,
// active group), "editorBeside" (editor area, beside the active editor).
function terminalLocation(): vscode.TerminalOptions['location'] {
  const where = vscode.workspace.getConfiguration('giardinoRosa').get<string>('sessionLocation', 'panel');
  if (where === 'editor') return { viewColumn: vscode.ViewColumn.Active };
  if (where === 'editorBeside') return { viewColumn: vscode.ViewColumn.Beside };
  if (where === 'split' && vscode.window.activeTerminal) return { parentTerminal: vscode.window.activeTerminal };
  return vscode.TerminalLocation.Panel;
}

// Ends the process and every child it started (tool commands, MCP servers).
function killTree(pid: number): Promise<void> {
  return new Promise((resolve) => {
    if (process.platform === 'win32') {
      execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 10000 }, () => resolve());
    } else {
      try {
        process.kill(pid, 'SIGTERM'); // Claude Code saves and exits on SIGTERM
      } catch {
        // already gone
      }
      resolve();
    }
  });
}

// The last requests and the last reply, whole, for the compact context. Reads the last 2 MB.
const HISTORY_PROMPTS = 3;
const HISTORY_PROMPT_MAX = 1500;
const HISTORY_REPLY_MAX = 4000;
function readHistory(file: string): { prompts: string[]; reply: string } {
  const out = { prompts: [] as string[], reply: '' };
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, 2 * 1024 * 1024);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString('utf8').split('\n');
    let replyId: string | undefined; // message id of the last reply: one reply can span several lines
    let replyDone = false;
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i];
      const isUser = line.includes('"type":"user"') && !line.includes('"tool_result"');
      const isAssistant = !replyDone && line.includes('"type":"assistant"');
      if (!isUser && !isAssistant) continue;
      let j: TranscriptLine | undefined;
      try {
        j = JSON.parse(line);
      } catch {
        continue; // partial first line
      }
      if (!j || j.isSidechain || !j.message) continue;
      if (j.type === 'user' && !j.isMeta) {
        const text = promptRaw(j.message.content);
        if (text) out.prompts.unshift(text);
        if (replyId) replyDone = true; // a request before the reply: the reply is complete
      } else if (j.type === 'assistant' && !replyDone && Array.isArray(j.message.content)) {
        const text = j.message.content
          .filter((b) => b && b.type === 'text' && b.text && b.text.trim())
          .map((b) => (b.text || '').trim())
          .join('\n\n');
        if (!text) {
          if (replyId && j.message.id !== replyId) replyDone = true;
          continue;
        }
        if (!replyId) replyId = j.message.id || '-';
        if (j.message.id && j.message.id !== replyId) replyDone = true;
        else out.reply = out.reply ? `${text}\n\n${out.reply}` : text;
      }
      if (out.prompts.length >= HISTORY_PROMPTS && replyDone) break;
    }
  } catch {
    // no transcript
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  out.prompts = out.prompts.slice(-HISTORY_PROMPTS);
  return out;
}

function cut(text: string, max: number): string {
  const t = String(text).trim();
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
}

// Markdown summary of a session, to paste in another session, a chat or a ticket. Local data only.
function compactContext(it: SessionItem): string {
  const s = it.session;
  const info: TranscriptInfo = it.info || {};
  const history = readHistory(transcriptPath(s));
  const state = stateLabelOf(it.kind);
  const since =
    it.kind === 'dead' ? '' : ` (${formatDuration(Date.now() - (s.statusUpdatedAt || s.updatedAt || s.startedAt || Date.now()))})`;
  const name = sessionName(s, info);
  const lines = [`## ${name}`, ''];
  if (info.topic && info.topic !== name) lines.push(`- ${vscode.l10n.t('Topic')}: ${info.topic}`);
  lines.push(`- ${vscode.l10n.t('State')}: ${state}${since}`);
  if (s.cwd) lines.push(`- ${vscode.l10n.t('Folder')}: \`${s.cwd}\``);
  if (info.branch) lines.push(`- ${vscode.l10n.t('Branch')}: \`${info.branch}\``);
  const model = modelName(info.model);
  const ctx = it.context
    ? `${it.context.exact ? '' : '~'}${Math.round(it.context.pct)}%` +
      (formatWindow(it.context.window) ? ` / ${formatWindow(it.context.window)}` : '')
    : '';
  const tech = [model && `${vscode.l10n.t('Model')}: ${model}`, ctx && `${vscode.l10n.t('Context used')}: ${ctx}`];
  if (tech.some(Boolean)) lines.push(`- ${tech.filter(Boolean).join(' · ')}`);
  lines.push(`- ${vscode.l10n.t('Resume')}: \`claude --resume ${s.sessionId}\``);

  if (info.recap) lines.push('', `### ${vscode.l10n.t('Recap')}`, '', info.recap.full);
  if (history.prompts.length) {
    lines.push('', `### ${vscode.l10n.t('Last requests')}`, '');
    history.prompts.forEach((p, n) => {
      const body = cut(p, HISTORY_PROMPT_MAX).replace(/\n/g, '\n   ');
      lines.push(`${n + 1}. ${body}`);
    });
  }
  if (history.reply) {
    lines.push('', `### ${vscode.l10n.t('Last reply')}`, '', cut(history.reply, HISTORY_REPLY_MAX));
  }
  return lines.join('\n') + '\n';
}

// Types text into the session's terminal and submits it. Text and Enter go in two writes:
// Claude Code reads one fast write with a line break as a paste and does not submit it.
function typeInTerminal(terminal: vscode.Terminal, text: string): void {
  terminal.show(false);
  terminal.sendText(text, false);
  setTimeout(() => terminal.sendText('\r', false), 150);
}

// Commands of the card context menu.
// The menu is the native VS Code menu, not HTML in the webview: package.json declares it under
// menus["webview/context"], and each card carries a data-vscode-context attribute (see cardOf).
// So it looks like every other VS Code menu, follows the theme and works with the keyboard
// (Shift+F10 or the menu key on a focused card). VS Code passes the card's context object as the argument.
function registerCardCommands(context: vscode.ExtensionContext, model: SessionsModel): void {
  const card = (fn: (it: SessionItem) => unknown) => (ctx: CardMenuContext | undefined) => {
    const it = ctx && model.find(ctx.sessionId);
    return it ? fn(it) : undefined;
  };
  const copied = (what: string) => vscode.window.setStatusBarMessage(`$(check) ${what}`, 2500);

  context.subscriptions.push(
    vscode.commands.registerCommand(
      'giardinoRosa.card.focus',
      card((it) => it.terminal && it.terminal.show(false))
    ),
    vscode.commands.registerCommand(
      'giardinoRosa.card.copyContext',
      card(async (it) => {
        await vscode.env.clipboard.writeText(compactContext(it));
        copied(vscode.l10n.t('Compact context copied'));
      })
    ),
    vscode.commands.registerCommand(
      'giardinoRosa.card.copyId',
      card(async (it) => {
        await vscode.env.clipboard.writeText(it.session.sessionId);
        copied(vscode.l10n.t('Session ID copied'));
      })
    ),
    vscode.commands.registerCommand(
      'giardinoRosa.card.copyResume',
      card(async (it) => {
        await vscode.env.clipboard.writeText(`claude --resume ${it.session.sessionId}`);
        copied(vscode.l10n.t('Resume command copied'));
      })
    ),
    vscode.commands.registerCommand(
      'giardinoRosa.card.openTranscript',
      card(async (it) => {
        const file = transcriptPath(it.session);
        if (!fs.existsSync(file)) {
          vscode.window.showWarningMessage(vscode.l10n.t('The session has no transcript yet.'));
          return;
        }
        await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: true });
      })
    ),
    vscode.commands.registerCommand(
      'giardinoRosa.card.revealFolder',
      card((it) => it.session.cwd && vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(it.session.cwd)))
    ),
    vscode.commands.registerCommand(
      'giardinoRosa.card.compact',
      card((it) => {
        // The menu can be open for a while: check the state again now.
        if (it.kind !== 'waiting' || !it.terminal) {
          vscode.window.showInformationMessage(
            vscode.l10n.t('The session "{0}" is not waiting for you now. Try again when it is.', sessionName(it.session, it.info))
          );
          return;
        }
        typeInTerminal(it.terminal, '/compact');
      })
    ),
    vscode.commands.registerCommand(
      'giardinoRosa.card.resume',
      card((it) => {
        if (it.alive || !it.terminal) return;
        typeInTerminal(it.terminal, `claude --resume ${it.session.sessionId}`);
      })
    ),
    vscode.commands.registerCommand(
      'giardinoRosa.card.close',
      card((it) => closeSession(model, it.session.sessionId, false))
    ),
    vscode.commands.registerCommand(
      'giardinoRosa.card.closeWithTerminal',
      card((it) => closeSession(model, it.session.sessionId, true))
    ),
    vscode.commands.registerCommand(
      'giardinoRosa.card.closeTerminal',
      card((it) => closeSession(model, it.session.sessionId, true))
    )
  );
}

// Confirm, then close the session; with withTerminal, its terminal too.
// A session whose process is down only has its terminal to close.
async function closeSession(model: SessionsModel, id: string, withTerminal: boolean): Promise<void> {
  const it = model.find(id);
  if (!it) return;
  const s = it.session;
  const name = sessionName(s, it.info);

  if (!it.alive) {
    const closeTerminal = vscode.l10n.t('Close terminal');
    const pick = await vscode.window.showWarningMessage(
      vscode.l10n.t('The session "{0}" is not running. Close its terminal?', name),
      { modal: true },
      closeTerminal
    );
    if (pick === closeTerminal && it.terminal) it.terminal.dispose();
    return;
  }

  const action = withTerminal ? vscode.l10n.t('Close session and terminal') : vscode.l10n.t('Close session');
  const resume = vscode.l10n.t('To open it again later: claude --resume {0}', s.sessionId);
  const detail =
    it.kind === 'working'
      ? `${vscode.l10n.t('The session is working now. Closing it stops the current task.')}\n\n${resume}`
      : resume;
  const pick = await vscode.window.showWarningMessage(
    vscode.l10n.t('Close the session "{0}"?', name),
    { modal: true, detail },
    action
  );
  if (pick !== action) return;
  await killTree(s.pid);
  if (withTerminal && it.terminal) it.terminal.dispose();
  model.reload();
}

// The live sessions of this window and what is known about each.
class SessionsModel {
  private readonly _onDidChange = new vscode.EventEmitter<void>();
  readonly onDidChange = this._onDidChange.event;
  private readonly _onDidChangeKind = new vscode.EventEmitter<KindChange>();
  readonly onDidChangeKind = this._onDidChangeKind.event;
  items: SessionItem[] = [];
  private procTable = new Map<number, number>();
  procTableAt = 0;
  private procTablePids = '';
  private readonly pidToTerminal = new Map<number, vscode.Terminal>(); // claude pid -> terminal
  private loading: Promise<void> | undefined;
  private readonly lastKinds = new Map<string, Kind>(); // session id -> kind at the previous update, to detect changes

  // Re-read everything and rebuild the list.
  async reload(): Promise<void> {
    if (this.loading) return this.loading;
    this.loading = this._reload().finally(() => (this.loading = undefined));
    return this.loading;
  }

  private async _reload(): Promise<void> {
    let files: string[] = [];
    try {
      files = fs.readdirSync(SESSIONS_DIR).filter((f) => f.endsWith('.json'));
    } catch {
      // folder missing: no sessions
    }
    const all = files
      .map((f) => readJson<RegistrySession>(path.join(SESSIONS_DIR, f)))
      .filter((s): s is RegistrySession => !!s && typeof s.pid === 'number' && !!s.sessionId);
    // A killed process leaves its registry file behind. After "Resume" the same session id
    // shows twice: keep the live one.
    const byId = new Map<string, RegistrySession>();
    for (const s of all) {
      const prev = byId.get(s.sessionId);
      if (!prev || (!isAlive(prev.pid) && isAlive(s.pid))) byId.set(s.sessionId, s);
    }
    const sessions = [...byId.values()];

    await this._mapTerminals(sessions.map((s) => s.pid));

    this.items = sessions
      .filter((s) => this.pidToTerminal.has(s.pid))
      .map(
        (s): SessionItem => ({
          session: s,
          terminal: this.pidToTerminal.get(s.pid),
          alive: true,
          kind: 'waiting',
          info: undefined,
          context: undefined,
          agents: 0,
        })
      );
    this.refreshDerived();
  }

  // Which terminal of this window each claude pid runs in (walks up the process tree).
  private async _mapTerminals(pids: number[]): Promise<void> {
    const terminals = new Map<number, vscode.Terminal>();
    await Promise.all(
      vscode.window.terminals.map(async (t) => {
        const pid = await t.processId;
        if (pid) terminals.set(pid, t);
      })
    );
    const key = pids.slice().sort().join(',');
    const stale = Date.now() - this.procTableAt > PROC_TABLE_TTL_MS || key !== this.procTablePids;
    if (stale && pids.length) {
      this.procTable = await readProcessTable();
      this.procTableAt = Date.now();
      this.procTablePids = key;
    }
    const previous = new Map(this.pidToTerminal);
    const open = new Set(terminals.values());
    this.pidToTerminal.clear();
    for (const pid of pids) {
      // A dead process is gone from the tree: keep its last terminal while that terminal is open,
      // so the card shows "process down" instead of vanishing.
      const before = previous.get(pid);
      if (before && open.has(before) && !isAlive(pid)) {
        this.pidToTerminal.set(pid, before);
        continue;
      }
      let p: number | undefined = pid;
      for (let depth = 0; p && depth < 16; depth++) {
        const terminal = terminals.get(p);
        if (terminal) {
          this.pidToTerminal.set(pid, terminal);
          break;
        }
        p = this.procTable.get(p);
      }
    }
  }

  // Cheap per-tick update: liveness, transcript, %, agents. No process tree walk.
  refreshDerived(): void {
    for (const it of this.items) {
      const fresh = readJson<RegistrySession>(path.join(SESSIONS_DIR, `${it.session.pid}.json`));
      if (fresh) it.session = fresh;
      it.alive = isAlive(it.session.pid);
      it.kind = kindOf(it.session.status, it.alive);
      it.info = transcriptInfo(transcriptPath(it.session));
      it.context = contextPercent(it.session, it.info);
      it.agents = activeAgents(it.session);
    }
    // A session seen for the first time only records its kind: no event for sessions already open.
    const changes: KindChange[] = [];
    for (const it of this.items) {
      const id = it.session.sessionId;
      const from = this.lastKinds.get(id);
      if (from && from !== it.kind) changes.push({ item: it, from, to: it.kind });
      this.lastKinds.set(id, it.kind);
    }
    const ids = new Set(this.items.map((i) => i.session.sessionId));
    for (const id of this.lastKinds.keys()) if (!ids.has(id)) this.lastKinds.delete(id);
    this.items.sort((a, b) => {
      const r = RANK[a.kind] - RANK[b.kind];
      if (r) return r;
      return (a.session.statusUpdatedAt || 0) - (b.session.statusUpdatedAt || 0); // longest first
    });
    this._onDidChange.fire();
    for (const c of changes) this._onDidChangeKind.fire(c);
  }

  waitingCount(): number {
    return this.items.filter((i) => i.kind === 'waiting' || i.kind === 'permission').length;
  }

  find(id: string): SessionItem | undefined {
    return this.items.find((i) => i.session.sessionId === id);
  }
}

// One card's data, with every text already localized and formatted.
function cardOf(it: SessionItem): CardData {
  const s = it.session;
  const info: TranscriptInfo = it.info || {};
  const now = Date.now();
  const name = sessionName(s, it.info);
  const stateLabel = stateLabelOf(it.kind);

  // Waiting with a Fresh Recap: only the Recap. Else the last request, and
  // working: the step in progress; waiting: the end of the last reply; permission: the tool that asks.
  // Texts are Compact text; the tooltips carry the original.
  const recap = it.kind === 'waiting' && info.recap ? { text: info.recap.text, title: info.recap.full } : undefined;
  let activity: Activity | undefined;
  if (recap) activity = undefined;
  else if (it.kind === 'working') activity = info.activity;
  else if (it.kind === 'waiting' && info.reply) activity = { type: 'text', detail: info.reply.text, full: info.reply.full };
  else if (it.kind === 'permission' && info.activity && info.activity.type === 'tool') activity = info.activity;
  const prompt = !recap && info.prompt ? info.prompt : undefined;

  let context: CardData['context'];
  if (it.context) {
    const pct = Math.max(0, Math.min(100, it.context.pct));
    const win = formatWindow(it.context.window);
    context = {
      pct,
      level: pct >= 80 ? 'high' : pct >= 50 ? 'mid' : 'low',
      label: `${it.context.exact ? '' : '~'}${Math.round(pct)}%` + (win ? ` / ${win}` : ''),
      title: vscode.l10n.t('Context used') + (it.context.exact ? '' : ` (${vscode.l10n.t('estimate')})`),
    };
  }

  const tip = [
    name,
    s.cwd,
    `PID ${s.pid} · ${it.alive ? vscode.l10n.t('alive') : vscode.l10n.t('not running')}`,
    s.version ? `Claude Code ${s.version}` : '',
    vscode.l10n.t('Click: go to its terminal · Right-click: more actions'),
  ];

  return {
    id: s.sessionId,
    kind: it.kind,
    name,
    title: tip.filter(Boolean).join('\n'),
    stateLabel,
    duration: it.kind === 'dead' ? '' : formatDuration(now - (s.statusUpdatedAt || s.updatedAt || s.startedAt || now)),
    prompt: prompt ? prompt.text : '',
    promptTitle: prompt ? `${vscode.l10n.t('Last request')}:\n${prompt.full}` : '',
    recap,
    activity: activity && { ...activity, tip: activity.full || '' },
    context,
    agents: it.agents || 0,
    agentsTitle: vscode.l10n.t('{0} agents', it.agents || 0),
    model: modelName(info.model),
    folder: path.basename(s.cwd || ''),
    folderTitle: s.cwd || '',
    branch: info.branch || '',
    age: s.startedAt ? formatAge(now - s.startedAt) : '',
    ageTitle: vscode.l10n.t('Running for'),
    active: vscode.window.activeTerminal === it.terminal,
    // Context of the native menu (webview/context in package.json): its `when` clauses read these keys,
    // and VS Code passes the object to the command.
    menu: JSON.stringify({
      webviewSection: 'card',
      sessionId: s.sessionId,
      sessionKind: it.kind,
      preventDefaultContextMenuItems: true,
    } satisfies CardMenuContext),
  };
}

class SessionsView implements vscode.WebviewViewProvider {
  private view: vscode.WebviewView | undefined;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly model: SessionsModel
  ) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    const media = vscode.Uri.joinPath(this.context.extensionUri, 'media');
    const scripts = vscode.Uri.joinPath(this.context.extensionUri, 'out', 'webview');
    view.webview.options = { enableScripts: true, localResourceRoots: [media, scripts] };
    view.webview.html = this._html(view.webview, media, scripts);
    view.webview.onDidReceiveMessage((msg: WebviewMessage | undefined) => {
      if (!msg) return;
      if (msg.type === 'ready') this.post();
      if (msg.type === 'focus') {
        const it = this.model.find(msg.id);
        if (it && it.terminal) it.terminal.show(false);
      }
      if (msg.type === 'new') vscode.commands.executeCommand('giardinoRosa.newSession');
    });
    view.onDidChangeVisibility(() => this.post());
    view.onDidDispose(() => (this.view = undefined));
    this.updateBadge();
  }

  post(): void {
    if (!this.view || !this.view.visible) return;
    const msg: SessionsMessage = {
      type: 'sessions',
      empty: vscode.l10n.t('No Claude Code sessions are running in the terminals of this window.'),
      newLabel: vscode.l10n.t('New session'),
      items: this.model.items.map(cardOf),
    };
    this.view.webview.postMessage(msg);
  }

  updateBadge(): void {
    if (!this.view) return;
    const n = this.model.waitingCount();
    this.view.badge = n ? { value: n, tooltip: vscode.l10n.t('{0} sessions waiting for you', n) } : undefined;
  }

  private _html(webview: vscode.Webview, media: vscode.Uri, scripts: vscode.Uri): string {
    const nonce = crypto.randomBytes(16).toString('base64');
    const css = webview.asWebviewUri(vscode.Uri.joinPath(media, 'sessions.css'));
    const js = webview.asWebviewUri(vscode.Uri.joinPath(scripts, 'sessions.js'));
    return `<!DOCTYPE html>
<html lang="${vscode.env.language}">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; img-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="${css}">
</head>
<body data-vscode-context='{"webviewSection":"list","preventDefaultContextMenuItems":true}'>
  <main id="list" class="list" aria-live="polite"></main>
  <div id="empty" class="empty" hidden></div>
  <script type="module" nonce="${nonce}" src="${js}"></script>
</body>
</html>`;
  }
}

// A notification when a session starts to need you. Setting giardinoRosa.notifications:
// "all" (waits for you or needs permission), "permission" (only permission), "off".
function notifyChange({ item, from, to }: KindChange): void {
  if (to !== 'waiting' && to !== 'permission') return;
  if (to === 'waiting' && from !== 'working') return; // only a finished turn, not permission -> waiting
  const mode = vscode.workspace.getConfiguration('giardinoRosa').get<string>('notifications', 'all');
  if (mode === 'off' || (mode === 'permission' && to !== 'permission')) return;
  // You already look at it: the window has focus and its terminal is the active one.
  if (vscode.window.state.focused && vscode.window.activeTerminal === item.terminal) return;

  const info: TranscriptInfo = item.info || {};
  const name = sessionName(item.session, info);
  const go = vscode.l10n.t('Go to terminal');
  let message: string;
  if (to === 'permission') {
    const a = info.activity && info.activity.type === 'tool' ? info.activity : undefined;
    message = a
      ? vscode.l10n.t('{0} needs permission: {1}', name, [a.title, a.detail].filter(Boolean).join(' · '))
      : vscode.l10n.t('{0} needs permission.', name);
  } else {
    // Notifications keep the original text, not the Compact text of the card.
    const reply = info.reply ? clip(info.reply.full) : '';
    message = reply ? vscode.l10n.t('{0} is waiting for you: {1}', name, reply) : vscode.l10n.t('{0} is waiting for you.', name);
  }
  const show = to === 'permission' ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
  show(message, go).then((pick) => {
    if (pick === go && item.terminal) item.terminal.show(false);
  });
}

export function activate(context: vscode.ExtensionContext): void {
  const model = new SessionsModel();
  const view = new SessionsView(context, model);
  context.subscriptions.push(vscode.window.registerWebviewViewProvider('giardinoRosa.sessions', view));

  model.onDidChange(() => {
    view.updateBadge();
    view.post();
  });
  model.onDidChangeKind(notifyChange);
  registerCardCommands(context, model);

  // Debounced full reload when files or terminals change.
  let reloadTimer: NodeJS.Timeout | undefined;
  const scheduleReload = () => {
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => model.reload(), 300);
  };

  context.subscriptions.push(
    vscode.commands.registerCommand('giardinoRosa.refresh', () => {
      model.procTableAt = 0;
      return model.reload();
    }),
    vscode.commands.registerCommand('giardinoRosa.newSession', () => newSession()),
    vscode.commands.registerCommand('giardinoRosa.newSessionAsk', () => newSession({ ask: true })),
    vscode.window.onDidOpenTerminal(scheduleReload),
    vscode.window.onDidCloseTerminal(scheduleReload),
    vscode.window.onDidChangeActiveTerminal(() => view.post())
  );

  for (const dir of [SESSIONS_DIR, STATE_DIR]) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      const w = fs.watch(dir, scheduleReload);
      context.subscriptions.push({ dispose: () => w.close() });
    } catch {
      // watch not available: the timer below still keeps the list current
    }
  }

  // Timers and liveness every second; a full reload every 10 s catches anything the watcher missed.
  let ticks = 0;
  const timer = setInterval(() => {
    if (++ticks % 10 === 0) model.reload();
    else if (model.items.length) model.refreshDerived();
  }, TICK_MS);
  context.subscriptions.push({ dispose: () => clearInterval(timer) });

  model.reload();
}

export function deactivate(): void {}
