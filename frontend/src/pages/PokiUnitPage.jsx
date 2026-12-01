import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import ContactButtons from '../components/ContactButtons';
import { Glossary, Section, Status, fmtDate, jump } from '../components/DashKit';
import { MeterPhotoThumb, MeterPhotoViewer } from '../components/MeterPhoto';
import { money } from '../lib/currency';
import { activeIntlLocale, tr } from '../lib/i18n.jsx';
import { codeLabel } from '../lib/codeLabels.js';
import './EmployeesPage.css';
import './ToolRoomPage.css';
import './RestaurantsPage.css';
import './PokiRentals.css';
import { LeaseBar, PkBanner, daysUntil, unitState } from './PokiFun';

// One unit's file (/pokiunit?id=; backend pokiUnitFile.service.js): everything
// about a unit in one place, in plain words, so the team works from the
// place — "what is going on at 7C?" — instead of going round five screens.
// At the top, what the unit is doing today in a sentence and the four things
// people ask (who is in it, the rent, what is owed, repairs), with the next
// thing to do as buttons; then who is in it and their lease, the money (each
// bill and what is left on it), the charges that repeat, the meters with
// their last readings and photos, the repairs, and every booking it has had.
// Each button goes straight to the place where that is done: record a
// payment or a reading on Rent & utilities, report a repair on Maintenance,
// book or move on Bookings.

const STATE = {
  let: { tone: 'good', word: () => tr('Let') }, ending: { tone: 'warn', word: () => tr('Let, ending within 30 days') },
  booked: { tone: 'info', word: () => tr('Empty, booked') }, empty: { tone: 'bad', word: () => tr('Empty') }, held: { tone: 'muted', word: () => tr('Held back') }
};
function amounts(map) { const e = Object.entries(map || {}); return e.length ? e.map(([c, a]) => money(a, c)).join(' · ') : ''; }
function num(n) { return Number(n || 0).toLocaleString(activeIntlLocale()); }

// What the unit is doing, in one sentence.
function summary(f) {
  const u = f.unit;
  const owed = amounts(f.money.owed);
  const parts = [];
  if (u.status === 'occupied') {
    parts.push(tr('Let to {tenant} until {date}, at {rent} a month.', { tenant: u.tenantName, date: fmtDate(u.bookingEnd), rent: money(u.bookingMonthly || u.baseRent, u.currency) }));
  } else if (u.nextBookingStart) {
    parts.push(tr('Empty now; booked from {date}.', { date: fmtDate(u.nextBookingStart) }));
  } else if (u.status === 'vacant') {
    parts.push(u.lastLetEnd ? tr('Empty since {date}. Asking {rent} a month.', { date: fmtDate(u.lastLetEnd), rent: money(u.baseRent, u.currency) })
      : tr('Never let yet. Asking {rent} a month.', { rent: money(u.baseRent, u.currency) }));
  } else {
    parts.push(tr('Held back from letting: {why}.', { why: codeLabel(u.status).toLowerCase() }));
  }
  if (owed) parts.push(f.money.overdueCount ? tr('{amount} is owed, some of it overdue.', { amount: owed }) : tr('{amount} is owed, none of it overdue yet.', { amount: owed }));
  else if (u.status === 'occupied') parts.push(tr('Nothing is owed.'));
  if (f.openRepairs) parts.push(f.openRepairs === 1 ? tr('1 repair is open.') : tr('{n} repairs are open.', { n: f.openRepairs }));
  return parts.join(' ');
}

export default function PokiUnitPage() {
  const { can } = useAuth();
  const canManage = can('poki.manage');
  const [params] = useSearchParams();
  const id = params.get('id');
  const [f, setF] = useState(null);
  const [error, setError] = useState(null);
  const [photo, setPhoto] = useState(null);
  const [allBills, setAllBills] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    if (!id) { setError(tr('Choose a unit from Poki Properties.')); return; }
    try { setF(await api.get('/poki/units/' + id + '/file')); } catch (err) { setError(err.message); }
  }, [id]);
  useEffect(() => { load(); }, [load]);

  if (error) return <div className="dk tl pk"><div className="error-banner" role="alert">{error}</div><p><Link to="/pokidash">← {tr('Poki Properties')}</Link></p></div>;
  if (!f) return <div className="eyebrow">{tr('Loading…')}</div>;

  const u = f.unit;
  const st = STATE[unitState(u)];
  const current = f.bookings.find((b) => b.id === u.bookingId) || null;
  const owedText = amounts(f.money.owed);
  const tenantBills = f.invoices.filter((i) => !i.ownAccount);
  const ownBills = f.invoices.filter((i) => i.ownAccount);
  const shownBills = allBills ? f.invoices : f.invoices.slice(0, 8);
  const openRepairs = f.repairs.filter((r) => !['resolved', 'closed', 'cancelled'].includes(r.status));
  const left = u.bookingEnd ? daysUntil(u.bookingEnd) : null;

  const stats = [
    { icon: 'people', value: u.status === 'occupied' ? u.tenantName : '—', label: tr('who is in it'), note: u.status === 'occupied' ? (left !== null && left >= 0 ? (left === 1 ? tr('1 day left on the lease') : tr('{n} days left on the lease', { n: left })) : tr('lease ended')) : st.word(), onClick: () => jump('pu-tenant') },
    { icon: 'cash', value: money(u.status === 'occupied' ? (u.bookingMonthly || u.baseRent) : u.baseRent, u.currency), label: u.status === 'occupied' ? tr('rent a month') : tr('asking rent a month'), note: codeLabel(u.utilityMode) ? tr('utilities: {how}', { how: codeLabel(u.utilityMode).toLowerCase() }) : '' },
    { icon: 'owed', value: owedText || money(0, u.currency), label: tr('owed now'), note: f.money.overdueCount ? (f.money.overdueCount === 1 ? tr('1 bill overdue') : tr('{n} bills overdue', { n: f.money.overdueCount })) : tr('nothing overdue'), tone: f.money.overdueCount ? 'bad' : '', onClick: () => jump('pu-money') },
    { icon: 'wrench', value: String(openRepairs.length), label: tr('repairs open'), note: f.repairs.length ? tr('{n} in all', { n: f.repairs.length }) : tr('none reported'), tone: openRepairs.length ? 'alert' : '', onClick: () => jump('pu-repairs') }
  ];

  return (
    <div className="dk tl pk pkp pku">
      <nav className="pku-crumbs" aria-label={tr('Where you are')}>
        <Link to="/pokidash">{tr('Poki Properties')}</Link><span aria-hidden="true">›</span>
        <Link to="/pokiproperties">{u.propertyName}</Link><span aria-hidden="true">›</span>
        <strong>{u.code}</strong>
      </nav>
      <PkBanner
        eyebrow={u.propertyName + ' · ' + codeLabel(u.unitType) + (u.floor ? ' · ' + tr('floor {n}', { n: u.floor }) : '') + (u.sizeSqm ? ' · ' + num(u.sizeSqm) + ' m²' : '')}
        title={<>{u.code}{u.name && u.name !== u.code ? <small className="pku-name"> · {u.name}</small> : null} <Status tone={st.tone}>{st.word()}</Status></>}
        sub={summary(f)}
        actions={(
          <>
            {canManage && u.status === 'vacant' && !u.nextBookingStart && <Link className="btn btn-primary" to={'/pokibookings?unit=' + u.id}>{tr('Book it')}</Link>}
            {canManage && u.status === 'vacant' && <Link className="btn btn-secondary" to="/pokiestimates">{tr('Make a letting offer')}</Link>}
            {canManage && u.status === 'occupied' && u.bookingId && <Link className="btn btn-secondary" to={'/pokibookings?move=' + u.bookingId}>{tr('Move the tenant to another unit')}</Link>}
            {canManage && <Link className="btn btn-secondary" to={'/pokimaintenance?unit=' + u.id}>{tr('Report a repair')}</Link>}
            {canManage && <Link className="btn btn-secondary" to={'/pokiproperties?unit=' + u.id}>{tr('Edit the unit')}</Link>}
          </>
        )}
        stats={stats} />

      {/* ── who is in it ── */}
      <Section id="pu-tenant" title={tr('Who is in it')} sub={tr('The tenant now, how to reach them, and their lease.')} card>
        {u.status === 'occupied' && current ? (
          <div className="pku-tenant">
            <div className="pku-tenant-head">
              <span className="pku-tenant-name"><strong>{u.tenantName}</strong><span className="dk-muted tl-small">{[u.tenantPhone, u.tenantEmail].filter(Boolean).join(' · ')}</span></span>
              <ContactButtons name={u.tenantName} phone={u.tenantPhone} email={u.tenantEmail} />
            </div>
            <LeaseBar start={current.startDate} end={current.endDate} />
            <dl className="tl-facts">
              <div><dt>{tr('Booking')}</dt><dd>{current.bookingNo} · {current.durationLabel}</dd></div>
              <div><dt>{tr('From – to')}</dt><dd>{fmtDate(current.startDate)} – {fmtDate(current.endDate)}</dd></div>
              <div><dt>{tr('Rent')}</dt><dd>{current.monthlyRate ? tr('{amount} a month', { amount: money(current.monthlyRate, current.currency) }) : money(current.rentTotal, current.currency)}</dd></div>
              <div><dt>{tr('Deposit')}</dt><dd>{current.depositAmount ? money(current.depositAmount, current.currency) + (current.depositHeld ? ' · ' + tr('held') : '') : tr('none')}</dd></div>
            </dl>
            <p className="pku-next-step">{left !== null && left <= 60
              ? tr('The lease ends in {n} days: renew it or start finding the next tenant on Bookings.', { n: Math.max(0, left) })
              : tr('Renew, end or move this lease on Bookings.')} <Link to="/pokibookings">{tr('Open Bookings')} →</Link></p>
          </div>
        ) : (
          <p className="pku-empty">{u.nextBookingStart ? tr('Nobody is in it now. The next booking starts {date}.', { date: fmtDate(u.nextBookingStart) })
            : canManage ? <>{tr('Nobody is in it.')} <Link to={'/pokibookings?unit=' + u.id}>{tr('Book it')} →</Link></> : tr('Nobody is in it.')}</p>
        )}
      </Section>

      {/* ── money ── */}
      <Section id="pu-money" title={tr('Money')} sub={tr('Every bill raised for this unit, newest first: rent, service charge (CAM), utilities and repairs. Record a payment on Rent & utilities.')}
        action={tenantBills.length > 0 && <span className="pku-owed">{owedText ? tr('Owed: {amount}', { amount: owedText }) : tr('Everything is paid')}</span>}>
        {!f.invoices.length ? <p className="pku-empty">{tr('No bills for this unit yet.')}</p> : (
          <>
            <ul className="rs-list">
              {shownBills.map((i) => {
                const late = i.status !== 'paid' && i.status !== 'void' && i.balanceDue > 0 && i.dueDate && daysUntil(i.dueDate) < 0;
                return (
                  <li key={i.id} className={'rs-row' + (late ? ' is-short' : '')}>
                    <div className="rs-row-open pk-static">
                      <span className="rs-row-main">
                        <strong>{codeLabel(i.docKind)} · {i.invoiceNo}</strong>
                        <span className="dk-muted tl-small">{i.ownAccount ? tr('billed to Poki (empty unit)') : i.customerName}{i.periodStart ? ' · ' + fmtDate(i.periodStart) + ' – ' + fmtDate(i.periodEnd) : ' · ' + fmtDate(i.issuedAt)}</span>
                      </span>
                      <span className="rs-row-side">
                        <strong className="rs-amount">{money(i.grandTotal, i.currency)}</strong>
                        {i.status === 'void' ? <Status tone="muted">{tr('Cancelled')}</Status>
                          : i.ownAccount ? <Status tone="muted">{tr('Poki carries it')}</Status>
                          : i.status === 'paid' || !(i.balanceDue > 0) ? <Status tone="good">{tr('Paid')}</Status>
                            : <Status tone={late ? 'bad' : 'warn'}>{late ? tr('{amount} overdue', { amount: money(i.balanceDue, i.currency) }) : tr('{amount} to pay', { amount: money(i.balanceDue, i.currency) })}</Status>}
                      </span>
                    </div>
                    {canManage && i.status !== 'paid' && i.status !== 'void' && i.balanceDue > 0 && !i.ownAccount && <Link className="btn btn-secondary tl-btn" to={'/pokibilling?pay=' + i.id}>{tr('Record payment')}</Link>}
                  </li>
                );
              })}
            </ul>
            {f.invoices.length > 8 && <button type="button" className="btn btn-secondary tl-btn pku-more" onClick={() => setAllBills(!allBills)}>{allBills ? tr('Show fewer') : tr('Show all {n} bills', { n: f.invoices.length })}</button>}
            {ownBills.length > 0 && <p className="dk-muted tl-small">{tr('Bills to Poki itself are what the unit cost while it stood empty; nobody owes them.')}</p>}
          </>
        )}
      </Section>

      {f.charges.length > 0 && (
        <Section id="pu-repeat" title={tr('Charges that repeat')} sub={tr('Rent and service charge billed by themselves on their day.')} card>
          <ul className="pk-list">
            {f.charges.map((c) => (
              <li key={c.id}>
                <span className="pk-list-main"><strong>{codeLabel(c.kind)} · {money(c.amount, c.currency)}</strong><span className="dk-muted tl-small">{codeLabel(c.frequency)} · {c.bookingNo}</span></span>
                <span className="pk-list-side">{c.status === 'active' ? <Status tone="info">{c.nextDate ? tr('next {date}', { date: fmtDate(c.nextDate) }) : codeLabel(c.status)}</Status> : <Status tone="muted">{codeLabel(c.status)}</Status>}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {/* ── meters ── */}
      <Section id="pu-meters" title={tr('Meters')} sub={tr('Each sub-meter on the unit, its last readings and the photo taken with them.')}>
        {!f.meters.length ? <p className="pku-empty">{u.utilityMode === 'metered' ? tr('No meter added yet. Add one on Rent & utilities.') : tr('This unit\'s utilities are not read off a meter.')}</p> : (
          <div className="tl-grid">
            {f.meters.map((m) => {
              const lastPhoto = m.readings.find((r) => r.hasPhoto);
              return (
                <article key={m.id} className="tl-card pk-meter">
                  <div className="pk-meter-top">
                    <span className="pk-meter-id">
                      <span className="tl-name">{codeLabel(m.utilityType)}</span>
                      <span className="dk-muted tl-small pk-meter-kind">{money(m.rate)}/{m.measureUnit}</span>
                      <span className={'pk-meter-no' + (m.meterNumber ? '' : ' is-none')}>{m.meterNumber ? tr('Meter {n}', { n: m.meterNumber }) : tr('No meter number')}</span>
                    </span>
                    {lastPhoto && <span className="pk-meter-photo"><MeterPhotoThumb reading={lastPhoto} onOpen={setPhoto} size={46} /></span>}
                  </div>
                  {m.readings.length > 0 ? (
                    <ul className="pku-readings">
                      {m.readings.slice(0, 3).map((r) => (
                        <li key={r.id}>
                          <span className="pku-read-l"><b>{num(r.currentReading)} {m.measureUnit}</b><small>{fmtDate(r.periodEnd)}</small></span>
                          <span className="pku-read-r"><b>{money(r.amount)}</b><small className={r.invoiceId ? 'is-billed' : 'is-waiting'}>{r.invoiceId ? tr('billed') : tr('not billed')}</small></span>
                        </li>
                      ))}
                    </ul>
                  ) : <p className="dk-muted tl-small">{tr('Never read')}</p>}
                  <div className="tl-foot">
                    <span className="pk-meter-read"><small>{tr('Last reading')}</small><b>{num(m.lastReading)} {m.measureUnit}</b></span>
                    {canManage && <Link className="btn btn-secondary tl-btn" to={'/pokibilling?reading=' + m.id}>{tr('Record reading')}</Link>}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </Section>

      {/* ── repairs ── */}
      <Section id="pu-repairs" title={tr('Repairs')} sub={tr('What was reported on this unit, open ones first.')}
        action={canManage && <Link className="btn btn-secondary tl-btn" to={'/pokimaintenance?unit=' + u.id}>{tr('Report a repair')}</Link>}>
        {!f.repairs.length ? <p className="pku-empty">{tr('No repairs reported on this unit.')}</p> : (
          <ul className="pk-list">
            {openRepairs.concat(f.repairs.filter((r) => !openRepairs.includes(r))).map((r) => (
              <li key={r.id}>
                <span className="pk-list-main"><strong>{r.title}</strong><span className="dk-muted tl-small">{tr('reported {date}', { date: fmtDate(r.reportedOn) })}{r.assignedToName ? ' · ' + r.assignedToName : ''}{r.cost ? ' · ' + money(r.cost, r.currency) : ''}</span></span>
                <span className="pk-list-side">
                  {(r.priority === 'high' || r.priority === 'urgent') && openRepairs.includes(r) && <Status tone="bad">{codeLabel(r.priority)}</Status>}
                  <Status tone={openRepairs.includes(r) ? 'warn' : 'good'}>{codeLabel(r.status)}</Status>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      {/* ── history ── */}
      <Section id="pu-history" title={tr('Every booking')} sub={tr('Who has had the unit, newest first.')} card>
        {!f.bookings.length ? <p className="pku-empty">{tr('Never booked.')}</p> : (
          <ul className="pk-list">
            {f.bookings.map((b) => (
              <li key={b.id}>
                <span className="pk-list-main"><strong>{b.tenantName}</strong><span className="dk-muted tl-small">{b.bookingNo} · {fmtDate(b.startDate)} – {fmtDate(b.endDate)} · {b.durationLabel}</span></span>
                <span className="pk-list-side"><strong>{money(b.rentTotal, b.currency)}</strong><Status tone={b.status === 'active' ? 'good' : b.status === 'draft' ? 'info' : 'muted'}>{codeLabel(b.status)}</Status></span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Glossary items={[
        [tr('Owed now'), tr('What the tenants have not paid yet on this unit\'s bills. Overdue means past the due date.')],
        [tr('Charges that repeat'), tr('Rent and service charge (CAM) the system bills by itself on their day, for as long as the booking runs.')],
        [tr('Billed to Poki'), tr('While a unit stands empty, its utilities and service charge are billed to Poki itself: a cost, not money owed.')]
      ]} />

      {photo && <MeterPhotoViewer reading={photo} canManage={canManage} utilityLabel={codeLabel} fmtDate={fmtDate} onClose={() => setPhoto(null)} onChanged={() => { setPhoto(null); load(); }} />}
    </div>
  );
}
