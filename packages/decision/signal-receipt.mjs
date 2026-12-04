export const SIGNAL_BUYER = '0.0.11720934';
export const SIGNAL_MERCHANT = '0.0.11720073';

export function validateSignalTransfer(result, { transaction, buyer, merchant, amount }) {
  const payment = result?.transactions?.find(({ transaction_id, result }) => transaction_id === transaction && result === 'SUCCESS');
  if (payment?.name !== 'CRYPTOTRANSFER') throw new Error('Payment remains unconfirmed or failed at consensus');
  const transferred = (account) => payment.transfers.filter((row) => row.account === account)
    .reduce((sum, row) => sum + BigInt(row.amount), 0n);
  if (transferred(buyer) !== -BigInt(amount) || transferred(merchant) !== BigInt(amount)) {
    throw new Error('Public receipt does not show the exact buyer debit and seller credit');
  }
  return { transaction, timestamp: payment.consensus_timestamp, amount,
    networkFeeTinybars: String(payment.charged_tx_fee), feePayer: transaction.split('-')[0] };
}
