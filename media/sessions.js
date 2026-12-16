// Webview side of the sessions view: one card per session, updated in place every second.
// The extension sends every text already localized; this file only draws.
(function () {
  'use strict';

  const vscode = acquireVsCodeApi();
  const list = document.getElementById('list');
  const empty = document.getElementById('empty');
  const cards = new Map(); // session id -> card element

  const ICON = {
    tool: '<path d="M2.5 4l3.5 4-3.5 4M8 12h5.5"/>',
    text: '<path d="M2.5 3.5h11v7.5h-6l-3 2.5V11h-2z"/>',
    agents:
      '<circle cx="5.5" cy="5.5" r="2"/><circle cx="11" cy="5.5" r="2"/><path d="M1.8 13c.5-2 2-3.2 3.7-3.2s3.2 1.2 3.7 3.2M9.6 10c.4-.2.9-.3 1.4-.3 1.6 0 3 1.1 3.4 3.3"/>',
    model: '<path d="M8 1.8l1.5 4.7 4.7 1.5-4.7 1.5L8 14.2l-1.5-4.7L1.8 8l4.7-1.5z"/>',
    folder: '<path d="M1.5 4.5a1 1 0 0 1 1-1h3.3l1.5 1.5h6.2a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z"/>',
    branch:
      '<circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="5" r="1.5"/><path d="M4.5 5v6M11.5 6.5c0 2.6-2.2 3.4-6 4.6"/>',
    close: '<path d="M4 4l8 8M12 4l-8 8"/>',
    plus: '<path d="M8 3v10M3 8h10"/>',
    clock: '<circle cx="8" cy="8" r="6"/><path d="M8 4.8V8l2.3 1.4"/>',
    rose:
      '<path d="M6.5 5.5c0 4 2.4 6.5 5.5 6.5s5.5-2.5 5.5-6.5c-1.6.4-2.9 1.2-3.6 2.3C13.4 5.6 12.8 3.8 12 2.5c-.8 1.3-1.4 3.1-1.9 5.3-.7-1.1-2-1.9-3.6-2.3z"/><path d="M10.1 7.8c.3 1.6 1 2.5 1.9 2.5s1.6-.9 1.9-2.5"/><path d="M12 12v9.5"/><path d="M12 17c-1-1.9-2.8-2.9-5-2.7.6 2 2.5 3.1 5 2.7z"/><path d="M12 15c1-1.6 2.6-2.4 4.5-2.2-.5 1.8-2.2 2.7-4.5 2.2z"/>',
  };

  function svg(name, cls, box) {
    return `<svg class="ico ${cls || ''}" viewBox="0 0 ${box || 16} ${box || 16}" aria-hidden="true">${ICON[name]}</svg>`;
  }

  const TEMPLATE = `
    <div class="head">
      <span class="dot" aria-hidden="true"></span>
      <span class="name"></span>
      <span class="agents" hidden>${svg('agents')}<span class="agents-n"></span></span>
      <button type="button" class="close">${svg('close')}</button>
    </div>
    <div class="state"><span class="state-label"></span><span class="duration"></span></div>
    <p class="prompt" hidden></p>
    <div class="activity" hidden>
      <span class="act-ico act-tool">${svg('tool')}</span>
      <span class="act-ico act-text">${svg('text')}</span>
      <span class="act-body"><span class="act-title"></span><span class="act-detail"></span></span>
    </div>
    <div class="ctx" hidden>
      <div class="bar"><div class="fill"></div></div>
      <span class="ctx-label"></span>
    </div>
    <div class="meta">
      <span class="chip model" hidden>${svg('model')}<span class="v"></span></span>
      <span class="chip folder" hidden>${svg('folder')}<span class="v"></span></span>
      <span class="chip branch" hidden>${svg('branch')}<span class="v"></span></span>
      <span class="chip age" hidden>${svg('clock')}<span class="v"></span></span>
    </div>`;

  function q(el, sel) {
    return el.querySelector(sel);
  }

  function setText(el, text) {
    if (el.textContent !== text) el.textContent = text;
  }

  function setAttr(el, name, value) {
    if (el.getAttribute(name) !== value) el.setAttribute(name, value);
  }

  function show(el, on) {
    if (el.hidden === on) el.hidden = !on;
  }

  function chip(card, sel, value, title) {
    const el = q(card, sel);
    show(el, !!value);
    setText(q(el, '.v'), value || '');
    setAttr(el, 'title', title || '');
  }

  function build(id) {
    const el = document.createElement('article');
    el.className = 'card';
    el.tabIndex = 0;
    el.setAttribute('role', 'button');
    el.innerHTML = TEMPLATE;
    const focus = () => vscode.postMessage({ type: 'focus', id });
    el.addEventListener('click', focus);
    q(el, '.close').addEventListener('click', (e) => {
      e.stopPropagation(); // the card itself focuses the terminal
      vscode.postMessage({ type: 'close', id });
    });
    el.addEventListener('keydown', (e) => {
      if (e.target !== el) return; // keys on the close button act on the button only
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        focus();
      }
    });
    return el;
  }

  function update(el, it) {
    setAttr(el, 'class', `card ${it.kind}${it.active ? ' active' : ''}`);
    setAttr(el, 'title', it.title);
    setAttr(el, 'aria-label', `${it.name}. ${it.stateLabel} ${it.duration}`);

    setText(q(el, '.name'), it.name);
    setText(q(el, '.state-label'), it.stateLabel);
    setText(q(el, '.duration'), it.duration);

    const agents = q(el, '.agents');
    show(agents, it.agents > 0);
    setText(q(el, '.agents-n'), String(it.agents));
    setAttr(agents, 'title', it.agentsTitle);

    const close = q(el, '.close');
    setAttr(close, 'title', it.closeTitle);
    setAttr(close, 'aria-label', `${it.closeTitle}: ${it.name}`);

    const prompt = q(el, '.prompt');
    show(prompt, !!it.prompt);
    setText(prompt, it.prompt);
    setAttr(prompt, 'title', it.promptTitle);

    const act = q(el, '.activity');
    const a = it.activity;
    show(act, !!(a && (a.title || a.detail)));
    if (a) {
      setAttr(act, 'class', `activity ${a.type}`);
      setText(q(act, '.act-title'), a.title || '');
      setText(q(act, '.act-detail'), a.detail || '');
    }

    const ctx = q(el, '.ctx');
    const c = it.context;
    show(ctx, !!c);
    if (c) {
      setAttr(ctx, 'class', `ctx ${c.level}`);
      setAttr(ctx, 'title', c.title);
      q(ctx, '.fill').style.setProperty('width', `${Math.max(c.pct, 1.5)}%`);
      setText(q(ctx, '.ctx-label'), c.label);
    }

    chip(el, '.model', it.model);
    chip(el, '.folder', it.folder, it.folderTitle);
    chip(el, '.branch', it.branch);
    chip(el, '.age', it.age, it.ageTitle);
  }

  function render(msg) {
    const items = msg.items || [];
    const seen = new Set();
    for (const it of items) {
      let el = cards.get(it.id);
      const isNew = !el;
      if (isNew) {
        el = build(it.id);
        cards.set(it.id, el);
      }
      update(el, it);
      if (isNew) el.classList.add('enter'); // update() rewrites the class list; the next update drops it
      seen.add(it.id);
    }
    for (const [id, el] of cards) {
      if (!seen.has(id)) {
        el.remove();
        cards.delete(id);
      }
    }
    // Move cards only when the order changed: moving a node drops its focus and hover.
    const order = items.map((it) => cards.get(it.id));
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

  window.addEventListener('message', (e) => {
    if (e.data && e.data.type === 'sessions') render(e.data);
  });
  vscode.postMessage({ type: 'ready' });
})();
