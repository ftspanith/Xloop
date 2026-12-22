'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  classifyGdflixScriptOption,
  extractGdflixPageScriptUrls,
  extractGdflixScriptCandidates,
  extractGdflixInlineScriptCandidates,
} = require('../utils/download-adapters/gdflix');

test('classifies upgraded GDFlix mirror controls', () => {
  assert.equal(classifyGdflixScriptOption('Cloud Download R2'), 'cloud-r2');
  assert.equal(classifyGdflixScriptOption('FSL V2 R2'), 'fsl-v2-r2');
  assert.equal(classifyGdflixScriptOption('Direct Server MGT'), 'direct-server-mgt');
  assert.equal(classifyGdflixScriptOption('Worker Link 1', 'edge.workers.dev'), 'worker');
  assert.equal(classifyGdflixScriptOption('GD Index Links'), 'index');
});

test('only selects same-origin first-party JavaScript assets', () => {
  const html = [
    '<script src="/assets/download.js?v=2"></script>',
    '<script src="https://gdflix.example/assets/mirrors.js"></script>',
    '<script src="https://tracker.example/track.js"></script>',
    '<script src="/resource/ads.js"></script>',
    '<script src="/images/poster.png"></script>',
  ].join('');

  assert.deepEqual(
    extractGdflixPageScriptUrls(html, 'https://gdflix.example/file/sample'),
    [
      'https://gdflix.example/assets/download.js?v=2',
      'https://gdflix.example/assets/mirrors.js',
    ]
  );
});

test('extracts published mirror URLs from static script literals', () => {
  const script = [
    'const cloudDownloadR2 = "https://storage.example/download/movie.mkv";',
    'const fslV2R2 = "https://fsl.example/file/movie.mkv";',
    'const directServerMgt = "https://mgt.example/direct/movie.mkv";',
    'const workerLink = "https://edge.workers.dev/dl/movie.mkv";',
  ].join('\n');

  const candidates = extractGdflixScriptCandidates(script, 'https://gdflix.example/file/sample');
  assert.equal(candidates.length, 4);
  assert.deepEqual(candidates.map(item => item.optionType), [
    'cloud-r2',
    'fsl-v2-r2',
    'direct-server-mgt',
    'worker',
  ]);
  assert.ok(candidates.every(item => item.source === 'gdflix-first-party-script'));
});

test('extracts inline published URLs without evaluating provider JavaScript', () => {
  const html = [
    '<script>const instantDownload = "https://instant.example/dl/movie.mkv";</script>',
    '<script src="/assets/download.js"></script>',
    '<script type="application/json">{"url":"https://ignored.example/movie.mkv"}</script>',
  ].join('');

  const candidates = extractGdflixInlineScriptCandidates(html, 'https://gdflix.example/file/sample');
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].optionType, 'instant');
  assert.equal(candidates[0].href, 'https://instant.example/dl/movie.mkv');
});
