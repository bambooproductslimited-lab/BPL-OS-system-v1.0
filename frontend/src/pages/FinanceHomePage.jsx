import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import SearchInput from '../components/SearchInput';
import { Section } from '../components/DashKit';
import NavIcon from '../layout/navIcons';
import { FxHero } from './finance/FinFun';
import { ALL_NAV_ITEMS } from '../layout/navModel';
import { money } from '../lib/currency';
import { activeIntlLocale, msg, tr } from '../lib/i18n.jsx';
import './ToolRoomPage.css';
import './EmployeesPage.css';
import './FinanceHomePage.css';

// Finance home (/financehome; backend financeHome.service.js): where to start
// in Finance. What is waiting today, in plain words, each with the screen
// that deals with it; a box to find a screen by what you want to do ("pay
// a supplier", "VAT", "salary"); and every Finance screen under the same
// headings as the menu, each said in one sentence. Only the screens this
// person may open are shown, by the menu's own permissions (navModel.js).

// Every screen, by the menu's headings, with what it is for and the words
// people use for it. Those outside Finance that people look for here
// (invoices, payments, purchase orders) are under "Elsewhere".
const GROUPS = [
  { title: msg('Start here'), items: [
    ['financedash', msg('This month as it happens, one company at a time: money in, money owed, spending.'), 'dashboard today this month overview'],
  ] },
  { title: msg('Money in & out'), items: [
    ['bills', msg('What we owe suppliers: enter a bill, get it approved, pay it in parts, keep the receipt.'), 'supplier bill pay owe creditor invoice from supplier utility'],
    ['expensesheets', msg('Spending from each officer\'s float, and money staff paid from their own pocket.'), 'expense petty cash float receipt spend top up refund reimburse'],
    ['reminders', msg('Customers and tenants who owe us: remind them by WhatsApp, text or email.'), 'debtor owe us overdue chase remind unpaid customer'],
    ['crmcommissions', msg('What each sales rep earns on deals that are paid up.'), 'commission sales rep bonus'],
  ] },
  { title: msg('Staff pay'), items: [
    ['payroll', msg('Each month\'s pay run: salaries, SSNIT and PAYE, and the payslips.'), 'payroll salary wages payslip ssnit paye pay staff'],
    ['advances', msg('Staff asking for part of their pay early, paid back from payroll.'), 'advance loan early pay salary advance'],
  ] },
  { title: msg('Bank & planning'), items: [
    ['bank', msg('Bring in the bank statement and match each line to the money recorded.'), 'bank statement match reconcile momo mobile money account'],
    ['cashflow', msg('The next 13 weeks of money coming in and going out.'), 'cash flow forecast next weeks plan'],
    ['budgets', msg('Each month\'s budget by category against what was spent.'), 'budget plan overspend category'],
  ] },
  { title: msg('Tax & records'), items: [
    ['returns', msg('PAYE, SSNIT, VAT and withholding tax by month: what is due, filed and paid.'), 'tax gra vat paye ssnit withholding file return nhil getfund'],
    ['depreciation', msg('What the company\'s equipment and vehicles are still worth.'), 'depreciation asset value equipment vehicle'],
    ['agreements', msg('Leases and contracts, their notice dates and renewals.'), 'lease contract renewal notice rent agreement'],
  ] },
  { title: msg('Reports'), items: [
    ['reports', msg('How a company did over any period: invoiced, collected, spent. Downloads as a spreadsheet.'), 'summary period report how did we do spreadsheet'],
    ['financialreports', msg('Profit & loss, cash flow, balance sheet, who owes us, expenses and tax, as statements.'), 'profit loss p&l balance sheet statement accounts receivables ageing'],
    ['monthly-report', msg('The month for the owners, as a PDF, emailed.'), 'owners board monthly pdf management report'],
  ] },
  { title: msg('Elsewhere'), items: [
    ['invoices', msg('Send a customer an invoice, and record what they paid (Quotations & invoicing).'), 'invoice bill a customer payment received sales'],
    ['payments', msg('Every payment customers made, with its receipt (Quotations & invoicing).'), 'payment received receipt customer paid'],
    ['purchase-orders', msg('Order from a supplier or a bamboo farmer (Operations).'), 'purchase order po buy supplier farmer'],
  ] }
];
const NAV = Object.fromEntries(ALL_NAV_ITEMS.map((x) => [x.key, x]));

// A task in plain words finds its screen: every word that says something
// ("pay a supplier" → pay, supplier) has to be there, in the screen's name,
// what it is for or the words people use for it; the little words are left
// out. Those found in the name come first.
const LITTLE = new Set(['a', 'an', 'the', 'to', 'of', 'for', 'and', 'or', 'my', 'our', 'i', 'we', 'do', 'how', 'want', 'where', 'is', 'in', 'on', 'can', 'see', 'make', 'get']);
function words(text) { return String(text || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^a-z0-9&\u4e00-\u9fff]+/).filter(Boolean); }
function score(query, name, haystack) {
  const ws = words(query).filter((w) => !LITTLE.has(w));
  if (!ws.length) return 0;
  const hay = words(haystack).join(' '), nm = words(name).join(' ');
  if (!ws.every((w) => hay.includes(w) || (w.length > 3 && hay.includes(w.slice(0, -1))))) return 0;
  return 1 + ws.filter((w) => nm.includes(w)).length;
}

// Each thing waiting, in words (backend item kinds).
const AREA_ICON = { bills: 'receipt', expenses: 'cash', advances: 'cash', payroll: 'users', bank: 'building', returns: 'document', agreements: 'folder', owed: 'bell' };
function sentence(x) {
  const n = x.n;
  const amt = x.amount ? ' — ' + money(x.amount) : '';
  switch (x.kind) {
    case 'billsOverdue': return (n === 1 ? tr('1 supplier bill is overdue') : tr('{n} supplier bills are overdue', { n })) + amt;
    case 'billsWeek': return (n === 1 ? tr('1 supplier bill falls due this week') : tr('{n} supplier bills fall due this week', { n })) + amt;
    case 'billsApprove': return (n === 1 ? tr('1 supplier bill waits for approval') : tr('{n} supplier bills wait for approval', { n })) + amt;
    case 'topups': return n === 1 ? tr('1 float top-up waits for approval') : tr('{n} float top-ups wait for approval', { n });
    case 'unchecked': return n === 1 ? tr('1 spending line is not checked yet') : tr('{n} spending lines are not checked yet', { n });
    case 'advancesAsked': return (n === 1 ? tr('1 salary advance waits for a decision') : tr('{n} salary advances wait for a decision', { n })) + amt;
    case 'advancesToPay': return (n === 1 ? tr('1 approved salary advance is still to pay out') : tr('{n} approved salary advances are still to pay out', { n })) + amt;
    case 'payrollDraft': return n === 1 ? tr('1 pay run waits for approval') : tr('{n} pay runs wait for approval', { n });
    case 'payrollApproved': return n === 1 ? tr('1 approved pay run is not marked paid') : tr('{n} approved pay runs are not marked paid', { n });
    case 'payrollNotStarted': return tr('The {month} payroll is not started yet', { month: new Date(x.month + '-01T00:00:00Z').toLocaleDateString(activeIntlLocale(), { month: 'long', timeZone: 'UTC' }) });
    case 'bankOpen': return n === 1 ? tr('1 bank statement line is not matched yet') : tr('{n} bank statement lines are not matched yet', { n });
    case 'returnsLate': return n === 1 ? tr('{name} for {company} is late to file', { name: x.name, company: x.company }) : tr('{n} tax returns are late to file', { n });
    case 'returnsDue': return n === 1 ? tr('1 tax return is due to file') : tr('{n} tax returns are due to file', { n });
    case 'agreements': return n === 1 ? tr('1 lease or contract is near its notice date or end') : tr('{n} leases and contracts are near their notice date or end', { n });
    case 'owed': return (n === 1 ? tr('1 customer invoice is overdue') : tr('{n} customer invoices are overdue', { n })) + ' — ' + (x.amounts || []).map((a) => money(a.amount, a.currency)).join(' · ');
    default: return '';
  }
}

export default function FinanceHomePage() {
  const { can } = useAuth();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [find, setFind] = useState('');

  const load = useCallback(async () => {
    setError(null);
    try { setData(await api.get('/finance-home')); } catch (err) { setError(err.message); }
  }, []);
  useEffect(() => { load(); }, [load]);

  // The screens this person may open, as the menu decides.
  const allowed = (key) => {
    const it = NAV[key];
    if (!it) return false;
    return !it.perm || (Array.isArray(it.perm) ? it.perm.some(can) : can(it.perm));
  };
  const groups = GROUPS.map((g) => ({ ...g, items: g.items.filter(([key]) => allowed(key)) })).filter((g) => g.items.length);
  const all = groups.flatMap((g) => g.items.map(([key, what, words]) => ({ key, what, words, group: g.title })));
  const found = find.trim() ? all.map((x) => ({ ...x, s: score(find, tr(NAV[x.key].label), [tr(NAV[x.key].label), NAV[x.key].label, tr(x.what), x.what, x.words, tr(x.group)].join(' ')) }))
    .filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 8) : [];
  const items = data ? data.items : [];
  const urgent = items.filter((x) => x.tone === 'bad').length;

  return (
    <div className="dk tl fnx fh">
      {error && <div className="error-banner" role="alert">{error}</div>}
      <FxHero theme="money" art="coins"
        eyebrow={new Date().toLocaleDateString(activeIntlLocale(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
        title={tr('Finance home')}
        sub={tr('Where to start in Finance: what is waiting today, and where everything is. Press anything to go straight to it.')}
        stats={data ? [
          { icon: 'warn', label: tr('needs doing now'), value: String(urgent), note: urgent ? tr('late or overdue') : tr('nothing late'), tone: urgent ? 'bad' : '' },
          { icon: 'clock', label: tr('waiting'), value: String(items.length - urgent), note: tr('to approve, pay, check or file') }
        ] : []} />

      <Section id="fh-todo" title={tr('What needs doing')} sub={tr('Late things first. Each line goes to the screen where it is done.')}>
        {!data ? <p className="dk-muted tl-small">{tr('Loading…')}</p> : items.length ? (
          <ul className="fh-todo">
            {items.map((x, i) => (
              <li key={i} className={'fh-todo-row is-' + x.tone}>
                <span className="fh-todo-icon"><NavIcon name={AREA_ICON[x.area] || 'sparkle'} /></span>
                <span className="fh-todo-text">{sentence(x)}</span>
                <Link className="btn btn-secondary tl-btn" to={x.link}>{tr(NAV[x.link.slice(1)] ? NAV[x.link.slice(1)].label : 'Open')} →</Link>
              </li>
            ))}
          </ul>
        ) : <p className="fh-clear">🎉 {tr('Nothing is waiting in Finance right now.')}</p>}
      </Section>

      <Section id="fh-find" title={tr('Find what you need')} sub={tr('Say what you want to do, in your own words: "pay a supplier", "VAT", "salary", "petty cash", "profit".')} card>
        <SearchInput value={find} onChange={setFind} placeholder={tr('What do you want to do?')} />
        {find.trim() && (found.length ? (
          <ul className="fh-found">
            {found.map((x) => (
              <li key={x.key}><Link to={'/' + x.key}>
                <span className="fh-found-main"><strong>{tr(NAV[x.key].label)}</strong><span className="dk-muted tl-small">{tr(x.what)}</span></span>
                <span className="fh-found-group">{tr(x.group)}</span>
                <span className="fh-found-go" aria-hidden="true">›</span>
              </Link></li>
            ))}
          </ul>
        ) : <p className="dk-muted tl-small">{tr('Nothing matches that. Try another word, or look below.')}</p>)}
      </Section>

      <Section id="fh-map" title={tr('Where everything is')} sub={tr('Every Finance screen, under the same headings as the menu.')}>
        <div className="fh-groups">
          {groups.map((g) => (
            <article key={g.title} className="fh-group">
              <h3>{tr(g.title)}</h3>
              <ul>
                {g.items.map(([key, what]) => (
                  <li key={key}><Link to={'/' + key}>
                    <span className="fh-group-icon"><NavIcon name={NAV[key].icon} /></span>
                    <span className="fh-group-main"><strong>{tr(NAV[key].label)}</strong><small>{tr(what)}</small></span>
                  </Link></li>
                ))}
              </ul>
            </article>
          ))}
        </div>
      </Section>
    </div>
  );
}
