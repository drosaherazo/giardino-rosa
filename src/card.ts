// The Card and the "Copy context" Markdown of one Session, built from a Service-neutral Session snapshot.
// The Card rules of ADR 0003 live here: the Required components in a fixed order, Unavailable components and
// their reasons, the Fresh Recap that replaces the last request and the Activity, the down process, the
// subagents without a number. Pure: no VS Code API, no file reads, so the unit tests can load it.
import * as path from 'path';
import { formatAge, formatDuration, formatWindow, modelName } from './format';
import type { Activity, CardData, ComponentView, CardMenuContext, Kind, Service, Waits } from './protocol';
import { HISTORY_PROMPT_MAX, HISTORY_REPLY_MAX, cut, type CardText } from './transcript';

/** Why a Required component has no value. */
export type Reason =
  /** The Service does not give this component. */
  | 'service'
  /** The Session has no request yet. */
  | 'no-request'
  /** The Session has no reply yet. */
  | 'no-reply'
  /** The Service has not written it yet (a Topic before the title is made, a step before the first one). */
  | 'pending'
  /** The Session folder is not in a git repository. */
  | 'not-repository'
  /** The source exists but could not be read now. */
  | 'unreadable';

/** A Required component in a snapshot: a value, or the reason why there is none. */
export type Avail<T> = { value: T } | { missing: Reason };

export function have<T>(value: T): Avail<T> {
  return { value };
}

export function missing<T = never>(reason: Reason): Avail<T> {
  return { missing: reason };
}

/** The value, or `reason` when the value is undefined, null or an empty string. */
export function availOf<T>(value: T | undefined | null, reason: Reason): Avail<T> {
  return value === undefined || value === null || (value as unknown) === '' ? missing(reason) : have(value);
}

export function valueOf<T>(a: Avail<T>): T | undefined {
  return 'value' in a ? a.value : undefined;
}

export type { CardText };

export interface ContextUse {
  pct: number;
  /** False for an estimate. */
  exact: boolean;
  window?: number;
}

/** Active subagents: a count (0: none), or 'some' when the Service says only that subagents run. */
export type Subagents = number | 'some';

/** Everything that a Service reader knows about one Session. No VS Code types. */
export interface SessionSnapshot {
  /** The id of the Card. */
  key: string;
  service: Service;
  pid: number;
  /** The id to resume the Session with. Empty when there is none yet. */
  sessionId: string;
  cwd: string;
  version?: string;
  alive: boolean;
  kind: Kind;
  /** What the Session waits from the person, also when it is Stalled. */
  waits?: Waits;
  /** When the Session entered its current state. */
  since: number;
  startedAt?: number;
  /** A name the person gave the Session (/rename). */
  name?: string;
  topic: Avail<string>;
  prompt: Avail<CardText>;
  /** The step in progress, or the last step. */
  step: Avail<Activity>;
  /** The end of the last reply. */
  reply: Avail<CardText>;
  /** The Fresh Recap. Undefined or null when there is none. */
  recap?: CardText | null;
  context: Avail<ContextUse>;
  /** The model id or label, as the Service gives it. */
  model: Avail<string>;
  branch: Avail<string>;
  subagents: Subagents;
  /** False when the Service shows a permission request as a wait for a reply. */
  tellsPermission: boolean;
  /** The command that opens the Session again. */
  resume?: string;
  /** Its terminal is the active terminal. */
  active: boolean;
}

/** vscode.l10n.t, or a fake in the tests. */
export type Translate = (message: string, ...args: (string | number | boolean)[]) => string;

export const SERVICE_LABEL: Record<Service, string> = { claude: 'Claude Code', antigravity: 'Antigravity' };

const DASH = '—';

function reasonText(reason: Reason, service: Service, t: Translate): string {
  switch (reason) {
    case 'service':
      return t('{0} does not give this', SERVICE_LABEL[service]);
    case 'no-request':
      return t('No request yet');
    case 'no-reply':
      return t('No reply yet');
    case 'pending':
      return t('Not given yet');
    case 'not-repository':
      return t('Not a git repository');
    case 'unreadable':
      return t('Could not be read');
  }
}

// Name on the Card: the session name, else the Topic, else the folder, else the start of the id, else the Service.
export function cardName(s: SessionSnapshot): string {
  return (
    s.name || valueOf(s.topic) || path.basename(s.cwd || '') || s.sessionId.slice(0, 8) || SERVICE_LABEL[s.service]
  );
}

export function stateLabel(kind: Kind, waits: Waits | undefined, t: Translate): string {
  const labels: Record<Kind, string> = {
    stalled: waits === 'permission' ? t('Stalled · needs permission') : t('Stalled'),
    working: t('Working'),
    waiting: t('Waiting for you'),
    permission: t('Needs permission'),
    dead: t('Process down'),
  };
  return labels[kind];
}

/** A Required component, resolved: a value with its tooltip text, or a reason. */
type Resolved = { text: string; full: string } | { reason: Reason };

function componentView(label: string, r: Resolved, service: Service, t: Translate, title?: string): ComponentView {
  if ('reason' in r) {
    const why = reasonText(r.reason, service, t);
    return { text: DASH, title: `${label}: ${why}`, aria: `${label}: ${t('not available')}. ${why}`, unavailable: true };
  }
  return { text: r.text, title: title !== undefined ? title : `${label}: ${r.full}`, aria: `${label}: ${r.text}`, unavailable: false };
}

function resolve<T>(a: Avail<T>, show: (v: T) => { text: string; full: string }): Resolved {
  return 'value' in a ? show(a.value) : { reason: a.missing };
}

const plain = (v: string) => ({ text: v, full: v });

/** The Fresh Recap that the Card shows, if any: only while the Session waits for a reply. */
function shownRecap(s: SessionSnapshot): CardText | undefined {
  return s.waits === 'reply' && s.recap ? s.recap : undefined;
}

// The Activity: working: the step in progress; waiting: the end of the last reply; permission: the tool that asks.
// A Stalled Session shows what it would show if it were not Stalled. A down Session shows its last reply, else
// its last step. With no request yet, there is no Activity either.
function activityOf(s: SessionSnapshot): Avail<Activity> {
  if ('missing' in s.prompt && s.prompt.missing === 'no-request') return missing('no-request');
  const fromReply = (): Avail<Activity> =>
    'value' in s.reply ? have({ type: 'text', detail: s.reply.value.text, full: s.reply.value.full }) : s.reply;
  if (s.kind === 'working') return s.step;
  if (s.waits === 'reply') return fromReply();
  if (s.waits === 'permission') {
    if ('value' in s.step && s.step.value.type !== 'tool') return missing('unreadable');
    return s.step;
  }
  const reply = fromReply();
  return 'value' in reply ? reply : s.step;
}

function resolveActivity(a: Avail<Activity>): Resolved & { type: 'tool' | 'text'; head: string } {
  if ('missing' in a) return { reason: a.missing, type: 'text', head: '' };
  const v = a.value;
  const text = [v.title, v.detail].filter(Boolean).join(' · ');
  return { text: v.detail, full: v.full || text, type: v.type, head: v.title || '' };
}

const clampPct = (pct: number) => Math.max(0, Math.min(100, pct));

function contextLabel(c: ContextUse): string {
  const pct = clampPct(c.pct);
  const win = formatWindow(c.window);
  return `${c.exact ? '' : '~'}${Math.round(pct)}%` + (win ? ` / ${win}` : '');
}

/** The Card data that the webview draws. */
export function buildCard(s: SessionSnapshot, now: number, t: Translate): CardData {
  const name = cardName(s);
  const serviceLabel = SERVICE_LABEL[s.service];
  const label = stateLabel(s.kind, s.waits, t);
  const recap = shownRecap(s);

  const topic = componentView(t('Topic'), resolve(s.topic, plain), s.service, t);

  let prompt: CardData['prompt'];
  let activity: CardData['activity'];
  if (!recap) {
    prompt = componentView(
      t('Last request'),
      resolve(s.prompt, (p) => p),
      s.service,
      t,
      'value' in s.prompt ? `${t('Last request')}:\n${s.prompt.value.full}` : undefined
    );
    const a = resolveActivity(activityOf(s));
    const f = componentView(t('Activity'), a, s.service, t, 'reason' in a ? undefined : a.full);
    activity = { ...f, type: a.type, head: a.head };
  }

  const ctxLabel = t('Context used');
  let context: CardData['context'];
  if ('value' in s.context) {
    const c = s.context.value;
    const pct = clampPct(c.pct);
    const text = contextLabel(c);
    context = {
      text,
      title: ctxLabel + (c.exact ? '' : ` (${t('estimate')})`),
      aria: `${ctxLabel}: ${text}`,
      unavailable: false,
      pct,
      level: pct >= 80 ? 'high' : pct >= 50 ? 'mid' : 'low',
    };
  } else {
    context = { ...componentView(ctxLabel, { reason: s.context.missing }, s.service, t), pct: 0, level: 'low' };
  }

  const agents: CardData['agents'] = !s.subagents
    ? undefined
    : s.subagents === 'some'
      ? { count: '', title: t('Subagents are running; {0} does not give how many', serviceLabel) }
      : { count: String(s.subagents), title: t('{0} agents', s.subagents) };

  const tip = [
    name,
    s.cwd,
    `PID ${s.pid} · ${s.alive ? t('alive') : t('not running')}`,
    s.version ? `${serviceLabel} ${s.version}` : serviceLabel,
    t('Click: go to its terminal · Right-click: more actions'),
  ];

  return {
    id: s.key,
    service: s.service,
    serviceLabel,
    kind: s.kind,
    name,
    topic,
    title: tip.filter(Boolean).join('\n'),
    stateLabel: label,
    stateTitle:
      s.waits && !s.tellsPermission
        ? `${label}\n${t('{0} does not tell a permission request from a wait for a reply.', serviceLabel)}`
        : label,
    duration: s.kind === 'dead' ? '' : formatDuration(now - s.since),
    prompt,
    recap: recap && { text: recap.text, title: recap.full },
    activity,
    context,
    agents,
    model: componentView(t('Model'), resolve(s.model, (m) => plain(modelName(m))), s.service, t),
    folder: componentView(
      t('Folder'),
      s.cwd ? plain(path.basename(s.cwd) || s.cwd) : { reason: 'unreadable' },
      s.service,
      t,
      s.cwd || undefined
    ),
    branch: componentView(t('Branch'), resolve(s.branch, plain), s.service, t),
    age: componentView(
      t('Running for'),
      s.startedAt ? plain(formatAge(now - s.startedAt)) : { reason: 'unreadable' },
      s.service,
      t
    ),
    active: s.active,
    // Context of the native menu (webview/context in package.json): its `when` clauses read these keys,
    // and VS Code passes the object to the command.
    menu: JSON.stringify({
      webviewSection: 'card',
      cardId: s.key,
      sessionService: s.service,
      sessionHasId: !!s.sessionId,
      sessionKind: s.kind,
      sessionWaits: s.waits,
      preventDefaultContextMenuItems: true,
    } satisfies CardMenuContext),
  };
}

/** The extras of "Copy context", read on demand: the last requests and the last reply, whole. */
export interface History {
  prompts: string[];
  reply: string;
}

/**
 * The "Copy context" Markdown: the Required components in the Card order, "— (reason)" for an unavailable one,
 * then the extras: subagents, resume command, Recap, last requests, last reply. Local data only.
 */
export function buildContextMarkdown(s: SessionSnapshot, now: number, t: Translate, history?: History): string {
  const card = buildCard(s, now, t);
  // Markdown has no tooltip: an unavailable value is "—" with the reason in brackets.
  const md = <T>(a: Avail<T>, show: (v: T) => string) =>
    'value' in a ? show(a.value) : `${DASH} (${reasonText(a.missing, s.service, t)})`;
  const code = (v: string) => `\`${v}\``;
  const act = activityOf(s); // also when a Fresh Recap hides it on the Card
  const activity = md(act, (a) => (a.type === 'tool' ? [a.title, a.detail].filter(Boolean).join(' · ') : a.full || a.detail));

  const lines = [`## ${card.name}`, ''];
  lines.push(`- ${t('Topic')}: ${md(s.topic, (v) => v)}`);
  lines.push(`- ${t('State')}: ${card.stateLabel}${card.duration ? ` (${card.duration})` : ''}`);
  lines.push(`- ${t('Last request')}: ${md(s.prompt, (p) => p.full)}`);
  lines.push(`- ${t('Activity')}: ${activity}`);
  lines.push(`- ${t('Context used')}: ${md(s.context, contextLabel)}`);
  lines.push(`- ${t('Model')}: ${md(s.model, modelName)}`);
  lines.push(`- ${t('Folder')}: ${md(s.cwd ? have(s.cwd) : missing('unreadable'), code)}`);
  lines.push(`- ${t('Branch')}: ${md(s.branch, code)}`);
  lines.push(`- ${t('Running for')}: ${md(s.startedAt ? have(s.startedAt) : missing('unreadable'), (at) => formatAge(now - at))}`);
  lines.push(`- ${t('Service')}: ${card.serviceLabel}`);
  if (card.agents) lines.push(`- ${t('Subagents')}: ${card.agents.count || card.agents.title}`);
  if (s.resume) lines.push(`- ${t('Resume')}: ${code(s.resume)}`);

  if (s.recap) lines.push('', `### ${t('Recap')}`, '', s.recap.full);
  const h = history || { prompts: [], reply: '' };
  if (h.prompts.length) {
    lines.push('', `### ${t('Last requests')}`, '');
    h.prompts.forEach((p, n) => lines.push(`${n + 1}. ${cut(p, HISTORY_PROMPT_MAX).replace(/\n/g, '\n   ')}`));
  }
  if (h.reply) lines.push('', `### ${t('Last reply')}`, '', cut(h.reply, HISTORY_REPLY_MAX));
  return lines.join('\n') + '\n';
}
