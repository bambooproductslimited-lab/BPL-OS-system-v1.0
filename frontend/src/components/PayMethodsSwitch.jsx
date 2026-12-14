import { tr } from '../lib/i18n.jsx';
import './PayMethodsSwitch.css';

// The ways of paying a document shows at its foot (lib/payMethods.js):
// the bank account and mobile money from Billing settings → How clients
// pay, each on or off for this document. Only the ones set up are offered.
export default function PayMethodsSwitch({ setUp, value, onChange }) {
  if (!setUp || (!setUp.bank && !setUp.momo)) return null;
  const v = value || { bank: true, momo: true };
  const rows = [
    setUp.bank && { key: 'bank', title: tr('Bank transfer'), note: setUp.bankName || '' },
    setUp.momo && { key: 'momo', title: tr('Mobile money'), note: setUp.momoProvider || '' }
  ].filter(Boolean);
  return (
    <div className="paysw">
      <div className="paysw-head">{tr('Ways to pay shown on it')}</div>
      {rows.map((r) => (
        <button key={r.key} type="button" role="switch" aria-checked={v[r.key] !== false} className="paysw-row" onClick={() => onChange({ ...v, [r.key]: v[r.key] === false })}>
          <span className="paysw-text"><strong>{r.title}</strong>{r.note && <small>{r.note}</small>}</span>
          <span className={'paysw-switch' + (v[r.key] !== false ? ' is-on' : '')} aria-hidden="true"><i /></span>
        </button>
      ))}
    </div>
  );
}
