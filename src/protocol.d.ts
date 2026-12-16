// Messages between the extension and the sessions webview. Types only: both sides import them,
// and neither build emits code for them.

/** State of a Session: what it needs from the person. */
export type Kind = 'stalled' | 'permission' | 'waiting' | 'working' | 'dead';

/** What a waiting Session needs: a reply or a permission. A Stalled Session keeps it. */
export type Waits = 'reply' | 'permission';

/** The agent CLI that runs a Session. */
export type Service = 'claude' | 'antigravity';

/** Setting giardinoRosa.cardOrder. */
export type CardOrder = 'static' | 'dynamic';

/** What the Session does now, or the end of its last reply. */
export interface Activity {
  type: 'tool' | 'text';
  title?: string;
  detail: string;
  /** Original text, for the tooltip. */
  full?: string;
}

/**
 * One Required component as the Card shows it (ADR 0003). An Unavailable component has the text "—",
 * the reason in its tooltip, and an `aria` text that says "not available" and why.
 */
export interface ComponentView {
  text: string;
  /** Tooltip. */
  title: string;
  /** Text for screen readers. */
  aria: string;
  unavailable: boolean;
}

/** One Card's data, with every text already localized and formatted. */
export interface CardData {
  id: string;
  service: Service;
  /** Name of the service: the tooltip of its logo and part of the card label. */
  serviceLabel: string;
  kind: Kind;
  /** The session name, else the Topic, else the folder. */
  name: string;
  /** The Topic: the tooltip of the name. */
  topic: ComponentView;
  title: string;
  stateLabel: string;
  stateTitle: string;
  duration: string;
  /** Absent only when a Fresh Recap takes its place. */
  prompt?: ComponentView;
  /** Conditional component: only a Fresh Recap. */
  recap?: { text: string; title: string };
  /** Absent only when a Fresh Recap takes its place. `head` is the tool name of a tool step. */
  activity?: ComponentView & { type: 'tool' | 'text'; head: string };
  context: ComponentView & { pct: number; level: 'low' | 'mid' | 'high' };
  /** Conditional component: absent when no subagent runs. `count` is empty when the Service gives no number. */
  agents?: { count: string; title: string };
  model: ComponentView;
  folder: ComponentView;
  branch: ComponentView;
  age: ComponentView;
  active: boolean;
  /** JSON for data-vscode-context: the native card menu reads it. */
  menu: string;
}

/** Extension -> webview. */
export interface SessionsMessage {
  type: 'sessions';
  /** Webview URI of the logo of each service. */
  serviceIcons: Record<Service, string>;
  empty: string;
  newLabel: string;
  items: CardData[];
}

/** Webview -> extension. */
export type WebviewMessage = { type: 'ready' } | { type: 'new' } | { type: 'focus'; id: string };

/** Context object of the native card menu (see CardData.menu). VS Code passes it to the card commands. */
export interface CardMenuContext {
  webviewSection: 'card';
  /** CardData.id. */
  cardId: string;
  /** The menu offers only the actions this service has. */
  sessionService: Service;
  /** False while an Antigravity Session has no conversation: nothing to copy or resume yet. */
  sessionHasId: boolean;
  sessionKind: Kind;
  /** Set only while the Session waits; "reply" lets the menu offer /compact. */
  sessionWaits?: Waits;
  preventDefaultContextMenuItems: true;
}
