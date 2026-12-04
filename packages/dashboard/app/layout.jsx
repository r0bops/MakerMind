import './styles.css';

export const metadata = {
  title: 'MakerMind · Owner mandate',
  description: 'Owner controls and verified market-making decisions on Hedera testnet.',
};

export default function RootLayout({ children }) {
  return <html lang="en"><body>{children}</body></html>;
}
