// The Card builder: fixed snapshots, a fixed "now" and a fake translate function. The tests check what the
// person sees (the Card data and the Copy context Markdown), for every Service alike (ADR 0003).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCard,
  buildContextMarkdown,
  have,
  missing,
  type SessionSnapshot,
  type Translate,
} from '../../card';

const NOW = 10_000_000;
const t: Translate = (msg, ...args) => msg.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)]));

function claude(over: Partial<SessionSnapshot> = {}): SessionSnapshot {
  return {
    key: 'abc',
    service: 'claude',
    pid: 42,
    sessionId: 'abcdef12-3456',
    cwd: '/home/me/rosa',
    version: '2.1.0',
    alive: true,
    kind: 'working',
    since: NOW - 65_000,
    startedAt: NOW - 3_600_000,
    topic: have('Auth refactor'),
    prompt: have({ text: 'fix login', full: 'Please fix the login' }),
    step: have({ type: 'tool', title: 'Bash', detail: 'npm test' }),
    reply: have({ text: 'done ✓', full: 'It is done.' }),
    recap: null,
    context: have({ pct: 42.4, exact: true, window: 200000 }),
    model: have('claude-opus-5-5'),
    branch: have('main'),
    subagents: 0,
    tellsPermission: true,
    resume: 'claude --resume abcdef12-3456',
    active: false,
    ...over,
  };
}

function agy(over: Partial<SessionSnapshot> = {}): SessionSnapshot {
  return claude({
    key: 'agy:7',
    service: 'antigravity',
    pid: 7,
    sessionId: 'conv-1',
    version: '1.5.32',
    topic: have('Login bug'),
    step: missing('service'),
    reply: missing('service'),
    context: missing('service'),
    model: have('Gemini 4 Flash'),
    tellsPermission: false,
    resume: 'agy --conversation conv-1',
    ...over,
  });
}

const REQUIRED_MD = ['Topic', 'State', 'Last request', 'Activity', 'Context used', 'Model', 'Folder', 'Branch', 'Running for', 'Service'];

test('every Required component is on the Card and in the Markdown, in the same order, for every Service', () => {
  for (const s of [claude(), agy(), agy({ topic: missing('unreadable'), branch: missing('not-repository') })]) {
    const card = buildCard(s, NOW, t);
    for (const key of ['topic', 'prompt', 'activity', 'context', 'model', 'folder', 'branch', 'age'] as const) {
      assert.ok(card[key], `${s.service}: ${key}`);
    }
    assert.ok(card.stateLabel && card.serviceLabel);
    const md = buildContextMarkdown(s, NOW, t);
    const labels = md
      .split('\n')
      .filter((l) => l.startsWith('- '))
      .map((l) => l.slice(2, l.indexOf(':')));
    assert.deepEqual(labels.slice(0, REQUIRED_MD.length), REQUIRED_MD, s.service);
  }
});

test('values: Claude Code Card shows each component as today', () => {
  const card = buildCard(claude(), NOW, t);
  assert.equal(card.name, 'Auth refactor');
  assert.equal(card.stateLabel, 'Working');
  assert.equal(card.duration, '1m');
  assert.equal(card.prompt!.text, 'fix login');
  assert.equal(card.prompt!.title, 'Last request:\nPlease fix the login');
  assert.deepEqual([card.activity!.type, card.activity!.head, card.activity!.text], ['tool', 'Bash', 'npm test']);
  assert.deepEqual([card.context.text, card.context.level, card.context.title], ['42% / 200k', 'low', 'Context used']);
  assert.equal(card.model.text, 'Opus 5.5');
  assert.deepEqual([card.folder.text, card.folder.title], ['rosa', '/home/me/rosa']);
  assert.equal(card.branch.text, 'main');
  assert.equal(card.age.text, '1h 00m');
  assert.equal(card.agents, undefined);
  for (const f of [card.topic, card.prompt!, card.activity!, card.context, card.model, card.folder, card.branch, card.age]) {
    assert.equal(f.unavailable, false);
  }
});

test('an unavailable component is "—" with the reason in the tooltip and "not available" for screen readers', () => {
  const card = buildCard(agy({ kind: 'waiting', waits: 'reply' }), NOW, t);
  assert.deepEqual(card.context, {
    text: '—',
    title: 'Context used: Antigravity does not give this',
    aria: 'Context used: not available. Antigravity does not give this',
    unavailable: true,
    pct: 0,
    level: 'low',
  });
  assert.equal(card.activity!.text, '—');
  assert.equal(card.activity!.title, 'Activity: Antigravity does not give this');
});

test('each reason gives its own tooltip and Markdown text', () => {
  const cases = [
    ['not-repository', 'Not a git repository'],
    ['unreadable', 'Could not be read'],
    ['service', 'Claude Code does not give this'],
  ] as const;
  for (const [reason, text] of cases) {
    const s = claude({ branch: missing(reason) });
    assert.equal(buildCard(s, NOW, t).branch.title, `Branch: ${text}`);
    assert.match(buildContextMarkdown(s, NOW, t), new RegExp(`- Branch: — \\(${text}\\)`));
  }
});

test('a new Session with no request yet: last request and Activity unavailable, context before the first reply too', () => {
  const s = claude({
    kind: 'waiting',
    waits: 'reply',
    topic: missing('no-request'),
    prompt: missing('no-request'),
    step: missing('no-request'),
    reply: missing('no-reply'),
    context: missing('no-reply'),
  });
  const card = buildCard(s, NOW, t);
  assert.equal(card.name, 'rosa'); // no Topic: the folder
  assert.deepEqual([card.prompt!.text, card.prompt!.title], ['—', 'Last request: No request yet']);
  assert.deepEqual([card.activity!.text, card.activity!.title], ['—', 'Activity: No request yet']);
  assert.deepEqual([card.context.text, card.context.title], ['—', 'Context used: No reply yet']);
  const md = buildContextMarkdown(s, NOW, t);
  assert.match(md, /- Last request: — \(No request yet\)/);
  assert.match(md, /- Context used: — \(No reply yet\)/);
});

test('Activity: working the step; waiting the end of the reply; permission the tool; Stalled as if not Stalled', () => {
  const waiting = buildCard(claude({ kind: 'waiting', waits: 'reply' }), NOW, t).activity!;
  assert.deepEqual([waiting.type, waiting.text, waiting.title], ['text', 'done ✓', 'It is done.']);
  const perm = buildCard(claude({ kind: 'permission', waits: 'permission' }), NOW, t).activity!;
  assert.deepEqual([perm.type, perm.head, perm.text], ['tool', 'Bash', 'npm test']);
  const stalled = buildCard(claude({ kind: 'stalled', waits: 'reply' }), NOW, t);
  assert.equal(stalled.activity!.text, 'done ✓');
  assert.equal(stalled.stateLabel, 'Stalled');
  assert.equal(buildCard(claude({ kind: 'stalled', waits: 'permission' }), NOW, t).stateLabel, 'Stalled · needs permission');
});

test('a Fresh Recap replaces the last request and the Activity while waiting; a stale Recap does not show', () => {
  const recap = { text: 'auth ✓ → tests', full: 'Auth is done. Next: tests.' };
  const card = buildCard(claude({ kind: 'waiting', waits: 'reply', recap }), NOW, t);
  assert.deepEqual(card.recap, { text: 'auth ✓ → tests', title: 'Auth is done. Next: tests.' });
  assert.equal(card.prompt, undefined);
  assert.equal(card.activity, undefined);
  const working = buildCard(claude({ kind: 'working', recap }), NOW, t);
  assert.equal(working.recap, undefined);
  assert.ok(working.prompt && working.activity);
  const stale = buildCard(claude({ kind: 'waiting', waits: 'reply', recap: null }), NOW, t);
  assert.equal(stale.recap, undefined);
  // The Markdown keeps every Required component, and the Recap as an extra.
  const md = buildContextMarkdown(claude({ kind: 'waiting', waits: 'reply', recap }), NOW, t);
  assert.match(md, /- Last request: Please fix the login/);
  assert.match(md, /### Recap\n\nAuth is done\. Next: tests\./);
});

test('a down Session keeps its last values; only the time in its state is empty', () => {
  const s = claude({ kind: 'dead', alive: false, waits: undefined });
  const card = buildCard(s, NOW, t);
  assert.equal(card.stateLabel, 'Process down');
  assert.equal(card.duration, '');
  assert.equal(card.prompt!.text, 'fix login');
  assert.equal(card.activity!.text, 'done ✓'); // its last reply
  assert.equal(card.context.text, '42% / 200k');
  assert.equal(card.model.text, 'Opus 5.5');
  const md = buildContextMarkdown(s, NOW, t);
  assert.match(md, /- State: Process down\n/);
  assert.match(md, /- Last request: Please fix the login/);
  assert.match(md, /- Activity: It is done\./);
  // With no reply, the last step.
  assert.equal(buildCard(claude({ kind: 'dead', alive: false, reply: missing('no-reply') }), NOW, t).activity!.text, 'npm test');
});

test('subagents: hidden at zero, a count, or the icon without a number', () => {
  assert.equal(buildCard(claude({ subagents: 0 }), NOW, t).agents, undefined);
  assert.deepEqual(buildCard(claude({ subagents: 3 }), NOW, t).agents, { count: '3', title: '3 agents' });
  const some = buildCard(agy({ subagents: 'some' }), NOW, t).agents!;
  assert.equal(some.count, '');
  assert.match(some.title, /Antigravity does not give how many/);
  assert.match(buildContextMarkdown(agy({ subagents: 'some' }), NOW, t), /- Subagents: Subagents are running; Antigravity/);
  assert.match(buildContextMarkdown(claude({ subagents: 2 }), NOW, t), /- Subagents: 2\n/);
  assert.doesNotMatch(buildContextMarkdown(claude(), NOW, t), /Subagents/);
});

test('context use: exact, estimate, level thresholds', () => {
  const at = (pct: number, exact = true) => buildCard(claude({ context: have({ pct, exact, window: 1000000 }) }), NOW, t).context;
  assert.deepEqual([at(49.6).level, at(50).level, at(79).level, at(80).level, at(130).pct], ['low', 'mid', 'mid', 'high', 100]);
  assert.equal(at(12, false).text, '~12% / 1M');
  assert.equal(at(12, false).title, 'Context used (estimate)');
  assert.equal(at(12).title, 'Context used');
  assert.match(buildContextMarkdown(claude({ context: have({ pct: 12, exact: false }) }), NOW, t), /- Context used: ~12%\n/);
});

test('a Service that does not tell permissions apart says so in the state tooltip while it waits', () => {
  assert.match(buildCard(agy({ kind: 'waiting', waits: 'reply' }), NOW, t).stateTitle, /does not tell a permission request/);
  assert.equal(buildCard(agy({ kind: 'working' }), NOW, t).stateTitle, 'Working');
  assert.equal(buildCard(claude({ kind: 'waiting', waits: 'reply' }), NOW, t).stateTitle, 'Waiting for you');
});

test('Markdown: extras after the Required components, the resume command and the history', () => {
  const md = buildContextMarkdown(claude(), NOW, t, { prompts: ['one', 'two\nlines'], reply: 'The reply.' });
  assert.equal(
    md,
    [
      '## Auth refactor',
      '',
      '- Topic: Auth refactor',
      '- State: Working (1m)',
      '- Last request: Please fix the login',
      '- Activity: Bash · npm test',
      '- Context used: 42% / 200k',
      '- Model: Opus 5.5',
      '- Folder: `/home/me/rosa`',
      '- Branch: `main`',
      '- Running for: 1h 00m',
      '- Service: Claude Code',
      '- Resume: `claude --resume abcdef12-3456`',
      '',
      '### Last requests',
      '',
      '1. one',
      '2. two',
      '   lines',
      '',
      '### Last reply',
      '',
      'The reply.',
      '',
    ].join('\n')
  );
});

test('the native menu context and the card tooltip', () => {
  const card = buildCard(agy({ sessionId: '', kind: 'waiting', waits: 'reply' }), NOW, t);
  assert.deepEqual(JSON.parse(card.menu), {
    webviewSection: 'card',
    cardId: 'agy:7',
    sessionService: 'antigravity',
    sessionHasId: false,
    sessionKind: 'waiting',
    sessionWaits: 'reply',
    preventDefaultContextMenuItems: true,
  });
  assert.match(card.title, /PID 7 · alive\nAntigravity 1\.5\.32/);
});
