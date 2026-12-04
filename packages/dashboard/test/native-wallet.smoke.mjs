import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ContractExecuteTransaction, Transaction, TransferTransaction } from '@hiero-ledger/sdk';
import { Interface, ZeroAddress } from 'ethers';
import { submitOwnerAction } from '../lib/wallet.js';

const owner = '0.0.11720073';
const sessionAccount = 'hedera:testnet:' + owner;
const asset = { id: '0.0.11721058', address: '0x0000000000000000000000000000000000b2d962' };
const vault = { live: true, vault: '0.0.11721194', owner, address: '0x0000000000000000000000000000000000b2d9ea',
  assets: [asset], executor: '0x101fd4c684bc79cd8d132643db00ccb9aadd1ef2' };

test('native wallet calls serialize the exact isolated transfer and executor revocation', async () => {
  const inspected = [];
  const wallet = { kind: 'native', accountId: owner, sessionAccount, provider: {
    session: { namespaces: { hedera: { accounts: [sessionAccount] } } },
    async request({ method, params }, chain) {
      assert.equal(method, 'hedera_signAndExecuteTransaction');
      assert.equal(chain, 'hedera:testnet');
      assert.equal(params.signerAccountId, sessionAccount);
      const transaction = Transaction.fromBytes(Buffer.from(params.transactionList, 'base64'));
      assert.equal(transaction.transactionId.accountId.toString(), owner);
      inspected.push(transaction);
      return { transactionId: transaction.transactionId.toString() };
    },
  } };
  await submitOwnerAction(wallet, vault, { type: 'deposit', asset, units: 125000n });
  await submitOwnerAction(wallet, vault, { type: 'pause' });
  const [deposit, pause] = inspected;
  assert.ok(deposit instanceof TransferTransaction);
  const movements = deposit.tokenTransfers.get(asset.id);
  assert.equal(movements.get(owner).toString(), '-125000');
  assert.equal(movements.get(vault.vault).toString(), '125000');
  assert.ok(pause instanceof ContractExecuteTransaction);
  assert.equal(pause.contractId.toString(), vault.vault);
  const abi = new Interface(['function setExecutor(address)']);
  assert.equal('0x' + Buffer.from(pause.functionParameters).toString('hex'), abi.encodeFunctionData('setExecutor', [ZeroAddress]));
  await assert.rejects(submitOwnerAction({ ...wallet, accountId: '0.0.99999' }, vault, { type: 'pause' }), /verified testnet owner/);
});
