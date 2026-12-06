import test from 'node:test';
import assert from 'node:assert/strict';
import { fundingRecipients } from '../../../scaffold/mainnet-funding.mjs';

const owner = '0x' + 'aa'.repeat(20);
const agent = '0x' + 'bb'.repeat(20);
const profile = { network: 'mainnet', owner: '0.0.123', agentAccount: agent };
const rpc = async method => ({ eth_chainId: '0x127', eth_getCode: '0x' })[method];
const missing = Object.assign(new Error('Not indexed'), { code: 'AGENT_ADDRESS_NOT_INDEXED' });
const account = async (network, id, role) => {
  assert.equal(network, 'mainnet');
  if (role === 'agent') throw missing;
  return { address: owner };
};

test('funding uses the saved owner and accepts its newly generated agent EVM alias', async () => {
  assert.deepEqual(await fundingRecipients(profile, '', { rpc, account }), { owner, agent, vault: '' });
});

test('wrong network, owner collision, failed account reads and unknown numeric aliases block funding', async () => {
  await assert.rejects(fundingRecipients(profile, '', { rpc: async () => '0x128', account }), /mainnet/);
  await assert.rejects(fundingRecipients(profile, '', { rpc, account: async () => ({ address: owner }) }), /separate/);
  await assert.rejects(fundingRecipients(profile, '', { rpc, account: async () => { throw new Error('Lookup failed'); } }), /Lookup failed/);
  await assert.rejects(fundingRecipients({ ...profile, agentAccount: '0x' + '0'.repeat(38) + 'ab' }, '', { rpc, account }), /Not indexed/);
  await assert.rejects(fundingRecipients(profile, 'arbitrary destination', { rpc, account }), /deployed vault/);
});
