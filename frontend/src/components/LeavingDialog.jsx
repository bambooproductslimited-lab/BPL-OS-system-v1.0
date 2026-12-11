import { useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from '../api/client';
import { msg, tr } from '../lib/i18n.jsx';
import './LeavingDialog.css';

// Someone leaving (Employees → a person's ⋮ → Start leaving process): their
// last day and why, then their leaving checklist (backend
// onboarding.service.js) — handover, the things they hold to hand back,
// the exit interview, the final pay, the account closed and, last, marked as
// left, which closes their sign-in, kiosk PIN and face, and gives their
// shifts from that day back to the board. People → Joiners and leavers
// follows it through; the directory shows them as leaving until then.

const REASON = { resigned: msg('Resigned'), end_of_contract: msg('End of contract'), dismissed: msg('Dismissed'), retired: msg('Retired'), other: msg('Other') };
const STEPS = [
  ['📝', msg('Their notice or letter filed')],
  ['🤝', msg('Handover of their work and passwords')],
  ['📦', msg('Hand back what they hold: laptop, phone, tools, uniform, keys')],
  ['💬', msg('Exit interview: why they are going, would we take them back')],
  ['💵', msg('Final pay: days worked, leave owed, any advance still owed')],
  ['🔒', msg('Marked as left: OS sign-in, kiosk PIN and face closed; their future shifts freed')]
];
function inDays(n) { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); }

export default function LeavingDialog({ employee, onClose, onStarted }) {
  const [day, setDay] = useState(inDays(14));
  const [reason, setReason] = useState('resigned');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const name = (employee.firstName + ' ' + employee.lastName).trim();
  async function go() {
    setBusy(true); setErr(null);
    try { onStarted(await api.post('/onboarding', { kind: 'leave', employeeId: employee.id, day, reason })); } catch (e) { setErr(e.message); setBusy(false); }
  }
  return createPortal(
    <div className="dialog-backdrop" onClick={busy ? undefined : onClose}>
      <div className="dialog lvd" role="dialog" aria-modal="true" aria-labelledby="lvd-h" onClick={(e) => e.stopPropagation()}>
        <h2 id="lvd-h">{tr('{name} is leaving', { name })}</h2>
        <p className="dk-muted">{tr('Start their leaving checklist. Each step goes to whoever does it (HR, IT, finance or their manager) and is followed on Joiners and leavers.')}</p>
        <div className="lvd-two">
          <label className="lvd-field"><span>{tr('Last working day')}</span><input type="date" className="input" value={day} onChange={(e) => setDay(e.target.value)} /></label>
          <label className="lvd-field"><span>{tr('Why they are leaving')}</span>
            <select className="input" value={reason} onChange={(e) => setReason(e.target.value)}>{Object.keys(REASON).map((k) => <option key={k} value={k}>{tr(REASON[k])}</option>)}</select>
          </label>
        </div>
        <ol className="lvd-steps">{STEPS.map(([icon, text]) => <li key={text}><span aria-hidden="true">{icon}</span>{tr(text)}</li>)}</ol>
        {err && <div className="error-banner" role="alert">{err}</div>}
        <div className="dialog-actions">
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={onClose}>{tr('Cancel')}</button>
          <button type="button" className="btn btn-primary" disabled={busy || !day} onClick={go}>{busy ? tr('Starting…') : tr('Start the leaving checklist')}</button>
        </div>
      </div>
    </div>,
    document.body
  );
}
