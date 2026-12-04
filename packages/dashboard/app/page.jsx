import { Logo, PoweredByHedera, fonts } from './brand';

export const metadata = { title: 'MakerMind', description: 'Plug-and-play agentic market making for independent liquidity providers and bootstrapped DeFi protocols.' };

const VENUES = [['SaucerSwap', '/logos/saucerswap.png'], ['Robinhood Chain', '/logos/robinhood.svg'], ['Uniswap', '/logos/uniswap.svg']];

export default function Home() {
  return <main className={`landing ${fonts}`}>
    <header><PoweredByHedera /></header>
    <section>
      <Logo size={40} />
      <p className="line">Plug-and-play agentic market making for independent liquidity providers and bootstrapped DeFi protocols.</p>
      <ul className="venues">{VENUES.map(([name, logo]) => <li key={name}><img src={logo} alt="" />{name}</li>)}</ul>
      <nav><a className="primary" href="/onboard">Open your desk</a><a href="https://github.com/r0bops/MakerMind#readme">Scaffold HBAR template</a></nav>
    </section>
  </main>;
}
