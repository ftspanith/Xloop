'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');

test('latest series feed ranks recently updated records before older newly-created records', () => {
  const route = fs.readFileSync(path.join(root, 'routes', 'series.js'), 'utf8');
  const start = route.indexOf("router.get('/latest'");
  const end = route.indexOf("router.get('/',", start);
  assert.ok(start >= 0 && end > start, 'latest series route is present');
  const latestRoute = route.slice(start, end);

  assert.ok(latestRoute.includes('sort: { updatedAt: -1, createdAt: -1 }'));
  assert.ok(latestRoute.includes('new Date(b.updatedAt || b.createdAt || 0)'));
  assert.ok(latestRoute.includes('new Date(a.updatedAt || a.createdAt || 0)'));
});

test('homepage exposes and loads a separate Latest Series shelf', () => {
  const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
  const app = fs.readFileSync(path.join(root, 'public', 'js', 'app.js'), 'utf8');

  assert.ok(html.includes('Latest Series'));
  assert.match(html, /id="latestSeriesSlider"/);
  assert.ok(app.includes("renderShelf('/api/series/latest?type=series&limit=20', 'latestSeriesSlider', 'series')"));
});
