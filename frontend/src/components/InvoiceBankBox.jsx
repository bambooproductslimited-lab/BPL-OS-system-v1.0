import { docTr } from '../lib/i18n.jsx';

// How to pay, boxed at the foot of every Bamboo Products invoice — the
// preview and print (DocPreview), the page behind a share link (SharePage)
// and the emailed PDF (backend documentPdf.service.js bankBox), all from
// Billing settings → How clients pay (commercialSettings bankDetailsFor).
// The bank account — the account on the left, the bank on the right, as on
// the bank's own confirmation letter — then, under a line, the mobile money
// account the same way. Only what is filled in shows.
const BANK_LEFT = [['accountName', 'Account name'], ['accountNumber', 'Account number'], ['accountType', 'Account type']];
const BANK_RIGHT = [['bankName', 'Bank'], ['branch', 'Branch'], ['swift', 'SWIFT code'], ['sortCode', 'Sort code'], ['bankAddress', 'Bank address']];
const MOMO_LEFT = [['momoName', 'Account name'], ['momoNumber', 'Number']];
const MOMO_RIGHT = [['momoBranch', 'Branch']];
const KEY_NUMBERS = ['accountNumber', 'momoNumber'];

export default function InvoiceBankBox({ details }) {
  if (!details) return null;
  const pick = (spec) => spec.filter(([k]) => details[k]).map(([k, label]) => ({ key: k, label: docTr(label), value: details[k] }));
  const sections = [];
  if (details.accountNumber) sections.push({ key: 'bank', title: docTr('Bank details'), cols: [pick(BANK_LEFT), pick(BANK_RIGHT)] });
  if (details.momoNumber) sections.push({ key: 'momo', title: docTr('Mobile money') + (details.momoProvider ? ' · ' + details.momoProvider : ''), cols: [pick(MOMO_LEFT), pick(MOMO_RIGHT)] });
  if (!sections.length) return null;
  return (
    <section className="doc-bank" aria-label={sections.map((s) => s.title).join(', ')}>
      {sections.map((s) => (
        <div className="doc-bank-sec" key={s.key}>
          <div className="doc-bank-title">{s.title}</div>
          <div className="doc-bank-cols">
            {s.cols.filter((rows) => rows.length).map((rows, i) => (
              <dl className="doc-bank-col" key={i}>
                {rows.map((r) => (
                  <div className={'doc-bank-row' + (KEY_NUMBERS.includes(r.key) ? ' doc-bank-key' : '')} key={r.key}>
                    <dt>{r.label}</dt><dd>{r.value}</dd>
                  </div>
                ))}
              </dl>
            ))}
          </div>
        </div>
      ))}
    </section>
  );
}
