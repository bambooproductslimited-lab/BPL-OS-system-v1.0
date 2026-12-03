import { useEffect, useRef, useState } from 'react';
import { api } from '../api/client';
import { money } from '../lib/currency';
import { shareOrDownloadPdf } from '../lib/documentShare';
import { DOCUMENT_INTL_LOCALE, docTr, tr } from '../lib/i18n.jsx';
import { docCodeLabel } from '../lib/codeLabels.js';
import PrintLayer from './PrintLayer';
import './ReceiptPreview.css';
import './RefundReceiptPreview.css';

// The refund receipt — money given back to a tenant on one of Poki's bills
// (PokiBookingRefunds.jsx) or to a customer of Bamboo Products' (a credit
// note with a refund; both listed on the Receipts page). Like a payment's
// receipt (ReceiptPreview.jsx), printed or shared as a PDF, but headed by
// the company that billed the tenant, and the other way round: paid TO the
// tenant, with the bill before and after, how it went back, why, and lines
// for the tenant to sign for the money. The receipt is written in the
// company's document language (docTr); only the buttons follow the reader.
// creditNoteId: the refund's credit note (its number is the receipt's).
function fmtDate(iso) {
  if (!iso) return '—';
  const d = new Date(String(iso).length > 10 ? iso : iso + 'T00:00');
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(DOCUMENT_INTL_LOCALE, { day: '2-digit', month: 'short', year: 'numeric' });
}

export default function RefundReceiptPreview({ creditNoteId, onClose }) {
  const [r, setR] = useState(null);
  const [error, setError] = useState(null);
  const [sharing, setSharing] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    let alive = true;
    api.get('/receipts/refunds/' + creditNoteId).then((x) => alive && setR(x)).catch((e) => alive && setError(e.message));
    return () => { alive = false; };
  }, [creditNoteId]);

  async function share() {
    setSharing(true); setError(null);
    try {
      await shareOrDownloadPdf(ref.current, 'Refund-receipt-' + r.creditNo + '.pdf', docTr('Refund receipt {no}', { no: r.creditNo }), docTr('Refund receipt for {name}', { name: r.tenantName }));
    } catch (err) {
      if (err.name !== 'AbortError') setError(err.message || tr('Could not share this receipt.'));
    } finally { setSharing(false); }
  }

  const m = (n) => money(n, r.currency);
  const co = (r && r.company) || {};
  return (
    <PrintLayer onClose={onClose}>
      <div className="dialog-backdrop" onClick={onClose}>
        <div className="dialog receipt-preview rr" ref={ref} onClick={(e) => e.stopPropagation()}>
          {!r ? <p className="dk-muted">{error || tr('Loading…')}</p> : (
            <>
              <div className="receipt-preview-head">
                <div className="receipt-preview-brand">
                  <div>
                    <div className="receipt-preview-brand-name">{co.name}</div>
                    {co.subtitle && <div className="rr-sub">{co.subtitle}</div>}
                    <div className="receipt-preview-brand-address">
                      {co.address && <>{co.address}<br /></>}
                      {co.ghanaPostGps && <>{co.ghanaPostGps} (GhanaPostGPS)<br /></>}
                      {co.phone && <>{docTr('WhatsApp:')} {co.phone}<br /></>}
                      {co.email && <>{co.email}</>}
                    </div>
                  </div>
                </div>
                <div className="receipt-preview-headright">
                  <div className="receipt-preview-eyebrow rr-eyebrow">{docTr('Refund receipt')}</div>
                  <div className="receipt-preview-no">{r.creditNo}</div>
                  <div className="receipt-preview-date">{docTr('Date')} {fmtDate(r.date)}</div>
                </div>
              </div>
              <div>
                <div className="receipt-preview-eyebrow receipt-preview-eyebrow-block">{docTr('Paid to')}</div>
                <div className="receipt-preview-customer">{r.tenantName}</div>
                <div className="receipt-preview-address">{[r.tenantPhone, r.tenantAddress].filter(Boolean).join(' · ') || '—'}</div>
              </div>
              <div className="receipt-preview-grid">
                {r.bookingNo && <div>{docTr('Booking')} <strong>{r.bookingNo}</strong></div>}
                {r.unitCode && <div>{docTr('Unit')} <strong>{r.unitCode}{r.propertyName ? ' · ' + r.propertyName : ''}</strong></div>}
                <div>{docTr('Invoice')} <strong>{r.invoiceNo}</strong></div>
                <div>{docTr('Refund method')} <strong className="receipts-method">{r.method ? docCodeLabel(r.method) : '—'}</strong></div>
                <div>{docTr('Transaction reference')} <strong>{r.reference || '—'}</strong></div>
                <div>{docTr('Paid by')} <strong>{r.paidByName || '—'}</strong></div>
              </div>
              {r.reason && <div className="rr-why"><span className="receipt-preview-eyebrow receipt-preview-eyebrow-block">{docTr('For')}</span>{r.reason}</div>}
              <div className="receipt-preview-amounts">
                {r.taken > 0 && <div>{docTr('Invoice {no} charged', { no: r.invoiceNo })}   <strong>{m(r.chargedBefore)}</strong></div>}
                {r.taken > 0 && <div>{docTr('Taken off')}   <strong>− {m(r.taken)}</strong></div>}
                {r.taken > 0 && <div>{docTr('Invoice {no} now charges', { no: r.invoiceNo })}   <strong>{m(r.chargedAfter)}</strong></div>}
                <div className="receipt-preview-amount-received rr-amount">{docTr('Amount refunded')}   <strong>{m(r.refunded)}</strong></div>
              </div>
              <div className="rr-sign">
                <div><span className="rr-line" />{docTr('Received by {name}', { name: r.tenantName })}<small>{docTr('Signature and date')}</small></div>
                <div><span className="rr-line" />{docTr('Paid by {name}', { name: r.paidByName || co.name })}<small>{docTr('For {company}', { company: co.name })}</small></div>
              </div>
              {error && <div className="error-banner no-print">{error}</div>}
              <div className="dialog-actions no-print">
                <button type="button" className="btn btn-secondary" onClick={onClose}>{tr('Close')}</button>
                <button type="button" className="btn btn-secondary" onClick={() => window.print()}>{tr('Print')}</button>
                <button type="button" className="btn btn-primary" disabled={sharing} onClick={share}>{sharing ? tr('Preparing…') : tr('Share')}</button>
              </div>
            </>
          )}
        </div>
      </div>
    </PrintLayer>
  );
}
