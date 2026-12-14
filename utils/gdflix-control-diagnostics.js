'use strict';

const cheerio = require('cheerio');

const TARGET_CONTROLS = [
  { id: 'cloud-download-r2', label: 'Cloud Download R2', pattern: /\\bcloud\\s+download\\s+r2\\b/i },
  { id: 'fsl-v2-r2', label: 'FSL V2 R2', pattern: /\\bfsl\\s+v2\\s+r2\\b/i },
  { id: 'direct-server-mgt', label: 'Direct Server MGT', pattern: /\\bdirect\\s+server\\s+mgt\\b/i },
];

function compactText(value) {
  return String(value || '').replace(/\\s+/g, ' ').trim().slice(0, 180);
}

function safeActionUrl(rawValue, baseUrl) {
  const raw = String(rawValue || '').trim();
  if (!raw) return null;

  let parsed;
  try {
    parsed = new URL(raw, baseUrl);
  } catch (_) {
    return '[unparsed-action]';
  }

  if (!['http:', 'https:'].includes(parsed.protocol)) {
    return '[non-http-action:' + parsed.protocol.replace(/[^a-z0-9+.-]/gi, '') + ']';
  }

  // Keep the route and query parameter names useful for implementation, but
  // never print query values (which can contain signatures or one-time tokens).
  const queryNames = [...new Set([...parsed.searchParams.keys()])];
  const route = parsed.origin + parsed.pathname;
  return queryNames.length ? route + '?' + queryNames.map(name => encodeURIComponent(name) + '=[redacted]').join('&') : route;
}

function getCallNames(source) {
  const result = [];
  const seen = new Set();
  const ignored = new Set(['if', 'for', 'while', 'switch', 'catch', 'function']);
  const pattern = /(?:^|[^\\w$.])([A-Za-z_$][\\w$]*)\\s*\\(/g;
  for (const match of String(source || '').matchAll(pattern)) {
    const name = match[1];
    if (ignored.has(name) || seen.has(name)) continue;
    seen.add(name);
    result.push(name);
  }
  return result.slice(0, 12);
}

function describeForm(form, baseUrl, $) {
  if (!form || !form.length) return null;

  const fields = [];
  form.find('input, select, textarea, button').each((_, element) => {
    const field = $(element);
    const tag = String(element.tagName || '').toLowerCase();
    const type = String(field.attr('type') || tag).toLowerCase();
    const name = String(field.attr('name') || '').trim();
    if (!name && !['button', 'submit'].includes(type)) return;

    const rawValue = field.attr('value');
    const textValue = tag === 'textarea' ? field.text() : '';
    const value = rawValue === undefined ? textValue : rawValue;
    fields.push({
      tag,
      type,
      name: name || null,
      valuePresent: value !== undefined && value !== null && String(value).length > 0,
      valueLength: value === undefined || value === null ? 0 : String(value).length,
      required: field.is('[required]'),
      disabled: field.is('[disabled]'),
      checked: field.is(':checked'),
    });
  });

  const onsubmit = String(form.attr('onsubmit') || '');
  return {
    action: safeActionUrl(form.attr('action') || '', baseUrl),
    actionAttributePresent: form.attr('action') !== undefined,
    method: String(form.attr('method') || 'GET').toUpperCase(),
    enctype: String(form.attr('enctype') || 'application/x-www-form-urlencoded').toLowerCase(),
    target: form.attr('target') || null,
    onsubmitPresent: Boolean(onsubmit),
    onsubmitCalls: getCallNames(onsubmit),
    fields,
  };
}

/**
 * Inspect only the three named GDFlix controls in an already-accessible page.
 * This function is diagnostic-only: it does not run JavaScript, submit forms,
 * follow destinations, or expose input values or query-string values.
 */
function extractProviderControlDiagnostics(html, currentUrl) {
  const $ = cheerio.load(String(html || ''));
  const controls = [];
  const selector = 'a, button, input[type="submit"], input[type="button"], [role="button"]';

  $(selector).each((_, element) => {
    const node = $(element);
    const text = compactText([
      node.text(),
      node.attr('aria-label'),
      node.attr('title'),
      node.attr('name'),
      node.attr('id'),
      node.attr('value'),
      node.attr('data-server'),
      node.attr('data-type'),
    ].filter(Boolean).join(' '));

    const target = TARGET_CONTROLS.find(item => item.pattern.test(text));
    if (!target) return;

    const form = node.closest('form');
    const onclick = String(node.attr('onclick') || '');
    const formAction = node.attr('formaction');
    const href = node.attr('href');
    const attrs = {};
    for (const name of ['type', 'name', 'id', 'class', 'data-action', 'data-server', 'data-type', 'data-method']) {
      const value = node.attr(name);
      if (value !== undefined) attrs[name] = compactText(value);
    }

    controls.push({
      id: target.id,
      expectedLabel: target.label,
      observedLabel: text,
      element: {
        tag: String(element.tagName || '').toLowerCase(),
        attributes: attrs,
        href: safeActionUrl(href || '', currentUrl),
        formaction: safeActionUrl(formAction || '', currentUrl),
        formmethod: node.attr('formmethod') ? String(node.attr('formmethod')).toUpperCase() : null,
        onclickPresent: Boolean(onclick),
        onclickCalls: getCallNames(onclick),
      },
      form: describeForm(form, currentUrl, $),
    });
  });

  return controls;
}

module.exports = {
  TARGET_CONTROLS,
  extractProviderControlDiagnostics,
  safeActionUrl,
};
