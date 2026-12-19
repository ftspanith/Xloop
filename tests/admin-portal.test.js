'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const adminDir = path.join(root, 'public', 'admin');
const css = fs.readFileSync(path.join(root, 'public', 'css', 'admin-portal.css'), 'utf8');
const shell = fs.readFileSync(path.join(root, 'public', 'js', 'admin-portal.js'), 'utf8');

const pageNames = [
  'dashboard.html', 'add-movie.html', 'add-manual.html', 'bulk-import.html',
  'cleaner.html', 'collection.html', 'fix-posters.html', 'localhost.html',
  'manager.html', 'orchestrator.html', 'scraper.html', 'login.html', 'add-series.html'
];
const shellPages = pageNames.filter(name => !['login.html', 'add-series.html'].includes(name));

test('every admin route loads the shared XLOOP admin stylesheet', () => {
  for (const name of pageNames) {
    const html = fs.readFileSync(path.join(adminDir, name), 'utf8');
    assert.match(html, /href="\/css\/admin-portal\.css\?v=xloop-admin-portal-\d+"/, name + ' must use the shared admin design system');
  }
});

test('every authenticated admin tool uses the shared navigation shell', () => {
  for (const name of shellPages) {
    const html = fs.readFileSync(path.join(adminDir, name), 'utf8');
    assert.match(html, /src="\/js\/admin-portal\.js\?v=xloop-admin-portal-\d+"/, name + ' must use shared admin navigation');
  }
});

test('shared admin shell JavaScript parses successfully', () => {
  assert.doesNotThrow(() => new vm.Script(shell));
});

test('shared navigation groups all existing admin tools without dropping route destinations', () => {
  for (const label of ['Workspace', 'Ingestion', 'Automation', 'Maintenance']) {
    assert.ok(shell.includes("label: '" + label + "'"), 'navigation group ' + label + ' is present');
  }
  for (const route of [
    'dashboard.html', 'add-movie.html', 'add-manual.html', 'manager.html',
    'collection.html', 'bulk-import.html', 'scraper.html', 'orchestrator.html',
    'cleaner.html', 'fix-posters.html', 'localhost.html'
  ]) {
    assert.ok(shell.includes("'" + route + "'"), 'navigation keeps ' + route);
  }
});

test('dashboard separates shortcuts, orchestration, source sync and recent content', () => {
  const html = fs.readFileSync(path.join(adminDir, 'dashboard.html'), 'utf8');
  const zones = [
    '<section class="ap-dash-shortcuts"',
    '<section class="ap-dash-pipeline"',
    '<section class="ap-dash-sync"',
    '<section class="ap-dash-recent"'
  ].map(marker => html.indexOf(marker));
  assert.ok(zones.every(index => index >= 0), 'all dashboard zones are present');
  assert.deepEqual(zones, [...zones].sort((a, b) => a - b), 'dashboard zones follow a clear workflow order');
  for (const id of ['statMovies', 'statSeries', 'statAnime', 'statTotal', 'startBtn2', 'resumeBtn2', 'stopBtn2', 'resetFlagBtn2', 'wipeBtn2', 'orchProgress', 'uploadExportPanel', 'syncStatusRow', 'recentGrid', 'logBox2', 'doneBanner2', 'normLinksBtn']) {
    assert.ok(html.includes('id="' + id + '"'), 'dashboard keeps ' + id);
  }
  for (const href of ['/admin/add-movie.html', '/admin/add-manual.html', '/admin/bulk-import.html', '/admin/manager.html']) {
    assert.ok(html.includes('href="' + href + '"'), 'dashboard quick action links to ' + href);
  }
});
test('legacy Movie Manager is integrated without replacing its interactive DOM', () => {
  const html = fs.readFileSync(path.join(adminDir, 'manager.html'), 'utf8');
  assert.match(shell, /body\.querySelector\('\.header'\)/);
  assert.match(shell, /body\.querySelector\('\.container'\)/);
  assert.match(shell, /main\.append\(header, container\)/);
  for (const id of ['tab-search', 'tab-add', 'search-results', 'edit-modal', 'normalize-links-status']) {
    assert.ok(html.includes('id="' + id + '"'), 'Movie Manager keeps ' + id);
  }
});

test('shared design system uses restrained XLOOP accents and accessible reduced motion', () => {
  assert.match(css, /--ap-bg:\s*#08090c/);
  assert.match(css, /--ap-red:\s*#e50914/);
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  assert.match(css, /:focus-visible/);
  assert.doesNotMatch(css, /transition\s*:\s*all\b/i);
});

test('old per-page mobile bottom nav is hidden in favor of one consistent responsive drawer', () => {
  assert.match(css, /\.admin-bottom-nav\s*\{\s*display:\s*none\s*!important/);
  assert.match(css, /\.admin-sidebar\.open/);
  assert.match(css, /\.sidebar-backdrop\.visible/);
});