// package.json, its translations and the l10n bundles must agree with the code. The compiler does not
// check any of this: a missing key shows as a raw "%key%" or an English string in the Spanish UI.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as path from 'path';

const root = path.resolve(__dirname, '..', '..', '..');
const read = (file: string): string => fs.readFileSync(path.join(root, file), 'utf8');
const json = <T = Record<string, unknown>>(file: string): T => JSON.parse(read(file));

interface Manifest {
  contributes: {
    commands: { command: string }[];
    menus: Record<string, { command: string }[]>;
  };
}

const pkg = json<Manifest>('package.json');
const pkgText = read('package.json');
const nls = json('package.nls.json');
const nlsEs = json('package.nls.es.json');
const bundleEs = json('l10n/bundle.l10n.es.json');

// Every string passed to vscode.l10n.t in the extension sources, or to the translate function `t` that
// src/card.ts receives (the extension passes vscode.l10n.t).
function l10nStrings(): Set<string> {
  const out = new Set<string>();
  const srcDir = path.join(root, 'src');
  for (const f of fs.readdirSync(srcDir)) {
    if (!f.endsWith('.ts')) continue;
    const src = fs.readFileSync(path.join(srcDir, f), 'utf8');
    for (const m of src.matchAll(/(?:l10n\.|(?<![\w.]))t\(\s*(['"])((?:\\.|(?!\1).)*)\1/g)) out.add(m[2].replace(/\\(.)/g, '$1'));
  }
  return out;
}

test('every %key% in package.json has an English and a Spanish text', () => {
  const keys = [...pkgText.matchAll(/"%([^%"]+)%"/g)].map((m) => m[1]);
  assert.ok(keys.length > 0);
  for (const k of keys) {
    assert.ok(k in nls, `package.nls.json misses "${k}"`);
    assert.ok(k in nlsEs, `package.nls.es.json misses "${k}"`);
  }
});

test('package.nls.json and package.nls.es.json have the same keys', () => {
  assert.deepEqual(Object.keys(nlsEs).sort(), Object.keys(nls).sort());
});

test('every vscode.l10n.t string has a Spanish translation, and the bundle has no leftovers', () => {
  const used = l10nStrings();
  assert.ok(used.size > 0, 'found no l10n.t calls: the regex in this test is out of date');
  const missing = [...used].filter((s) => !(s in bundleEs));
  assert.deepEqual(missing, [], 'missing in l10n/bundle.l10n.es.json');
  const unused = Object.keys(bundleEs).filter((s) => !used.has(s));
  assert.deepEqual(unused, [], 'in l10n/bundle.l10n.es.json but not used in the code');
});

test('Spanish translations keep the {n} placeholders of the English text', () => {
  const holes = (s: string) => (s.match(/\{\d+\}/g) || []).sort();
  for (const [en, es] of Object.entries(bundleEs)) assert.deepEqual(holes(String(es)), holes(en), en);
});

test('every command in a menu is declared, and every declared command is registered in the code', () => {
  const declared = new Set(pkg.contributes.commands.map((c) => c.command));
  for (const [menu, items] of Object.entries(pkg.contributes.menus)) {
    for (const it of items) assert.ok(declared.has(it.command), `${menu} uses undeclared command ${it.command}`);
  }
  const src = read('src/extension.ts');
  for (const c of declared) assert.ok(src.includes(`'${c}'`), `${c} is declared but never registered`);
});
