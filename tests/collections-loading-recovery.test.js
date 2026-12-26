'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {spawnSync}=require('node:child_process');

const root=path.join(__dirname,'..');
const scriptPath=path.join(root,'public/js/collections.js');
const script=fs.readFileSync(scriptPath,'utf8');
const server=fs.readFileSync(path.join(root,'server.js'),'utf8');

test('collections script parses and has a single mobile dock scroll handler',()=>{
  const result=spawnSync(process.execPath,['--check',scriptPath],{encoding:'utf8'});
  assert.equal(result.status,0,result.stderr||result.stdout||'Collections script syntax check failed');
  assert.equal((script.match(/window\.addEventListener\('scroll'/g)||[]).length,1);
  assert.equal((script.match(/let lastScrollY=/g)||[]).length,1);
});

test('collection API requests have bounded loading and an actionable retry state',()=>{
  assert.match(script,/new AbortController\(\)/);
  assert.match(script,/85000/);
  assert.match(script,/data-collections-retry/);
  assert.match(script,/loadCatalog\(\);return;/);
  assert.match(script,/up to 90s/i);
  assert.match(server,/req\.path\.startsWith\('\/collections'\) \? 90_000 : 12_000/);
});

test('static collection directory and TMDB-only artist groups do not wait on MongoDB readiness',()=>{
  assert.match(server,/req\.path === '\/api\/collections\/groups'/);
  assert.match(server,/tfi-heroines.*hollywood-spider-stars.*bollywood-heroes.*bollywood-heroines/s);
});


test('franchise loading skeletons fit their grid tracks and cannot overlap adjacent posters',()=>{
  const css=fs.readFileSync(path.join(root,'public/css/collections-depth.css'),'utf8');
  const html=fs.readFileSync(path.join(root,'public/collections.html'),'utf8');
  assert.match(html,/collections-depth\.css\?v=collections-depth-20261226-4/);
  assert.match(css,/hero-collection-grid\.franchise-grid > \.card-skeleton\{[\s\S]*?width:100%!important/);
  assert.match(css,/hero-collection-grid\.franchise-grid > \.card-skeleton\{[\s\S]*?flex:0 1 auto!important/);
  assert.match(css,/\.card-skeleton \.skeleton-poster\{[\s\S]*?aspect-ratio:2\/3!important/);
  assert.match(css,/\.hero-collection-grid\.franchise-grid\{[\s\S]*?column-gap:12px!important/);
});
