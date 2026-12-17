import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../../api/client';
import { useAuth } from '../../auth/AuthContext';
import ContactButtons from '../../components/ContactButtons';
import { Empty, Icon, Status, fmtDate } from '../../components/DashKit';
import { money } from '../../lib/currency';
import { activeIntlLocale, msg, tr } from '../../lib/i18n.jsx';
import LeadGroupsBox from './LeadGroupsBox';
import LeadChats from './LeadChats';
import ChatReading from './ChatReading';
import { PriorityPanel } from './leadPriority';
import { SendProductsButton } from './SendProducts';
import { StopBanners, StopTiles } from './crmStop';
import { NO_FOLLOW_UP_REASONS, reasonText } from './crmStopReasons';
import '../ToolRoomPage.css'; // styles it uses (the page is loaded on its own)

// What the CRM pages share (pages/crm/*): the stages a lead goes through,
// the lead window, the new-lead form, the spreadsheet import and the site
// visit form. Backed by /api/crm (backend/src/services/crm.service.js).

export const STAGES = [
  { key: 'new', label: msg('New lead'), tone: 'info', help: msg('Just came in. Nobody has spoken to them yet.') },
  { key: 'contacted', label: msg('Contacted'), tone: 'info', help: msg('We have replied or called.') },
  { key: 'follow_up', label: msg('Follow-up'), tone: 'warn', help: msg('Waiting on them, or we owe them a call.') },
  { key: 'qualified', label: msg('Qualified'), tone: 'info', help: msg('Now a prospect: a real job, they know what they want and can pay.') },
  { key: 'quote_sent', label: msg('Quote sent'), tone: 'info', help: msg('They have our price.') },
  { key: 'negotiation', label: msg('Negotiation'), tone: 'warn', help: msg('Agreeing the price, the design or the date.') },
  { key: 'won', label: msg('Won'), tone: 'good', help: msg('They agreed to buy. They become a customer when the first payment comes in.') },
  { key: 'lost', label: msg('Lost'), tone: 'bad', help: msg('They went elsewhere or stopped answering.') }
];
export const OPEN_STAGES = STAGES.slice(0, 6).map((s) => s.key);
// Taken out of the leads: not a lead at all (crmStop.jsx). Not a step on the way.
const NOT_LEAD_STAGE = { key: 'not_lead', label: msg('Not a lead'), tone: 'muted', help: msg('Not a lead: a supplier, staff, a job seeker, a wrong number… Out of Leads and Prospects, and not counted.') };
// Lead → Prospect → Customer (backend migration 0132): the first three
// stages are a lead's, the next three a prospect's, and a won lead becomes a
// customer when they pay (lead.phase: lead, prospect, won, customer, lost).
export const LEAD_STAGES = ['new', 'contacted', 'follow_up'];
export const PROSPECT_STAGES = ['qualified', 'quote_sent', 'negotiation'];
export const PHASES = [
  { key: 'lead', label: msg('Lead'), help: msg('Anyone who comes in: an enquiry, or a contact from a fair, an event or a list.') },
  { key: 'prospect', label: msg('Prospect'), help: msg('A lead being worked on for real: qualified, quoted, or agreeing terms.') },
  { key: 'customer', label: msg('Customer'), help: msg('Has paid. A won prospect becomes a customer with the first payment.') }
];
const PHASE_TAG = { lead: ['info', msg('Lead')], prospect: ['warn', msg('Prospect')], won: ['warn', msg('Won, waiting for payment')], customer: ['good', msg('Customer')], lost: ['bad', msg('Lost')], notlead: ['muted', msg('Not a lead')] };
export function PhaseTag({ phase }) { const t = PHASE_TAG[phase] || PHASE_TAG.lead; return <Status tone={t[0]}>{tr(t[1])}</Status>; }
// Where a lead is on the way: Lead → Prospect → Customer.
export function PhaseTrack({ phase }) {
  const at = phase === 'customer' ? 2 : phase === 'prospect' || phase === 'won' ? 1 : phase === 'lost' || phase === 'notlead' ? -1 : 0;
  return (
    <ol className="crm-phases" aria-label={tr('Lead → Prospect → Customer')}>
      {PHASES.map((p, i) => (
        <li key={p.key} className={i === at ? 'is-now' : i < at ? 'is-done' : ''} title={tr(p.help)}>
          <span className="crm-phase-dot">{i < at ? <Icon name="check" /> : i + 1}</span>
          <span>{tr(p.label)}</span>
        </li>
      ))}
    </ol>
  );
}
export function stage(key) { return key === 'not_lead' ? NOT_LEAD_STAGE : STAGES.find((s) => s.key === key) || STAGES[0]; }
export function StageTag({ value }) { const s = stage(value); return <Status tone={s.tone}>{tr(s.label)}</Status>; }
export const ghs = (n) => money(n, 'GHS');

export function todayISO() { return new Date().toISOString().slice(0, 10); }
export function addDays(iso, n) { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
export function daysUntil(iso) { return iso ? Math.round((new Date(iso + 'T00:00:00Z') - new Date(todayISO() + 'T00:00:00Z')) / 86400000) : null; }
// "3 days overdue", "today", "tomorrow", "in 4 days"
export function followUpText(iso) {
  const d = daysUntil(iso);
  if (d === null) return tr('no follow-up set');
  if (d < 0) return d === -1 ? tr('1 day overdue') : tr('{n} days overdue', { n: -d });
  if (d === 0) return tr('today');
  if (d === 1) return tr('tomorrow');
  return tr('in {n} days', { n: d });
}
export function followUpClass(iso) { const d = daysUntil(iso); return d === null ? '' : d < 0 ? 'is-bad' : d === 0 ? 'is-warn' : ''; }
export function monthLabel(ym) { return new Date(ym + '-01T00:00:00').toLocaleDateString(activeIntlLocale(), { month: 'short', year: '2-digit' }); }

// The CRM settings and the people who can be picked as a rep or assessor.
export function useCrmBasics() {
  const [settings, setSettings] = useState(null);
  const [people, setPeople] = useState([]);
  const load = useCallback(async () => {
    const [s, p] = await Promise.all([api.get('/crm/settings'), api.get('/crm/people')]);
    setSettings(s); setPeople(p);
  }, []);
  useEffect(() => { load().catch(() => {}); }, [load]);
  return { settings, people, reload: load };
}

export function usePerms() {
  const { can } = useAuth();
  return { canManage: can('crm.manage'), canCommission: can('crm.commission'), canCustomer: can('customer.manage') };
}

export function Toast({ text, onDone }) {
  useEffect(() => { if (!text) return undefined; const t = setTimeout(onDone, 3500); return () => clearTimeout(t); }, [text, onDone]);
  return text ? <div className="toast" role="status">{text}</div> : null;
}

// ── a lead's form: new, or its details edited ────────────────────────
export function LeadFields({ form, set, settings, people }) {
  const sources = settings ? settings.sources : [];
  return (
    <div className="tl-form">
      <div className="field"><label htmlFor="cl-name">{tr('Name')}</label><input id="cl-name" className="input" value={form.name} onChange={(e) => set({ name: e.target.value })} required autoFocus /></div>
      <div className="field"><label htmlFor="cl-company">{tr('Company (optional)')}</label><input id="cl-company" className="input" value={form.company} onChange={(e) => set({ company: e.target.value })} /></div>
      <div className="field"><label htmlFor="cl-phone">{tr('Phone')}</label><input id="cl-phone" className="input" type="tel" value={form.phone} onChange={(e) => set({ phone: e.target.value })} /></div>
      <div className="field"><label htmlFor="cl-email">{tr('Email')}</label><input id="cl-email" className="input" type="email" value={form.email} onChange={(e) => set({ email: e.target.value })} /></div>
      <div className="field"><label htmlFor="cl-location">{tr('Location')}</label><input id="cl-location" className="input" value={form.location} onChange={(e) => set({ location: e.target.value })} /></div>
      <div className="field">
        <label htmlFor="cl-source">{tr('How they found us')}</label>
        <select id="cl-source" className="input" value={form.source} onChange={(e) => set({ source: e.target.value })}>
          <option value="">{tr('Not known')}</option>
          {sources.map((s) => <option key={s} value={s}>{s}</option>)}
          {form.source && !sources.includes(form.source) && <option value={form.source}>{form.source}</option>}
        </select>
      </div>
      <div className="field tl-span"><label htmlFor="cl-item">{tr('What they want')}</label><input id="cl-item" className="input" placeholder={tr('e.g. sliding door, bamboo bed, 20 poles')} value={form.item} onChange={(e) => set({ item: e.target.value })} /></div>
      <div className="field">
        <label htmlFor="cl-rep">{tr('Sales rep')}</label>
        <select id="cl-rep" className="input" value={form.repId || ''} onChange={(e) => set({ repId: e.target.value })}>
          <option value="">{form.repName ? form.repName + ' ' + tr('(not in the OS)') : tr('Nobody yet')}</option>
          {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </div>
      <div className="field"><label htmlFor="cl-received">{tr('Date received')}</label><input id="cl-received" className="input" type="date" value={form.receivedOn} onChange={(e) => set({ receivedOn: e.target.value })} /></div>
      <div className="field"><label htmlFor="cl-follow">{tr('Next follow-up')}</label><input id="cl-follow" className="input" type="date" value={form.nextFollowUp || ''} onChange={(e) => set({ nextFollowUp: e.target.value })} /></div>
      <div className="field tl-span"><label htmlFor="cl-comments">{tr('Comments')}</label><textarea id="cl-comments" className="input" rows={3} value={form.comments} onChange={(e) => set({ comments: e.target.value })} /></div>
    </div>
  );
}
export function blankLead(meId) {
  return { name: '', company: '', phone: '', email: '', location: '', source: '', item: '', repId: meId || '', repName: '', receivedOn: todayISO(), nextFollowUp: '', comments: '' };
}
function leadToForm(l) {
  return { name: l.name, company: l.company, phone: l.phone, email: l.email, location: l.location, source: l.source, item: l.item, repId: l.repId || '', repName: l.repId ? '' : (l.repName || ''), receivedOn: l.receivedOn, nextFollowUp: l.nextFollowUp || '', comments: l.comments };
}
function formToBody(f) {
  const b = { ...f, nextFollowUp: f.nextFollowUp || null };
  if (!f.repId) { b.repId = null; b.repName = f.repName || ''; }
  return b;
}

export function NewLeadDialog({ settings, people, meId, onClose, onSaved }) {
  const [form, setForm] = useState(() => blankLead(meId));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  async function save(e) {
    e.preventDefault();
    setSaving(true); setError(null);
    try { onSaved(await api.post('/crm/leads', formToBody(form))); } catch (err) { setError(err.message); setSaving(false); }
  }
  return (
    <div className="dialog-backdrop" onClick={() => !saving && onClose()}>
      <form className="dialog tl-dialog crm-dialog" onClick={(e) => e.stopPropagation()} onSubmit={save}>
        <h2>{tr('New lead')}</h2>
        <p className="dialog-body">{tr('Someone asked about a product. Write down who, how to reach them and what they want; the rest can wait.')}</p>
        <LeadFields form={form} set={(p) => setForm((f) => ({ ...f, ...p }))} settings={settings} people={people} />
        {error && <div className="error-banner" role="alert">{error}</div>}
        <div className="dialog-actions">
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={saving}>{tr('Cancel')}</button>
          <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? tr('Saving…') : tr('Add lead')}</button>
        </div>
      </form>
    </div>
  );
}

// ── the lead window ──────────────────────────────────────────────────
const NOTE_ICON = { note: 'doc', call: 'phone', stage: 'arrow', visit: 'calendar', deal: 'cash', priority: 'star' };

export function LeadDialog({ leadId, settings, people, onClose, onChanged, onVisit }) {
  const navigate = useNavigate();
  const { canManage, canCommission, canCustomer } = usePerms();
  const [lead, setLead] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(null);
  const [noteText, setNoteText] = useState('');
  const [noteKind, setNoteKind] = useState('call');
  const [losing, setLosing] = useState(null);
  const [linking, setLinking] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const load = useCallback(async () => {
    try { setLead(await api.get('/crm/leads/' + leadId)); } catch (err) { setError(err.message); }
  }, [leadId]);
  useEffect(() => { load(); }, [load]);

  async function act(fn) {
    setBusy(true); setError(null);
    try { const r = await fn(); if (r && r.id === leadId) setLead(r); else await load(); if (onChanged) onChanged(); return true; } catch (err) { setError(err.message); return false; } finally { setBusy(false); }
  }
  const moveTo = (st, extra) => act(() => api.post('/crm/leads/' + leadId + '/stage', { stage: st, ...extra }));
  const setFollowUp = (iso) => act(() => api.put('/crm/leads/' + leadId, { nextFollowUp: iso }));
  const setNotLead = (on, reason, note) => act(() => api.put('/crm/leads/' + leadId + '/not-lead', { on, reason, note }));
  // Set on the person's profile, it is turned back on there: it holds for all their leads.
  const setNoFollowUp = (on, reason, note) => act(() => (!on && lead.noFollowUp && lead.noFollowUp.onProfile && lead.customerId
    ? api.put('/crm/profiles/' + lead.customerId + '/no-follow-up', { on: false })
    : api.put('/crm/leads/' + leadId + '/no-follow-up', { on, reason, note })));

  async function openLinking() {
    setLinking({ q: '', list: null, kind: 'commission', repId: lead.repId || '' });
    try { const r = await api.get('/crm/invoices-to-link?leadId=' + leadId); setLinking((l) => l && { ...l, list: r.invoices, why: r.why }); } catch (err) { setError(err.message); }
  }
  async function searchInvoices(q) {
    setLinking((l) => ({ ...l, q }));
    try { const r = await api.get('/crm/invoices-to-link?leadId=' + leadId + '&q=' + encodeURIComponent(q)); setLinking((l) => l && l.q === q ? { ...l, list: r.invoices, why: r.why } : l); } catch { /* keep the last list */ }
  }

  if (!lead) {
    return (
      <div className="dialog-backdrop" onClick={onClose}>
        <div className="dialog tl-dialog crm-dialog crm-lead" onClick={(e) => e.stopPropagation()}>{error ? <div className="error-banner">{error}</div> : <div className="eyebrow">{tr('Loading…')}</div>}</div>
      </div>
    );
  }
  const st = stage(lead.stage);
  const isOpen = OPEN_STAGES.includes(lead.stage);
  const today = todayISO();

  return (
    <div className="dialog-backdrop" onClick={() => !busy && onClose()}>
      <div className="dialog tl-dialog crm-dialog crm-lead" role="dialog" aria-modal="true" aria-labelledby="crm-lead-title" onClick={(e) => e.stopPropagation()}>
        <div className="crm-lead-head">
          <div>
            <p className="dk-eyebrow">{lead.ref}{lead.sheetRef ? ' · ' + tr('{ref} in the sheet', { ref: lead.sheetRef }) : ''} · {tr('received {date}', { date: fmtDate(lead.receivedOn) })}</p>
            <h2 id="crm-lead-title">{lead.name}{lead.company ? <span className="dk-muted"> · {lead.company}</span> : null}</h2>
            <p className="dk-muted crm-lead-want">{lead.item ? tr('Wants: {item}', { item: lead.item }) : tr('What they want isn\'t written down yet.')}</p>
          </div>
          <button type="button" className="crm-x" onClick={onClose} aria-label={tr('Close')}><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg></button>
        </div>

        <PhaseTrack phase={lead.phase} />
        {/* the stages, one tap to move */}
        <ol className="crm-steps" aria-label={tr('Stage')}>
          {STAGES.map((s, i) => {
            const at = STAGES.findIndex((x) => x.key === lead.stage);
            const cls = s.key === lead.stage ? ' is-now is-' + s.tone : (lead.stage !== 'lost' && s.key !== 'lost' && i < at ? ' is-done' : '');
            return (
              <li key={s.key} className={'crm-step' + cls + (s.key === 'won' || s.key === 'lost' ? ' is-end' : '')}>
                <button type="button" disabled={!canManage || busy || s.key === lead.stage} title={tr(s.help)}
                  onClick={() => (s.key === 'lost' ? setLosing('') : moveTo(s.key))}>
                  <span className="crm-step-dot">{s.key === 'won' ? <Icon name="check" /> : s.key === 'lost' ? <Icon name="void" /> : i + 1}</span>
                  <span className="crm-step-label">{tr(s.label)}</span>
                </button>
              </li>
            );
          })}
        </ol>
        {lead.stage !== 'not_lead' && <p className="dk-muted tl-small crm-step-help"><StageTag value={lead.stage} /> {lead.phase === 'customer' ? '' : tr(st.help)}{lead.stage === 'lost' && lead.lostReason ? ' ' + tr('Reason: {reason}', { reason: lead.lostReason }) : ''}</p>}
        <StopBanners kind="lead" notLead={lead.stage === 'not_lead'} notLeadWhy={lead.lostReason} noFollowUp={lead.noFollowUp} canManage={canManage} busy={busy} onNotLead={setNotLead} onFollowUp={setNoFollowUp} />
        {losing !== null && (
          <div className="crm-inline">
            <input className="input" autoFocus placeholder={tr('Why was it lost? e.g. price, went elsewhere, no reply')} value={losing} onChange={(e) => setLosing(e.target.value)} />
            <button type="button" className="btn btn-primary" disabled={busy} onClick={async () => { if (await moveTo('lost', { lostReason: losing })) setLosing(null); }}>{tr('Mark as lost')}</button>
            <button type="button" className="btn btn-secondary" onClick={() => setLosing(null)}>{tr('Cancel')}</button>
          </div>
        )}
        {lead.phase === 'won' && <div className="crm-note is-info"><Icon name="clock" /> {tr('Won, waiting for payment. They become a customer when the first payment on their invoice comes in.')}</div>}
        {lead.phase === 'customer' && <div className="crm-note is-good"><Icon name="check" /> {tr('Paid: a customer now.')}</div>}
        {lead.stage === 'won' && !lead.dealCount && <div className="crm-note is-warn"><Icon name="warn" /> {tr('Won, but no sale is linked yet — link its invoice below so the revenue and the rep\'s commission count.')}</div>}
        {lead.sameContact && lead.sameContact.length > 0 && (
          <div className="crm-note is-info"><Icon name="info" /> {tr('Probably the same person as {leads} (same phone or email).', { leads: lead.sameContact.map((x) => x.ref + ' ' + x.name).join(', ') })}</div>
        )}
        {error && <div className="error-banner" role="alert">{error}</div>}

        {/* how much it matters, and why (leadPriority.jsx) */}
        <PriorityPanel lead={lead} canManage={canManage} busy={busy} onSet={(v) => act(() => api.put('/crm/leads/' + leadId + '/priority', { priority: v }))} />

        <div className="crm-lead-grid">
          <div className="crm-lead-col">
            {/* who they are */}
            <section className="crm-box">
              <div className="crm-box-head">
                <h3 className="dk-h3">{tr('Contact')}</h3>
                {canManage && !editing && <button type="button" className="dk-link" onClick={() => setEditing(leadToForm(lead))}>{tr('Edit details')}</button>}
              </div>
              {editing ? (
                <form onSubmit={async (e) => { e.preventDefault(); if (await act(() => api.put('/crm/leads/' + leadId, formToBody(editing)))) setEditing(null); }}>
                  <LeadFields form={editing} set={(p) => setEditing((f) => ({ ...f, ...p }))} settings={settings} people={people} />
                  <div className="dialog-actions crm-box-actions">
                    <button type="button" className="btn btn-secondary" onClick={() => setEditing(null)}>{tr('Cancel')}</button>
                    <button type="submit" className="btn btn-primary" disabled={busy}>{tr('Save')}</button>
                  </div>
                </form>
              ) : (
                <>
                  <dl className="crm-facts">
                    <div><dt>{tr('Phone')}</dt><dd>{lead.phone || '—'}</dd></div>
                    <div><dt>{tr('Email')}</dt><dd>{lead.email || '—'}</dd></div>
                    <div><dt>{tr('Location')}</dt><dd>{lead.location || '—'}</dd></div>
                    <div><dt>{tr('How they found us')}</dt><dd>{lead.source || '—'}</dd></div>
                    <div><dt>{tr('Sales rep')}</dt><dd>{lead.repName || tr('Nobody yet')}</dd></div>
                    <div><dt>{tr('Customer profile')}</dt><dd>{lead.customerName || tr('None yet')}</dd></div>
                  </dl>
                  <LeadGroupsBox lead={lead} canManage={canManage} busy={busy}
                    onAdd={(gid) => act(() => api.post('/crm/groups/' + gid + '/leads', { leadIds: [leadId] }))}
                    onRemove={(gid) => act(() => api.post('/crm/groups/' + gid + '/leads/remove', { leadIds: [leadId] }))} />
                  <div className="crm-contact-row">
                    <ContactButtons name={lead.name} phone={lead.phone} email={lead.email} />
                    {isOpen && <SendProductsButton leadId={leadId} name={lead.name} phone={lead.phone} />}
                  </div>
                  {lead.comments && <p className="crm-comments">{lead.comments}</p>}
                </>
              )}
            </section>
            {/* what they want, read from their chats */}
            {lead.customerId && <ChatReading customerId={lead.customerId} canManage={canManage} />}
            {/* their WhatsApp chat and the others, known by their number or email */}
            <LeadChats conversations={lead.conversations} onOpen={(c) => navigate('/crminbox?c=' + c.id)} />

            {/* when to get back to them */}
            {isOpen && !lead.noFollowUp && (
              <section className="crm-box">
                <h3 className="dk-h3">{tr('Next follow-up')}</h3>
                <p className={'crm-follow ' + followUpClass(lead.nextFollowUp)}>
                  <Icon name="calendar" /> {lead.nextFollowUp ? fmtDate(lead.nextFollowUp) + ' · ' + followUpText(lead.nextFollowUp) : tr('Not set — a lead with no date is easily forgotten.')}
                </p>
                {canManage && (
                  <div className="crm-chips">
                    {[[tr('Tomorrow'), 1], [tr('In 3 days'), 3], [tr('Next week'), 7], [tr('In 2 weeks'), 14]].map(([label, n]) => (
                      <button key={n} type="button" className="ppl-chip" disabled={busy} onClick={() => setFollowUp(addDays(today, n))}>{label}</button>
                    ))}
                    <input className="input crm-date" type="date" aria-label={tr('Pick a date')} value={lead.nextFollowUp || ''} onChange={(e) => e.target.value && setFollowUp(e.target.value)} />
                    {lead.nextFollowUp && <button type="button" className="dk-link" onClick={() => setFollowUp(null)}>{tr('Clear')}</button>}
                  </div>
                )}
              </section>
            )}

            {/* the sale */}
            <section className="crm-box">
              <div className="crm-box-head">
                <h3 className="dk-h3">{tr('Sale')}</h3>
                {canManage && !linking && <button type="button" className="dk-link" onClick={openLinking}>{tr('Link an invoice')}</button>}
              </div>
              {lead.deals.length ? (
                <ul className="dk-rows">
                  {lead.deals.map((d) => (
                    <li key={d.id} className="dk-row crm-deal">
                      <span className={'dk-lead-icon ' + (d.ready ? 'is-good' : 'is-warn')}><Icon name="receipt" /></span>
                      <div className="dk-row-main">
                        <div className="dk-row-title">{d.invoiceNo} · {d.customerName}</div>
                        <div className="dk-muted dk-row-meta">
                          {fmtDate(d.issuedAt)} · {d.discountPct ? tr('{pct}% discount', { pct: d.discountPct }) : tr('no discount')}
                          {d.balance > 0 ? ' · ' + tr('{amount} still owed', { amount: ghs(d.balance) }) : ' · ' + tr('paid in full')}
                        </div>
                        {d.commission !== null && (
                          <div className="dk-muted dk-row-meta">
                            {d.kind === 'kickback' ? tr('Kick-back') : tr('Commission')} {d.repName ? tr('for {name}', { name: d.repName }) : ''}: {tr('{base}% − {disc}% discount = {rate}%', { base: d.baseRate, disc: d.discountPct, rate: d.rate })} → <strong>{ghs(d.commission)}</strong>
                          </div>
                        )}
                      </div>
                      <div className="dk-row-side">
                        <div className="dk-row-amount">{ghs(d.total)}</div>
                        <div className="dk-row-note"><Status tone={d.status === 'paid' ? 'good' : d.status === 'not_eligible' ? 'muted' : d.ready ? 'warn' : 'info'}>
                          {d.status === 'paid' ? tr('Commission paid') : d.status === 'not_eligible' ? tr('No commission') : d.ready ? tr('Commission to pay') : tr('Waiting for payment')}
                        </Status></div>
                        {canManage && d.status !== 'paid' && <button type="button" className="dk-link" onClick={() => act(() => api.del('/crm/deals/' + d.id))}>{tr('Unlink')}</button>}
                      </div>
                    </li>
                  ))}
                </ul>
              ) : !linking && (
                <p className="dk-muted tl-small">
                  {lead.customerId ? tr('When they buy, raise the quotation and invoice for {name}, then link the invoice here.', { name: lead.customerName }) : tr('To quote or invoice them, first create their customer profile.')}
                </p>
              )}
              {!lead.customerId && canManage && canCustomer && !linking && (
                <button type="button" className="btn btn-secondary crm-mt" disabled={busy} onClick={() => act(() => api.post('/crm/leads/' + leadId + '/customer', {}))}>{tr('Create their customer profile')}</button>
              )}
              {lead.customerId && isOpen && <button type="button" className="btn btn-secondary crm-mt" onClick={() => navigate('/quotations')}>{tr('Open quotations')}</button>}
              {linking && (
                <div className="crm-link">
                  <div className="crm-inline">
                    <input className="input" placeholder={tr('Search invoice number or customer')} value={linking.q} onChange={(e) => searchInvoices(e.target.value)} />
                    <select className="input" value={linking.kind} onChange={(e) => setLinking({ ...linking, kind: e.target.value })} aria-label={tr('Who gets the share')}>
                      <option value="commission">{tr('Commission (sales rep)')}</option>
                      <option value="kickback">{tr('Kick-back (someone else)')}</option>
                    </select>
                    <select className="input" value={linking.repId} onChange={(e) => setLinking({ ...linking, repId: e.target.value })} aria-label={tr('Paid to')}>
                      <option value="">{tr('Nobody')}</option>
                      {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                  </div>
                  {!linking.list ? <p className="dk-muted tl-small">{tr('Loading…')}</p> : !linking.list.length ? <Empty icon="receipt">{linking.why ? whyNotLinkable(linking.why) : linking.q.trim() ? tr('No sales invoice that isn\'t linked yet matches "{q}".', { q: linking.q.trim() }) : tr('No sales invoice to link. Raise the invoice first (Quotations & Invoicing), then come back.')}</Empty> : (
                    <ul className="crm-pick">
                      {linking.list.map((iv) => (
                        <li key={iv.id}>
                          <button type="button" disabled={busy} onClick={async () => { if (await act(() => api.post('/crm/leads/' + leadId + '/deals', { invoiceId: iv.id, kind: linking.kind, repId: linking.repId || null }))) setLinking(null); }}>
                            <span><strong>{iv.invoiceNo}</strong> · {iv.customerName}{iv.sameCustomer ? <span className="crm-badge">{tr('this customer')}</span> : null}</span>
                            <span className="dk-muted">{fmtDate(iv.issuedAt)} · {ghs(iv.total)}{iv.balance > 0 ? ' · ' + tr('{amount} owed', { amount: ghs(iv.balance) }) : ''}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                  <button type="button" className="dk-link" onClick={() => setLinking(null)}>{tr('Cancel')}</button>
                </div>
              )}
              {!canCommission && lead.deals.some((d) => d.commission === null) && <p className="dk-muted tl-small">{tr('Commission on another rep\'s sale is only shown to them and to managers.')}</p>}
            </section>

            {/* site visits */}
            <section className="crm-box">
              <div className="crm-box-head">
                <h3 className="dk-h3">{tr('Site visits')}</h3>
                {canManage && onVisit && <button type="button" className="dk-link" onClick={() => onVisit({ leadId: lead.id, client: lead.name, location: lead.location })}>{tr('Book a visit')}</button>}
              </div>
              {lead.visits.length ? (
                <ul className="crm-mini">
                  {lead.visits.map((v) => (
                    <li key={v.id}><Status tone={v.status === 'visited' ? 'good' : v.status === 'cancelled' ? 'muted' : 'info'}>{visitLabel(v.status)}</Status> {fmtDate(v.scheduledOn)}{v.location ? ' · ' + v.location : ''}{v.findings ? <span className="dk-muted"> — {v.findings}</span> : null}</li>
                  ))}
                </ul>
              ) : <p className="dk-muted tl-small">{tr('No visit booked.')}</p>}
            </section>
          </div>

          <div className="crm-lead-col">
            {/* what happened */}
            <section className="crm-box">
              <h3 className="dk-h3">{tr('History')}</h3>
              {canManage && (
                <form className="crm-noteform" onSubmit={async (e) => { e.preventDefault(); if (noteText.trim() && await act(() => api.post('/crm/leads/' + leadId + '/notes', { kind: noteKind, body: noteText }))) setNoteText(''); }}>
                  <div className="dk-segment" role="radiogroup" aria-label={tr('Kind')}>
                    {[['call', tr('Call')], ['note', tr('Note')]].map(([k, label]) => <button key={k} type="button" role="radio" aria-checked={noteKind === k} className={noteKind === k ? 'is-on' : ''} onClick={() => setNoteKind(k)}>{label}</button>)}
                  </div>
                  <textarea className="input" rows={2} placeholder={noteKind === 'call' ? tr('What did they say?') : tr('Anything worth remembering')} value={noteText} onChange={(e) => setNoteText(e.target.value)} />
                  <button type="submit" className="btn btn-primary" disabled={busy || !noteText.trim()}>{tr('Add to history')}</button>
                </form>
              )}
              <ol className="crm-history">
                {lead.notes.map((n) => (
                  <li key={n.id} className={'is-' + n.kind}>
                    <span className="crm-history-icon"><Icon name={NOTE_ICON[n.kind] || 'doc'} /></span>
                    <div>
                      <p className="crm-history-text">
                        {n.kind === 'stage' && n.toStage ? (n.fromStage ? tr('Moved from {from} to {to}.', { from: tr(stage(n.fromStage).label), to: tr(stage(n.toStage).label) }) : tr('Added at the {stage} stage.', { stage: tr(stage(n.toStage).label) })) : null}
                        {n.kind === 'call' ? <strong>{tr('Call')}: </strong> : null}
                        {n.kind === 'priority' ? (n.body === 'high' ? tr('Marked important.') : n.body === 'low' ? tr('Marked low priority.') : tr('Priority back to automatic: worked out from what is known.')) : null}
                        {n.body && n.kind !== 'priority' && !(n.kind === 'stage' && n.body === 'Lead added.') ? ' ' + historyText(n.body) : ''}
                      </p>
                      <p className="dk-muted tl-small">{new Date(n.at).toLocaleString(activeIntlLocale(), { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}{n.by ? ' · ' + n.by : ''}</p>
                    </div>
                  </li>
                ))}
              </ol>
            </section>
            <StopTiles kind="lead" notLead={lead.stage === 'not_lead'} noFollowUp={lead.noFollowUp} canManage={canManage && lead.phase !== 'customer'} followable={isOpen} busy={busy}
              notLeadBlocked={lead.dealCount > 0 ? tr('It has a sale linked, so it is a real lead.') : null} onNotLead={setNotLead} onFollowUp={setNoFollowUp} />
            {canManage && (
              <div className="crm-danger">
                {!confirmDelete ? <button type="button" className="dk-link" disabled={lead.dealCount > 0} title={lead.dealCount > 0 ? tr('A lead with a sale linked is kept.') : undefined} onClick={() => setConfirmDelete(true)}>{tr('Delete this lead')}</button> : (
                  <span className="crm-inline">
                    {tr('Delete {ref} and its history?', { ref: lead.ref })}
                    <button type="button" className="btn btn-danger" disabled={busy} onClick={async () => { setBusy(true); try { await api.del('/crm/leads/' + leadId); if (onChanged) onChanged(); onClose(); } catch (err) { setError(err.message); setBusy(false); } }}>{tr('Delete')}</button>
                    <button type="button" className="btn btn-secondary" onClick={() => setConfirmDelete(false)}>{tr('Keep')}</button>
                  </span>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// The history lines the server writes itself, in the reader's language.
function historyText(body) {
  let m;
  if (body === 'Imported from the spreadsheet.') return tr('Imported from the spreadsheet.');
  if (body === 'Added as a customer.' || body === 'Customer profile created.') return tr('Customer profile created.');
  if (body === 'Moved from the contact lists.') return tr('Moved from the contact lists.');
  if ((m = /^Quotation (.+) sent\.$/.exec(body))) return tr('Quotation {no} sent.', { no: m[1] });
  if ((m = /^Paid (.+) — now a customer\.$/.exec(body))) return tr('Paid {no}: now a customer.', { no: m[1] });
  if (body === 'Linked to the existing customer with the same contact details.') return tr('Linked to the existing customer with the same contact details.');
  if (body === 'Site visit cancelled.') return tr('Site visit cancelled.');
  if (body === 'Put back as a lead.') return tr('Put back as a lead.');
  if (body === 'Follow-ups back on.') return tr('Follow-ups back on.');
  if (body === 'Their profile is just a contact.') return tr('Their profile is just a contact.');
  if ((m = /^Not to be followed up any more \((.+)\)\.$/.exec(body))) return tr('Not to be followed up any more: {why}.', { why: reasonText(m[1], NO_FOLLOW_UP_REASONS) });
  if ((m = /^Sale linked: invoice (.+)\.$/.exec(body))) return tr('Sale linked: invoice {no}.', { no: m[1] });
  if ((m = /^Sale unlinked: invoice (.+)\.$/.exec(body))) return tr('Sale unlinked: invoice {no}.', { no: m[1] });
  if ((m = /^Site visit booked for (\d{4}-\d{2}-\d{2})\.$/.exec(body))) return tr('Site visit booked for {date}.', { date: fmtDate(m[1]) });
  if ((m = /^Site visited\.\s*(.*)$/.exec(body))) return tr('Site visited.') + (m[1] ? ' ' + m[1] : '');
  return body;
}

// Why a searched-for invoice can't be linked to this lead.
function whyNotLinkable(w) {
  if (w.reason === 'linked') return tr('{no} is already linked to lead {ref} ({name}). Unlink it there first if it belongs here.', { no: w.invoiceNo, ref: w.leadRef, name: w.leadName });
  if (w.reason === 'void') return tr('{no} is void, so it can\'t be a sale.', { no: w.invoiceNo });
  if (w.reason === 'notSale') return tr('{no} isn\'t a sales invoice (it is a {kind} bill), so it can\'t be a CRM sale.', { no: w.invoiceNo, kind: w.docKind });
  if (w.reason === 'otherCompany') return tr('{no} belongs to {company}, and the CRM counts sales of its own company only.', { no: w.invoiceNo, company: w.companyName || tr('another company') });
  return tr('There is no invoice {no} in the OS. Check the number, or raise the invoice first.', { no: w.invoiceNo });
}

export function visitLabel(s) { return s === 'visited' ? tr('Visited') : s === 'cancelled' ? tr('Cancelled') : tr('Booked'); }

// ── a site visit's form ──────────────────────────────────────────────
export function VisitDialog({ visit, people, onClose, onSaved, onDeleted }) {
  const [form, setForm] = useState(() => ({
    client: visit.client || '', location: visit.location || '', scheduledOn: visit.scheduledOn || todayISO(), status: visit.status || 'scheduled',
    assessorIds: visit.assessors ? visit.assessors.map((a) => a.id) : [], assessorsText: visit.assessorsText || '', findings: visit.findings || '', leadId: visit.leadId || null
  }));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const set = (p) => setForm((f) => ({ ...f, ...p }));
  async function save(e) {
    e.preventDefault();
    setSaving(true); setError(null);
    try { onSaved(visit.id ? await api.put('/crm/visits/' + visit.id, form) : await api.post('/crm/visits', form)); } catch (err) { setError(err.message); setSaving(false); }
  }
  return (
    <div className="dialog-backdrop crm-over" onClick={() => !saving && onClose()}>
      <form className="dialog tl-dialog crm-dialog" onClick={(e) => e.stopPropagation()} onSubmit={save}>
        <h2>{visit.id ? tr('Site visit') : tr('Book a site visit')}</h2>
        <div className="tl-form">
          <div className="field"><label htmlFor="cv-client">{tr('Client')}</label><input id="cv-client" className="input" value={form.client} onChange={(e) => set({ client: e.target.value })} required /></div>
          <div className="field"><label htmlFor="cv-loc">{tr('Location')}</label><input id="cv-loc" className="input" value={form.location} onChange={(e) => set({ location: e.target.value })} /></div>
          <div className="field"><label htmlFor="cv-date">{tr('Date')}</label><input id="cv-date" className="input" type="date" value={form.scheduledOn} onChange={(e) => set({ scheduledOn: e.target.value })} required /></div>
          <div className="field">
            <span className="tl-label">{tr('Status')}</span>
            <div className="dk-segment" role="radiogroup" aria-label={tr('Status')}>
              {['scheduled', 'visited', 'cancelled'].map((s) => <button key={s} type="button" role="radio" aria-checked={form.status === s} className={form.status === s ? 'is-on' : ''} onClick={() => set({ status: s })}>{visitLabel(s)}</button>)}
            </div>
          </div>
          <div className="field tl-span">
            <span className="tl-label">{tr('Who goes')}</span>
            <div className="crm-people">
              {people.map((p) => (
                <label key={p.id} className={'ppl-chip' + (form.assessorIds.includes(p.id) ? ' is-on' : '')}>
                  <input type="checkbox" className="sr-only" checked={form.assessorIds.includes(p.id)} onChange={(e) => set({ assessorIds: e.target.checked ? [...form.assessorIds, p.id] : form.assessorIds.filter((x) => x !== p.id) })} />
                  {p.name}
                </label>
              ))}
            </div>
            <input className="input crm-mt" placeholder={tr('Anyone else (not in the OS)')} value={form.assessorsText} onChange={(e) => set({ assessorsText: e.target.value })} />
          </div>
          <div className="field tl-span"><label htmlFor="cv-find">{tr('What was found')}</label><textarea id="cv-find" className="input" rows={3} placeholder={tr('Measurements, the site, what the client decided')} value={form.findings} onChange={(e) => set({ findings: e.target.value })} /></div>
        </div>
        {error && <div className="error-banner" role="alert">{error}</div>}
        <div className="dialog-actions">
          {visit.id && onDeleted && <button type="button" className="btn btn-secondary crm-left" disabled={saving} onClick={async () => { setSaving(true); try { await api.del('/crm/visits/' + visit.id); onDeleted(); } catch (err) { setError(err.message); setSaving(false); } }}>{tr('Delete')}</button>}
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={saving}>{tr('Cancel')}</button>
          <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? tr('Saving…') : tr('Save')}</button>
        </div>
      </form>
    </div>
  );
}

// ── "who is this?": spreadsheet names linked to staff ────────────────
// A sales rep or site assessor the import couldn't match to an employee is
// kept as a plain name. Picking the staff member here moves every lead,
// sale and visit carrying that name over at once, and the next import
// remembers it.
export function useUnmatchedNames() {
  const [names, setNames] = useState([]);
  const load = useCallback(() => api.get('/crm/unmatched-names').then(setNames).catch(() => {}), []);
  useEffect(() => { load(); }, [load]);
  return { names, reload: load };
}

export function WhoIsThisDialog({ people, onClose, onDone }) {
  const { canManage } = usePerms();
  const { names, reload } = useUnmatchedNames();
  const [picked, setPicked] = useState({});
  const [busy, setBusy] = useState(null);
  const [done, setDone] = useState([]);
  const [error, setError] = useState(null);
  async function link(n) {
    setBusy(n.name); setError(null);
    try {
      const r = await api.post('/crm/unmatched-names', { name: n.name, employeeId: picked[n.name] });
      setDone((d) => [...d, tr('{name} is {person}: {leads} leads, {deals} sales and {visits} site visits moved over.', { name: n.name, person: r.employeeName, leads: r.leads, deals: r.deals, visits: r.visits })]);
      await reload();
      if (onDone) onDone();
    } catch (err) { setError(err.message); } finally { setBusy(null); }
  }
  return (
    <div className="dialog-backdrop" onClick={() => !busy && onClose()}>
      <div className="dialog tl-dialog crm-dialog" role="dialog" aria-modal="true" aria-labelledby="crm-who-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="crm-who-title">{tr('Who is this?')}</h2>
        <p className="dialog-body">{tr('These names came from the spreadsheet but aren\'t linked to anyone on the staff list. Pick who each one is, and all their leads, sales and site visits move over at once. The next import will remember.')}</p>
        {error && <div className="error-banner" role="alert">{error}</div>}
        {done.map((t, i) => <div key={i} className="crm-note is-good"><Icon name="check" /> {t}</div>)}
        {names.length ? (
          <ul className="dk-rows crm-who">
            {names.map((n) => (
              <li key={n.name} className="dk-row">
                <span className="dk-lead-icon"><Icon name="people" /></span>
                <div className="dk-row-main">
                  <div className="dk-row-title">{n.name}</div>
                  <div className="dk-muted dk-row-meta">{[n.leads ? tr('{n} leads', { n: n.leads }) : null, n.deals ? tr('{n} sales', { n: n.deals }) : null, n.visits ? tr('{n} site visits', { n: n.visits }) : null].filter(Boolean).join(' · ')}</div>
                </div>
                {canManage && (
                  <div className="crm-who-pick">
                    <select className="input" value={picked[n.name] || ''} onChange={(e) => setPicked({ ...picked, [n.name]: e.target.value })} aria-label={tr('Who {name} is', { name: n.name })}>
                      <option value="">{tr('Pick a staff member…')}</option>
                      {people.map((p) => <option key={p.id} value={p.id}>{p.name}{p.position ? ' — ' + p.position : ''}</option>)}
                    </select>
                    <button type="button" className="btn btn-primary tl-btn" disabled={!picked[n.name] || busy === n.name} onClick={() => link(n)}>{busy === n.name ? tr('Linking…') : tr('Link')}</button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        ) : <Empty>{tr('Every name is linked to someone on the staff list.')}</Empty>}
        <p className="dk-muted tl-small">{tr('Not on the staff list at all (an outside carpenter, say)? Leave them as a name — nothing else is needed.')}</p>
        <div className="dialog-actions"><button type="button" className="btn btn-secondary" onClick={onClose}>{tr('Close')}</button></div>
      </div>
    </div>
  );
}

// ── the spreadsheet import ───────────────────────────────────────────
const TAB_LABEL = { leads: msg('Leads'), purchases: msg('Purchases (sales)'), visits: msg('Site visits'), referrals: msg('Referrals'), prospects: msg('Contact lists') };

export function ImportDialog({ onClose, onDone }) {
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  async function send(path, f) {
    const body = new FormData();
    body.append('file', f);
    return api.upload(path, body);
  }
  async function pick(f) {
    setFile(f); setPreview(null); setResult(null); setError(null);
    if (!f) return;
    setBusy(true);
    try { setPreview(await send('/crm/import/preview', f)); } catch (err) { setError(err.message); } finally { setBusy(false); }
  }
  async function run() {
    setBusy(true); setError(null);
    try { setResult(await send('/crm/import', file)); if (onDone) onDone(); } catch (err) { setError(err.message); } finally { setBusy(false); }
  }
  const rows = preview ? [['leads', preview.leads], ['sales', preview.sales], ['visits', preview.visits], ['referrals', preview.referrals], ['prospects', preview.prospects]].filter(([, c]) => c.found) : [];
  const names = { leads: tr('Leads'), sales: tr('Sales (won leads)'), visits: tr('Site visits'), referrals: tr('Referrals'), prospects: tr('Contacts from lists, as new leads') };
  return (
    <div className="dialog-backdrop" onClick={() => !busy && onClose()}>
      <div className="dialog tl-dialog crm-dialog" onClick={(e) => e.stopPropagation()}>
        <h2>{tr('Import from a spreadsheet')}</h2>
        <ol className="crm-howto">
          <li>{tr('Open the Google Sheet (the CRM or the customer leads list).')}</li>
          <li>{tr('File → Download → Microsoft Excel (.xlsx).')}</li>
          <li>{tr('Choose that file here. You see what it holds before anything is saved.')}</li>
        </ol>
        <input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(e) => pick(e.target.files[0] || null)} disabled={busy} />
        {busy && !preview && <p className="dk-muted tl-small">{tr('Reading the workbook…')}</p>}
        {error && <div className="error-banner" role="alert">{error}</div>}
        {preview && !result && (
          <>
            <p className="dk-muted tl-small">{tr('Tabs read: {tabs}. The dashboard, summary and lists are worked out by the OS, so they aren\'t imported.', { tabs: preview.tabs.map((t) => (t.name.trim().toLowerCase() === tr(TAB_LABEL[t.kind]).toLowerCase() ? t.name : t.name + ' → ' + tr(TAB_LABEL[t.kind]))).join(', ') })}</p>
            <ul className="dk-rows">
              {rows.map(([k, c]) => (
                <Row2 key={k} title={names[k]} meta={c.already ? tr('{n} already in the OS — left as they are', { n: c.already }) : tr('none in the OS yet')} amount={tr('{n} new', { n: c.new })} />
              ))}
            </ul>
            {preview.unknownPeople.length > 0 && <div className="crm-note is-info"><Icon name="info" /> {tr('Not found among OS staff, so kept as names: {names}. Pick the right person on each lead later if they are staff.', { names: preview.unknownPeople.join(', ') })}</div>}
            {preview.salesJoiningLeads > 0 && <div className="crm-note is-info"><Icon name="info" /> {tr('{n} of the sales are by people already among the leads, so they are marked won on that lead instead of being added twice.', { n: preview.salesJoiningLeads })}</div>}
            {preview.sales.new > 0 && <p className="dk-muted tl-small">{tr('Each sale becomes a won lead. It is linked to its OS invoice when exactly one invoice matches the customer, the amount and the date; the others wait for someone to link them.')}</p>}
            <div className="dialog-actions">
              <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>{tr('Cancel')}</button>
              <button type="button" className="btn btn-primary" disabled={busy || !rows.some(([, c]) => c.new)} onClick={run}>{busy ? tr('Importing…') : tr('Import')}</button>
            </div>
          </>
        )}
        {result && (
          <>
            <div className="crm-note is-good"><Icon name="check" /> {tr('Imported: {leads} leads, {sales} sales ({linked} linked to invoices), {visits} site visits, {referrals} referrals, {prospects} contacts from lists as new leads.', result)}</div>
            {result.joined > 0 && <p className="dk-muted tl-small">{tr('{n} sales went on leads that were already there, so nobody is counted twice.', { n: result.joined })}</p>}
            {result.unlinkedSales.length > 0 && <p className="dk-muted tl-small">{tr('{n} sales have no matching OS invoice yet. They are won leads with a note saying so; link each one\'s invoice from the lead when it is in the OS.', { n: result.unlinkedSales.length })}</p>}
            <div className="dialog-actions"><button type="button" className="btn btn-primary" onClick={onClose}>{tr('Done')}</button></div>
          </>
        )}
      </div>
    </div>
  );
}
function Row2({ title, meta, amount }) {
  return (
    <li className="dk-row">
      <div className="dk-row-main"><div className="dk-row-title">{title}</div><div className="dk-muted dk-row-meta">{meta}</div></div>
      <div className="dk-row-side"><div className="dk-row-amount">{amount}</div></div>
    </li>
  );
}
