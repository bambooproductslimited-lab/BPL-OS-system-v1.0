import { useEffect, useMemo, useState } from 'react';
import { api } from '../api/client';
import { money } from '../lib/currency';
import { activeIntlLocale, tr } from '../lib/i18n.jsx';
import './SalesShares.css';

// A share of a restaurant's sales as pay (backend salesShares.service.js,
// migration 0235): e.g. a sushi chef paid 10% of the Japanese food sold.
// On the employee's pay, for someone who may manage payroll: their shares,
// what each came to this pay period so far and the last one, and adding,
// changing, pausing or taking one away. Saved at once (not with the
// employee's form). Each pay run pays it for its own dates, between the
// days it is counted from and until, when set (backend migration 0236).

const NONE = { id: null, companyId: '', label: '', percent: '', categories: [], menuItemIds: [], startsOn: '', endsOn: '', active: true };
// A day as '5 Nov', with its year when not this year ('4 Nov 2027').
function shortDate(d) {
  if (!d) return '';
  const x = new Date(d + 'T00:00:00');
  return x.toLocaleDateString(activeIntlLocale(), { day: 'numeric', month: 'short', year: x.getFullYear() !== new Date().getFullYear() ? 'numeric' : undefined });
}
function span(p) { return p ? shortDate(p.from) + ' – ' + shortDate(p.to) : ''; }
// Enter in a box here must not save the employee's form around it.
function noEnter(e) { if (e.key === 'Enter') e.preventDefault(); }

function Figures({ f, percent }) {
  if (!f) return null;
  return (
    <span className="ssh-fig">
      <span>{tr('sales {amount}', { amount: money(f.sales) })}{f.refunds > 0 ? ' − ' + tr('refunds {amount}', { amount: money(f.refunds) }) : ''}</span>
      <b>{percent}% = {money(f.amount)}</b>
    </span>
  );
}

function Editor({ start, onSaved, onCancel, employeeId }) {
  const [d, setD] = useState(start);
  const [list, setList] = useState(null);
  const [menu, setMenu] = useState(null);
  const [q, setQ] = useState('');
  const [showDishes, setShowDishes] = useState((start.menuItemIds || []).length > 0);
  const [pre, setPre] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);

  useEffect(() => {
    let live = true;
    api.get('/payroll/sales-shares/restaurants').then((r) => {
      if (!live) return;
      setList(r.restaurants);
      if (!d.companyId && r.restaurants.length === 1) setD((x) => ({ ...x, companyId: r.restaurants[0].id }));
    }).catch((e) => live && setErr(e.message));
    return () => { live = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!d.companyId) { setMenu(null); return undefined; }
    let live = true;
    api.get('/payroll/sales-shares/restaurants?companyId=' + encodeURIComponent(d.companyId)).then((r) => live && setMenu(r.menu)).catch((e) => live && setErr(e.message));
    return () => { live = false; };
  }, [d.companyId]);
  // What it would have come to, as it is typed.
  const badDates = !!(d.startsOn && d.endsOn && d.endsOn < d.startsOn);
  const ready = d.companyId && Number(d.percent) > 0 && Number(d.percent) <= 100 && (d.categories.length || d.menuItemIds.length) && !badDates;
  const key = JSON.stringify([d.companyId, d.percent, d.categories, d.menuItemIds, d.startsOn, d.endsOn]);
  useEffect(() => {
    if (!ready) { setPre(null); return undefined; }
    let live = true;
    const t = setTimeout(() => {
      api.post('/payroll/sales-shares/preview', { companyId: d.companyId, percent: Number(d.percent), categories: d.categories, menuItemIds: d.menuItemIds, startsOn: d.startsOn || null, endsOn: d.endsOn || null })
        .then((r) => live && setPre(r)).catch(() => live && setPre(null));
    }, 350);
    return () => { live = false; clearTimeout(t); };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  const dishes = useMemo(() => {
    if (!menu) return [];
    const s = q.trim().toLowerCase();
    return menu.dishes.filter((x) => !s || x.name.toLowerCase().includes(s) || x.category.toLowerCase().includes(s)).slice(0, 60);
  }, [menu, q]);
  const inCat = (x) => d.categories.some((c) => c.toLowerCase() === x.category.toLowerCase());
  function toggleCat(name) {
    const on = d.categories.some((c) => c.toLowerCase() === name.toLowerCase());
    setD({ ...d, categories: on ? d.categories.filter((c) => c.toLowerCase() !== name.toLowerCase()) : d.categories.concat([name]) });
  }
  function toggleDish(id) { setD({ ...d, menuItemIds: d.menuItemIds.includes(id) ? d.menuItemIds.filter((x) => x !== id) : d.menuItemIds.concat([id]) }); }
  async function save() {
    setBusy(true); setErr(null);
    try {
      const r = await api.post('/payroll/employees/' + employeeId + '/sales-shares', {
        id: d.id || undefined, companyId: d.companyId, label: d.label, percent: Number(d.percent), categories: d.categories, menuItemIds: d.menuItemIds, startsOn: d.startsOn || null, endsOn: d.endsOn || null, active: d.active
      });
      onSaved(r);
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  }
  const picked = d.categories.length + d.menuItemIds.length;
  return (
    <div className="ssh-edit">
      <div className="ssh-row">
        <div className="field"><label htmlFor="ssh-co">{tr('Restaurant')}</label>
          <select id="ssh-co" className="input" value={d.companyId} onChange={(e) => setD({ ...d, companyId: e.target.value, categories: [], menuItemIds: [] })}>
            <option value="">{list ? tr('Pick the restaurant') : tr('Loading…')}</option>
            {(list || []).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
        </div>
        <div className="field ssh-pct"><label htmlFor="ssh-pct">{tr('Share (%)')}</label>
          <input id="ssh-pct" className="input" type="number" min="0.01" max="100" step="0.01" inputMode="decimal" value={d.percent} placeholder="10" onKeyDown={noEnter}
            onChange={(e) => setD({ ...d, percent: e.target.value })} />
        </div>
        <div className="field"><label htmlFor="ssh-name">{tr('Name on the payslip')}</label>
          <input id="ssh-name" className="input" maxLength={60} value={d.label} placeholder={tr('e.g. Japanese food')} onKeyDown={noEnter}
            onChange={(e) => setD({ ...d, label: e.target.value })} />
        </div>
      </div>
      {d.companyId && (
        <div className="ssh-pick">
          <span className="ssh-pick-label">{tr('A share of the sales of these menu categories')}</span>
          {!menu ? <p className="dk-muted">{tr('Loading…')}</p> : (
            <div className="ssh-cats">
              {menu.categories.map((c) => {
                const on = d.categories.some((x) => x.toLowerCase() === c.name.toLowerCase());
                return (
                  <button key={c.name} type="button" className={'ssh-cat' + (on ? ' is-on' : '')} aria-pressed={on} onClick={() => toggleCat(c.name)}>
                    <span className="ssh-tick" aria-hidden="true">{on ? '✓' : ''}</span>{c.name}<small>{c.dishes === 1 ? tr('1 dish') : tr('{n} dishes', { n: c.dishes })}</small>
                  </button>
                );
              })}
            </div>
          )}
          <button type="button" className="ssh-link" onClick={() => setShowDishes(!showDishes)}>
            {showDishes ? tr('Hide single dishes') : d.menuItemIds.length ? tr('Single dishes too ({n})', { n: d.menuItemIds.length }) : tr('Add single dishes from other categories')}
          </button>
          {showDishes && menu && (
            <div className="ssh-dishes">
              <input className="input" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={noEnter} placeholder={tr('Find a dish…')} aria-label={tr('Find a dish')} />
              <ul>
                {dishes.map((x) => {
                  const whole = inCat(x);
                  const on = whole || d.menuItemIds.includes(x.id);
                  return (
                    <li key={x.id}>
                      <label className={whole ? 'is-whole' : ''}>
                        <input type="checkbox" checked={on} disabled={whole} onChange={() => toggleDish(x.id)} />
                        <span>{x.name}<small>{x.category}{whole ? ' · ' + tr('counted with its category') : ''}{x.active ? '' : ' · ' + tr('off the menu')}</small></span>
                        <b>{money(x.price)}</b>
                      </label>
                    </li>
                  );
                })}
                {!dishes.length && <li className="dk-muted">{tr('No dish found.')}</li>}
              </ul>
            </div>
          )}
        </div>
      )}
      <div className="ssh-row is-foot">
        <div className="ssh-dates">
          <div className="field"><label htmlFor="ssh-from">{tr('Counted from (optional)')}</label>
            <input id="ssh-from" className="input" type="date" value={d.startsOn || ''} max={d.endsOn || undefined} onChange={(e) => setD({ ...d, startsOn: e.target.value })} />
          </div>
          <div className="field"><label htmlFor="ssh-until">{tr('Counted until (optional)')}</label>
            <input id="ssh-until" className="input" type="date" value={d.endsOn || ''} min={d.startsOn || undefined} onChange={(e) => setD({ ...d, endsOn: e.target.value })} />
          </div>
          <small className="dk-muted">{d.startsOn || d.endsOn ? tr('Pay runs count only the days in between.') : tr('Empty: every pay run counts all its days, from now on.')}</small>
        </div>
        <p className="ssh-pre" role="status">
          {badDates ? tr('The last day counted is before the first.')
            : !ready ? tr('Pick the restaurant, the share and what it is of.')
            : !pre ? tr('Working it out…')
              : <>
                {pre.range && <span className="ssh-range">{tr('From {from} to {to}:', { from: shortDate(pre.range.from), to: shortDate(pre.range.to) })} <Figures f={pre.range} percent={Number(d.percent)} /></span>}
                <span>{tr('This pay period so far ({days}):', { days: span(pre.thisPeriod) })} <Figures f={pre.thisPeriod} percent={Number(d.percent)} /></span>
                <span>{tr('Last pay period ({days}):', { days: span(pre.lastPeriod) })} <Figures f={pre.lastPeriod} percent={Number(d.percent)} /></span>
              </>}
        </p>
      </div>
      {err && <div className="error-banner">{err}</div>}
      <div className="ssh-actions">
        <button type="button" className="btn btn-secondary" onClick={onCancel} disabled={busy}>{tr('Cancel')}</button>
        <button type="button" className="btn btn-primary" onClick={save} disabled={busy || !ready}>
          {busy ? tr('Saving…') : d.id ? tr('Save the share') : picked ? tr('Add {percent}% of these sales', { percent: Number(d.percent) || 0 }) : tr('Add the share')}
        </button>
      </div>
    </div>
  );
}

export default function SalesShares({ employeeId, name }) {
  const [data, setData] = useState(null);
  const [edit, setEdit] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  useEffect(() => {
    let live = true;
    api.get('/payroll/employees/' + employeeId + '/sales-shares').then((r) => live && setData(r)).catch((e) => live && setErr(e.message));
    return () => { live = false; };
  }, [employeeId]);
  async function act(fn) {
    setBusy(true); setErr(null);
    try { setData(await fn()); } catch (e) { setErr(e.message); } finally { setBusy(false); }
  }
  const shares = data ? data.shares : [];
  return (
    <section className="ssh employees-dialog-span" aria-labelledby="ssh-title">
      <div className="ssh-head">
        <span className="ssh-ico" aria-hidden="true">%</span>
        <div>
          <strong id="ssh-title">{tr('Share of sales')}</strong>
          <small>{tr('Paid on top in each pay run: a percent of what chosen dishes of a restaurant sold for in the run\'s dates, after discounts and less refunds (no service charge, taxes or tips). Taxed like pay; no SSNIT on it.')}</small>
        </div>
      </div>
      {!data && !err && <p className="dk-muted">{tr('Loading…')}</p>}
      {shares.map((s) => (
        edit && edit.id === s.id ? null : (
          <div key={s.id} className={'ssh-card' + (s.active && !s.ended ? '' : ' is-paused')}>
            <div className="ssh-card-top">
              <b className="ssh-big">{s.percent}%</b>
              <div className="ssh-card-what">
                <strong>{s.label || s.name}</strong>
                <small>{s.companyName}{s.startsOn ? ' · ' + tr('counted from {date}', { date: shortDate(s.startsOn) }) : ''}{s.endsOn ? ' · ' + tr('until {date}', { date: shortDate(s.endsOn) }) : ''}{s.ended ? ' · ' + tr('ended') : !s.active ? ' · ' + tr('paused') : ''}</small>
              </div>
              <div className="ssh-card-btns">
                <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => setEdit({ ...NONE, ...s, percent: String(s.percent), startsOn: s.startsOn || '', endsOn: s.endsOn || '' })}>{tr('Change')}</button>
                <button type="button" className="btn btn-secondary btn-sm" disabled={busy}
                  onClick={() => act(() => api.post('/payroll/employees/' + employeeId + '/sales-shares', { id: s.id, companyId: s.companyId, label: s.label, percent: s.percent, categories: s.categories, menuItemIds: s.menuItemIds, startsOn: s.startsOn, endsOn: s.endsOn, active: !s.active }))}>
                  {s.active ? tr('Pause') : tr('Resume')}
                </button>
                <button type="button" className="btn btn-secondary btn-sm ssh-del" disabled={busy}
                  onClick={() => { if (window.confirm(tr('Take away {name}\'s {percent}% share of sales? Payslips already made keep it.', { name: name || tr('this person'), percent: s.percent }))) act(() => api.del('/payroll/employees/' + employeeId + '/sales-shares/' + s.id)); }}>
                  {tr('Remove')}
                </button>
              </div>
            </div>
            <div className="ssh-chips">
              {s.categories.map((c) => <span key={c} className="ssh-chip">{c}</span>)}
              {s.dishes.map((x) => <span key={x.id} className="ssh-chip is-dish">{x.name}</span>)}
            </div>
            <div className="ssh-periods">
              {s.range && <div className="ssh-range"><small>{s.ended ? tr('All of it') : tr('Since it started')} · {shortDate(s.range.from)} – {shortDate(s.range.to)}</small><Figures f={s.range} percent={s.percent} /></div>}
              <div><small>{tr('This pay period so far')} · {span(s.thisPeriod)}</small><Figures f={s.thisPeriod} percent={s.percent} /></div>
              <div><small>{tr('Last pay period')} · {span(s.lastPeriod)}</small><Figures f={s.lastPeriod} percent={s.percent} /></div>
            </div>
          </div>
        )
      ))}
      {edit ? (
        <Editor start={edit} employeeId={employeeId} onCancel={() => setEdit(null)} onSaved={(r) => { setData(r); setEdit(null); }} />
      ) : data && (
        <button type="button" className="btn btn-secondary ssh-add" onClick={() => setEdit({ ...NONE })}>{shares.length ? tr('+ Another share of sales') : tr('+ Pay a share of sales')}</button>
      )}
      {err && <div className="error-banner">{err}</div>}
    </section>
  );
}
