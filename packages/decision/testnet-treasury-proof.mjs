import { readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
import {
  AccountCreateTransaction, AccountId, Client, Hbar, KeyList, PrivateKey, ScheduleCreateTransaction, ScheduleSignTransaction,
  Timestamp, TransactionReceiptQuery, TransferTransaction,
} from '@hiero-ledger/sdk';
import { proto } from '@hiero-ledger/proto';
import { canonical } from './trail.mjs';

const MIRROR = 'https://testnet.mirrornode.hedera.com/api/v1';
const ID = /^0\.0\.\d+$/;
const FUNDING = 300000000;
const RECOVERY = 10000000;
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
function optional(path) {
  try { return read(path); } catch (error) { if (error.code !== 'ENOENT') throw error; }
}
const write = (path, data) => writeFileSync(path, canonical(data) + '\n', { flag: 'wx', mode: 0o600, flush: true });
const native = (id) => id.replace(/\?scheduled$/, '').replace('@', '-').replace(/\.(\d{9})$/, '-$1');

async function mirror(path) {
  const result = await fetch(MIRROR + '/' + path, { signal: AbortSignal.timeout(12000) });
  if (result.status === 404) return null;
  if (!result.ok) throw new Error('Mirror Node HTTP ' + result.status + ' for ' + path);
  return result.json();
}

const network = (async () => {
  const response = await fetch('https://testnet.hashio.io/api', { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }),
    signal: AbortSignal.timeout(12000) });
  assert(response.ok && (await response.json()).result === '0x128', 'Hedera testnet is required');
})();

async function until(read, details) {
  for (let attempt = 0; attempt < 14; attempt++) {
    const observed = await read();
    if (observed) return observed;
    await pause(1000);
  }
  throw new Error('Awaiting public evidence for ' + details + '. Keep the same journal when retrying.');
}

async function send(prefix, name, client, build, key) {
  const path = prefix + '.' + name + '.json';
  let info = optional(path);
  if (!info) {
    const tx = build().setMaxTransactionFee(new Hbar(5)).freezeWith(client);
    if (key) await tx.sign(key);
    info = { id: tx.transactionId.toString() };
    write(path, info);
    await tx.execute(client);
  }
  const receipt = await new TransactionReceiptQuery().setTransactionId(info.id).execute(client);
  return { id: info.id, receipt };
}

function keyPolicy(account) {
  const raw = account.key;
  assert(raw._type === 'ProtobufEncoded', 'Treasury key is not a threshold policy');
  const key = proto.Key.decode(Buffer.from(raw.key, 'hex')).thresholdKey;
  const signers = key.keys.keys.map((entry) => Buffer.from(entry.ECDSASecp256k1 ?? []).toString('hex'));
  assert(key.threshold === 2 && signers.length === 3 && signers.every((signer) => /^[a-f\d]{66}$/.test(signer)) &&
    new Set(signers).size === 3, 'Expected three distinct ECDSA signers with a two-signature threshold');
  return signers;
}

function scheduleSigners(schedule, signers) {
  return schedule.signatures.flatMap(({ public_key_prefix: prefix }) => {
    const key = signers.find((signer) => signer.startsWith(prefix.toLowerCase()) ||
      signer.startsWith(Buffer.from(prefix, 'base64').toString('hex')));
    return key ? [key] : [];
  });
}

async function transactionRecord(id, filter) {
  return until(async () => {
    const { transactions = [] } = await mirror('transactions/' + native(id)) ?? {};
    return transactions.find(filter);
  }, id);
}

async function verify(report) {
  await network;
  const [account, schedule, creation, signing, execution] = await Promise.all([
    until(() => mirror('accounts/' + report.treasury), report.treasury),
    until(() => mirror('schedules/' + report.schedule), report.schedule),
    transactionRecord(report.created, (tx) => tx.name === 'SCHEDULECREATE' && tx.result === 'SUCCESS'),
    transactionRecord(report.signed, (tx) => tx.name === 'SCHEDULESIGN' && tx.result === 'SUCCESS'),
    transactionRecord(report.scheduledTransaction, (tx) => tx.scheduled && tx.name === 'CRYPTOTRANSFER' && tx.result === 'SUCCESS'),
  ]);
  const signers = keyPolicy(account);
  const matching = scheduleSigners(schedule, signers);
  assert(report.network === 'hedera:testnet' && !schedule.deleted && schedule.executed_timestamp === execution.consensus_timestamp &&
    schedule.consensus_timestamp === creation.consensus_timestamp && signing.consensus_timestamp > creation.consensus_timestamp &&
    execution.consensus_timestamp >= signing.consensus_timestamp && report.waiting.signers === 1 && report.waiting.executedAt === null &&
    new Set(matching).size === 2 && matching.includes(signers[0]) && matching.includes(signers[2]), 'Schedule signers or execution order differ');
  const outflow = execution.transfers.find(({ account: id }) => id === report.treasury)?.amount;
  const payer = execution.transfers.find(({ account: id }) => id === report.receiver)?.amount;
  assert(outflow === -RECOVERY && payer === RECOVERY - execution.charged_tx_fee &&
    report.recoveryTinybars === RECOVERY && report.waiting.balanceTinybars === FUNDING &&
    report.after.balanceTinybars === FUNDING - RECOVERY, 'Scheduled transfer does not match the isolated recovery rehearsal');
  return { account: report.treasury, threshold: 2, signers: signers.length, actualSigners: matching.length,
    schedule: report.schedule, scheduledTransaction: report.scheduledTransaction, recoveryTinybars: RECOVERY,
    execution: execution.consensus_timestamp };
}

async function run(prefix) {
  await network;
  const payer = process.env.HEDERA_TESTNET_OPERATOR_ID;
  assert(process.env.HEDERA_NETWORK === 'testnet' && ID.test(payer ?? ''), 'A configured testnet funder is required');
  const payerAccount = await mirror('accounts/' + payer);
  const key = PrivateKey.fromStringECDSA(process.env.HEDERA_TESTNET_OPERATOR_KEY ?? '');
  assert(payerAccount?.key?.key === key.publicKey.toStringRaw() && payerAccount.balance.balance >= 1000000000,
    'The funded testnet operator does not match the supplied signing key');
  const proofFile = prefix + '.proof.json';
  if (optional(proofFile)) return verify(read(proofFile));
  const secrets = prefix + '.keys.json';
  if (!optional(secrets)) write(secrets, Array.from({ length: 3 }, () => PrivateKey.generateECDSA().toStringRaw()));
  const keys = read(secrets).map((value) => PrivateKey.fromStringECDSA(value));
  const client = Client.forTestnet().setOperator(payer, key).setMaxAttempts(3).setRequestTimeout(30000);
  try {
    const opened = await send(prefix, 'treasury', client, () => new AccountCreateTransaction()
      .setKeyWithoutAlias(new KeyList(keys.map((signer) => signer.publicKey), 2)).setInitialBalance(Hbar.fromTinybars(FUNDING))
      .setAccountMemo('MakerMind testnet two of three recovery rehearsal'));
    const treasury = opened.receipt.accountId.toString();
    const account = await until(() => mirror('accounts/' + treasury), treasury);
    assert(canonical(keyPolicy(account)) === canonical(keys.map((signer) => signer.publicKey.toStringRaw())),
      'Created treasury does not have the intended key set');

    const created = await send(prefix, 'schedule', client, () => new ScheduleCreateTransaction()
      .setScheduledTransaction(new TransferTransaction().addHbarTransfer(treasury, Hbar.fromTinybars(-RECOVERY))
        .addHbarTransfer(payer, Hbar.fromTinybars(RECOVERY))).setPayerAccountId(AccountId.fromString(payer))
      .setExpirationTime(Timestamp.fromDate(new Date(Date.now() + 600000))).setWaitForExpiry(false)
      .setScheduleMemo('MakerMind threshold recovery rehearsal'), keys[0]);
    const schedule = created.receipt.scheduleId.toString();
    const scheduledTransaction = created.receipt.scheduledTransactionId.toString();
    const waitingFile = prefix + '.waiting.json';
    if (!optional(waitingFile)) {
      const [snapshot, balance] = await Promise.all([until(() => mirror('schedules/' + schedule), schedule),
        until(() => mirror('accounts/' + treasury), treasury)]);
      const indexed = scheduleSigners(snapshot, keyPolicy(account));
      assert(indexed.length === 1 && indexed[0] === keys[0].publicKey.toStringRaw() &&
        snapshot.executed_timestamp === null && balance.balance.balance === FUNDING,
        'A one-signature schedule should remain pending without moving funds');
      write(waitingFile, { signers: indexed.length, executedAt: snapshot.executed_timestamp, balanceTinybars: balance.balance.balance });
    }
    const signed = await send(prefix, 'second-signature', client, () => new ScheduleSignTransaction().setScheduleId(schedule), keys[2]);
    await transactionRecord(scheduledTransaction, (tx) => tx.scheduled && tx.result === 'SUCCESS');
    const settled = await until(async () => {
      const observed = await mirror('accounts/' + treasury);
      return observed?.balance.balance === FUNDING - RECOVERY ? observed : null;
    }, 'recovery balance');
    const proof = { network: 'hedera:testnet', treasury, receiver: payer, schedule, scheduledTransaction, created: created.id,
      signed: signed.id, waiting: read(waitingFile), after: { balanceTinybars: settled.balance.balance }, recoveryTinybars: RECOVERY };
    const verified = await verify(proof);
    write(proofFile, proof);
    return verified;
  } finally {
    client.close();
  }
}

const [, , mode, file] = process.argv;
try {
  assert(file && ['verify', 'run'].includes(mode), 'Use testnet-treasury-proof.mjs run|verify <local-journal-or-report>');
  console.log(canonical(mode === 'run' ? await run(file) : await verify(read(file))));
} catch (error) {
  console.error(error.status?.toString() ?? error.message);
  process.exitCode = 1;
}
