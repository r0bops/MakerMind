'use client';

import { fonts } from '../brand';
import dynamic from 'next/dynamic';
import { usePathname, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

const OwnerDashboard = dynamic(() => import('../dashboard'), { loading: () => <p role="status">Loading owner controls…</p> });

export function OwnerLink({ decision, owner, vault, children, ...props }) {
  const path = usePathname();
  const query = new URLSearchParams(useSearchParams().toString());
  query.set('manage', 'vault');
  for (const [key, value] of Object.entries({ decision, owner, vault })) {
    if (value) query.set(key, value);
    else query.delete(key);
  }
  const href = path + '?' + query.toString();
  return <a {...props} href={href} onClick={event => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (new URLSearchParams(location.search).get('manage') === 'vault') {
      window.history.replaceState({ ownerPanel: history.state?.ownerPanel }, '', href);
    } else {
      window.history.pushState({ ownerPanel: true }, '', href);
    }
  }}>{children}</a>;
}

function closeOwnerControls() {
  if (window.history.state?.ownerPanel) { window.history.back(); return; }
  const url = new URL(location.href);
  for (const key of ['manage', 'decision', 'owner', 'vault']) url.searchParams.delete(key);
  window.history.replaceState(null, '', url);
}

function Panel({ title, children }) {
  const dialog = useRef(null);
  useEffect(() => {
    const el = dialog.current;
    el.showModal();
    return () => el.close();
  }, []);
  return createPortal(<dialog className={`desk-owner-panel ${fonts}`} ref={dialog} aria-labelledby="owner-panel-title" onCancel={event => {
    event.preventDefault();
    if (!dialog.current.querySelector('.overlay')) closeOwnerControls();
  }}>
    <div className="desk-owner-heading"><h2 id="owner-panel-title">{title}</h2><button type="button" onClick={closeOwnerControls}>Back to desk</button></div>
    {children}
  </dialog>, document.body);
}

export function OwnerControls({ personalWallet, vaultAddress }) {
  const query = useSearchParams();
  const [connectedWallet, setWallet] = useState(null);
  useEffect(() => {
    if (!connectedWallet) return;
    const reset = () => setWallet(null);
    const events = ['accountsChanged', 'chainChanged', 'session_delete'];
    for (const event of events) connectedWallet.provider.on?.(event, reset);
    return () => { for (const event of events) connectedWallet.provider.removeListener?.(event, reset); };
  }, [connectedWallet]);
  const [manage, decision, owner, requestedVault] = ['manage', 'decision', 'owner', 'vault'].map(key => query.get(key));
  // Dialogs are only rendered after hydration so saved URLs work on direct entry.
  const [ready, setReady] = useState(false);
  useEffect(() => { setReady(true); }, []);
  if (!ready || manage !== 'vault') return null;
  const vault = vaultAddress || requestedVault;
  return <Panel title={decision ? 'Review decision' : personalWallet ? 'Decisions' : 'Manage vault'}><OwnerDashboard key={JSON.stringify([vault, decision, owner])}
    selectedVault={vault} decisionId={decision} selectedOwner={owner} personalWallet={personalWallet} connectedWallet={connectedWallet} setWallet={setWallet} /></Panel>;
}
