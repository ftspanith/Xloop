'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.join(__dirname,'..');
const app=fs.readFileSync(path.join(root,'public/js/app.js'),'utf8');
const css=fs.readFileSync(path.join(root,'public/css/motion-system.css'),'utf8');
const pages=['index','movies','shows','search','anime','watch','collections'];

test('all primary XLOOP pages inject the same six-link mobile navigation',()=>{
  for(const item of [
    "href:'/'","href:'/movies.html'","href:'/search.html'",
    "href:'/shows.html'","href:'/collections.html'","href:'/anime.html'"
  ])assert.ok(app.includes(item),'missing navigation item '+item);
  assert.match(app,/className='mobile-dock'/);
  assert.match(app,/aria-label','Main navigation'/);
  for(const page of pages){
    const html=fs.readFileSync(path.join(root,'public',page+'.html'),'utf8');
    assert.match(html,/app\.js\?v=xloop-motion-system-20261216-3/,page+' has stale app.js');
  }
});

test('the Collections-style floating dock is shared and highlights the current page',()=>{
  assert.match(app,/motion-system\.css\?v=xloop-motion-system-20261216-3/);
  assert.match(app,/routeAliases=\{/);
  assert.match(css,/body:not\(\.admin-body\) \.mobile-dock\{/);
  assert.match(css,/border-radius:23px!important/);
  assert.match(css,/body:not\(\.admin-body\) \.mobile-dock \.dock-link\.active:not\(\.dock-search\)/);
  assert.match(css,/body:not\(\.admin-body\) \.mobile-dock \.dock-search::before/);
  assert.match(css,/prefers-reduced-motion:reduce/);
});
