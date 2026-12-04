import assert from 'node:assert/strict';
import { Interface, Wallet, ZeroAddress, recoverAddress, verifyMessage } from 'ethers';
import { Pool } from 'pg';
import { test } from 'node:test';
import { initializeBudget, prepareExposureStorage, readExposureBudget, reserveExposure } from '../exposure-budget.mjs';
import { cancelPostOnlyOrder, placePostOnlyOrder, preparePostOnlyOrder, reconcilePostOnlyCancellation, saucerSwapTestnetApi } from '../saucerswap-post-only.mjs';

const connectionString = process.env.MAKERMIND_TEST_DATABASE_URL;
assert.ok(connectionString, 'Set MAKERMIND_TEST_DATABASE_URL to a disposable PostgreSQL database');
const book = { id: 3, status: 'OPEN', isMarketHalted: 0, baseTokenDecimals: 8, quoteTokenDecimals: 6,
  baseTokenEvmAddress: '0x' + '10'.repeat(20), quoteTokenEvmAddress: '0x' + '20'.repeat(20) };
const domain = { name: 'PartialFillLimitOrderReactor', version: '1', chainId: 296, verifyingContract: '0x' + '30'.repeat(20) };
const nonce = '90071992547409931234';
const mockHash = '0x' + '40'.repeat(32);
const blockHash = '0x' + '50'.repeat(32);
const zeroHash = '0x' + '00'.repeat(32);
const abi = new Interface([
  'function eip712Domain() view returns (bytes1,string,string,uint256,address,bytes32,uint256[])',
  'function orderStates(bytes32) view returns (uint120,uint120,bool,uint8)',
  'event OrderCancelled(bytes32 indexed orderHash,address indexed swapper)',
]);
const pool = new Pool({ connectionString });
test.after(() => pool.end());

function mockVenue(wallet) {
  const account = wallet.address.toLowerCase();
  const state = { saved: null, signature: '', saves: 0, cancels: 0, final: false, reported: false,
    fill: 0n, wrongReceipt: false, lostResponse: false, changedOrder: false, hash: null, wrongChain: false, down: false, challenges: 0 };
  const api = saucerSwapTestnetApi(async (url, options) => {
    const target = new URL(url);
    assert.equal(target.origin, 'https://testnet-orderbook-api.saucerswap.finance');
    const response = (data, status = 200) => Response.json(data, { status });
    const payload = options.body ? JSON.parse(options.body) : null;
    switch (target.pathname) {
      case '/signature/domain': return state.down ? response({}, 503) : response(domain);
      case '/books': return response({ orderbooks: [book] });
      case '/auth/challenge':
        state.challenges++;
        assert.deepEqual(payload, { accountId: account });
        return response({ message: 'test order session nonce' });
      case '/auth/verify':
        assert.equal(payload.accountId, account);
        assert.equal(verifyMessage('test order session nonce', payload.signature), wallet.address);
        return response({ token: 'mock-token' });
    }
    assert.equal(options.headers.authorization, 'Bearer mock-token');
    switch (target.pathname) {
      case '/onboarding/3/status': return response({ isComplete: true });
      case '/orders/build': {
        const [request] = payload.orderRequests;
        assert.equal(request.makerOnly, true);
        assert.equal(request.takerOnce, false);
        assert.equal(request.isAMMEnabled, false);
        assert.equal(request.type, 'LIMIT');
        return response({ orders: [{
          info: { reactor: domain.verifyingContract, swapper: account, nonce, deadline: request.deadline,
            additionalValidationContract: ZeroAddress, additionalValidationData: '0x' },
          input: { token: request.inputToken, amount: state.changedOrder ? '99' : request.inputAmount },
          output: { token: request.outputToken, amount: request.outputAmount, recipient: request.recipient },
          makerOnly: true, takerOnce: false, maxTakerFeePips: 600, maxMakerFeePips: 20, meta: { status: 'BUILT' },
        }] });
      }
      case '/orders/save': {
        const [item] = payload.items;
        assert.equal(item.orderbookId, '3');
        assert.equal(item.type, 'LIMIT');
        assert.equal(item.order.info.nonce, nonce);
        assert.equal(item.order.meta, undefined);
        assert.match(item.signature, /^0x00[0-9a-f]{130}$/);
        state.signature = `0x${item.signature.slice(4)}`;
        state.saves++;
        state.saved = { id: 7, nonce, direction: 'SELL', deadline: item.order.info.deadline, status: 'ACTIVE' };
        if (state.lostResponse) throw new Error('Simulated accepted save with a dropped response');
        return response({ orders: [{ ...item.order, meta: state.saved }] });
      }
      case '/orders': return response({ orders: state.saved ? [state.saved] : [], limit: 50, total: state.saved ? 1 : 0 });
      case '/orders/7/history': return response({ orderId: 7, orderbookId: 3, events: state.reported ? [{ type: 'CANCELED', txHash: mockHash }] : [] });
      case '/cancel':
        assert.deepEqual(payload, { orderIds: [7] });
        state.cancels++;
        return response({ status: 'PENDING', accepted: [7] }, 202);
      default: throw new Error(`Unexpected API path ${target.pathname}`);
    }
  });
  const rpc = async (method, params) => {
    switch (method) {
      case 'eth_chainId': return state.wrongChain ? '0x127' : '0x128';
      case 'eth_call': {
        assert.equal(params[0].to, domain.verifyingContract);
        const call = abi.parseTransaction(params[0]);
        if (call.name === 'eip712Domain') return abi.encodeFunctionResult(call.name,
          ['0x0f', domain.name, domain.version, domain.chainId, domain.verifyingContract, zeroHash, []]);
        assert.equal(call.args[0], state.hash);
        assert.equal(params[1], '0x20');
        return abi.encodeFunctionResult('orderStates', [state.fill, state.fill, true, 0]);
      }
      case 'eth_getBlockByNumber': return { hash: blockHash, number: params[0] === 'finalized' && !state.final ? '0x1f' : '0x20' };
      case 'eth_getTransactionReceipt': {
        const log = abi.encodeEventLog('OrderCancelled', [state.wrongReceipt ? zeroHash : state.hash, account]);
        return { transactionHash: mockHash, blockHash, blockNumber: '0x20', status: '0x1',
          logs: [{ ...log, address: domain.verifyingContract }] };
      }
      default: throw new Error(`Unexpected Hedera RPC ${method}`);
    }
  };
  return { api, rpc, state };
}

function intentFor() {
  return { actionId: 'post-only-demo-1', orderbookId: 3, valuation: 'mark:1', feeCap: 25,
    deadline: String(Math.floor(Date.now() / 1_000) + 120), inputUsdUpper: '1200000',
    inputToken: book.baseTokenEvmAddress, outputToken: book.quoteTokenEvmAddress, inputAmount: '100000000', outputAmount: '1250000' };
}

async function rehearsal() {
  const wallet = Wallet.createRandom();
  const owner = `0.0.${BigInt(wallet.address).toString()}`;
  const { state, ...dependencies } = mockVenue(wallet);
  const readAccount = async () => ({ account: owner, evm_address: wallet.address });
  const options = { ...dependencies, wallet, readAccount };
  const intent = { ...intentFor(), owner };
  const plan = await preparePostOnlyOrder({ ...options, intent });
  await prepareExposureStorage(pool);
  await initializeBudget(pool, { owner, valuation: 'mark:1', capacity: '2000000', observed: [],
    validUntil: new Date(Date.now() + 120_000).toISOString() });
  return { state, wallet, owner, options: { ...options, plan } };
}

test('holds shared inventory until the exact cancellation is finalized and has no fills', async () => {
  const { state, wallet, owner, options } = await rehearsal();
  const placed = await placePostOnlyOrder(pool, options);
  state.hash = placed.orderHash;
  assert.equal(recoverAddress(placed.orderHash, state.signature), wallet.address);
  assert.equal(placed.orderId, 7);
  assert.equal((await readExposureBudget(pool, owner)).used, '1200000');
  const otherVenue = { owner, id: 'uniswap-1', venue: 'uniswap', kind: 'position', valuation: 'mark:1',
    amount: '1000000', termsHash: 'a'.repeat(64) };
  assert.equal((await reserveExposure(pool, otherVenue)).reason, 'EXPOSURE_LIMIT');
  assert.equal((await cancelPostOnlyOrder(pool, options)).status, 'CANCEL_PENDING');
  assert.equal((await cancelPostOnlyOrder(pool, { ...options, requestCancellation: false })).status, 'CANCEL_UNCONFIRMED');
  assert.equal(state.cancels, 1);
  state.reported = true;
  assert.equal((await cancelPostOnlyOrder(pool, options)).status, 'CANCEL_UNCONFIRMED');
  state.final = true;
  state.wrongReceipt = true;
  assert.equal((await cancelPostOnlyOrder(pool, options)).status, 'CANCEL_UNCONFIRMED');
  assert.equal((await readExposureBudget(pool, owner)).used, '1200000');
  state.wrongReceipt = false;
  const cancelled = await cancelPostOnlyOrder(pool, options);
  assert.equal(cancelled.transactionHash, mockHash);
  assert.equal(cancelled.released, true);
  assert.equal((await cancelPostOnlyOrder(pool, options)).released, true);
  assert.equal((await readExposureBudget(pool, owner)).used, '0');
  assert.equal((await reserveExposure(pool, otherVenue)).accepted, true);
});

test('recovers an accepted save without resubmitting and retains inventory after a fill', async () => {
  const { state, owner, options } = await rehearsal();
  state.lostResponse = true;
  await assert.rejects(placePostOnlyOrder(pool, options), /dropped response/);
  const existing = await placePostOnlyOrder(pool, options);
  state.hash = existing.orderHash;
  assert.equal(existing.recovered, true);
  assert.equal(state.saves, 1);
  const altered = structuredClone(options.plan);
  altered.order.info.nonce = '456';
  await assert.rejects(placePostOnlyOrder(pool, { ...options, plan: altered }), /bound to different terms/);
  state.reported = true;
  state.final = true;
  state.fill = 1n;
  const result = await cancelPostOnlyOrder(pool, options);
  assert.equal(result.status, 'FILLS_REQUIRE_RECONCILIATION');
  assert.equal(result.fillAttribution, 'unknown');
  assert.equal(result.released, false);
  assert.equal((await readExposureBudget(pool, owner)).used, '1200000');
});

test('reconciles a journaled cancellation directly from Hedera without authenticating to SaucerSwap', async () => {
  const { state, owner, options } = await rehearsal();
  const placed = await placePostOnlyOrder(pool, options);
  state.hash = placed.orderHash;
  const { rpc, plan } = options;
  const challenges = state.challenges;
  const reconcile = (transactionHash = mockHash) => reconcilePostOnlyCancellation(pool, { rpc, plan, transactionHash });
  assert.equal((await reconcile()).status, 'CANCEL_UNCONFIRMED');
  state.final = true;
  assert.equal((await reconcile(zeroHash)).released, false);
  state.wrongReceipt = true;
  assert.equal((await reconcile()).released, false);
  state.wrongReceipt = false;
  state.fill = 1n;
  assert.equal((await reconcile()).status, 'FILLS_REQUIRE_RECONCILIATION');
  assert.equal((await readExposureBudget(pool, owner)).used, '1200000');
  state.fill = 0n;
  assert.equal((await reconcile()).released, true);
  assert.equal((await reconcile()).released, true);
  assert.equal((await readExposureBudget(pool, owner)).used, '0');
  assert.equal(state.challenges, challenges);
  assert.equal(state.cancels, 0);
});

test('an unavailable API, wrong ledger network or altered order stops preparation', async () => {
  const wallet = Wallet.createRandom();
  const { state, ...dependencies } = mockVenue(wallet);
  const options = { ...dependencies, wallet, intent: intentFor() };
  state.down = true;
  await assert.rejects(preparePostOnlyOrder(options), /HTTP 503/);
  assert.equal(state.challenges, 0);
  state.down = false;
  state.wrongChain = true;
  await assert.rejects(preparePostOnlyOrder(options), /Wrong Hedera testnet RPC chain/);
  assert.equal(state.challenges, 0);
  state.wrongChain = false;
  state.changedOrder = true;
  await assert.rejects(preparePostOnlyOrder(options), /changes the approved post-only terms/);
  assert.equal(state.saves, 0);
});
