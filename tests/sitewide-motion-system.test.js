'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.join(__dirname,'..');
const app=fs.readFileSync(path.join(root,'public/js/app.js'),'utf8');
const css=fs.readFileSync(path.join(root,'public/css/motion-system.css'),'utf8');

test('shared motion system observes headings, subheadings and dynamically inserted descriptions',()=>{
  assert.match(app,/function installXloopMotionSystem/);
  assert.match(app,/new MutationObserver/);
  assert.match(app,/new IntersectionObserver/);
  assert.match(app,/return 'title'/);
  assert.match(app,/return 'copy'/);
  assert.match(css,/xloop-motion-visible/);
  assert.match(css,/prefers-reduced-motion:reduce/);
});

test('shared cards have side-left, side-right, slow-up and soft-fade reveal recipes',()=>{
  assert.match(app,/side-left/);
  assert.match(app,/side-right/);
  assert.match(app,/slow-up/);
  assert.match(app,/soft-fade/);
  assert.match(css,/--xloop-card-from-x/);
  assert.match(css,/--xloop-card-delay/);
});

test('all main content surfaces use the same app.js motion bootstrap',()=>{
  const pages=['index','movies','shows','search','anime','watch','collections'];
  for(const page of pages){
    const html=fs.readFileSync(path.join(root,'public',page+'.html'),'utf8');
    assert.match(html,/app\.js\?/);
  }
});

test('anime, watch and collections show content-shaped skeletons while loading',()=>{
  const anime=fs.readFileSync(path.join(root,'public/anime.html'),'utf8');
  const watch=fs.readFileSync(path.join(root,'public/js/watch.js'),'utf8');
  const collections=fs.readFileSync(path.join(root,'public/js/collections.js'),'utf8');
  assert.match(anime,/showCardSkeletons\(container, 8\)/);
  assert.match(watch,/showCardSkeletons\\(target,\\s*6\\)/);
  assert.match(collections,/hero-card-skeleton/);
  assert.match(collections,/showCardSkeletons\(loadingGrid,\s*6\)/);
});


test('button selection changes and press feedback are animated across shared controls',()=>{
  assert.match(app,/function stateSignature/);
  assert.match(app,/function animateStateChange/);
  assert.match(app,/attributeFilter:\['class','aria-pressed','aria-selected'/);
  assert.match(app,/pointerdown/);
  assert.match(app,/xloop-pressing/);
  assert.match(css,/xloopButtonStateChange/);
  assert.match(css,/xloop-state-change/);
});

test('section subtitles and short subheading copy are included in the reveal scan',()=>{
  assert.match(app,/\.section-header > p/);
  assert.match(app,/\.section-subtitle/);
  assert.match(app,/text\.length<8/);
  assert.match(app,/characterData:true/);
  assert.match(css,/xloop-motion-subheading/);
});


test('newly inserted selected controls animate and clicks get reliable post-handler feedback',()=>{
  assert.match(app,/function isSelectedState/);
  assert.match(app,/function registerState\(element,animateInserted=false\)/);
  assert.ok(app.includes('scan(node,true)'));
  assert.ok(app.includes("body.addEventListener('click'"));
  assert.ok(css.includes('body:not(.admin-body) .xloop-state-change'));
  assert.ok(css.includes('body:not(.admin-body) .xloop-pressing'));
  assert.match(css,/xloopButtonStateChange/);
});
