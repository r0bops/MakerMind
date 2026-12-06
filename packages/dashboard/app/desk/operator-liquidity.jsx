'use client';

import { useEffect, useState } from 'react';

async function read(path, fields, signal) {
  const response = await fetch(path + '?' + new URLSearchParams(fields), { cache: 'no-store', signal });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Mainnet read unavailable.');
  return result;
}
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();

function Venue({ net, ownerKey }) {
  const h = net === 'hedera',
    native = h ? 'HBAR' : 'ETH',
    venue = h ? 'SaucerSwap V2' : 'Uniswap v3';
  const prefix = 'makermind.portfolio.' + ownerKey.toLowerCase() + '.' + net;
  const journal = prefix + '.pending';
  const [attempt, refresh] = useState(0),
    [portfolio, setPortfolio] = useState(null),
    [error, setError] = useState('');
  const [vault, setVault] = useState(''),
    [vaultInput, setVaultInput] = useState('');
  const [action, setAction] = useState('buy'),
    [symbol, setSymbol] = useState('USDC'),
    [amount, setAmount] = useState('');
  const [usdc, setUsdc] = useState(''),
    [weth, setWeth] = useState('');
  const [quote, setQuote] = useState(null),
    [busy, setBusy] = useState(false),
    [pending, setPending] = useState(null);
  const [hashInput, setHashInput] = useState(''),
    [message, setMessage] = useState(''),
    [receipt, setReceipt] = useState('');
  useEffect(() => {
    const v = localStorage.getItem(prefix + '.vault') || '';
    setVault(v);
    setVaultInput(v);
    setPending(JSON.parse(localStorage.getItem(journal)));
    const mint = JSON.parse(localStorage.getItem(prefix + '.mint'));
    if (mint) {
      setUsdc(mint.usdc);
      setWeth(mint.weth);
    }
    const updated = () => refresh((n) => n + 1);
    window.addEventListener('focus', updated);
    return () => window.removeEventListener('focus', updated);
  }, [journal, prefix]);
  useEffect(() => {
    const controller = new AbortController();
    setPortfolio(null);
    setError('');
    read('/desk-portfolio', { net, vault }, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setPortfolio(data);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [net, vault, attempt]);

  async function preview(retry) {
    setQuote(null);
    setMessage('');
    const fields = { net, action, vault, amount, symbol, usdc, weth };
    const prior = JSON.parse(localStorage.getItem(prefix + '.mint'));
    if (
      action === 'open' &&
      prior &&
      prior.usdc === usdc &&
      prior.weth === weth &&
      same(prior.vault || '-', vault || '-') &&
      prior.terms.deadline > Date.now() / 1000
    )
      Object.assign(fields, prior.terms);
    const data = await read('/desk-action-preview', fields);
    if (data.deadline <= Date.now() / 1000) throw new Error('Quote expired. Preview again.');
    if (
      retry &&
      (!same(data.transaction.from, retry.transaction.from) || data.transaction.nonce !== retry.transaction.nonce)
    )
      throw new Error('The original signer or nonce changed. Reconcile the original wallet activity.');
    setQuote(data);
  }

  async function reconcile(entry, hash) {
    if (!/^0x[0-9a-f]{64}$/i.test(hash || '')) throw new Error('Enter the transaction hash from wallet activity.');
    const proof = await read('/desk-action-receipt', { net, hash });
    if (!proof.receipt) throw new Error('Awaiting confirmation. Check the receipt again.');
    const { tx, receipt: r, block } = proof,
      expected = entry.transaction;
    if (
      !same(tx.hash, hash) ||
      !same(r.transactionHash, hash) ||
      !same(block.hash, r.blockHash) ||
      !same(tx.blockHash, r.blockHash) ||
      !same(tx.from, expected.from) ||
      !same(tx.to, expected.to) ||
      !same(tx.input, expected.data) ||
      BigInt(tx.value) !== BigInt(expected.value) ||
      BigInt(tx.nonce) !== BigInt(expected.nonce) ||
      !['0x0', '0x1'].includes(r.status)
    )
      throw new Error('The receipt does not match the reviewed action.');
    localStorage.removeItem(journal);
    setPending(null);
    setReceipt(hash);
    setHashInput('');
    if (r.status === '0x0') throw new Error('Transaction reverted. Refresh balances and preview again.');
    setMessage(entry.label + ' confirmed.');
    refresh((n) => n + 1);
    if (entry.finalMint) localStorage.removeItem(prefix + '.mint');
  }

  async function sign(retry) {
    const q = quote;
    setQuote(null);
    if (!q || q.deadline <= Date.now() / 1000) throw new Error('Preview a fresh quote.');
    const wallet = window.ethereum;
    if (!wallet?.request) throw new Error('Connect the owner’s EVM wallet to continue.');
    const tx = q.transaction;
    if (retry && (!same(tx.from, retry.transaction.from) || tx.nonce !== retry.transaction.nonce))
      throw new Error('A new preview of the original nonce is required.');
    if ((await wallet.request({ method: 'eth_chainId' })) !== tx.chainId)
      await wallet.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: tx.chainId }] });
    const [account] = await wallet.request({ method: 'eth_requestAccounts' });
    if (!same(account, tx.from) || (await wallet.request({ method: 'eth_chainId' })) !== tx.chainId)
      throw new Error('Select the wallet shown in the preview and the correct mainnet.');
    if (q.deadline <= Date.now() / 1000) throw new Error('Preview expired while connecting the wallet.');
    const finalMint = ['Submit owner-approved mint as executor', 'Open Uniswap v3 position'].includes(q.label);
    const entry = { transaction: tx, label: q.label, finalMint };
    if (q.mintTerms)
      localStorage.setItem(prefix + '.mint', JSON.stringify({ usdc, weth, vault, terms: q.mintTerms }));
    localStorage.setItem(journal, JSON.stringify(entry));
    setPending(entry);
    try {
      entry.hash = await wallet.request({ method: 'eth_sendTransaction', params: [tx] });
    } catch (e) {
      if (e.code === 4001) {
        if (retry) {
          localStorage.setItem(journal, JSON.stringify(retry));
          setPending(retry);
        } else {
          localStorage.removeItem(journal);
          setPending(null);
        }
      }
      throw e;
    }
    localStorage.setItem(journal, JSON.stringify(entry));
    setPending({ ...entry });
    setMessage('Submitted. Checking the receipt…');
    await reconcile(entry, entry.hash);
  }
  async function handle(fn) {
    setBusy(true);
    setMessage('');
    try {
      await navigator.locks.request(journal, { ifAvailable: true }, async (lock) => {
        if (!lock) throw new Error('An action is open in another tab.');
        const previous = JSON.parse(localStorage.getItem(journal));
        if (previous && !previous.reviewAgain) {
          setPending(previous);
          await reconcile(previous, previous.hash || hashInput);
        } else await fn(previous);
      });
    } catch (e) {
      setMessage(e.message);
    } finally {
      setBusy(false);
    }
  }
  const explorer = h ? 'https://hashscan.io/mainnet/transaction/' : 'https://etherscan.io/tx/';
  return (
    <div className="liquidity-venue">
      <p>
        {venue} · {h ? 'Hedera' : 'Ethereum'} mainnet
      </p>
      {error ? (
        <p role="alert">{error}</p>
      ) : !portfolio ? (
        <p role="status">Reading wallet and LP positions…</p>
      ) : (
        <>
          <small>
            Owner {portfolio.owner} · block {portfolio.block}
          </small>
          <strong>Wallet balances</strong>
          <ul className="liquidity-balances">
            <li>{portfolio.balances.native} {native}</li>
            <li>{portfolio.balances.USDC} USDC</li>
            {h && <li>WETH (ERC-20) · {portfolio.balances.erc20Weth ?? 'Balance unavailable'}</li>}
            <li>{h ? 'HTS-WETH (pool token)' : 'WETH'} · {portfolio.balances.WETH}</li>
          </ul>
          <strong>WETH / USDC positions · {h ? '0.15%' : '0.05%'}</strong>
          {!portfolio.positions.length && !portfolio.positionError && !portfolio.limited && (
            <p>No matching LP position in the checked accounts. Adding liquidity creates a position NFT.</p>
          )}
          {portfolio.positions.map((pos) => (
            <p key={pos.serial}>
              #{pos.serial} · {pos.status} · {pos.usdc} USDC + {pos.weth} WETH ·{' '}
              {same(pos.holder, portfolio.owner) ? 'Owner wallet' : 'Vault'}
            </p>
          ))}
          {portfolio.positionError && <p role="alert">{portfolio.positionError}</p>}
          {portfolio.limited && <p>Showing matches from the first 25 position NFTs per account.</p>}
        </>
      )}
      <button type="button" disabled={busy} onClick={() => refresh((n) => n + 1)}>
        Refresh balances and positions
      </button>
      {h && (
        <details>
          <summary>Check vault custody</summary>
          <label>
            Deployed MandateVault address
            <input value={vaultInput} onChange={(e) => setVaultInput(e.target.value)} />
          </label>
          <button
            disabled={busy}
            onClick={() => {
              const v = vaultInput.trim();
              localStorage.setItem(prefix + '.vault', v);
              setVault(v);
              setQuote(null);
              refresh((n) => n + 1);
            }}
          >
            Check vault
          </button>
        </details>
      )}
      {portfolio && (!pending || pending.reviewAgain) && (
        <fieldset
          disabled={busy}
          onChange={() => {
            setQuote(null);
            setMessage('');
          }}
        >
          <label>
            Action
            <select aria-label="Action" value={action} onChange={(e) => setAction(e.target.value)}>
              <option value="buy">Get tokens</option>
              <option value="open">Open LP position</option>
            </select>
          </label>
          {action === 'buy' ? (
            <>
              <label>
                Receive
                <select aria-label="Receive" value={symbol} onChange={(e) => setSymbol(e.target.value)}>
                  <option>USDC</option>
                  <option>WETH</option>
                </select>
              </label>
              <label>
                Spend ({native})
                <input
                  inputMode="decimal"
                  placeholder="0.00"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                />
              </label>
            </>
          ) : (
            <>
              <label>
                Maximum USDC
                <input inputMode="decimal" value={usdc} onChange={(e) => setUsdc(e.target.value)} />
              </label>
              <label>
                Maximum WETH
                <input inputMode="decimal" value={weth} onChange={(e) => setWeth(e.target.value)} />
              </label>
              <small>
                Two-sided range around the current price · 0.5% slippage limit.{' '}
                {h ? 'Requires your deployed, active vault.' : 'NFT stays in your Ethereum owner wallet.'}
              </small>
            </>
          )}
          <button onClick={() => handle(preview)}>
            {action === 'buy' ? 'Preview purchase' : 'Preview position'}
          </button>
        </fieldset>
      )}
      {quote && (!pending || pending.reviewAgain) && (
        <div className="quote-review">
          <b>{quote.label}</b>
          <p>{quote.terms}</p>
          <small>
            Signer {quote.transaction.from} · contract {quote.transaction.to}
          </small>
          <p>
            Fee estimate {quote.fee} {native} · expires {new Date(quote.deadline * 1000).toLocaleTimeString()}
          </p>
          <button disabled={busy} onClick={() => handle(sign)}>
            Review in wallet
          </button>
        </div>
      )}
      {pending && (
        <div>
          <p>{pending.label} · awaiting reconciliation</p>
          {!pending.hash && (
            <label>
              Hash from wallet activity
              <input value={hashInput} onChange={(e) => setHashInput(e.target.value)} />
            </label>
          )}
          <button disabled={busy} onClick={() => handle((entry) => reconcile(entry, entry.hash || hashInput))}>
            Check receipt
          </button>
          {!pending.hash && !pending.reviewAgain && (
            <button
              disabled={busy}
              onClick={async () => {
                await navigator.locks.request(journal, () => {
                  const original = JSON.parse(localStorage.getItem(journal));
                  if (!original || original.hash) return setPending(original);
                  const retry = { ...original, reviewAgain: true };
                  localStorage.setItem(journal, JSON.stringify(retry));
                  setPending(retry);
                  setQuote(null);
                  setMessage('Preview again. A retry must use the original signer and nonce.');
                });
              }}
            >
              I did not sign or queue this request · review again
            </button>
          )}
          {pending.hash && (
            <a href={explorer + pending.hash} target="_blank" rel="noreferrer">
              {' '}
              View transaction ↗
            </a>
          )}
        </div>
      )}
      {message && <p role="status">{message}</p>}
      {receipt && (
        <a target="_blank" rel="noreferrer" href={explorer + receipt}>
          View receipt ↗
        </a>
      )}
    </div>
  );
}

export default function OperatorLiquidity({ desk }) {
  const [net, setNet] = useState('hedera');
  return (
    <section className="positioncard operator-liquidity">
      <h2>Liquidity</h2>
      <label>
        Venue{' '}
        <select aria-label="Venue" value={net} onChange={(e) => setNet(e.target.value)}>
          <option value="hedera">SaucerSwap</option>
          <option value="ethereum">Uniswap</option>
        </select>
      </label>
      <Venue
        key={net + desk.revision}
        net={net}
        ownerKey={net === 'hedera' ? desk.owner : desk.ethereumOwner || desk.owner}
      />
    </section>
  );
}
