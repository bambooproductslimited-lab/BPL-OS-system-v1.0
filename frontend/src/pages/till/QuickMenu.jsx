import { useCallback, useState } from 'react';
import { Icon } from '../../components/DashKit';
import { tr } from '../../lib/i18n.jsx';
import { MenuTab, StockTab } from './MenuStock';
import '../TillSettings.css';

// Dishes and stock right on the till, for anyone whose role may (Edit
// dishes, Count the stock): no settings and no manager's PIN. Opened from
// a dish tile in Edit dishes (editId: straight to that dish, back to the
// till once saved), from ＋ New dish (startNew), or from the back office
// (tab 'menu' or 'stock': the whole list). onChanged: the till's menu to
// load again.
export default function QuickMenu({ token, tab = 'menu', editId, startNew, isManager, onClose, onChanged, onAuth }) {
  const [err, setErr] = useState(null);
  const fail = useCallback((e) => {
    if (e && e.status === 401 && onAuth) { onAuth(); return; }
    setErr((e && e.message) || tr('That did not work. Try again.'));
  }, [onAuth]);
  const quick = !!(editId || startNew);
  const done = useCallback((saved) => { if (saved && onChanged) onChanged(); if (quick) onClose(); }, [quick, onChanged, onClose]);
  return (
    <div className="pos-overlay pos-quickmenu" role="dialog" aria-modal="true" aria-label={tab === 'stock' ? tr('Stock') : tr('Edit dishes')}>
      <div className="pos-quickmenu-box">
        <header className="pos-quickmenu-top">
          <strong><Icon name={tab === 'stock' ? 'layers' : 'receipt'} />{tab === 'stock' ? tr('Stock') : editId ? tr('Edit a dish') : startNew ? tr('A new dish') : tr('Menu')}</strong>
          <button type="button" className="btn btn-secondary tl-btn" onClick={() => { if (onChanged) onChanged(); onClose(); }}>{tr('Back to the till')}</button>
        </header>
        {err && <div className="error-banner" role="alert" onClick={() => setErr(null)}>{err}</div>}
        <div className="pos-quickmenu-body">
          {tab === 'stock'
            ? <StockTab token={token} pin="" onFail={fail} />
            : <MenuTab token={token} pin="" onFail={fail} editId={editId} startNew={startNew} onDone={quick ? done : (saved) => { if (saved && onChanged) onChanged(); }} canRemove={!!isManager} />}
        </div>
      </div>
    </div>
  );
}
