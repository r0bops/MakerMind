export function scoreAgainstHolding(projectedValue, holdValue, costs) {
  const terminalValue = projectedValue - costs;
  return { terminalValue, versusHold: terminalValue - holdValue };
}
