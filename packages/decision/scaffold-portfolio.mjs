// Read the pilot pair at a pinned block on each configured network.
import assert from 'node:assert/strict';
import { Interface, formatUnits, getAddress } from 'ethers';
import { venues, hederaRpc } from './mainnet-setup.mjs';
import { ethereumMainnetRpc } from './ethereum-mainnet.mjs';
import { readAccount, networks } from '../../scaffold/operator-profile.mjs';
import { fundingRecipients } from '../../scaffold/mainnet-funding.mjs';
import { hederaAddress } from './hedera-market.mjs';
import { sdkPositionAmounts } from './uniswap-sdk.mjs';

// The ERC-20 balance returned by the SaucerSwap adapter after unwrapping HTS-WETH.
const hederaErc20Weth = '0xca367694cdac8f152e33683bb36cc9d6a73f1ef2';
const common = [
  'function balanceOf(address) view returns(uint256)',
  'function ownerOf(uint256) view returns(address)',
  'function tokenOfOwnerByIndex(address,uint256) view returns(uint256)',
  'function slot0() view returns(uint160,int24,uint16,uint16,uint16,uint8,bool)',
];
const hedera = new Interface([
  ...common,
  'function positions(uint256) view returns(address,address,uint24,int24,int24,uint128,uint256,uint256,uint128,uint128)',
]);
const ethereum = new Interface([
  ...common,
  'function positions(uint256) view returns(uint96,address,address,address,uint24,int24,int24,uint128,uint256,uint256,uint128,uint128)',
]);
export const networksRpc = { hedera: hederaRpc, ethereum: ethereumMainnetRpc };

export async function portfolioOwner(profile, net) {
  assert(
    profile?.network === 'mainnet' && Object.hasOwn(venues, net),
    'Select a mainnet profile and supported venue.',
  );
  if (net === 'ethereum') {
    assert(profile.mainnet?.ethereumOwner, 'Configure the Ethereum owner in Wallet setup.');
    return getAddress(profile.mainnet.ethereumOwner);
  }
  const owner = getAddress((await readAccount('mainnet', profile.owner, 'owner')).address);
  assert(
    !profile.mainnet?.ownerAlias || owner === getAddress(profile.mainnet.ownerAlias),
    'Owner alias mismatch.',
  );
  return owner;
}

async function hederaSerials(holder) {
  const url = new URL('/api/v1/accounts/' + holder + '/nfts', networks.mainnet);
  url.searchParams.set('token.id', '0.0.4054027');
  url.searchParams.set('limit', '25');
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(10000) });
  assert(response.ok, 'Hedera NFT inventory unavailable.');
  const data = await response.json();
  const account = data.nfts?.length ? await readAccount('mainnet', holder, 'custodian') : null;
  return {
    numericAddress: account && hederaAddress(account.accountId),
    serials: data.nfts.map((n) => {
      assert(
        n.account_id === account.accountId &&
          n.deleted === false &&
          n.token_id === '0.0.4054027' &&
          Number.isSafeInteger(n.serial_number) &&
          n.serial_number > 0,
        'Invalid NFT inventory.',
      );
      return String(n.serial_number);
    }),
    limited: Boolean(data.links?.next),
  };
}

export async function readPortfolio(net, owner, vault = '', rpc = networksRpc[net], serialsFor = hederaSerials) {
  const v = venues[net],
    h = net === 'hedera',
    abi = h ? hedera : ethereum;
  const [chain, block] = await Promise.all([
    rpc('eth_chainId', []),
    rpc('eth_getBlockByNumber', ['latest', false]),
  ]);
  assert(
    BigInt(chain) === BigInt(v.chainId) && /^0x[0-9a-f]{64}$/i.test(block.hash),
    'Unexpected chain or block.',
  );
  async function call(to, name, args) {
    const data = await rpc('eth_call', [{ to, data: abi.encodeFunctionData(name, args) }, block.number]);
    return abi.decodeFunctionResult(name, data);
  }
  const [native, usdc, weth, erc20Weth] = await Promise.all([
    rpc('eth_getBalance', [owner, block.number]),
    ...v.tokens.map((token) => call(token, 'balanceOf', [owner])),
    h ? call(hederaErc20Weth, 'balanceOf', [owner]).then(([raw]) => formatUnits(raw, 18)).catch(() => null) : null,
  ]);
  const balances = {
    native: formatUnits(native, 18),
    USDC: formatUnits(usdc[0], 6),
    ...(h ? { erc20Weth } : {}),
    WETH: formatUnits(weth[0], v.decimals[1]),
  };
  const positions = [];
  let limited = false;
  let positionError = null;
  try {
    for (const holder of [owner, ...(vault ? [vault] : [])]) {
      let serials, numericAddress;
      if (h) {
        const page = await serialsFor(holder);
        serials = page.serials;
        numericAddress = page.numericAddress;
        limited ||= page.limited;
      } else {
        const [count] = await call(v.manager, 'balanceOf', [holder]);
        limited = count > 25n;
        serials = [];
        for (let i = 0; i < Math.min(25, Number(count)); i++)
          serials.push(String((await call(v.manager, 'tokenOfOwnerByIndex', [holder, i]))[0]));
      }
      let spot;
      for (const serial of serials) {
        const p = await call(v.manager, 'positions', [serial]);
        const i = h ? 0 : 2;
        if (
          !v.tokens.every((token, j) => getAddress(token) === getAddress(p[i + j])) ||
          Number(p[i + 2]) !== v.fee
        )
          continue;
        assert(
          [holder, numericAddress]
            .filter(Boolean)
            .map((x) => getAddress(x))
            .includes(getAddress((await call(h ? v.nft : v.manager, 'ownerOf', [serial]))[0])),
          'Position custody changed.',
        );
        spot ??= await call(v.pool, 'slot0', []);
        const lo = Number(p[i + 3]),
          hi = Number(p[i + 4]),
          liquidity = p[i + 5];
        const { amount0, amount1 } = sdkPositionAmounts(liquidity, spot[0], lo, hi);
        positions.push({
          serial,
          holder,
          status: !liquidity
            ? 'Closed'
            : lo <= Number(spot[1]) && Number(spot[1]) < hi
              ? 'In range'
              : 'Out of range',
          usdc: formatUnits(amount0, 6),
          weth: formatUnits(amount1, v.decimals[1]),
        });
      }
    }
  } catch {
    positionError = 'Position discovery incomplete. Refresh to check custody again.';
  }
  assert(
    (await rpc('eth_getBlockByNumber', [block.number, false])).hash === block.hash,
    'Chain head changed during discovery. Refresh.',
  );
  return {
    owner,
    vault,
    balances,
    positions,
    positionError,
    limited,
    block: String(BigInt(block.number)),
    observedAt: new Date(Number(BigInt(block.timestamp)) * 1000).toISOString(),
  };
}

export async function portfolio(profile, net, vault) {
  const owner = await portfolioOwner(profile, net);
  if (vault) {
    assert(net === 'hedera', 'Vault custody is on Hedera.');
    await fundingRecipients(profile, vault);
  }
  return readPortfolio(net, owner, vault);
}
