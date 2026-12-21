// Giardino Rosa: one card per live agent Session in this VS Code window: Claude Code and the Antigravity CLI.
// Each Service reader gives a Session snapshot; src/card.ts turns it into the Card and the Copy context.
// Claude Code data sources (all local, read-only except where noted):
//   ~/.claude/sessions/<pid>.json             live session registry (status, name, times)
//   ~/.claude/state/giardino-rosa/<id>.json   exact context % and current model, copied by the status line script
//   ~/.claude/projects/<slug>/<id>.jsonl      transcript: model, last request, last activity, Topic, Recap,
//                                             context % fallback
//   ~/.claude/projects/<slug>/<id>/subagents  subagent transcripts, for the active agent count
// Antigravity CLI data sources: see src/antigravity.ts. The branch of every Service: see src/git.ts.

import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as crypto from 'crypto';
import { execFile } from 'child_process';
import { compareCards, guessWindow, kindOf, projectSlug, stalledKind, waitsOf } from './format';
import { AgySessions, agySnapshot, dropResumed, type AgySession } from './antigravity';
import {
  availOf,
  buildCard,
  buildContextMarkdown,
  cardName,
  missing,
  valueOf,
  type ContextUse,
  type History,
  type SessionSnapshot,
  type Translate,
} from './card';
import { GitBranches } from './git';
import { findAncestor, parseProcessTable } from './processes';
import { clip, readHistory, readTranscriptTail, type TranscriptInfo } from './transcript';
import type { CardMenuContext, CardOrder, Kind, Service, SessionsMessage, Waits, WebviewMessage } from './protocol';

/**
 * One Session as the view reads it. For Claude Code, a record of ~/.claude/sessions/<pid>.json
 * (only the fields the view reads); for Antigravity, made from an AgySession (see agySession).
 */
interface RegistrySession {
  /** Set by the view, not in the Claude Code record. */
  service: Service;
  /** Set by the view: the id of the Card. The session id for Claude Code, agy:<pid> for Antigravity. */
  key: string;
  pid: number;
  /** The id to resume the Session with. Empty for an Antigravity Session with no conversation yet. */
  sessionId: string;
  cwd: string;
  name?: string;
  status?: string;
  statusUpdatedAt?: number;
  updatedAt?: number;
  startedAt?: number;
  version?: string;
}

/** A live Session of this window and what is known about it. */
interface SessionItem {
  session: RegistrySession;
  terminal: vscode.Terminal | undefined;
  alive: boolean;
  kind: Kind;
  /** What the Session waits from the person, also when it is Stalled. */
  waits: Waits | undefined;
  /** What the Service reader knows: the source of the Card and of the Copy context. */
  snapshot: SessionSnapshot;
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

const CLAUDE_DIR = path.join(os.homedir(), '.claude');
const SESSIONS_DIR = path.join(CLAUDE_DIR, 'sessions');
const STATE_DIR = path.join(CLAUDE_DIR, 'state', 'giardino-rosa');
const PROJECTS_DIR = path.join(CLAUDE_DIR, 'projects');

const t: Translate = (message, ...args) => vscode.l10n.t(message, ...args);
// The logo of each service, in media/services. They belong to their makers: see media/services/NOTICE.md.
const SERVICE_ICON: Record<Service, string> = { claude: 'claude.svg', antigravity: 'antigravity.png' };

const TICK_MS = 1000; // redraw timers
const PROC_TABLE_TTL_MS = 30000; // re-read the process tree at most this often unless pids change
const AGENT_ACTIVE_MS = 30000; // a subagent transcript written this recently counts as active

// Agent CLIs the launcher knows. `bin` is looked up on PATH; only the ones found show.
// More can be added with the giardinoRosa.agents setting.
const KNOWN_AGENTS: Agent[] = [
  { id: 'claude', label: 'Claude Code', vendor: 'Anthropic', bin: 'claude', command: 'claude' },
  { id: 'claude-continue', label: 'Claude Code', vendor: 'Anthropic', bin: 'claude', command: 'claude --continue', variant: 'continue' },
  { id: 'antigravity', label: 'Antigravity CLI', vendor: 'Google', bin: 'agy', command: 'agy' },
  { id: 'antigravity-continue', label: 'Antigravity CLI', vendor: 'Google', bin: 'agy', command: 'agy --continue', variant: 'continue' },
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

// The Claude Code transcript of a Session. Undefined for the other services: they have no transcript file to read.
function transcriptPath(session: RegistrySession): string | undefined {
  if (session.service !== 'claude') return undefined;
  return path.join(PROJECTS_DIR, projectSlug(session.cwd), `${session.sessionId}.jsonl`);
}

// The command that opens the Session again. Undefined when there is no id to resume yet.
function resumeCommand(s: RegistrySession): string | undefined {
  if (!s.sessionId) return undefined;
  return s.service === 'antigravity' ? `agy --conversation ${s.sessionId}` : `claude --resume ${s.sessionId}`;
}

// An Antigravity process as the view reads a Session. It has no name of its own: the Card name is its Topic.
function agySession(a: AgySession): RegistrySession {
  return {
    service: 'antigravity',
    key: `agy:${a.pid}`,
    pid: a.pid,
    sessionId: a.conversationId || '',
    cwd: a.cwd,
    status: a.status,
    statusUpdatedAt: a.statusUpdatedAt,
    startedAt: a.startedAt,
    version: a.version,
  };
}

// The Claude Code registry: ~/.claude/sessions/<pid>.json. A killed process leaves its file behind.
function readClaudeSession(file: string): RegistrySession | undefined {
  const s = readJson<Omit<RegistrySession, 'service' | 'key'>>(file);
  if (!s || typeof s.pid !== 'number' || !s.sessionId) return undefined;
  return { ...s, service: 'claude', key: s.sessionId };
}

// When the Session entered its current state: the start of the time on the card.
function stateSince(s: RegistrySession, now = Date.now()): number {
  return s.statusUpdatedAt || s.updatedAt || s.startedAt || now;
}

// What the transcript tail says about the session. Cached by file mtime.
const transcriptCache = new Map<string, { mtime: number; value: TranscriptInfo }>();
function transcriptInfo(file: string | undefined): TranscriptInfo | undefined {
  if (!file) return undefined;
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

/** ~/.claude/state/giardino-rosa/<id>.json, written by scripts/statusline-snippet.js. Every field can be missing. */
interface StatusLineState {
  pct?: unknown;
  window?: number;
  /** The model id the session uses now, also before its first reply and right after /model. */
  model?: unknown;
}

function statusLineState(session: RegistrySession): StatusLineState | undefined {
  if (session.service !== 'claude') return undefined;
  return readJson<StatusLineState>(path.join(STATE_DIR, `${session.sessionId}.json`));
}

// The model of a Claude Code Session: the status line copy when there is one (it is there before the first reply
// and follows /model at once), else the model of the last reply in the transcript.
function withModel(info: TranscriptInfo | undefined, state: StatusLineState | undefined): TranscriptInfo | undefined {
  const model = state && typeof state.model === 'string' ? state.model.trim() : '';
  return model ? { ...info, model } : info; // a copy: `info` is the transcript cache entry
}

function contextPercent(info: TranscriptInfo | undefined, exact: StatusLineState | undefined): ContextUse | undefined {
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
    const done = (err: Error | null, out: string) => resolve(err ? new Map() : parseProcessTable(out));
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
        process.kill(pid, 'SIGTERM'); // Claude Code and agy save and exit on SIGTERM
      } catch {
        // already gone
      }
      resolve();
    }
  });
}

// The extras of Copy context: the last requests and the last reply, whole. Claude Code: from the transcript;
// Antigravity: its last reply (its last request is already in the Required components).
function historyOf(it: SessionItem, agy: AgySessions): History {
  const file = transcriptPath(it.session);
  if (file) return readHistory(file);
  const a = it.session.service === 'antigravity' ? agy.get(it.session.pid) : undefined;
  return { prompts: [], reply: (a && a.reply) || '' };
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
    const it = ctx && model.find(ctx.cardId);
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
        await vscode.env.clipboard.writeText(buildContextMarkdown(it.snapshot, Date.now(), t, historyOf(it, model.agy)));
        copied(vscode.l10n.t('Compact context copied'));
      })
    ),
    vscode.commands.registerCommand(
      'giardinoRosa.card.copyId',
      card(async (it) => {
        if (!it.session.sessionId) return;
        await vscode.env.clipboard.writeText(it.session.sessionId);
        copied(vscode.l10n.t('Session ID copied'));
      })
    ),
    vscode.commands.registerCommand(
      'giardinoRosa.card.copyResume',
      card(async (it) => {
        const resume = resumeCommand(it.session);
        if (!resume) return;
        await vscode.env.clipboard.writeText(resume);
        copied(vscode.l10n.t('Resume command copied'));
      })
    ),
    vscode.commands.registerCommand(
      'giardinoRosa.card.openTranscript',
      card(async (it) => {
        const file = transcriptPath(it.session);
        if (!file || !fs.existsSync(file)) {
          vscode.window.showWarningMessage(vscode.l10n.t('The session has no transcript yet.'));
          return;
        }
        await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: true });
      })
    ),
    vscode.commands.registerCommand(
      'giardinoRosa.card.revealFolder',
      // The folder the Card shows: where the Session works now.
      card((it) => it.snapshot.cwd && vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(it.snapshot.cwd)))
    ),
    vscode.commands.registerCommand(
      'giardinoRosa.card.compact',
      card((it) => {
        // The menu can be open for a while: check the state again now. Only a wait for a reply (Stalled or not):
        // in a permission prompt the text would go into the answer.
        if (it.session.service !== 'claude') return;
        if (it.waits !== 'reply' || !it.terminal) {
          vscode.window.showInformationMessage(
            vscode.l10n.t('The session "{0}" is not waiting for you now. Try again when it is.', cardName(it.snapshot))
          );
          return;
        }
        typeInTerminal(it.terminal, '/compact');
      })
    ),
    vscode.commands.registerCommand(
      'giardinoRosa.card.resume',
      card((it) => {
        const resume = resumeCommand(it.session);
        if (it.alive || !it.terminal || !resume) return;
        typeInTerminal(it.terminal, resume);
      })
    ),
    vscode.commands.registerCommand(
      'giardinoRosa.card.close',
      card((it) => closeSession(model, it.session.key, false))
    ),
    vscode.commands.registerCommand(
      'giardinoRosa.card.closeWithTerminal',
      card((it) => closeSession(model, it.session.key, true))
    ),
    vscode.commands.registerCommand(
      'giardinoRosa.card.closeTerminal',
      card((it) => closeSession(model, it.session.key, true))
    )
  );
}

// Confirm, then close the session; with withTerminal, its terminal too.
// A session whose process is down only has its terminal to close.
async function closeSession(model: SessionsModel, id: string, withTerminal: boolean): Promise<void> {
  const it = model.find(id);
  if (!it) return;
  const s = it.session;
  const name = cardName(it.snapshot);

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
  const command = resumeCommand(s);
  const resume = command ? vscode.l10n.t('To open it again later: {0}', command) : '';
  const detail = [
    it.kind === 'working' ? vscode.l10n.t('The session is working now. Closing it stops the current task.') : '',
    resume,
  ]
    .filter(Boolean)
    .join('\n\n');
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
  private readonly pidToTerminal = new Map<number, vscode.Terminal>(); // agent pid -> terminal
  private loading: Promise<void> | undefined;
  private readonly lastKinds = new Map<string, Kind>(); // session id -> kind at the previous update, to detect changes
  private readonly firstSeen = new Map<string, number>(); // card id -> place in the static card order

  private readonly git = new GitBranches();

  constructor(readonly agy: AgySessions) {}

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
      .map((f) => readClaudeSession(path.join(SESSIONS_DIR, f)))
      .filter((s): s is RegistrySession => !!s);
    // A killed process leaves its registry file behind. After "Resume" the same session id
    // shows twice: keep the live one.
    const byId = new Map<string, RegistrySession>();
    for (const s of all) {
      const prev = byId.get(s.sessionId);
      if (!prev || (!isAlive(prev.pid) && isAlive(s.pid))) byId.set(s.sessionId, s);
    }
    await this.agy.refresh();
    const agy = dropResumed(this.agy.list());
    // The resumed Session takes the place of the gone one in the static card order.
    for (const [from, to] of agy.moved) {
      const place = this.firstSeen.get(`agy:${from}`);
      if (place !== undefined && !this.firstSeen.has(`agy:${to}`)) this.firstSeen.set(`agy:${to}`, place);
    }
    const sessions = [...byId.values(), ...agy.list.map(agySession)];

    await this._mapTerminals(sessions.map((s) => s.pid));

    // A new item keeps the snapshot of the item it replaces until refreshDerived makes a new one.
    const before = new Map(this.items.map((i) => [i.session.key, i.snapshot]));
    this.items = sessions
      .filter((s) => this.pidToTerminal.has(s.pid))
      .map(
        (s): SessionItem => ({
          session: s,
          terminal: this.pidToTerminal.get(s.pid),
          alive: true,
          kind: 'waiting',
          waits: undefined,
          snapshot: before.get(s.key) || emptySnapshot(s),
        })
      );
    // An agy process that is gone keeps its last values while its Card stays; the reader forgets the others.
    this.agy.retain(this.items.filter((i) => i.session.service === 'antigravity').map((i) => i.session.pid));
    this.refreshDerived();
  }

  // Which terminal of this window each agent pid runs in (walks up the process tree).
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
      const terminal = findAncestor(pid, this.procTable, terminals);
      if (terminal) this.pidToTerminal.set(pid, terminal);
    }
  }

  // Per-tick update: asks the agy processes for their state first, when there are Antigravity cards.
  async tick(): Promise<void> {
    if (this.items.some((i) => i.session.service === 'antigravity')) await this.agy.refresh();
    this.refreshDerived();
  }

  // Cheap per-tick update: liveness, transcript, %, agents. No process tree walk.
  refreshDerived(): void {
    const config = vscode.workspace.getConfiguration('giardinoRosa');
    const stalledAfter = config.get<number>('stalledAfterMinutes', 10);
    const order = config.get<CardOrder>('cardOrder', 'static');
    const now = Date.now();
    for (const it of this.items) {
      const fresh = this._fresh(it.session);
      if (fresh) it.session = fresh;
      const agy = it.session.service === 'antigravity' ? this.agy.get(it.session.pid) : undefined;
      it.alive = isAlive(it.session.pid) && !(agy && agy.gone);
      const kind = kindOf(it.session.status, it.alive);
      it.waits = waitsOf(kind);
      it.kind = stalledKind(kind, now - stateSince(it.session, now), stalledAfter);
      const base = {
        ...emptySnapshot(it.session),
        alive: it.alive,
        kind: it.kind,
        waits: it.waits,
        since: stateSince(it.session, now),
        active: !!it.terminal && vscode.window.activeTerminal === it.terminal,
      };
      const snapshot = it.session.service === 'antigravity' ? agySnapshot(base, agy) : claudeSnapshot(base);
      // The branch of the folder the Session works in now, which can differ from the one it started in.
      it.snapshot = { ...snapshot, branch: this.git.branch(snapshot.cwd) };
    }
    // A session seen for the first time only records its kind: no event for sessions already open.
    // Its first sight fixes its place in the static order: the start time of the process, so that the sessions
    // already open when the window loads keep the order in which they started. A Resume keeps the session id,
    // so the card keeps its place.
    const changes: KindChange[] = [];
    for (const it of this.items) {
      const id = it.session.key;
      const from = this.lastKinds.get(id);
      if (from && from !== it.kind) changes.push({ item: it, from, to: it.kind });
      this.lastKinds.set(id, it.kind);
      if (!this.firstSeen.has(id)) this.firstSeen.set(id, it.session.startedAt || now);
    }
    const ids = new Set(this.items.map((i) => i.session.key));
    for (const id of this.lastKinds.keys()) if (!ids.has(id)) this.lastKinds.delete(id);
    for (const id of this.firstSeen.keys()) if (!ids.has(id)) this.firstSeen.delete(id);
    const key = (it: SessionItem) => ({
      kind: it.kind,
      since: stateSince(it.session, now),
      seen: this.firstSeen.get(it.session.key) || now,
    });
    this.items.sort((a, b) => compareCards(order, key(a), key(b)));
    this._onDidChange.fire();
    for (const c of changes) this._onDidChangeKind.fire(c);
  }

  waitingCount(): number {
    return this.items.filter((i) => !!i.waits).length; // Stalled included: it still waits for you
  }

  find(key: string): SessionItem | undefined {
    return this.items.find((i) => i.session.key === key);
  }

  // The newest record of a Session. Undefined keeps the one the item has: a Claude Code record that is gone,
  // or an agy process whose daemon file is gone.
  private _fresh(s: RegistrySession): RegistrySession | undefined {
    if (s.service === 'antigravity') {
      const a = this.agy.get(s.pid);
      return a && agySession(a);
    }
    return readClaudeSession(path.join(SESSIONS_DIR, `${s.pid}.json`));
  }
}

// The snapshot of a Session before any Service data: what the registry gives, every component unknown.
function emptySnapshot(s: RegistrySession): SessionSnapshot {
  return {
    key: s.key,
    service: s.service,
    pid: s.pid,
    sessionId: s.sessionId,
    cwd: s.cwd,
    version: s.version,
    alive: true,
    kind: 'waiting',
    since: stateSince(s),
    startedAt: s.startedAt,
    name: s.name,
    topic: missing('unreadable'),
    prompt: missing('unreadable'),
    step: missing('unreadable'),
    reply: missing('unreadable'),
    context: missing('unreadable'),
    model: missing('unreadable'),
    branch: missing('unreadable'),
    subagents: 0,
    resume: resumeCommand(s),
    active: false,
  };
}

// Claude Code: the transcript tail, the status line copy and the subagent transcripts.
function claudeSnapshot(base: SessionSnapshot): SessionSnapshot {
  const reg: RegistrySession = { service: 'claude', key: base.key, pid: base.pid, sessionId: base.sessionId, cwd: base.cwd };
  const state = statusLineState(reg);
  const info: TranscriptInfo = withModel(transcriptInfo(transcriptPath(reg)), state) || {};
  const asked = info.prompt !== undefined;
  return {
    ...base,
    // The registry keeps the start folder; the transcript, the folder after a `cd`. The transcript file
    // stays under the start folder, so `reg` above keeps `base.cwd`.
    cwd: info.cwd || base.cwd,
    topic: availOf(info.topic, asked ? 'pending' : 'no-request'),
    prompt: availOf(info.prompt, 'no-request'),
    step: availOf(info.activity, asked ? 'pending' : 'no-request'),
    reply: availOf(info.reply, 'no-reply'),
    recap: info.recap,
    context: availOf(contextPercent(info, state), 'no-reply'),
    model: availOf(info.model, 'no-reply'),
    subagents: activeAgents(reg),
  };
}


class SessionsView implements vscode.WebviewViewProvider {
  private view: vscode.WebviewView | undefined;
  private serviceIcons: Record<Service, string> | undefined;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly model: SessionsModel
  ) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    const media = vscode.Uri.joinPath(this.context.extensionUri, 'media');
    const scripts = vscode.Uri.joinPath(this.context.extensionUri, 'out', 'webview');
    view.webview.options = { enableScripts: true, localResourceRoots: [media, scripts] };
    const icon = (s: Service) => view.webview.asWebviewUri(vscode.Uri.joinPath(media, 'services', SERVICE_ICON[s])).toString();
    this.serviceIcons = { claude: icon('claude'), antigravity: icon('antigravity') };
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
    if (!this.view || !this.view.visible || !this.serviceIcons) return;
    const msg: SessionsMessage = {
      type: 'sessions',
      serviceIcons: this.serviceIcons,
      empty: vscode.l10n.t('No Claude Code or Antigravity sessions are running in the terminals of this window.'),
      newLabel: vscode.l10n.t('New session'),
      items: this.model.items.map((it) => buildCard(it.snapshot, Date.now(), t)),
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

  const snap = item.snapshot;
  const name = cardName(snap);
  const go = vscode.l10n.t('Go to terminal');
  let message: string;
  if (to === 'permission') {
    const step = valueOf(snap.step);
    const a = step && step.type === 'tool' ? step : undefined;
    message = a
      ? vscode.l10n.t('{0} needs permission: {1}', name, [a.title, a.detail].filter(Boolean).join(' · '))
      : vscode.l10n.t('{0} needs permission.', name);
  } else {
    // Notifications keep the original text, not the Compact text of the card.
    const r = valueOf(snap.reply);
    const reply = r ? clip(r.full) : '';
    message = reply ? vscode.l10n.t('{0} is waiting for you: {1}', name, reply) : vscode.l10n.t('{0} is waiting for you.', name);
  }
  const show = to === 'permission' ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
  show(message, go).then((pick) => {
    if (pick === go && item.terminal) item.terminal.show(false);
  });
}

export function activate(context: vscode.ExtensionContext): void {
  const agy = new AgySessions();
  const model = new SessionsModel(agy);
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
    vscode.window.onDidChangeActiveTerminal(() => view.post()),
    // The Stalled time and the card order apply at once, without a reload.
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('giardinoRosa.stalledAfterMinutes') || e.affectsConfiguration('giardinoRosa.cardOrder')) {
        model.refreshDerived();
      }
    })
  );

  // The Claude Code folders are made when missing; the Antigravity one is watched only when agy made it.
  const watched = [SESSIONS_DIR, STATE_DIR, ...agy.watchDirs().filter((d) => fs.existsSync(d))];
  for (const dir of watched) {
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
    else if (model.items.length) model.tick();
  }, TICK_MS);
  context.subscriptions.push({ dispose: () => clearInterval(timer) });

  model.reload();
}

export function deactivate(): void {}
