'use strict';

/**
 * Built-in primary and secondary Telegram channel IDs (positive MTProto channel IDs,
 * without the Bot API `-100` prefix).
 */
const DEFAULT_ACC1_CHANNELS = [
  2121685058, 1460307412, 3854487392, 3649684713,
  2676653332, 4234578006, 3619204173, 2785355990,
  3374719986, 2271910467, 3927502894, 3354192797,
  3579217190, 3952255152, 2640824484, 4355201143,
  2252012526, 4372491493, 3881216988, 4430701213,
];

const DEFAULT_ACC2_CHANNELS = [
  3891693982, 3967038425, 4338151063, 3756853704,
  2527964888, 3726186044, 3343698175, 3969393145,
  3082945471, 3059521452, 3055056854, 2271910467,
  2450674815, 3525397380, 1938120386, 2315546515,
  2534024342, 2178445230, 3902323266, 3221104139,
  3834971910, 3426472755, 1688511757, 3943432706,
  3167107720,
];

/**
 * Normalize a Telegram channel identifier into the positive integer ID expected
 * by scrape_api.js (`-100${channelId}` MTProto peer format).
 *
 * Accepts:
 *  - Positive channel ID: `2121685058`
 *  - Bot API / Web `-100` ID: `-1002121685058`
 *  - Unsigned `100` prefix (Bot/Web ID pasted without `-`): `1002395554043` (12–14 digits starting with `100`)
 *  - Private message link: `https://t.me/c/2121685058/42` or `t.me/c/2121685058`
 *
 * Returns null if the token is empty or invalid.
 */
function normalizeChannelId(raw) {
  let s = String(raw ?? '').trim();
  if (!s) return null;

  const tgLinkMatch = s.match(/(?:https?:\/\/)?(?:t\.me|telegram\.me)\/c\/(\d+)(?:\/\d+)?/i);
  if (tgLinkMatch) {
    s = tgLinkMatch[1];
  } else if (/^-100\d+$/.test(s)) {
    s = s.slice(4);
  } else if (/^100\d{9,11}$/.test(s)) {
    // Channels extracted without '-' keep the '100' peer prefix (12–14 digits total).
    s = s.slice(3);
  }

  if (!/^\d+$/.test(s)) return null;
  const num = Number(s);
  if (!Number.isSafeInteger(num) || num <= 0) return null;
  return num;
}

/**
 * Parse a comma/whitespace-separated list of channel IDs or private `t.me/c/...` links,
 * returning deduplicated normalized numeric IDs alongside any rejected tokens.
 */
function parseChannelIdList(raw) {
  const tokens = Array.isArray(raw)
    ? raw.map(v => String(v ?? '').trim()).filter(Boolean)
    : String(raw ?? '').split(/[\s,]+/).map(v => v.trim()).filter(Boolean);

  const ids = [];
  const seen = new Set();
  const invalid = [];

  for (const token of tokens) {
    const normalized = normalizeChannelId(token);
    if (normalized === null) {
      invalid.push(token);
      continue;
    }
    if (!seen.has(normalized)) {
      seen.add(normalized);
      ids.push(normalized);
    }
  }

  return { ids, invalid };
}

/**
 * Resolve configured channel IDs for Account 1 or Account 2 from env,
 * seeding Account 1 from DEFAULT_ACC1_CHANNELS if TG_CHANNELS_1 is unset.
 */
function resolveAccountChannelList(account, env = process.env, { fallbackAcc2ToDefaults = false } = {}) {
  const key = Number(account) === 2 ? 'TG_CHANNELS_2' : 'TG_CHANNELS_1';
  const rawEnv = String(env[key] || '').trim();
  if (rawEnv) {
    return parseChannelIdList(rawEnv);
  }
  if (Number(account) === 2) {
    return {
      ids: fallbackAcc2ToDefaults ? [...DEFAULT_ACC2_CHANNELS] : [],
      invalid: [],
    };
  }
  return { ids: [...DEFAULT_ACC1_CHANNELS], invalid: [] };
}

/**
 * Merge newly added channel IDs onto an account's base list without dropping
 * existing IDs (preserving DEFAULT_ACC1_CHANNELS when TG_CHANNELS_1 was unset).
 */
function mergeChannelIds(existingIds, additionsRaw) {
  const parsed = parseChannelIdList(additionsRaw);
  const merged = [];
  const seen = new Set();

  for (const id of existingIds) {
    const n = normalizeChannelId(id);
    if (n !== null && !seen.has(n)) {
      seen.add(n);
      merged.push(n);
    }
  }

  const added = [];
  const alreadyPresent = [];
  for (const id of parsed.ids) {
    if (seen.has(id)) {
      alreadyPresent.push(id);
    } else {
      seen.add(id);
      merged.push(id);
      added.push(id);
    }
  }

  return {
    merged,
    added,
    alreadyPresent,
    invalid: parsed.invalid,
  };
}

module.exports = {
  DEFAULT_ACC1_CHANNELS,
  DEFAULT_ACC2_CHANNELS,
  normalizeChannelId,
  parseChannelIdList,
  resolveAccountChannelList,
  mergeChannelIds,
};
