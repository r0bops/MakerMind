import { Logo, PoweredByHedera, fonts } from './brand';

export const metadata = { title: 'MakerMind', description: 'Plug-and-play agentic market making for independent liquidity providers and bootstrapped DeFi protocols.' };

const VENUES = ['SaucerSwap', 'Robinhood Chain', 'Uniswap'];

export default function Home() {
  return <main className={`landing ${fonts}`}>
    <section>
      <Logo size={40} />
      <p className="line">Plug-and-play agentic market making for <em>independent liquidity providers</em> and <em>bootstrapped DeFi protocols.</em></p>
      <p className="venues">{VENUES.map((name) => <span key={name}>{name}</span>)}</p>
    </section>
    <footer><a href="/desk">&rarr; Enter the desk</a><a href="https://github.com/r0bops/MakerMind#readme">&rarr; Scaffold HBAR template</a><PoweredByHedera /></footer>
  </main>;
}
