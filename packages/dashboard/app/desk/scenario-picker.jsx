'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { MARKET_CASES } from '../../lib/market-scenarios';

export default function ScenarioPicker({ value, onChange, autoFocus }) {
  const id = useId();
  const trigger = useRef(null);
  const menu = useRef(null);
  const [open, setOpen] = useState(false);

  function positionMenu() {
    const { left, top } = trigger.current.getBoundingClientRect();
    Object.assign(menu.current.style, {
      left: left + 'px',
      bottom: window.innerHeight - top + 5 + 'px',
      maxHeight: Math.max(0, top - 12) + 'px',
    });
  }
  useEffect(() => {
    if (!open) return;
    const observer = new ResizeObserver(positionMenu);
    observer.observe(trigger.current.closest('footer'));
    window.addEventListener('resize', positionMenu);
    return () => { observer.disconnect(); window.removeEventListener('resize', positionMenu); };
  }, [open]);

  function navigate(event) {
    const items = [...menu.current.querySelectorAll('button')];
    const index = items.indexOf(document.activeElement);
    let next;
    switch (event.key) {
      case 'Home': next = 0; break;
      case 'End': next = items.length - 1; break;
      case 'ArrowUp': next = (index - 1 + items.length) % items.length; break;
      case 'ArrowDown': next = (index + 1) % items.length; break;
      default: return;
    }
    event.preventDefault();
    items[next].focus();
  }

  function select(choice) {
    menu.current.hidePopover();
    trigger.current.focus();
    onChange(choice);
  }

  return <>
    <button type="button" className="play scenario-picker" aria-label="Market scenarios" ref={trigger}
      autoFocus={autoFocus} aria-haspopup="menu" aria-expanded={open} aria-controls={id} popoverTarget={id}
      onKeyDown={event => {
        if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
          event.preventDefault();
          menu.current.showPopover();
        }
      }}>Scenarios <span aria-hidden="true">▴</span></button>
    <div id={id} ref={menu} className="scenario-menu" popover="auto" role="menu" aria-label="Market scenarios"
      onBeforeToggle={event => { if (event.newState === 'open') positionMenu(); }}
      onToggle={event => {
        const opened = event.newState === 'open';
        setOpen(opened);
        if (opened) (menu.current.querySelector('[aria-checked="true"]') ?? menu.current.querySelector('button')).focus();
      }}
      onBlur={event => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget) && event.relatedTarget !== trigger.current) menu.current.hidePopover();
      }}
      onKeyDown={event => {
        if (event.key === 'Escape') { event.stopPropagation(); menu.current.hidePopover(); trigger.current.focus(); }
        else navigate(event);
      }}>
      {Object.entries(MARKET_CASES).map(([key, spec]) => {
        const kind = key === 'buy' ? 'On-chain · testnet' : spec.replay ? 'Historical replay' : 'Simulation';
        return (
        <button type="button" role="menuitemradio" key={key} aria-checked={key === value} tabIndex={-1}
          aria-label={spec.name} aria-description={kind} onClick={() => select(key)}>
            {spec.name}<small className={key === 'buy' ? 'onchain' : ''}>{kind}</small>
          </button>);
      })}
      {value && <button type="button" role="menuitem" tabIndex={-1} onClick={() => select('')}>Return to desk</button>}
    </div>
  </>;
}
