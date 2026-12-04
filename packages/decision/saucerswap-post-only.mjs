import { Interface, TypedDataEncoder, ZeroAddress, getAddress, isHexString } from 'ethers';
import { claimExposureSigning, readExposureAction, reconcileExposure, recordExposureSubmission, reserveExposure } from './exposure-budget.mjs';
import { tokenUnits } from './price-mark.mjs';
import { sha256 } from './trail.mjs';

const TESTNET_API = 'https://testnet-orderbook-api.saucerswap.finance';
const TESTNET_CHAIN_ID = 296n;
const VENUE = 'saucerswap-v3-testnet';
const REACTOR_NAME = 'PartialFillLimitOrderReactor';
const typedFields = (fields) => fields.map(([name, type]) => ({ name, type }));
const types = {
  OrderInfo: typedFields([
    ['reactor', 'address'], ['swapper', 'address'], ['nonce', 'uint256'], ['deadline', 'uint256'],
    ['additionalValidationContract', 'address'], ['additionalValidationData', 'bytes'],
  ]),
  OutputToken: typedFields([['token', 'address'], ['amount', 'uint256'], ['recipient', 'address']]),
  PartialFillInputToken: typedFields([['token', 'address'], ['amount', 'uint256']]),
  PartialFillLimitOrder: typedFields([
    ['info', 'OrderInfo'], ['input', 'PartialFillInputToken'], ['output', 'OutputToken'],
    ['makerOnly', 'bool'], ['takerOnce', 'bool'], ['maxTakerFeePips', 'uint32'], ['maxMakerFeePips', 'uint32'],
  ]),
};
const reactor = new Interface([
  'function eip712Domain() view returns(bytes1 fields,string name,string version,uint256 chainId,address verifyingContract,bytes32 salt,uint256[] extensions)',
  'function orderStates(bytes32) view returns(uint120 principalFilled,uint120 makerMatchedFilled,bool cancelled,uint8 sigMode)',
  'event OrderCancelled(bytes32 indexed orderHash,address indexed swapper)',
]);
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const address = (value) => getAddress(value).toLowerCase();
const sameAddress = (left, right) => address(left) === address(right);
const positiveId = (value) => Number.isSafeInteger(value) && value > 0;

async function readTestnetAccount(id) {
  const response = await fetch(`https://testnet.mirrornode.hedera.com/api/v1/accounts/${id}`,
    { redirect: 'error', signal: AbortSignal.timeout(12_000) });
  assert(response.ok, `Hedera testnet owner lookup: HTTP ${response.status}`);
  return response.json();
}

async function checkOwner(owner, swapper, readAccount) {
  if (owner === swapper) return;
  assert(/^0\.0\.[1-9]\d*$/.test(owner), 'Invalid Hedera exposure owner');
  const account = await readAccount(owner);
  assert(account?.account === owner && sameAddress(account.evm_address, swapper), 'Order wallet does not control the budget owner account');
}

export function saucerSwapTestnetApi(request = fetch) {
  return async (path, { method = 'GET', body, token } = {}) => {
    const headers = { accept: 'application/json' };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (token) headers.authorization = `Bearer ${token}`;
    const response = await request(`${TESTNET_API}${path}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error', signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) throw new Error(`SaucerSwap testnet ${method} ${path.split('?')[0]}: HTTP ${response.status}`);
    return { status: response.status, data: await response.json() };
  };
}

async function authenticate(api, wallet) {
  const accountId = address(wallet.address);
  const { data: challenge } = await api('/auth/challenge', { method: 'POST', body: { accountId } });
  assert(typeof challenge?.message === 'string' && challenge.message.length > 0, 'Missing SaucerSwap authentication challenge');
  const signature = await wallet.signMessage(challenge.message);
  const { data } = await api('/auth/verify', { method: 'POST', body: { accountId, signature } });
  assert(typeof data?.token === 'string' && data.token.length > 0, 'Missing SaucerSwap session token');
  return data.token;
}

async function contractCall(rpc, at, functionName, params = [], block = 'latest') {
  const data = reactor.encodeFunctionData(functionName, params);
  const result = await rpc('eth_call', [{ to: at, data }, block]);
  return reactor.decodeFunctionResult(functionName, result);
}

async function checkDomain(rpc, domain) {
  assert(BigInt(domain?.chainId ?? 0) === TESTNET_CHAIN_ID && domain.name === REACTOR_NAME && domain.version === '1',
    'Unexpected SaucerSwap testnet signing domain');
  const at = address(domain.verifyingContract);
  const chain = await rpc('eth_chainId', []);
  assert(BigInt(chain) === TESTNET_CHAIN_ID, 'Wrong Hedera testnet RPC chain');
  const [fields, name, version, network, contract, , extensions] = await contractCall(rpc, at, 'eip712Domain');
  assert(fields === '0x0f' && name === domain.name && version === domain.version && network === TESTNET_CHAIN_ID &&
    sameAddress(contract, at) && extensions.length === 0, 'API signing domain differs from the deployed reactor');
  return { name, version, chainId: Number(network), verifyingContract: at };
}

function exactOrder(order, domain, request, swapper, feeCap) {
  const { info, input, output, makerOnly, takerOnce, maxTakerFeePips, maxMakerFeePips } = order;
  tokenUnits(info.nonce, 'order nonce');
  assert(sameAddress(info.reactor, domain.verifyingContract) && sameAddress(info.swapper, swapper) &&
    info.deadline === request.deadline && sameAddress(info.additionalValidationContract, ZeroAddress) &&
    info.additionalValidationData === '0x' && sameAddress(input.token, request.inputToken) &&
    sameAddress(output.token, request.outputToken) && sameAddress(output.recipient, request.recipient) &&
    input.amount === request.inputAmount && output.amount === request.outputAmount && makerOnly === true && takerOnce === false,
  'Built order changes the approved post-only terms');
  assert(Number.isSafeInteger(maxMakerFeePips) && maxMakerFeePips >= 0 && maxMakerFeePips <= feeCap &&
    Number.isSafeInteger(maxTakerFeePips) && maxTakerFeePips >= 0 && maxTakerFeePips <= 1_000_000,
  'Built order exceeds the approved maker fee or has an invalid taker fee');
  return { info, input, output, makerOnly, takerOnce, maxTakerFeePips, maxMakerFeePips };
}

export async function preparePostOnlyOrder({ api = saucerSwapTestnetApi(), rpc, wallet, intent, now = Date.now, readAccount = readTestnetAccount }) {
  const { orderbookId, inputAmount, outputAmount, deadline, feeCap, valuation, inputUsdUpper, actionId } = intent;
  const expires = tokenUnits(deadline, 'order deadline');
  const nowSeconds = BigInt(Math.floor(now() / 1_000));
  const spend = tokenUnits(inputAmount, 'order input');
  const upperMark = tokenUnits(inputUsdUpper, 'USD micro-units per whole input token');
  assert(positiveId(orderbookId) && spend > 0n && spend < 2n ** 120n && tokenUnits(outputAmount, 'order output') > 0n &&
    upperMark > 0n && typeof valuation === 'string' && valuation.length > 0 && /^[a-zA-Z0-9._-]{1,80}$/.test(actionId ?? '') &&
    expires > nowSeconds && expires <= nowSeconds + 3_600n &&
    Number.isSafeInteger(feeCap) && feeCap >= 0 && feeCap < 1_000_000, 'Invalid bounded post-only order intent');
  const inputToken = address(intent.inputToken);
  const outputToken = address(intent.outputToken);
  const swapper = address(wallet.address);
  const owner = intent.owner ?? swapper;
  const [domainResponse, bookResponse] = await Promise.all([api('/signature/domain'), api('/books')]);
  const domain = await checkDomain(rpc, domainResponse.data);
  await checkOwner(owner, swapper, readAccount);
  const book = bookResponse.data.orderbooks.find(({ id }) => id === orderbookId);
  assert(book?.status === 'OPEN' && book.isMarketHalted === 0 && inputToken !== outputToken, 'Order book is unavailable');
  const base = address(book.baseTokenEvmAddress);
  const quote = address(book.quoteTokenEvmAddress);
  const direction = inputToken === base && outputToken === quote ? 'SELL' : inputToken === quote && outputToken === base ? 'BUY' : null;
  const decimals = direction === 'SELL' ? book.baseTokenDecimals : book.quoteTokenDecimals;
  assert(direction && Number.isSafeInteger(decimals) && decimals >= 0 && decimals <= 18, 'Approved token pair or token decimals differ from the book');
  const scale = 10n ** BigInt(decimals);
  const amount = ((spend * upperMark + scale - 1n) / scale).toString();
  const token = await authenticate(api, wallet);
  const { data: onboarding } = await api(`/onboarding/${orderbookId}/status`, { token });
  assert(onboarding?.isComplete === true, 'Order wallet must finish SaucerSwap testnet onboarding');
  const request = { orderbookId: String(orderbookId), type: 'LIMIT', deadline, inputToken, inputAmount, outputToken, outputAmount,
    recipient: swapper, makerOnly: true, takerOnce: false, isAMMEnabled: false };
  const { data } = await api('/orders/build', { method: 'POST', body: { orderRequests: [request] }, token });
  assert(data?.orders?.length === 1, 'Expected one built SaucerSwap order');
  const order = exactOrder(data.orders[0], domain, request, swapper, feeCap);
  return { domain, owner, swapper, valuation, actionId, request, order, amount, direction, feeCap };
}

function exposureFor(plan) {
  assert(plan.domain.chainId === Number(TESTNET_CHAIN_ID) && plan.request.type === 'LIMIT' && plan.request.makerOnly === true &&
    /^[1-9]\d*$/.test(plan.request.orderbookId) && /^[a-zA-Z0-9._-]{1,80}$/.test(plan.actionId ?? '') &&
    plan.request.takerOnce === false && plan.request.isAMMEnabled === false && sameAddress(plan.request.recipient, plan.swapper),
  'An owner-bound testnet post-only plan is required');
  const order = exactOrder(plan.order, plan.domain, plan.request, plan.swapper, plan.feeCap);
  const orderHash = TypedDataEncoder.hash(plan.domain, types, order);
  return { owner: plan.owner, id: `${VENUE}:${plan.actionId}`, venue: VENUE, kind: 'order', orderHash,
    valuation: plan.valuation, amount: plan.amount, termsHash: sha256(plan) };
}

async function orderFromList(api, token, plan) {
  const { request, order, direction } = plan;
  for (let page = 1; page <= 20; page++) {
    const { data } = await api(`/orders?orderbookId=${request.orderbookId}&typeFilter=LIMIT&limit=50&page=${page}`, { token });
    const found = data.orders.filter((row) => row.nonce === order.info.nonce);
    if (found.length) {
      const [row] = found;
      assert(found.length === 1 && positiveId(row.id) && row.direction === direction && row.deadline === order.info.deadline,
        'Account order does not match the journaled nonce and terms');
      return row;
    }
    if (page * data.limit >= data.total) return null;
  }
  throw new Error('Order lookup exceeded its page limit');
}

export async function placePostOnlyOrder(pool, { api = saucerSwapTestnetApi(), rpc, wallet, plan, now = Date.now, readAccount = readTestnetAccount }) {
  const { orderHash, ...reservation } = exposureFor(plan);
  assert(sameAddress(wallet.address, plan.swapper), 'Post-only order must use its funding owner wallet');
  await checkOwner(plan.owner, plan.swapper, readAccount);
  const reserved = await reserveExposure(pool, reservation);
  if (reserved.state === 'submitted') {
    const token = await authenticate(api, wallet);
    const existing = await orderFromList(api, token, plan);
    if (existing) return { orderHash, orderId: existing.id, status: existing.status, recovered: true };
  }
  if (!reserved.accepted) return { orderHash, status: reserved.state ?? reserved.reason, submitted: false };
  await checkDomain(rpc, plan.domain);
  assert(BigInt(plan.order.info.deadline) > BigInt(Math.floor(now() / 1_000)), 'The post-only order expired before placement');
  const token = await authenticate(api, wallet);
  const { owner, id, termsHash } = reservation;
  if (!await claimExposureSigning(pool, { owner, id, termsHash })) return { orderHash, status: 'SIGNING_UNAVAILABLE', submitted: false };
  const raw = await wallet.signTypedData(plan.domain, types, plan.order);
  const signature = `0x00${raw.slice(2)}`;
  await recordExposureSubmission(pool, { owner, id, transactionId: orderHash });
  const body = { items: [{ order: plan.order, signature, orderbookId: plan.request.orderbookId, type: 'LIMIT' }] };
  const { data } = await api('/orders/save', { method: 'POST', body, token });
  assert(data?.orders?.length === 1, 'Expected one saved SaucerSwap order');
  const [saved] = data.orders;
  const confirmed = exactOrder(saved, plan.domain, plan.request, plan.swapper, plan.feeCap);
  assert(TypedDataEncoder.hash(plan.domain, types, confirmed) === orderHash && positiveId(saved.meta?.id),
    'Saved order does not match the signed order');
  return { orderHash, orderId: saved.meta.id, status: saved.meta.status, submitted: true };
}

async function cancellationReceipt(rpc, plan, orderHash, hash) {
  assert(isHexString(hash, 32), 'Missing onchain cancellation transaction hash');
  const [receipt, finalized, chain] = await Promise.all([
    rpc('eth_getTransactionReceipt', [hash]), rpc('eth_getBlockByNumber', ['finalized', false]), rpc('eth_chainId', []),
  ]);
  if (!receipt || !finalized || BigInt(finalized.number) < BigInt(receipt.blockNumber) || BigInt(chain) !== TESTNET_CHAIN_ID) return null;
  const block = await rpc('eth_getBlockByNumber', [receipt.blockNumber, false]);
  if (!block || block.hash !== receipt.blockHash || receipt.transactionHash !== hash || receipt.status !== '0x1') return null;
  const at = plan.domain.verifyingContract;
  const topic = reactor.getEvent('OrderCancelled').topicHash;
  const events = receipt.logs.filter((log) => sameAddress(log.address, at) && log.topics[0] === topic)
    .map((log) => reactor.parseLog(log).args);
  if (!events.some((event) => event.orderHash === orderHash && sameAddress(event.swapper, plan.swapper))) return null;
  const [principal, matched, canceled] = await contractCall(rpc, at, 'orderStates', [orderHash], receipt.blockNumber);
  if (!canceled) return null;
  return { principal: principal.toString(), matched: matched.toString(), sequence: BigInt(receipt.blockNumber).toString() };
}

async function readJournaledOrder(pool, plan) {
  const order = exposureFor(plan);
  const { owner, id, orderHash, termsHash } = order;
  const exposure = await readExposureAction(pool, { owner, id });
  assert(['submitted', 'closed'].includes(exposure?.state) && exposure.venue === VENUE && exposure.termsHash === termsHash &&
    exposure.transactionId === orderHash, 'No matching journaled SaucerSwap submission');
  return { ...order, state: exposure.state };
}

async function settleCancellation(pool, { rpc, plan, order, hash }) {
  const { owner, id, orderHash, termsHash } = order;
  const settlement = await cancellationReceipt(rpc, plan, orderHash, hash);
  if (!settlement) return { orderHash, status: 'CANCEL_UNCONFIRMED', released: false };
  if (settlement.principal !== '0' || settlement.matched !== '0') {
    return { orderHash, status: 'FILLS_REQUIRE_RECONCILIATION', settlement, fillAttribution: 'unknown', released: false };
  }
  await reconcileExposure(pool, { owner, id, transactionId: orderHash, expectedTermsHash: termsHash,
    finalAmount: '0', evidence: hash, sequence: settlement.sequence });
  return { orderHash, status: 'CANCELED', transactionHash: hash, released: true };
}

export async function reconcilePostOnlyCancellation(pool, { rpc, plan, transactionHash }) {
  assert(isHexString(transactionHash, 32), 'Expected a Hedera cancellation transaction hash');
  const order = await readJournaledOrder(pool, plan);
  return settleCancellation(pool, { rpc, plan, order, hash: transactionHash.toLowerCase() });
}

export async function cancelPostOnlyOrder(pool, { api = saucerSwapTestnetApi(), rpc, wallet, plan,
  readAccount = readTestnetAccount, requestCancellation = true }) {
  assert(sameAddress(wallet.address, plan.swapper), 'Post-only cancellation must use the funding owner wallet');
  await checkOwner(plan.owner, plan.swapper, readAccount);
  const order = await readJournaledOrder(pool, plan);
  const { orderHash, state } = order;
  const token = await authenticate(api, wallet);
  const active = await orderFromList(api, token, plan);
  if (!active) return { orderHash, status: 'AWAITING_ORDER', released: false };
  const { id: orderId } = active;
  const { data: history } = await api(`/orders/${orderId}/history?typeFilter=CANCELED&limit=20`, { token });
  assert(history.orderId === orderId && String(history.orderbookId) === plan.request.orderbookId, 'Cancellation history belongs to another order');
  const cancellation = history.events.find(({ type, txHash }) => type === 'CANCELED' && isHexString(txHash, 32));
  if (!cancellation) {
    if (!requestCancellation || state === 'closed') return { orderHash, orderId, status: 'CANCEL_UNCONFIRMED', released: false };
    if (active.status !== 'ACTIVE' && active.status !== 'PARTIAL_FILLED') return { orderHash, orderId, status: active.status, released: false };
    const { status, data } = await api('/cancel', { method: 'POST', body: { orderIds: [orderId] }, token });
    assert(status === 202 && data.status === 'PENDING', 'Expected an asynchronous SaucerSwap cancellation');
    return { orderHash, orderId, status: data.accepted.includes(orderId) ? 'CANCEL_PENDING' : 'CANCEL_UNCONFIRMED', released: false };
  }
  const result = await settleCancellation(pool, { rpc, plan, order, hash: cancellation.txHash.toLowerCase() });
  return { ...result, orderId };
}
