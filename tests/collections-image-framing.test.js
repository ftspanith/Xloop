'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.join(__dirname,'..');
const html=fs.readFileSync(path.join(root,'public/collections.html'),'utf8');
const css=fs.readFileSync(path.join(root,'public/css/collections-depth.css'),'utf8');

test('Collections loads the refined poster framing layer with a fresh cache version',()=>{
  assert.match(html,/collections-depth\.css\?v=collections-depth-20261226-4/);
});

test('actor and profile image frames use restrained radii',()=>{
  assert.match(css,/\.hero-card-media\{[\s\S]*?border-radius:12px!important/);
  assert.match(css,/\.profile-banner-image\{\s*border-radius:12px!important/);
  assert.match(css,/@media\(max-width:680px\)\{[\s\S]*?hero-card-media\{border-radius:10px!important/);
});

test('film posters retain their full artwork without scale-up transforms',()=>{
  assert.match(css,/\.card-poster\{[\s\S]*?border-radius:10px!important/);
  assert.match(css,/object-fit:contain!important/);
  assert.match(css,/object-position:center center!important/);
  assert.match(css,/\.filmography-grid>\.card \.card-img\{[\s\S]*?transform:none!important/);
  assert.match(css,/hero-collection-grid\.franchise-grid>\.card:hover \.card-img,[\s\S]*?transform:none!important/);
});

test('poster depth stays subtle and the Collections background is not reset',()=>{
  assert.match(css,/0 10px 24px -17px rgba\(0,0,0/);
  assert.doesNotMatch(css,/body\.collections-body\s*\{[^}]*background\s*:/);
});
