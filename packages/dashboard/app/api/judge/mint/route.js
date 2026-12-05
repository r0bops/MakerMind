import { Interface, isAddress } from 'ethers';
import { getMintQuote } from '../../../../../decision/hedera-demo-funding.mjs';
import { call, rpc, protocolValue } from '../../../../../decision/testnet-market-replay.mjs';
import market from '../../../../../decision/fixtures/hedera-depeg-market-run.json' with { type: 'json' };

const pool = new Interface(['function slot0() view returns(uint160,int24,uint16,uint16,uint16,uint8,bool)', 'function tickSpacing() view returns(int24)']);
const vault = new Interface(['function heartbeatDeadline() view returns(uint256)', 'function mintNonce() view returns(uint256)']);

export async function GET(request) {
  const address = new URL(request.url).searchParams.get('vault');
  if (!isAddress(address)) return Response.json({ error: 'Invalid vault address.' }, { status: 400 });
  try {
    const head = await rpc('eth_getBlockByNumber', ['latest', false]);
    const read = (to, abi, name) => call(to, abi, name, [], {}, head.number);
    const [slot, spacing, [deadline], [nonce], fee] = await Promise.all([
      read(market.pool, pool, 'slot0'), read(market.pool, pool, 'tickSpacing'),
      read(address, vault, 'heartbeatDeadline'), read(address, vault, 'mintNonce'), protocolValue('mintFee', 150_000_000n),
    ]);
    const terms = getMintQuote({ poolState: [slot, spacing], timestamp: BigInt(head.timestamp), heartbeatDeadline: deadline });
    return Response.json({ nonce: String(nonce + 1n), terms: terms.map(String), feeWei: String(fee * 10_000_000_000n) },
      { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return Response.json({ error: 'A mint quote is unavailable. Check the vault heartbeat and try again.' }, { status: 503 });
  }
}
