import { createServer } from 'node:http';
import { once } from 'node:events';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
import { Pool } from 'pg';
import { x402Client, x402HTTPClient } from '@x402/core/client';
import { x402ResourceServer, HTTPFacilitatorClient } from '@x402/core/server';
import { decodePaymentSignatureHeader, encodePaymentRequiredHeader, encodePaymentResponseHeader } from '@x402/core/http';
import { createClientHederaSigner, PrivateKey, Transaction } from '@x402/hedera';
import { ExactHederaScheme as ServerScheme } from '@x402/hedera/exact/server';
import { ExactHederaScheme as ClientScheme } from '@x402/hedera/exact/client';
import { prepareSignalStorage, initializeSignalBudget, readSignalBudget, reserveSignalSpend, journalSignedSignalPayment,
  abandonUnpreparedSignalPayment, confirmSignalSpend } from './signal-budget.mjs';
import { transaction } from './postgres.mjs';
import { validatePriceMark } from './price-mark.mjs';
import { buildHedgeReplayPlan } from './testnet-hedge.mjs';
import { evaluateSignals } from './market-signals.mjs';
import { captureWindowOffer, liveWindowProduct, LIVE_WINDOW_PRODUCT } from './live-window-signal.mjs';
import { loadRecordedMarkets } from './recorded-market.mjs';
import { SIGNAL_BUYER as BUYER, SIGNAL_MERCHANT as MERCHANT, validateSignalTransfer } from './signal-receipt.mjs';
import { canonical } from './trail.mjs';
import { withWorkerActivity } from './worker-activity.mjs';

const NETWORK = 'hedera:testnet';
const MIRROR = 'https://testnet.mirrornode.hedera.com/api/v1';
const PRICE = '2500000';
const DEFAULT_FACILITATOR = 'https://x402.org/facilitator';
const ORIGIN = 'http://127.0.0.1:4027';
const DEPEG = 'usdc-depeg-2023-03';
const MARKET_PRODUCT = 'usdc-depeg-fee-lvr-v1';
const hedge = JSON.parse(readFileSync(new URL('./fixtures/hedera-spot-hedge-run.json', import.meta.url), 'utf8'));
const assert = (ok, info) => { if (!ok) throw new Error(info); };

function nativeId(id) {
  const match = /^(0\.0\.\d+)[@-](\d{10})[.-](\d{9})$/.exec(id);
  assert(match, 'Malformed Hedera transaction reference');
  return match.slice(1).join('-');
}

async function mirror(path) {
  const result = await fetch(MIRROR + '/' + path, { signal: AbortSignal.timeout(10000) });
  if (result.status === 404) return null;
  assert(result.ok, 'Mirror Node request did not succeed');
  return result.json();
}

function signedTransactionId(payload) {
  assert(typeof payload?.payload?.transaction === 'string', 'Expected a native Hedera transfer payment');
  return nativeId(Transaction.fromBytes(Buffer.from(payload.payload.transaction, 'base64')).transactionId.toString());
}

async function verifiedPayment(id, missingIsExpected = false) {
  const native = nativeId(id);
  let result;
  for (let i = 0; i < (missingIsExpected ? 1 : 15); i++) {
    result = await mirror('transactions/' + native);
    if (result?.transactions?.length) break;
    if (!missingIsExpected) await pause(900);
  }
  if (missingIsExpected && !result) return null;
  return validateSignalTransfer(result, { transaction: native, buyer: BUYER, merchant: MERCHANT, amount: PRICE });
}

const response = (res, status, body, headers) => {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store', ...headers });
  res.end(JSON.stringify(body));
};

async function startMerchant(pool, facilitatorUrl, product) {
  const facilitator = new HTTPFacilitatorClient({ url: facilitatorUrl });
  const server = new x402ResourceServer(facilitator).register(NETWORK, new ServerScheme());
  await server.initialize();
  const terms = await server.buildPaymentRequirements({ scheme: 'exact', network: NETWORK, payTo: MERCHANT,
    price: { asset: '0.0.0', amount: PRICE }, maxTimeoutSeconds: 120 });
  const http = createServer(async (req, res) => {
    const signal = product.resources.get(req.url);
    if (req.method !== 'GET' || !signal) return response(res, 404, { reason: 'NOT_FOUND' });
    try {
      const info = { url: ORIGIN + req.url, description: product.description, mimeType: 'application/json' };
      const signature = req.headers['payment-signature'];
      if (!signature) {
        const required = await server.createPaymentRequiredResponse(terms, info, 'Payment required for market signal');
        return response(res, 402, required, { 'PAYMENT-REQUIRED': encodePaymentRequiredHeader(required) });
      }
      const payload = decodePaymentSignatureHeader(signature);
      const matched = server.findMatchingRequirements(terms, payload);
      assert(payload.resource?.url === info.url && matched, 'Payment scope differs from the advertised signal');
      const id = signedTransactionId(payload);
      const linked = await pool.query(
        'INSERT INTO signal_delivery(transaction_id, resource) VALUES($1,$2) ON CONFLICT DO NOTHING', [id, req.url],
      );
      const result = await transaction(pool, async (client) => {
        const { rows: [delivery] } = await client.query('SELECT * FROM signal_delivery WHERE transaction_id=$1 FOR UPDATE', [id]);
        assert(delivery.resource === req.url, 'Payment was already bound to another resource');
        if (delivery.receipt) return delivery.receipt;
        const confirmed = linked.rowCount === 0 && await verifiedPayment(id, true);
        let settled;
        if (confirmed) {
          settled = { success: true, transaction: id, network: NETWORK, payer: BUYER };
        } else {
          const checked = await server.verifyPayment(payload, matched);
          assert(checked.isValid && checked.payer === BUYER, checked.invalidReason ?? 'Unexpected buyer');
          product.requireCurrent?.();
          settled = await server.settlePayment(payload, matched);
          assert(settled.success && nativeId(settled.transaction) === id, settled.errorReason ?? 'Settlement failed');
        }
        await client.query('UPDATE signal_delivery SET receipt=$2 WHERE transaction_id=$1', [id, settled]);
        return settled;
      });
      return response(res, 200, signal, { 'PAYMENT-RESPONSE': encodePaymentResponseHeader(result) });
    } catch (error) {
      return response(res, 402, { reason: error.message });
    }
  });
  http.listen(4027, '127.0.0.1');
  await once(http, 'listening');
  return http;
}

async function hedgeDecisionEffect({ reference }) {
  const missing = validatePriceMark({ ...hedge.plan.price, reference: null });
  assert(canonical(reference) === canonical(hedge.plan.price.reference) && missing.reason === 'MISSING_REFERENCE', 'Unexpected replay signal');
  const rerun = await buildHedgeReplayPlan(hedge.plan.marketBlock, hedge.plan.ownerWallet, reference);
  assert(canonical(rerun.decision) === canonical(hedge.plan.decision), 'Paid reference did not reproduce the recorded decision');
  return { withoutSignal: { action: 'HOLD', reason: missing.reason }, withSignal: {
    action: rerun.decision.action, candidate: rerun.decision.selected.id,
    inputBaseUnits: rerun.decision.selected.input.toString(), mode: 'historical-replay',
  } };
}

function purchaseProduct(dataFolder) {
  if (!dataFolder) {
    const reference = hedge.plan.price.reference;
    return { description: 'Recorded Kraken price reference', replay: hedgeDecisionEffect, resources: new Map([
      ['/signals/reference-6927979', { sourceMode: 'replay', reference }],
      ['/signals/reference-refresh', { sourceMode: 'replay', reference: {
        ...reference, snapshot: 'trade:6917303', observedAt: 1678665604, priceBaseUnits: '991400',
      } }],
    ]) };
  }

  const market = loadRecordedMarkets(dataFolder)[DEPEG];
  const checkpoint = (minute) => evaluateSignals(market, Date.parse(`2023-03-10T04:${minute}:00Z`));
  const prior = checkpoint(36);
  const current = checkpoint(37);
  assert(prior.recommendation.proposedDeploymentCapBps > 0 && current.recommendation.pullBack &&
    current.recommendation.proposedDeploymentCapBps === 0, 'Recorded market data does not reproduce the fee/LVR crossover');
  return { id: MARKET_PRODUCT, description: 'Calculated USDC depeg signal at a recorded UTC checkpoint', resources: new Map([
    ['/signals/usdc-depeg-0437', { sourceMode: 'replay', event: DEPEG, marketSignal: current }],
    ['/signals/usdc-depeg-0438', { sourceMode: 'replay', event: DEPEG, marketSignal: checkpoint(38) }],
  ]), replay: ({ marketSignal }) => ({
    comparison: 'same-position-prior-policy-vs-updated-signal',
    priorDecision: { asOf: prior.asOf, action: 'MAINTAIN_DEPLOYMENT', feesToLvr: prior.economics.feesToLvr,
      deploymentCapBps: prior.recommendation.proposedDeploymentCapBps },
    paidDecision: { asOf: marketSignal.asOf, action: marketSignal.recommendation.pullBack ? 'PULL_BACK' : 'MAINTAIN_DEPLOYMENT',
      feesToLvr: marketSignal.economics.feesToLvr, deploymentCapBps: marketSignal.recommendation.proposedDeploymentCapBps },
  }) };
}

async function replayProduct(product, delivered, settlementTime) {
  const [expected] = product.resources.values();
  assert(canonical(delivered) === canonical(expected), 'Paid signal differs from its advertised observation');
  return product.replay(delivered, settlementTime);
}

async function purchase(pool, http, resource, sign, decisionId, product, checkOnly = false) {
  const url = ORIGIN + resource;
  const challenge = await fetch(url, { signal: AbortSignal.timeout(15000) });
  assert(challenge.status === 402, 'Expected an x402 challenge');
  const required = http.getPaymentRequiredResponse((name) => challenge.headers.get(name), await challenge.json());
  const [offer] = required.accepts;
  assert(required.x402Version === 2 && required.resource?.url === url && required.accepts.length === 1 && offer.scheme === 'exact' &&
    offer.network === NETWORK && offer.asset === '0.0.0' && offer.payTo === MERCHANT && offer.amount === PRICE &&
    (offer.extra?.assetTransferMethod ?? 'cryptoTransfer') === 'cryptoTransfer', 'Unexpected signal challenge terms');
  const attempt = await reserveSignalSpend(pool, { buyer: BUYER, resource, amount: offer.amount, merchant: MERCHANT, decisionId, checkOnly });
  if (!attempt.accepted) return { status: 'declined', challengeStatus: challenge.status, reason: attempt.reason };
  if (checkOnly) return { status: 'within-budget', challengeStatus: challenge.status };
  let { payload, transaction_id: id } = attempt;
  if (attempt.signNow) {
    try {
      payload = await sign(required);
      id = signedTransactionId(payload);
    } catch (error) {
      await abandonUnpreparedSignalPayment(pool, { buyer: BUYER, resource });
      throw error;
    }
    await journalSignedSignalPayment(pool, { buyer: BUYER, resource, payload, transactionId: id });
  }
  assert(payload && id, 'A prior signing claim is unresolved. Inspect the journal before retrying.');
  const reply = await fetch(url, { headers: http.encodePaymentSignatureHeader(payload), signal: AbortSignal.timeout(45000) });
  const body = await reply.json();
  assert(reply.ok, 'Paid request did not return the signal. ' + (body.reason ?? 'Check the journal.'));
  const settlement = http.getPaymentSettleResponse((name) => reply.headers.get(name));
  assert(settlement.success && settlement.network === NETWORK && nativeId(settlement.transaction) === id, 'Payment response does not match journal');
  const payment = await verifiedPayment(id);
  let observation;
  try {
    if (product.id === LIVE_WINDOW_PRODUCT) {
      const effect = await replayProduct(product, body, Math.floor(Number(payment.timestamp)));
      observation = { ...effect, fetchedAt: body.fetchedAt, expiresAt: body.expiresAt, count: body.trades.length,
        snapshotDigest: body.snapshotDigest, product: product.id };
    }
  } finally {
    // A confirmed transfer consumes the budget even if the merchant's body is unusable.
    await confirmSignalSpend(pool, { buyer: BUYER, resource, settlement, transactionId: id, observation });
  }
  return { status: 'paid', challengeStatus: challenge.status, responseStatus: reply.status, payment, signal: body };
}

async function run(path, product, decisionId = null) {
  assert(!existsSync(path), 'Choose a new evidence file before purchasing a signal');
  assert(decisionId == null || /^desk:[a-f0-9]{64}$/.test(decisionId),
    '--decision-id must be the owner-scoped desk decision ID being informed');
  const connectionString = process.env.MAKERMIND_X402_DATABASE_URL;
  const account = await mirror('accounts/' + BUYER);
  const key = PrivateKey.fromStringECDSA(process.env.MAKERMIND_X402_BUYER_KEY ?? '');
  assert(connectionString && key.publicKey.toStringRaw() === account.key.key, 'Funded testnet buyer and budget database required');
  const pool = new Pool({ connectionString });
  let server;
  try {
    if (product.id === LIVE_WINDOW_PRODUCT) await prepareSignalStorage(pool);
    else await initializeSignalBudget(pool, BUYER, PRICE);
    const initial = await readSignalBudget(pool, BUYER);
    const facilitator = process.env.MAKERMIND_X402_FACILITATOR ?? DEFAULT_FACILITATOR;
    assert([DEFAULT_FACILITATOR, 'https://api.testnet.blocky402.com'].includes(facilitator), 'Use a configured Hedera testnet facilitator');
    server = await startMerchant(pool, facilitator, product);
    const scheme = new ClientScheme(createClientHederaSigner(BUYER, key, { network: NETWORK }));
    const client = new x402Client().register(NETWORK, scheme).setSpendControls({
      allowedAssets: [{ network: NETWORK, asset: '0.0.0', maxAmountPerPayment: PRICE }],
    });
    const http = new x402HTTPClient(client);
    let signatures = 0;
    const sign = (required) => {
      product.requireCurrent?.();
      signatures++;
      return http.createPaymentPayload(required);
    };
    const [firstResource, nextResource] = product.resources.keys();
    const first = await withWorkerActivity({ actor: 'Analyst', decisionId: decisionId ?? product.id ?? 'x402-signal-purchase',
      task: 'buying a market signal' }, () => purchase(pool, http, firstResource, sign, decisionId, product));
    assert(first.status === 'paid', 'First offer declined: ' + first.reason);
    const beforeNext = signatures;
    const second = await purchase(pool, http, nextResource, sign, decisionId, product, true);
    const final = await readSignalBudget(pool, BUYER);
    assert(signatures === beforeNext && (product.id === LIVE_WINDOW_PRODUCT ||
      (second.reason === 'SIGNAL_BUDGET_EXHAUSTED' && final.settled === PRICE && final.available === '0')),
    'Unexpected follow-up signal budget result');
    const effect = await replayProduct(product, first.signal, Math.floor(Number(first.payment.timestamp)));
    const report = { ...(decisionId ? { decisionId } : {}), buyer: BUYER, merchant: MERCHANT, network: NETWORK, asset: '0.0.0', facilitator,
      ...(product.id ? { product: product.id } : {}), first,
      second: { ...second, signatures: signatures - beforeNext }, budget: { initial, final }, ...(product.id === LIVE_WINDOW_PRODUCT ? { signalEffect: effect } : { replay: effect }) };
    writeFileSync(path, canonical(report) + '\n', { flag: 'wx', mode: 0o600, flush: true });
    console.log(canonical(report));
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    await pool.end();
  }
}

async function verify(path, product, expectedDecisionId) {
  const report = JSON.parse(readFileSync(path, 'utf8'));
  assert(report.buyer === BUYER && report.merchant === MERCHANT && report.network === NETWORK && report.product === product.id,
    'Unexpected payment scope or signal product');
  if (expectedDecisionId != null) assert(report.decisionId === expectedDecisionId, 'Report names a different decision');
  if (report.decisionId != null) assert(/^desk:[a-f0-9]{64}$/.test(report.decisionId),
    'The report decision ID is not an owner-scoped desk decision');
  const payment = await verifiedPayment(report.first.payment.transaction);
  assert(canonical(payment) === canonical(report.first.payment), 'Report does not match public Hedera settlement');
  const final = report.budget.final;
  const denial = report.second.status === 'declined' && report.second.reason === 'SIGNAL_BUDGET_EXHAUSTED';
  const live = product.id === LIVE_WINDOW_PRODUCT;
  assert(report.first.status === 'paid' && report.first.challengeStatus === 402 && report.first.responseStatus === 200 &&
    report.second.challengeStatus === 402 && report.second.signatures === 0, 'Incomplete paid delivery or budget check');
  assert(/^\d+$/.test(final.settled) && /^\d+$/.test(final.allocated) && /^\d+$/.test(final.available) &&
    BigInt(final.settled) >= BigInt(payment.amount) && BigInt(final.settled) <= BigInt(final.allocated) &&
    BigInt(final.limit) === BigInt(final.allocated) + BigInt(final.available), 'Inconsistent signal budget');
  assert(live ? denial || report.second.status === 'within-budget' :
    denial && final.settled === payment.amount && final.available === '0', 'Unexpected follow-up budget result');
  const replay = await replayProduct(product, report.first.signal, Math.floor(Number(payment.timestamp)));
  const key = product.id === LIVE_WINDOW_PRODUCT ? 'signalEffect' : 'replay';
  assert(canonical(replay) === canonical(report[key]), 'Reported decision effect did not match the purchased signal');
  console.log(canonical({ payment, [key]: replay }));
}

const [mode, file, ...options] = process.argv.slice(2);
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
try {
  if (mode === 'prepare-live' || mode === 'inspect-live') {
    let offer;
    if (mode === 'prepare-live') {
      assert(file && options.length === 1, 'Use prepare-live <new-offer.json> <snapshot-report-or-prepared-decision.json>');
      const input = readJson(options[0]);
      offer = await captureWindowOffer(input.decision?.snapshot ?? input.snapshot);
      writeFileSync(file, canonical(offer) + '\n', { flag: 'wx', mode: 0o600, flush: true });
    } else {
      assert(file && options.length === 0, 'Use inspect-live <offer.json>');
      offer = readJson(file);
    }
    console.log(canonical({ source: offer.signal.source, digest: offer.digest, expiresAt: offer.signal.expiresAt,
      sampledTrades: offer.signal.trades.length, preview: liveWindowProduct(offer).replay(offer.signal, offer.signal.fetchedAt) }));
  } else {
    assert(file && ['run', 'verify'].includes(mode),
      'Use run|verify <report.json> [recorded-data-folder | --live-offer=<path>] [--decision-id=desk:...]');
    let folder, offerPath, decisionId = null;
    for (const option of options) {
      if (/^--decision-id=desk:[a-f0-9]{64}$/.test(option) && !decisionId) decisionId = option.slice('--decision-id='.length);
      else if (option.startsWith('--live-offer=') && !offerPath && !folder && option.slice('--live-offer='.length)) offerPath = option.slice('--live-offer='.length);
      else if (!option.startsWith('--') && !offerPath && !folder) folder = option;
      else throw new Error('Unexpected signal purchase arguments');
    }
    const offer = offerPath && readJson(offerPath);
    if (offer && mode === 'run') {
      assert(decisionId && offer.snapshot.decisionId === decisionId, 'Live purchase needs the prepared snapshot for this desk decision ID');
    }
    if (offer && mode === 'verify') {
      assert(offer.snapshot.decisionId && readJson(file).decisionId === offer.snapshot.decisionId, 'Live payment decision differs from the snapshot');
    }
    const product = offer ? liveWindowProduct(offer) : purchaseProduct(folder);
    await (mode === 'run' ? run(file, product, decisionId) : verify(file, product, decisionId));
  }
} catch (error) {
  console.error(error.status?.toString() ?? error.message);
  process.exitCode = 1;
}
