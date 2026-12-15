'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.join(__dirname,'..');
const route=fs.readFileSync(path.join(root,'routes/collections.js'),'utf8');
const ui=fs.readFileSync(path.join(root,'public/js/collections.js'),'utf8');

test('public collection navigation exposes TFI, Hollywood and Bollywood only',()=>{
  const start=route.indexOf('const REGION_DEFS = [');
  const end=route.indexOf('];',start);
  assert.ok(start>=0&&end>start,'REGION_DEFS must be present');
  const regions=route.slice(start,end);
  assert.match(regions, /id:'tfi',label:'TFI Collections'/);
  assert.match(regions, /id:'hollywood',label:'Hollywood Collections'/);
  assert.match(regions, /id:'bollywood',label:'Bollywood Collections'/);
  assert.doesNotMatch(regions, /Kollywood|Mollywood/);
  assert.doesNotMatch(regions, /Tier\s*[123]/i);
});

test('Bollywood has combined Heroes and Heroines shelves with named artist records',()=>{
  assert.match(route, /'bollywood-heroes':\s*\{region:'bollywood'/);
  assert.match(route, /'bollywood-heroines':\s*\{region:'bollywood'/);
  for(const name of ['Shah Rukh Khan','Salman Khan','Aamir Khan','Hrithik Roshan','Deepika Padukone','Alia Bhatt','Kareena Kapoor','Katrina Kaif']){
    assert.ok(route.includes("['"+name+"',['"+name+"']]"), 'Missing Bollywood artist: '+name);
  }
});

test('artist cards use the public collection name rather than internal tier metadata',()=>{
  assert.match(ui, /category=escapeHtml\(group\?\.label\|\|'COLLECTION'\)/);
  assert.match(ui, /'\+category\+'<\/span>/);
  assert.doesNotMatch(ui, /person\.tier/);
});
