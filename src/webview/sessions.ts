// Webview side of the sessions view: one card per session, updated in place every second.
// The extension sends every text already localized; this file only draws.
// Loaded as an ES module: module code is strict and has its own scope.
import type { CardData, ComponentView, Kind, SessionsMessage, WebviewMessage } from '../protocol';

declare function acquireVsCodeApi(): { postMessage(msg: WebviewMessage): void };

const vscode = acquireVsCodeApi();
const list = document.getElementById('list')!;
const empty = document.getElementById('empty')!;
const cards = new Map<string, HTMLElement>(); // session id -> card element
const kinds = new Map<string, Kind>(); // session id -> last kind drawn

// Selection made here on click, ahead of the extension: the card lights up in the same frame.
// It holds until a message shows that card active, or until PENDING_MS if the extension never does
// (the terminal was gone). Until then, the ticks that still carry the old selection do not undo it.
const PENDING_MS = 1500;
let pending: { id: string; until: number } | undefined;

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const PRESSED = 0.985;

type IconName = 'tool' | 'text' | 'agents' | 'model' | 'folder' | 'branch' | 'plus' | 'clock' | 'rose';

const ICON: Record<IconName, string> = {
  tool: '<path d="M2.5 4l3.5 4-3.5 4M8 12h5.5"/>',
  text: '<path d="M2.5 3.5h11v7.5h-6l-3 2.5V11h-2z"/>',
  agents:
    '<circle cx="5.5" cy="5.5" r="2"/><circle cx="11" cy="5.5" r="2"/><path d="M1.8 13c.5-2 2-3.2 3.7-3.2s3.2 1.2 3.7 3.2M9.6 10c.4-.2.9-.3 1.4-.3 1.6 0 3 1.1 3.4 3.3"/>',
  model: '<path d="M8 1.8l1.5 4.7 4.7 1.5-4.7 1.5L8 14.2l-1.5-4.7L1.8 8l4.7-1.5z"/>',
  folder: '<path d="M1.5 4.5a1 1 0 0 1 1-1h3.3l1.5 1.5h6.2a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z"/>',
  branch:
    '<circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="5" r="1.5"/><path d="M4.5 5v6M11.5 6.5c0 2.6-2.2 3.4-6 4.6"/>',
  plus: '<path d="M8 3v10M3 8h10"/>',
  clock: '<circle cx="8" cy="8" r="6"/><path d="M8 4.8V8l2.3 1.4"/>',
  // The same rose as media/rose.svg (activity bar), on a 24 box: keep the two in step.
  rose:
    '<path d="M5.5 4.2C5.2 9.2 7.6 12.5 12 12.5s6.8-3.3 6.5-8.3c-2-.7-4-.5-5.7.4-1.8-1-4.6-1.1-7.3-.4z"/><path d="M9.4 7.6c0 1.7 1.1 2.6 2.6 2.6s2.5-.9 2.5-2.2c0-.8-.6-1.2-1.2-1"/><path d="M12 12.5V21"/><path d="M12 16c1.2-1.2 3-1.6 5-1.3-.5 1.6-2.4 2.4-5 2.1z" fill="currentColor"/><path d="M12 19.2c-1.1-1.5-2.9-2.1-5-1.9.5 1.8 2.5 2.5 5 1.9z" fill="currentColor"/>',
};

function svg(name: IconName, cls?: string, box?: number): string {
  return `<svg class="ico ${cls || ''}" viewBox="0 0 ${box || 16} ${box || 16}" aria-hidden="true">${ICON[name]}</svg>`;
}

const TEMPLATE = `
  <div class="head">
    <span class="dot" aria-hidden="true"></span>
    <img class="service" alt="" hidden>
    <span class="name"></span>
    <span class="agents" hidden>${svg('agents')}<span class="agents-n"></span></span>
  </div>
  <div class="state"><span class="state-label"></span><span class="duration"></span></div>
  <p class="recap" hidden></p>
  <p class="prompt" hidden><span class="v"></span></p>
  <div class="activity" hidden>
    <span class="act-ico act-tool">${svg('tool')}</span>
    <span class="act-ico act-text">${svg('text')}</span>
    <span class="act-body"><span class="act-title"></span><span class="act-detail"></span></span>
  </div>
  <div class="ctx" role="img">
    <div class="bar"><div class="fill"></div></div>
    <span class="ctx-label" aria-hidden="true"></span>
  </div>
  <div class="meta">
    <span class="chip model">${svg('model')}<span class="v"></span></span>
    <span class="chip folder">${svg('folder')}<span class="v"></span></span>
    <span class="chip branch">${svg('branch')}<span class="v"></span></span>
    <span class="chip age">${svg('clock')}<span class="v"></span></span>
  </div>`;

// Every selector here matches an element of TEMPLATE or of the empty state.
function q<E extends HTMLElement = HTMLElement>(el: ParentNode, sel: string): E {
  return el.querySelector<E>(sel)!;
}

function setText(el: HTMLElement, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

function setAttr(el: HTMLElement, name: string, value: string): void {
  if (el.getAttribute(name) !== value) el.setAttribute(name, value);
}

function show(el: HTMLElement, on: boolean): void {
  if (el.hidden === on) el.hidden = !on;
}

// A Required component: always shown. An Unavailable one is dimmed, with "—" and the reason in its tooltip;
// screen readers read its aria text ("not available" and the reason), not the "—".
function component(el: HTMLElement, f: ComponentView): void {
  el.classList.toggle('na', f.unavailable);
  setText(q(el, '.v'), f.text);
  setAttr(el, 'title', f.title);
  setAttr(el, 'aria-label', f.aria);
}

function build(id: string): HTMLElement {
  const el = document.createElement('article');
  el.className = 'card';
  el.tabIndex = 0;
  el.setAttribute('role', 'button');
  el.innerHTML = TEMPLATE;
  el.addEventListener('click', () => activate(id, false));
  // Right-click opens the native VS Code menu: VS Code reads data-vscode-context, set in update().
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (!e.repeat) activate(id, true);
    }
  });
  // The pulse and the entrance run once: drop their class so that they can run again.
  el.addEventListener('animationend', (e) => {
    if (e.animationName === 'pulse-light') el.classList.remove('pulse');
    if (e.animationName === 'enter') el.classList.remove('enter');
  });
  return el;
}

// A click or Enter on a card: answer at once, then ask the extension to show the terminal.
function activate(id: string, fromKeyboard: boolean): void {
  const el = cards.get(id);
  if (!el) return;
  spring(el, fromKeyboard);
  // A dead session has nowhere to go: the card answers the touch, but takes no light.
  if (kinds.get(id) !== 'dead') {
    if (el.classList.contains('active')) pulse(el);
    else select(id);
  }
  vscode.postMessage({ type: 'focus', id });
}

function select(id: string): void {
  pending = { id, until: Date.now() + PENDING_MS };
  for (const [cid, el] of cards) el.classList.toggle('active', cid === id);
}

// The card is already selected: the light swells once to say "here it is".
function pulse(el: HTMLElement): void {
  el.classList.remove('pulse');
  void el.offsetWidth; // restart the animation when it is still running
  el.classList.add('pulse');
}

// Release: the card comes back from the press a touch past its size, then settles.
// The mouse press itself is CSS (.card:active); a key has no press state, so it plays both halves.
function spring(el: HTMLElement, fromKeyboard: boolean): void {
  if (reducedMotion.matches) return;
  const from = fromKeyboard ? 1 : parseFloat(getComputedStyle(el).scale) || PRESSED;
  const frames: Keyframe[] = fromKeyboard
    ? [{ scale: 1 }, { scale: PRESSED, offset: 0.3, easing: 'ease-in' }, { scale: 1.004, offset: 0.65 }, { scale: 1 }]
    : [{ scale: from }, { scale: 1.004, offset: 0.45 }, { scale: 1 }];
  el.animate(frames, { duration: fromKeyboard ? 420 : 380, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
}

const KINDS: Kind[] = ['permission', 'waiting', 'working', 'dead'];

// Toggled one by one, not rewritten: the transient classes (enter, pulse) must survive a redraw.
// The logo of each service, as webview URIs: the extension sends them with every list.
let serviceIcons: SessionsMessage['serviceIcons'] | undefined;

function update(el: HTMLElement, it: CardData, active: boolean): void {
  for (const k of KINDS) el.classList.toggle(k, k === it.kind);
  el.classList.toggle('active', active);
  setAttr(el, 'title', it.title);
  setAttr(q(el, '.state'), 'title', it.stateTitle);
  // An unavailable Topic is announced with its reason: the name then shows the folder, not the Topic.
  const topicAria = it.topic.unavailable ? ` ${it.topic.aria}.` : '';
  setAttr(el, 'aria-label', `${it.name}.${topicAria} ${it.serviceLabel}. ${it.stateLabel} ${it.duration}`);
  setAttr(el, 'data-vscode-context', it.menu);

  // The logo says the service; its name is in the tooltip and in the label for screen readers.
  const service = q<HTMLImageElement>(el, '.service');
  const icon = serviceIcons ? serviceIcons[it.service] : '';
  show(service, !!icon);
  if (icon && service.getAttribute('src') !== icon) service.src = icon;
  setAttr(service, 'title', it.serviceLabel);

  setText(q(el, '.name'), it.name);
  setAttr(q(el, '.name'), 'title', it.topic.title);
  setText(q(el, '.state-label'), it.stateLabel);
  setText(q(el, '.duration'), it.duration);

  // Conditional component: no number when the Service says only that subagents run.
  const agents = q(el, '.agents');
  show(agents, !!it.agents);
  setText(q(el, '.agents-n'), it.agents ? it.agents.count : '');
  setAttr(agents, 'title', it.agents ? it.agents.title : '');

  // The last request and the Activity are absent only when a Fresh Recap takes their place.
  const prompt = q(el, '.prompt');
  show(prompt, !!it.prompt);
  if (it.prompt) component(prompt, it.prompt);

  const recap = q(el, '.recap');
  show(recap, !!it.recap);
  setText(recap, it.recap ? it.recap.text : '');
  setAttr(recap, 'title', it.recap ? it.recap.title : '');

  const act = q(el, '.activity');
  const a = it.activity;
  show(act, !!a);
  if (a) {
    setAttr(act, 'class', `activity ${a.type}${a.unavailable ? ' na' : ''}`);
    setAttr(act, 'title', a.title);
    setAttr(act, 'aria-label', a.aria);
    setText(q(act, '.act-title'), a.head);
    setText(q(act, '.act-detail'), a.text);
  }

  // Unavailable context use: an empty, dimmed bar with "—".
  const ctx = q(el, '.ctx');
  const c = it.context;
  setAttr(ctx, 'class', `ctx ${c.level}${c.unavailable ? ' na' : ''}`);
  setAttr(ctx, 'title', c.title);
  setAttr(ctx, 'aria-label', c.aria);
  q(ctx, '.fill').style.setProperty('width', c.unavailable ? '0%' : `${Math.max(c.pct, 1.5)}%`);
  setText(q(ctx, '.ctx-label'), c.text);

  component(q(el, '.model'), it.model);
  component(q(el, '.folder'), it.folder);
  component(q(el, '.branch'), it.branch);
  component(q(el, '.age'), it.age);
}

function render(msg: SessionsMessage): void {
  const items = msg.items || [];
  serviceIcons = msg.serviceIcons;
  if (pending && (Date.now() > pending.until || items.some((it) => it.id === pending!.id && it.active))) {
    pending = undefined;
  }
  const seen = new Set<string>();
  for (const it of items) {
    const isNew = !cards.has(it.id);
    if (isNew) cards.set(it.id, build(it.id));
    const el = cards.get(it.id)!;
    update(el, it, pending ? it.id === pending.id : it.active);
    kinds.set(it.id, it.kind);
    if (isNew) el.classList.add('enter');
    seen.add(it.id);
  }
  for (const [id, el] of cards) {
    if (!seen.has(id)) {
      el.remove();
      cards.delete(id);
      kinds.delete(id);
    }
  }
  // Move cards only when the order changed: moving a node drops its focus and hover.
  const order = items.map((it) => cards.get(it.id)!);
  const same = order.length === list.children.length && order.every((el, i) => list.children[i] === el);
  if (!same) for (const el of order) list.appendChild(el);

  show(empty, items.length === 0);
  if (!items.length && !empty.firstChild) {
    empty.innerHTML = `${svg('rose', 'rose', 24)}<p></p><button type="button" class="new">${svg('plus')}<span></span></button>`;
    q(empty, '.new').addEventListener('click', () => vscode.postMessage({ type: 'new' }));
  }
  if (!items.length) {
    setText(q(empty, 'p'), msg.empty || '');
    setText(q(empty, '.new span'), msg.newLabel || '');
  }
}

window.addEventListener('message', (e: MessageEvent<SessionsMessage | undefined>) => {
  if (e.data && e.data.type === 'sessions') render(e.data);
});
vscode.postMessage({ type: 'ready' });
