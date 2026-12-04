import { Cormorant_Garamond, Geist, Josefin_Sans } from 'next/font/google';

// The type system of "The Shape of a Trade": a light serif for statements and figures,
// a wide-tracked sans for labels, and a plain sans for running text.
export const serif = Cormorant_Garamond({ subsets: ['latin'], weight: ['300', '400', '500'], style: ['normal', 'italic'], variable: '--font-serif' });
export const label = Josefin_Sans({ subsets: ['latin'], weight: ['300', '400'], variable: '--font-label' });
export const ui = Geist({ subsets: ['latin'], weight: ['400', '500'], variable: '--font-ui' });
export const fonts = `${serif.variable} ${label.variable} ${ui.variable}`;

// A double M drawn as one hairline path. The two letters share their middle stroke, and every
// vertex carries a node, like the lattice in the talk.
const NODES = [[3, 21], [3, 5], [10, 15], [17, 5], [17, 21], [24, 15], [31, 5], [31, 21]];
export function Logo({ size = 22, href = '/' }) {
  return <a href={href} className="mm-logo" aria-label="MakerMind home" style={{ fontSize: size }}>
    <svg width={size * 1.5} height={size * 1.12} viewBox="0 0 34 26" aria-hidden="true">
      <path d="M3 21V5l7 10 7-10v16M17 5l7 10 7-10v16" fill="none" stroke="#e8e4da" strokeWidth="1.1" strokeLinejoin="round" />
      {NODES.map(([x, y]) => <circle key={`${x}-${y}`} cx={x} cy={y} r={x === 17 && y === 5 ? 1.9 : 1.15} fill="#e8e4da" />)}
    </svg>
    <span><b>MAKER</b><i>mind</i></span>
  </a>;
}

export function PoweredByHedera() {
  return <span className="mm-powered">Powered by <img src="/logos/hedera.svg" alt="" /><b>Hedera</b></span>;
}
