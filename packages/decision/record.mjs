#!/usr/bin/env node
// Read or check an encrypted decision record.
//   Owner:   node packages/decision/record.mjs open <topic> <sequence>
//            (needs MAKERMIND_RECORD_KEY and the owner store)
//   Anyone:  node packages/decision/record.mjs verify <topic> <sequence> <disclosure.json>
// The message is read from the Hedera Mirror Node. Set MAKERMIND_HEDERA_MIRROR_URL
// for mainnet, e.g. https://mainnet.mirrornode.hedera.com/api/v1
import { recordMirror } from './audit-mirror.mjs';
import { readFileSync } from 'node:fs';
import { openPublishedRecord, verifyPublishedDisclosure } from './record-store.mjs';

const [command, topic, sequence, file] = process.argv.slice(2);
if (!['open', 'verify'].includes(command) || !/^0\.0\.\d+$/.test(topic ?? '') || !/^\d+$/.test(sequence ?? '') ||
    (command === 'verify' && !file)) {
  console.error('Usage: record.mjs open <topic> <sequence> | record.mjs verify <topic> <sequence> <disclosure.json>');
  process.exit(1);
}
try {
  const mirror = process.env.MAKERMIND_HEDERA_MIRROR_URL ?? recordMirror(process.env.HEDERA_NETWORK || 'testnet');
  const response = await fetch(`${mirror}/topics/${topic}/messages/${sequence}`, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`Mirror Node returned HTTP ${response.status}`);
  const message = JSON.parse(Buffer.from((await response.json()).message, 'base64').toString('utf8'));
  if (command === 'open') {
    const { message: opened, disclosure } = openPublishedRecord(message);
    console.log(JSON.stringify({ privacy: disclosure ? 'encrypted' : 'public', record: opened, disclosure }, null, 2));
  } else {
    if (message.payload?.sealed !== true) throw new Error('This record is public; there is nothing to disclose');
    verifyPublishedDisclosure(message, JSON.parse(readFileSync(file, 'utf8')));
    console.log(JSON.stringify({ verified: true, topic, sequence, commitment: message.payload.commitment }, null, 2));
  }
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
