import { Interface } from 'ethers';

const EXIT = '(uint256 serial,uint128 liquidity,uint256 amount0Min,uint256 amount1Min,uint256 deadline)';
export const MINT_TERMS = '(int24 tickLower,int24 tickUpper,uint256 amount0Desired,uint256 amount1Desired,uint256 amount0Min,uint256 amount1Min,uint256 maxHbarFee,uint256 deadline)';
const TERMS = `(${EXIT} exit,${MINT_TERMS} entry)`;
export const RANGE_ABI = [
  `function approveRangeChange(uint256 nonce,${TERMS} terms)`,
  `function executeRangeChange(uint256 nonce,${TERMS} terms) payable`,
  'event RangeChanged(uint256 indexed oldSerial,uint256 indexed newSerial,uint256 indexed nonce,uint128 newLiquidity,uint256 collected0,uint256 collected1,uint256 deposited0,uint256 deposited1)',
];
const abi = new Interface(RANGE_ABI);
export const RANGE_CHANGED_TOPIC = abi.getEvent('RangeChanged').topicHash;

export function decodeRangeReceipt(row, receipt, { contract_id: vault, evm_address: address }) {
  if (row.contract_id !== vault || row.address?.toLowerCase() !== address.toLowerCase() ||
      receipt.contract_id !== vault || receipt.result !== 'SUCCESS' || receipt.hash !== row.transaction_hash ||
      receipt.timestamp !== row.timestamp || !receipt.logs?.some((log) => log.index === row.index &&
        log.address?.toLowerCase() === address.toLowerCase() && log.data === row.data &&
        log.topics?.length === row.topics.length && log.topics.every((topic, i) => topic === row.topics[i]))) return null;
  const call = abi.parseTransaction({ data: receipt.function_parameters });
  const event = abi.parseLog(row);
  if (call?.name !== 'executeRangeChange' || event?.name !== 'RangeChanged') return null;
  const [nonce, terms] = call.args;
  const { oldSerial, newSerial, newLiquidity } = event.args;
  const lower = Number(terms.entry.tickLower);
  const upper = Number(terms.entry.tickUpper);
  if (event.args.nonce !== nonce || oldSerial !== terms.exit.serial || oldSerial === newSerial || newLiquidity <= 0n || lower >= upper) return null;
  return { oldSerial: oldSerial.toString(), newSerial: newSerial.toString(), newLiquidity: newLiquidity.toString(), lower, upper };
}
