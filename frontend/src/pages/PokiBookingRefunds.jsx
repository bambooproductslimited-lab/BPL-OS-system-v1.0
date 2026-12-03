import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api/client';
import { Status, fmtDate } from '../components/DashKit';
import { money } from '../lib/currency';
import { codeLabel } from '../lib/codeLabels.js';
import { tr } from '../lib/i18n.jsx';
import RefundReceiptPreview from '../components/RefundReceiptPreview';

// The refunds on a booking, in its window (Bookings), under its payments:
// money that did come in going back to the tenant. Each one with its bill,
// how much was taken off the bill and how much paid back, how, when, why
// and by whom; and the deposit given back at the end of the tenancy.
// Refund… gives money back for one of two reasons, said up front:
//  · charging them less — leaving early, a price agreed down, charged too
//    much: the amount comes off the bill and is paid back;
//  · they paid more than the bill: the extra is paid back, the bill stays.
// The form says before saving what the bill and the tenant end up at. Made
// as a credit note on the bill (POST /poki/invoices/:id/credit-notes,
// backend creditNotes.service), so the invoice, the receipts and the money
// always agree. Money that never came in is reversed instead (Payments).
// Each refund has its receipt for the tenant, to print or share
// (components/RefundReceiptPreview.jsx); it opens by itself once a refund
// is made, ready to print and sign.
const METHODS = ['mobile_money', 'cash', 'bank_transfer', 'card', 'cheque'];
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

export default function PokiBookingRefunds({ booking, canManage, version, onRefunded }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [form, setForm] = useState(null); // { invoiceId, why: 'charge' | 'over', amount, method, reference, reason }
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(null);
  const [receiptFor, setReceiptFor] = useState(null); // the credit note whose refund receipt is open
  const first = useRef(true);

  const load = useCallback(() => api.get('/poki/bookings/' + booking.id + '/refunds').then(setData).catch((e) => setError(e.message)), [booking.id]);
  useEffect(() => { setData(null); setForm(null); setDone(null); load(); }, [load]);
  // Something else changed the money (a payment reversed): read it again.
  useEffect(() => { if (first.current) { first.current = false; return; } load(); }, [version, load]);

  const bills = data ? data.bills.filter((b) => b.amountPaid > 0) : [];
  const bill = form ? bills.find((b) => b.id === form.invoiceId) : null;
  const cur = (bill && bill.currency) || booking.currency;
  const m = (n) => money(n, cur);

  function open() {
    const rent = bills.find((b) => b.docKind === 'rent') || bills[0];
    setForm({ invoiceId: rent.id, why: rent.overpaid > 0 ? 'over' : 'charge', amount: '', method: 'mobile_money', reference: '', reason: '' });
    setDone(null); setError(null);
  }
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  // What this refund does to the bill, worked out before it is saved.
  let plan = null;
  if (form && bill) {
    const x = r2(form.amount);
    if (form.why === 'charge') {
      const left = r2(bill.creditable - x);
      const back = Math.max(0, Math.min(x, r2(bill.amountPaid - left)));
      plan = { credit: x, refund: back, max: bill.creditable, billAfter: left, owedNow: bill.balanceDue, cleared: r2(x - back) };
    } else {
      plan = { credit: 0, refund: Math.min(x, bill.overpaid), max: bill.overpaid, billAfter: bill.creditable, owedNow: 0, cleared: 0 };
    }
    plan.tooMuch = x > plan.max + 0.005;
  }

  async function save(e) {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const res = await api.post('/poki/invoices/' + bill.id + '/credit-notes', {
        amount: plan.credit, refundAmount: plan.refund, refundMethod: plan.refund > 0 ? form.method : undefined,
        refundReference: form.reference, reason: form.reason
      });
      setForm(null);
      setDone(res.creditNote.refundAmount > 0
        ? tr('{amount} refunded to the tenant ({creditNo}).', { amount: m(res.creditNote.refundAmount), creditNo: res.creditNote.creditNo })
        : tr('{amount} taken off {invoiceNo} ({creditNo}).', { amount: m(res.creditNote.amount), invoiceNo: bill.invoiceNo, creditNo: res.creditNote.creditNo }));
      await load();
      if (res.creditNote.refundAmount > 0) setReceiptFor(res.creditNote.id);
      if (onRefunded) onRefunded(res);
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  }

  const refunds = data ? data.refunds : [];
  const backTotal = refunds.reduce((s, r) => s + r.refunded, 0) + (booking.depositRefunded || 0);
  const hasAny = refunds.length > 0 || booking.depositRefunded > 0;
  const canSave = form && bill && !busy && form.reason.trim() && plan && !plan.tooMuch && (plan.credit > 0 || plan.refund > 0);

  return (
    <section className="pkpay pkref" aria-labelledby={'pkref-' + booking.id}>
      <div className="pkref-head">
        <h3 className="pkpay-title" id={'pkref-' + booking.id}>{tr('Refunds')} {backTotal > 0 && <small>{tr('{amount} given back', { amount: money(backTotal, booking.currency) })}</small>}</h3>
        {canManage && data && bills.length > 0 && !form && <button type="button" className="btn btn-secondary pkpay-btn" onClick={open}>↩ {tr('Refund…')}</button>}
      </div>
      {error && <p className="pkpay-error" role="alert">{error}</p>}
      {done && <p className="pkpay-done" role="status">✓ {done}</p>}
      {!data ? <p className="dk-muted tl-small">{tr('Loading…')}</p> : !hasAny && !form ? (
        <p className="dk-muted tl-small">{bills.length ? tr('No refund made on this booking.') : tr('No refund made on this booking. Money can be given back once something is paid.')}</p>
      ) : (
        <ul className="pkpay-list">
          {refunds.map((r) => (
            <li key={r.id} className="pkpay-row is-refund-row">
              <div className="pkpay-line">
                <span className="pkpay-main">
                  <strong className="pkpay-amount">{r.refunded > 0 ? money(r.refunded, r.currency) : money(r.taken, r.currency)}</strong>
                  <span className="dk-muted tl-small">{fmtDate(r.date)}{r.method ? ' · ' + codeLabel(r.method) : ''}{r.reference ? ' · ' + r.reference : ''}{r.byName ? ' · ' + tr('by {name}', { name: r.byName }) : ''}</span>
                  <span className="dk-muted tl-small">{codeLabel(r.docKind)} {r.invoiceNo} · {r.creditNo}{r.taken > 0 ? ' · ' + tr('{amount} taken off the bill', { amount: money(r.taken, r.currency) }) : ''}</span>
                </span>
                <span className="pkpay-side">
                  {r.refunded > 0 ? <Status tone="info">{tr('Paid back')}</Status> : <Status tone="muted">{tr('Charged less')}</Status>}
                  {r.refunded > 0 && <button type="button" className="btn btn-secondary pkpay-btn" onClick={() => setReceiptFor(r.id)}>🧾 {tr('Receipt')}</button>}
                </span>
              </div>
              {r.reason && <p className="pkref-why">{r.reason}</p>}
            </li>
          ))}
          {booking.depositRefunded > 0 && (
            <li className="pkpay-row is-refund-row">
              <div className="pkpay-line">
                <span className="pkpay-main">
                  <strong className="pkpay-amount">{money(booking.depositRefunded, booking.currency)}</strong>
                  <span className="dk-muted tl-small">{booking.depositRefundedOn ? fmtDate(booking.depositRefundedOn) : ''}</span>
                </span>
                <span className="pkpay-side"><Status tone="info">{tr('Deposit returned')}</Status></span>
              </div>
              {booking.depositNotes && <p className="pkref-why">{booking.depositNotes}</p>}
            </li>
          )}
        </ul>
      )}

      {receiptFor && <RefundReceiptPreview creditNoteId={receiptFor} onClose={() => setReceiptFor(null)} />}
      {form && bill && (
        <form className="pkpay-confirm pkref-form" onSubmit={save}>
          <p>{tr('Give money back to {tenant}', { tenant: booking.tenantName })}</p>
          {bills.length > 1 && (
            <label className="field">
              <span>{tr('From which bill?')}</span>
              <select className="input" value={form.invoiceId} onChange={(e) => { const b = bills.find((x) => x.id === e.target.value); setForm((f) => ({ ...f, invoiceId: b.id, why: f.why === 'over' && !(b.overpaid > 0) ? 'charge' : f.why })); }}>
                {bills.map((b) => <option key={b.id} value={b.id}>{codeLabel(b.docKind)} {b.invoiceNo} · {tr('paid {paid} of {total}', { paid: money(b.amountPaid, b.currency), total: money(b.creditable, b.currency) })}</option>)}
              </select>
            </label>
          )}
          <fieldset className="pkref-why-pick">
            <legend>{tr('What is it for?')}</legend>
            <label className={form.why === 'charge' ? 'is-on' : ''}>
              <input type="radio" name="pkref-why" checked={form.why === 'charge'} onChange={() => setForm((f) => ({ ...f, why: 'charge' }))} />
              <span><strong>{tr('Charging them less')}</strong><small>{tr('Leaving early, a price agreed down, charged too much: the amount comes off {invoiceNo} and is paid back.', { invoiceNo: bill.invoiceNo })}</small></span>
            </label>
            <label className={(form.why === 'over' ? 'is-on' : '') + (bill.overpaid > 0 ? '' : ' is-off')}>
              <input type="radio" name="pkref-why" disabled={!(bill.overpaid > 0)} checked={form.why === 'over'} onChange={() => setForm((f) => ({ ...f, why: 'over' }))} />
              <span><strong>{tr('They paid more than the bill')}</strong><small>{bill.overpaid > 0 ? tr('{amount} was paid over what {invoiceNo} charges: give it back; the bill stays as it is.', { amount: m(bill.overpaid), invoiceNo: bill.invoiceNo }) : tr('Nothing was paid over what {invoiceNo} charges.', { invoiceNo: bill.invoiceNo })}</small></span>
            </label>
          </fieldset>
          <div className="pkref-grid">
            <label className="field">
              <span>{form.why === 'charge' ? tr('Amount to take off and give back') : tr('Amount to give back')}</span>
              <input className="input" type="number" min="0" step="0.01" value={form.amount} onChange={set('amount')} required autoFocus placeholder="0.00" />
              <small className={plan && plan.tooMuch ? 'pkref-bad' : 'dk-muted'}>{tr('Up to {amount}.', { amount: m(plan ? plan.max : 0) })}</small>
            </label>
            <label className="field">
              <span>{tr('Paid back by')}</span>
              <select className="input" value={form.method} onChange={set('method')}>
                {METHODS.map((k) => <option key={k} value={k}>{codeLabel(k)}</option>)}
              </select>
            </label>
            <label className="field">
              <span>{tr('Reference (optional)')}</span>
              <input className="input" value={form.reference} maxLength={120} onChange={set('reference')} placeholder={tr('e.g. the MoMo transaction ID')} />
            </label>
          </div>
          <label className="field">
            <span>{tr('Why?')}</span>
            <input className="input" value={form.reason} maxLength={300} required onChange={set('reason')} placeholder={tr('e.g. Leaving on 15 March: 2 months of rent not used')} />
          </label>
          {plan && r2(form.amount) > 0 && !plan.tooMuch && (
            <ul className="pkref-plan" aria-live="polite">
              {form.why === 'charge' && <li>{tr('{invoiceNo} charges {from} → {to}.', { invoiceNo: bill.invoiceNo, from: m(bill.creditable), to: m(plan.billAfter) })}</li>}
              {plan.refund > 0 && <li><strong>{tr('{amount} is paid back to the tenant by {method}.', { amount: m(plan.refund), method: codeLabel(form.method).toLowerCase() })}</strong></li>}
              {form.why === 'charge' && plan.cleared > 0.005 && <li>{plan.refund > 0
                ? tr('They still owed {owed} on it: {amount} of this clears that, so only {back} goes back.', { owed: m(plan.owedNow), amount: m(plan.cleared), back: m(plan.refund) })
                : tr('They still owed {owed} on it: this only lowers what they owe; nothing is paid back.', { owed: m(plan.owedNow) })}</li>}
              <li>{tr('A credit note is made and kept with the bill.')}</li>
              {plan.refund > 0 && <li>{tr('Then the refund receipt opens, ready to print for the tenant to sign.')}</li>}
            </ul>
          )}
          <div className="pkpay-confirm-acts">
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setForm(null)}>{tr('Cancel')}</button>
            <button type="submit" className="btn btn-primary" disabled={!canSave}>{busy ? tr('Saving…') : plan && plan.refund > 0 ? tr('Refund {amount}', { amount: m(plan.refund) }) : tr('Take it off the bill')}</button>
          </div>
        </form>
      )}
    </section>
  );
}
