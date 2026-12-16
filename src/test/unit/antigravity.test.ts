// Antigravity CLI readers. The daemon files, the log lines and the API are undocumented agy output
// (docs/adr/0002), so besides the happy path these tests pin down what must never break: missing
// folders, partial files and lines, a failed API call.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import {
  AgySessions,
  agySnapshot,
  dropResumed,
  type AgySession,
  SUMMARIES_EVERY_MS,
  getContextUse,
  getConversation,
  getRunningSubagents,
  getSteps,
  lastConversationId,
  lastModel,
  logStartTime,
  parseContextUse,
  parseConversation,
  parseLogHead,
  parseRunningSubagents,
  parseSteps,
  readDaemons,
  rpc,
  stepOf,
  stepTitle,
  type AgyApi,
  type AgyContextUse,
  type AgyConversation,
  type AgyDaemon,
} from '../../antigravity';
import { buildCard, missing, valueOf, type SessionSnapshot } from '../../card';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'giardino-rosa-agy-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));

const A = '8ad7c5ff-a45a-442c-8927-8280ce4867ff';
const B = '0b1e7c2a-1111-4222-8333-944455556666';

let n = 0;
// An agy data folder (~/.gemini/antigravity-cli) with its daemon and log folders.
function agyDir(): string {
  const dir = path.join(root, `agy${n++}`);
  fs.mkdirSync(path.join(dir, 'daemon'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'log'), { recursive: true });
  return dir;
}

function daemon(dir: string, pid: number, port: number): void {
  const body = { pid, httpsPort: 0, httpPort: port, lsVersion: '1.5.32', csrfToken: 'secret', subclientType: 'cli' };
  fs.writeFileSync(path.join(dir, 'daemon', `cli_${port}.json`), JSON.stringify(body, null, 2));
}

// The first lines of a real agy log, for one process and one folder.
function logHead(pid: number, cwd: string): string {
  return [
    `I1216 14:01:30.720362      13 server.go:3675] Starting language server process with pid ${pid}`,
    `I1216 14:01:31.054458       1 server.go:361] Creating CLI server backend: product=antigravity workspaceDirs=[${cwd}] appDataDir=C:\\x languageServer=true`,
    `I1216 14:01:31.084478       1 manager.go:765] Initializing CLI store manager for workspace ${cwd}`,
    '',
  ].join('\n');
}

const modelLine = (label: string) =>
  `I1216 14:01:32.335788     307 model_config_manager.go:379] Propagating selected model override to backend: label="${label}"\n`;

const streaming = (id: string) => `I1216 14:07:36.205191       1 conversation_manager.go:1950] Streaming conversation ${id}\n`;

test('readDaemons: cli files only, broken and incomplete files skipped, missing folder gives nothing', () => {
  const dir = agyDir();
  daemon(dir, 44084, 61947);
  fs.writeFileSync(path.join(dir, 'daemon', 'cli_1.json'), '{"pid": 1, "httpPort"'); // partial write
  fs.writeFileSync(path.join(dir, 'daemon', 'cli_2.json'), JSON.stringify({ pid: 2, httpPort: 0, csrfToken: 'x' }));
  fs.writeFileSync(path.join(dir, 'daemon', 'hub_3.json'), JSON.stringify({ pid: 3, httpPort: 3, csrfToken: 'x' }));
  assert.deepEqual(readDaemons(path.join(dir, 'daemon')), [
    { pid: 44084, httpPort: 61947, csrfToken: 'secret', version: '1.5.32' },
  ]);
  assert.deepEqual(readDaemons(path.join(root, 'missing')), []);
});

test('logStartTime: local time from the log name, nothing for other names', () => {
  assert.equal(logStartTime('cli-20261216_140130.log'), new Date(2026, 11, 16, 14, 1, 30).getTime());
  assert.equal(logStartTime('cli.log'), undefined);
});

test('parseLogHead: pid and folder, a folder with spaces kept whole', () => {
  assert.deepEqual(parseLogHead(logHead(44084, 'C:\\Users\\me\\My Projects\\rosa')), {
    pid: 44084,
    cwd: 'C:\\Users\\me\\My Projects\\rosa',
  });
  const onlyDirs = 'Starting language server process with pid 7\nworkspaceDirs=[/home/me/x] appDataDir=/y\n';
  assert.deepEqual(parseLogHead(onlyDirs), { pid: 7, cwd: '/home/me/x' });
  assert.deepEqual(parseLogHead('nothing here'), { pid: undefined, cwd: undefined });
});

test('lastConversationId: the last conversation named, from any of its log lines', () => {
  const text =
    `Created conversation ${A} (backend=X)\n` +
    `GetConversationDetail: found conversation ${B} (active=true)\n` + // not a switch of the screen
    streaming(A) +
    `Print mode: conversation=${B}, sending message\n`;
  assert.equal(lastConversationId(text), B);
  assert.equal(lastConversationId(streaming(A)), A);
  assert.equal(lastConversationId('Full redraw completed (RerenderAll) for conversation  (epoch 0)'), undefined);
});

test('lastModel: the last label named, quotes unescaped; nothing when there is none', () => {
  assert.equal(lastModel(modelLine('Gemini 4 Hydrogen (High)') + modelLine('Gemini 4 Flash')), 'Gemini 4 Flash');
  assert.equal(lastModel(modelLine('A \\"quoted\\" one')), 'A "quoted" one');
  assert.equal(lastModel(modelLine('') + 'other line\n'), undefined);
});

test('parseConversation: title, summary, run state and time; junk gives undefined', () => {
  const c = parseConversation({
    id: A,
    annotations: { title: ' Auth refactor ' },
    state: { summary: 'Fix login', runState: 'RUN_STATE_RUNNING', updateTime: '2026-12-16T13:07:38.4809118Z' },
  });
  assert.deepEqual(c, {
    id: A,
    title: 'Auth refactor',
    summary: 'Fix login',
    running: true,
    updatedAt: Date.parse('2026-12-16T13:07:38.4809118Z'),
  });
  assert.equal(parseConversation({ id: A, state: { runState: 'RUN_STATE_CANCELLING' } })!.running, true);
  const idle = parseConversation({ id: A, annotations: {}, state: { runState: 'RUN_STATE_IDLE', updateTime: 'x' } })!;
  assert.equal(idle.running, false);
  assert.equal(idle.title, undefined);
  assert.equal(idle.updatedAt, undefined);
  assert.equal(parseConversation({}), undefined);
  assert.equal(parseConversation(null), undefined);
});

test('getConversation: sends the token and the id, reads the answer; errors give undefined', async () => {
  let seen: { path?: string; token?: string | string[]; body?: string } = {};
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      seen = { path: req.url, token: req.headers['x-antigravity-csrf-token'], body };
      if (JSON.parse(body).conversationId === 'bad') {
        res.statusCode = 404;
        res.end('{}');
        return;
      }
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ id: A, state: { summary: 'hola', runState: 'RUN_STATE_IDLE' } }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as { port: number }).port;
  try {
    const d: AgyDaemon = { pid: 1, httpPort: port, csrfToken: 'tok' };
    const c = await getConversation(d, A);
    assert.equal(c && c.summary, 'hola');
    assert.equal(seen.path, '/product.v1.ConversationService/GetConversation');
    assert.equal(seen.token, 'tok');
    assert.deepEqual(JSON.parse(seen.body!), { conversationId: A });
    assert.equal(await getConversation(d, 'bad'), undefined);
  } finally {
    server.close();
  }
  assert.equal(await getConversation({ pid: 1, httpPort: port, csrfToken: 'tok' }, A, 500), undefined); // closed
});

// AgySessions with a fake API: conversation id -> answer, and a clock the test moves. Every call that a test
// does not give answers undefined at once, as a failed call: no test reaches the network.
function sessions(dir: string, answers: Map<string, AgyConversation | undefined>, api: Partial<AgyApi> = {}) {
  let now = 1_000_000;
  const calls: string[] = [];
  const s = new AgySessions(
    dir,
    {
      conversation: async (_d, id) => {
        calls.push(id);
        return answers.get(id);
      },
      steps: async () => undefined,
      trajectory: async () => undefined,
      summaries: async () => undefined,
      ...api,
    },
    () => now
  );
  return { s, calls, tick: (ms: number) => (now += ms) };
}

test('AgySessions: each process gets the conversation of its own log, not the last one of the store', async () => {
  const dir = agyDir();
  daemon(dir, 100, 5001);
  daemon(dir, 200, 5002);
  fs.writeFileSync(path.join(dir, 'log', 'cli-20261216_090000.log'), logHead(100, 'C:\\one') + streaming(A));
  fs.writeFileSync(path.join(dir, 'log', 'cli-20261216_100000.log'), logHead(200, 'C:\\two') + streaming(B));
  fs.writeFileSync(path.join(dir, 'log', 'cli-20261215_080000.log'), logHead(999, 'C:\\old') + streaming(B)); // ended process
  const answers = new Map<string, AgyConversation>([
    [A, { id: A, summary: 'first', running: true }],
    [B, { id: B, title: 'Second', summary: 'second', running: false, updatedAt: 42 }],
  ]);
  const { s } = sessions(dir, answers);
  await s.refresh();
  const one = s.get(100)!;
  const two = s.get(200)!;
  assert.equal(s.list().length, 2);
  assert.deepEqual([one.conversationId, one.cwd, one.status, one.summary], [A, 'C:\\one', 'busy', 'first']);
  assert.deepEqual([two.conversationId, two.cwd, two.status, two.title], [B, 'C:\\two', 'idle', 'Second']);
  assert.equal(two.statusUpdatedAt, 42); // idle when first seen: idle since the last update of the conversation
  assert.equal(one.startedAt, new Date(2026, 11, 16, 9, 0, 0).getTime());
  assert.equal(one.version, '1.5.32');
});

test('AgySessions: a process with no conversation yet is idle since its start, and asks nothing', async () => {
  const dir = agyDir();
  daemon(dir, 100, 5001);
  fs.writeFileSync(path.join(dir, 'log', 'cli-20261216_090000.log'), logHead(100, 'C:\\one'));
  const { s, calls } = sessions(dir, new Map());
  await s.refresh();
  const a = s.get(100)!;
  assert.equal(a.conversationId, undefined);
  assert.equal(a.status, 'idle');
  assert.equal(a.statusUpdatedAt, new Date(2026, 11, 16, 9, 0, 0).getTime());
  assert.deepEqual(calls, []);
});

test('AgySessions: the model of each process comes from its log, and follows a change of model', async () => {
  const dir = agyDir();
  daemon(dir, 100, 5001);
  const log = path.join(dir, 'log', 'cli-20261216_090000.log');
  fs.writeFileSync(log, logHead(100, 'C:\\one') + modelLine('Gemini 4 Hydrogen (High)') + streaming(A));
  const { s } = sessions(dir, new Map([[A, { id: A, running: false }]]));
  await s.refresh();
  assert.equal(s.get(100)!.model, 'Gemini 4 Hydrogen (High)');
  fs.appendFileSync(log, modelLine('Gemini 4 Flash'));
  await s.refresh();
  assert.equal(s.get(100)!.model, 'Gemini 4 Flash');
  fs.appendFileSync(log, streaming(A)); // later lines with no model keep the last one
  await s.refresh();
  assert.equal(s.get(100)!.model, 'Gemini 4 Flash');
});

test('AgySessions: new log lines switch the conversation; a half-written line waits for its end', async () => {
  const dir = agyDir();
  daemon(dir, 100, 5001);
  const log = path.join(dir, 'log', 'cli-20261216_090000.log');
  fs.writeFileSync(log, logHead(100, 'C:\\one') + streaming(A));
  const answers = new Map<string, AgyConversation>([
    [A, { id: A, running: false }],
    [B, { id: B, running: false }],
  ]);
  const { s } = sessions(dir, answers);
  await s.refresh();
  assert.equal(s.get(100)!.conversationId, A);
  fs.appendFileSync(log, `I1216 14:09:00.000000       1 conversation_manager.go:1950] Streaming conversation ${B}`);
  await s.refresh();
  assert.equal(s.get(100)!.conversationId, A);
  fs.appendFileSync(log, '\n');
  await s.refresh();
  assert.equal(s.get(100)!.conversationId, B);
});

test('AgySessions: the state time moves only when the state changes; a failed call keeps the last state', async () => {
  const dir = agyDir();
  daemon(dir, 100, 5001);
  fs.writeFileSync(path.join(dir, 'log', 'cli-20261216_090000.log'), logHead(100, 'C:\\one') + streaming(A));
  const answers = new Map<string, AgyConversation | undefined>([[A, { id: A, summary: 'x', running: true }]]);
  const { s, tick } = sessions(dir, answers);
  await s.refresh();
  const since = s.get(100)!.statusUpdatedAt;
  tick(5000);
  await s.refresh();
  assert.equal(s.get(100)!.statusUpdatedAt, since); // still working
  answers.set(A, undefined); // the server did not answer
  tick(5000);
  await s.refresh();
  assert.deepEqual([s.get(100)!.status, s.get(100)!.summary, s.get(100)!.statusUpdatedAt], ['busy', 'x', since]);
  answers.set(A, { id: A, summary: 'x', running: false });
  tick(5000);
  await s.refresh();
  assert.deepEqual([s.get(100)!.status, s.get(100)!.statusUpdatedAt], ['idle', since + 15000]);
});

test('AgySessions: a gone process keeps its last values until retain() drops it; a missing folder gives nothing', async () => {
  const dir = agyDir();
  daemon(dir, 100, 5001);
  fs.writeFileSync(path.join(dir, 'log', 'cli-20261216_090000.log'), logHead(100, 'C:\\one') + streaming(A));
  const answers = new Map<string, AgyConversation | undefined>([[A, { id: A, title: 'T', summary: 'x', running: true }]]);
  const { s, calls, tick } = sessions(dir, answers, {
    steps: async () => [stepOf({ type: 'CORTEX_STEP_TYPE_RUN_COMMAND', metadata: { toolSummary: 'npm test' } })],
  });
  await s.refresh();
  assert.equal(s.get(100)!.gone, false);
  const since = s.get(100)!.statusUpdatedAt;
  fs.rmSync(path.join(dir, 'daemon', 'cli_5001.json'));
  tick(5000);
  const before = calls.length;
  await s.refresh();
  const gone = s.get(100)!;
  assert.equal(s.list().length, 1);
  assert.deepEqual(
    [gone.gone, gone.status, gone.statusUpdatedAt, gone.title, gone.summary, gone.step && gone.step.detail],
    [true, 'busy', since, 'T', 'x', 'npm test']
  );
  assert.equal(calls.length, before); // its server is not asked again
  s.retain([100]);
  assert.equal(s.list().length, 1);
  daemon(dir, 100, 5001); // the daemon file comes back: live again
  await s.refresh();
  assert.equal(s.get(100)!.gone, false);
  fs.rmSync(path.join(dir, 'daemon', 'cli_5001.json'));
  await s.refresh();
  s.retain([200]);
  assert.deepEqual(s.list(), []);

  const none = sessions(path.join(root, 'missing'), new Map()).s;
  await none.refresh();
  assert.deepEqual(none.list(), []);
});

test('AgySessions: retain() keeps live sessions, whatever the pids', async () => {
  const dir = agyDir();
  daemon(dir, 100, 5001);
  fs.writeFileSync(path.join(dir, 'log', 'cli-20261216_090000.log'), logHead(100, 'C:\\one'));
  const { s } = sessions(dir, new Map());
  await s.refresh();
  s.retain([]);
  assert.equal(s.list().length, 1);
});

// A fake local server of an agy process: path -> handler of the parsed body. It records every call.
async function fakeServer(routes: Record<string, (body: any) => { status?: number; text?: string; json?: unknown }>) {
  const seen: { path?: string; token?: string | string[]; protocol?: string | string[]; body: any }[] = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      const parsed = body ? JSON.parse(body) : undefined;
      seen.push({
        path: req.url,
        token: req.headers['x-antigravity-csrf-token'],
        protocol: req.headers['connect-protocol-version'],
        body: parsed,
      });
      const route = routes[req.url || ''];
      const out = route ? route(parsed) : { status: 404, text: '{}' };
      res.statusCode = out.status || 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(out.text !== undefined ? out.text : JSON.stringify(out.json));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as { port: number }).port;
  const d: AgyDaemon = { pid: 1, httpPort: port, csrfToken: 'tok' };
  return { d, seen, close: () => new Promise<void>((r) => server.close(() => r())) };
}

const LS = '/exa.language_server_pb.LanguageServerService';

test('rpc: sends path, token, protocol and body; 404, bad JSON and a closed port give undefined', async () => {
  const srv = await fakeServer({
    '/ok': (b) => ({ json: { echo: b } }),
    '/bad': () => ({ text: 'not json' }),
  });
  try {
    assert.deepEqual(await rpc(srv.d, '/ok', { a: 1 }), { echo: { a: 1 } });
    assert.deepEqual(srv.seen[0], { path: '/ok', token: 'tok', protocol: '1', body: { a: 1 } });
    assert.equal(await rpc(srv.d, '/missing', {}), undefined);
    assert.equal(await rpc(srv.d, '/bad', {}), undefined);
  } finally {
    await srv.close();
  }
  assert.equal(await rpc(srv.d, '/ok', {}, 500), undefined); // closed
});

test('getSteps, getContextUse, getRunningSubagents: paths and bodies of the calls', async () => {
  const srv = await fakeServer({
    [`${LS}/GetCascadeTrajectorySteps`]: () => ({ json: { steps: [{ type: 'CORTEX_STEP_TYPE_VIEW_FILE', viewFile: { absolutePathUri: 'file:///c%3A/x/a.ts' } }] } }),
    [`${LS}/GetCascadeTrajectory`]: () => ({
      json: { trajectory: { generatorMetadata: [{ chatModel: { chatStartMetadata: { contextWindowMetadata: { estimatedTokensUsed: '1200', maxContextTokens: 10000 } } } }] } },
    }),
    [`${LS}/GetAllCascadeTrajectories`]: () => ({ json: { trajectorySummaries: { [A]: { hasRunningSubagents: true, stepCount: '3' } } } }),
  });
  try {
    const steps = await getSteps(srv.d, A, 4);
    assert.equal(steps!.length, 1);
    assert.deepEqual([steps![0]!.title, steps![0]!.detail], ['view file', 'a.ts']);
    assert.deepEqual(srv.seen[0].body, { cascadeId: A, stepOffset: 4 });
    assert.deepEqual(await getContextUse(srv.d, A), { tokens: 1200, window: 10000 });
    assert.deepEqual(srv.seen[1].body, { cascadeId: A });
    assert.deepEqual([...(await getRunningSubagents(srv.d))!], [[A, true]]);
    assert.deepEqual(srv.seen[2].body, { excludeSubtrajectories: true });
    assert.equal(srv.seen.every((x) => x.token === 'tok'), true);
  } finally {
    await srv.close();
  }
});

test('stepOf: tool step with its summary, fallbacks, reply text, user input, waiting; unknown shapes give undefined', () => {
  assert.equal(stepTitle('CORTEX_STEP_TYPE_RUN_COMMAND'), 'run command');
  const tool = stepOf({
    type: 'CORTEX_STEP_TYPE_RUN_COMMAND',
    status: 'CORTEX_STEP_STATUS_RUNNING',
    metadata: { toolSummary: 'Run the tests', toolAction: 'run' },
    runCommand: { commandLine: 'npm test' },
  })!;
  assert.deepEqual(tool, {
    type: 'CORTEX_STEP_TYPE_RUN_COMMAND',
    status: 'CORTEX_STEP_STATUS_RUNNING',
    title: 'run command',
    detail: 'Run the tests',
    userInput: false,
    text: undefined,
    permission: false,
  });
  assert.equal(stepOf({ type: 'CORTEX_STEP_TYPE_RUN_COMMAND', runCommand: { commandLine: 'npm test' } })!.detail, 'npm test');
  assert.equal(stepOf({ type: 'CORTEX_STEP_TYPE_RUN_COMMAND', runCommand: { proposedCommandLine: 'ls' } })!.detail, 'ls');
  assert.equal(stepOf({ type: 'CORTEX_STEP_TYPE_VIEW_FILE', viewFile: { absolutePathUri: 'file:///home/me/b.md' } })!.detail, 'b.md');
  assert.equal(stepOf({ type: 'CORTEX_STEP_TYPE_GREP_SEARCH' })!.detail, '');
  const reply = stepOf({ type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', plannerResponse: { response: 'raw', modifiedResponse: ' Done. ', thinking: 'hm' } })!;
  assert.equal(reply.text, 'Done.');
  assert.equal(stepOf({ type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', plannerResponse: { response: 'raw' } })!.text, 'raw');
  assert.equal(stepOf({ type: 'CORTEX_STEP_TYPE_USER_INPUT', userInput: { query: 'hi' } })!.userInput, true);
  // A wait is a permission only with WAITING and a requested interaction that is not a question.
  const waiting = (requestedInteraction: unknown) =>
    stepOf({ type: 'CORTEX_STEP_TYPE_GENERIC', status: 'CORTEX_STEP_STATUS_WAITING', requestedInteraction })!.permission;
  assert.equal(waiting({ permission: {} }), true);
  assert.equal(waiting({ runCommand: {} }), true);
  assert.equal(waiting({ askQuestion: {} }), false);
  assert.equal(waiting(undefined), false);
  assert.equal(stepOf({ type: 'CORTEX_STEP_TYPE_GENERIC', requestedInteraction: { permission: {} } })!.permission, false);
  for (const junk of [null, 'x', 3, [], {}, { type: 7 }, { type: 'CORTEX_STEP_TYPE_UNSPECIFIED' }]) assert.equal(stepOf(junk), undefined);
  assert.equal(stepOf({ type: 'CORTEX_STEP_TYPE_X', metadata: 'bad', runCommand: [1], viewFile: null })!.detail, '');
});

test('parseSteps: one entry per step, {} is none, junk is undefined', () => {
  const steps = parseSteps({ steps: [{ type: 'CORTEX_STEP_TYPE_USER_INPUT' }, 'junk'] })!;
  assert.equal(steps.length, 2);
  assert.equal(steps[1], undefined);
  assert.deepEqual(parseSteps({}), []);
  assert.equal(parseSteps({ steps: 'x' }), undefined);
  assert.equal(parseSteps(null), undefined);
});

test('parseContextUse: the last metadata with both numbers; none gives undefined', () => {
  const meta = (tokens: unknown, window: unknown) => ({
    chatModel: { chatStartMetadata: { contextWindowMetadata: { estimatedTokensUsed: tokens, maxContextTokens: window } } },
  });
  assert.deepEqual(parseContextUse({ trajectory: { generatorMetadata: [meta(10, 100), meta('20', '100'), meta(30, 0), {}] } }), {
    tokens: 20,
    window: 100,
  });
  assert.equal(parseContextUse({ trajectory: { generatorMetadata: [{}, meta(undefined, 100)] } }), undefined);
  assert.equal(parseContextUse({ trajectory: {} }), undefined);
  assert.equal(parseContextUse(null), undefined);
});

test('parseRunningSubagents: the flag of each conversation; {} is none, junk is undefined', () => {
  const m = parseRunningSubagents({ trajectorySummaries: { [A]: { hasRunningSubagents: true }, [B]: { stepCount: 2 }, x: 'junk' } })!;
  assert.deepEqual([...m], [[A, true], [B, false]]);
  assert.equal(parseRunningSubagents({})!.size, 0);
  assert.equal(parseRunningSubagents({ trajectorySummaries: [] }), undefined);
  assert.equal(parseRunningSubagents('x'), undefined);
});

// One fake conversation for the session tests: a list of raw steps that the test grows, served from the offset asked.
function stepsApi(raw: () => unknown[] | undefined) {
  const offsets: { id: string; offset: number }[] = [];
  const steps: AgyApi['steps'] = async (_d, id, offset) => {
    offsets.push({ id, offset });
    const all = raw();
    return all && parseSteps({ steps: all.slice(offset) });
  };
  return { steps, offsets };
}

const runStep = (cmd: string, status = 'CORTEX_STEP_STATUS_RUNNING') => ({
  type: 'CORTEX_STEP_TYPE_RUN_COMMAND',
  status,
  metadata: { toolSummary: cmd },
});
const replyStep = (text: string) => ({ type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', plannerResponse: { response: text } });
const userStep = (q: string) => ({ type: 'CORTEX_STEP_TYPE_USER_INPUT', userInput: { query: q } });

test('AgySessions: steps give the step, the reply and the count; each refresh asks from the newest step seen', async () => {
  const dir = agyDir();
  daemon(dir, 100, 5001);
  fs.writeFileSync(path.join(dir, 'log', 'cli-20261216_090000.log'), logHead(100, 'C:\\one') + streaming(A));
  const raw: unknown[] = [userStep('fix it'), replyStep('Looking.'), runStep('npm test')];
  const fake = stepsApi(() => raw);
  const { s } = sessions(dir, new Map([[A, { id: A, running: true }]]), { steps: fake.steps });
  await s.refresh();
  let a = s.get(100)!;
  assert.deepEqual([a.stepsRead, a.stepCount, a.reply], [true, 3, 'Looking.']);
  assert.deepEqual(a.step, { type: 'tool', title: 'run command', detail: 'npm test' });
  assert.equal(a.permission, undefined);
  raw[2] = runStep('npm test', 'CORTEX_STEP_STATUS_DONE');
  raw.push(replyStep('All tests pass.'), userStep('thanks'));
  await s.refresh();
  a = s.get(100)!;
  assert.deepEqual([a.stepCount, a.reply], [5, 'All tests pass.']);
  assert.deepEqual(a.step, { type: 'text', title: 'planner response', detail: 'All tests pass.' }); // user input skipped
  raw.push({ ...runStep('rm -rf x', 'CORTEX_STEP_STATUS_WAITING'), requestedInteraction: { runCommand: {} } });
  await s.refresh();
  assert.deepEqual(s.get(100)!.permission, { title: 'run command', detail: 'rm -rf x' });
  assert.deepEqual(
    fake.offsets.map((o) => o.offset),
    [0, 2, 4]
  );
});

test('AgySessions: a conversation switch starts the steps from 0 and drops the old values', async () => {
  const dir = agyDir();
  daemon(dir, 100, 5001);
  const log = path.join(dir, 'log', 'cli-20261216_090000.log');
  fs.writeFileSync(log, logHead(100, 'C:\\one') + streaming(A));
  const byId: Record<string, unknown[]> = { [A]: [replyStep('one'), runStep('a')], [B]: [] };
  const offsets: { id: string; offset: number }[] = [];
  const { s } = sessions(dir, new Map(), {
    steps: async (_d, id, offset) => {
      offsets.push({ id, offset });
      return parseSteps({ steps: byId[id].slice(offset) });
    },
    trajectory: async () => ({ tokens: 1, window: 10 }),
  });
  await s.refresh();
  await s.refresh();
  assert.equal(s.get(100)!.stepCount, 2);
  fs.appendFileSync(log, streaming(B));
  await s.refresh();
  const b = s.get(100)!;
  assert.deepEqual(offsets, [
    { id: A, offset: 0 },
    { id: A, offset: 1 },
    { id: B, offset: 0 },
  ]);
  assert.deepEqual([b.stepsRead, b.stepCount, b.step, b.reply, b.context], [true, 0, undefined, undefined, undefined]);
});

test('AgySessions: a failed steps call keeps the values; never read gives stepsRead false', async () => {
  const dir = agyDir();
  daemon(dir, 100, 5001);
  fs.writeFileSync(path.join(dir, 'log', 'cli-20261216_090000.log'), logHead(100, 'C:\\one') + streaming(A));
  let raw: unknown[] | undefined;
  const fake = stepsApi(() => raw);
  const { s } = sessions(dir, new Map(), { steps: fake.steps });
  await s.refresh();
  assert.deepEqual([s.get(100)!.stepsRead, s.get(100)!.stepCount, s.get(100)!.step], [false, undefined, undefined]);
  raw = [replyStep('hi'), runStep('ls')];
  await s.refresh();
  raw = undefined; // the server did not answer
  await s.refresh();
  const a = s.get(100)!;
  assert.deepEqual([a.stepsRead, a.stepCount, a.reply, a.step && a.step.detail], [true, 2, 'hi', 'ls']);
  assert.deepEqual(fake.offsets.map((o) => o.offset), [0, 0, 1]);
});

test('AgySessions: the trajectory is asked only when the step count changed; a failed call keeps the value', async () => {
  const dir = agyDir();
  daemon(dir, 100, 5001);
  fs.writeFileSync(path.join(dir, 'log', 'cli-20261216_090000.log'), logHead(100, 'C:\\one') + streaming(A));
  const raw: unknown[] = [];
  const fake = stepsApi(() => raw);
  let context: AgyContextUse | undefined = { tokens: 500, window: 1000 };
  let asked = 0;
  const { s } = sessions(dir, new Map(), {
    steps: fake.steps,
    trajectory: async () => {
      asked++;
      return context;
    },
  });
  await s.refresh();
  assert.equal(asked, 0); // no steps yet
  assert.equal(s.get(100)!.context, undefined);
  raw.push(replyStep('a'));
  await s.refresh();
  assert.equal(asked, 1);
  assert.deepEqual(s.get(100)!.context, { tokens: 500, window: 1000 });
  await s.refresh();
  await s.refresh();
  assert.equal(asked, 1); // no new step: not asked again
  raw.push(runStep('b'));
  context = undefined; // failed call or no metadata
  await s.refresh();
  assert.equal(asked, 2);
  assert.deepEqual(s.get(100)!.context, { tokens: 500, window: 1000 });
  raw.push(runStep('c'));
  context = { tokens: 700, window: 1000 };
  await s.refresh();
  assert.deepEqual(s.get(100)!.context, { tokens: 700, window: 1000 });
});

test('AgySessions: subagents flag present, absent, failed call; asked at most every 5 s', async () => {
  const dir = agyDir();
  daemon(dir, 100, 5001);
  fs.writeFileSync(path.join(dir, 'log', 'cli-20261216_090000.log'), logHead(100, 'C:\\one') + streaming(A));
  let answer: Map<string, boolean> | undefined = new Map([[A, true]]);
  let asked = 0;
  const { s, tick } = sessions(dir, new Map(), {
    summaries: async () => {
      asked++;
      return answer;
    },
  });
  await s.refresh();
  assert.deepEqual([asked, s.get(100)!.subagents], [1, true]);
  answer = new Map([[A, false]]);
  tick(1000);
  await s.refresh();
  assert.deepEqual([asked, s.get(100)!.subagents], [1, true]); // throttled: last value kept
  tick(SUMMARIES_EVERY_MS);
  await s.refresh();
  assert.deepEqual([asked, s.get(100)!.subagents], [2, false]);
  answer = undefined; // failed call
  tick(SUMMARIES_EVERY_MS);
  await s.refresh();
  assert.deepEqual([asked, s.get(100)!.subagents], [3, false]);
  answer = new Map([[B, true]]); // this conversation is not in the map
  tick(SUMMARIES_EVERY_MS);
  await s.refresh();
  assert.deepEqual([asked, s.get(100)!.subagents], [4, false]);

  const fresh = sessions(dir, new Map(), { summaries: async () => undefined }).s;
  await fresh.refresh();
  assert.equal(fresh.get(100)!.subagents, undefined);
});

test('AgySessions: title present or missing, summary missing, through the fake local server', async () => {
  const answers: Record<string, unknown> = {
    [A]: { id: A, annotations: { title: 'Auth refactor' }, state: { summary: 'fix the login', runState: 'RUN_STATE_IDLE' } },
    [B]: { id: B, annotations: {}, state: { runState: 'RUN_STATE_RUNNING' } },
  };
  const srv = await fakeServer({
    '/product.v1.ConversationService/GetConversation': (b) => ({ json: answers[b.conversationId] }),
  });
  try {
    const dir = agyDir();
    // Two processes on the same fake server: daemon() names the file by port, so the first one is renamed.
    daemon(dir, 100, srv.d.httpPort);
    fs.renameSync(path.join(dir, 'daemon', `cli_${srv.d.httpPort}.json`), path.join(dir, 'daemon', 'cli_1.json'));
    daemon(dir, 200, srv.d.httpPort);
    fs.writeFileSync(path.join(dir, 'log', 'cli-20261216_090000.log'), logHead(100, 'C:\\one') + streaming(A));
    fs.writeFileSync(path.join(dir, 'log', 'cli-20261216_100000.log'), logHead(200, 'C:\\two') + streaming(B));
    const fail = async () => undefined;
    const s = new AgySessions(dir, { steps: fail, trajectory: fail, summaries: fail });
    await s.refresh();
    assert.deepEqual([s.get(100)!.title, s.get(100)!.summary], ['Auth refactor', 'fix the login']);
    assert.deepEqual([s.get(200)!.title, s.get(200)!.summary, s.get(200)!.status], [undefined, undefined, 'busy']);
  } finally {
    await srv.close();
  }
});

// agySnapshot: what the reader knows -> the Session snapshot that the Card builder reads.
function base(): SessionSnapshot {
  return {
    key: 'agy:7',
    service: 'antigravity',
    pid: 7,
    sessionId: A,
    cwd: 'C:\\one',
    alive: true,
    kind: 'waiting',
    waits: 'reply',
    since: 0,
    topic: missing('unreadable'),
    prompt: missing('unreadable'),
    step: missing('unreadable'),
    reply: missing('unreadable'),
    context: missing('unreadable'),
    model: missing('unreadable'),
    branch: missing('unreadable'),
    subagents: 0,
    active: false,
  };
}

function agyRead(over: Partial<AgySession> = {}): AgySession {
  return { pid: 7, cwd: 'C:\\one', status: 'idle', statusUpdatedAt: 0, gone: false, stepsRead: false, ...over };
}

test('agySnapshot: Topic from the title, last request from the summary, step, reply, context estimate, subagents', () => {
  const s = agySnapshot(
    base(),
    agyRead({
      conversationId: A,
      title: 'Login bug',
      summary: 'Fix the login in auth.ts',
      model: 'Gemini 4 Flash',
      stepsRead: true,
      step: { type: 'tool', title: 'run command', detail: 'npm test' },
      reply: 'First.\n\nShall I run the tests?',
      context: { tokens: 50000, window: 200000 },
      subagents: true,
    })
  );
  assert.deepEqual(s.topic, { value: 'Login bug' });
  assert.equal(valueOf(s.prompt)!.full, 'Fix the login in auth.ts');
  assert.deepEqual(s.step, { value: { type: 'tool', title: 'run command', detail: 'npm test' } });
  assert.equal(valueOf(s.reply)!.full, 'Shall I run the tests?');
  assert.deepEqual(s.context, { value: { pct: 25, exact: false, window: 200000 } });
  assert.deepEqual(s.model, { value: 'Gemini 4 Flash' });
  assert.equal(s.subagents, 'some');
  // A model reply in progress is the step, as Compact text.
  const text = agySnapshot(base(), agyRead({ conversationId: A, stepsRead: true, step: { type: 'text', title: 'planner response', detail: 'Looking at auth.ts' } }));
  assert.equal(valueOf(text.step)!.type, 'text');
  assert.equal(valueOf(text.step)!.full, 'Looking at auth.ts');
});

test('agySnapshot: reasons: no conversation yet, server not read yet, no reply yet', () => {
  const fresh = agySnapshot(base(), agyRead());
  assert.deepEqual([fresh.topic, fresh.prompt, fresh.reply, fresh.context], [
    missing('no-request'),
    missing('no-request'),
    missing('no-request'),
    missing('no-request'),
  ]);
  const unread = agySnapshot(base(), agyRead({ conversationId: A, summary: 'x' }));
  assert.deepEqual([unread.topic, unread.step, unread.context], [missing('pending'), missing('unreadable'), missing('unreadable')]);
  const read = agySnapshot(base(), agyRead({ conversationId: A, summary: 'x', stepsRead: true }));
  assert.deepEqual([read.reply, read.context, read.subagents], [missing('no-reply'), missing('no-reply'), 0]);
});

test('a gone agy process keeps its last values on its Card: Process down, no time in state', async () => {
  const dir = agyDir();
  daemon(dir, 100, 5001);
  fs.writeFileSync(path.join(dir, 'log', 'cli-20261216_090000.log'), logHead(100, 'C:\\one') + streaming(A));
  const api = {
    conversation: async () => ({ id: A, title: 'Login bug', summary: 'Fix login', running: false }),
    steps: async () => undefined,
    trajectory: async () => undefined,
    summaries: async () => undefined,
  };
  const s = new AgySessions(dir, api, () => 1_000_000);
  await s.refresh();
  fs.rmSync(path.join(dir, 'daemon', 'cli_5001.json'));
  api.conversation = async () => undefined as never;
  await s.refresh();
  const gone = s.get(100)!;
  assert.equal(gone.gone, true);
  const card = buildCard({ ...agySnapshot(base(), gone), alive: false, kind: 'dead', waits: undefined }, 2_000_000, (m) => m);
  assert.deepEqual([card.name, card.stateLabel, card.duration, card.prompt!.text], ['Login bug', 'Process down', '', 'Fix login']);
});

test('agySnapshot: a gone process shows no subagents', () => {
  const s = agySnapshot(base(), agyRead({ conversationId: A, subagents: true, gone: true }));
  assert.equal(s.subagents, 0);
});

// The shape of a step that waits for an approval, as seen live with agy 1.5.32 (fields only, made-up values).
const permissionStep = {
  type: 'CORTEX_STEP_TYPE_GENERIC',
  status: 'CORTEX_STEP_STATUS_WAITING',
  metadata: { source: 'CORTEX_STEP_SOURCE_MODEL', toolCall: { id: 'toolu_1', name: 'run_command' } },
  requestedInteraction: {
    permission: {
      resource: { action: 'command', target: 'mkdir x' },
      persistSuggestionType: 'PERSIST_SUGGESTION_TYPE_SUGGESTED',
      suggestedPersistPattern: 'mkdir x',
      actionDescription: 'Create a test folder',
      triggerSource: { type: 'TYPE_DEFAULT_FALLBACK' },
      shellName: 'pwsh',
    },
  },
  generic: { args: { CommandLine: 'mkdir x', WaitMsBeforeAsync: '1000', toolSummary: 'Create a test folder' } },
};

test('stepOf: the live shape of a wait for an approval gives the tool name and its summary', () => {
  assert.deepEqual(stepOf(permissionStep), {
    type: 'CORTEX_STEP_TYPE_GENERIC',
    status: 'CORTEX_STEP_STATUS_WAITING',
    title: 'run_command',
    detail: 'Create a test folder',
    userInput: false,
    text: undefined,
    permission: true,
  });
  const bare = { ...permissionStep, generic: { args: { CommandLine: 'mkdir x' } } };
  assert.equal(stepOf(bare)!.detail, 'mkdir x');
});

test('AgySessions: a wait for an approval is the permission state, though agy says RUN_STATE_RUNNING', async () => {
  const dir = agyDir();
  daemon(dir, 100, 5001);
  fs.writeFileSync(path.join(dir, 'log', 'cli-20261216_090000.log'), logHead(100, 'C:\\one') + streaming(A));
  const raw: unknown[] = [userStep('make a folder'), replyStep(''), permissionStep];
  const fake = stepsApi(() => raw);
  const { s, tick } = sessions(dir, new Map([[A, { id: A, running: true }]]), { steps: fake.steps });
  await s.refresh();
  let a = s.get(100)!;
  assert.equal(a.status, 'permission');
  assert.deepEqual(a.permission, { title: 'run_command', detail: 'Create a test folder' });
  const since = a.statusUpdatedAt;
  // Approved: the step runs, the state is working again, from now.
  raw[2] = { ...permissionStep, status: 'CORTEX_STEP_STATUS_RUNNING', requestedInteraction: undefined };
  tick(5000);
  await s.refresh();
  a = s.get(100)!;
  assert.deepEqual([a.status, a.permission, a.statusUpdatedAt], ['busy', undefined, since + 5000]);
});

test('agySnapshot: a permission wait shows the tool that asks as the Activity', () => {
  const s = agySnapshot(
    base(),
    agyRead({ conversationId: A, summary: 'x', stepsRead: true, status: 'permission', permission: { title: 'run_command', detail: 'Create a test folder' } })
  );
  assert.deepEqual(s.step, { value: { type: 'tool', title: 'run_command', detail: 'Create a test folder' } });
  const card = buildCard({ ...s, kind: 'permission', waits: 'permission' }, 0, (m) => m);
  assert.deepEqual([card.stateLabel, card.activity!.head, card.activity!.text], ['Needs permission', 'run_command', 'Create a test folder']);
});

test('AgySessions: a log head read before agy wrote it whole is read again until it names the pid and the folder', async () => {
  const dir = agyDir();
  daemon(dir, 12345, 5001);
  const log = path.join(dir, 'log', 'cli-20261216_090000.log');
  const full = logHead(12345, 'C:\\one');
  fs.writeFileSync(log, full.slice(0, full.indexOf('pid 12345') + 'pid 12'.length)); // half of the first line
  const { s } = sessions(dir, new Map());
  await s.refresh();
  assert.equal(s.get(12345)!.cwd, ''); // not bound to pid 12, not known yet
  fs.writeFileSync(log, full + streaming(A));
  await s.refresh();
  assert.deepEqual([s.get(12345)!.cwd, s.get(12345)!.conversationId], ['C:\\one', A]);
});

test('agySnapshot: a conversation that answered with no summary has no request yet; a failed call could not be read', () => {
  const asked = agySnapshot(base(), agyRead({ conversationId: A, conversationRead: true }));
  assert.deepEqual(asked.prompt, missing('no-request'));
  const failed = agySnapshot(base(), agyRead({ conversationId: A }));
  assert.deepEqual(failed.prompt, missing('unreadable'));
});

test('AgySessions: conversationRead follows GetConversation and survives a failed call', async () => {
  const dir = agyDir();
  daemon(dir, 100, 5001);
  fs.writeFileSync(path.join(dir, 'log', 'cli-20261216_090000.log'), logHead(100, 'C:\\one') + streaming(A));
  const answers = new Map<string, AgyConversation | undefined>([[A, { id: A, running: false }]]);
  const { s } = sessions(dir, answers);
  await s.refresh();
  assert.equal(s.get(100)!.conversationRead, true);
  answers.set(A, undefined);
  await s.refresh();
  assert.equal(s.get(100)!.conversationRead, true);
});

test('dropResumed: a gone process whose conversation runs again in a new process leaves the list', () => {
  const gone = agyRead({ pid: 1, conversationId: A, gone: true });
  const resumed = agyRead({ pid: 2, conversationId: A });
  const other = agyRead({ pid: 3, conversationId: B, gone: true });
  const none = agyRead({ pid: 4, gone: true });
  const r = dropResumed([gone, resumed, other, none]);
  assert.deepEqual(r.list.map((a) => a.pid), [2, 3, 4]);
  assert.deepEqual(r.moved, [[1, 2]]);
  assert.deepEqual(dropResumed([gone]).list.map((a) => a.pid), [1]); // nothing resumed it: it stays, Process down
});
