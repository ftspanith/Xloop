'use strict';

const crypto = require('node:crypto');

const MAX_BODY_BYTES = 1024 * 1024;

function safeSecretMatch(provided, expected) {
  if (typeof provided !== 'string' || !expected) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
}

function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
  if (req && req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    return Promise.resolve(req.body);
  }
  if (req && typeof req.body === 'string') {
    try {
      const parsed = JSON.parse(req.body);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return Promise.reject(Object.assign(new Error('Invalid Telegram update'), { statusCode: 400 }));
      }
      return Promise.resolve(parsed);
    } catch {
      return Promise.reject(Object.assign(new Error('Invalid JSON body'), { statusCode: 400 }));
    }
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(Object.assign(new Error('Request body too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
          throw Object.assign(new Error('Invalid Telegram update'), { statusCode: 400 });
        }
        resolve(value);
      } catch (error) {
        reject(error.statusCode ? error : Object.assign(new Error('Invalid JSON body'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

module.exports = { safeSecretMatch, readJsonBody, MAX_BODY_BYTES };
