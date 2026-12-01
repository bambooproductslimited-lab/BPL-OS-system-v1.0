import { tr } from './i18n.jsx';

// When in the day a job is to be done (backend maintenanceWorkOrders
// DAY_PARTS): the morning, afternoon or evening of its day; none, any time
// that day. The jobs to do are shown by day, then by these, then by place
// (pages/MaintenanceOrders.jsx, pages/MyJobsPage.jsx).
export const DAY_PARTS = ['morning', 'afternoon', 'evening'];
const PART = { morning: ['🌅', () => tr('Morning')], afternoon: ['☀️', () => tr('Afternoon')], evening: ['🌙', () => tr('Evening')] };
export function partName(k) { return PART[k] ? PART[k][1]() : tr('Any time'); }
export function partIcon(k) { return PART[k] ? PART[k][0] : '🕒'; }
// The morning's first, then the afternoon's, the evening's, then any time.
export function partRank(k) { const n = DAY_PARTS.indexOf(k); return n < 0 ? 3 : n; }

// A list of jobs as days, each split into the parts of the day that have
// jobs, each of those into places: [{ day, parts: [{ part, places: [{ place, jobs }] }] }].
// dayOf: the day a job belongs to (null: no day set, last); places A to Z,
// the jobs in each as given.
export function byDayPartPlace(jobs, dayOf) {
  const days = new Map();
  jobs.forEach((o) => {
    const d = dayOf(o) || '';
    if (!days.has(d)) days.set(d, new Map());
    const parts = days.get(d);
    const p = o.timeOfDay || '';
    if (!parts.has(p)) parts.set(p, new Map());
    const places = parts.get(p);
    const where = o.location || '—';
    if (!places.has(where)) places.set(where, []);
    places.get(where).push(o);
  });
  return Array.from(days.keys()).sort((a, b) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b))).map((d) => ({
    day: d || null,
    parts: Array.from(days.get(d).keys()).sort((a, b) => partRank(a || null) - partRank(b || null)).map((p) => ({
      part: p || null,
      places: Array.from(days.get(d).get(p).keys()).sort((a, b) => a.localeCompare(b)).map((where) => ({ place: where, jobs: days.get(d).get(p).get(where) }))
    }))
  }));
}
