import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonical } from '../trail.mjs';
import { conversationMessages, verifyConversation } from '../mainnet-paper-conversation.mjs';

const record = { analyst:'0.0.201', risk:'0.0.202', topic:'0.0.203', publicKeys:['keyA','keyB'], sequences:[7,9],
  txIds:['0.0.201-100-000000001','0.0.202-101-000000001'],
  intent:{id:'sample',step:1,scenario:'ethDelay',choice:'SELL',verdict:'VETO',reason:'Policy',price:1300} };
function fixture() {
  const data = {};
  const messages = conversationMessages(record.intent, 7);
  for (const [i,id] of [record.analyst, record.risk].entries()) {
    const body = i ? messages.reply : messages.proposal, sequence = record.sequences[i], at = (100+i) + '.000000001', tx=record.txIds[i];
    data['accounts/'+id]={account:id,deleted:false,key:{_type:'ECDSA_SECP256K1',key:record.publicKeys[i]}};
    data['topics/'+record.topic+'/messages/'+sequence]={topic_id:record.topic,sequence_number:sequence,consensus_timestamp:at,
      payer_account_id:id,message:Buffer.from(canonical(body)).toString('base64')};
    data['transactions/'+tx]={transactions:[{transaction_id:tx,nonce:0,scheduled:false,entity_id:record.topic,name:'CONSENSUSSUBMITMESSAGE',result:'SUCCESS',consensus_timestamp:at}]};
  }
  return data;
}
test('mainnet conversation links both exact HCS messages to distinct accounts and successful transactions',async()=>{
  const data=fixture(), result=await verifyConversation(record, path=>data[path]);
  assert.equal(result.messages[1].body.proposalSequence,7);
  assert.equal(result.messages[0].txUrl,'https://hashscan.io/mainnet/transaction/'+record.txIds[0]);
  assert(result.messages[0].messageUrl.endsWith('/topics/0.0.203/messages/7'));
  for(const corrupt of [
    d=>{d['accounts/0.0.201'].key.key='wrong';},
    d=>{d['topics/0.0.203/messages/9'].payer_account_id=record.analyst;},
    d=>{d['topics/0.0.203/messages/9'].message='e30=';},
    d=>{d['transactions/'+record.txIds[1]].transactions[0].result='FAIL_INVALID';},
  ]) {
    const changed=fixture(); corrupt(changed);
    await assert.rejects(verifyConversation(record,path=>changed[path]));
  }
});
