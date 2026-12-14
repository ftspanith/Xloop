'use strict';

// One-pass diagnostic only: fetch each public file page and probe its
// advertised Cloud/Instant/Fast options with a bounded Range request.
// Does not execute page JavaScript, submit forms, solve challenges or
// download complete media files. Signed URLs are never printed.

const {
  extractDownloadOptions,
  probeFinalDownloadUrl,
} = require('../utils/download-link-resolver');

const samples = [
  { label: 'Scene 4K SDR 16.94GB', id: 'bXa8nJQnxOj9Vkc', url: 'https://gdflix.vip/file/bXa8nJQnxOj9Vkc' },
  { label: 'Scene 4K SDR 7.54GB', id: 'kfNQE6xg7seuQ5J', url: 'https://gdflix.vip/file/kfNQE6xg7seuQ5J' },
  { label: 'Scene 4K DVHDR 10.98GB', id: '5pYgsu7XHOukA79', url: 'https://gdflix.vip/file/5pYgsu7XHOukA79' },
  { label: 'AK47 4K 16.89GB', id: 'eAL1iQ4LQJ2kQFi', url: 'https://gdflix.vip/file/eAL1iQ4LQJ2kQFi' },
  { label: 'AK47 1080p AVC 5.73GB', id: 'Sa6uKl11dg9ia2o', url: 'https://gdflix.vip/file/Sa6uKl11dg9ia2o' },
  { label: 'AK47 1080p HEVC 3.33GB', id: 'jP2P4MiU6H5UzEO', url: 'https://gdflix.vip/file/jP2P4MiU6H5UzEO' },
];

const MAX_PAGE_BYTES = 1_500_000;
const PAGE_TIMEOUT_MS = 12_000;

function safeHost(raw) {
  try { return new URL(raw).hostname; } catch (_) { return 'invalid-host'; }
}

function safeReason(error) {
  return String(error && (error.code || error.message) || 'unknown-error')
    .replace(/[^a-zA-Z0-9_.-]/g, '_')
    .slice(0, 80);
}

async function fetchPage(url) {
  const response = await fetch(url, {
    method: 'GET',
    redirect: 'follow',
    headers: {
      'user-agent': 'Mozilla/5.0 (compatible; XloopLiveLinkDiagnostics/1.0)',
      accept: 'text/html,application/xhtml+xml',
    },
    signal: AbortSignal.timeout(PAGE_TIMEOUT_MS),
  });
  const contentType = response.headers.get('content-type') || '';
  if (!response.ok) {
    return { ok: false, reason: 'HTTP_' + response.status, finalUrl: response.url, contentType };
  }
  if (!/text\/html|application\/xhtml\+xml/i.test(contentType)) {
    return { ok: false, reason: 'NON_HTML_RESPONSE', finalUrl: response.url, contentType };
  }
  const length = Number(response.headers.get('content-length') || 0);
  if (length > MAX_PAGE_BYTES) {
    return { ok: false, reason: 'PAGE_TOO_LARGE', finalUrl: response.url, contentType };
  }
  const body = await response.text();
  if (Buffer.byteLength(body, 'utf8') > MAX_PAGE_BYTES) {
    return { ok: false, reason: 'PAGE_TOO_LARGE', finalUrl: response.url, contentType };
  }
  return { ok: true, body, finalUrl: response.url, status: response.status, contentType };
}

async function main() {
  const report = [];

  for (const sample of samples) {
    const row = {
      id: sample.id,
      label: sample.label,
      page: 'not_checked',
      pageStatus: null,
      pageHost: null,
      options: [],
      outcome: 'unverified',
    };

    try {
      const page = await fetchPage(sample.url);
      row.page = page.ok ? 'reachable' : page.reason;
      row.pageStatus = page.status || null;
      row.pageHost = safeHost(page.finalUrl || sample.url);

      if (!page.ok) {
        report.push(row);
        console.log('[GDFLIX_CHECK] ' + JSON.stringify(row));
        continue;
      }

      const candidates = extractDownloadOptions(page.body, page.finalUrl);
      const ordered = candidates.slice().sort((a, b) => {
        const rank = { cloud: 0, fast: 1, instant: 2 };
        return (rank[a.optionType] ?? 9) - (rank[b.optionType] ?? 9);
      });

      for (const candidate of ordered) {
        const candidateRow = {
          type: candidate.optionType,
          host: safeHost(candidate.href),
          result: 'unverified',
        };

        try {
          const probe = await probeFinalDownloadUrl(candidate.href, { maxRedirects: 5 });
          candidateRow.result = probe.ok ? 'verified_file_response' : (probe.reason || 'not_a_file_response');
          candidateRow.finalHost = probe.host || (probe.resolvedUrl ? safeHost(probe.resolvedUrl) : undefined);
          candidateRow.httpStatus = probe.statusCode || undefined;
          if (probe.ok) row.outcome = 'verified';
        } catch (error) {
          candidateRow.result = safeReason(error);
        }

        row.options.push(candidateRow);
      }

      if (row.outcome !== 'verified') {
        row.outcome = ordered.length ? 'no_verified_file_option' : 'no_supported_options_found';
      }
    } catch (error) {
      row.page = safeReason(error);
      row.outcome = 'page_fetch_failed';
    }

    report.push(row);
    console.log('[GDFLIX_CHECK] ' + JSON.stringify(row));
  }

  const totals = report.reduce((acc, row) => {
    acc[row.outcome] = (acc[row.outcome] || 0) + 1;
    return acc;
  }, {});
  console.log('[GDFLIX_SUMMARY] ' + JSON.stringify({ checked: report.length, outcomes: totals }));
}

main().catch(error => {
  console.error('[GDFLIX_FATAL] ' + safeReason(error));
  process.exitCode = 1;
});
