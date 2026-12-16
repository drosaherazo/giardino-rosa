// Giardino Rosa: one line per live Claude Code session in this VS Code window.
// Data sources (all local, read-only except where noted):
//   ~/.claude/sessions/<pid>.json             live session registry (status, name, times)
//   ~/.claude/state/giardino-rosa/<id>.json   exact context % copied by the status line script
//   ~/.claude/projects/<slug>/<id>.jsonl      transcript, fallback for the context %
//   ~/.claude/projects/<slug>/<id>/subagents  subagent transcripts, for the active agent count
'use strict';

const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');

const CLAUDE_DIR = path.join(os.homedir(), '.claude');
const SESSIONS_DIR = path.join(CLAUDE_DIR, 'sessions');
const STATE_DIR = path.join(CLAUDE_DIR, 'state', 'giardino-rosa');
const PROJECTS_DIR = path.join(CLAUDE_DIR, 'projects');

const TICK_MS = 1000; // redraw timers
const PROC_TABLE_TTL_MS = 30000; // re-read the process tree at most this often unless pids change
const AGENT_ACTIVE_MS = 30000; // a subagent transcript written this recently counts as active

// Order in the list: what needs you first.
const RANK = { permission: 0, waiting: 1, working: 2, dead: 3 };

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

// Session status from the registry -> one of the four kinds above.
function kindOf(status, alive) {
  if (!alive) return 'dead';
  const s = String(status || '').toLowerCase();
  if (s === 'busy' || s === 'running' || s === 'working') return 'working';
  if (/perm|approv|confirm/.test(s)) return 'permission';
  return 'waiting';
}

function formatDuration(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h) return `${h}h ${String(m).padStart(2, '0')}m`;
  if (m) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${s}s`;
}

function projectSlug(cwd) {
  return String(cwd).replace(/[^a-zA-Z0-9]/g, '-');
}

// Last main-thread usage in the transcript -> tokens in context. Cached by file mtime.
const transcriptCache = new Map();
function contextFromTranscript(file) {
  let mtime;
  try {
    mtime = fs.statSync(file).mtimeMs;
  } catch {
    return undefined;
  }
  const hit = transcriptCache.get(file);
  if (hit && hit.mtime === mtime) return hit.value;
  const value = readTranscriptTail(file);
  transcriptCache.set(file, { mtime, value });
  return value;
}

// Reads only the last 512 KB.
function readTranscriptTail(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, 512 * 1024);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString('utf8').split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i];
      if (!line.includes('"usage"')) continue;
      let j;
      try {
        j = JSON.parse(line);
      } catch {
        continue;
      }
      if (j.isSidechain || !j.message || !j.message.usage) continue;
      const u = j.message.usage;
      const tokens =
        (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
      return { tokens, model: j.message.model || '' };
    }
  } catch {
    // no transcript yet
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  return undefined;
}

// Rough window size for the fallback only; the status line copy carries the exact one.
function guessWindow(model) {
  return /\[1m\]|opus-5|sonnet-5|fable/i.test(model) ? 1000000 : 200000;
}

function contextPercent(session) {
  const exact = readJson(path.join(STATE_DIR, `${session.sessionId}.json`));
  if (exact && typeof exact.pct === 'number') return { pct: exact.pct, exact: true, window: exact.window };
  const t = contextFromTranscript(path.join(PROJECTS_DIR, projectSlug(session.cwd), `${session.sessionId}.jsonl`));
  if (!t) return undefined;
  const window = guessWindow(t.model);
  return { pct: (t.tokens / window) * 100, exact: false, window };
}

function activeAgents(session) {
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
function readProcessTable() {
  return new Promise((resolve) => {
    const done = (err, out) => {
      const table = new Map();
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

class SessionsProvider {
  constructor() {
    this._onDidChange = new vscode.EventEmitter();
    this.onDidChangeTreeData = this._onDidChange.event;
    this.items = [];
    this.procTable = new Map();
    this.procTableAt = 0;
    this.procTablePids = '';
    this.pidToTerminal = new Map(); // claude pid -> vscode.Terminal
    this.loading = undefined;
  }

  // Re-read everything and rebuild the list.
  async reload() {
    if (this.loading) return this.loading;
    this.loading = this._reload().finally(() => (this.loading = undefined));
    return this.loading;
  }

  async _reload() {
    let files = [];
    try {
      files = fs.readdirSync(SESSIONS_DIR).filter((f) => f.endsWith('.json'));
    } catch {
      // folder missing: no sessions
    }
    const sessions = files
      .map((f) => readJson(path.join(SESSIONS_DIR, f)))
      .filter((s) => s && typeof s.pid === 'number' && s.sessionId);

    await this._mapTerminals(sessions.map((s) => s.pid));

    this.items = sessions
      .filter((s) => this.pidToTerminal.has(s.pid))
      .map((s) => ({ session: s, terminal: this.pidToTerminal.get(s.pid) }));
    this.refreshDerived();
  }

  // Which terminal of this window each claude pid runs in (walks up the process tree).
  async _mapTerminals(pids) {
    const terminals = new Map();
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
      // so the line shows "process down" instead of vanishing.
      const before = previous.get(pid);
      if (before && open.has(before) && !isAlive(pid)) {
        this.pidToTerminal.set(pid, before);
        continue;
      }
      let p = pid;
      for (let depth = 0; p && depth < 16; depth++) {
        if (terminals.has(p)) {
          this.pidToTerminal.set(pid, terminals.get(p));
          break;
        }
        p = this.procTable.get(p);
      }
    }
  }

  // Cheap per-tick update: liveness, %, agents. No process tree walk.
  refreshDerived() {
    for (const it of this.items) {
      const fresh = readJson(path.join(SESSIONS_DIR, `${it.session.pid}.json`));
      if (fresh) it.session = fresh;
      it.alive = isAlive(it.session.pid);
      it.kind = kindOf(it.session.status, it.alive);
      it.context = contextPercent(it.session);
      it.agents = activeAgents(it.session);
    }
    this.items.sort((a, b) => {
      const r = RANK[a.kind] - RANK[b.kind];
      if (r) return r;
      return (a.session.statusUpdatedAt || 0) - (b.session.statusUpdatedAt || 0); // longest first
    });
    this._onDidChange.fire();
  }

  waitingCount() {
    return this.items.filter((i) => i.kind === 'waiting' || i.kind === 'permission').length;
  }

  getChildren(element) {
    return element ? [] : this.items;
  }

  getTreeItem(it) {
    const s = it.session;
    const name = s.name || path.basename(s.cwd || '') || s.sessionId.slice(0, 8);
    const since = Date.now() - (s.statusUpdatedAt || s.updatedAt || s.startedAt || Date.now());
    const dur = formatDuration(since);

    const label = {
      working: vscode.l10n.t('working {0}', dur),
      waiting: vscode.l10n.t('waiting for you {0}', dur),
      permission: vscode.l10n.t('needs permission {0}', dur),
      dead: vscode.l10n.t('process down'),
    }[it.kind];

    const parts = [label];
    if (it.context) parts.push(`${it.context.exact ? '' : '~'}${Math.round(it.context.pct)}%`);
    if (it.agents) parts.push(vscode.l10n.t('{0} agents', it.agents));

    const item = new vscode.TreeItem(name, vscode.TreeItemCollapsibleState.None);
    item.id = s.sessionId;
    item.description = parts.join(' · ');
    item.iconPath = {
      working: new vscode.ThemeIcon('loading~spin', new vscode.ThemeColor('charts.blue')),
      waiting: new vscode.ThemeIcon('bell-dot', new vscode.ThemeColor('charts.yellow')),
      permission: new vscode.ThemeIcon('shield', new vscode.ThemeColor('charts.orange')),
      dead: new vscode.ThemeIcon('error', new vscode.ThemeColor('errorForeground')),
    }[it.kind];

    const tip = new vscode.MarkdownString(undefined, true);
    tip.appendMarkdown(`**${name}**\n\n`);
    tip.appendMarkdown(`${vscode.l10n.t('State')}: ${label}  \n`);
    tip.appendMarkdown(`${vscode.l10n.t('Raw status')}: \`${s.status || '-'}\`  \n`);
    if (it.context) {
      tip.appendMarkdown(
        `${vscode.l10n.t('Context used')}: ${Math.round(it.context.pct)}%` +
          (it.context.window ? ` / ${Math.round(it.context.window / 1000)}k` : '') +
          (it.context.exact ? '' : ` (${vscode.l10n.t('estimate')})`) +
          '  \n'
      );
    }
    if (s.startedAt) tip.appendMarkdown(`${vscode.l10n.t('Running for')}: ${formatDuration(Date.now() - s.startedAt)}  \n`);
    tip.appendMarkdown(`${vscode.l10n.t('Folder')}: \`${s.cwd}\`  \n`);
    tip.appendMarkdown(`PID: ${s.pid} · ${it.alive ? vscode.l10n.t('alive') : vscode.l10n.t('not running')}`);
    item.tooltip = tip;

    item.command = { command: 'giardinoRosa.focus', title: vscode.l10n.t('Focus session terminal'), arguments: [it] };
    return item;
  }
}

function activate(context) {
  const provider = new SessionsProvider();
  const view = vscode.window.createTreeView('giardinoRosa.sessions', { treeDataProvider: provider });
  context.subscriptions.push(view);

  const updateBadge = () => {
    const n = provider.waitingCount();
    view.badge = n ? { value: n, tooltip: vscode.l10n.t('{0} sessions waiting for you', n) } : undefined;
  };
  provider.onDidChangeTreeData(updateBadge);

  // Debounced full reload when files or terminals change.
  let reloadTimer;
  const scheduleReload = () => {
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => provider.reload(), 300);
  };

  context.subscriptions.push(
    vscode.commands.registerCommand('giardinoRosa.refresh', () => {
      provider.procTableAt = 0;
      return provider.reload();
    }),
    vscode.commands.registerCommand('giardinoRosa.focus', (it) => {
      if (it && it.terminal) it.terminal.show(false);
    }),
    vscode.window.onDidOpenTerminal(scheduleReload),
    vscode.window.onDidCloseTerminal(scheduleReload)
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
    if (++ticks % 10 === 0) provider.reload();
    else if (view.visible || provider.items.length) provider.refreshDerived();
  }, TICK_MS);
  context.subscriptions.push({ dispose: () => clearInterval(timer) });

  provider.reload();
}

function deactivate() {}

module.exports = { activate, deactivate };
