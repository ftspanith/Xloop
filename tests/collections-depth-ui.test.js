'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.join(__dirname,'..');
const html=fs.readFileSync(path.join(root,'public/collections.html'),'utf8');
const css=fs.readFileSync(path.join(root,'public/css/collections-depth.css'),'utf8');

test('depth stylesheet is loaded after the Apple Collections layer',()=>{
 assert.ok(html.indexOf('collections-apple.css')<html.indexOf('collections-depth.css'));
 assert.match(html,/collections-depth\.css\?v=collections-depth-20261216-3/);
});
test('search and selected filter states use soft layered materials',()=>{
 assert.match(css,/\.collection-search-form\{[\s\S]*?border-radius:17px/);
 assert.match(css,/\.sort-pill\.active\{[\s\S]*?inset 0 1px 0 rgba\(255,255,255/);
 assert.match(css,/\.collection-region-tabs\{[\s\S]*?border:0!important/);
 assert.match(css,/\.collection-region-tab\.active\{[\s\S]*?linear-gradient/);
});
test('actor and film posters have rounded edges and layered elevation',()=>{
 assert.match(css,/\.hero-card-media\{[\s\S]*?border-radius:20px/);
 assert.match(css,/0 22px 42px -21px rgba\(0,0,0/);
 assert.match(css,/\.filmography-grid>\.card \.card-poster\{[\s\S]*?border-radius:15px/);
 assert.match(css,/\.hero-card-media::before/);
});
test('page background is untouched and reduced-motion is respected',()=>{
 assert.doesNotMatch(css,/body\.collections-body\s*\{[^}]*background\s*:/);
 assert.match(css,/prefers-reduced-motion:reduce/);
});
