import test from 'node:test';
import assert from 'node:assert/strict';
import { findAncestor, parseProcessTable } from '../../processes';

test('parseProcessTable reads ps and PowerShell output, skipping noise', () => {
  const table = parseProcessTable('  1     0\n  42 1\r\n\nheader line\n 7 42  \n');
  assert.deepEqual([...table], [
    [1, 0],
    [42, 1],
    [7, 42],
  ]);
  assert.equal(parseProcessTable('').size, 0);
});

test('findAncestor: the process itself, then its parents', () => {
  const parents = new Map([
    [30, 20],
    [20, 10],
    [10, 1],
  ]);
  assert.equal(findAncestor(30, parents, new Map([[30, 'self']])), 'self');
  assert.equal(findAncestor(30, parents, new Map([[10, 'shell']])), 'shell');
  assert.equal(findAncestor(30, parents, new Map([[99, 'other']])), undefined);
});

test('findAncestor stops on a loop in the table', () => {
  const parents = new Map([
    [1, 2],
    [2, 1],
  ]);
  assert.equal(findAncestor(1, parents, new Map<number, string>()), undefined);
});

test('findAncestor gives up after maxDepth steps', () => {
  const parents = new Map([
    [4, 3],
    [3, 2],
    [2, 1],
  ]);
  assert.equal(findAncestor(4, parents, new Map([[1, 'far']]), 2), undefined);
  assert.equal(findAncestor(4, parents, new Map([[1, 'far']]), 4), 'far');
});
