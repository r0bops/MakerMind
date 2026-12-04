import { Interface, ZeroAddress } from 'ethers';

const BOOK = 'https://orderbook-api.saucerswap.finance';
const TEST_BOOK = 'https://testnet-orderbook-api.saucerswap.finance';
const RELAY = 'https://mainnet.hashio.io/api';
const MIRROR = 'https://mainnet.mirrornode.hedera.com/api/v1';
const V1 = '0.0.3045981';
const WHBAR = '0.0.1456986';
const V3_HBAR = ZeroAddress;
const USDC = '0.0.456858';
const HBAR_UNIT = 100000000n;
const ABI = new Interface([
  'function getAmountsOut(uint256 amountIn,address[] path) view returns (uint256[] amounts)',
]);

const address = (id) => '0x' + BigInt(id.split('.')[2]).toString(16).padStart(40, '0');
async function get(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw new Error('HTTP ' + response.status + ' for ' + url);
  return response.json();
}
async function status(url) {
  return (await fetch(url, { signal: AbortSignal.timeout(12000) })).status;
}
async function rpc(method, params) {
  const response = await fetch(RELAY, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', method, id: 1, params }), signal: AbortSignal.timeout(12000) });
  const result = await response.json();
  if (!response.ok) throw Error('Mainnet ' + method + ' HTTP ' + response.status + ': ' + (result.error?.message ?? 'unavailable'));
  if (result.error) throw Error('Read-only ' + method + ' failed: ' + result.error.message);
  return result.result;
}
const call = async (entity, name, args, block) => ABI.decodeFunctionResult(name, await rpc('eth_call', [{
  to: address(entity), data: ABI.encodeFunctionData(name, args),
}, block]))[0];

async function capture() {
  const [markets, testnetBooks, testnetDomain, chain, block] = await Promise.all([
    get(BOOK + '/books?limit=100'), status(TEST_BOOK + '/books'), status(TEST_BOOK + '/signature/domain'),
    rpc('eth_chainId', []), rpc('eth_blockNumber', []),
  ]);
  if (chain !== '0x127' || markets.total !== markets.orderbooks.length) throw Error('Incomplete mainnet market list');
  const books = await Promise.all(markets.orderbooks.map(async (book) => {
    const [depth, tape] = await Promise.all([get(BOOK + '/depth/' + book.id),
      get(BOOK + '/trades/' + book.id + '?sort=desc&page=1&limit=50')]);
    const fills = tape.trades.filter(({ timestamp }) => timestamp >= tape.timestamp - 86400000);
    return { id: book.id, pair: book.baseTokenSymbol + '/' + book.quoteTokenSymbol, status: book.status,
      takerFeePips: book.takerFeePips, makerFeePips: book.makerFeePips, minNotional: book.minNotional,
      quoteVolume24h: book.quoteVol24h, quoteTokenDecimals: book.quoteTokenDecimals, tapeTime: tape.timestamp,
      fillsPast24hInSample: fills.length, latestFill: tape.trades[0] ?? null, bids: depth.bids.length, asks: depth.asks.length };
  }));
  const hbarBook = books.find(({ pair }) => pair === 'HBAR/USDC');
  const pair = [WHBAR, USDC].map(address);
  const quote = async (hbar) => {
    const inTinybars = hbar * HBAR_UNIT;
    const [book, v1] = await Promise.all([
      get(BOOK + '/books/' + hbarBook.id + '/quote/exact-input?inputToken=' + V3_HBAR + '&inputAmount=' + inTinybars),
      call(V1, 'getAmountsOut', [inTinybars, pair], block),
    ]);
    const amm = v1[1];
    const estimatedBookNet = BigInt(book.expectedOutputAmount) * (1000000n - BigInt(hbarBook.takerFeePips)) / 1000000n;
    return { inputHbar: String(hbar), v3: book, v3AfterListedTakerFeeUsdc: String(estimatedBookNet), v1Usdc: String(v1[1]),
      v3GrossGapBps: String((BigInt(book.expectedOutputAmount) - amm) * 10000n / amm) };
  };
  const quotes = await Promise.all([350n, 3000n].map(quote));
  const fillResult = await get(MIRROR + '/contracts/results/' + hbarBook.latestFill.transactionHash);
  const [records, exchange] = await Promise.all([
    get(MIRROR + '/transactions?timestamp=eq:' + fillResult.timestamp),
    get(MIRROR + '/network/exchangerate?timestamp=' + fillResult.timestamp),
  ]);
  const record = records.transactions.find(({ result }) => result === 'SUCCESS');
  if (fillResult.result !== 'SUCCESS' || !record) throw Error('Latest HBAR/USDC tape transaction did not reconcile');
  return { capturedAt: new Date().toISOString(), testnet: { books: testnetBooks, signingDomain: testnetDomain }, books, quotes, mainnetBlock: block,
    publicFillReceipt: { hash: fillResult.hash, transactionId: record.transaction_id, chargedFeeTinybars: record.charged_tx_fee,
      exchangeRate: exchange.current_rate, consensusTimestamp: fillResult.timestamp } };
}

capture().then((result) => console.log(JSON.stringify(result, null, 2))).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
