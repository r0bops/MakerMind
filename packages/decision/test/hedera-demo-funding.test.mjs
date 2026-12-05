import assert from 'node:assert/strict';
import test from 'node:test';
import { AbiCoder, Interface, keccak256, toBeHex } from 'ethers';
import { DEMO_HEDERA_VAULT, readDemoMintApproval } from '../hedera-demo-funding.mjs';
import { MINT_TERMS } from '../range-receipt.mjs';
import { hexAddress } from '../testnet-market-replay.mjs';

const vault = hexAddress(DEMO_HEDERA_VAULT);
const owner = '0x8eed9b6fbe43e34a683fb467ffbb7e6f82dbc4cb';
const abi = new Interface([
  `function approveMint(uint256 nonce,${MINT_TERMS} terms)`,
  'event MintApproved(uint256 indexed nonce,bytes32 indexed termsHash)',
]);
const nonce = 5n;
const timestamp = 1796471800n;
const hash = `0x${'48'.repeat(32)}`;

function approval({ deadline = timestamp + 120n, amount = 5_000_000n } = {}) {
  const terms = [-420, 420, amount, 5_000_000n, 4_000_000n, 4_000_000n, 1_500_000_000_000_000_000n, deadline];
  const digest = keccak256(AbiCoder.defaultAbiCoder().encode(['uint256', 'address', 'uint256', MINT_TERMS], [296, vault, nonce, terms]));
  const log = { address: vault, contract_id: DEMO_HEDERA_VAULT, transaction_hash: hash,
    ...abi.encodeEventLog('MintApproved', [nonce, digest]) };
  const receipt = { hash, contract_id: DEMO_HEDERA_VAULT, from: owner, result: 'SUCCESS', logs: [log],
    function_parameters: abi.encodeFunctionData('approveMint', [nonce, terms]) };
  return { state: { mintNonce: nonce, approvedMint: digest, timestamp, withdrawOnly: false }, log, receipt };
}

function mirror(log, receipt) {
  return async (path) => {
    if (path.startsWith(`contracts/${DEMO_HEDERA_VAULT}/results/logs?`)) {
      assert.match(path, new RegExp(`topic1=${toBeHex(nonce, 32)}`));
      return { logs: log ? [log] : [] };
    }
    assert.equal(path, `contracts/results/${hash}`);
    return receipt;
  };
}

test('the current Hedera digest recovers the matching owner approval after reload', async () => {
  const { state, log, receipt } = approval();
  const result = await readDemoMintApproval(state, mirror(log, receipt));
  assert.equal(result.status, 'owner-approved');
  assert.equal(result.hash, hash);
  assert.equal(result.terms.amount0Desired, 5_000_000n);
});

test('unindexed approvals wait and expired approvals can be replaced', async () => {
  const { state, log, receipt } = approval({ deadline: timestamp - 1n });
  assert.equal((await readDemoMintApproval(state, mirror(null, receipt))).status, 'approval-indexing');
  assert.equal((await readDemoMintApproval(state, mirror(log, null))).status, 'approval-indexing');
  assert.equal((await readDemoMintApproval(state, mirror(log, receipt))).status, 'approval-expired');
});

test('the handoff rejects a different owner, a substituted event, or an out-of-policy cap', async () => {
  const { state, log, receipt } = approval();
  await assert.rejects(readDemoMintApproval(state, mirror(log, { ...receipt, from: vault })), /demo owner/);
  await assert.rejects(readDemoMintApproval(state, mirror(log, { ...receipt, logs: [] })), /event is missing/);
  const oversize = approval({ amount: 5_000_001n });
  await assert.rejects(readDemoMintApproval(oversize.state, mirror(oversize.log, oversize.receipt)), /mint caps/);
});
