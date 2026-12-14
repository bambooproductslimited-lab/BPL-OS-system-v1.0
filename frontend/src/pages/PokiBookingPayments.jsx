import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api/client';
import { Status, fmtDate } from '../components/DashKit';
import { money } from '../lib/currency';
import { codeLabel } from '../lib/codeLabels.js';
import { tr } from '../lib/i18n.jsx';

// The payments on a booking's bills, in the booking's window (Bookings):
// each with its bill, how it came in, its receipt and who took it. One
// recorded by mistake — rent marked paid that never came in, an amount typed
// twice, a payment on the wrong tenant — is reversed here, with why: it
// stays on record marked reversed, its receipt is cancelled, and the tenant
// owes it again (backend payments.service reverse,
// POST /poki/payments/:id/reverse). Money that really came in and goes
// back to the tenant is a refund (PokiBookingRefunds.jsx, below it).
// Rent and deposit, and the other charges (CAM, utilities, repairs), never
// in one list or one total: they are different bills, often in different
// currencies (backend pokiInvoices bookingPayments `group`).
const GROUPS = [['rent', () => tr('Rent and deposit')], ['charges', () => tr('Service charge, utilities and repairs')]];
function paidLine(rows) {
  const m = {};
  rows.filter((p) => !p.reversed && !p.refund).forEach((p) => { m[p.currency] = (m[p.currency] || 0) + p.amount; });
  const parts = Object.entries(m).map(([c, a]) => money(a, c));
  return parts.length ? tr('{amount} received', { amount: parts.join(' + ') }) : '';
}

export default function PokiBookingPayments({ bookingId, canManage, version, onReversed }) {
  const [list, setList] = useState(null);
  const [error, setError] = useState(null);
  const [rev, setRev] = useState(null); // the payment being reversed
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(null);

  const load = useCallback(() => api.get('/poki/bookings/' + bookingId + '/payments').then(setList).catch((e) => setError(e.message)), [bookingId]);
  useEffect(() => { setList(null); setRev(null); setDone(null); load(); }, [load]);
  // Something else changed the money (a refund): read it again.
  const first = useRef(true);
  useEffect(() => { if (first.current) { first.current = false; return; } load(); }, [version, load]);

  async function reverse(e) {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const r = await api.post('/poki/payments/' + rev.id + '/reverse', { reason });
      setRev(null); setReason('');
      setDone(tr('Reversed: {invoiceNo} has {amount} to pay again.', { invoiceNo: r.invoiceNo, amount: money(r.balanceDue, r.currency) }));
      await load();
      if (onReversed) onReversed(r);
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  }

  const live = (list || []).filter((p) => !p.reversed && !p.refund);
  return (
    <section className="pkpay" aria-labelledby={'pkpay-' + bookingId}>
      <h3 className="pkpay-title" id={'pkpay-' + bookingId}>{tr('Payments')} {live.length > 0 && <small>{live.length}</small>}</h3>
      {error && <p className="pkpay-error" role="alert">{error}</p>}
      {done && <p className="pkpay-done" role="status">↩ {done}</p>}
      {!list ? <p className="dk-muted tl-small">{tr('Loading…')}</p> : !list.length ? <p className="dk-muted tl-small">{tr('No payment recorded on this booking yet.')}</p> : (
        GROUPS.map(([key, title]) => ({ key, title, rows: list.filter((p) => (p.group || 'rent') === key) })).filter((g) => g.rows.length).map((g) => (
        <div key={g.key} className={'pkpay-group is-' + g.key}>
        <h4 className="pkpay-group-title">{g.title()} <small>{paidLine(g.rows)}</small></h4>
        <ul className="pkpay-list">
          {g.rows.map((p) => (
            <li key={p.id} className={'pkpay-row' + (p.reversed ? ' is-reversed' : '') + (p.refund ? ' is-refund' : '') + (rev && rev.id === p.id ? ' is-picked' : '')}>
              <div className="pkpay-line">
                <span className="pkpay-main">
                  <strong className="pkpay-amount">{money(p.amount, p.currency)}</strong>
                  <span className="dk-muted tl-small">{fmtDate(p.date)} · {codeLabel(p.method)}{p.reference ? ' · ' + p.reference : ''}{p.receivedByName ? ' · ' + tr('taken by {name}', { name: p.receivedByName }) : ''}</span>
                  <span className="dk-muted tl-small">{codeLabel(p.docKind)} {p.invoiceNo}{p.receiptNo ? ' · ' + tr('receipt {no}', { no: p.receiptNo }) + (p.receiptCancelled ? ' (' + tr('cancelled') + ')' : '') : ''}</span>
                </span>
                <span className="pkpay-side">
                  {p.reversed ? <Status tone="bad">{tr('Reversed')}</Status> : <Status tone="good">{tr('Received')}</Status>}
                  {canManage && p.canReverse && !(rev && rev.id === p.id) && (
                    <button type="button" className="btn btn-secondary pkpay-btn" onClick={() => { setRev(p); setReason(''); setDone(null); setError(null); }}>↩ {tr('Reverse…')}</button>
                  )}
                </span>
              </div>
              {p.reversed && (
                <p className="pkpay-why">{tr('Reversed {date} by {name}: {reason}', { date: fmtDate(p.reversed.at), name: p.reversed.byName || '—', reason: p.reversed.reason })}</p>
              )}
              {rev && rev.id === p.id && (
                <form className="pkpay-confirm" onSubmit={reverse}>
                  <p>{tr('Reverse the {amount} of {date}? Do this only if the money never came in — recorded by mistake, twice, or on the wrong tenant.', { amount: money(p.amount, p.currency), date: fmtDate(p.date) })}</p>
                  <ul>
                    <li>{tr('{invoiceNo} owes {amount} again, and the tenant shows as owing it.', { invoiceNo: p.invoiceNo, amount: money(p.amount, p.currency) })}</li>
                    {p.receiptNo && <li>{tr('Receipt {no} is cancelled.', { no: p.receiptNo })}</li>}
                    <li>{tr('The payment stays on record, marked reversed, with your name and why; that day\'s takings come out {amount} less.', { amount: money(p.amount, p.currency) })}</li>
                  </ul>
                  <label className="field">
                    <span>{tr('Why is it reversed?')}</span>
                    <input className="input" value={reason} maxLength={300} required autoFocus placeholder={tr('e.g. Marked paid by mistake — the tenant has not paid yet')} onChange={(e) => setReason(e.target.value)} />
                  </label>
                  <div className="pkpay-confirm-acts">
                    <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setRev(null)}>{tr('Cancel')}</button>
                    <button type="submit" className="btn btn-danger" disabled={busy || !reason.trim()}>{busy ? tr('Reversing…') : tr('Reverse the payment')}</button>
                  </div>
                </form>
              )}
            </li>
          ))}
        </ul>
        </div>
        ))
      )}
    </section>
  );
}
