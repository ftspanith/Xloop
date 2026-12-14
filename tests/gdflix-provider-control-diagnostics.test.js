'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  extractProviderControlDiagnostics,
  safeActionUrl,
} = require('../utils/gdflix-control-diagnostics');

const fixture = fs.readFileSync(
  path.join(__dirname, 'fixtures', 'gdflix', 'provider-controls.synthetic.html'),
  'utf8'
);

test('diagnostics identify the three named controls in a synthetic fixture without assuming their provider implementation', () => {
  const controls = extractProviderControlDiagnostics(
    fixture,
    'https://new11.gdflix.io/file/sample'
  );

  assert.deepEqual(controls.map(item => item.id), [
    'cloud-download-r2',
    'fsl-v2-r2',
    'direct-server-mgt',
  ]);
  assert.equal(controls[0].form.method, 'POST');
  assert.equal(controls[0].form.enctype, 'multipart/form-data');
  assert.deepEqual(controls[0].form.fields.map(field => field.name), [
    'csrf_token',
    'provider_key',
    'choice',
  ]);
  assert.equal(controls[1].element.onclickCalls.includes('startSyntheticFsl'), true);
  assert.equal(controls[2].element.href, 'https://new11.gdflix.io/fixture/direct-route?token=[redacted]');
  assert.equal(controls[2].form, null);
});

test('diagnostics expose field names and shape but never expose hidden values or query values', () => {
  const controls = extractProviderControlDiagnostics(
    fixture,
    'https://new11.gdflix.io/file/sample'
  );
  const serialized = JSON.stringify(controls);

  for (const secret of [
    'synthetic-secret-cloud',
    'synthetic-key-cloud',
    'synthetic-secret-fsl',
    'synthetic-secret-direct',
    'not-for-output',
  ]) {
    assert.equal(serialized.includes(secret), false, secret + ' must be redacted');
  }

  assert.match(serialized, /csrf_token/);
  assert.match(serialized, /provider_key/);
  assert.match(serialized, /action_token/);
  assert.match(serialized, /valuePresent/);
});

test('unrelated controls and near-match labels are not classified as one of the three named options', () => {
  const html = [
    '<button>Cloud Download</button>',
    '<button>FSL V2 R20</button>',
    '<a href="/direct">Direct Server Management</a>',
    '<button>Fast DL</button>',
  ].join('');
  assert.deepEqual(
    extractProviderControlDiagnostics(html, 'https://new11.gdflix.io/file/sample'),
    []
  );
});

test('safe action URL keeps route and parameter names while redacting values', () => {
  assert.equal(
    safeActionUrl('/download?key=secret&mode=2', 'https://new11.gdflix.io/file/sample'),
    'https://new11.gdflix.io/download?key=[redacted]&mode=[redacted]'
  );
  assert.equal(
    safeActionUrl('javascript:runProvider()', 'https://new11.gdflix.io/file/sample'),
    '[non-http-action:javascript:]'
  );
});
