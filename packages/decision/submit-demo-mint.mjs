import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { PrivateKey, Transaction } from '@hiero-ledger/sdk';
import { DEMO_HEDERA_EXECUTOR, DEMO_HEDERA_VAULT, prepareExecutorMint } from './hedera-demo-funding.mjs';
import { clientFor, execute, hexAddress, mirror, read, txRecord, until, write } from './testnet-market-replay.mjs';

const approval = process.argv[2]?.toLowerCase();
if (!/^0x[0-9a-f]{64}$/.test(approval ?? '')) throw new Error('Pass the owner’s mint approval hash.');
let key;
try { key = PrivateKey.fromStringECDSA(process.env.MAKERMIND_EXECUTOR_KEY ?? ''); }
catch { throw new Error('Enter the existing restricted Hedera executor signing key.'); }
const account = await mirror(`accounts/${DEMO_HEDERA_EXECUTOR}`);
if (account?.key?.key !== key.publicKey.toStringRaw()) throw new Error('The restricted testnet executor key does not match.');
const directory = join(homedir(), '.local', 'state', 'makermind', 'hedera-testnet', 'demo-mints');
mkdirSync(directory, { recursive: true, mode: 0o700 });
const journal = join(directory, `${approval}.json`);
const client = clientFor(DEMO_HEDERA_EXECUTOR, key);
try {
  let intent = read(journal);
  if (!intent) {
    const { data, fee } = await prepareExecutorMint(approval);
    const transaction = execute(DEMO_HEDERA_VAULT, data, 4_000_000, 6, fee).freezeWith(client);
    const signed = await transaction.sign(key);
    intent = { transaction: signed.transactionId.toString(), data, signed: Buffer.from(signed.toBytes()).toString('base64') };
    try { write(journal, intent); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      intent = read(journal);
    }
  }
  let receipt = await txRecord(intent.transaction);
  if (!receipt) {
    const signed = Transaction.fromBytes(Buffer.from(intent.signed, 'base64'));
    try { await signed.execute(client); }
    catch (error) {
      if (error.status?.toString() !== 'DUPLICATE_TRANSACTION') throw error;
    }
    receipt = await until(() => txRecord(intent.transaction), 'Hedera demo mint receipt');
  }
  if (receipt.result !== 'SUCCESS' || receipt.contract_id !== DEMO_HEDERA_VAULT
    || receipt.function_parameters !== intent.data
    || ![account.evm_address?.toLowerCase(), hexAddress(DEMO_HEDERA_EXECUTOR)].includes(receipt.from?.toLowerCase())) {
    throw new Error('The receipt does not match the restricted demo mint.');
  }
  console.log(`https://hashscan.io/testnet/transaction/${receipt.hash}`);
} finally {
  client.close();
}
