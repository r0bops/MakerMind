import settlement from '../packages/decision/fixtures/hedera-inventory-run.json.result.json' with { type: 'json' };

const mirror = 'https://testnet.mirrornode.hedera.com/api/v1';
const auditSequence = settlement.sequences.at(-1);
export const proof = {
  settlement,
  proposal: mirror + '/topics/0.0.11720942/messages/3',
  verdict: mirror + '/topics/0.0.11720942/messages/4',
  approval: mirror + '/contracts/results/0.0.11720073-1796344581-008033303',
  contract: mirror + '/contracts/results/' + settlement.txHash,
  audit: mirror + '/topics/' + settlement.topic + '/messages/' + auditSequence,
};

export async function checkSettlement(request = fetch) {
  const signal = AbortSignal.timeout(6000);
  async function read(url) {
    const response = await request(url, { signal });
    if (!response.ok) throw new Error('Mirror request failed');
    return response.json();
  }
  try {
    const [tx, message] = await Promise.all([read(proof.contract), read(proof.audit)]);
    const receipt = JSON.parse(Buffer.from(message.message, 'base64').toString('utf8'));
    const matches = tx.hash === settlement.txHash && tx.result === 'SUCCESS' &&
      tx.contract_id === settlement.context.vault && message.payer_account_id === settlement.context.signer &&
      receipt.type === 'EXEC_RECEIPT' && receipt.vault === settlement.context.vault &&
      receipt.evidenceHash === settlement.context.evidenceHash && receipt.payload?.serial === '493' &&
      receipt.payload.status === 'SUCCESS' && receipt.payload.txHash === tx.hash &&
      receipt.payload.remaining === settlement.after.liquidity;
    return matches ? 'The public transaction and HCS receipt match the recorded settlement.' :
      'The public records differ from the recorded settlement. Inspect both receipts below.';
  } catch {
    return 'Could not verify both public receipts. Retry the check or open either receipt below.';
  }
}
