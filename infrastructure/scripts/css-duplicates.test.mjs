import assert from 'node:assert/strict';
import test from 'node:test';
import postcss from 'postcss';
import { removeExactDuplicates } from './css-duplicates.mjs';

const clean = (...css) => {
  const roots = css.map(text => postcss.parse(text));
  const removed = removeExactDuplicates(roots);
  return { css: roots.map(root => root.toString()).join('\n'), removed };
};

test('removes only the earlier identical declaration across ordered stylesheets', () => {
  const result = clean('.a { color:red; padding:4px }', '.b { color:blue } .a { color:red }');
  assert.equal(result.removed, 1);
  assert.equal(result.css.match(/color:red/g).length, 1);
  assert.ok(result.css.indexOf('.b') < result.css.lastIndexOf('.a'));
  assert.match(result.css, /padding:4px/);
});

test('preserves different values, browser fallbacks and priorities', () => {
  const source = '.a { display:block; display:grid; color:red!important; color:red; --a:RED; --a:red }';
  assert.equal(clean(source).css, source);
});

test('never compares conditional, layered or animation rules with root rules', () => {
  const source = '.a{color:red}@media(min-width:600px){.a{color:red}}@supports(display:grid){.a{color:red}}@layer base{.a{color:red}}@keyframes a{from{color:red}to{color:red}}';
  assert.equal(clean(source).css, source);
});

test('keeps selector lists, nesting and shorthand interactions intact', () => {
  const source = '.a,.b{color:red}.a{color:red}.a{margin:0;margin-left:2px}.a{&:hover{color:red}color:red}';
  assert.equal(clean(source).css, source);
});

test('preserves fallback order even when the same value reappears', () => {
  const result = clean('.a{display:block;display:grid;display:block}');
  assert.equal(result.css, '.a{display:grid;display:block}');
  assert.equal(clean(result.css).removed, 0);
});

test('retains an explicit foreground with its background for contrast review', () => {
  const source = '.a:hover{background:black;color:white}.a:hover{color:white}';
  assert.equal(clean(source).css, source);
});
