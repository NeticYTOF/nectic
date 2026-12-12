#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { createWaitLoop, postReply, waitOnce } from './wait-loop.mjs';

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--once') {
      args.once = true;
    } else if (arg.startsWith('--')) {
      const key = arg.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      args[key] = argv[i + 1];
      i += 1;
    } else {
      args._.push(arg);
    }
  }
  return args;
}

function readToken(args) {
  if (process.env.NECTIC_RELAY_TOKEN) return process.env.NECTIC_RELAY_TOKEN;
  if (args.tokenFile) return readFileSync(args.tokenFile, 'utf8').trim();
  throw new Error('need --token-file or NECTIC_RELAY_TOKEN');
}

function readUrl(args) {
  const url = args.url || process.env.NECTIC_WORKER_URL;
  if (!url) throw new Error('need --url or NECTIC_WORKER_URL');
  return url;
}

function printItem(item) {
  process.stdout.write(JSON.stringify(item) + '\n');
}

async function main(argv) {
  const args = parseArgs(argv);
  const command = args._[0];
  if (command === 'wait') {
    const url = readUrl(args);
    const token = readToken(args);
    const topic = args.topic || 'requests';
    const holdMs = Number(args.holdMs || 90000);
    if (args.once) {
      const result = await waitOnce({ url, token, topic, holdMs });
      if (result.kind === 'empty') return 3;
      printItem(result.item);
      return 0;
    }
    const overlapMs = Number(args.overlapMs || 20000);
    const loop = createWaitLoop({
      url,
      token,
      topic,
      holdMs,
      overlapMs,
      onItem: async (item) => {
        printItem(item);
        if (args.jsonOut) {
          const { appendFileSync } = await import('node:fs');
          appendFileSync(args.jsonOut, JSON.stringify(item) + '\n');
        }
      },
      log: (event, fields) => {
        if (process.env.NECTIC_DEBUG) process.stderr.write(JSON.stringify({ event, ...fields }) + '\n');
      }
    });
    loop.start();
    const shutdown = () => {
      loop.stop();
      process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    await new Promise(() => {});
  }

  if (command === 'reply') {
    const url = readUrl(args);
    const token = readToken(args);
    if (!args.requestId) throw new Error('need --request-id');
    const text = args.textFile ? readFileSync(args.textFile, 'utf8') : args.text;
    if (typeof text !== 'string' || text.length === 0) throw new Error('need --text or --text-file');
    const result = await postReply({ url, token, requestId: args.requestId, text });
    process.stdout.write(JSON.stringify(result.body || { status: result.status }) + '\n');
    return result.ok ? 0 : 1;
  }

  process.stderr.write('usage: relay.mjs wait [--once] | reply --request-id <id> (--text <t> | --text-file <f>)\n');
  return 2;
}

main(process.argv.slice(2))
  .then((code) => process.exit(code))
  .catch((error) => {
    process.stderr.write(String((error && error.message) || error) + '\n');
    process.exit(1);
  });
