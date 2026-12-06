export const SIGNAL_BUYER = '0.0.11720934';
export const SIGNAL_MERCHANT = '0.0.11720073';

export function validateSignalTransfer(result, { transaction, buyer, merchant, amount }) {
  const matches = result?.transactions?.filter(row => row.transaction_id === transaction && row.result === 'SUCCESS' &&
    row.nonce === 0 && row.scheduled === false && row.name === 'CRYPTOTRANSFER');
  if (matches?.length !== 1) throw new Error('Expected one successful, unscheduled top-level payment at consensus');
  const [payment] = matches;
  const transferred = (account) => payment.transfers.filter((row) => row.account === account)
    .reduce((sum, row) => sum + BigInt(row.amount), 0n);
  if (transferred(buyer) !== -BigInt(amount) || transferred(merchant) !== BigInt(amount)) {
    throw new Error('Public receipt does not show the exact buyer debit and seller credit');
  }
  return { transaction, timestamp: payment.consensus_timestamp, amount,
    networkFeeTinybars: String(payment.charged_tx_fee), feePayer: transaction.split('-')[0] };
}
