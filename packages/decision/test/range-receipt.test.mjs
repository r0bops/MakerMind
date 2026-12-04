import assert from 'node:assert/strict';
import test from 'node:test';
import { Interface } from 'ethers';
import { decodeRangeReceipt, RANGE_ABI } from '../range-receipt.mjs';

const iface = new Interface(RANGE_ABI);
const address = '0x' + 'f'.repeat(40);
const hash = '0x' + 'a'.repeat(64);
const vault = { contract_id: '0.0.11722277', evm_address: address };
const timestamp = '1796352293.568091527';
const row = { contract_id: vault.contract_id, address, timestamp, transaction_hash: hash, index: 15,
  ...iface.encodeEventLog('RangeChanged', [497, 498, 4, 160000000, 20, 20, 19, 19]) };
const terms = [[497, 160015310, 17, 17, 1796352400], [-1020, 1020, 20, 20, 17, 17, 10000, 1796352400]];
const receipt = { contract_id: vault.contract_id, hash, timestamp, result: 'SUCCESS', logs: [row],
  function_parameters: iface.encodeFunctionData('executeRangeChange', [4, terms]) };

test('a range change comes from matched vault calldata, log and successful receipt', () => {
  assert.deepEqual(decodeRangeReceipt(row, receipt, vault),
    { oldSerial: '497', newSerial: '498', newLiquidity: '160000000', lower: -1020, upper: 1020 });
  assert.equal(decodeRangeReceipt(row, { ...receipt, result: 'CONTRACT_REVERT_EXECUTED' }, vault), null);
  assert.equal(decodeRangeReceipt({ ...row, index: 14 }, receipt, vault), null);
  assert.equal(decodeRangeReceipt(row,
    { ...receipt, function_parameters: iface.encodeFunctionData('executeRangeChange', [5, terms]) }, vault), null);
});
