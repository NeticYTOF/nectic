#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { WebClient } from '@slack/web-api';
import { parse } from 'dotenv';
import { createOwnerNoticeLedger } from '../src/proactive-ledger.js';
import { ownsPrivateConfig, sendOwnerNotice } from '../src/proactive-owner-dm.js';

const configPath = fileURLToPath(new URL('../.env', import.meta.url));
const dbPath = fileURLToPath(new URL('../data/nectic.db', import.meta.url));

async function main() {
  if (process.argv.length !== 2 || process.stdin.isTTY) return { ok: false, reason: 'notice_must_be_on_stdin' };
  if (!ownsPrivateConfig(configPath) || !ownsPrivateConfig(dbPath)) return { ok: false, reason: 'operator_required' };
  const env = parse(readFileSync(configPath));
  if (!/^xoxb-[A-Za-z0-9-]+$/.test(env.SLACK_BOT_TOKEN || '')) return { ok: false, reason: 'bot_token_unverified' };
  const chunks = [];
  let length = 0;
  for await (const chunk of process.stdin) {
    length += chunk.length;
    if (length > 6000) return { ok: false, reason: 'invalid_notice' };
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
  process.umask(0o077);
  const db = new DatabaseSync(dbPath, { timeout: 1000 });
  try {
    const ledger = createOwnerNoticeLedger(db);
    const client = new WebClient(env.SLACK_BOT_TOKEN, {
      retryConfig: { retries: 0 }, rejectRateLimitedCalls: true, timeout: 12000
    });
    return await sendOwnerNotice({ config: {
      ownerUserId: env.OWNER_SLACK_USER_ID,
      botUserId: env.SLACK_BOT_USER_ID,
      botOauthScopes: env.SLACK_BOT_OAUTH_SCOPES?.split(',').map((part) => part.trim())
    }, client, ledger, text, operatorAuthorized: true });
  } finally {
    db.close();
  }
}

let result;
try { result = await main(); } catch { result = { ok: false, reason: 'operator_command_failed' }; }
process.stdout.write(JSON.stringify(result) + '\n');
process.exitCode = result.ok ? 0 : 1;
