'use strict';

const GPLINKS_FLOW_HOSTS = Object.freeze([
  'gplinks.co',
  'fakepe.com',
  'rajcet.com',
]);

function normalizeHost(value) {
  return String(value || '').toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
}

function isGplinksFlowHost(value) {
  const host = normalizeHost(value);
  return GPLINKS_FLOW_HOSTS.some(root => host === root || host.endsWith('.' + root));
}

function boundedStepCount(value) {
  const count = Number.parseInt(value, 10);
  return Number.isFinite(count) && count > 0 && count <= 50 ? count : 0;
}

/**
 * Detects the GPLinks/FakePE step state without retaining its nonce, visitor ID,
 * cookies, or other session values. The userscript's advance endpoint expects
 * synthetic ad-impression counters; XLOOP deliberately does not submit those.
 */
function inspectGplinksStepFlow(rawUrl, html) {
  let host = '';
  try { host = normalizeHost(new URL(rawUrl).hostname); } catch (_) { return null; }
  if (!isGplinksFlowHost(host)) return null;

  const source = String(html || '');
  if (!/gpfConfig/i.test(source)) return null;

  const nonceMatch = source.match(/\bnonce\s*[:=]\s*['"]([^'"]{4,512})['"]/i);
  const stepsMatch = source.match(/\bsteps\s*[:=]\s*['"]?(\d{1,2})['"]?/i);
  const steps = boundedStepCount(stepsMatch && stepsMatch[1]);
  if (!nonceMatch || !steps) return null;

  return {
    provider: 'gplinks',
    host,
    requiresStepFlow: true,
    stepCount: steps,
    estimatedWaitSeconds: Math.min(1500, steps * 30),
  };
}

/**
 * Runs inside the provider page's browser context. It intentionally returns
 * only non-secret state; never returns the nonce or cookie values to Node.
 */
function inspectGplinksRuntimeInPage() {
  try {
    const host = String(window.location.hostname || '').toLowerCase().replace(/^www\./, '');
    const allowed = ['gplinks.co', 'fakepe.com', 'rajcet.com'];
    if (!allowed.some(root => host === root || host.endsWith('.' + root))) return null;

    const config = window.gpfConfig;
    if (!config || typeof config !== 'object' || !config.nonce) return null;
    const steps = Number.parseInt(config.steps, 10);
    if (!Number.isFinite(steps) || steps < 1 || steps > 50) return null;

    return {
      provider: 'gplinks',
      host,
      requiresStepFlow: true,
      stepCount: steps,
      estimatedWaitSeconds: Math.min(1500, steps * 30),
    };
  } catch (_) {
    return null;
  }
}

function createGplinksStepInteractionError(info = {}) {
  const steps = boundedStepCount(info.stepCount);
  const wait = Math.min(1500, steps * 30);
  const error = new Error(
    'GPLinks requires its own timed, site-managed step flow. Open the original provider page and complete its required steps there. XLOOP does not submit synthetic ad-impression counts or erase provider cookies.'
  );
  error.code = 'PROVIDER_INTERACTION_REQUIRED';
  error.provider = 'gplinks';
  error.reason = 'GPLINKS_STEP_FLOW_REQUIRED';
  if (steps) error.requiredSteps = steps;
  if (wait) error.estimatedWaitSeconds = wait;
  error.diagnostics = {
    provider: 'gplinks',
    reason: 'GPLINKS_STEP_FLOW_REQUIRED',
    ...(steps ? { requiredSteps: steps } : {}),
    ...(wait ? { estimatedWaitSeconds: wait } : {}),
  };
  return error;
}

module.exports = {
  GPLINKS_FLOW_HOSTS,
  isGplinksFlowHost,
  inspectGplinksStepFlow,
  inspectGplinksRuntimeInPage,
  createGplinksStepInteractionError,
};
