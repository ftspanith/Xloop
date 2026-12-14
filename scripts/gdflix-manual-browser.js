'use strict';

// Optional local-only manual browser handoff for GDFlix pages.
// This is intentionally not used by the hosted resolver API.
const readline = require('node:readline/promises');
const process = require('node:process');
const {
  createDownloadLinkResolver,
  extractDownloadOptions,
  isHostWithinAnyDomain,
} = require('../utils/download-link-resolver');
const {
  extractProviderControlDiagnostics,
  safeActionUrl,
} = require('../utils/gdflix-control-diagnostics');

function parseHttpsUrl(rawValue, label) {
  let parsed;
  try {
    parsed = new URL(String(rawValue || '').trim());
  } catch (_) {
    throw new Error(label + ' must be a valid URL.');
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new Error(label + ' must be a credential-free HTTPS URL.');
  }
  parsed.hash = '';
  return parsed;
}

function validateSourceUrl(rawValue, baseDomains) {
  const parsed = parseHttpsUrl(rawValue, 'GDFlix source');
  if (!isHostWithinAnyDomain(parsed.hostname, baseDomains)) {
    throw new Error('Source host is not in GDFLIX_BASE_DOMAINS.');
  }
  return parsed.href;
}

function validateNavigatedUrl(rawValue, baseDomains, intermediateDomains) {
  const parsed = parseHttpsUrl(rawValue, 'Browser page');
  const allowed = [...(baseDomains || []), ...(intermediateDomains || [])];
  if (!isHostWithinAnyDomain(parsed.hostname, allowed)) {
    throw new Error('The browser navigated outside the configured GDFlix/provider domains; refusing to inspect that page.');
  }
  return parsed.href;
}

function validateBrowserUrl(rawValue) {
  const parsed = parseHttpsUrlForBrowser(rawValue);
  const host = parsed.hostname.toLowerCase();
  if (parsed.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(host)) {
    throw new Error('PUPPETEER_BROWSER_URL must be a local HTTP debugging endpoint bound to loopback.');
  }
  return parsed.origin;
}

function parseHttpsUrlForBrowser(rawValue) {
  let parsed;
  try {
    parsed = new URL(String(rawValue || '').trim());
  } catch (_) {
    throw new Error('PUPPETEER_BROWSER_URL must be a valid local URL.');
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('PUPPETEER_BROWSER_URL must not contain credentials, query parameters, or a fragment.');
  }
  return parsed;
}

function buildLaunchOptions(env = process.env) {
  const launchOptions = {
    headless: false,
    defaultViewport: null,
  };
  const executablePath = String(env.PUPPETEER_EXECUTABLE_PATH || '').trim();
  if (executablePath) launchOptions.executablePath = executablePath;

  // Opt-in only: keep Chromium's sandbox enabled by default.
  if (env.PUPPETEER_NO_SANDBOX === '1') launchOptions.args = ['--no-sandbox'];
  return launchOptions;
}

async function runManualBrowser(sourceUrl, dependencies = {}) {
  const resolver = dependencies.resolver || createDownloadLinkResolver();
  const normalizedSource = validateSourceUrl(sourceUrl, resolver.baseDomains);
  const env = dependencies.env || process.env;
  const input = dependencies.input || process.stdin;
  const output = dependencies.output || process.stdout;
  if (!input.isTTY && !dependencies.allowNonTtyPrompt) {
    throw new Error('Manual browser mode needs an interactive terminal (TTY).');
  }

  let puppeteer = dependencies.puppeteer;
  if (!puppeteer) {
    try {
      // Load Puppeteer only when this explicit local command is run.
      puppeteer = require('puppeteer');
    } catch (cause) {
      const error = new Error(
        'Puppeteer is not available. Install the project dependencies and set PUPPETEER_EXECUTABLE_PATH to an installed Chrome/Chromium binary.'
      );
      error.cause = cause;
      throw error;
    }
  }

  let browser;
  let page;
  let ownsBrowser = false;
  let prompt;
  try {
    const browserUrl = String(env.PUPPETEER_BROWSER_URL || '').trim();
    if (browserUrl) {
      browser = await puppeteer.connect({ browserURL: validateBrowserUrl(browserUrl) });
    } else {
      browser = await puppeteer.launch(buildLaunchOptions(env));
      ownsBrowser = true;
    }
    page = await browser.newPage();
    page.setDefaultNavigationTimeout(60_000);
    const response = await page.goto(normalizedSource, {
      waitUntil: 'domcontentloaded',
      timeout: 60_000,
    });

    output.write('\nGDFlix page opened in the local browser.\n');
    output.write('Complete any normal verification manually in that window.\n');
    output.write('When the page is accessible, return here and press Enter.\n');
    output.write('No CAPTCHA solver, stealth plugin, proxy rotation, or access-control bypass is used.\n\n');

    prompt = readline.createInterface({ input, output });
    await prompt.question('Press Enter after manual verification: ');

    const pageUrl = validateNavigatedUrl(
      page.url(),
      resolver.baseDomains,
      resolver.intermediateDomains
    );
    const html = await page.content();
    const options = extractDownloadOptions(html, pageUrl);
    const providerControls = extractProviderControlDiagnostics(html, pageUrl);

    const result = {
      sourceUrl: normalizedSource,
      pageUrl,
      httpStatus: response ? response.status() : null,
      options: options.map(option => ({
        type: option.optionType,
        label: option.label,
        url: option.href,
      })),
      // Safe structural metadata only; field values and query values are redacted.
      providerControls,
    };

    if (!result.options.length) {
      output.write('\nNo supported Cloud / Fast DL / Instant DL / Index options were found.\n');
      output.write('The page may still be showing a challenge, require sign-in, or use a changed layout.\n');
    } else {
      output.write('\nDetected options (query values are redacted):\n');
      for (const option of result.options) {
        output.write('- ' + option.type.toUpperCase() + ' — ' + option.label + '\n');
        output.write('  ' + safeActionUrl(option.url, pageUrl) + '\n');
      }
    }

    output.write('\nNamed provider control diagnostics (no values or signed query data):\n');
    if (!providerControls.length) {
      output.write('No exact Cloud Download R2 / FSL V2 R2 / Direct Server MGT controls were found in the accessible DOM.\n');
    } else {
      output.write(JSON.stringify(providerControls, null, 2) + '\n');
    }

    return result;
  } finally {
    if (prompt) prompt.close();
    if (page) await page.close().catch(() => {});
    if (browser) {
      if (ownsBrowser) await browser.close().catch(() => {});
      else if (typeof browser.disconnect === 'function') browser.disconnect();
    }
  }
}

if (require.main === module) {
  const sourceUrl = process.argv[2];
  if (!sourceUrl) {
    process.stderr.write('Usage: npm run gdflix:manual-browser -- https://gdflix.vip/file/ID\n');
    process.exitCode = 2;
  } else {
    runManualBrowser(sourceUrl).catch(error => {
      process.stderr.write('Manual browser failed: ' + (error.message || String(error)) + '\n');
      process.exitCode = 1;
    });
  }
}

module.exports = {
  validateSourceUrl,
  validateNavigatedUrl,
  validateBrowserUrl,
  buildLaunchOptions,
  runManualBrowser,
};
