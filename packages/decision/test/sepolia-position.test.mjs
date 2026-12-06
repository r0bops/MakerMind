import assert from 'node:assert/strict';
import test from 'node:test';
import { Interface, ZeroAddress, toBeHex, toQuantity } from 'ethers';
import { buildFundedDesk } from '../funded-desk.mjs';
import { valueV3Lifecycle } from '../uniswap-v3-lifecycle.mjs';
import { readSepoliaPosition } from '../sepolia-position.mjs';

const manager = '0x1238536071e1c677a632429e3655c799b22cda52';
const pool = '0x12c9dd87e0194edd8d54547e0447e4bc38e87f9e';
const owner = '0x9e15a220cc2cfcfa3381c5488434291eb65eaa78';
const usdc = '0x768f42455a2d082e23ceef7d51e5787c82d67a39';
const weth = '0xfff9976782d46cc05630d1f6ebab18b2324d6b14';
const mint = '0xd8dbadfba33566fc0fe5170ec0c8421b30a1665070922c00cecd13b0c51db457';
const id = 235356n;
const abi = new Interface([
  'function ownerOf(uint256) view returns (address)',
  'function positions(uint256) view returns (uint96,address,address,address,uint24,int24,int24,uint128,uint256,uint256,uint128,uint128)',
  'function slot0() view returns (uint160,int24,uint16,uint16,uint16,uint8,bool)',
  'function liquidity() view returns (uint128)',
  'function mint((address,address,uint24,int24,int24,uint256,uint256,uint256,uint256,address,uint256))',
  'function multicall(bytes[])',
  'function refundETH()',
  'function collect((uint256,address,uint128,uint128)) payable returns (uint256,uint256)',
  'event Transfer(address indexed from,address indexed to,uint256 indexed tokenId)',
  'event Mint(address sender,address indexed owner,int24 indexed tickLower,int24 indexed tickUpper,uint128 amount,uint256 amount0,uint256 amount1)',
  'event IncreaseLiquidity(uint256 indexed tokenId,uint128 liquidity,uint256 amount0,uint256 amount1)',
  'event DecreaseLiquidity(uint256 indexed tokenId,uint128 liquidity,uint256 amount0,uint256 amount1)',
]);
const managerCollect = new Interface(['event Collect(uint256 indexed tokenId,address recipient,uint256 amount0,uint256 amount1)']);
const poolCollect = new Interface(['event Collect(address indexed owner,address recipient,int24 indexed tickLower,int24 indexed tickUpper,uint128 amount0,uint128 amount1)']);

function provider({ historyAvailable = true, reorg = false, missingPayout = false, sharedGas = false, extraCall = false } = {}) {
  const head = { hash: toBeHex(9, 32), number: '0x1389', timestamp: '0x68' };
  const opening = { hash: toBeHex(1, 32), number: '0x1' };
  const laterHash = toBeHex(7, 32);
  const log = (address, iface, name, args, index, later = false) => ({
    ...iface.encodeEventLog(iface.getEvent(name), args), address, logIndex: toQuantity(index), removed: false,
    blockNumber: later ? head.number : opening.number, blockHash: later ? head.hash : opening.hash,
    transactionHash: later ? laterHash : mint,
  });
  const increase = log(manager, abi, 'IncreaseLiquidity', [id, 100000n, 123n, 45n], 3);
  const openingLogs = [
    log(pool, abi, 'Mint', [manager, manager, -10, 10, 100000n, 123n, 45n], 1),
    log(manager, abi, 'Transfer', [ZeroAddress, owner, id], 2), increase,
  ];
  const decrease = log(manager, abi, 'DecreaseLiquidity', [id, 10000n, 20n, 10n], 5, true);
  const paid = log(pool, poolCollect, 'Collect', [manager, owner, -10, 10, 22n, 12n], 6, true);
  const collect = log(manager, managerCollect, 'Collect', [id, owner, 23n, 12n], 7, true);
  return async (method, params) => {
    if (method === 'eth_chainId') return '0xaa36a7';
    if (method === 'eth_getBlockByNumber') {
      if (params[0] === opening.number) return opening;
      return reorg && params[0] === head.number ? { ...head, hash: toBeHex(10, 32) } : head;
    }
    if (method === 'eth_getTransactionByHash') {
      const first = params[0] === mint;
      const action = first ? abi.encodeFunctionData('mint', [[usdc, weth, 500, -10, 10, 123, 45, 0, 0, owner, 10000]])
        : abi.encodeFunctionData('collect', [[id, owner, 100n, 100n]]);
      return { hash: params[0], blockHash: first ? opening.hash : head.hash, from: owner, to: manager,
        input: abi.encodeFunctionData('multicall', [[action, extraCall ? '0x12345678' : abi.encodeFunctionData('refundETH')]]) };
    }
    if (method === 'eth_getTransactionReceipt') {
      const first = params[0] === mint;
      assert.ok(first || params[0] === laterHash);
      const anotherNft = log(manager, abi, 'IncreaseLiquidity', [id + 1n, 1n, 2n, 3n], 8, true);
      return { transactionHash: params[0], status: '0x1', from: owner, to: manager, gasUsed: '0x11',
        effectiveGasPrice: '0x2', blockNumber: first ? opening.number : head.number,
        blockHash: first ? opening.hash : head.hash, logs: first ? openingLogs : [decrease, ...(missingPayout ? [] : [paid]), collect, ...(sharedGas ? [anotherNft] : [])] };
    }
    if (method === 'eth_getLogs') {
      if (!historyAvailable) throw new Error('Sepolia log range unavailable');
      assert.equal(params[0].address, manager);
      assert.equal(params[0].topics[1], toBeHex(id, 32));
      if (params[0].fromBlock === opening.number) {
        assert.equal(params[0].toBlock, '0x1388');
        return [increase];
      }
      assert.equal(params[0].fromBlock, head.number);
      return [decrease, collect];
    }
    assert.equal(method, 'eth_call');
    assert.equal(params[1], head.number);
    const { name, args } = abi.parseTransaction(params[0]);
    if (name === 'collect') {
      assert.equal(params[0].from, owner);
      assert.equal(args[0][0], id);
      assert.equal(args[0][1].toLowerCase(), owner);
      assert.equal(args[0][2], (1n << 128n) - 1n);
      assert.equal(args[0][3], args[0][2]);
    }
    const values = { ownerOf: [owner], positions: [0, ZeroAddress, usdc, weth, 500, -10, 10, 90000n, 0, 0, 0, 0],
      slot0: [1n << 96n, 0, 0, 0, 0, 0, true], liquidity: [90000n], collect: [3n, 4n] };
    return abi.encodeFunctionResult(name, values[name]);
  };
}

test('Sepolia compares deposited tokens with principal, pending claims and actual distributions at one price', async () => {
  const position = await readSepoliaPosition({ rpc: provider() });
  const v = position.valuation;
  assert.equal(v.status, 'reconciled');
  assert.equal(v.holdRaw, '168');
  assert.deepEqual(v.lifetimeFees, { amount0: '5', amount1: '6' });
  assert.equal(v.lifetimeFeesRaw, '11');
  assert.equal(v.positionGas.receipts.length, 2);
  assert.equal(v.positionGas.wei, '68');
  assert.equal(BigInt(v.afterPositionGasRaw), BigInt(v.differenceRaw) - 68n);
  assert.equal(BigInt(v.valueRaw), BigInt(v.principalRaw) + 7n);
  assert.equal(BigInt(v.grossWithDistributionsRaw), BigInt(v.valueRaw) + 34n);
  assert.equal(BigInt(v.differenceRaw), BigInt(v.grossWithDistributionsRaw) - 168n);
  const desk = buildFundedDesk({ ethereum: position });
  assert.deepEqual(desk.venues.find(row => row.id === 'ethereum').valuation, v);
  assert.equal(desk.total.valueRaw, null);
});

test('incomplete Sepolia flow history preserves current value and suppresses lifetime results', async () => {
  for (const options of [{ historyAvailable: false }, { missingPayout: true }]) {
    const { valuation } = await readSepoliaPosition({ rpc: provider(options) });
    assert.equal(valuation.status, 'current-value');
    assert.ok(BigInt(valuation.valueRaw) > 0n);
    assert.equal(valuation.holdRaw, null);
    assert.equal(valuation.lifetimeFeesRaw, null);
  }
  const shared = await readSepoliaPosition({ rpc: provider({ sharedGas: true }) });
  assert.equal(shared.valuation.status, 'reconciled');
  assert.equal(shared.valuation.afterPositionGasRaw, null);
  assert.match(shared.valuation.positionGas.reason, /unrelated/);
  const mixed = await readSepoliaPosition({ rpc: provider({ extraCall: true }) });
  assert.equal(mixed.valuation.afterPositionGasRaw, null);
  assert.match(mixed.valuation.positionGas.reason, /outside this position/);
  await assert.rejects(readSepoliaPosition({ rpc: provider({ reorg: true }) }), /observation block changed/);
});

test('a mainnet-style report attributes history only during uninterrupted NFT custody', async () => {
  const source = provider();
  const receipt = await source('eth_getTransactionReceipt', [mint]);
  const transfer = receipt.logs.find(log => log.topics[0] === abi.getEvent('Transfer').topicHash);
  const head = await source('eth_getBlockByNumber', ['latest', false]);
  const data = await source('eth_call', [{ to: manager, data: abi.encodeFunctionData('positions', [id]) }, head.number]);
  const decoded = abi.decodeFunctionResult('positions', data);
  const position = { tickLower: decoded[5], tickUpper: decoded[6], liquidity: decoded[7] };
  const [sqrtPrice] = abi.decodeFunctionResult('slot0', await source('eth_call', [{ to: pool, data: abi.encodeFunctionData('slot0') }, head.number]));
  const market = { manager, pool, owner, tokenId: id, mint, fee: 500n, token0: usdc, token1: weth, quoteLabel: 'USDC', requireContinuousCustody: true };
  async function check(withLaterTransfer) {
    const rpc = (method, params) => {
      if (method === 'eth_getLogs' && params[0].topics[0] === abi.getEvent('Transfer').topicHash) {
        return params[0].fromBlock === receipt.blockNumber || withLaterTransfer ? [transfer] : [];
      }
      return source(method, params);
    };
    return valueV3Lifecycle({ rpc, head, receipt, position, sqrtPrice, amount0: 15n, amount1: 10n, market });
  }
  assert.equal((await check(false)).status, 'reconciled');
  const transferred = await check(true);
  assert.match(transferred.reason, /transferred NFT/);
  assert.equal(transferred.holdRaw, null);
});
