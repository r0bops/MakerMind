import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AbiCoder, Wallet, ZeroHash, id, keccak256 } from 'ethers';
import { rejectionMessage } from '../desk-authorization.mjs';
import { approvalCalldata, assertActiveReductionApproval, verifyOwnerApproval, verifyOwnerRejection } from '../desk-approval.mjs';

const owner = '0.0.11720073';
const vault = '0.0.11722277';
const ownerEvm = '0x8eed9b6fbe43e34a683fb467ffbb7e6f82dbc4cb';
const vaultEvm = '0x0000000000000000000000000000000000b2d9ea';
const decision = { owner, vault, network: 'hedera:testnet', termsHash: 'a'.repeat(64),
  terms: { serial: '493', liquidity: '3000000000', amount0Min: '1', amount1Min: '1', deadline: 1893456000, nonce: '7' } };

function mockFetch({ from = ownerEvm, to = vaultEvm, data = approvalCalldata(decision), result = 'SUCCESS' } = {}) {
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).endsWith(`contracts/${vault}`)) return Response.json({ evm_address: vaultEvm });
    if (String(url).endsWith(`accounts/${owner}`)) return Response.json({ evm_address: ownerEvm });
    if (String(url).includes('contracts/results/')) return Response.json({ result, from, to, function_parameters: data,
      hash: '0x' + '1'.repeat(64), block_number: '42', timestamp: '2026-12-04T12:00:00.000Z' });
    throw new Error('Unexpected URL ' + url);
  };
  return () => { globalThis.fetch = original; };
}

test('the owner approval is bound to the exact vault, owner and reduction terms', async () => {
  const restore = mockFetch();
  try {
    const verified = await verifyOwnerApproval({ decision, transactionId: '0.0.1@1234567890.123456789' });
    assert.equal(verified.verified, true);
    assert.equal(verified.termsHash, decision.termsHash);
  } finally { restore(); }
});

test('submission requires the nonce stored by the owner approval and the active digest', () => {
  const { nonce, serial, liquidity, amount0Min, amount1Min, deadline } = decision.terms;
  const selector = id('executeReduction(uint256,(uint256,uint128,uint256,uint256,uint256))').slice(0, 10);
  const approved = keccak256(AbiCoder.defaultAbiCoder().encode(
    ['uint256', 'address', 'bytes4', 'uint256', 'uint256', 'uint128', 'uint256', 'uint256', 'uint256'],
    [296, vaultEvm, selector, nonce, serial, liquidity, amount0Min, amount1Min, deadline],
  ));
  const state = { address: vaultEvm, nonce: BigInt(nonce), approved };
  assert.doesNotThrow(() => assertActiveReductionApproval(decision, state));
  assert.throws(() => assertActiveReductionApproval(decision, { ...state, nonce: state.nonce - 1n }), /current vault reduction nonce/);
  assert.throws(() => assertActiveReductionApproval(decision, { ...state, nonce: state.nonce + 1n }), /current vault reduction nonce/);
  assert.throws(() => assertActiveReductionApproval(decision, { ...state, approved: ZeroHash }), /not active/);
  assert.throws(() => assertActiveReductionApproval({ ...decision, terms: { ...decision.terms, amount0Min: '2' } }, state), /exact terms/);
});

test('a different signer, vault or calldata cannot authorize the decision', async () => {
  for (const options of [{ from: '0x' + '2'.repeat(40) }, { to: '0x' + '3'.repeat(40) },
    { data: '0xdeadbeef' }, { result: 'FAILED' }]) {
    const restore = mockFetch(options);
    try {
      await assert.rejects(verifyOwnerApproval({ decision, transactionId: '0.0.1@1234567890.123456789' }), /approval|signer|vault|calldata|ended/i);
    } finally { restore(); }
  }
});

test('an unverified transaction reference is rejected before any request', async () => {
  await assert.rejects(verifyOwnerApproval({ decision, transactionId: 'chat-approved' }), /Invalid owner approval/);
});

test('only the owner can reject the exact decision, vault and terms', async () => {
  const signer = Wallet.createRandom();
  const outsider = Wallet.createRandom();
  const row = { ...decision, id: 'desk:decision-one' };
  const query = async () => ({ account: owner, evm_address: signer.address });
  const signature = await signer.signMessage(rejectionMessage(row));
  await verifyOwnerRejection({ decision: row, signature }, query);
  await assert.rejects(verifyOwnerRejection({ decision: row }, query), /signed owner/);
  const wrong = await outsider.signMessage(rejectionMessage(row));
  await assert.rejects(verifyOwnerRejection({ decision: row, signature: wrong }, query), /signer/);
  await assert.rejects(verifyOwnerRejection({ decision: { ...row, id: 'desk:another' }, signature }, query), /signer/);
  await assert.rejects(verifyOwnerRejection({ decision: { ...row, termsHash: 'c'.repeat(64) }, signature }, query), /signer/);
});
