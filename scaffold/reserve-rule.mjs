export function units(value, decimals) {
  const [integer, fraction = ''] = value.split('.');
  return BigInt(integer + fraction.padEnd(decimals, '0'));
}

export function validReserve(value) {
  return typeof value === 'string' && /^\d{1,10}(?:\.\d{1,8})?$/.test(value);
}

export function belowReserve(balanceTinybar, reserveHbar) {
  return BigInt(balanceTinybar) < units(reserveHbar, 8);
}
