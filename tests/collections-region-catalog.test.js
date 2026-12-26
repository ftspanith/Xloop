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
  for(const name of ['Shah Rukh Khan','Salman Khan','Aamir Khan','Hrithik Roshan','Deepika Padukone','Alia Bhatt','Katrina Kaif']){
    assert.ok(route.includes("['"+name+"',['"+name+"']]"), 'Missing Bollywood artist: '+name);
  }
  assert.ok(route.includes("['Kareena Kapoor',['Kareena Kapoor','Kareena Kapoor Khan']]"), 'Kareena Kapoor alternate TMDB name should be retained');
});

test('artist cards use the clean portrait, title, count and action layout without tier metadata',()=>{
  assert.match(ui, /const count=Number\(person\.movieCount\)\|\|0/);
  assert.match(ui, /hero-card-link/);
  assert.match(ui, /hero-card-media/);
  assert.doesNotMatch(ui, /person\.tier/);
  assert.doesNotMatch(ui, /hero-card-kicker/);
});

test('artist collections compute matched XLOOP film counts from TMDB credits',()=>{
  assert.match(route,/movie_credits/);
  assert.match(route,/movieCount:matched\.size/);
  assert.match(route,/peopleWithMovies:people\.filter\(person=>person\.movieCount>0\)\.length/);
});
test('Bollywood heroine groups include alternate TMDB display names',()=>{
  assert.match(route,/Kareena Kapoor Khan/);assert.match(route,/Priyanka Chopra Jonas/);assert.match(route,/Yami Gautam Dhar/);
});
test('franchise groups report missing titles and match X-Men 2 local catalogue alias',()=>{
  assert.match(route,/FILM_TITLE_ALIASES/);assert.match(route,/X-Men 2/);
  assert.match(route,/expectedTotal:group\.movies\.length,availableCount:movies\.length,missingMovies/);
  assert.match(route,/expectedTotal:data\.expectedTotal,availableCount:data\.availableCount,missingMovies:data\.missingMovies/);
});
test('public collection UI renders local catalogue coverage and unavailable titles',()=>{
  assert.match(ui,/AVAILABLE IN XLOOP/);assert.match(ui,/profiles have matching films in XLOOP/);assert.match(ui,/Not in the XLOOP library yet/);
});
