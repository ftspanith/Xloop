'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const html = fs.readFileSync(require('node:path').join(__dirname, '../public/admin/collection.html'), 'utf8');
const inlineScripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(match => match[1]);

test('Collection Master inline JavaScript parses successfully', () => {
  assert.ok(inlineScripts.length > 0, 'expected an inline Collection Master script');
  for (const source of inlineScripts) new vm.Script(source);
});

test('Collection Master keeps title editions separate and requests year/type-filtered links', () => {
  assert.match(html, /function cmItemExists\(title, year, type\)/);
  assert.match(html, /candidateYears/);
  assert.match(html, /candidateTypes/);
  assert.match(html, /lk\.isSeasonPack \? ' · SEASON PACK' : ''/);
  assert.match(html, /lk\.seasonStart/);
  assert.match(html, /lk\.language/);
  assert.match(html, /collection-search\?q=/);
  assert.match(html, /collection-links-fuzzy\?q=/);
  assert.match(html, /new URLSearchParams\(\{ title: item\._title \|\| item\.title, year: item\.year \|\| '', type: item\.type \|\| '' \}\)/);
});

test('Collection Master removes entries by index so same-title editions remain independently removable', () => {
  assert.match(html, /function cmRemoveItem\(index\)/);
  assert.match(html, /cmRemoveItem\(' \+ i \+ '\)/);
});

test('Collection Master labels BluRay source above 1080p resolution', () => {
  const source = read('public/admin/collection.html');
  assert.match(source, /const isBluRay = \/.*BLU.*RAY.*BD.*25.*50/);
  assert.match(source, /if \(isBluRay\)[\s\S]*return '4K BLURAY'[\s\S]*return 'BLURAY'/);
  assert.match(source, /const ORDER = \['REMUX'.*'4K BLURAY','BLURAY','4K'/);
  assert.match(source, /REMUX\\b\/i\.test\(q\)/);
});
