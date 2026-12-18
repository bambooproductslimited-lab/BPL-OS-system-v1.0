import { useCallback, useEffect, useState } from 'react';
import { posFetch } from '../lib/posApi';
import { tr } from '../lib/i18n.jsx';
import { useI18n } from '../lib/i18nContext.js';
import './TopItemsPage.css';

// Top items from the till (topitem2.<restaurant's domain>; built by
// tools/build-site.mjs topitem): the till's own answer to the "Top Items"
// page made from Square (topitem.<domain>), laid out the same way so the
// two can be read side by side. An overview of every menu category's gross
// sales over the last four completed weeks (Thursday to Wednesday), then a
// page per category: its weeks, the change on the week before, the share
// given in discounts, and its top 20 items. A manager of the restaurant
// opens it with their PIN (restaurantTopItems.service.js); the sign-in reads
// this report and nothing else, and is kept on this device for the day.

const SESSION_KEY = 'bamboo-topitems-session';
// The language button, each language written in itself (as on the Square page).
const OTHER = { en: { label: '中文', aria: '切换到简体中文' }, zh: { label: 'English', aria: 'Switch to English' } };
const PIN_LENGTH = 4;

function readSession() {
  try {
    const s = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
    return s && s.token && s.until > Date.now() ? s : null;
  } catch { return null; }
}
function saveSession(s) {
  try {
    if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s));
    else localStorage.removeItem(SESSION_KEY);
  } catch { /* private window: signed in for this visit only */ }
}
const amount = (n) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pct = (n) => (n === null || n === undefined ? '—' : n.toFixed(1) + '%');
const change = (n) => (n === null || n === undefined ? '—' : (n > 0 ? '+' : '') + n.toFixed(1) + '%');
const slug = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'category';
const range = (w) => w.from + ' – ' + w.to;

export default function TopItemsPage() {
  const { locale, setLocale } = useI18n();
  const [session, setSession] = useState(readSession);
  const [pin, setPin] = useState('');
  const [signingIn, setSigningIn] = useState(false);
  const [pinError, setPinError] = useState(null);
  const [back, setBack] = useState(0);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [page, setPage] = useState(() => decodeURIComponent((window.location.hash || '').slice(1)));

  useEffect(() => {
    const onHash = () => { setPage(decodeURIComponent((window.location.hash || '').slice(1))); window.scrollTo(0, 0); };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const signOut = useCallback(() => {
    const s = session;
    saveSession(null); setSession(null); setData(null);
    if (s) posFetch('POST', '/pos/logout', s.token, {}).catch(() => {});
  }, [session]);

  useEffect(() => {
    if (!session) return undefined;
    let gone = false;
    setLoading(true); setError(null);
    posFetch('GET', '/pos/top-items?weeks=4&back=' + back, session.token)
      .then((r) => { if (!gone) setData(r); })
      .catch((e) => {
        if (gone) return;
        if (e.status === 401 || e.status === 403) { saveSession(null); setSession(null); setPinError(e.message); } else setError(e.message);
      })
      .finally(() => { if (!gone) setLoading(false); });
    return () => { gone = true; };
  }, [session, back]);

  async function signIn(full) {
    setSigningIn(true); setPinError(null);
    try {
      const s = await posFetch('POST', '/pos/login', null, { pin: full, app: 'reports' });
      const kept = { token: s.token, name: s.employeeName, company: s.companyName, until: Date.now() + 11 * 3600000 };
      saveSession(kept); setSession(kept);
    } catch (e) {
      setPinError(e.message);
    } finally {
      setPin(''); setSigningIn(false);
    }
  }
  function tap(d) {
    if (signingIn) return;
    const next = (pin + d).slice(0, PIN_LENGTH);
    setPin(next);
    if (next.length === PIN_LENGTH) signIn(next);
  }
  useEffect(() => {
    if (session) return undefined;
    const onKey = (e) => {
      if (/^[0-9]$/.test(e.key)) tap(e.key);
      else if (e.key === 'Backspace') setPin((p) => p.slice(0, -1));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const langButton = (
    <button type="button" className="ti-lang" onClick={() => setLocale(locale === 'zh' ? 'en' : 'zh')}
      aria-label={OTHER[locale === 'zh' ? 'zh' : 'en'].aria}>{OTHER[locale === 'zh' ? 'zh' : 'en'].label}</button>
  );

  if (!session) {
    return (
      <main className="ti">
        <div className="ti-shell ti-gate">
          <header className="ti-head">
            {langButton}
            <p className="ti-meta">{tr('Manager report')}</p>
            <h1>{tr('Top Items')}</h1>
            <p className="ti-meta">{tr('From the till\'s own sales')}</p>
          </header>
          <section className="ti-card ti-pin-card">
            <h2>{tr('Enter your manager PIN')}</h2>
            <p className="ti-muted">{tr('The same 4-digit PIN you use on the till. Only a manager of the restaurant can open this report.')}</p>
            <div className={'ti-pin' + (pinError ? ' is-bad' : '')} aria-label={tr('PIN')}>
              {Array.from({ length: PIN_LENGTH }).map((_, i) => <span key={i} className={i < pin.length ? 'is-on' : ''} />)}
            </div>
            <p className={'ti-pin-note' + (pinError ? ' is-bad' : '')} role="status">{signingIn ? tr('Checking…') : pinError || tr('Tap your PIN or type it.')}</p>
            <div className="ti-keypad">
              {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => <button key={d} type="button" disabled={signingIn} onClick={() => tap(d)}>{d}</button>)}
              <button type="button" className="is-muted" disabled={signingIn} onClick={() => setPin('')}>{tr('Clear')}</button>
              <button type="button" disabled={signingIn} onClick={() => tap('0')}>0</button>
              <button type="button" className="is-muted" disabled={signingIn} onClick={() => setPin(pin.slice(0, -1))} aria-label={tr('Backspace')}>⌫</button>
            </div>
          </section>
        </div>
      </main>
    );
  }

  const cats = data ? data.categories : [];
  const current = cats.find((c) => slug(c.name) === page) || null;
  const weeks = data ? data.weeks : [];
  const title = current ? current.name : tr('Top Items');
  const subtitle = data ? data.from + ' – ' + data.to + ' · ' + (back ? tr('4 completed business weeks, {n} weeks back', { n: back }) : tr('Last 4 completed business weeks')) : '';

  return (
    <main className="ti">
      <div className="ti-shell">
        <header className="ti-head">
          {langButton}
          <p className="ti-meta">{(data && data.company.name) || session.company} · {tr('Manager report')} · {tr('Till sales')}</p>
          <h1>{title}</h1>
          <p className="ti-meta">{subtitle}</p>
          <div className="ti-tools">
            <button type="button" onClick={() => setBack(back + 4)} disabled={loading}>← {tr('Earlier')}</button>
            <button type="button" onClick={() => setBack(Math.max(0, back - 4))} disabled={loading || !back}>{tr('Later')} →</button>
            <span className="ti-who">{session.name}</span>
            <button type="button" onClick={signOut}>{tr('Sign out')}</button>
          </div>
          {cats.length > 0 && (
            <nav aria-label={tr('Report sections')}>
              <a href="#" aria-current={current ? undefined : 'page'} onClick={(e) => { e.preventDefault(); window.location.hash = ''; setPage(''); }}>{tr('Overview')}</a>
              {cats.map((c) => <a key={c.name} href={'#' + slug(c.name)} aria-current={current === c ? 'page' : undefined}>{c.name}</a>)}
            </nav>
          )}
        </header>

        {error && <p className="ti-error" role="alert">{error}</p>}
        {!data && loading && <p className="ti-muted">{tr('Loading…')}</p>}

        {data && !current && (
          <section className="ti-card ti-ws">
            <h2>{tr('4-week worksheet by category')}</h2>
            <p className="ti-meta">{tr('Gross sales in GHS. Row totals at right, weekly totals at bottom.')}</p>
            {cats.length === 0 ? <p className="ti-muted ti-empty">{tr('No sales on the till in these weeks.')}</p> : (
              <div className="ti-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>{tr('Category')}</th>
                      {weeks.map((w, i) => <th key={w.from}>{tr('Week {n}', { n: i + 1 })}<br /><span className="ti-meta">{range(w)}</span></th>)}
                      <th>{tr('Total')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {cats.map((c) => (
                      <tr key={c.name}>
                        <td><a href={'#' + slug(c.name)}>{c.name}</a></td>
                        {c.weeks.map((w, i) => <td key={i}>{amount(w.gross)}</td>)}
                        <td>{amount(c.gross)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td>{tr('Weekly total')}</td>
                      {data.totals.map((w, i) => <td key={i}>{amount(w.gross)}</td>)}
                      <td>{amount(data.gross)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </section>
        )}

        {data && current && (
          <>
            <section className="ti-card">
              <h2>{tr('{name} — 4-week sales', { name: current.name })}</h2>
              <div className="ti-scroll">
                <table className="ti-weeks">
                  <thead>
                    <tr><th>{tr('Week')}</th><th>{tr('Business dates')}</th><th>{tr('Gross sales')}</th><th>{tr('WoW change')}</th><th>{tr('Discount %')}</th></tr>
                  </thead>
                  <tbody>
                    {current.weeks.map((w, i) => (
                      <tr key={i}><td>{tr('Week {n}', { n: i + 1 })}</td><td>{range(weeks[i])}</td><td>GHS {amount(w.gross)}</td><td>{i ? change(w.change) : '—'}</td><td>{pct(w.discountPct)}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
            <section className="ti-card">
              <h2>{tr('Top 20 items')}</h2>
              <p className="ti-meta">{tr('Gross sales: GHS {amount} · {n} distinct items', { amount: amount(current.gross), n: current.distinct })}</p>
              <div className="ti-scroll">
                <table className="ti-items">
                  <thead><tr><th>{tr('Rank')}</th><th>{tr('Item')}</th><th>{tr('Quantity')}</th><th>{tr('Gross sales')}</th></tr></thead>
                  <tbody>
                    {current.top.map((it) => <tr key={it.rank}><td>{it.rank}</td><td>{it.name}</td><td>{it.qty}</td><td>GHS {amount(it.gross)}</td></tr>)}
                  </tbody>
                </table>
              </div>
            </section>
          </>
        )}

        {data && (
          <footer className="ti-foot">
            {tr('Sales rung up on the till; sales brought in from Square are not counted. Gross sales are before discounts.')}<br />
            {tr('Generated {at}', { at: new Date(data.generatedAt).toLocaleString('en-GB', { timeZone: 'UTC' }) + ' GMT' })}
          </footer>
        )}
      </div>
    </main>
  );
}
