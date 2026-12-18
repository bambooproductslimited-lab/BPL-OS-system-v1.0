import { useEffect, useState } from 'react';
import { posFetch } from '../lib/posApi';
import './TopItemsPage.css';

// Top items from the till (topitem2.<restaurant's domain>; built by
// tools/build-site.mjs topitem): the same page as the "Top Items" report
// made from Square (topitem.<domain>) — its layout, wording, English and
// Chinese, sections in its order and at its addresses (bar.html…) — with
// the numbers from the till's own sales, read live
// (restaurantTopItems.service.js publicReport). Open to anyone with the
// address, as the Square page is.

const COMPANY = import.meta.env.VITE_REPORT_COMPANY || 'SBR';
// Where each restaurant's Square page keeps the language picked.
const LANG_KEY = { SBR: 'sb-topitems-language', BGN: 'bg-topitems-language' }[COMPANY] || 'topitems-language';
const SITE_TITLE = typeof document !== 'undefined' ? document.title : 'Top Items';
// The restaurant's name as the Square page writes it.
const BRAND = { SBR: { en: 'Star Bar 小凉亭', zh: '小凉亭' }, BGN: { en: 'Bamboo Garden', zh: '竹林餐厅' } };
// The page's words, in each language, as on the Square page (which keeps "to" in the dates in Chinese too).
const WORDS = {
  en: {
    report: 'Manager report', topItems: 'Top Items', to: ' to ', weeksNote: 'Last 4 completed business weeks', sections: 'Report sections', overview: 'Overview',
    worksheet: '4-week worksheet by category', worksheetNote: 'Gross sales in GHS. Row totals at right, weekly totals at bottom.',
    category: 'Category', week: 'Week', total: 'Total', weeklyTotal: 'Weekly total', weekN: (n) => 'Week ' + n,
    fourWeek: (name) => name + ' — 4-week sales', businessDates: 'Business dates', gross: 'Gross sales', wow: 'WoW change', discount: 'Discount %',
    top20: 'Top 20 items', topNote: (amount, n) => 'Gross sales: GHS ' + amount + ' · ' + n + ' distinct items', rank: 'Rank', item: 'Item', qty: 'Quantity',
    generated: (at) => 'Generated ' + at, loading: 'Loading…', toggle: '中文', toggleLabel: '切换到简体中文'
  },
  zh: {
    report: '管理报表', topItems: '畅销商品', to: ' to ', weeksNote: '最近4个完整营业周', sections: '报表栏目', overview: '总览',
    worksheet: '四周分类工作表', worksheetNote: '销售总额（GHS）。右侧为分类合计，底部为每周合计。',
    category: '分类', week: '周', total: '合计', weeklyTotal: '每周合计', weekN: (n) => '第' + n + '周',
    fourWeek: (name) => name + ' · 四周销售', businessDates: '营业日期', gross: '销售总额', wow: '环比变化', discount: '折扣率',
    top20: '前20畅销商品', topNote: (amount, n) => '销售总额：GHS ' + amount + ' · ' + n + ' 个商品', rank: '排名', item: '商品', qty: '数量',
    generated: (at) => '生成时间 ' + at, loading: '加载中…', toggle: 'English', toggleLabel: 'Switch to English'
  }
};

const amount = (n) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pct = (n) => (n === null || n === undefined ? '—' : n.toFixed(1) + '%');
const change = (n) => (n === null || n === undefined ? '—' : (n > 0 ? '+' : '') + n.toFixed(1) + '%');
const range = (w) => w.from + ' – ' + w.to;
function pageOf(path) {
  const m = /^\/([A-Za-z0-9-]+)\.html$/.exec(path || '');
  return m && m[1] !== 'index' ? m[1] : '';
}
function readLang() {
  try { return localStorage.getItem(LANG_KEY) === 'zh' ? 'zh' : 'en'; } catch { return 'en'; }
}

export default function TopItemsPage() {
  const [lang, setLang] = useState(readLang);
  const [page, setPage] = useState(() => pageOf(window.location.pathname));
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const w = WORDS[lang];

  useEffect(() => {
    document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
    document.body.classList.add('ti-body');
  }, [lang]);
  useEffect(() => {
    const onPop = () => setPage(pageOf(window.location.pathname));
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  useEffect(() => {
    let gone = false;
    posFetch('GET', '/pos/top-items/public/' + COMPANY)
      .then((r) => { if (!gone) setData(r); })
      .catch((e) => { if (!gone) setError(e.message); });
    return () => { gone = true; };
  }, []);

  const cats = data ? data.categories : [];
  const current = cats.find((c) => c.page === page) || null;
  useEffect(() => {
    document.title = (current ? current.name : 'Top Items') + ' | ' + SITE_TITLE;
  }, [current]);

  function go(e, to) {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
    e.preventDefault();
    window.history.pushState(null, '', to);
    setPage(pageOf(to));
    window.scrollTo(0, 0);
  }
  function toggle() {
    const next = lang === 'en' ? 'zh' : 'en';
    try { localStorage.setItem(LANG_KEY, next); } catch { /* this visit only */ }
    setLang(next);
  }
  const nameOf = (c) => (lang === 'zh' ? c.zh : c.en);
  const brand = BRAND[COMPANY] || (data ? { en: data.company.name, zh: data.company.name } : { en: '', zh: '' });
  const sections = data ? data.sections.map((p) => cats.find((c) => c.page === p)).filter(Boolean) : [];
  const weeks = data ? data.weeks : [];
  const generated = data ? data.generatedAt.replace(/Z$/, '+00:00') : '';

  return (
    <main className="ti ti-shell">
      <header>
        <button type="button" className="lang-toggle" aria-label={w.toggleLabel} onClick={toggle}>{w.toggle}</button>
        <div className="eyebrow">{brand[lang] ? brand[lang] + ' · ' + w.report : w.report}</div>
        <h1>{current ? nameOf(current) : w.topItems}</h1>
        <div className="meta">{data ? data.from + w.to + data.to + ' · ' + w.weeksNote : error || w.loading}</div>
        {data && (
          <nav aria-label={w.sections}>
            <a href="index.html" aria-current={current ? undefined : 'page'} onClick={(e) => go(e, '/index.html')}>{w.overview}</a>
            {sections.map((c) => (
              <a key={c.page} href={c.page + '.html'} aria-current={current === c ? 'page' : undefined} onClick={(e) => go(e, '/' + c.page + '.html')}>{nameOf(c)}</a>
            ))}
          </nav>
        )}
      </header>

      {data && !current && (
        <section className="ws">
          <h2>{w.worksheet}</h2>
          <div className="meta">{w.worksheetNote}</div>
          <table>
            <thead>
              <tr>
                <th>{w.category}</th>
                {weeks.map((wk, i) => <th key={wk.from}>{w.weekN(i + 1)}<br /><span className="meta">{range(wk)}</span></th>)}
                <th>{w.total}</th>
              </tr>
            </thead>
            <tbody>
              {cats.map((c) => (
                <tr key={c.page}>
                  <td><a href={c.page + '.html'} onClick={(e) => go(e, '/' + c.page + '.html')}>{nameOf(c)}</a></td>
                  {c.weeks.map((x, i) => <td key={i}>{amount(x.gross)}</td>)}
                  <td>{amount(c.gross)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td>{w.weeklyTotal}</td>
                {data.totals.map((x, i) => <td key={i}>{amount(x.gross)}</td>)}
                <td>{amount(data.gross)}</td>
              </tr>
            </tfoot>
          </table>
        </section>
      )}

      {data && current && (
        <>
          <section>
            <h2>{w.fourWeek(nameOf(current))}</h2>
            <table>
              <thead>
                <tr><th>{w.week}</th><th>{w.businessDates}</th><th>{w.gross}</th><th>{w.wow}</th><th>{w.discount}</th></tr>
              </thead>
              <tbody>
                {current.weeks.map((x, i) => (
                  <tr key={i}><td>{w.weekN(i + 1)}</td><td>{range(weeks[i])}</td><td>GHS {amount(x.gross)}</td><td>{i ? change(x.change) : '—'}</td><td>{pct(x.discountPct === null ? 0 : x.discountPct)}</td></tr>
                ))}
              </tbody>
            </table>
          </section>
          <section>
            <h2>{w.top20}</h2>
            <div className="meta">{w.topNote(amount(current.gross), current.distinct)}</div>
            <table>
              <thead><tr><th>{w.rank}</th><th>{w.item}</th><th>{w.qty}</th><th>{w.gross}</th></tr></thead>
              <tbody>
                {current.top.map((it) => <tr key={it.rank}><td>{it.rank}</td><td>{it.name}</td><td>{it.qty}</td><td>GHS {amount(it.gross)}</td></tr>)}
              </tbody>
            </table>
          </section>
        </>
      )}

      {data && <footer>{w.generated(generated)}</footer>}
    </main>
  );
}
