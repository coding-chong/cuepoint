import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeText, normalizeWithMap, escapeLike, hasCjk } from '../runtime/normalize.js';

test('normalizeText strips whitespace and punctuation, lowercases', () => {
  assert.equal(normalizeText('Name Error 出现'), 'nameerror出现');
  assert.equal(normalizeText('NameError'), 'nameerror');
  assert.equal(normalizeText('hello, world!'), 'helloworld');
  assert.equal(normalizeText('  多 空 格  '), '多空格');
  assert.equal(normalizeText(''), '');
});

test('normalizeText keeps CJK intact', () => {
  assert.equal(normalizeText('出现nameerror的第一种情况'), '出现nameerror的第一种情况');
});

test('normalizeWithMap maps normalized positions back to raw', () => {
  const raw = '你可能想用Open函数打开Test点PY文件';
  const m = normalizeWithMap(raw);
  assert.equal(m.norm, '你可能想用open函数打开test点py文件');
  assert.equal(m.normToRaw.length, m.norm.length);
  const at = m.norm.indexOf('open');
  const start = m.normToRaw[at];
  const end = m.normToRaw[at + 4 - 1] + 1;
  assert.equal(raw.slice(start, end), 'Open');
});

test('normalizeWithMap handles empty input', () => {
  const m = normalizeWithMap('');
  assert.equal(m.norm, '');
  assert.equal(m.normToRaw.length, 0);
});

test('escapeLike neutralises LIKE metacharacters', () => {
  assert.equal(escapeLike('a_b'), 'a\\_b');
  assert.equal(escapeLike('x%y'), 'x\\%y');
  assert.equal(escapeLike('plain'), 'plain');
});

test('hasCjk detects Han characters', () => {
  assert.equal(hasCjk('abc'), false);
  assert.equal(hasCjk('a中文'), true);
  assert.equal(hasCjk(''), false);
});