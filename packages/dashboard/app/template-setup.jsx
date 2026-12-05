'use client';

import { useRef, useState } from 'react';

const command = `npx --yes scaffold-hbar@1.1.1 makermind --template 'r0bops/MakerMind#main' --yes --frontend nextjs-app --solidity-framework foundry --network testnet --package-manager npm --skip-hedera-skills`;

export default function TemplateSetup() {
  const dialog = useRef(null);
  const [status, setStatus] = useState('');

  async function copyCommand() {
    try {
      await navigator.clipboard.writeText(command);
      setStatus('Command copied.');
    } catch {
      setStatus('Select the command above and copy it manually.');
    }
  }

  return <>
    <button type="button" className="template-trigger" aria-haspopup="dialog" onClick={() => {
      setStatus('');
      dialog.current.showModal();
    }}>Scaffold HBAR template</button>
    <dialog ref={dialog} className="template-setup" aria-labelledby="template-title">
      <h2 id="template-title">Create a MakerMind project</h2>
      <p><a className="template-preview" href="/onboard?flow=template">Try the wallet and setup walkthrough</a></p>
      <p>Run this command in a terminal with Node.js 24 to create the <code>makermind</code> folder.</p>
      <pre><code>{command}</code></pre>
      <button type="button" onClick={copyCommand}>Copy command</button>
      <span role="status">{status}</span>
      <p>Then start the dashboard from your new project.</p>
      <pre><code>{'cd makermind\nnpm run next:dev'}</code></pre>
      <button type="button" onClick={() => dialog.current.close()}>Close</button>
    </dialog>
  </>;
}
