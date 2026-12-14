import { useState } from 'react';
import DocItemsEditor from './DocItemsEditor';
import DocPreview from './DocPreview';
import PayMethodsSwitch from './PayMethodsSwitch';
import { payShown } from '../lib/payMethods';
import { money } from '../lib/currency';
import { adjustmentRows, taxBreakdown, taxLabel } from '../lib/docItems';
import { groupPackageItems } from '../lib/packages';
import { tr, docTr, msg } from '../lib/i18n.jsx';
import './DocWizard.css';
import { docCodeLabel } from '../lib/codeLabels.js';
import { linesForOption, optionLetter } from '../lib/docOptions';

// Shared 3-step create flow for Quotations/Estimates/Invoices, modeled on
// Square's own "Details -> Estimate/Invoice -> Finish & update" wizard
// (screenshots the user supplied). Each page still owns its document-
// specific fields (customer, title, valid-until/due-date — passed in as
// `detailsSlot`) and its own submit call; this component only owns the
// steps/navigation shell, the items editor (already carries reorder +
// doc-level discount + shipping/service-charge, see DocItemsEditor.jsx),
// and a lightweight recap on the last step. Sharing (link/WhatsApp) only
// makes sense for a document that already exists, so it lives on the
// existing Preview dialog (DocPreview.jsx) instead of in here — this
// wizard's last step is "review, then create."

const STEPS = [msg('Details'), msg('Items & pricing'), msg('Finish')];

export default function DocWizard({
  title, docKind, detailsSlot, message, onMessageChange, messageLabel,
  items, onItemsChange, catalogOptions, stockProducts, currency,
  docDiscount, onDocDiscountChange, docTaxRate, onDocTaxRateChange, docTaxComponents, onDocTaxComponentsChange,
  paymentSchedule, onPaymentScheduleChange, options, onOptionsChange,
  recapBlocks, submitLabel, saving, error, onSubmit, onClose, bankDetails, paySetUp, payMethods, onPayMethodsChange
}) {
  const [step, setStep] = useState(0);
  const [previewOpen, setPreviewOpen] = useState(false);
  // A quotation's options: the totals shown are the first option's, as
  // the server keeps them, and each option's on the last step.
  const opts = options || [];
  const optName = (o) => o.name || tr('Option {letter}', { letter: optionLetter(o.key) });
  const totals = computeRecapTotals(opts.length ? linesForOption(items, opts[0].key) : items, docDiscount, docTaxRate);
  // The document's figures as the server will keep them, for its tax lines
  // (VAT, NHIL, GETFund each on its own) on the recap and the preview.
  const asSaved = { ...totals, taxRate: docTaxRate, taxComponents: docTaxComponents || [], discount: docDiscount };
  const taxes = taxBreakdown(asSaved);
  const adjust = adjustmentRows(asSaved, currency);

  async function handleSubmit(e) {
    e.preventDefault();
    await onSubmit();
  }

  // Draft preview — before anything's been created, so there's no real
  // document id to attach a share link/WhatsApp send to (DocPreview only
  // shows that Communication section when documentType+documentId are
  // both passed, which they deliberately aren't here).
  const customerName = (recapBlocks && recapBlocks[0] && recapBlocks[0].value) || '';
  const secondBlock = (recapBlocks && recapBlocks[1]) || null;
  const kindLabel = docKind ? docCodeLabel(docKind) : docTr('Document');
  const previewItems = groupPackageItems(opts.length ? items.map((it) => (it.optionKey ? { ...it, description: '[' + optName(opts.find((o) => o.key === it.optionKey) || { key: it.optionKey }) + '] ' + it.description } : it)) : items, currency);
  const previewSchedule = (paymentSchedule || []).filter((r) => Number(r.value) > 0).map((r) => ({
    label: r.label || docTr('Installment'),
    dueDate: r.dueDate || '—',
    amount: money(r.type === 'fixed' ? Number(r.value) || 0 : (totals.grandTotal * (Number(r.value) || 0)) / 100, currency)
  }));

  return (
    <>
    <div className="dialog-backdrop" onClick={onClose}>
      <form className="dialog docwizard" onClick={(e) => e.stopPropagation()} onSubmit={step === STEPS.length - 1 ? handleSubmit : (e) => e.preventDefault()}>
        <h2 className="docwizard-title">{title}</h2>
        <div className="docwizard-steps">
          {STEPS.map((label, i) => (
            <button
              type="button" key={label}
              className={'docwizard-step' + (i === step ? ' docwizard-step-active' : '') + (i < step ? ' docwizard-step-done' : '')}
              onClick={() => setStep(i)}
            >
              <span className="docwizard-step-num">{i + 1}</span>{tr(label)}
            </button>
          ))}
        </div>

        {error && <div className="error-banner">{error}</div>}

        {step === 0 && (
          <div className="docwizard-panel">
            {detailsSlot}
            <div className="field">
              <label>{messageLabel || tr('Message to customer')}</label>
              <textarea className="input" rows={3} value={message} onChange={(e) => onMessageChange(e.target.value)} placeholder={tr('We look forward to working with you.')} />
            </div>
          </div>
        )}

        {step === 1 && (
          <div className="docwizard-panel">
            <DocItemsEditor
              items={items} onChange={onItemsChange} catalogOptions={catalogOptions} currency={currency}
              stockProducts={stockProducts} stockMode={docKind === 'invoice' ? 'invoice' : 'plan'}
              docDiscount={docDiscount} onDocDiscountChange={onDocDiscountChange}
              docTaxRate={docTaxRate} onDocTaxRateChange={onDocTaxRateChange}
              docTaxComponents={docTaxComponents} onDocTaxComponentsChange={onDocTaxComponentsChange}
              paymentSchedule={paymentSchedule} onPaymentScheduleChange={onPaymentScheduleChange}
              options={options} onOptionsChange={onOptionsChange}
            />
          </div>
        )}

        {step === 2 && (
          <div className="docwizard-panel">
            <div className="docwizard-recap">
              {(recapBlocks || []).map((b, i) => (
                <div className="docwizard-recap-row" key={i}><span>{b.label}</span><span>{b.value}</span></div>
              ))}
              <div className="docwizard-recap-row"><span>{tr('Items')}</span><span>{items.length}</span></div>
              <div className="docwizard-recap-row"><span>{tr('Subtotal')}</span><span>{money(totals.subtotal, currency)}</span></div>
              <div className="docwizard-recap-row"><span>{tr('Discount')}</span><span>{money(totals.discountTotal, currency)}</span></div>
              {taxes.length ? taxes.map((t, i) => (
                <div className="docwizard-recap-row" key={'tax' + i}><span>{taxLabel(t)}</span><span>{money(t.amount, currency)}</span></div>
              )) : <div className="docwizard-recap-row"><span>{tr('Tax')}</span><span>{money(totals.taxTotal, currency)}</span></div>}
              {opts.length ? opts.map((o) => (
                <div className="docwizard-recap-row docwizard-recap-total" key={o.key}><span>{optionLetter(o.key)} · {optName(o)}</span><span>{money(computeRecapTotals(linesForOption(items, o.key), docDiscount, docTaxRate).grandTotal, currency)}</span></div>
              )) : <div className="docwizard-recap-row docwizard-recap-total"><span>{tr('Total')}</span><span>{money(totals.grandTotal, currency)}</span></div>}
              {message && <div className="docwizard-recap-message">"{message}"</div>}
            </div>
            {previewSchedule.length > 0 && (
              <div className="docwizard-recap">
                <div className="docwizard-recap-row"><span><strong>{tr('Payment schedule')}</strong></span><span></span></div>
                {previewSchedule.map((row, i) => (
                  <div className="docwizard-recap-row" key={i}><span>{tr('{label} — due {dueDate}', { label: row.label, dueDate: row.dueDate })}</span><span>{row.amount}</span></div>
                ))}
              </div>
            )}
            {onPayMethodsChange && <PayMethodsSwitch setUp={paySetUp} value={payMethods} onChange={onPayMethodsChange} />}
            <p className="docwizard-recap-hint">{tr('You can generate a share link or send this by WhatsApp once it\'s created — open it from the list and click Preview.')}</p>
          </div>
        )}

        <div className="dialog-actions docwizard-actions">
          <div className="docwizard-actions-left">
            <button type="button" className="btn btn-secondary" onClick={onClose}>{tr('Cancel')}</button>
            <button type="button" className="btn btn-secondary" onClick={() => setPreviewOpen(true)}>{tr('Preview')}</button>
          </div>
          <div className="docwizard-actions-right">
            {step > 0 && <button type="button" className="btn btn-secondary" onClick={() => setStep(step - 1)}>{tr('Back')}</button>}
            {step < STEPS.length - 1 && <button type="button" className="btn btn-primary" onClick={() => setStep(step + 1)}>{tr('Next')}</button>}
            {step === STEPS.length - 1 && <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? tr('Saving…') : submitLabel}</button>}
          </div>
        </div>
      </form>
    </div>

    {previewOpen && (
      <DocPreview
        docLabel={title}
        dateLabel={docTr('Status')}
        dateValue={docTr('Draft — not yet created')}
        heading={customerName ? docTr('{kind} for {name}', { kind: kindLabel, name: customerName }) : kindLabel}
        subHeading={secondBlock ? secondBlock.label + ': ' + secondBlock.value : ''}
        blocks={[
          { title: docTr('Customer'), lines: [customerName || '—'] },
          { title: docTr('{kind} Details', { kind: kindLabel }), lines: [items.length === 1 ? docTr('1 item') : docTr('{n} items', { n: items.length }), money(totals.grandTotal, currency)] },
          secondBlock ? { title: secondBlock.label, lines: [secondBlock.value] } : { title: '', lines: [] }
        ]}
        items={previewItems}
        subtotal={money(totals.subtotal, currency)}
        discountRows={opts.length ? [] : adjust.discountRows}
        taxRows={opts.length ? [] : adjust.taxRows}
        totalLabel={docTr('Grand Total')}
        total={money(totals.grandTotal, currency)}
        notesLabel={messageLabel || docTr('Message to customer')}
        notesValue={message}
        paymentSchedule={previewSchedule}
        bankDetails={payMethods ? payShown(bankDetails, payMethods) : bankDetails}
        onClose={() => setPreviewOpen(false)}
      />
    )}
    </>
  );
}

// Local mirror of DocItemsEditor's computeDocTotals, kept private to this
// file so the recap step doesn't need to import a named export just for
// this one summary.
function computeRecapTotals(items, docDiscount, docTaxRate) {
  let subtotal = 0, discountTotal = 0, taxTotal = 0;
  items.forEach((it) => {
    const qty = Number(it.qty) || 0, price = Number(it.unitPrice) || 0;
    const line = qty * price;
    const disc = it.discountType === 'percent' ? (line * (Number(it.discount) || 0)) / 100 : Number(it.discount) || 0;
    const afterDisc = Math.max(0, line - disc);
    const tax = (afterDisc * (Number(it.taxRate) || 0)) / 100;
    subtotal += line; discountTotal += disc; taxTotal += tax;
  });
  let docDiscountAmt = 0;
  if (docDiscount && docDiscount.value) docDiscountAmt = docDiscount.type === 'percent' ? ((subtotal - discountTotal) * docDiscount.value) / 100 : Number(docDiscount.value) || 0;
  discountTotal += docDiscountAmt;
  const docTaxAmt = docTaxRate ? (Math.max(0, subtotal - discountTotal) * (Number(docTaxRate) || 0)) / 100 : 0;
  taxTotal += docTaxAmt;
  const grandTotal = Math.max(0, subtotal - discountTotal) + taxTotal;
  return { subtotal, discountTotal, taxTotal, grandTotal };
}
