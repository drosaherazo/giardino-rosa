// Transcript readers. The records are undocumented Claude Code output (docs/adr/0001), so besides the
// happy path these tests pin down what must never break: partial lines, missing records, sidechains.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { compact } from '../../compact';
import {
  TEXT_MAX,
  clip,
  cut,
  nativePath,
  promptRaw,
  readHistory,
  readTranscriptTail,
  replyText,
  toolDetail,
  toolLabel,
} from '../../transcript';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'giardino-rosa-test-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

let n = 0;
// A transcript file with one JSON record per line, as Claude Code writes them.
function transcript(records: (object | string)[]): string {
  const file = path.join(dir, `t${n++}.jsonl`);
  fs.writeFileSync(file, records.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n') + '\n');
  return file;
}

const user = (content: unknown, extra: object = {}) => ({
  type: 'user',
  gitBranch: 'main',
  message: { role: 'user', content },
  ...extra,
});
const assistant = (content: object[], extra: { id?: string; model?: string; usage?: object; isSidechain?: boolean } = {}) => ({
  type: 'assistant',
  gitBranch: 'main',
  isSidechain: extra.isSidechain,
  message: { id: extra.id || 'msg_1', model: extra.model || 'claude-opus-5-5', content, usage: extra.usage },
});
const text = (t: string) => ({ type: 'text', text: t });
const toolUse = (name: string, input: object) => ({ type: 'tool_use', name, input });
const toolResult = () => user([{ type: 'tool_result', content: 'ok' }]);
const recap = (content: string, extra: object = {}) => ({ type: 'system', subtype: 'away_summary', content, ...extra });
const title = (aiTitle: string) => ({ type: 'ai-title', aiTitle });
const lastPrompt = (p: string) => ({ type: 'last-prompt', lastPrompt: p });

// ---- small text helpers ----

test('clip and cut keep short text and mark long text with an ellipsis', () => {
  assert.equal(clip('  a \n b  '), 'a b');
  const long = 'x'.repeat(TEXT_MAX + 10);
  assert.equal(clip(long).length, TEXT_MAX);
  assert.ok(clip(long).endsWith('…'));
  assert.equal(cut('  hello  ', 10), 'hello');
  assert.equal(cut('abcdef', 4), 'abc…');
});

test('promptRaw: plain text, text blocks, and what is not a request', () => {
  assert.equal(promptRaw('  fix the bug  '), 'fix the bug');
  assert.equal(promptRaw([text('one'), { type: 'image' }, text('two')]), 'one two');
  assert.equal(promptRaw([{ type: 'tool_result' }, text('x')]), '', 'tool results are not requests');
  assert.equal(promptRaw('<command-name>/clear</command-name>'), '', 'slash commands and system tags are not requests');
  assert.equal(promptRaw(undefined), '');
  assert.equal(promptRaw('   '), '');
});

test('replyText: last paragraph, light markdown removed, identifiers kept', () => {
  const r = replyText('Done with **step one**.\n\n## Next\n- Run `npm test` on my_module?');
  assert.equal(r.full, 'Next Run npm test on my_module?');
  assert.equal(r.text, clip(compact(r.full)));
  assert.equal(replyText('').full, '');
});

test('toolLabel strips the MCP prefix', () => {
  assert.equal(toolLabel('Bash'), 'Bash');
  assert.equal(toolLabel('mcp__codegraph__codegraph_search'), 'codegraph_search');
  assert.equal(toolLabel(undefined), 'undefined');
});

test('toolDetail: the most telling field, file names without folders, clipped at 90', () => {
  assert.equal(toolDetail({ description: 'Run tests', command: 'npm test' }), 'Run tests');
  assert.equal(toolDetail({ file_path: '/a/b/c.ts' }), 'c.ts');
  assert.equal(toolDetail({ command: 'ls\n  -la' }), 'ls -la');
  assert.equal(toolDetail(undefined), '');
  const long = toolDetail({ prompt: 'p'.repeat(200) });
  assert.equal(long.length, 90);
  assert.ok(long.endsWith('…'));
});

// ---- readTranscriptTail ----

test('readTranscriptTail: a missing or empty file gives nothing and does not throw', () => {
  assert.deepEqual(readTranscriptTail(path.join(dir, 'missing.jsonl')), {});
  assert.deepEqual(readTranscriptTail(transcript([])), {});
});

test('readTranscriptTail: every field from a normal session', () => {
  const info = readTranscriptTail(
    transcript([
      title('Old topic'),
      user('First request'),
      assistant([text('First reply')], { id: 'm1' }),
      title('Fix the login bug'),
      user('Please fix the login bug in auth.ts'),
      assistant([text('Looking at it.'), toolUse('Read', { file_path: '/repo/src/auth.ts' })], {
        id: 'm2',
        usage: { input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000 },
      }),
    ])
  );
  assert.equal(info.tokens, 1110);
  assert.equal(info.model, 'claude-opus-5-5');
  assert.equal(info.topic, 'Fix the login bug', 'newest Topic wins');
  assert.equal(info.prompt?.full, 'Please fix the login bug in auth.ts');
  assert.deepEqual(info.activity, { type: 'tool', title: 'Read', detail: 'auth.ts' });
  assert.equal(info.reply?.full, 'Looking at it.');
  assert.equal(info.recap, null, 'no Recap after the last request');
});

test('readTranscriptTail: the folder is the newest cwd, not the one the session started in', () => {
  const info = readTranscriptTail(
    transcript([
      user('Go to the app', { cwd: '/work/FRONT' }),
      assistant([text('In the app now.')]),
      user('Check the endpoints', { cwd: '/work/FRONT/app' }),
      { ...assistant([text('Subagent')], { isSidechain: true }), cwd: '/elsewhere' },
    ])
  );
  assert.equal(info.cwd, nativePath('/work/FRONT/app'), 'sidechain records do not move the folder');
  assert.equal(readTranscriptTail(transcript([user('No folder here')])).cwd, undefined);
});

test('nativePath: Git Bash drive paths become Windows paths, only on Windows', () => {
  assert.equal(nativePath('/c/Users/me/FRONT/app', 'win32'), 'C:\\Users\\me\\FRONT\\app');
  assert.equal(nativePath('/d', 'win32'), 'D:\\');
  assert.equal(nativePath('C:\\Users\\me', 'win32'), 'C:\\Users\\me');
  assert.equal(nativePath('/work/app', 'win32'), '/work/app', 'not a drive letter');
  assert.equal(nativePath('/c/Users/me', 'linux'), '/c/Users/me');
});

test('readTranscriptTail: a Recap after the last request is the Fresh Recap', () => {
  const info = readTranscriptTail(
    transcript([
      user('Do the thing'),
      assistant([text('Done.')]),
      recap('We fixed the thing; next, open a PR. (disable recaps in /config)'),
    ])
  );
  assert.equal(info.recap?.full, 'We fixed the thing; next, open a PR.', 'the /config suffix goes');
});

test('readTranscriptTail: a request after the Recap makes it stale (null)', () => {
  const info = readTranscriptTail(transcript([recap('Old state.'), user('New request')]));
  assert.equal(info.recap, null);
  assert.equal(info.prompt?.full, 'New request');
});

test('readTranscriptTail: sidechain (subagent) records are ignored', () => {
  const info = readTranscriptTail(
    transcript([
      user('Main request'),
      assistant([text('Main reply')], { id: 'm1' }),
      user('Subagent prompt', { isSidechain: true }),
      assistant([text('Subagent reply')], { id: 'm2', isSidechain: true }),
      recap('Subagent recap', { isSidechain: true }),
    ])
  );
  assert.equal(info.prompt?.full, 'Main request');
  assert.equal(info.reply?.full, 'Main reply');
  assert.equal(info.recap, null);
});

test('readTranscriptTail: tool results and meta records are not requests', () => {
  const info = readTranscriptTail(
    transcript([user('Real request'), user('caveat', { isMeta: true }), toolResult()])
  );
  assert.equal(info.prompt?.full, 'Real request');
});

test('readTranscriptTail: the last-prompt record stands in for a request pushed out of the tail', () => {
  const info = readTranscriptTail(transcript([assistant([text('Working on it')]), lastPrompt('Refactor the parser')]));
  assert.equal(info.prompt?.full, 'Refactor the parser');
});

test('readTranscriptTail: broken and unknown lines do not break the reader', () => {
  const info = readTranscriptTail(
    transcript([
      user('Good request'),
      '{"type":"assistant","message":{"content":[{"type":"te', // cut in the middle
      '{"type":"some-future-record","whatever":true}',
      'not json at all',
      '{"type":"ai-title","aiTitle":', // broken title
    ])
  );
  assert.equal(info.prompt?.full, 'Good request');
  assert.equal(info.topic, undefined);
});

test('readTranscriptTail: only the last 512 KB are read, starting mid-line', () => {
  const big = 'y'.repeat(600 * 1024);
  const info = readTranscriptTail(
    transcript([title('Too old to see'), user('Old request'), assistant([text(big)], { id: 'm1' }), user('Recent request')])
  );
  assert.equal(info.prompt?.full, 'Recent request');
  assert.equal(info.topic, undefined, 'the Topic is out of the tail');
});

// ---- readHistory ----

test('readHistory: last three requests, oldest first, and the whole last reply', () => {
  const h = readHistory(
    transcript([
      user('Request 1'),
      assistant([text('Reply 1')], { id: 'm1' }),
      user('Request 2'),
      assistant([text('Reply 2')], { id: 'm2' }),
      user('Request 3'),
      assistant([text('Reply 3')], { id: 'm3' }),
      user('Request 4'),
      assistant([text('Part A')], { id: 'm4' }),
      toolResult(),
      assistant([toolUse('Bash', { command: 'ls' })], { id: 'm4' }),
      assistant([text('Part B')], { id: 'm4' }),
    ])
  );
  assert.deepEqual(h.prompts, ['Request 2', 'Request 3', 'Request 4']);
  assert.equal(h.reply, 'Part A\n\nPart B', 'one reply spans several lines with the same message id');
});

test('readHistory: the reply stops at an older message', () => {
  const h = readHistory(
    transcript([
      assistant([text('Older reply')], { id: 'm1' }),
      assistant([toolUse('Bash', { command: 'ls' })], { id: 'm2' }),
      assistant([text('Newest reply')], { id: 'm2' }),
    ])
  );
  assert.equal(h.reply, 'Newest reply');
});

test('readHistory: a missing file gives nothing', () => {
  assert.deepEqual(readHistory(path.join(dir, 'missing.jsonl')), { prompts: [], reply: '' });
});
