#!/usr/bin/env node
/**
 * scripts/manage-telegram-channels.js
 * -------------------------------------
 * Discover joined Telegram channels/supergroups (including private channels that
 * hide usernames or block forwarding) and manage TG_CHANNELS_1 / TG_CHANNELS_2
 * individually per account in .env.
 *
 * Usage:
 *   node scripts/manage-telegram-channels.js --account=1
 *   node scripts/manage-telegram-channels.js --account=2 --search=telugu
 *   node scripts/manage-telegram-channels.js --account=1 --pick
 *   node scripts/manage-telegram-channels.js --account=1 --add=2121685058,-1003854487392
 *   node scripts/manage-telegram-channels.js --account=2 --add=https://t.me/c/1234567890/5
 */
'use strict';

require('dotenv').config();

const fs = require('fs');
const path = require('path');
const readline = require('readline/promises');
const { stdin: input, stdout: output } = require('process');
const { TelegramClient } = require('telegram');
const { StringSession } = require('telegram/sessions');
const {
  resolveAccountChannelList,
  mergeChannelIds,
} = require('../utils/telegramChannels');
const {
  resolveSessionEnvKeys,
  upsertEnvVars,
} = require('./create-telegram-session');

const ROOT = path.resolve(__dirname, '..');
const ENV_PATH = path.join(ROOT, '.env');

function parseArgs(argv = process.argv.slice(2)) {
  const getArg = (name) => {
    const found = argv.find(a => a.startsWith(`--${name}=`));
    return found ? found.split('=').slice(1).join('=') : '';
  };
  const accountRaw = getArg('account') || getArg('profile') || '1';
  const account = Number.parseInt(accountRaw, 10);
  if (![1, 2].includes(account)) {
    throw new Error('Invalid --account value. Use --account=1 or --account=2.');
  }
  return {
    account,
    addRaw: getArg('add'),
    search: getArg('search').trim().toLowerCase(),
    pick: argv.includes('--pick'),
    listConfiguredOnly: argv.includes('--configured'),
    help: argv.includes('--help') || argv.includes('-h'),
  };
}

/**
 * Parse interactive index selections like `1,3,5-7` or `all-new` against listed dialogs.
 */
function parsePickSelection(rawInput, items) {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) return [];
  if (/^all[-_]?new$/i.test(trimmed)) {
    return items.filter(item => !item.configured).map(item => item.id);
  }

  const chosenIds = [];
  const seen = new Set();
  for (const part of trimmed.split(/[,\s]+/).filter(Boolean)) {
    const rangeMatch = part.match(/^(\d+)-(\d+)$/);
    if (rangeMatch) {
      const start = Number(rangeMatch[1]);
      const end = Number(rangeMatch[2]);
      if (start >= 1 && end >= start && end <= items.length) {
        for (let idx = start; idx <= end; idx++) {
          const item = items[idx - 1];
          if (item && !seen.has(item.id)) {
            seen.add(item.id);
            chosenIds.push(item.id);
          }
        }
        continue;
      }
    }

    if (/^\d+$/.test(part)) {
      const num = Number(part);
      // Numbers <= items.length select list rows; large integers are treated as raw channel IDs.
      if (num >= 1 && num <= items.length) {
        const item = items[num - 1];
        if (item && !seen.has(item.id)) {
          seen.add(item.id);
          chosenIds.push(item.id);
        }
        continue;
      }
    }
    chosenIds.push(part);
  }
  return chosenIds;
}

async function fetchAccountChannels(account, env = process.env) {
  const keys = resolveSessionEnvKeys(account);
  const apiId = Number(env[keys.apiIdKey] || '');
  const apiHash = String(env[keys.apiHashKey] || '').trim();
  const session = String(env[keys.sessionKey] || '').trim();

  if (!apiId || !apiHash || !session) {
    throw new Error(
      `Account ${account} is missing ${keys.apiIdKey}, ${keys.apiHashKey}, or ${keys.sessionKey} in .env.`
    );
  }

  const client = new TelegramClient(new StringSession(session), apiId, apiHash, {
    connectionRetries: 4,
  });
  client.setLogLevel('none');

  try {
    await client.connect();
    const authorized = await client.checkAuthorization();
    if (!authorized) {
      throw new Error(`Account ${account} session is not authorized. Run npm run tg:session${account === 1 ? ':acc1' : ''}.`);
    }

    const dialogs = await client.getDialogs({ limit: 500 });
    const channels = [];
    for (const dialog of dialogs) {
      const entity = dialog?.entity;
      if (!entity || entity.className !== 'Channel') continue;
      const idNum = Number(entity.id?.value ?? entity.id);
      if (!Number.isSafeInteger(idNum) || idNum <= 0) continue;

      channels.push({
        id: idNum,
        title: String(entity.title || dialog.title || `Channel ${idNum}`).trim(),
        username: entity.username ? `@${entity.username}` : '',
        isSupergroup: Boolean(entity.megagroup),
        noForwards: Boolean(entity.noforwards),
        unreadCount: Number(dialog.unreadCount || 0),
      });
    }

    channels.sort((a, b) => a.title.localeCompare(b.title));
    return channels;
  } finally {
    try { await client.disconnect(); } catch (_) {}
  }
}

function saveChannelsToEnv(account, mergedIds) {
  const keys = resolveSessionEnvKeys(account);
  const existingEnv = fs.existsSync(ENV_PATH) ? fs.readFileSync(ENV_PATH, 'utf8') : '';
  const updatedEnv = upsertEnvVars(existingEnv, {
    [keys.channelsKey]: mergedIds.join(','),
  });
  fs.writeFileSync(ENV_PATH, updatedEnv, 'utf8');
  return keys.channelsKey;
}

function applyChannelAdditions(account, rawAdditions) {
  const { ids: currentIds, invalid: existingInvalid } = resolveAccountChannelList(account);
  if (existingInvalid.length) {
    throw new Error(`Existing channel env contains invalid tokens: ${existingInvalid.join(', ')}`);
  }

  const result = mergeChannelIds(currentIds, rawAdditions);
  if (result.invalid.length) {
    throw new Error(`Invalid channel ID or link: ${result.invalid.join(', ')}`);
  }
  if (!result.added.length) {
    console.log(`\n[Account ${account}] No new channels added (${result.alreadyPresent.length} already configured; total ${result.merged.length}).`);
    return result;
  }

  const envKey = saveChannelsToEnv(account, result.merged);
  console.log(`\n[Account ${account}] Added ${result.added.length} channel(s) to ${envKey} in .env: ${result.added.join(', ')}`);
  console.log(`[Account ${account}] Total configured channels: ${result.merged.length}`);
  return result;
}

async function run() {
  const opts = parseArgs();
  if (opts.help) {
    console.log(`
Usage:
  node scripts/manage-telegram-channels.js --account=1
      List every joined channel/supergroup for Account 1 (including private & no-forward)
      with its exact numeric ID and whether it is already in TG_CHANNELS_1.

  node scripts/manage-telegram-channels.js --account=2 --pick
      List Account 2 joined channels and interactively pick numbers (e.g. 1,4,8)
      to append straight to TG_CHANNELS_2 in .env.

  node scripts/manage-telegram-channels.js --account=1 --add=2121685058,-1003854487392
      Add one or more IDs (supports raw IDs, -100... IDs, or https://t.me/c/ID/msg links)
      directly to TG_CHANNELS_1 while keeping all existing Acc 1 channels intact.

  node scripts/manage-telegram-channels.js --account=2 --configured
      Print only the currently configured channel IDs for Account 2.
`);
    return;
  }

  if (opts.listConfiguredOnly) {
    const keys = resolveSessionEnvKeys(opts.account);
    const current = resolveAccountChannelList(opts.account);
    console.log(`\n[Account ${opts.account}] ${keys.channelsKey} (${current.ids.length} channels):`);
    console.log(current.ids.join(','));
    return;
  }

  if (opts.addRaw) {
    applyChannelAdditions(opts.account, opts.addRaw);
    return;
  }

  const current = resolveAccountChannelList(opts.account);
  const configuredSet = new Set(current.ids);
  const joined = await fetchAccountChannels(opts.account);
  const filtered = opts.search
    ? joined.filter(c =>
        c.title.toLowerCase().includes(opts.search)
        || c.username.toLowerCase().includes(opts.search)
        || String(c.id).includes(opts.search)
      )
    : joined;

  const annotated = filtered.map(ch => ({ ...ch, configured: configuredSet.has(ch.id) }));
  const keys = resolveSessionEnvKeys(opts.account);
  console.log(`\nAccount ${opts.account} joined channels (${annotated.length} shown of ${joined.length} total; ${current.ids.length} in ${keys.channelsKey}):\n`);

  annotated.forEach((ch, idx) => {
    const statusTag = ch.configured ? '[ADDED]' : '[NEW]  ';
    const privacyTag = ch.username || '(Private — no username)';
    const flags = [ch.isSupergroup ? 'Group' : 'Channel', ch.noForwards ? 'NoForward' : ''].filter(Boolean).join(', ');
    console.log(`  ${String(idx + 1).padStart(3)}. ${statusTag} ID: ${String(ch.id).padEnd(12)} | ${ch.title} | ${privacyTag} | ${flags}`);
  });

  if (!opts.pick) {
    console.log(`\nTo add channels into .env for Account ${opts.account}:`);
    console.log(`  node scripts/manage-telegram-channels.js --account=${opts.account} --pick`);
    console.log(`  node scripts/manage-telegram-channels.js --account=${opts.account} --add=ID1,ID2\n`);
    return;
  }

  const rl = readline.createInterface({ input, output });
  try {
    const answer = await rl.question(`\nEnter numbers (e.g. 1,3,5-7), "all-new", or raw channel IDs for Account ${opts.account}: `);
    const pickedIds = parsePickSelection(answer, annotated);
    if (!pickedIds.length) {
      console.log('No channels selected; .env was not modified.');
      return;
    }
    applyChannelAdditions(opts.account, pickedIds);
  } finally {
    rl.close();
  }
}

if (require.main === module) {
  run().catch((err) => {
    console.error(`[ERR] ${err.message}`);
    process.exit(1);
  });
}

module.exports = {
  parseArgs,
  parsePickSelection,
};
