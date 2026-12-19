'use strict';

// Read-only DriveNext browser observer. No clicks, protected POSTs, or challenge solving.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const ORIGIN = 'https://dl1.drivenext.cfd';

function validateShareId(value) {
  const id = String(value || '').trim();
  if (!/^[A-Za-z0-9_-]{4,64}$/.test(id)) throw new TypeError('Invalid DriveNext share ID.');
  return id;
}
function safeUrl(raw) {
  try {
    const u = new URL(String(raw));
    return {
      host: u.hostname,
      path: u.pathname.replace(/^\/dl\/[^/]+/i, '/dl/[share-id]'),
      queryKeys: [...u.searchParams.keys()].sort(),
    };
  } catch (_) { return { invalidUrl: true }; }
}
function requestPolicy(raw, method) {
  let u;
  try { u = new URL(String(raw)); } catch (_) { return { allow: false, reason: 'invalid-url' }; }
  const m = String(method || 'GET').toUpperCase();
  if (u.hostname === 'challenges.cloudflare.com' || /\/cdn-cgi\/challenge-platform(?:\/|$)/i.test(u.pathname)) {
    return { allow: false, reason: 'cloudflare-challenge-flow-not-automated' };
  }
  if (u.origin !== ORIGIN) return { allow: false, reason: 'off-origin-blocked' };
  if (/^\/resource\/ads\.js$/i.test(u.pathname)) return { allow: false, reason: 'ads-script-excluded' };
  if (/^\/dl\/generate_link\.php$/i.test(u.pathname)) return { allow: false, reason: 'generate-action-blocked' };
  if (!['GET', 'HEAD'].includes(m)) return { allow: false, reason: 'non-read-only-method-blocked' };
  return { allow: true, reason: 'same-origin-read-only' };
}
function summarizeJson(body) {
  try {
    const x = JSON.parse(String(body || ''));
    if (!x || typeof x !== 'object' || Array.isArray(x)) return { json: true, type: Array.isArray(x) ? 'array' : typeof x };
    const keys = Object.keys(x).sort();
    return {
      json: true,
      keys,
      status: typeof x.status === 'string' ? x.status.slice(0, 60) : undefined,
      success: typeof x.success === 'boolean' ? x.success : undefined,
      destinationFields: keys.filter(k => /^(url|link|download_url|downloadUrl|direct_url|directUrl|zipdisk_url|zipdiskUrl)$/i.test(k)),
      destinationValuesOmitted: true,
    };
  } catch (_) { return { json: false, bytes: Buffer.byteLength(String(body || '')) }; }
}
function validateDebugUrl(raw) {
  const u = new URL(String(raw || ''));
  if (u.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(u.hostname.toLowerCase())
      || u.username || u.password || u.search || u.hash) throw new Error('Browser debug URL must be loopback HTTP only.');
  return u.origin;
}
async function openBrowser(puppeteer, env) {
  if (env.PUPPETEER_BROWSER_URL) {
    return { browser: await puppeteer.connect({ browserURL: validateDebugUrl(env.PUPPETEER_BROWSER_URL) }), owned: false };
  }
  const opts = { headless: env.PUPPETEER_HEADLESS !== '0', defaultViewport: { width: 1365, height: 900 } };
  const explicit = String(env.PUPPETEER_EXECUTABLE_PATH || '').trim();
  if (explicit) {
    if (!fs.existsSync(explicit)) throw new Error('PUPPETEER_EXECUTABLE_PATH does not exist.');
    opts.executablePath = explicit;
  } else {
    let binary = '';
    try { binary = await puppeteer.executablePath(); } catch (_) {
      // Puppeteer's bundled Chrome-for-Testing download is not available on
      // Android/Termux. An installed Termux Chromium can be supplied explicitly.
    }
    if (!binary || !fs.existsSync(binary)) {
      throw new Error('No compatible browser binary. On Termux, install Chromium from the X11 repo and set PUPPETEER_EXECUTABLE_PATH to its executable, or use a loopback PUPPETEER_BROWSER_URL.');
    }
    opts.executablePath = binary;
  }
  if (env.PUPPETEER_NO_SANDBOX === '1') opts.args = ['--no-sandbox'];
  return { browser: await puppeteer.launch(opts), owned: true };
}
async function inspect(browser, id, index, waitMs) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  const source = ORIGIN + '/dl/' + id;
  const reqs = [];
  const byRequest = new Map();
  const cookieNames = new Set();
  const pending = new Set();
  let cfChallenge = false;
  let navStatus = null;
  let navError = '';
  await page.setRequestInterception(true);
  page.on('request', async req => {
    const policy = requestPolicy(req.url(), req.method());
    const rec = { method: req.method(), type: req.resourceType(), url: safeUrl(req.url()), action: policy.allow ? 'allowed' : 'blocked', reason: policy.reason, redirectHops: req.redirectChain().length };
    reqs.push(rec); byRequest.set(req, rec);
    try { if (policy.allow) await req.continue(); else await req.abort('blockedbyclient'); }
    catch (_) { rec.interceptionError = true; }
  });
  page.on('response', response => {
    const task = (async () => {
      const req = response.request();
      const rec = byRequest.get(req);
      const h = response.headers();
      if (rec) {
        rec.status = response.status();
        rec.contentType = String(h['content-type'] || '').split(';')[0];
        rec.cfMitigatedChallenge = String(h['cf-mitigated'] || '').toLowerCase() === 'challenge';
        rec.cfRayPresent = Boolean(h['cf-ray']);
        if (h.location) rec.location = safeUrl(new URL(h.location, req.url()).href);
      }
      if (String(h['cf-mitigated'] || '').toLowerCase() === 'challenge') cfChallenge = true;
      for (const c of (Array.isArray(h['set-cookie']) ? h['set-cookie'] : h['set-cookie'] ? [h['set-cookie']] : [])) {
        const name = String(c).split(';', 1)[0].split('=', 1)[0].trim();
        if (name) cookieNames.add(name);
      }
      if (req.url().split('?')[0].endsWith('/dl/zipdisk_request.php')) {
        try { if (rec) rec.json = summarizeJson(await response.text()); }
        catch (_) { if (rec) rec.json = { readable: false }; }
      }
    })().catch(() => {});
    pending.add(task); task.finally(() => pending.delete(task));
  });
  page.on('requestfailed', req => {
    const rec = byRequest.get(req);
    if (rec) rec.failure = String((req.failure() || {}).errorText || 'failed').slice(0, 90);
  });
  await page.evaluateOnNewDocument(() => {
    const snapshots = []; let previous = '';
    const capture = () => {
      const state = {};
      for (const id of ['genWait', 'genBtn', 'adblockNotice', 'genResult']) {
        const el = document.getElementById(id);
        state[id] = el ? { display: getComputedStyle(el).display, text: String(el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 100) } : null;
      }
      const value = JSON.stringify(state);
      if (value !== previous && snapshots.length < 25) { snapshots.push(state); previous = value; }
    };
    new MutationObserver(capture).observe(document, { subtree: true, childList: true, attributes: true, characterData: true, attributeFilter: ['style', 'class', 'hidden'] });
    document.addEventListener('DOMContentLoaded', capture, { once: true });
    Object.defineProperty(window, '__xloopAudit', { value: snapshots });
    capture();
  });
  try {
    const response = await page.goto(source, { waitUntil: 'domcontentloaded', timeout: 40000 });
    navStatus = response ? response.status() : null;
  } catch (e) { navError = e && e.name || 'navigation-error'; }
  await new Promise(resolve => setTimeout(resolve, waitMs));
  let dom = {};
  try {
    dom = await page.evaluate(() => {
      const text = String(document.body?.innerText || '').replace(/\s+/g, ' ').trim();
      const title = String(document.title || '').slice(0, 240);
      const file = String(document.querySelector('.dl-file-name')?.textContent || '').trim().slice(0, 240);
      const size = (text.match(/File Size\s+(.{1,60}?)(?:\s+File Type|$)/i) || [,''])[1].trim();
      const type = (text.match(/File Type\s+(.{1,80}?)(?:\s+Share Date|$)/i) || [,''])[1].trim();
      const marks = ['Just a moment', 'Checking your browser', 'Verify you are human', 'Attention Required', 'Cloudflare'];
      const controls = {};
      for (const id of ['genWait', 'genBtn', 'adblockNotice', 'genResult']) {
        const el = document.getElementById(id);
        controls[id] = el ? { exists: true, display: getComputedStyle(el).display, disabled: !!el.disabled, text: String(el.innerText || '').trim().slice(0, 120) } : { exists: false };
      }
      return { title, file, size, type, challengeText: marks.filter(m => (text + ' ' + title).toLowerCase().includes(m.toLowerCase())), controls, mutations: (window.__xloopAudit || []).slice(-12) };
    });
  } catch (_) { dom = { evaluationFailed: true }; }
  try { for (const c of await context.cookies(source)) if (c.name) cookieNames.add(c.name); } catch (_) {}
  await Promise.all([...pending]);
  const zip = reqs.find(r => r.url.path === '/dl/zipdisk_request.php') || null;
  const result = {
    sample: 'sample-' + String(index).padStart(2, '0'),
    source: safeUrl(source), finalPage: safeUrl(page.url()), mainStatus: navStatus, navigationError: navError || undefined,
    cloudflare: { challengeHeader: cfChallenge, challengeText: dom.challengeText || [], challengeFlowRequestsBlocked: reqs.filter(r => r.reason === 'cloudflare-challenge-flow-not-automated').length },
    metadata: { title: dom.title || '', filename: dom.file || '', size: dom.size || '', contentType: dom.type || '' },
    controls: dom.controls || {}, mutations: dom.mutations || [],
    zipdiskPreparation: zip ? { observed: true, method: zip.method, status: zip.status || null, contentType: zip.contentType || '', json: zip.json || null } : { observed: false },
    safety: { adsScriptExcluded: reqs.some(r => r.url.path === '/resource/ads.js' && r.action === 'blocked'), generatePostBlocked: reqs.some(r => r.url.path === '/dl/generate_link.php' && r.action === 'blocked'), noControlsClicked: true, cookieNames: [...cookieNames].sort(), cookieValuesRecorded: false },
    requests: reqs,
  };
  await context.close().catch(() => {});
  return result;
}
async function main(ids = process.argv.slice(2), env = process.env) {
  ids = ids.map(validateShareId);
  if (!ids.length || ids.length > 20) throw new Error('Pass between 1 and 20 DriveNext share IDs.');
  let puppeteer;
  try { puppeteer = require('puppeteer'); } catch (_) { throw new Error('Puppeteer package missing; run npm ci --ignore-scripts.'); }
  const session = await openBrowser(puppeteer, env);
  const browser = session.browser;
  const version = await browser.version().catch(() => 'unknown');
  const results = [];
  const waitMs = Math.max(1000, Math.min(8000, Number(env.DRIVENEXT_AUDIT_WAIT_MS) || 4000));
  try {
    for (let i = 0; i < ids.length; i += 1) {
      results.push(await inspect(browser, ids[i], i + 1, waitMs));
      if (i < ids.length - 1) await new Promise(resolve => setTimeout(resolve, 1200));
    }
  } finally {
    if (session.owned) await browser.close().catch(() => {});
    else if (browser.disconnect) browser.disconnect();
  }
  const report = { createdAt: new Date().toISOString(), browserVersion: version, mode: 'read-only-observation', protectedActionsSubmitted: false, challengeSolvingAttempted: false, samples: results };
  const output = path.join(os.homedir(), 'drivenext-browser-audit-' + Date.now() + '.json');
  fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
  process.stdout.write(JSON.stringify({ outputPath: output, report }, null, 2) + '\n');
}
if (require.main === module) main().catch(e => { process.stderr.write('DriveNext browser audit failed: ' + String(e.message || e) + '\n'); process.exitCode = 1; });
module.exports = { validateShareId, safeUrl, requestPolicy, summarizeJson, validateDebugUrl };
