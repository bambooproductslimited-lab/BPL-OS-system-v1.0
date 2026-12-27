import { activeIntlLocale, tr, msg } from './i18n.jsx';
import { codeLabel } from './codeLabels.js';

// Work orders (the OS once called them tasks; the server still keeps them
// in its tasks table). The statuses read the way the workshop's sheet named
// them — "In process", "Suspended", "Awaiting material" — wherever a WO is
// shown, so codeLabel()'s generic words ("Not started", "Waiting") are not
// used for them.
export const WO_STATUSES = ['discussing', 'not_started', 'in_progress', 'awaiting_material', 'waiting', 'under_review', 'completed', 'cancelled'];
export const WO_OPEN = (t) => t.status !== 'completed' && t.status !== 'cancelled';

const LABELS = {
  discussing: msg('Discussing'), not_started: msg('Issued'), in_progress: msg('In process'), awaiting_material: msg('Awaiting material'),
  waiting: msg('Suspended'), under_review: msg('Ready for check'), completed: msg('Completed'), cancelled: msg('Cancelled')
};

// Marketing's WOs have their own steps (the server's tasks.service.js
// MK_STATUSES, migration 0254): the same stored codes, named for marketing
// work, and one more — scheduled: approved and waiting for its day to go out.
export const MK_STATUSES = ['discussing', 'not_started', 'in_progress', 'awaiting_material', 'waiting', 'under_review', 'scheduled', 'completed', 'cancelled'];
const MK_LABELS = {
  discussing: msg('Idea'), not_started: msg('Briefed'), in_progress: msg('In progress'), awaiting_material: msg('Waiting for content'),
  waiting: msg('On hold'), under_review: msg('For approval'), scheduled: msg('Scheduled to post'), completed: msg('Done'), cancelled: msg('Cancelled')
};

// The board on screen: the WO pages (WorkOrdersPage.jsx WorkshopOrders) set
// it as they draw, so everything inside them — the cards, the columns, the
// slides — names the steps of that board. A list with WOs of both boards
// (My space, the All list) passes each WO's own board instead.
let shownBoard = 'bpl';
export function setWoBoard(board) { shownBoard = board === 'marketing' ? 'marketing' : 'bpl'; }
export function woStatuses(board) { return (board || shownBoard) === 'marketing' ? MK_STATUSES : WO_STATUSES; }
export function woStatusLabel(status, board) {
  const L = (board || shownBoard) === 'marketing' ? MK_LABELS : LABELS;
  return L[status] ? tr(L[status]) : codeLabel(status);
}

// WO-0042 (or BGWO-0003 …, by board), for a number the server sent without its label.
export function woNumber(n, board) {
  if (n === null || n === undefined) return '';
  const t = WO_TYPES.find((x) => x.board === board);
  return (t ? t.prefix : 'WO-') + String(n).padStart(4, '0');
}

// ── the week a WO is under ────────────────────────────────────────────
// The workshop's sheet numbers the weeks with Google Sheets' WEEKNUM(): a
// week runs Sunday to Saturday, and week 1 is the one with 1 January in it
// (so the first and last weeks of a year can be short). A WO's week there
// is WEEKNUM of the day it was closed (Stage's "Closed", Arc Stage's
// "Date"), and its Closed tab lists the finished WOs week by week. A WO
// still open is under the week it was issued until it is closed.
function utcDay(iso) { const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number); return Date.UTC(y, m - 1, d); }
function isoOf(ms) { return new Date(ms).toISOString().slice(0, 10); }
export function weekNum(iso) {
  if (!iso) return null;
  const day = utcDay(iso);
  const jan1 = utcDay(String(iso).slice(0, 4) + '-01-01');
  const firstSunday = jan1 - new Date(jan1).getUTCDay() * 86400000;
  return Math.floor((day - firstSunday) / (7 * 86400000)) + 1;
}
// The days of a week: Sunday to Saturday, cut at the year's ends.
export function weekDays(year, n) {
  const jan1 = utcDay(year + '-01-01');
  const sunday = jan1 - new Date(jan1).getUTCDay() * 86400000 + (n - 1) * 7 * 86400000;
  return { from: isoOf(Math.max(sunday, jan1)), to: isoOf(Math.min(sunday + 6 * 86400000, utcDay(year + '-12-31'))) };
}
function localDay(ts) { if (!ts) return null; const d = new Date(ts); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
// { n, year, key, closed, day, from, to } — key sorts weeks across years (202648).
export function woWeek(t) {
  const shut = !WO_OPEN(t) && (t.completedAt || t.cancelledAt);
  const day = shut ? localDay(shut) : t.issuedOn || localDay(t.createdAt);
  if (!day) return null;
  const n = weekNum(day), year = Number(day.slice(0, 4));
  return { n, year, key: year * 100 + n, closed: !!shut, day, ...weekDays(year, n) };
}
// "22–28 Nov", "29 Nov – 5 Dec", with the year when it isn't this year's.
export function weekSpan(w) {
  if (!w) return '';
  const a = new Date(w.from + 'T00:00'), b = new Date(w.to + 'T00:00');
  const year = b.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {};
  if (w.from === w.to) return b.toLocaleDateString(activeIntlLocale(), { day: 'numeric', month: 'short', ...year });
  const first = a.getMonth() === b.getMonth() ? String(a.getDate()) : a.toLocaleDateString(activeIntlLocale(), { day: 'numeric', month: 'short' });
  return first + (a.getMonth() === b.getMonth() ? '–' : ' – ') + b.toLocaleDateString(activeIntlLocale(), { day: 'numeric', month: 'short', ...year });
}
export function weekTitle(w) {
  if (!w) return '';
  return w.closed ? tr('Closed in week {n} ({days})', { n: w.n, days: weekSpan(w) }) : tr('Issued in week {n} ({days}); still open — it takes the week it is closed in', { n: w.n, days: weekSpan(w) });
}

// Marketing's WOs (pages/WorkOrdersPage.jsx MkWoForm): the kind of work and
// where it goes out. The same lists as the server (tasks.service.js MK_KINDS,
// MK_CHANNELS).
export const MK_KINDS = [
  ['design', msg('Design')], ['social_post', msg('Social post')], ['video', msg('Video')], ['photo', msg('Photos')],
  ['campaign', msg('Campaign')], ['customer_follow_up', msg('Customer follow-up')], ['event', msg('Event')], ['report', msg('Report')], ['other', msg('Other')]
];
export const MK_CHANNELS = [
  ['facebook', 'Facebook'], ['instagram', 'Instagram'], ['tiktok', 'TikTok'], ['whatsapp', 'WhatsApp'], ['linkedin', 'LinkedIn'], ['x', 'X'],
  ['youtube', 'YouTube'], ['website', msg('Website')], ['email', msg('Email')], ['print', msg('Print')], ['in_store', msg('In store')]
];
const BRANDS = new Set(['facebook', 'instagram', 'tiktok', 'whatsapp', 'linkedin', 'x', 'youtube']);
export function mkKindName(k) { const f = MK_KINDS.find((x) => x[0] === k); return f ? tr(f[1]) : ''; }
export function channelName(c) { const f = MK_CHANNELS.find((x) => x[0] === c); return f ? (BRANDS.has(c) ? f[1] : tr(f[1])) : c; }

// The entities a work order is for, in the order of the Work orders page's
// switch (components/WoBoards.jsx, pages/AllWorkOrdersPage.jsx): each its
// own board, with its own numbers (the server's services/woEntities.js).
// key is ?type= in the address; board is the server's name for it.
export const WO_TYPES = [
  { key: 'all', label: msg('All'), hint: msg('Every entity in one list'), icon: 'checklist' },
  { key: 'factory', board: 'bpl', label: msg('BPL'), hint: msg('Made or fixed in the BPL factory workshop'), icon: 'toolbox', prefix: 'WO-' },
  { key: 'property', board: 'property', label: msg('Property Management'), hint: msg('Repairs, maintenance and IT'), icon: 'gear', prefix: 'PWO-' },
  { key: 'marketing', board: 'marketing', label: msg('Marketing'), hint: msg('Design, posts and campaigns'), icon: 'megaphone', prefix: 'MWO-' },
  { key: 'garden', board: 'garden', label: msg('Bamboo Garden'), hint: msg('Jobs for the Bamboo Garden restaurant'), icon: 'leaf', prefix: 'BGWO-', company: 'BGN' },
  { key: 'starbar', board: 'starbar', label: msg('Star Bar'), hint: msg('Jobs for the Star Bar restaurant'), icon: 'utensils', prefix: 'SBWO-', company: 'SBR' }
];
export const WO_TYPE_KEYS = WO_TYPES.map((t) => t.key);
// The ?type= of a board ('bpl' → 'factory'), and the other way round.
export function typeOfBoard(board) { const t = WO_TYPES.find((x) => x.board === board); return t ? t.key : 'factory'; }
export function boardOfType(type) { const t = WO_TYPES.find((x) => x.key === type); return t && t.board ? t.board : null; }
export function entityName(boardOrType) { const t = WO_TYPES.find((x) => x.board === boardOrType || x.key === boardOrType); return t ? tr(t.label) : ''; }
