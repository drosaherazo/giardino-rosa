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
  getConversation,
  lastConversationId,
  lastModel,
  logStartTime,
  parseConversation,
  parseLogHead,
  readDaemons,
  type AgyConversation,
  type AgyDaemon,
} from '../../antigravity';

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

// AgySessions with a fake API: conversation id -> answer, and a clock the test moves.
function sessions(dir: string, answers: Map<string, AgyConversation | undefined>) {
  let now = 1_000_000;
  const calls: string[] = [];
  const s = new AgySessions(
    dir,
    async (_d, id) => {
      calls.push(id);
      return answers.get(id);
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

test('AgySessions: a process whose daemon file is gone leaves the list; a missing folder gives nothing', async () => {
  const dir = agyDir();
  daemon(dir, 100, 5001);
  fs.writeFileSync(path.join(dir, 'log', 'cli-20261216_090000.log'), logHead(100, 'C:\\one'));
  const { s } = sessions(dir, new Map());
  await s.refresh();
  assert.equal(s.list().length, 1);
  fs.rmSync(path.join(dir, 'daemon', 'cli_5001.json'));
  await s.refresh();
  assert.equal(s.list().length, 0);

  const none = sessions(path.join(root, 'missing'), new Map()).s;
  await none.refresh();
  assert.deepEqual(none.list(), []);
});
