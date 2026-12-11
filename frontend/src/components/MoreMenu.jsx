import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { tr } from '../lib/i18n.jsx';
import './MoreMenu.css';

// "More ▾": the less used buttons of a page banner, folded into one menu.
//
// The menu renders in a portal against the viewport: page banners clip
// their contents (rounded corners, overflow hidden), so a dropdown placed
// inside one is cut off at the banner's edge.
//
// `items` is an array of { label, onClick, hidden? }; hidden ones are
// dropped, so the callers' permission checks read as they did on buttons.
export function MoreMenu({ items, label = tr('More') }) {
  const [at, setAt] = useState(null);
  const shown = (items || []).filter((x) => x && !x.hidden);
  useEffect(() => {
    if (!at) return undefined;
    // Pinned to where the button was when it opened, so a scroll or
    // resize closes it rather than leaving it floating somewhere else.
    const close = () => setAt(null);
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    document.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
      document.removeEventListener('keydown', onKey);
    };
  }, [at]);
  if (!shown.length) return null;
  function toggle(e) {
    const r = e.currentTarget.getBoundingClientRect();
    setAt((v) => (v ? null : { top: r.bottom + 6, right: Math.max(8, window.innerWidth - r.right) }));
  }
  return (
    <span className="more-menu">
      <button type="button" className="btn btn-secondary" aria-haspopup="menu" aria-expanded={!!at} onClick={toggle}>{label} ▾</button>
      {at && createPortal(
        <>
          <span className="more-shade" onClick={() => setAt(null)} aria-hidden="true" />
          <span className="more-list" role="menu" style={{ top: at.top, right: at.right }}>
            {shown.map((x) => (
              <button key={x.label} type="button" role="menuitem" onClick={() => { setAt(null); x.onClick(); }}>{x.label}</button>
            ))}
          </span>
        </>, document.body
      )}
    </span>
  );
}

// The bar that opens and closes a page's extra sections. `what` lists what
// is inside, so nobody has to open it to find out.
export function MoreToggle({ open, onToggle, what }) {
  return (
    <div className="more-bar">
      <button type="button" className={'more-toggle' + (open ? ' is-open' : '')} aria-expanded={open} onClick={onToggle}>
        <span>{open ? tr('Less') : tr('More')}</span>
        <small>{what}</small>
        <b aria-hidden="true">{open ? '▴' : '▾'}</b>
      </button>
    </div>
  );
}
