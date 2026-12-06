import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes } from 'node:crypto';
import { Pool } from 'pg';
import { Interface, toQuantity } from 'ethers';
import { sha256 } from '../trail.mjs';
import { venues } from '../mainnet-setup.mjs';
import { pilotBudget, reservePilotIncrease, recoverPilotReservation } from '../mainnet-ledger.mjs';
import { reconcilePilot, settlePilotReservation } from '../mainnet-settlement.mjs';
import { readExposureBudget, prepareExposureStorage } from '../exposure-budget.mjs';

test('mainnet pilot keeps both positions and one reservation until both exact receipts are final', async (t) => {
  const url = process.env.MAKERMIND_TEST_DATABASE_URL;
  assert(url, 'Set MAKERMIND_TEST_DATABASE_URL to a disposable ledger');
  const db = new Pool({ connectionString: url });
  t.after(() => db.end());
  await prepareExposureStorage(db);
  const addr = () => '0x' + randomBytes(20).toString('hex');
  const hash = () => '0x' + randomBytes(32).toString('hex');
  const owner = addr(),
    vault = addr(),
    executor = addr(),
    mintOwner = addr(),
    digest = hash();
  const tx = (chainId, from, to, data) => ({ chainId, from, to, data, value: '0x0', gas: '0x100', gasPrice: '0x2' });
  const approve = tx(295, owner, vault, '0x0100'),
    execute = tx(295, executor, vault, '0x0200'),
    mint = tx(1, mintOwner, venues.ethereum.manager, '0x0300');
  const validUntil = Math.floor(Date.now() / 1000) + 100;
  const report = {
    rebalance: {
      status: 'unsigned-proposal',
      approvalHash: sha256(approve),
      executionHash: sha256(execute),
      increaseHash: sha256(mint),
      deadline: validUntil,
    },
    validUntil,
    quant: { usdMicros: { versusHold: '1' } },
    review: {
      outcome: 'OWNER_REVIEW',
      analyst: { model: 'jev-1.14', choice: 'SHIFT', executeProbability: 0.9 },
      risk: {
        model: 'gemini-decision-1',
        verdict: 'APPROVE',
        evidenceMatch: 0.9,
        executionSafe: 0.9,
        policyBreach: 0.1,
      },
      verdict: { status: 'APPROVE' },
    },
    markets: {
      hedera: { ...venues.hedera, head: { number: '0x4' } },
      ethereum: { ...venues.ethereum, head: { number: '0x4' } },
    },
    references: { ethTrade: { priceBaseUnits: '140000000000' }, usdcTrade: { priceBaseUnits: '100000000' } },
    hederaVault: {
      owner,
      vault,
      reduction: {
        serial: '1',
        nonce: '1',
        units: '1000',
        digest,
        approve,
        execute,
        minimum: ['1000000', '50000'],
        existingPrincipal: ['8000000', '200000'],
      },
    },
    ethereumMint: {
      tokenId: '4',
      mint,
      existingPrincipal: ['10000000', '1000000000000000'],
      inventory: [{ required: '1000000' }, { required: '500000000000000' }],
      minimum: ['900000', '400000000000000'],
    },
  };
  report.evidenceHash = sha256(report);
  const hashes = { approve: hash(), reduce: hash(), increase: hash() };
  const abi = new Interface([
    'event ReductionApproved(uint256 indexed serial,uint256 indexed nonce,bytes32 termsHash)',
    'event PositionReduced(uint256 indexed serial,uint256 indexed nonce,uint128 removedLiquidity,(uint128,uint256,uint256,uint256,uint256) result)',
    'event IncreaseLiquidity(uint256 indexed tokenId,uint128 liquidity,uint256 amount0,uint256 amount1)',
  ]);
  let finalized = 10,
    alter = false;
  let gasPrice = '0x2';
  function reader(chainId) {
    let selected;
    const build = (id, height, expected, event, args) => {
      const blockHash = '0x' + String(height).repeat(64);
      const data = {
        ...abi.encodeEventLog(abi.getEvent(event), args),
        address: expected.to,
        transactionHash: id,
        blockHash,
      };
      return {
        tx: {
          ...expected,
          chainId: toQuantity(chainId),
          hash: id,
          input: expected.data,
          blockNumber: toQuantity(height),
          blockHash,
          transactionIndex: '0x0',
        },
        row: {
          from: expected.from,
          to: expected.to,
          transactionHash: id,
          blockNumber: toQuantity(height),
          blockHash,
          transactionIndex: '0x0',
          status: '0x1',
          effectiveGasPrice: '0x2',
          gasUsed: '0x10',
          logs: [data],
        },
      };
    };
    const receipts = new Map(
      chainId === 295
        ? [
            [hashes.approve, build(hashes.approve, 5, approve, 'ReductionApproved', [1, 1, digest])],
            [
              hashes.reduce,
              build(hashes.reduce, 6, execute, 'PositionReduced', [1, 1, 1000, [500, 1000000, 50000, 1000001, 50001]]),
            ],
          ]
        : [
            [
              hashes.increase,
              build(hashes.increase, 7, mint, 'IncreaseLiquidity', [4, 3000, 980000, '450000000000000']),
            ],
          ]
    );
    return async (method, [arg]) => {
      if (method === 'eth_chainId') return toQuantity(chainId);
      if (method === 'eth_getBlockByNumber')
        return arg === 'finalized'
          ? { number: toQuantity(finalized) }
          : { number: arg, hash: '0x' + String(Number(BigInt(arg))).repeat(64), timestamp: arg };
      selected = receipts.get(arg);
      if (method === 'eth_getTransactionReceipt') return { ...selected.row, effectiveGasPrice: gasPrice };
      assert.equal(method, 'eth_getTransactionByHash');
      return alter && chainId === 1 ? { ...selected.tx, input: '0xffff' } : selected.tx;
    };
  }
  const readers = { ethereum: reader(1), hedera: reader(295) };
  await assert.rejects(reservePilotIncrease(db, { ...report, review: { outcome: 'HOLD' } }), /review required/);
  await Promise.all([reservePilotIncrease(db, report), reservePilotIncrease(db, report)]);
  const budget = pilotBudget(report),
    held = await readExposureBudget(db, budget.owner);
  assert.deepEqual(await recoverPilotReservation(db, budget.owner, budget.id), report);
  assert.equal(
    held.used,
    String(BigInt(budget.amount) + budget.positions.reduce((sum, p) => sum + BigInt(p.amount), 0n))
  );
  finalized = 6;
  await assert.rejects(settlePilotReservation(db, report, hashes, readers), /finality/);
  alter = true;
  finalized = 10;
  await assert.rejects(reconcilePilot(report, hashes, readers), /differs/);
  assert.deepEqual(await readExposureBudget(db, budget.owner), held);
  alter = false;
  gasPrice = '0x3';
  await assert.rejects(settlePilotReservation(db, report, hashes, readers), /gas exceeds/);
  assert.deepEqual(await readExposureBudget(db, budget.owner), held);
  gasPrice = '0x2';
  const proof = await settlePilotReservation(db, report, hashes, readers);
  assert.equal(proof.state, 'settled');
  const after = await readExposureBudget(db, budget.owner);
  assert.equal(after.used, String(BigInt(held.used) - BigInt(budget.amount) + BigInt(proof.addedUsdMicros)));
  await settlePilotReservation(db, report, hashes, readers);
  assert.deepEqual(await readExposureBudget(db, budget.owner), after);
  await assert.rejects(reservePilotIncrease(db, report), /reconciled/);
});
