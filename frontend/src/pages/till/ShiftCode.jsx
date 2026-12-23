import { useEffect, useRef, useState } from 'react';
import { posFetch } from '../../lib/posApi';
import { tr } from '../../lib/i18n.jsx';

// The shift's figures stay hidden on the till: the person signed in taps
// them and types their own code (their sign-in PIN) to see them.
const LEN = 4;
export default function ShiftCode({ token, onOk, onClose }) {
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const pinRef = useRef('');

  async function check(code) {
    setBusy(true); setError(null);
    try { await posFetch('POST', '/pos/me/pin', token, { pin: code }); onOk(); }
    catch (err) { pinRef.current = ''; setPin(''); setError(err.status === 400 ? tr('That is not your code.') : err.message); }
    finally { setBusy(false); }
  }
  function tap(d) {
    if (busy) return;
    const next = (pinRef.current + d).slice(0, LEN);
    pinRef.current = next; setPin(next); setError(null);
    if (next.length === LEN) check(next);
  }
  function back() { if (!busy) { pinRef.current = pinRef.current.slice(0, -1); setPin(pinRef.current); } }
  // A till with a keyboard can type the code too.
  useEffect(() => {
    function onKey(e) {
      if (/^[0-9]$/.test(e.key)) tap(e.key);
      else if (e.key === 'Backspace') back();
      else if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  return (
    <div className="dialog-backdrop" onClick={() => !busy && onClose()}>
      <div className="dialog sc-dlg" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-labelledby="sc-title">
        <h3 id="sc-title">🔒 {tr('Your shift')}</h3>
        <p className="dk-muted">{tr('Type your code to see your shift\'s figures.')}</p>
        <div className={'pos-pin' + (error ? ' is-bad' : '')} aria-label={tr('PIN')}>
          {Array.from({ length: LEN }).map((_, i) => <span key={i} className={i < pin.length ? 'is-on' : ''} />)}
        </div>
        <p className={'pos-pin-note' + (error ? ' is-bad' : '')} role="status">{busy ? tr('Checking…') : error || ' '}</p>
        <div className="pos-keypad">
          {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => <button key={d} type="button" disabled={busy} onClick={() => tap(d)}>{d}</button>)}
          <button type="button" className="is-muted" disabled={busy} onClick={onClose}>{tr('Cancel')}</button>
          <button type="button" disabled={busy} onClick={() => tap('0')}>0</button>
          <button type="button" className="is-muted" disabled={busy} onClick={back} aria-label={tr('Backspace')}>⌫</button>
        </div>
      </div>
    </div>
  );
}
