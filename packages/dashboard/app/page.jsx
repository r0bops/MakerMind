import { Logo, PoweredByHedera, fonts } from './brand';

export const metadata = { title: 'MakerMind · Agentic market making', description: 'Plug-and-play agentic market making for independent liquidity providers and bootstrapped DeFi protocols.' };

const VENUES = [['SaucerSwap', '/logos/saucerswap.png'], ['Robinhood Chain', '/logos/robinhood.svg'], ['Uniswap', '/logos/uniswap.svg']];

export default function Home() {
  return <main className={`landing ${fonts}`}>
    <header><Logo /><nav><a href="/desk">Dashboard</a><a href="/vault">Vault</a><a href="https://github.com/r0bops/MakerMind">GitHub</a></nav><PoweredByHedera /></header>

    <section className="hero">
      <p className="eyebrow">Agentic market making</p>
      <h1>A market-making desk for the liquidity providers who cannot staff one.</h1>
      <p className="lede">Plug-and-play agentic market making for independent liquidity providers and bootstrapped DeFi protocols. You set the guardrails. Four agents manage ranges, move liquidity between venues and hedge, and every decision is recorded on Hedera.</p>
      <div className="cta"><a className="primary" href="/desk">Open the dashboard</a><a className="secondary" href="https://github.com/r0bops/MakerMind#readme">Install the plugin</a></div>
      <p className="venues">Works across {VENUES.map(([name, logo]) => <span key={name}><img src={logo} alt="" />{name}</span>)}</p>
    </section>

    <section className="pillars">
      <article><b>01</b><h2>Ranges that move with the market</h2><p>The desk widens, narrows and recentres each range from a volatility forecast, and shifts liquidity to the venue that has the order flow.</p></article>
      <article><b>02</b><h2>Out before the price breaks</h2><p>It watches leading signals, not just the pool price, and withdraws to your vault when the risk stops being paid for.</p></article>
      <article><b>03</b><h2>A hedge sized to your limits</h2><p>When your holdings drift outside the band you set, the desk trades them back, choosing between the pool and the order book by cost.</p></article>
    </section>

    <section className="proof">
      <div><strong>−2.4%</strong><span>worst point through the March 2023 USDC depeg, against −11.8% for a fixed-range position</span></div>
      <div><strong>+3.0%</strong><span>through the August 2026 HIMS squeeze, where a rule-based rebalancer lost 38%</span></div>
      <p>Backtests on recorded market data with simulated fills and modelled fees. Starting value 10,000. <a href="/desk?mode=depeg">Replay them</a>.</p>
    </section>

    <footer><span>MakerMind by Fullmetal Finance · testnet preview</span><PoweredByHedera /></footer>
  </main>;
}
