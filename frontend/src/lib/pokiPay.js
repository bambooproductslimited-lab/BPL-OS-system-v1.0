import { money } from './currency';
import { tr } from './i18n.jsx';

// What a booking's money can honestly say (Bookings, the Poki home page).
// "Paid in full" only when something was billed and all of it is paid. A
// booking nothing was billed on — no rent invoice, or one for GHS 0.00 —
// owes nothing because nothing was asked for, not because it was paid; a
// booking that carries on after a move has its rent on the booking before
// it; and one whose invoice asks for less than its rent has rent not billed.
// Each is said as it is. (Totals not loaded: as before, from the balance.)
// Returns { kind: 'owing' | 'paid' | 'unbilled' | 'moved' | 'short', tone, text }.
export function bookingPay(b) {
  if (b.balanceTotal > 0) return { kind: 'owing', tone: 'warn', text: tr('{amount} to pay', { amount: money(b.balanceTotal, b.currency) }) };
  if (b.invoicedTotal === undefined) return { kind: 'paid', tone: 'good', text: tr('Paid in full') };
  if (b.movedFromId && !(b.invoicedTotal > 0)) return { kind: 'moved', tone: 'info', text: tr('Rent charged on {bookingNo}', { bookingNo: b.movedFromNo || '—' }) };
  if (!(b.invoicedTotal > 0)) return { kind: 'unbilled', tone: 'warn', text: tr('Nothing billed yet') };
  if (b.rentInvoiced !== undefined && !b.movedFromId && (b.status === 'draft' || b.status === 'active') && b.rentInvoiced < b.rentTotal - 0.01) {
    return { kind: 'short', tone: 'warn', text: tr('Rent not all billed') };
  }
  return { kind: 'paid', tone: 'good', text: tr('Paid in full') };
}

// A booking's other charges — service charge (CAM), utilities, repairs —
// owed apart from its rent and deposit, by currency: [{ currency, amount }].
// (backend poki.service rowToBooking `charges`; utilities are in cedis even
// on a dollar booking, so these are never added to the rent.)
export function chargesOwing(b) {
  const m = {};
  (b.charges || []).forEach((c) => { if (c.balance > 0.004) m[c.currency] = (m[c.currency] || 0) + c.balance; });
  return Object.entries(m).map(([currency, amount]) => ({ currency, amount: Math.round(amount * 100) / 100 }));
}
