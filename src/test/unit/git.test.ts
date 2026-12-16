// The branch from git on temporary folders that are, and are not, in a git repository.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { GitBranches, branchOfHead, findGitDir } from '../../git';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'giardino-rosa-git-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));

function repo(name: string, head: string): string {
  const dir = path.join(root, name);
  fs.mkdirSync(path.join(dir, '.git'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.git', 'HEAD'), head);
  return dir;
}

test('branchOfHead: a branch, a detached HEAD as the short commit, junk as nothing', () => {
  assert.equal(branchOfHead('ref: refs/heads/feat/x\n'), 'feat/x');
  assert.equal(branchOfHead('4b862af0c1d2e3f4a5b6c7d8e9f00112233445566'.slice(0, 40) + '\n'), '4b862af');
  assert.equal(branchOfHead(''), undefined);
  assert.equal(branchOfHead('hello'), undefined);
});

test('GitBranches: the branch of a folder in a repository, also from a subfolder', () => {
  const dir = repo('a', 'ref: refs/heads/main\n');
  fs.mkdirSync(path.join(dir, 'src', 'deep'), { recursive: true });
  const git = new GitBranches();
  assert.deepEqual(git.branch(dir), { value: 'main' });
  assert.deepEqual(git.branch(path.join(dir, 'src', 'deep')), { value: 'main' });
});

test('GitBranches: follows a branch change at the next read', () => {
  const dir = repo('b', 'ref: refs/heads/main\n');
  const git = new GitBranches();
  assert.deepEqual(git.branch(dir), { value: 'main' });
  fs.writeFileSync(path.join(dir, '.git', 'HEAD'), 'ref: refs/heads/other\n');
  assert.deepEqual(git.branch(dir), { value: 'other' });
});

test('GitBranches: a worktree .git file points to its git folder', () => {
  const real = path.join(root, 'real-gitdir');
  fs.mkdirSync(real, { recursive: true });
  fs.writeFileSync(path.join(real, 'HEAD'), 'ref: refs/heads/wt\n');
  const dir = path.join(root, 'wt');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '.git'), `gitdir: ${path.relative(dir, real)}\n`);
  assert.equal(findGitDir(dir), real);
  assert.deepEqual(new GitBranches().branch(dir), { value: 'wt' });
});

test('GitBranches: not a git repository, an unknown folder, a broken HEAD', () => {
  // The temporary folder may itself sit in a repository on a developer machine: test a folder whose own
  // HEAD is missing instead of relying on the place of os.tmpdir().
  const outside = path.join(root, 'plain');
  fs.mkdirSync(outside, { recursive: true });
  const git = new GitBranches();
  const r = git.branch(outside);
  if (!findGitDir(outside)) assert.deepEqual(r, { missing: 'not-repository' });
  assert.deepEqual(git.branch(''), { missing: 'unreadable' });
  const broken = repo('c', 'garbage');
  assert.deepEqual(git.branch(broken), { missing: 'unreadable' });
  fs.rmSync(path.join(broken, '.git', 'HEAD'));
  assert.deepEqual(git.branch(broken), { missing: 'unreadable' });
});
