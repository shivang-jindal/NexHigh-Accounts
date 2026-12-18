'use strict';
// Static regression tests for the browser UI. There is no DOM test harness in
// this project, so these tests guard the standards that are checkable from the
// source: no blocking native dialogs, a real accessible ask dialog, valid
// script syntax, and no emoji-as-icon glyphs on standalone pages.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const WEB = path.join(__dirname, '..', '..', 'web');
const read = (...parts) => fs.readFileSync(path.join(WEB, ...parts), 'utf8');

test('the SPA has no blocking native confirm/prompt dialogs', () => {
  const src = read('js', 'app.js');
  // Strip comments so documentation mentions do not count.
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  assert.doesNotMatch(code, /\bwindow\.confirm\s*\(/);
  assert.doesNotMatch(code, /(?<![.\w])confirm\s*\(/);
  assert.doesNotMatch(code, /(?<![.\w])prompt\s*\(/);
});

test('the ask dialog is present, accessible, and wired to app.ask', () => {
  const html = read('app.html');
  const js = read('js', 'app.js');
  const dialog = html.match(/<div class="overlay" id="askModal"[\s\S]*?<\/div>\s*<\/div>\s*<\/div>\s*<\/div>/);
  assert.ok(dialog, 'askModal markup exists');
  assert.match(dialog[0], /role="dialog"/);
  assert.match(dialog[0], /aria-modal="true"/);
  assert.match(dialog[0], /aria-labelledby="askTitle"/);
  assert.match(dialog[0], /id="askCancel"/);
  assert.match(dialog[0], /id="askConfirm"/);
  assert.match(js, /ask\(opts = \{\}\) \{/);
  assert.match(js, /confirmAction\(message, opts = \{\}\)/);
});

test('browser scripts parse as classic scripts', () => {
  for (const file of ['app.js', 'vault.js', 'auth.js', 'signin.js']) {
    const src = read('js', file);
    assert.doesNotThrow(() => new vm.Script(src, { filename: file }), `${file} parses`);
  }
});

test('standalone pages do not use emoji glyphs as icons', () => {
  // Emoji and pictographs arrive in these files as numeric HTML entities.
  const emojiEntity = /&#(1[0-9]{4}|2[0-6][0-9]{3}|9[0-9]{3});/;
  for (const file of ['vault.html', 'login.html', 'signin.html', 'setup.html']) {
    assert.doesNotMatch(read(file), emojiEntity, `${file} has no emoji entities`);
  }
});

test('icon references in the shell resolve to the inline sprite', () => {
  const html = read('app.html');
  const defined = new Set([...html.matchAll(/<symbol id="(i-[\w-]+)"/g)].map(m => m[1]));
  const used = new Set([...html.matchAll(/<use href="#(i-[\w-]+)"/g)].map(m => m[1]));
  const missing = [...used].filter(id => !defined.has(id));
  assert.deepEqual(missing, [], `undefined icons: ${missing.join(', ')}`);
});

test('vault metadata is escaped before it is written as HTML', () => {
  const js = read('js', 'vault.js');
  assert.match(js, /const company = \(vf\.meta && vf\.meta\.company\) \|\| 'Unknown company'/);
  assert.match(js, /meta\.innerHTML = `<b>\$\{this\.esc\(company\)\}/);
});
