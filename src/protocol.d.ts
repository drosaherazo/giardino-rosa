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

/** One Card's data, with every text already localized and formatted. */
export interface CardData {
  id: string;
  service: Service;
  /** Name of the service: the tooltip of its logo and part of the card label. */
  serviceLabel: string;
  kind: Kind;
  name: string;
  title: string;
  stateLabel: string;
  duration: string;
  prompt: string;
  promptTitle: string;
  recap?: { text: string; title: string };
  activity?: Activity & { tip: string };
  context?: { pct: number; level: 'low' | 'mid' | 'high'; label: string; title: string };
  agents: number;
  agentsTitle: string;
  model: string;
  folder: string;
  folderTitle: string;
  branch: string;
  age: string;
  ageTitle: string;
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
