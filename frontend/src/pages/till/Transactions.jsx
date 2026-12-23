import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../../components/DashKit';
import SearchInput from '../../components/SearchInput';
import { posFetch } from '../../lib/posApi';
import { money } from '../../lib/currency';
import { activeIntlLocale, tr } from '../../lib/i18n.jsx';
import { CURRENCY_LABEL, MethodGlyph, fulfillmentName, methodName } from './tillShared';
import { payName } from './tillOther';
import { RefundDialog } from '../TillMoney';
import './transactions.css';

// The till's Transactions screen, like Square's: every sale and refund,
// newest first, by day, searched by dish, order, table or customer; a tap
// shows it on the right with its dishes and how it was paid, to print its
// receipt again or refund it. Opened straight from the till's top bar, no
// manager PIN (backend restaurantTillAccess transactions: a cashier sees
// the last 31 days, a manager any).
function dayKey(iso) { const d = new Date(iso); return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); }
function dayTitle(iso) {
  const d = new Date(iso);
  const words = d.toLocaleDateString(activeIntlLocale(), { day: 'numeric', month: 'long' });
  const today = new Date(); const y = new Date(Date.now() - 86400000);
  if (dayKey(iso) === dayKey(today.toISOString())) return tr('Today, {date}', { date: words });
  if (dayKey(iso) === dayKey(y.toISOString())) return tr('Yesterday, {date}', { date: words });
  return d.toLocaleDateString(activeIntlLocale(), { weekday: 'long', day: 'numeric', month: 'long' });
}
const timeOf = (iso) => new Date(iso).toLocaleTimeString(activeIntlLocale(), { hour: 'numeric', minute: '2-digit' });
function dishesWords(r) { return r.items.map((i) => (i.qty > 1 ? i.qty + '× ' : '') + i.name).join(', '); }

// refund: { can, why } from the till (null: this role does not refund); onReceipt(orderId): the till shows and prints it.
export default function Transactions({ token, onClose, onReceipt, onTicket, refund, onAuth }) {
  const [q, setQ] = useState('');
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [pick, setPick] = useState(null); // the transaction shown on the right
  const [refundId, setRefundId] = useState(null);
  const [reload, setReload] = useState(0);
  // The till gives a new onAuth on each of its redraws (its clock, the
  // kitchen's count): kept aside so a redraw does not start the list again.
  const authRef = useRef(onAuth);
  authRef.current = onAuth;
  useEffect(() => {
    let live = true;
    const t = setTimeout(async () => {
      try {
        const d = await posFetch('POST', '/pos/transactions', token, { q: q.trim() || undefined });
        if (!live) return;
        setData(d); setError(null);
        setPick((p) => (p && d.rows.find((r) => r.id === p.id)) || null);
      } catch (err) { if (live) { if (err.status === 401 && authRef.current) authRef.current(); else setError(err.message); } }
    }, q ? 300 : 0);
    return () => { live = false; clearTimeout(t); };
  }, [token, q, reload]);
  async function more() {
    setBusy(true);
    try {
      const d = await posFetch('POST', '/pos/transactions', token, { q: q.trim() || undefined, offset: data.rows.length });
      setData({ ...data, rows: data.rows.concat(d.rows), more: d.more });
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  }
  const days = useMemo(() => {
    const out = [];
    (data ? data.rows : []).forEach((r) => {
      const k = dayKey(r.at);
      if (!out.length || out[out.length - 1].key !== k) out.push({ key: k, title: dayTitle(r.at), rows: [] });
      out[out.length - 1].rows.push(r);
    });
    return out;
  }, [data]);

  const r = pick;
  return (
    <div className="txn" role="dialog" aria-modal="true" aria-label={tr('Transactions')}>
      <aside className="txn-list">
        <header className="txn-head">
          <button type="button" className="txn-back" onClick={onClose} aria-label={tr('Back to the till')}>‹ {tr('Till')}</button>
          <h2>{tr('Transactions')}</h2>
        </header>
        <div className="txn-search"><SearchInput value={q} onChange={setQ} placeholder={tr('Search')} /></div>
        <div className="txn-scroll">
          {error && <p className="txn-error" role="alert">{error}</p>}
          {!data && !error && <p className="dk-muted txn-pad">{tr('Loading…')}</p>}
          {data && !data.rows.length && <p className="dk-muted txn-pad">{q ? tr('No transaction matches.') : tr('No transactions yet.')}</p>}
          {days.map((d) => (
            <section key={d.key}>
              <h3 className="txn-day">{d.title}</h3>
              {d.rows.map((x) => (
                <button key={x.kind + x.id} type="button" className={'txn-row' + (pick && pick.id === x.id ? ' is-on' : '') + (x.kind === 'refund' ? ' is-refund' : '') + (x.status === 'voided' ? ' is-void' : '')} onClick={() => setPick(x)}>
                  <span className="txn-ico" aria-hidden="true">{x.kind === 'refund' ? <Icon name="void" /> : <MethodGlyph method={x.payments && x.payments.length > 1 ? 'split' : x.method} />}</span>
                  <span className="txn-main">
                    <b>{money(x.total)}{x.kind === 'sale' && x.refunded > 0 && <em>{tr('refunded {amount}', { amount: money(x.refunded) })}</em>}{x.status === 'voided' && <em>{tr('Voided')}</em>}</b>
                    <small>{x.kind === 'refund' ? tr('Refund') + ' · ' : ''}{dishesWords(x) || x.table || x.customer || ('#' + x.orderNo)}</small>
                  </span>
                  <span className="txn-time">{timeOf(x.at)}</span>
                </button>
              ))}
            </section>
          ))}
          {data && data.more && <button type="button" className="btn btn-secondary txn-more" disabled={busy} onClick={more}>{busy ? tr('Loading…') : tr('Show more')}</button>}
          {data && data.from && !q && !data.more && <p className="dk-muted txn-pad tl-small">{tr('Shown from {date}. Older ones are in Till settings → Sales.', { date: new Date(data.from + 'T12:00:00').toLocaleDateString(activeIntlLocale(), { day: 'numeric', month: 'long' }) })}</p>}
        </div>
      </aside>
      <main className="txn-detail">
        {!r ? (
          <div className="txn-none"><Icon name="receipt" /><p>{tr('Tap a transaction to see it.')}</p></div>
        ) : (
          <div className="txn-card">
            <p className="txn-big">{money(r.total)}</p>
            <p className="dk-muted">{new Date(r.at).toLocaleString(activeIntlLocale(), { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })} · #{r.orderNo}</p>
            <ul className="txn-facts">
              {r.kind === 'refund' && <li><span>{tr('Refund')}</span><b>{methodName(r.method)}{r.reason ? ' · ' + r.reason : ''}</b></li>}
              {r.fulfillment && <li><span>{tr('Order type')}</span><b>{fulfillmentName(r.fulfillment)}</b></li>}
              {r.table && <li><span>{tr('Table or name')}</span><b>{r.table}</b></li>}
              {r.customer && r.customer !== r.table && <li><span>{tr('Customer')}</span><b>{r.customer}</b></li>}
              {r.waiter && <li><span>{tr('Waiter')}</span><b>{r.waiter}</b></li>}
              {r.cashier && <li><span>{tr('Cashier')}</span><b>{r.cashier}</b></li>}
              {r.source === 'square' && <li><span>{tr('Taken on')}</span><b>Square</b></li>}
              {r.approvedBy && <li><span>{tr('Approved by')}</span><b>{r.approvedBy}</b></li>}
            </ul>
            <h4>{tr('Dishes')}</h4>
            <ul className="txn-items">
              {r.items.map((i, k) => <li key={k}><span><b>{i.qty}×</b> {i.name}{i.note ? <small>{i.note}</small> : null}</span><span>{money(i.lineTotal)}</span></li>)}
            </ul>
            {r.kind === 'sale' && (
              <>
                <h4>{tr('Paid by')}</h4>
                <ul className="txn-items">
                  {r.payments.map((p, k) => <li key={k}><span>{payName(p)}{p.currency && p.currency !== 'GHS' ? ' · ' + CURRENCY_LABEL[p.currency] + ' ' + Number(p.foreignAmount).toFixed(2) : ''}</span><span>{money(p.amount)}</span></li>)}
                </ul>
                <div className="txn-actions">
                  {onReceipt && r.status !== 'voided' && r.source !== 'square' && <button type="button" className="btn btn-primary" onClick={() => onReceipt(r.id)}>🧾 {tr('Receipt')}</button>}
                  {onTicket && r.status !== 'voided' && r.items.length > 0 && <button type="button" className="btn btn-secondary" onClick={() => onTicket(r)}>🖨 {tr('Reprint Ticket')}</button>}
                  {refund && r.status !== 'voided' && r.source !== 'square' && r.refunded < r.total && (
                    <button type="button" className="btn btn-secondary" disabled={!refund.can} title={refund.why || ''} onClick={() => setRefundId(r.id)}>{tr('Refund')}</button>
                  )}
                </div>
                {refund && !refund.can && <p className="dk-muted tl-small">{refund.why}</p>}
                {r.source === 'square' && r.status !== 'voided' && <p className="dk-muted tl-small">{tr('This sale was taken on Square: its receipt and any refund are done in Square.')}</p>}
              </>
            )}
          </div>
        )}
      </main>
      {refundId && (
        <RefundDialog token={token} startWith={refundId} onClose={() => setRefundId(null)}
          onShowReceipt={() => setRefundId(null)} onChanged={() => setReload((n) => n + 1)} onAuth={onAuth || (() => {})} />
      )}
    </div>
  );
}
