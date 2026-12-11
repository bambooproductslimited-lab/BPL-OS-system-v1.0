import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from '../api/client';
import DateRangePicker from '../components/DateRangePicker';
import { fmtDate } from '../components/DashKit';
import { rowsToCsv, downloadCsv } from '../lib/csvExport';
import { activeIntlLocale, tr } from '../lib/i18n.jsx';
import { Face } from './AttendanceFun';
import './AttendanceReport.css';

// The attendance report (backend attendanceSummary.service.js): for a
// range, the totals; who is late again and again, set apart from who is late
// now and then and who is always on time; every person's line (days
// expected, worked, late, missed, on leave, hours, when they usually arrive,
// minutes late, the worst day, shifts left open); each group (department);
// and the days of the week. Sorted by any column, downloaded as a
// spreadsheet or printed. PunctualityBoard is the same groups, shown on the
// attendance page itself.

const GROUPS = [
  { key: 'always', tone: 'bad', icon: '⏰', title: () => tr('Always late'), sub: () => tr('Late on half or more of the days they worked') },
  { key: 'often', tone: 'warn', icon: '🐢', title: () => tr('Often late'), sub: () => tr('Late on a quarter or more of their days') },
  { key: 'sometimes', tone: 'mild', icon: '🙂', title: () => tr('Late now and then'), sub: () => tr('Late at least once') },
  { key: 'onTime', tone: 'good', icon: '⭐', title: () => tr('Always on time'), sub: () => tr('Never late, over 3 days or more') },
  { key: 'notEnough', tone: 'none', icon: '…', title: () => tr('Too few days to say'), sub: () => tr('Worked fewer than 3 days') },
  { key: 'noShift', tone: 'none', icon: '❔', title: () => tr('No start time set'), sub: () => tr('Lateness cannot be judged: give them a shift on their record') }
];

function arrivalText(m) {
  if (m === null || m === undefined) return '—';
  if (m === 0) return tr('on the dot');
  return m < 0 ? tr('{n} min early', { n: -m }) : tr('{n} min late', { n: m });
}
function weekdayName(w) { return new Date(Date.UTC(2024, 0, 7 + w)).toLocaleDateString(activeIntlLocale(), { weekday: 'short', timeZone: 'UTC' }); }
function pctText(v) { return v === null || v === undefined ? '—' : v + '%'; }

// The groups as columns of people: who is late again and again first.
export function PunctualityBoard({ data, onPick, compact }) {
  if (!data || !data.people.length) return null;
  const shown = GROUPS.filter((g) => data.groups[g.key] > 0 && (!compact || g.key !== 'notEnough'));
  return (
    <div className={'arp-board' + (compact ? ' is-compact' : '')}>
      {shown.map((g) => {
        const people = data.people.filter((p) => p.group === g.key);
        return (
          <section key={g.key} className={'arp-col is-' + g.tone}>
            <header>
              <span className="arp-col-ico" aria-hidden="true">{g.icon}</span>
              <span className="arp-col-t"><strong>{g.title()}</strong><small>{g.sub()}</small></span>
              <b className="arp-col-n">{people.length}</b>
            </header>
            <ul>
              {people.slice(0, compact ? 8 : 200).map((p) => (
                <li key={p.employeeId}>
                  <button type="button" onClick={onPick ? () => onPick(p) : undefined} disabled={!onPick}>
                    <Face name={p.name} size={30} ring={g.tone === 'bad' ? 'late' : g.tone === 'good' ? 'now' : undefined} />
                    <span className="arp-who"><strong>{p.name}</strong><small>{p.positionTitle || p.department}</small></span>
                    <span className="arp-fig">
                      {g.key === 'onTime' || g.key === 'notEnough' || g.key === 'noShift'
                        ? <><b>{p.worked}</b><small>{tr('days')}</small></>
                        : <><b>{p.late}/{p.worked}</b><small>{tr('{n} min avg', { n: p.averageMinutesLate })}</small></>}
                    </span>
                  </button>
                </li>
              ))}
              {compact && people.length > 8 && <li className="arp-more">{tr('+{n} more', { n: people.length - 8 })}</li>}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

const COLS = [
  ['name', () => tr('Employee')], ['group', () => tr('Punctuality')], ['expected', () => tr('Expected')], ['worked', () => tr('Worked')],
  ['attendancePercent', () => tr('Attendance')], ['late', () => tr('Late')], ['onTimePercent', () => tr('On time')], ['averageMinutesLate', () => tr('Avg late')],
  ['worstMinutes', () => tr('Worst')], ['usualArrival', () => tr('Usually arrives')], ['absent', () => tr('Missed')], ['leave', () => tr('Leave')],
  ['hours', () => tr('Hours')], ['openShifts', () => tr('Not clocked out')]
];

export default function AttendanceReport({ companies, departments, initial, onClose }) {
  const [range, setRange] = useState(initial.range);
  const [companyId, setCompanyId] = useState(initial.companyId || '');
  const [departmentId, setDepartmentId] = useState(initial.departmentId || '');
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [sort, setSort] = useState(null); // { key, dir }
  const [only, setOnly] = useState(''); // a punctuality group
  const [open, setOpen] = useState(null); // a person's days

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const q = new URLSearchParams({ from: range.from, to: range.to });
      if (companyId) q.set('companyId', companyId);
      if (departmentId) q.set('departmentId', departmentId);
      setData(await api.get('/attendance/summary?' + q.toString()));
    } catch (e) { setError(e.message); } finally { setLoading(false); }
  }, [range.from, range.to, companyId, departmentId]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const esc = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', esc);
    document.body.classList.add('arp-printing');
    return () => { window.removeEventListener('keydown', esc); document.body.classList.remove('arp-printing'); };
  }, [onClose]);

  const groupName = (k) => (GROUPS.find((g) => g.key === k) || GROUPS[0]).title();
  const people = data ? data.people.filter((p) => !only || p.group === only) : [];
  const sorted = sort ? people.slice().sort((a, b) => {
    const x = sort.key === 'group' ? GROUPS.findIndex((g) => g.key === a.group) : a[sort.key];
    const y = sort.key === 'group' ? GROUPS.findIndex((g) => g.key === b.group) : b[sort.key];
    const nx = x === null || x === undefined ? -Infinity : x, ny = y === null || y === undefined ? -Infinity : y;
    return (typeof nx === 'string' ? String(nx).localeCompare(String(ny)) : nx - ny) * (sort.dir === 'asc' ? 1 : -1);
  }) : people;
  function sortBy(k) { setSort((s) => (!s || s.key !== k ? { key: k, dir: k === 'name' ? 'asc' : 'desc' } : s.dir === 'desc' ? { key: k, dir: 'asc' } : null)); }
  const company = companies.find((c) => c.id === companyId);
  const dept = departments.find((d) => d.id === departmentId);
  const scope = [company ? company.name : tr('All companies'), dept ? dept.name : ''].filter(Boolean).join(' · ');

  function csv() {
    const head = [tr('Employee ID'), tr('Employee'), tr('Title'), tr('Department'), tr('Company'), tr('Punctuality'), tr('Days expected'), tr('Days worked'), tr('Attendance %'),
      tr('Days late'), tr('On time %'), tr('Total minutes late'), tr('Average minutes late'), tr('Worst minutes'), tr('Worst day'), tr('Usually arrives (min after start)'),
      tr('Days missed'), tr('Leave days'), tr('Rest days'), tr('Holidays'), tr('Hours worked'), tr('Not clocked out'), tr('Shift')];
    const body = sorted.map((p) => [p.code, p.name, p.positionTitle || '', p.department || '', p.company || '', groupName(p.group), p.expected, p.worked, p.attendancePercent ?? '',
      p.late, p.onTimePercent ?? '', p.minutesLate, p.averageMinutesLate, p.worstMinutes, p.worstDate || '', p.usualArrival ?? '', p.absent, p.leave, p.off, p.holiday, p.hours, p.openShifts,
      p.hasShift ? (p.shiftName || tr('shift times on the employee')) : tr('NO SHIFT SET')]);
    downloadCsv('attendance-report-' + range.from + '-to-' + range.to + '.csv', rowsToCsv([head, ...body]));
  }

  const t = data && data.totals;
  const maxLate = data ? Math.max(1, ...data.weekdays.map((w) => w.latePercent || 0)) : 1;
  return createPortal(
    <div className="arp att" role="dialog" aria-modal="true" aria-labelledby="arp-h">
      <div className="arp-sheet">
        <header className="arp-top">
          <div>
            <p className="arp-eyebrow">{scope} · {fmtDate(range.from)} – {fmtDate(range.to)}</p>
            <h2 id="arp-h">{tr('Attendance report')}</h2>
          </div>
          <div className="arp-tools">
            <DateRangePicker value={range} onChange={setRange} />
            <select className="input" value={companyId} onChange={(e) => { setCompanyId(e.target.value); setDepartmentId(''); }} aria-label={tr('Company')}>
              <option value="">{tr('All companies')}</option>
              {companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            <select className="input" value={departmentId} onChange={(e) => setDepartmentId(e.target.value)} aria-label={tr('Department')}>
              <option value="">{tr('All departments')}</option>
              {departments.filter((d) => !companyId || d.companyId === companyId).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
            <button type="button" className="btn btn-secondary" disabled={!data || !data.people.length} onClick={csv}>⬇ {tr('Spreadsheet (.csv)')}</button>
            <button type="button" className="btn btn-secondary" disabled={!data || !data.people.length} onClick={() => window.print()}>🖨️ {tr('Print / PDF')}</button>
            <button type="button" className="btn btn-primary" onClick={onClose}>{tr('Close')}</button>
          </div>
        </header>

        {error && <div className="error-banner" role="alert">{error}</div>}
        {loading && !data && <p className="dk-muted">{tr('Loading…')}</p>}
        {data && !data.people.length && <p className="arp-empty">{tr('Nobody to report on for these dates.')}</p>}

        {t && data.people.length > 0 && (
          <>
            <div className="arp-tiles">
              <div><b>{pctText(t.attendancePercent)}</b><span>{tr('attendance')}</span><small>{tr('{worked} of {expected} expected days worked', { worked: t.worked, expected: t.expected })}</small></div>
              <div className={t.onTimePercent !== null && t.onTimePercent < 80 ? 'is-bad' : ''}><b>{pctText(t.onTimePercent)}</b><span>{tr('on time')}</span><small>{tr('{n} late days, {m} min late on average', { n: t.late, m: t.averageMinutesLate })}</small></div>
              <div className={data.groups.always ? 'is-bad' : ''}><b>{data.groups.always}</b><span>{tr('always late')}</span><small>{tr('{n} more often late', { n: data.groups.often })}</small></div>
              <div className={t.absent ? 'is-warn' : ''}><b>{t.absent}</b><span>{tr('missed days')}</span><small>{tr('no record and no leave')}</small></div>
              <div><b>{t.hours}</b><span>{tr('hours worked')}</span><small>{tr('{n} people', { n: t.people })}</small></div>
              <div className={t.openShifts ? 'is-warn' : ''}><b>{t.openShifts}</b><span>{tr('not clocked out')}</span><small>{tr('closed by the system')}</small></div>
            </div>

            <h3 className="arp-h3">{tr('Punctuality')}</h3>
            <p className="arp-note">{tr('Late means after their own start time plus the grace minutes. Press a person for their days.')}</p>
            <PunctualityBoard data={data} onPick={setOpen} />

            <div className="arp-two">
              <section>
                <h3 className="arp-h3">{tr('Days of the week')}</h3>
                <p className="arp-note">{tr('How often people are late on each day of the week.')}</p>
                <ul className="arp-week">
                  {[1, 2, 3, 4, 5, 6, 0].map((w) => {
                    const d = data.weekdays[w];
                    return (
                      <li key={w} title={tr('{late} late of {worked} days worked', { late: d.late, worked: d.worked })}>
                        <span>{weekdayName(w)}</span>
                        <span className="arp-bar"><i style={{ width: ((d.latePercent || 0) / maxLate) * 100 + '%' }} /></span>
                        <b>{pctText(d.latePercent)}</b>
                      </li>
                    );
                  })}
                </ul>
              </section>
              <section>
                <h3 className="arp-h3">{tr('By group')}</h3>
                <p className="arp-note">{tr('The least punctual group first.')}</p>
                <table className="arp-table is-small">
                  <thead><tr><th>{tr('Group')}</th><th className="is-num">{tr('People')}</th><th className="is-num">{tr('Attendance')}</th><th className="is-num">{tr('On time')}</th><th className="is-num">{tr('Always late')}</th></tr></thead>
                  <tbody>{data.departments.map((d) => (
                    <tr key={d.company + d.department}><td>{d.department}<small> · {d.company}</small></td><td className="is-num">{d.people}</td><td className="is-num">{pctText(d.attendancePercent)}</td>
                      <td className={'is-num' + (d.onTimePercent !== null && d.onTimePercent < 80 ? ' is-bad' : '')}>{pctText(d.onTimePercent)}</td><td className="is-num">{d.alwaysLate || ''}</td></tr>
                  ))}</tbody>
                </table>
              </section>
            </div>

            <div className="arp-h3-row">
              <h3 className="arp-h3">{tr('Every person')}</h3>
              <div className="arp-chips" role="group" aria-label={tr('Show')}>
                <button type="button" className={only === '' ? 'is-on' : ''} onClick={() => setOnly('')}>{tr('Everyone')} <b>{data.people.length}</b></button>
                {GROUPS.filter((g) => data.groups[g.key]).map((g) => (
                  <button key={g.key} type="button" className={'is-' + g.tone + (only === g.key ? ' is-on' : '')} onClick={() => setOnly(only === g.key ? '' : g.key)}>{g.title()} <b>{data.groups[g.key]}</b></button>
                ))}
              </div>
            </div>
            <div className="arp-table-wrap">
              <table className="arp-table">
                <thead>
                  <tr>{COLS.map(([k, label]) => (
                    <th key={k} className={k === 'name' || k === 'group' ? '' : 'is-num'} aria-sort={sort && sort.key === k ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                      <button type="button" onClick={() => sortBy(k)}>{label()}<span aria-hidden="true">{sort && sort.key === k ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : ''}</span></button>
                    </th>
                  ))}</tr>
                </thead>
                <tbody>
                  {sorted.map((p) => {
                    const g = GROUPS.find((x) => x.key === p.group) || GROUPS[0];
                    return (
                      <tr key={p.employeeId} className={'is-' + g.tone} onClick={() => setOpen(p)}>
                        <td className="arp-name"><Face name={p.name} size={26} /><span><strong>{p.name}</strong><small>{[p.code, p.positionTitle, p.department].filter(Boolean).join(' · ')}</small></span></td>
                        <td><span className={'arp-pill is-' + g.tone}>{g.title()}</span></td>
                        <td className="is-num">{p.expected}</td>
                        <td className="is-num">{p.worked}</td>
                        <td className="is-num">{pctText(p.attendancePercent)}</td>
                        <td className={'is-num' + (p.late ? ' is-bad' : '')}>{p.late || '—'}</td>
                        <td className="is-num">{pctText(p.onTimePercent)}</td>
                        <td className="is-num">{p.late ? tr('{n} min', { n: p.averageMinutesLate }) : '—'}</td>
                        <td className="is-num">{p.worstMinutes ? <>{tr('{n} min', { n: p.worstMinutes })}<small> {fmtDate(p.worstDate)}</small></> : '—'}</td>
                        <td className="is-num">{arrivalText(p.usualArrival)}</td>
                        <td className={'is-num' + (p.absent ? ' is-warn' : '')}>{p.absent || '—'}</td>
                        <td className="is-num">{p.leave || '—'}</td>
                        <td className="is-num">{p.hours}</td>
                        <td className="is-num">{p.openShifts || '—'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      {open && (
        <div className="dialog-backdrop arp-person-back" onClick={() => setOpen(null)}>
          <div className="dialog arp-person" role="dialog" aria-modal="true" aria-labelledby="arp-p-h" onClick={(e) => e.stopPropagation()}>
            <div className="arp-person-head"><Face name={open.name} size={44} /><div><h2 id="arp-p-h">{open.name}</h2><p className="dk-muted">{[open.code, open.positionTitle, open.department, open.company].filter(Boolean).join(' · ')}</p></div></div>
            <p><span className={'arp-pill is-' + (GROUPS.find((g) => g.key === open.group) || GROUPS[0]).tone}>{groupName(open.group)}</span> {open.hasShift ? tr('Measured against {shift}.', { shift: open.shiftName || tr('the shift times on their record') }) : tr('No start time is set on their record, so lateness cannot be judged.')}</p>
            <dl className="arp-person-grid">
              <div><dt>{tr('Worked')}</dt><dd>{tr('{worked} of {expected} days', { worked: open.worked, expected: open.expected })}</dd></div>
              <div><dt>{tr('Late')}</dt><dd>{tr('{n} days', { n: open.late })} · {tr('{n} min in all', { n: open.minutesLate })}</dd></div>
              <div><dt>{tr('Usually arrives')}</dt><dd>{arrivalText(open.usualArrival)}</dd></div>
              <div><dt>{tr('Worst')}</dt><dd>{open.worstMinutes ? tr('{n} min late on {date}', { n: open.worstMinutes, date: fmtDate(open.worstDate) }) : '—'}</dd></div>
              <div><dt>{tr('Missed')}</dt><dd>{open.absent || '—'}</dd></div>
              <div><dt>{tr('Hours')}</dt><dd>{tr('{h} h, {a} h a day', { h: open.hours, a: open.averageHours })}</dd></div>
            </dl>
            {open.lateDates.length > 0 && <><h4>{tr('Days late')}</h4><p className="arp-dates">{open.lateDates.map((d) => <span key={d} className="is-bad">{fmtDate(d)}</span>)}</p></>}
            {open.absentDates.length > 0 && <><h4>{tr('Days missed')}</h4><p className="arp-dates">{open.absentDates.map((d) => <span key={d} className="is-warn">{fmtDate(d)}</span>)}</p></>}
            <div className="dialog-actions"><button type="button" className="btn btn-primary" onClick={() => setOpen(null)}>{tr('Close')}</button></div>
          </div>
        </div>
      )}
    </div>,
    document.body
  );
}
