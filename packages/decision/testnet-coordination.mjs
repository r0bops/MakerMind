import { historicalProvisionReceipt } from './testnet-provision-receipt.mjs';
import { provisionDeskProfiles } from './testnet-identity.mjs';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { AccountCreateTransaction, Client, Hbar, KeyList, PrivateKey, TopicCreateTransaction,
  TopicMessageSubmitTransaction, TransactionReceiptQuery } from '@hiero-ledger/sdk';
import { actionReference, checkCoordinatedAction, readCoordination, verifyConnection } from './coordination.mjs';
import { scoringManifest } from './scoring-fingerprint.mjs';
import { canonical } from './trail.mjs';
import { withWorkerActivity } from './worker-activity.mjs';

const FEE = new Hbar(2);
const TTL = 3600;

function localRecord(path, build) {
  try { return { value: JSON.parse(readFileSync(path, 'utf8')), fresh: false }; }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const value = build();
  writeFileSync(path, canonical(value) + '\n', { flag: 'wx', mode: 0o600, flush: true });
  return { value, fresh: true };
}

async function send(client, prefix, name, tx) {
  const { value: txId, fresh } = localRecord(`${prefix}.${name}.json`, () => {
    tx.setMaxTransactionFee(FEE).freezeWith(client);
    return tx.transactionId.toString();
  });
  if (fresh) await tx.execute(client);
  else {
    const receipt = await historicalProvisionReceipt(txId, client.operatorAccountId.toString(), tx);
    if (receipt) return receipt;
  }
  return new TransactionReceiptQuery().setTransactionId(txId).execute(client);
}

async function actor(prefix, name, payer) {
  const { value: secret } = localRecord(`${prefix}.${name}-secret.json`, () => PrivateKey.generateECDSA().toStringRaw());
  const key = PrivateKey.fromStringECDSA(secret);
  const { accountId } = await send(payer, prefix, `${name}-account`, new AccountCreateTransaction()
    .setKeyWithoutAlias(key.publicKey).setInitialBalance(new Hbar(5)));
  const id = accountId.toString();
  return { id, key, client: Client.forTestnet().setOperator(id, key).setMaxAttempts(3).setRequestTimeout(30_000) };
}

async function create(prefix, name, client, memo, submitKey) {
  const tx = new TopicCreateTransaction().setTopicMemo(memo);
  if (submitKey) tx.setSubmitKey(submitKey);
  return (await send(client, prefix, name, tx)).topicId.toString();
}

async function submit(prefix, name, actor, topic, fields, memo) {
  const message = canonical({ p: 'hcs-10', ...fields });
  if (Buffer.byteLength(message) > 1024) throw new Error('HCS-10 message exceeds one topic message');
  return Number((await send(actor.client, prefix, name, new TopicMessageSubmitTransaction().setTopicId(topic)
    .setTransactionMemo(memo).setMaxChunks(1).setMessage(message))).topicSequenceNumber.toString());
}

async function main(prefix, args) {
  if (!prefix) throw new Error('Use testnet-coordination.mjs <local-journal-prefix>');
  let desk;
  const withProfiles = args[0] === '--desk' && args.length === 4 && args[3] === '--with-profiles';
  if (withProfiles) args = args.slice(0, 3);
  async function finish(manifest) {
    if (manifest.network !== desk.network || manifest.owner !== desk.owner || manifest.vault !== desk.vault) {
      throw new Error('Connection manifest belongs to a different desk');
    }
    if (withProfiles) {
      const report = await provisionDeskProfiles(prefix, manifest);
      const saved = localRecord(prefix + '.profiles.json', () => report).value;
      if (canonical(saved) !== canonical(report)) throw new Error('Saved role identities differ from the verified profiles');
      console.log(canonical(report));
    } else {
      console.log(canonical(manifest));
    }
  }
  if (args.length) {
    const [mode, owner, vault] = args;
    if (args.length !== 3 || mode !== '--desk' || ![owner, vault].every(value => /^0\.0\.[1-9]\d*$/.test(value)) || owner === vault) {
      throw new Error('Use <new-journal-prefix> --desk <owner-account-id> <vault-contract-id>');
    }
    if (!existsSync(prefix + '.desk.json') && ['analyst-secret', 'risk-secret', 'veto-plan', 'connection', 'desk-connection', 'profiles'].some(name => existsSync(prefix + '.' + name + '.json'))) {
      throw new Error('Use a fresh journal prefix for a dedicated desk');
    }
    desk = { network: 'hedera:testnet', owner, vault };
    const scope = localRecord(prefix + '.desk.json', () => desk).value;
    if (canonical(desk) !== canonical(scope)) throw new Error('This journal already belongs to a different desk');
  }
  if (desk) {
    // The older .connection.json usually holds the HCS creation transaction
    // ID. Only an object is a previously exported public connection.
    const manifestFile = [prefix + '.desk-connection.json', prefix + '.connection.json'].find(existsSync);
    if (manifestFile) {
      const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
      if (typeof manifest !== 'string' || manifestFile.endsWith('.desk-connection.json')) {
        if (process.env.HEDERA_NETWORK !== 'testnet') throw new Error('Select HEDERA_NETWORK=testnet to resume a desk');
        if (!withProfiles) await verifyConnection(manifest.coordination);
        return finish(manifest);
      }
    }
  }
  if (!desk && existsSync(prefix + '.desk.json')) throw new Error('Resume the dedicated journal with its original --desk owner and vault');
  const id = process.env.HEDERA_TESTNET_OPERATOR_ID;
  if (process.env.HEDERA_NETWORK !== 'testnet' || !/^0\.0\.\d+$/.test(id)) throw new Error('Funded Hedera testnet operator required');
  const account = await fetch(`https://testnet.mirrornode.hedera.com/api/v1/accounts/${id}`, { signal: AbortSignal.timeout(12_000) });
  if (!account.ok) throw new Error('Could not verify testnet funding account');
  const info = await account.json();
  const supplied = process.env.HEDERA_TESTNET_OPERATOR_KEY?.replace(/^0x/, '') ?? '';
  const key = info.key._type === 'ECDSA_SECP256K1' ? PrivateKey.fromStringECDSA(supplied) : PrivateKey.fromStringED25519(supplied);
  if (key.publicKey.toStringRaw() !== info.key.key) throw new Error('Funding key does not identify the testnet operator');
  const payer = Client.forTestnet().setOperator(id, key).setMaxAttempts(3).setRequestTimeout(30_000);
  let analyst;
  let risk;
  try {
    analyst = await actor(prefix, 'analyst', payer);
    risk = await actor(prefix, 'risk', payer);
    const analystInbound = await create(prefix, 'analyst-inbound', analyst.client, `hcs-10:0:${TTL}:0:${analyst.id}`);
    const riskInbound = await create(prefix, 'risk-inbound', risk.client, `hcs-10:0:${TTL}:0:${risk.id}`);
    const analystOutbound = await create(prefix, 'analyst-outbound', analyst.client, `hcs-10:0:${TTL}:1`, analyst.key.publicKey);
    const riskOutbound = await create(prefix, 'risk-outbound', risk.client, `hcs-10:0:${TTL}:1`, risk.key.publicKey);
    const analystId = `${analystInbound}@${analyst.id}`;
    const riskId = `${riskInbound}@${risk.id}`;
    const requestSequence = await submit(prefix, 'request', analyst, riskInbound,
      { op: 'connection_request', operator_id: analystId }, 'hcs-10:op:3:1');
    await submit(prefix, 'outbound-request', analyst, analystOutbound,
      { op: 'connection_request', operator_id: riskId, outbound_topic_id: analystOutbound,
        connection_request_id: requestSequence }, 'hcs-10:op:3:2');
    const topic = await create(prefix, 'connection', risk.client, `hcs-10:1:${TTL}:2:${riskInbound}:${requestSequence}`,
      new KeyList([analyst.key.publicKey, risk.key.publicKey], 1));
    const confirmedSequence = await submit(prefix, 'created', risk, riskInbound,
      { op: 'connection_created', operator_id: riskId, connection_topic_id: topic,
        connected_account_id: analyst.id, connection_id: requestSequence }, 'hcs-10:op:4:1');
    await submit(prefix, 'outbound-created', risk, riskOutbound,
      { op: 'connection_created', connection_topic_id: topic, outbound_topic_id: riskOutbound,
        requestor_outbound_topic_id: analystOutbound, confirmed_request_id: confirmedSequence,
        connection_request_id: requestSequence, operator_id: riskId }, 'hcs-10:op:4:2');

    const coordination = { topic, analyst: analyst.id, analystInbound, risk: risk.id, riskInbound, requestSequence, confirmedSequence };
    if (desk) {
      await verifyConnection(coordination);
      const manifest = { ...desk, coordination };
      const saved = localRecord(prefix + '.desk-connection.json', () => manifest).value;
      if (canonical(saved) !== canonical(manifest)) throw new Error('Journal connection differs from the registered pair');
      return await finish(saved);
    }
    const { value: plan } = localRecord(`${prefix}.veto-plan.json`, () => {
      const prior = JSON.parse(readFileSync(new URL('./fixtures/hedera-decision-run.json', import.meta.url), 'utf8'));
      const { approvalTx, ...unapproved } = prior;
      return { ...unapproved, nonce: String(BigInt(prior.nonce) + 1n),
        terms: { ...prior.terms, deadline: Math.floor(Date.now() / 1000) + 900 }, coordination };
    });
    if (canonical(plan.coordination) !== canonical(coordination)) throw new Error('Plan belongs to a different connection');
    const proposal = { type: 'PROPOSAL', action: actionReference(plan), expiresAt: plan.terms.deadline,
      reduceBps: 6000, scenario: 'weekend-shock', units: plan.terms.liquidity, quant: scoringManifest() };
    const proposalSequence = await withWorkerActivity({ actor: 'Analyst', owner: plan.owner, decisionId: proposal.action, task: 'publishing the proposal' },
      () => submit(prefix, 'proposal', analyst, topic, { op: 'message', operator_id: analystId, data: canonical(proposal) }, 'hcs-10:op:6:3'));
    const verdictSequence = await withWorkerActivity({ actor: 'Risk Officer', owner: plan.owner, decisionId: proposal.action, task: 'checking the mandate' }, async () => {
      const maxReductionBps = 3000;
      const approved = proposal.reduceBps <= maxReductionBps;
      const verdict = { type: 'RISK_VERDICT', action: proposal.action, expiresAt: proposal.expiresAt, proposalSequence,
        status: approved ? 'APPROVE' : 'VETO', reason: approved ? 'WITHIN_MANDATE' : 'MANDATE_SIZE_LIMIT', maxReductionBps };
      return submit(prefix, 'verdict', risk, topic, { op: 'message', operator_id: riskId, data: canonical(verdict) }, 'hcs-10:op:6:3');
    });

    const proof = await readCoordination(plan);
    if (!proof.verdict) throw new Error('Mirror Node has not indexed the verdict. Run again with the same journal.');
    try {
      checkCoordinatedAction(plan, proof.proposal, proof.verdict, Math.floor(Date.now() / 1000));
      throw new Error('Expected the stricter mandate to veto the proposed reduction');
    } catch (error) {
      if (error.message !== 'HCS-10 veto: MANDATE_SIZE_LIMIT') throw error;
      console.log(canonical({ coordination, proposalSequence, verdictSequence, decision: error.message }));
    }
  } finally {
    analyst?.client.close();
    risk?.client.close();
    payer.close();
  }
}

main(process.argv[2], process.argv.slice(3)).catch((error) => {
  console.error(error.status?.toString() ?? error.message);
  process.exitCode = 1;
});
