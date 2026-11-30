import { docTr } from '../lib/i18n.jsx';

// The bank account to pay into, boxed at the foot of every Bamboo Products
// invoice — the preview and print (DocPreview), the page behind a share link
// (SharePage) and the emailed PDF (backend documentPdf.service.js bankBox),
// all from Billing settings → How clients pay (commercialSettings
// bankDetailsFor). The account on the left, the bank on the right, as on the
// bank's own confirmation letter. Only what is filled in shows.
const ACCOUNT = [['accountName', 'Account name'], ['accountNumber', 'Account number'], ['accountType', 'Account type']];
const BANK = [['bankName', 'Bank'], ['branch', 'Branch'], ['swift', 'SWIFT code'], ['sortCode', 'Sort code'], ['bankAddress', 'Bank address']];

export default function InvoiceBankBox({ details }) {
  if (!details) return null;
  const pick = (spec) => spec.filter(([k]) => details[k]).map(([k, label]) => ({ key: k, label: docTr(label), value: details[k] }));
  const left = pick(ACCOUNT);
  const right = pick(BANK);
  if (details.momoNumber) left.push({ key: 'momo', label: details.momoProvider || docTr('Mobile money'), value: details.momoNumber });
  if (!left.length && !right.length) return null;
  const col = (rows) => (
    <dl className="doc-bank-col">
      {rows.map((r) => (
        <div className={'doc-bank-row' + (r.key === 'accountNumber' ? ' doc-bank-key' : '')} key={r.key}>
          <dt>{r.label}</dt><dd>{r.value}</dd>
        </div>
      ))}
    </dl>
  );
  return (
    <section className="doc-bank" aria-label={docTr('Bank details')}>
      <div className="doc-bank-title">{docTr('Bank details')}</div>
      <div className="doc-bank-cols">
        {col(left)}
        {right.length > 0 && col(right)}
      </div>
    </section>
  );
}
