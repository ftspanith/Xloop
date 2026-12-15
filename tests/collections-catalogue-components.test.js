'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const root=path.join(__dirname,'..');
const html=fs.readFileSync(path.join(root,'public/collections.html'),'utf8');
const jsPath=path.join(root,'public/js/collections.js');
const js=fs.readFileSync(jsPath,'utf8');
const css=fs.readFileSync(path.join(root,'public/css/collections-catalogue.css'),'utf8');

test('collections script parses and actor cards use title/count details below portraits',()=>{
  const result=spawnSync(process.execPath,['--check',jsPath],{encoding:'utf8'});
  assert.equal(result.status,0,result.stderr||result.stdout);
  assert.match(js,/hero-card-media[^]*hero-card-info/);
  assert.match(js,/hero-card-link/);
  assert.match(js,/films\'\+\(count===1\?'film':'films'\)/);
  assert.doesNotMatch(js,/hero-card-index/);
  assert.doesNotMatch(js,/hero-card-total/);
});

test('collections loads the dedicated poster-card and filter skin after existing styles',()=>{
  assert.match(html,/collections-catalogue\.css\?v=collections-actors-20261216-1/);
  assert.ok(html.indexOf('collections-cinejoy.css')<html.indexOf('collections-catalogue.css'));
  assert.match(html,/SORT BY/);
  assert.match(css,/sort-pill\.active/);
  assert.match(css,/collection-region-tab\.active/);
});

test('movie shelves keep rating and year below poster artwork',()=>{
  assert.match(css,/hero-collection-grid\.franchise-grid/);
  assert.match(css,/card-rating b/);
  assert.match(css,/card-year/);
});
