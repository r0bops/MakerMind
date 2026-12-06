import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { Interface, getAddress, isHexString } from 'ethers';
import { ethereumMainnetRpc } from './ethereum-mainnet.mjs';
import { hederaRpc, venues } from './mainnet-setup.mjs';
import { sha256 } from './trail.mjs';
import { pilotBudget, withMainnetLedger, recoverPilotReservation } from './mainnet-ledger.mjs';
import { transaction } from './postgres.mjs';
import { valueUsdMicros } from './mainnet-rehearsal-policy.mjs';

const events = new Interface([
  'event ReductionApproved(uint256 indexed serial,uint256 indexed nonce,bytes32 termsHash)',
  'event PositionReduced(uint256 indexed serial,uint256 indexed nonce,uint128 removedLiquidity,(uint128 remaining,uint256 decreased0,uint256 decreased1,uint256 collected0,uint256 collected1) result)',
  'event IncreaseLiquidity(uint256 indexed tokenId,uint128 liquidity,uint256 amount0,uint256 amount1)',
]);
async function finalized(rpc, hash, expected, event) {
  assert(isHexString(hash, 32), 'Supply a transaction hash');
  const [chain, receipt, tx, final] = await Promise.all([
    rpc('eth_chainId', []),
    rpc('eth_getTransactionReceipt', [hash]),
    rpc('eth_getTransactionByHash', [hash]),
    rpc('eth_getBlockByNumber', ['finalized', false]),
  ]);
  assert(
    BigInt(chain) === BigInt(expected.chainId) && tx?.chainId && BigInt(tx.chainId) === BigInt(expected.chainId),
    'Wrong receipt network'
  );
  assert(
    receipt?.status === '0x1' &&
      receipt.transactionHash === hash &&
      tx.hash === hash &&
      isHexString(receipt.blockHash, 32) &&
      tx.blockHash === receipt.blockHash &&
      tx.blockNumber === receipt.blockNumber &&
      tx.transactionIndex === receipt.transactionIndex,
    'Missing matching successful transaction'
  );
  assert(BigInt(final.number) >= BigInt(receipt.blockNumber), 'Transaction is awaiting finality');
  const block = await rpc('eth_getBlockByNumber', [receipt.blockNumber, false]);
  assert(
    block.hash === receipt.blockHash && block.number === receipt.blockNumber,
    'Receipt is outside the canonical chain'
  );
  assert(
    [tx, receipt].every(
      (r) => getAddress(r.from) === getAddress(expected.from) && getAddress(r.to) === getAddress(expected.to)
    ) &&
      tx.input === expected.data &&
      BigInt(tx.value) === BigInt(expected.value),
    'Transaction differs from the rehearsal'
  );
  if (expected.gas || expected.gasPrice) {
    assert(
      expected.gas &&
        expected.gasPrice &&
        BigInt(tx.gas) <= BigInt(expected.gas) &&
        BigInt(receipt.effectiveGasPrice) <= BigInt(expected.gasPrice),
      'Actual gas exceeds the reviewed envelope'
    );
  }
  const logs = receipt.logs.filter(
    (l) => getAddress(l.address) === getAddress(expected.to) && l.topics[0] === events.getEvent(event).topicHash
  );
  assert(
    logs.length === 1 && !logs[0].removed && logs[0].transactionHash === hash && logs[0].blockHash === block.hash,
    'Missing or ambiguous settlement event'
  );
  const fee = BigInt(receipt.gasUsed) * BigInt(receipt.effectiveGasPrice);
  return {
    args: events.parseLog(logs[0]).args,
    hash,
    blockHash: block.hash,
    blockNumber: block.number,
    index: receipt.transactionIndex,
    timestamp: Number(BigInt(block.timestamp)),
    feeWeiLike: String(fee),
  };
}
export async function reconcilePilot(report, hashes, { hedera = hederaRpc, ethereum = ethereumMainnetRpc } = {}) {
  const b = pilotBudget(report),
    h = report.hederaVault.reduction,
    e = report.ethereumMint,
    move = report.rebalance;
  assert(
    h.approve.chainId === 295 &&
      h.execute.chainId === 295 &&
      e.mint.chainId === 1 &&
      getAddress(e.mint.to) === getAddress(venues.ethereum.manager) &&
      move.approvalHash === sha256(h.approve) &&
      move.executionHash === sha256(h.execute) &&
      move.increaseHash === sha256(e.mint),
    'Invalid transaction binding'
  );
  const [approval, reduction, increase] = await Promise.all([
    finalized(hedera, hashes.approve, h.approve, 'ReductionApproved'),
    finalized(hedera, hashes.reduce, h.execute, 'PositionReduced'),
    finalized(ethereum, hashes.increase, e.mint, 'IncreaseLiquidity'),
  ]);
  assert(
    BigInt(reduction.blockNumber) >= BigInt(report.markets.hedera.head.number) &&
      BigInt(increase.blockNumber) >= BigInt(report.markets.ethereum.head.number),
    'Receipt predates the observed position'
  );
  assert(
    BigInt(approval.blockNumber) < BigInt(reduction.blockNumber) ||
      (approval.blockNumber === reduction.blockNumber && BigInt(approval.index) < BigInt(reduction.index)),
    'Approval must precede the reduction'
  );
  assert(
    increase.timestamp >= reduction.timestamp &&
      reduction.timestamp <= move.deadline &&
      increase.timestamp <= move.deadline,
    'Wrong settlement order or deadline'
  );
  assert(
    approval.args.serial === BigInt(h.serial) &&
      approval.args.nonce === BigInt(h.nonce) &&
      approval.args.termsHash === h.digest &&
      reduction.args.serial === BigInt(h.serial) &&
      reduction.args.nonce === BigInt(h.nonce) &&
      reduction.args.removedLiquidity === BigInt(h.units),
    'Hedera settlement differs'
  );
  const r = reduction.args.result;
  assert(
    [r.decreased0, r.decreased1].every((n, i) => n >= BigInt(h.minimum[i])) &&
      r.collected0 >= r.decreased0 &&
      r.collected1 >= r.decreased1,
    'Hedera proceeds below minimum'
  );
  const added = [increase.args.amount0, increase.args.amount1];
  assert(
    increase.args.tokenId === BigInt(e.tokenId) &&
      increase.args.liquidity > 0n &&
      added.every((n, i) => n >= BigInt(e.minimum[i]) && n <= BigInt(e.inventory[i].required)),
    'Ethereum settlement differs'
  );
  const { ethTrade, usdcTrade } = report.references;
  return {
    state: 'settled',
    evidenceHash: b.termsHash,
    hashes,
    sourceBlock: reduction.blockHash,
    destinationBlock: increase.blockHash,
    added: added.map(String),
    addedUsdMicros: String(valueUsdMicros(added, report.markets.ethereum, ethTrade, usdcTrade)),
    principalRemoved: [String(r.decreased0), String(r.decreased1)],
    destinationHeight: String(BigInt(increase.blockNumber)),
    fees: {
      hederaWeibars: String(BigInt(approval.feeWeiLike) + BigInt(reduction.feeWeiLike)),
      ethereumWei: increase.feeWeiLike,
    },
  };
}

export async function settlePilotReservation(pool, report, hashes, readers) {
  const proof = await reconcilePilot(report, hashes, readers),
    b = pilotBudget(report);
  const receiptRef = sha256(proof);
  await transaction(pool, async (db) => {
    await db.query('SELECT owner_id FROM exposure_mandate WHERE owner_id=$1 FOR UPDATE', [b.owner]);
    const {
      rows: [entry],
    } = await db.query('SELECT * FROM exposure_entry WHERE owner_id=$1 AND action_id=$2', [b.owner, b.id]);
    assert(entry && entry.terms_hash === b.termsHash, 'No reservation for the exact mainnet proposal');
    if (entry.state === 'closed') {
      assert.equal(entry.terminal_ref, receiptRef, 'Reservation already closed with different receipts');
      return;
    }
    assert(entry.state === 'reserved', 'Unexpected reservation state');
    const dest = b.positions[1];
    const credited = await db.query(
      "UPDATE exposure_entry SET amount=amount+$3 WHERE owner_id=$1 AND action_id=$2 AND state='live' AND valuation_id=$4",
      [b.owner, dest.id, proof.addedUsdMicros, b.valuation]
    );
    assert.equal(credited.rowCount, 1, 'Destination exposure changed');
    // Retain the old source valuation until the next pinned snapshot revalues both NFTs.
    await db.query(
      "UPDATE exposure_entry SET state='closed',amount=0,transaction_id=$3,terminal_ref=$4,terminal_sequence=$5 WHERE owner_id=$1 AND action_id=$2",
      [b.owner, b.id, hashes.increase, receiptRef, proof.destinationHeight]
    );
  });
  return proof;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [file, approve, reduce, increase, option, ...extra] = process.argv.slice(2);
    if (file === 'recover' && approve && reduce && !increase) {
      console.log(
        JSON.stringify(await withMainnetLedger((pool) => recoverPilotReservation(pool, approve, reduce)), null, 2)
      );
    } else {
      assert(
        file && !extra.length && (!option || option === '--ledger'),
        'Use mainnet:reconcile -- <report.json> <approval-hash> <reduction-hash> <increase-hash> [--ledger]'
      );
      const report = JSON.parse(readFileSync(file)),
        hashes = { approve, reduce, increase };
      const result = option
        ? await withMainnetLedger((pool) => settlePilotReservation(pool, report, hashes))
        : await reconcilePilot(report, hashes);
      console.log(JSON.stringify(result, null, 2));
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
