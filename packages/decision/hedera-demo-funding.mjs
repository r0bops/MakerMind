import { AbiCoder, Interface, keccak256, toBeHex, toQuantity } from 'ethers';
import desk from './fixtures/hedera-depeg-desk-run.json' with { type: 'json' };
import market from './fixtures/hedera-depeg-market-run.json' with { type: 'json' };
import { MINT_TERMS } from './range-receipt.mjs';
import { call, hexAddress, mirror, protocolValue, rpc } from './testnet-market-replay.mjs';
import { formatRaw, positionAmountsAt } from './uniswap-math.mjs';
import { readDemoPositionsAt } from './hedera-demo-position.mjs';

export const DEMO_HEDERA_VAULT = desk.vault;
export const DEMO_HEDERA_EXECUTOR = desk.executor;
const owner = '0x8eed9b6fbe43e34a683fb467ffbb7e6f82dbc4cb';
const executorAddress = '0x101fd4c684bc79cd8d132643db00ccb9aadd1ef2';
const vault = hexAddress(desk.vault);
const pool = market.pool;
const tokens = [market.base, market.quote].map(hexAddress);
const caps = [5_000_000n, 5_000_000n];
const maxFeeTinybars = 150_000_000n;
const hbarScale = 10_000_000_000n;
const zeroDigest = '0x' + '0'.repeat(64);
const requireState = (condition, message) => { if (!condition) throw new Error(message); };
const validateHash = /^0x[0-9a-f]{64}$/i;
const abi = new Interface([
  'function owner() view returns(address)', 'function executor() view returns(address)',
  'function token0() view returns(address)', 'function token1() view returns(address)',
  'function mintNonce() view returns(uint256)', 'function approvedMint() view returns(bytes32)',
  'function heartbeatDeadline() view returns(uint256)', 'function withdrawOnly() view returns(bool)',
  'function startHeartbeat(uint256)',
  `function approveMint(uint256 nonce,${MINT_TERMS} terms)`,
  `function executeMint(uint256 nonce,${MINT_TERMS} terms) payable`,
  'event MintApproved(uint256 indexed nonce, bytes32 indexed termsHash)',
]);
const mintApprovalTopic = abi.getEvent('MintApproved').topicHash;
const poolAbi = new Interface([
  'function slot0() view returns(uint160,int24,uint16,uint16,uint16,uint8,bool)',
  'function tickSpacing() view returns(int24)',
]);
const erc20 = new Interface([
  'function balanceOf(address) view returns(uint256)', 'function allowance(address,address) view returns(uint256)',
  'function approve(address spender,uint256 amount) returns(bool)',
]);
async function fundingContext() {
  const [head, chain] = await Promise.all([rpc('eth_getBlockByNumber', ['latest', false]), rpc('eth_chainId', [])]);
  requireState(chain === '0x128' && head?.number && head.timestamp, 'Hedera testnet state is unavailable.');
  const read = (address, contract, name, args = []) => call(address, contract, name, args, {}, head.number);
  const [vaultState, poolState, allowances, balances] = await Promise.all([
    Promise.all(['owner', 'executor', 'token0', 'token1', 'mintNonce', 'approvedMint', 'heartbeatDeadline', 'withdrawOnly']
      .map(async (key) => [key, (await read(vault, abi, key))[0]])).then(Object.fromEntries),
    Promise.all([read(pool, poolAbi, 'slot0'), read(pool, poolAbi, 'tickSpacing')]),
    Promise.all(tokens.map(async (token) => (await read(token, erc20, 'allowance', [owner, vault]))[0])),
    Promise.all(tokens.map(async (token) => (await read(token, erc20, 'balanceOf', [owner]))[0])),
  ]);
  requireState(vaultState.owner.toLowerCase() === owner && vaultState.executor.toLowerCase() === executorAddress
    && vaultState.token0.toLowerCase() === tokens[0] && vaultState.token1.toLowerCase() === tokens[1],
  'The selected vault no longer matches the demo owner, executor, or pool assets.');
  const { status: positionStatus, positions } = await readDemoPositionsAt(head, { poolSlot: poolState[0] });
  return { block: String(BigInt(head.number)), timestamp: BigInt(head.timestamp), ...vaultState, poolState, allowances, balances, positionStatus, positions };
}

export function getMintQuote({ poolState, timestamp, heartbeatDeadline }) {
  const [[sqrtPrice, tick], [spacingValue]] = poolState;
  const spacing = Number(spacingValue);
  requireState(spacing > 0, 'Invalid demo pool tick spacing.');
  const center = Math.floor(Number(tick) / spacing) * spacing;
  const lower = center - 7 * spacing;
  const upper = center + 7 * spacing;
  const reference = 10n ** 22n;
  const { amount0, amount1 } = positionAmountsAt(reference, sqrtPrice, lower, upper);
  requireState(amount0 > 0n && amount1 > 0n, 'The testnet pool price is outside the proposed range.');
  const budget0 = caps[0] * reference / amount0;
  const budget1 = caps[1] * reference / amount1;
  const quote = positionAmountsAt(budget0 < budget1 ? budget0 : budget1, sqrtPrice, lower, upper);
  const minimums = [quote.amount0, quote.amount1].map((value) => value * 98n / 100n);
  requireState(minimums.every((amount) => amount > 0n), 'The proposed mint is too small to quote.');
  const deadline = heartbeatDeadline - 15n;
  requireState(deadline > timestamp + 45n, 'The vault heartbeat is about to expire.');
  return [lower, upper, ...caps, ...minimums, maxFeeTinybars * hbarScale, deadline];
}

function verifyMintApproval(state, receipt, hash) {
  requireState(!state.withdrawOnly && receipt?.result === 'SUCCESS' && receipt.hash?.toLowerCase() === hash.toLowerCase()
    && receipt.contract_id === desk.vault && [owner, hexAddress(desk.owner)].includes(receipt.from?.toLowerCase()),
  'The mint approval is not active or does not match the demo owner.');
  const approval = abi.parseTransaction({ data: receipt.function_parameters });
  requireState(approval?.name === 'approveMint', 'This transaction did not approve a mint.');
  const [nonce, terms] = approval.args;
  const digest = keccak256(AbiCoder.defaultAbiCoder().encode(['uint256', 'address', 'uint256', MINT_TERMS], [296, vault, nonce, terms]));
  requireState(nonce === state.mintNonce && digest === state.approvedMint
    && terms.amount0Desired === caps[0] && terms.amount1Desired === caps[1] && terms.maxHbarFee === maxFeeTinybars * hbarScale,
  'The vault approval does not match the demo mint caps.');
  requireState(receipt.logs?.some((log) => log.address?.toLowerCase() === vault && log.topics?.[0] === mintApprovalTopic
    && log.topics[1] === toBeHex(nonce, 32) && log.topics[2] === digest), 'The mint approval event is missing from the receipt.');
  return { nonce, terms };
}

export async function readDemoMintApproval(state, query = mirror) {
  if (state.withdrawOnly || state.approvedMint === zeroDigest) return null;
  const nonceTopic = toBeHex(state.mintNonce, 32);
  const path = `contracts/${desk.vault}/results/logs?topic0=${mintApprovalTopic}&topic1=${nonceTopic}&topic2=${state.approvedMint}`
    + `&timestamp=gte:${state.timestamp - 86_400n}&timestamp=lte:${state.timestamp + 1n}&limit=5`;
  const page = await query(path);
  const match = page?.logs?.find((log) => log.address?.toLowerCase() === vault && log.contract_id === desk.vault
    && log.topics?.[0] === mintApprovalTopic && log.topics[1] === nonceTopic && log.topics[2] === state.approvedMint
    && validateHash.test(log.transaction_hash));
  if (!match) return { status: 'approval-indexing' };
  const receipt = await query(`contracts/results/${match.transaction_hash}`);
  if (!receipt) return { status: 'approval-indexing' };
  const { nonce, terms } = verifyMintApproval(state, receipt, match.transaction_hash);
  return {
    status: terms.deadline > state.timestamp ? 'owner-approved' : 'approval-expired',
    hash: receipt.hash, nonce, terms,
  };
}

export async function prepareDemoFunding() {
  const state = await fundingContext();
  const base = { owner, vault: desk.vault, executor: desk.executor, executorAddress, caps: caps.map((cap) => formatRaw(cap, 6)) };
  if (state.positionStatus === 'indexing') return { ...base, status: 'indexing' };
  if (state.positions.length) return { ...base, status: 'funded', funded: state.positions.at(0),
    asOf: { block: state.block }, withdrawOnly: state.withdrawOnly || state.heartbeatDeadline <= state.timestamp,
    walletBalances: state.balances.map(balance => formatRaw(balance, 6)) };
  const approval = await readDemoMintApproval(state);
  if (approval?.status === 'approval-indexing') return { ...base, status: 'approval-indexing' };
  if (state.balances.some((balance, index) => balance < caps[index])) {
    return { ...base, status: 'needs-tokens', balances: state.balances.map((balance) => formatRaw(balance, 6)) };
  }
  const action = (kind, label, to, data, gas, detail) => ({ ...base, status: 'ready',
    action: { kind, label, to, data, gas: toQuantity(gas), detail } });
  if (state.withdrawOnly) {
    return action('heartbeat', 'Re-arm vault for ten minutes', vault, abi.encodeFunctionData('startHeartbeat', [600]), 2_200_000,
      'Re-enables the existing restricted executor for owner-approved actions.');
  }
  const allowanceIndex = state.allowances.findIndex((value, index) => value !== caps[index]);
  if (allowanceIndex !== -1) {
    const token = ['mmrUSDC', 'mmrUSD'][allowanceIndex];
    const cap = caps[allowanceIndex];
    return action('allowance', `Approve ${formatRaw(cap, 6)} ${token}`, tokens[allowanceIndex],
      erc20.encodeFunctionData('approve', [vault, cap]), 1_200_000,
      'Sets the token allowance for this vault to the exact mint cap.');
  }
  if (approval?.status === 'owner-approved') {
    const fee = await protocolValue('mintFee', maxFeeTinybars);
    return { ...base, status: 'owner-approved',
      approval: { hash: approval.hash, expiresAt: new Date(Number(approval.terms.deadline) * 1000).toISOString() },
      action: { kind: 'execute-mint', label: 'Submit approved mint', to: vault, gas: toQuantity(4_000_000),
        data: abi.encodeFunctionData('executeMint', [approval.nonce, approval.terms]), value: toQuantity(fee * hbarScale),
        detail: `Payable quote ${formatRaw(fee, 8)} HBAR plus network gas. The new position stays in the owner vault.` },
    };
  }
  const terms = getMintQuote(state);
  return action('mint-approval', 'Approve one liquidity mint', vault,
    abi.encodeFunctionData('approveMint', [state.mintNonce + 1n, terms]), 600_000,
    `NFT stays in the owner vault. Ticks ${terms[0]} to ${terms[1]}; minimum ${formatRaw(terms[4], 6)} mmrUSDC and ${formatRaw(terms[5], 6)} mmrUSD.`);
}

export async function prepareExecutorMint(approvalHash) {
  requireState(validateHash.test(approvalHash), 'Pass the owner’s Hedera mint approval transaction hash.');
  const [state, receipt, fee] = await Promise.all([
    fundingContext(), mirror(`contracts/results/${approvalHash}`), protocolValue('mintFee', maxFeeTinybars),
  ]);
  requireState(state.positionStatus === 'empty', 'Wait for custody to confirm that the demo vault has no active position.');
  const { nonce, terms } = verifyMintApproval(state, receipt, approvalHash);
  requireState(terms.deadline > state.timestamp, 'The demo mint approval has expired.');
  requireState(state.allowances.every((allowance, index) => allowance === caps[index]), 'The exact token approvals are missing.');
  requireState(state.balances.every((balance, index) => balance >= caps[index]), 'The owner balances no longer cover this mint.');
  return { data: abi.encodeFunctionData('executeMint', [nonce, terms]), fee };
}
