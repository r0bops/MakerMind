export const short = (value, length = 10) => typeof value === 'string' && value.length > length ? `${value.slice(0, length)}…` : value ?? '—';
export const time = (value) => {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? `${new Date(parsed).toISOString().slice(0, 19).replace('T', ' ')} UTC` : '—';
};
export const pct = (value) => typeof value === 'number' ? `${(value * 100).toFixed(0)}%` : '—';
export function ProofLink({ href, children }) {
  return <a href={href} target="_blank" rel="noreferrer">{children}<span aria-hidden="true"> ↗</span></a>;
}

export function StateBadge({ tone = '', children }) {
  return <span className={`decision-badge ${tone}`}>{children}</span>;
}
