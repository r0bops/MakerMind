import { Interface, toBeHex } from 'ethers';
import desk from './fixtures/hedera-depeg-desk-run.json' with { type: 'json' };
import market from './fixtures/hedera-depeg-market-run.json' with { type: 'json' };
import { call, hexAddress, mirror, rpc } from './testnet-market-replay.mjs';
import { formatRaw, positionAmountsAt } from './uniswap-math.mjs';

const vault = hexAddress(desk.vault);
const collection = hexAddress(desk.position.nft);
const manager = hexAddress(desk.position.manager);
const tokens = [hexAddress(market.base), hexAddress(market.quote)];
const poolAbi = new Interface(['function slot0() view returns(uint160,int24,uint16,uint16,uint16,uint8,bool)']);
const nftAbi = new Interface(['function balanceOf(address) view returns(uint256)', 'function ownerOf(uint256) view returns(address)']);
const managerAbi = new Interface([
  'function positions(uint256) view returns(address,address,uint24,int24,int24,uint128,uint256,uint256,uint128,uint128)',
]);
const mintAbi = new Interface([
  'event PositionMinted(uint256 indexed serial,uint256 indexed nonce,uint128 liquidity,uint256 amount0,uint256 amount1)',
]);
const mintTopic = mintAbi.getEvent('PositionMinted').topicHash;
const hashPattern = /^0x[\da-f]{64}$/i;
const base = { vault: desk.vault, pool: market.poolId, pair: 'mmrUSDC / mmrUSD' };

async function listVaultNfts(query) {
  const path = `accounts/${desk.vault}/nfts`;
  const page = await query(`${path}?token.id=${desk.position.nft}&limit=100`);
  if (!Array.isArray(page?.nfts) || page.links?.next) throw new Error('Incomplete demo vault NFT listing.');
  return page.nfts.filter((nft) => nft.account_id === desk.vault && nft.token_id === desk.position.nft && !nft.deleted);
}

async function mintEvidence(query, nft) {
  if (!/^\d+\.\d{9}$/.test(nft.created_timestamp ?? '')) return null;
  const at = BigInt(nft.created_timestamp.split('.')[0]);
  const rows = await query(`contracts/${desk.vault}/results/logs?topic0=${mintTopic}&topic1=${toBeHex(nft.serial_number, 32)}&timestamp=gte:${at - 2n}&timestamp=lt:${at + 3n}&limit=5`);
  const row = rows?.logs?.find((log) => log.address?.toLowerCase() === vault && log.contract_id === desk.vault &&
    log.topics[0] === mintTopic && hashPattern.test(log.transaction_hash));
  if (!row) return null;
  const receipt = await query(`contracts/results/${row.transaction_hash}`);
  if (receipt?.result !== 'SUCCESS' || receipt.contract_id !== desk.vault || receipt.hash !== row.transaction_hash ||
    !receipt.logs?.some((log) => log.address?.toLowerCase() === vault && log.index === row.index &&
      log.data === row.data && Array.isArray(log.topics) && log.topics.join() === row.topics.join())) return null;
  const { serial, liquidity } = mintAbi.parseLog(row).args;
  return serial === BigInt(nft.serial_number) && liquidity > 0n ? row.transaction_hash : null;
}

export async function readDemoPositionsAt(head, { query = mirror, readCall = call, poolSlot = null } = {}) {
  const at = new Date(Number(BigInt(head.timestamp)) * 1_000).toISOString();
  const snapshot = { ...base, asOf: { block: BigInt(head.number).toString(), at } };
  const read = (address, abi, method, args = []) => readCall(address, abi, method, args, {}, head.number);
  const [[count], nfts] = await Promise.all([read(collection, nftAbi, 'balanceOf', [vault]), listVaultNfts(query)]);
  const serials = nfts.map((nft) => BigInt(nft.serial_number));
  if (count !== BigInt(nfts.length) || new Set(serials).size !== serials.length) {
    return { ...snapshot, status: 'indexing', positions: [] };
  }
  const candidates = await Promise.all(nfts.map(async (nft, index) => {
    const serial = serials[index];
    const [[owner], position] = await Promise.all([
      read(collection, nftAbi, 'ownerOf', [serial]), read(manager, managerAbi, 'positions', [serial]),
    ]);
    if (owner.toLowerCase() !== vault) return { mismatch: true };
    const [token0, token1, fee, lower, upper, liquidity] = position;
    if (token0.toLowerCase() !== tokens[0] || token1.toLowerCase() !== tokens[1] || fee !== BigInt(market.fee) || liquidity <= 0n) return null;
    return { nft, serial, lower, upper, liquidity };
  }));
  if (candidates.some((position) => position?.mismatch)) return { ...snapshot, status: 'indexing', positions: [] };
  const active = candidates.filter(Boolean);
  if (!active.length) return { ...snapshot, status: 'empty', positions: [] };
  const [sqrtPrice, tick] = poolSlot ?? await read(market.pool, poolAbi, 'slot0');
  const positions = await Promise.all(active.map(async ({ nft, serial, lower, upper, liquidity }) => {
    const { amount0, amount1 } = positionAmountsAt(liquidity, sqrtPrice, Number(lower), Number(upper));
    const transaction = await mintEvidence(query, nft).catch(() => null);
    return { serial: serial.toString(), liquidity: liquidity.toString(), transaction, inRange: tick >= lower && tick < upper,
      amounts: [formatRaw(amount0, 6), formatRaw(amount1, 6)] };
  }));
  return { ...snapshot, status: 'live', positions };
}

let snapshot;
let expires = 0;
let reading;

export function readDemoPositionCached() {
  if (snapshot && Date.now() < expires) return Promise.resolve(snapshot);
  reading ??= Promise.all([rpc('eth_chainId', []), rpc('eth_getBlockByNumber', ['latest', false])])
    .then(([chain, head]) => {
      if (chain !== '0x128') throw new Error('Expected Hedera testnet.');
      return readDemoPositionsAt(head);
    })
    .then((result) => {
      snapshot = result;
      expires = Date.now() + (result.status === 'indexing' ? 5_000 : 20_000);
      return result;
    })
    .catch(() => snapshot?.status === 'live' ? { ...snapshot, status: 'cached' } : { ...base, status: 'unavailable', positions: [] })
    .finally(() => { reading = null; });
  return reading;
}
