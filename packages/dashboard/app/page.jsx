import { Logo, PoweredByHedera, fonts } from './brand';
import TemplateSetup from './template-setup';

export const metadata = { title: 'MakerMind', description: 'Plug-and-play Multi-agent market making desk with custom goals and controls for independent LPs and bootstrapped DeFi protocols.' };

const VENUES = [['SaucerSwap', '/logos/saucerswap.png'], ['Uniswap', '/logos/uniswap.svg']];
const CHAINS = [['Hedera', '/logos/hedera.svg'], ['Robinhood Chain', '/logos/robinhood.svg'], ['Ethereum', '/logos/ethereum.svg']];
const Row = ({ label, items }) => <ul className="venues"><li className="label">{label}</li>{items.map(([name, logo]) => <li key={name}><img src={logo} alt="" />{name}</li>)}</ul>;

export default function Home() {
  return <main className={`landing ${fonts}`}>
    <header><PoweredByHedera /></header>
    <section>
      <Logo size={40} />
      <p className="line">Plug-and-play Multi-agent <span>market making desk</span> with custom goals and controls for <span className="last">independent LPs and bootstrapped DeFi protocols.</span></p>
      <div className="reach"><Row label="Venues" items={VENUES} /><Row label="Chains" items={CHAINS} /></div>
      <nav><a className="primary" href="/onboard">Create your desk</a><TemplateSetup /></nav>
      <p className="proof-row"><span>No wallet needed:</span><a href="/demo">See a settled run and its receipts</a><a href="/desk">Open the live desk</a><a href="https://ethglobal.com/showcase/makermind-j5orp" target="_blank" rel="noreferrer">Watch the video ↗</a></p>
    </section>
  </main>;
}
