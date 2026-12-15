'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {spawnSync}=require('node:child_process');

const root=path.join(__dirname,'..');
const html=fs.readFileSync(path.join(root,'public/collections.html'),'utf8');
const scriptPath=path.join(root,'public/js/collections.js');
const js=fs.readFileSync(scriptPath,'utf8');
const css=fs.readFileSync(path.join(root,'public/css/collections-apple.css'),'utf8');

test('collections script parses and reveals visible cards as they enter the scroll area',()=>{
  const result=spawnSync(process.execPath,['--check',scriptPath],{encoding:'utf8'});
  assert.equal(result.status,0,result.stderr||result.stdout);
  assert.match(js,/new IntersectionObserver/);
  assert.match(js,/observeScrollCards\(grid,'\.hero-collection-card'\)/);
  assert.match(js,/observeScrollCards\(\$\('filmographyGrid'\),'\.card'\)/);
  assert.match(js,/prefers-reduced-motion: reduce/);
});

test('profile state hides the injected mobile brandbar and restores it on back',()=>{
  assert.match(js,/document\.body\.classList\.add\('profile-open'\)/);
  assert.match(js,/document\.body\.classList\.remove\('profile-open'\)/);
  assert.match(css,/profile-open \.mobile-brandbar/);
});

test('profile details are compact and metadata is no longer displayed as separate pills',()=>{
  assert.match(css,/grid-template-columns:clamp\(118px,17vw,174px\) minmax\(0,1fr\)/);
  assert.match(css,/profile-facts span\+span::before/);
  assert.match(css,/profile-explore-btn\{display:none!important\}/);
  assert.match(css,/profile-filmography\{\s*margin-top:28px!important/);
});

test('filmography filters do not sit inside a large bordered panel',()=>{
  assert.match(css,/filmography-toolbar\{[\s\S]*?padding:0!important;[\s\S]*?border:0!important;[\s\S]*?background:transparent!important/);
  assert.match(css,/collections-select\{[\s\S]*?height:39px!important/);
  assert.match(css,/grid-template-columns:repeat\(3,minmax\(0,1fr\)\)!important/);
});

test('the new stylesheet is loaded after existing collection styles without replacing the page background',()=>{
  assert.ok(html.indexOf('collections-catalogue.css')<html.indexOf('collections-apple.css'));
  assert.match(html,/collections-apple\.css\?v=collections-apple-20261216-1/);
  assert.doesNotMatch(css,/body\.collections-body\s*\{[^}]*background\s*:/);
});
