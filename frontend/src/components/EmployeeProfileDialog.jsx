import { useEffect, useState } from 'react';
import Photo from './Photo';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { isPdf, toPreviewUrl } from '../lib/previewUrl';
import { tr, msg, activeIntlLocale } from '../lib/i18n.jsx';
import './EmployeeProfileDialog.css';
import { codeLabel } from '../lib/codeLabels.js';
import { woStatusLabel } from '../lib/workOrders.js';

const ID_SLOT_LABELS = { id_front: msg('ID — front'), id_back: msg('ID — back'), passport: msg('Passport') };
const EMPLOYMENT_TYPE_LABELS = { permanent: msg('Permanent'), contract: msg('Contract'), casual: msg('Casual'), day_rate: msg('By day') };

// Full-detail read-only preview for one employee — profile fields, recent
// attendance, leave history, and open tasks — via the existing
// GET /api/employees/:id/profile endpoint (backend/src/services/
// employees.service.js's profile()), which was built early on but never
// had a frontend consumer until now. Visibility/access matches whatever
// the Employee directory itself already enforces (employee.read, scoped
// by visibleEmployee() — same department unless employee.read.all).

function fmtDate(iso) {
  if (!iso) return '—';
  return new Date(iso.length > 10 ? iso : iso + 'T00:00').toLocaleDateString(activeIntlLocale(), { day: '2-digit', month: 'short', year: 'numeric' });
}
// "14 March" from MM-DD; age in whole years from YYYY-MM-DD.
function birthdayText(mmdd) { return new Date('2000-' + mmdd + 'T00:00:00Z').toLocaleDateString(activeIntlLocale(), { day: 'numeric', month: 'long', timeZone: 'UTC' }); }
function ageOf(iso) {
  const b = new Date(iso + 'T00:00:00Z'), n = new Date();
  let y = n.getUTCFullYear() - b.getUTCFullYear();
  if (n.getUTCMonth() < b.getUTCMonth() || (n.getUTCMonth() === b.getUTCMonth() && n.getUTCDate() < b.getUTCDate())) y--;
  return y;
}
function fmtTime(t) {
  if (!t) return '—';
  return t.slice(0, 5);
}
function fmtMoney(n) { return 'GHS ' + Number(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }

function tagClass(status) {
  if (['approved', 'present', 'active', 'completed'].includes(status)) return 'tag-neutral';
  if (['pending', 'late', 'in_progress', 'under_review', 'scheduled', 'waiting', 'not_started'].includes(status)) return 'tag-outline';
  if (['rejected', 'absent', 'terminated', 'cancelled'].includes(status)) return 'tag-accent';
  return 'tag-neutral';
}

export default function EmployeeProfileDialog({ employeeId, onClose }) {
  const { can } = useAuth();
  const canViewIdDocs = can('employee.write');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [idSlots, setIdSlots] = useState(null);
  const [kioskPin, setKioskPin] = useState(null); // null = not fetched yet, { hasPin, pin }
  const [kioskPinLoading, setKioskPinLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    api.get('/employees/' + employeeId + '/profile')
      .then((d) => { if (!cancelled) setData(d); })
      .catch((err) => { if (!cancelled) setError(err.message); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [employeeId]);

  useEffect(() => {
    if (!canViewIdDocs) return;
    let cancelled = false;
    setIdSlots(null);
    api.get('/employees/' + employeeId + '/id-documents')
      .then(async (slots) => {
        const withUrls = await Promise.all(slots.map(async (s) => {
          if (!s.fileName) return s;
          try {
            const { url } = await api.get('/employees/' + employeeId + '/id-documents/' + s.kind + '/download');
            return { ...s, url: url };
          } catch {
            return s;
          }
        }));
        if (!cancelled) setIdSlots(withUrls);
      })
      .catch(() => { if (!cancelled) setIdSlots([]); });
    return () => { cancelled = true; };
  }, [employeeId, canViewIdDocs]);

  useEffect(() => { setKioskPin(null); }, [employeeId]);

  // Fetched only on click, not on dialog open — so a PIN isn't decrypted
  // and pulled over the wire just from someone glancing at a profile.
  // Every successful reveal is audit-logged server-side (kiosk.service.js).
  async function revealKioskPin() {
    setKioskPinLoading(true);
    try {
      setKioskPin(await api.get('/employees/' + employeeId + '/kiosk-pin'));
    } catch {
      setKioskPin({ hasPin: true, pin: null, error: true });
    } finally {
      setKioskPinLoading(false);
    }
  }

  const e = data && data.employee;

  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div className="dialog employee-profile-dialog" onClick={(ev) => ev.stopPropagation()}>
        {loading && <div className="eyebrow">{tr('Loading…')}</div>}
        {error && <div className="error-banner">{error}</div>}

        {e && (
          <>
            <div className="employee-profile-head">
              <Photo id={e.id} name={e.firstName + ' ' + e.lastName} photo={e.photo} size={56} />
              <div className="employee-profile-who">
                <h2 className="employee-profile-name">{e.firstName} {e.lastName}</h2>
                <div className="employee-profile-sub">{e.code} · {e.positionTitle || '—'}</div>
              </div>
              <span className={'tag ' + tagClass(e.status)}>{codeLabel(e.status)}</span>
            </div>

            <div className="employee-profile-grid">
              <div><div className="employee-profile-label">{tr('Group')}</div><div>{data.departmentName}</div></div>
              <div><div className="employee-profile-label">{tr('Reports to')}</div><div>{data.managerName}</div></div>
              <div><div className="employee-profile-label">{tr('Work email')}</div><div>{e.email}</div></div>
              <div><div className="employee-profile-label">{tr('Phone')}</div><div>{e.phone || '—'}</div></div>
              <div><div className="employee-profile-label">{tr('Employment type')}</div><div>{EMPLOYMENT_TYPE_LABELS[e.employmentType] ? tr(EMPLOYMENT_TYPE_LABELS[e.employmentType]) : e.employmentType}</div></div>
              <div><div className="employee-profile-label">{tr('Hire date')}</div><div>{fmtDate(e.hireDate)}</div></div>
              {e.birthday && <div><div className="employee-profile-label">{tr('Birthday')}</div><div>{birthdayText(e.birthday)}{e.dateOfBirth ? ' · ' + tr('{n} years old', { n: ageOf(e.dateOfBirth) }) : ''}</div></div>}
              <div><div className="employee-profile-label">{tr('Location')}</div><div>{e.location || '—'}</div></div>
              <div><div className="employee-profile-label">{tr('Shift')}</div><div>{e.shift || '—'}{e.secondShiftStart ? ' · ' + tr('2nd shift {start}–{end}', { start: e.secondShiftStart, end: e.secondShiftEnd }) : ''}</div></div>
              <div><div className="employee-profile-label">{tr('Work week')}</div><div>{e.workDays === 'mon_fri' ? tr('Monday to Friday') : e.workDays === 'all' ? tr('Every day') : tr('Monday to Saturday')}</div></div>
              {e.payCycle !== undefined && (
                <>
                  <div><div className="employee-profile-label">{tr('Pay cycle')}</div><div style={{ textTransform: 'capitalize' }}>{e.payCycle}</div></div>
                  <div><div className="employee-profile-label">{tr('Daily rate')}</div><div>{fmtMoney(e.dailyRate)}</div></div>
                  <div><div className="employee-profile-label">{tr('Hourly rate')}</div><div>{e.hourlyRate == null ? tr('Not set') : tr('{rate}/hr', { rate: fmtMoney(e.hourlyRate) })}</div></div>
                  {e.basicSalary != null && (
                    <>
                      <div><div className="employee-profile-label">{tr('Basic salary, monthly')}</div><div>{fmtMoney(e.basicSalary)}</div></div>
                      <div><div className="employee-profile-label">{tr('Allowance, monthly')}</div><div>{fmtMoney(e.allowance || 0)}</div></div>
                    </>
                  )}
                  {(e.ssnitSalary != null || e.basicSalary != null) && <div><div className="employee-profile-label">{tr('Salary for SSNIT')}</div><div>{fmtMoney(e.ssnitSalary != null ? e.ssnitSalary : e.basicSalary)}{e.ssnitSalary == null ? ' · ' + tr('the basic salary') : ''}</div></div>}
                  <div><div className="employee-profile-label">{tr('SSNIT number')}</div><div>{e.ssnitNumber || tr('Not set')}</div></div>
                  <div><div className="employee-profile-label">{tr('TIN')}</div><div>{e.tin || tr('Not set')}</div></div>
                  <div><div className="employee-profile-label">{tr('Ghana Card number')}</div><div>{e.ghanaCard || tr('Not set')}</div></div>
                </>
              )}
              {canViewIdDocs && (
                <div>
                  <div className="employee-profile-label">{tr('Kiosk PIN')}</div>
                  <div>
                    {kioskPin === null && (
                      <button type="button" className="btn btn-secondary" style={{ fontSize: 12 }} disabled={kioskPinLoading} onClick={revealKioskPin}>
                        {kioskPinLoading ? tr('Loading…') : tr('Show')}
                      </button>
                    )}
                    {kioskPin && kioskPin.error && <span>{tr('Couldn\'t load — try again.')}</span>}
                    {kioskPin && !kioskPin.error && !kioskPin.hasPin && <span>{tr('Not set')}</span>}
                    {kioskPin && !kioskPin.error && kioskPin.hasPin && kioskPin.pin && <span style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 600 }}>{kioskPin.pin}</span>}
                    {kioskPin && !kioskPin.error && kioskPin.hasPin && !kioskPin.pin && <span>{tr('Set before this feature existed — reset it via "Kiosk PIN" to make it viewable.')}</span>}
                  </div>
                </div>
              )}
            </div>

            {canViewIdDocs && (
              <div className="employee-profile-section">
                <div className="employee-profile-section-title">{tr('ID & passport')}</div>
                {idSlots === null ? (
                  <div className="eyebrow">{tr('Loading…')}</div>
                ) : (
                  <div className="employee-profile-iddocs">
                    {idSlots.map((s) => (
                      <div className="employee-profile-iddoc" key={s.kind}>
                        <div className="employee-profile-label">{tr(ID_SLOT_LABELS[s.kind])}</div>
                        {s.fileName && s.url ? (
                          isPdf(s.fileName) ? (
                            <a href={toPreviewUrl(s.url, s.fileName)} target="_blank" rel="noopener noreferrer" className="employee-profile-iddoc-pdf">{tr('View PDF —')} {s.fileName}</a>
                          ) : (
                            <a href={s.url} target="_blank" rel="noopener noreferrer">
                              <img src={s.url} alt={tr(ID_SLOT_LABELS[s.kind])} className="employee-profile-iddoc-img" />
                            </a>
                          )
                        ) : (
                          <div className="employee-profile-iddoc-empty">{tr('Not uploaded')}</div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="employee-profile-section">
              <div className="employee-profile-section-title">{tr('Recent attendance')}</div>
              {data.attendance.length ? (
                <table className="table employee-profile-table">
                  <thead><tr><th>{tr('Date')}</th><th>{tr('Status')}</th><th>{tr('Clock in')}</th><th>{tr('Clock out')}</th></tr></thead>
                  <tbody>
                    {data.attendance.map((a) => (
                      <tr key={a.id}>
                        <td>{fmtDate(a.date)}</td>
                        <td><span className={'tag ' + tagClass(a.status)}>{codeLabel(a.status)}</span></td>
                        <td>{fmtTime(a.clock_in)}</td>
                        <td>{fmtTime(a.clock_out)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : <p className="table-empty">{tr('No attendance records yet.')}</p>}
            </div>

            <div className="employee-profile-section">
              <div className="employee-profile-section-title">{tr('Leave')}</div>
              {data.leave.length ? (
                <table className="table employee-profile-table">
                  <thead><tr><th>{tr('Type')}</th><th>{tr('Dates')}</th><th>{tr('Days')}</th><th>{tr('Status')}</th></tr></thead>
                  <tbody>
                    {data.leave.map((l) => (
                      <tr key={l.id}>
                        <td>{l.typeName}</td>
                        <td>{fmtDate(l.startDate)} – {fmtDate(l.endDate)}</td>
                        <td>{l.days}</td>
                        <td><span className={'tag ' + tagClass(l.status)}>{codeLabel(l.status)}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : <p className="table-empty">{tr('No leave requests yet.')}</p>}
            </div>

            <div className="employee-profile-section">
              <div className="employee-profile-section-title">{tr('Open work orders')}</div>
              {data.tasks.length ? (
                <table className="table employee-profile-table">
                  <thead><tr><th>{tr('Work order')}</th><th>{tr('Status')}</th><th>{tr('Due')}</th></tr></thead>
                  <tbody>
                    {data.tasks.map((t) => (
                      <tr key={t.id}>
                        <td>{t.number ? <span className="employee-profile-wo">{t.number}</span> : null} {t.title}</td>
                        <td><span className={'tag ' + tagClass(t.status)}>{woStatusLabel(t.status, t.board || 'bpl')}</span></td>
                        <td>{fmtDate(t.dueDate)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : <p className="table-empty">{tr('No open work orders.')}</p>}
            </div>
          </>
        )}

        <div className="dialog-actions">
          <button type="button" className="btn btn-secondary" onClick={onClose}>{tr('Close')}</button>
        </div>
      </div>
    </div>
  );
}
