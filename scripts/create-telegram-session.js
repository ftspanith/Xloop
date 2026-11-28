#!/usr/bin/env node
/**
 * scripts/create-telegram-session.js
 * -----------------------------------
 * Creates or verifies a Telegram MTProto StringSession for Account 1 or Account 2
 * and writes TG_API_ID[_2], TG_API_HASH[_2], and TG_SESSION[_2] cleanly into .env.
 *
 * Usage:
 *   node scripts/create-telegram-session.js --account=2
 *   node scripts/create-telegram-session.js --account=1
 *   node scripts/create-telegram-session.js --verify --account=1
 *   node scripts/create-telegram-session.js --account=2 --no-save
 */
'use strict';

require('dotenv').config();

const fs = require('fs');
const path = require('path');
const readline = require('readline/promises');
const { stdin: input, stdout: output } = require('process');
const { TelegramClient } = require('telegram');
const { StringSession } = require('telegram/sessions');

const ROOT = path.resolve(__dirname, '..');
const ENV_PATH = path.join(ROOT, '.env');

/** Parse --account=1|2 or --profile=1|2 from argv, defaulting to Account 2. */
function parseCliOptions(argv = process.argv.slice(2)) {
  const getArg = (name) => {
    const found = argv.find(a => a.startsWith(`--${name}=`));
    return found ? found.split('=').slice(1).join('=') : '';
  };
  const accountRaw = getArg('account') || getArg('profile') || '2';
  const account = Number.parseInt(accountRaw, 10);
  if (![1, 2].includes(account)) {
    throw new Error('Invalid --account value. Use --account=1 or --account=2.');
  }
  return {
    account,
    verifyOnly: argv.includes('--verify'),
    noSave: argv.includes('--no-save'),
    help: argv.includes('--help') || argv.includes('-h'),
  };
}

/** Return the environment variable names associated with Account 1 or Account 2. */
function resolveSessionEnvKeys(account) {
  if (account === 2) {
    return {
      apiIdKey: 'TG_API_ID_2',
      apiHashKey: 'TG_API_HASH_2',
      sessionKey: 'TG_SESSION_2',
      channelsKey: 'TG_CHANNELS_2',
    };
  }
  return {
    apiIdKey: 'TG_API_ID',
    apiHashKey: 'TG_API_HASH',
    sessionKey: 'TG_SESSION',
    channelsKey: 'TG_CHANNELS_1',
  };
}

/**
 * Replace existing KEY=... lines in .env content or append missing keys,
 * preserving comments and unrelated environment variables intact.
 */
function upsertEnvVars(envText, updates) {
  const lines = String(envText || '').split(/\r?\n/);
  const remaining = new Map(Object.entries(updates).map(([k, v]) => [k, String(v)]));
  const out = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return line;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) return line;
    const key = line.slice(0, eqIdx).trim();
    if (!remaining.has(key)) return line;
    const nextVal = remaining.get(key);
    remaining.delete(key);
    return `${key}=${nextVal}`;
  });

  if (remaining.size > 0) {
    if (out.length && out[out.length - 1] !== '') out.push('');
    for (const [key, val] of remaining.entries()) {
      out.push(`${key}=${val}`);
    }
  }

  return out.join('\n').replace(/\n*$/, '\n');
}

async function verifyExistingSession(account, env = process.env) {
  const keys = resolveSessionEnvKeys(account);
  const apiId = Number(env[keys.apiIdKey] || '');
  const apiHash = String(env[keys.apiHashKey] || '').trim();
  const session = String(env[keys.sessionKey] || '').trim();

  if (!apiId || !apiHash || !session) {
    console.log(`[Account ${account}] Missing credentials (${keys.apiIdKey}, ${keys.apiHashKey}, or ${keys.sessionKey}).`);
    return false;
  }

  const client = new TelegramClient(new StringSession(session), apiId, apiHash, {
    connectionRetries: 3,
  });
  client.setLogLevel('none');

  try {
    await client.connect();
    const authorized = await client.checkAuthorization();
    if (!authorized) {
      console.log(`[Account ${account}] Session exists but is NOT authorized (needs re-login).`);
      return false;
    }
    const me = await client.getMe();
    const label = me?.username ? `@${me.username}` : (me?.firstName || 'Unknown');
    console.log(`[Account ${account}] VALID & AUTHORIZED (${label}, userId=${me?.id || '?'})`);
    return true;
  } finally {
    try { await client.disconnect(); } catch (_) {}
  }
}

async function promptCredentials(rl, account) {
  const keys = resolveSessionEnvKeys(account);
  const existingId = String(process.env[keys.apiIdKey] || '').trim();
  const existingHash = String(process.env[keys.apiHashKey] || '').trim();
  const fallbackId = account === 2 ? String(process.env.TG_API_ID || '').trim() : '';
  const fallbackHash = account === 2 ? String(process.env.TG_API_HASH || '').trim() : '';

  const defaultId = existingId || fallbackId;
  const defaultHash = existingHash || fallbackHash;

  console.log(`\nTelegram Account ${account} Session Generator`);
  console.log('Get API ID & Hash from https://my.telegram.org (API development tools).');
  if (account === 2 && !existingId && fallbackId) {
    console.log('Tip: Press Enter on API ID / API Hash to reuse your primary my.telegram.org app ID/Hash.');
  }

  const rawId = (await rl.question(`Enter ${keys.apiIdKey}${defaultId ? ` [${existingId ? 'keep current' : `Enter to reuse primary ${defaultId}`}]` : ''}: `)).trim();
  const apiId = Number(rawId || defaultId);
  if (!Number.isSafeInteger(apiId) || apiId <= 0) {
    throw new Error(`Invalid ${keys.apiIdKey}. Must be a positive integer from my.telegram.org.`);
  }

  const rawHash = (await rl.question(`Enter ${keys.apiHashKey}${defaultHash ? ' [Enter to use existing]' : ''}: `)).trim();
  const apiHash = rawHash || defaultHash;
  if (!apiHash || apiHash.length < 16) {
    throw new Error(`Invalid ${keys.apiHashKey}.`);
  }

  return { apiId, apiHash };
}

async function createSessionInteractive(options) {
  const { account, noSave } = options;
  const keys = resolveSessionEnvKeys(account);
  const rl = readline.createInterface({ input, output });
  let client;

  try {
    const { apiId, apiHash } = await promptCredentials(rl, account);
    client = new TelegramClient(new StringSession(''), apiId, apiHash, {
      connectionRetries: 5,
    });
    client.setLogLevel('none');

    await client.start({
      phoneNumber: async () => (await rl.question(`\nPhone number for Account ${account} (with country code, e.g. +919876543210): `)).trim(),
      password: async () => (await rl.question('2FA password (leave blank if not enabled): ')).trim(),
      phoneCode: async () => (await rl.question('Enter the OTP code sent to your Telegram app: ')).trim(),
      onError: (err) => console.error(`Telegram login notice: ${err.message}`),
    });

    const sessionString = client.session.save();
    if (!sessionString) throw new Error('Telegram login completed, but no session string was generated.');

    const me = await client.getMe();
    const label = me?.username ? `@${me.username}` : (me?.firstName || 'Unknown');
    console.log(`\nLogged in as Account ${account}: ${label} (userId=${me?.id || '?'})`);

    if (noSave) {
      console.log('\nAdd these lines to your .env file:');
      console.log(`${keys.apiIdKey}=${apiId}`);
      console.log(`${keys.apiHashKey}=${apiHash}`);
      console.log(`${keys.sessionKey}=${sessionString}\n`);
    } else {
      const existingEnv = fs.existsSync(ENV_PATH) ? fs.readFileSync(ENV_PATH, 'utf8') : '';
      const updatedEnv = upsertEnvVars(existingEnv, {
        [keys.apiIdKey]: apiId,
        [keys.apiHashKey]: apiHash,
        [keys.sessionKey]: sessionString,
      });
      fs.writeFileSync(ENV_PATH, updatedEnv, 'utf8');
      console.log(`Saved ${keys.apiIdKey}, ${keys.apiHashKey}, and ${keys.sessionKey} directly to .env`);
      if (account === 2) {
        const hasChannels2 = Boolean(String(process.env.TG_CHANNELS_2 || '').trim());
        console.log(hasChannels2
          ? 'TG_CHANNELS_2 is already configured in .env — ready to scrape Account 2!'
          : 'Note: TG_CHANNELS_2 is empty in .env; scrape_api.js requires TG_CHANNELS_2 for --account=2.');
      }
    }
  } finally {
    rl.close();
    if (client) {
      try { await client.disconnect(); } catch (_) {}
    }
  }
}

async function main() {
  const options = parseCliOptions();
  if (options.help) {
    console.log(`
Usage:
  node scripts/create-telegram-session.js --account=2          Create & save Acc 2 session into .env
  node scripts/create-telegram-session.js --account=1          Create & save Acc 1 session into .env
  node scripts/create-telegram-session.js --verify --account=1 Verify Acc 1 session is active
  node scripts/create-telegram-session.js --verify --account=2 Verify Acc 2 session is active
  node scripts/create-telegram-session.js --account=2 --no-save Print session instead of writing .env
`);
    return;
  }

  if (options.verifyOnly) {
    const ok = await verifyExistingSession(options.account);
    process.exitCode = ok ? 0 : 1;
    return;
  }

  await createSessionInteractive(options);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`[ERR] ${err.message}`);
    process.exit(1);
  });
}

module.exports = {
  parseCliOptions,
  resolveSessionEnvKeys,
  upsertEnvVars,
};
