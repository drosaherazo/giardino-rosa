'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { compact } = require('../compact');

test('Spanish Recap: openers, done, next step and the /config suffix go', () => {
  assert.equal(
    compact(
      'Estamos haciendo editables los settings del cálculo estructural en main-web, rama CDTP-8830-fe-edit-structural-settings: Status y Feasibility ya están implementados y los tests pasan. Lo siguiente es que lo pruebes en la app o me digas si lo commiteo. (turn off recaps in /config)'
    ),
    'Haciendo editables settings del cálculo estructural en main-web, rama CDTP-8830-fe-edit-structural-settings: Status y Feasibility ✓ y tests ✓ → pruebes en app o me digas si commiteo.'
  );
});

test('English text drops articles and courtesy', () => {
  assert.equal(compact('Could you add the missing endpoint to the proxy collection, please?'), 'Add missing endpoint to proxy collection?');
  assert.equal(compact('I have pushed the fix to the branch and the tests pass. Next, open a PR.'), 'Pushed fix to branch and tests ✓ → open PR.');
});

test('Spanish keeps the preposition "a"', () => {
  assert.equal(compact('El arreglo ya está subido a la rama main.'), 'Arreglo subido a rama main.');
});

test('paths, identifiers, numbers and code spans stay as they are', () => {
  assert.equal(
    compact('Mira el archivo `the a la` en src/The_file.js y la función getA con el id 42.'),
    'Mira archivo the a la en src/The_file.js y función getA con id 42.'
  );
});

test('empty text', () => {
  assert.equal(compact(''), '');
  assert.equal(compact(undefined), '');
});

test('code spans get no capital letter and no rule', () => {
  assert.equal(compact('Ahora ejecuta `! glab auth login` en la terminal.'), 'Ahora ejecuta ! glab auth login en terminal.');
});
