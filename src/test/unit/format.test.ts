import test from 'node:test';
import assert from 'node:assert/strict';
import { RANK, formatAge, formatDuration, formatWindow, guessWindow, kindOf, modelName, projectSlug } from '../../format';

test('kindOf: a dead process wins over any status', () => {
  assert.equal(kindOf('busy', false), 'dead');
  assert.equal(kindOf(undefined, false), 'dead');
});

test('kindOf: registry status -> kind', () => {
  for (const s of ['busy', 'running', 'working', 'BUSY']) assert.equal(kindOf(s, true), 'working', s);
  for (const s of ['permission', 'needs_approval', 'awaiting-confirmation']) assert.equal(kindOf(s, true), 'permission', s);
  for (const s of ['idle', 'waiting', '', undefined]) assert.equal(kindOf(s, true), 'waiting', String(s));
});

test('RANK puts what needs the person first', () => {
  const order = (['dead', 'working', 'waiting', 'permission'] as const).slice().sort((a, b) => RANK[a] - RANK[b]);
  assert.deepEqual(order, ['permission', 'waiting', 'working', 'dead']);
});

test('formatDuration: seconds only in the first minute, then minutes, then hours', () => {
  assert.equal(formatDuration(-5000), '0s');
  assert.equal(formatDuration(59_999), '59s');
  assert.equal(formatDuration(60_000), '1m');
  assert.equal(formatDuration(3_599_000), '59m');
  assert.equal(formatDuration(3_600_000), '1h 00m');
  assert.equal(formatDuration(2 * 3_600_000 + 5 * 60_000), '2h 05m');
});

test('formatAge: minutes resolution', () => {
  assert.equal(formatAge(0), '<1m');
  assert.equal(formatAge(59_999), '<1m');
  assert.equal(formatAge(60_000), '1m');
  assert.equal(formatAge(61 * 60_000), '1h 01m');
});

test('formatWindow', () => {
  assert.equal(formatWindow(undefined), '');
  assert.equal(formatWindow(0), '');
  assert.equal(formatWindow(200_000), '200k');
  assert.equal(formatWindow(1_000_000), '1M');
  assert.equal(formatWindow(1_500_000), '1.5M');
});

test('modelName: Claude ids get a readable name, anything else stays', () => {
  assert.equal(modelName('claude-opus-5-5'), 'Opus 5.5');
  assert.equal(modelName('claude-sonnet-5-5-20261001'), 'Sonnet 5.5');
  assert.equal(modelName('claude-haiku-5'), 'Haiku 5');
  assert.equal(modelName('gpt-x'), 'gpt-x');
  assert.equal(modelName(undefined), '');
});

test('projectSlug matches the folder names under ~/.claude/projects', () => {
  assert.equal(projectSlug('C:\\Users\\me\\Documents\\giardino-rosa'), 'C--Users-me-Documents-giardino-rosa');
  assert.equal(projectSlug('/home/me/my.app'), '-home-me-my-app');
});

test('guessWindow: 1M for the 1M models, 200k otherwise', () => {
  assert.equal(guessWindow('claude-opus-5-5'), 1_000_000);
  assert.equal(guessWindow('claude-sonnet-4-5[1m]'), 1_000_000);
  assert.equal(guessWindow('claude-haiku-5-5'), 200_000);
  assert.equal(guessWindow(undefined), 200_000);
});
