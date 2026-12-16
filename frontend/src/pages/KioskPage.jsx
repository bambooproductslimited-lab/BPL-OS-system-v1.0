import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../api/client';
import { enqueueTap, peekQueue, removeFromQueue, queueLength } from '../kiosk/offlineQueue';
import { unlockAudio, playClockIn, playClockOut, playWrongPin } from '../kiosk/kioskSounds';
import { cameraPermissionState, primeCamera } from '../kiosk/cameraReady';
import FaceCapture from '../components/FaceCapture';
import QrScanner from '../components/QrScanner';
import { useBarcodeWedge } from './till/barcodeScan';
import { LOCALES, loadCatalogue, tr, trIn, msg, activeIntlLocale, activeLocale, localeMeta, translate } from '../lib/i18n.jsx';
import { applyTheme, clearTheme, getInitialTheme, saveTheme } from '../lib/theme';
import ThemeSwitch from '../components/ThemeSwitch';
import '../components/DashKit.css';
import './KioskPage.css';

// The clock-in/out kiosk — a full-screen, standalone page meant to be
// opened in a browser on a shared iPad mounted at the entrance/factory
// floor, with no login of any kind. An employee taps a 4-digit PIN (no
// name/code needed — the PIN alone identifies them, see kiosk.service.js)
// and the pad clocks them in or out automatically depending on whether
// they already have an open clock-in today. Mounted at /kiosk, outside
// ProtectedRoute/AppShell in App.jsx — deliberately reachable without a
// Bamboo OS login, since the device itself never logs in as anyone.
//
// Offline support: a factory floor or gate can lose connectivity for
// stretches at a time, and a kiosk is exactly the kind of device that has
// to keep working through that. kiosk-sw.js caches the page itself so it
// still loads with zero network; a tap that fails at the network level
// (not a rejection — a real PIN just can't be verified without the
// server, see kiosk-sw.js's comment on why nothing tries to check it
// locally) queues in localStorage and replays automatically once back
// online, backdated to when it actually happened (occurredAt — see
// attendance.service.js's resolveOccurredAt).
//
// For a real deployment, put the iPad's Safari into Guided Access (Settings
// > Accessibility > Guided Access) pointed at this URL, so it can't be
// swiped away to another app or tab — that's a device-level iOS setting,
// nothing this page can enforce on its own.
//
// Built from the OS's own tokens and DashKit pieces, like the restaurant
// till, and following the device's light/dark choice. Readable from a few
// feet away: a big clock and keypad while idle, and after a tap a full
// colour wash (green in, blue out, red error, amber offline) that says who
// was clocked, when, and what it means — their shift, whether they were
// late, the hours worked, and the week so far (kiosk.service.js's
// tapSummary). The fun is light on purpose (old iPads run these): a slow
// glow behind the card, a clock with a blinking colon and the minute filling
// up underneath, glowing PIN dots, confetti on a clock-in and bubbles rising
// on a clock-out — and none of it for anyone who asks for less motion.

const PIN_LENGTH = 4;
const RESULT_DISPLAY_MS = 3500;
// A clock-in that comes with news about a previous shift stays up until the
// employee taps OK — long enough to read — but never leaves the kiosk stuck
// on one person's result if they walk away.
const NOTICE_DISPLAY_MS = 20000;
// A clock-in also carries the reminder to clock out before going home: a
// little longer on screen, to be read.
const REMINDER_DISPLAY_MS = 9000;

// Each person reads the result of their own tap in their own language (set
// on their employee record, or their account's — kiosk.service.js), with
// trIn(). Before the kiosk knows who is tapping it speaks its own language,
// with a line in each other language its staff read underneath (<Also>).
function intlFor(locale) { return localeMeta(locale || activeLocale()).intl; }

// "Tuesday 22 September" in the reader's language, from the server's
// YYYY-MM-DD.
function noticeDate(iso, loc) {
  return new Date(iso + 'T12:00:00').toLocaleDateString(intlFor(loc), { weekday: 'long', day: 'numeric', month: 'long' });
}

function shiftHours(s) {
  const start = new Date(s.date + 'T' + s.clockIn + ':00Z').getTime();
  const end = new Date(s.clockOutDate + 'T' + s.clockOut + ':00Z').getTime();
  const h = (end - start) / 3600000;
  return Number.isInteger(h) ? h : Math.round(h * 10) / 10;
}
// "5 h 47 min", "47 min", "8 h"
function duration(mins, loc) {
  const h = Math.floor(mins / 60), m = mins % 60;
  if (!h) return trIn(loc, '{m} min', { m });
  if (!m) return trIn(loc, '{h} h', { h });
  return trIn(loc, '{h} h {m} min', { h, m });
}
const FLUSH_INTERVAL_MS = 20000;
// requiresFace came back true from /kiosk/identify — the server knows this
// PIN belongs to an enrolled employee, so a face capture is mandatory
// before we're willing to try again. Kept generous since these kiosks run
// on a real spread of hardware (iPadOS 15 through 26 — as old as an iPad
// Air 2), and the lightweight detector chosen for exactly that reason (see
// lib/faceModels.js) can still take a few extra seconds on the oldest
// devices, especially before its models are cached by the service worker.
const FACE_TIMEOUT_REQUIRED_MS = 20000;
// We couldn't reach /kiosk/identify at all (offline) so we don't actually
// know whether this PIN needs a face — try briefly anyway (see
// handlePinComplete's comment), but don't hold up a PIN-only employee's
// tap for long while the device has no connectivity regardless.
const FACE_TIMEOUT_OFFLINE_MS = 12000;
// Whether anyone at this company is enrolled for face verification, as last
// answered by /kiosk/config. Remembered on the device because the kiosk has
// to decide whether to prime the camera at startup (see kiosk/cameraReady.js)
// and startup is exactly when it might have no connectivity — a kiosk that
// boots during an outage should still behave the way it did yesterday
// rather than forgetting it needs a camera.
const FACE_IN_USE_KEY = 'bamboo-kiosk-face-in-use';
function rememberFaceInUse(inUse) {
  try { localStorage.setItem(FACE_IN_USE_KEY, inUse ? '1' : '0'); } catch { /* private mode — just don't remember */ }
}
function recallFaceInUse() {
  try { return localStorage.getItem(FACE_IN_USE_KEY) === '1'; } catch { return false; }
}
// The languages this kiosk's staff read, as last answered by /kiosk/config —
// remembered for the same reason as the camera: an offline start should
// still show the Chinese line it showed yesterday.
const STAFF_LOCALES_KEY = 'bamboo-kiosk-staff-locales';
function rememberStaffLocales(list) {
  try { localStorage.setItem(STAFF_LOCALES_KEY, JSON.stringify(list)); } catch { /* private mode */ }
}
function recallStaffLocales() {
  try { const v = JSON.parse(localStorage.getItem(STAFF_LOCALES_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
}

// The server's answer to a wrong PIN, listed so it gets translated too.
msg('Incorrect PIN.');

// The same words again in each other language the staff read, smaller,
// under the kiosk's own — for everything shown before we know who is
// tapping.
function Also({ locales, k, vars }) {
  const others = locales.filter((l) => l !== activeLocale());
  if (!others.length) return null;
  return others.map((l) => <span key={l} className="kiosk-also" lang={l}>{translate(l, k, vars)}</span>);
}

const ICON_PATHS = {
  checkCircle: <><circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="1.6" /><path d="M7.5 12.5l3 3 6-6.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></>,
  exit: <><path d="M9 4H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" /><path d="M20 12H9" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /><path d="M16 8l4 4-4 4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" /></>,
  cloud: <path d="M7 18a4 4 0 0 1-.5-7.97A5.5 5.5 0 0 1 17.2 8.06 4.5 4.5 0 0 1 17 17H7Z" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />,
  xCircle: <><circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="1.6" /><path d="M9 9l6 6M15 9l-6 6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></>,
  clock: <><circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="1.7" /><path d="M12 7.5V12l3 2" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></>,
  sun: <><circle cx="12" cy="12" r="4" stroke="currentColor" strokeWidth="1.7" /><path d="M12 2.5v2M12 19.5v2M4.6 4.6l1.4 1.4M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4L6 18M18 6l1.4-1.4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /></>,
  moon: <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />,
  calendar: <><rect x="3.5" y="5" width="17" height="15" stroke="currentColor" strokeWidth="1.7" /><path d="M3.5 10h17M8 3v4M16 3v4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /></>,
  warn: <><path d="M12 3.5 2.5 20h19L12 3.5Z" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" /><path d="M12 10v4.5M12 17.2v.3" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" /></>,
  backspace: <><path d="M8 6h11a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H8l-6-6 6-6Z" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" /><path d="M13 10l4 4m0-4l-4 4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /></>
};
function Icon({ name }) { return <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">{ICON_PATHS[name]}</svg>; }

function useClock() {
  const [now, setNow] = useState(new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  return now;
}

// What the server says when a card is refused (kiosk.service.js CARD_REFUSED),
// shown in the kiosk's language.
const CARD_REFUSED_TEXT = new Set([
  msg('This card has been stopped. Use your PIN, or ask HR for a new card.'),
  msg('This card has run out. Use your PIN, or ask HR for a new card.'),
  msg('This card is not in use any more.'),
  msg('This card is not one of ours.')
]);

export default function KioskPage() {
  // Each person sees their result in their own language (trIn): every
  // language's words are fetched once the kiosk is up, ready for the taps.
  useEffect(() => { LOCALES.forEach((l) => { loadCatalogue(l.code).catch(() => {}); }); }, []);
  const [pin, setPin] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState(null); // { kind: 'ok'|'error'|'pending', action, employeeName, time, status, minutesLate, message }
  const [pendingCount, setPendingCount] = useState(0);
  const [faceStage, setFaceStage] = useState(null); // { pin, optional } while the camera step is showing
  const [cardScan, setCardScan] = useState(false); // the camera reading a staff ID card instead of the keypad
  // A card scanner (USB or Bluetooth) types the card's code: heard any time the keypad is showing.
  useBarcodeWedge((code) => { if (/^bplid-/i.test(code)) handleCard(code); }, !faceStage && !result);
  const [cameraBlocked, setCameraBlocked] = useState(false); // camera needed here, but this device hasn't granted it
  const [staffLocales, setStaffLocales] = useState(recallStaffLocales);
  const resultTimerRef = useRef(null);
  const flushingRef = useRef(false);
  const locationRef = useRef(null); // latest GPS fix, kept fresh by watchPosition below
  const now = useClock();
  // The kiosk follows the OS's light/dark choice on this device, with a
  // small switch in the corner.
  const [theme, setTheme] = useState(getInitialTheme);
  useEffect(() => {
    applyTheme(theme);
    saveTheme(theme);
  }, [theme]);
  useEffect(() => () => clearTheme(), []);

  useEffect(() => () => { if (resultTimerRef.current) clearTimeout(resultTimerRef.current); }, []);

  useEffect(() => {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/kiosk-sw.js', { scope: '/kiosk' }).catch(() => {});
    }
  }, []);

  // Gets the camera permission dealt with at startup, on the idle screen,
  // instead of mid-clock-in — see kiosk/cameraReady.js for the whole story.
  // Only runs at all where face verification is actually in use: a company
  // with nobody enrolled never gets asked for a camera it will never open.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      let inUse;
      try {
        const cfg = await api.get('/kiosk/config');
        inUse = !!cfg.faceVerificationInUse;
        rememberFaceInUse(inUse);
        if (!cancelled && Array.isArray(cfg.staffLocales)) { setStaffLocales(cfg.staffLocales); rememberStaffLocales(cfg.staffLocales); }
      } catch {
        inUse = recallFaceInUse(); // offline at boot — go with what this device saw last
      }
      if (cancelled || !inUse) return;

      const state = await cameraPermissionState();
      if (cancelled) return;
      if (state === 'granted' || state === 'unavailable') return; // nothing to ask for
      if (state === 'denied') { setCameraBlocked(true); return; }

      // 'prompt' or 'unknown' (Safari) — ask now, while nobody is waiting.
      const outcome = await primeCamera();
      if (!cancelled && outcome !== 'granted') setCameraBlocked(true);
    })();
    return () => { cancelled = true; };
  }, []);

  // The kiosk is a fixed, plugged-in device, so every fix reports roughly
  // the same spot — this exists to timestamp clock events with the
  // kiosk's own location for the record, not to track the tapping
  // employee. watchPosition (not a one-off getCurrentPosition per tap)
  // keeps locationRef current in the background without adding latency
  // to a clock-in/out; a tap just uses whatever fix is on hand. Denied
  // permission or no fix yet simply means location stays null — never
  // something that blocks or fails a clock event.
  useEffect(() => {
    if (!('geolocation' in navigator)) return;
    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        locationRef.current = { lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy };
      },
      () => {},
      { enableHighAccuracy: true, maximumAge: 60000, timeout: 20000 }
    );
    return () => navigator.geolocation.clearWatch(watchId);
  }, []);

  useEffect(() => {
    setPendingCount(queueLength());
    flushQueue();
    window.addEventListener('online', flushQueue);
    const interval = setInterval(flushQueue, FLUSH_INTERVAL_MS);
    return () => {
      window.removeEventListener('online', flushQueue);
      clearInterval(interval);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Replays queued taps in the order they happened. A network failure mid-
  // replay means we're still offline — stop and leave the rest queued for
  // the next attempt. A rejection from the server (wrong/stale PIN by now,
  // already clocked out that day, timestamp too old to backdate) is
  // permanent — nothing to gain by retrying it, so it's dropped.
  async function flushQueue() {
    if (flushingRef.current) return;
    flushingRef.current = true;
    try {
      const items = peekQueue();
      for (const item of items) {
        try {
          // eslint-disable-next-line no-await-in-loop
          await api.post('/kiosk/clock', {
            pin: item.pin, occurredAt: item.occurredAt, location: item.location, faceDescriptor: item.faceDescriptor
          });
          removeFromQueue(item.tempId);
        } catch (err) {
          if (err instanceof ApiError) removeFromQueue(item.tempId);
          else break;
        }
      }
    } finally {
      setPendingCount(queueLength());
      flushingRef.current = false;
    }
  }

  // A tap by PIN, or by a staff ID card's code (card): a card needs the
  // connection, since the offline queue keeps PINs only.
  async function submitPin(fullPin, faceDescriptor, knownLocale, card) {
    let noticeShown = false;
    let reminder = false;
    setSubmitting(true);
    try {
      const r = card
        ? await api.post('/kiosk/card/clock', { code: card, location: locationRef.current, faceDescriptor: faceDescriptor || null })
        : await api.post('/kiosk/clock', { pin: fullPin, location: locationRef.current, faceDescriptor: faceDescriptor || null });
      noticeShown = !!(r.autoClosedShifts && r.autoClosedShifts.length);
      reminder = r.action === 'in';
      setResult({ locale: r.locale || knownLocale || null,
        kind: 'ok', action: r.action, employeeName: r.employeeName, firstName: r.firstName || r.employeeName, time: r.time, status: r.status, minutesLate: r.minutesLate,
        autoClosedShifts: r.autoClosedShifts || [], shift: r.shift || null, workedMinutes: r.workedMinutes, week: r.week || null, lateThisMonth: r.lateThisMonth || 0,
        ms: noticeShown ? NOTICE_DISPLAY_MS : reminder ? REMINDER_DISPLAY_MS : RESULT_DISPLAY_MS + 2500
      });
      if (r.action === 'in') playClockIn(); else playClockOut();
      flushQueue(); // a live tap just succeeded, so we're online — try any backlog too
    } catch (err) {
      if (err instanceof ApiError || card) {
        setResult({ kind: 'error', card: !!card, message: err instanceof ApiError ? err.message || tr('Something went wrong.') : tr('No connection: use your PIN until it is back.'), ms: RESULT_DISPLAY_MS });
        playWrongPin();
      } else {
        enqueueTap(fullPin, new Date().toISOString(), locationRef.current, faceDescriptor);
        setPendingCount(queueLength());
        setResult({ kind: 'pending', ms: RESULT_DISPLAY_MS });
      }
    } finally {
      setSubmitting(false);
      setPin('');
      resultTimerRef.current = setTimeout(() => setResult(null), noticeShown ? NOTICE_DISPLAY_MS : reminder ? REMINDER_DISPLAY_MS : RESULT_DISPLAY_MS + 2500);
    }
  }

  function dismissResult() {
    clearTimeout(resultTimerRef.current);
    setResult(null);
  }

  function showErrorResult(message, card) {
    setPin('');
    setResult({ kind: 'error', card: !!card, message, ms: RESULT_DISPLAY_MS });
    playWrongPin();
    resultTimerRef.current = setTimeout(() => setResult(null), RESULT_DISPLAY_MS);
  }

  // A PIN alone used to be enough to clock in/out; now, for an employee HR
  // has enrolled a face for, it also has to be their face. /kiosk/identify
  // resolves the PIN without clocking anything, purely so we know whether
  // to bother with the camera at all — most employees still have no face
  // on file (see migration 0039), and they should keep tapping in exactly
  // as fast as before.
  async function handlePinComplete(fullPin) {
    if (submitting || result || faceStage) return;
    setSubmitting(true);
    try {
      const r = await api.post('/kiosk/identify', { pin: fullPin });
      setSubmitting(false);
      if (r.requiresFace) {
        setFaceStage({ pin: fullPin, optional: false, locale: r.locale || null });
      } else {
        submitPin(fullPin, null, r.locale || null);
      }
    } catch (err) {
      setSubmitting(false);
      if (err instanceof ApiError) {
        showErrorResult(err.message || tr('Something went wrong.'));
      } else {
        // Offline — we can't ask the server whether this PIN needs a face,
        // so try briefly for one anyway (covers an enrolled employee
        // tapping during an outage) without holding up everyone else long.
        setFaceStage({ pin: fullPin, optional: true });
      }
    }
  }

  // A staff ID card shown to the camera or read by a scanner.
  async function handleCard(code) {
    if (submitting || result || faceStage) return;
    unlockAudio();
    setCardScan(false);
    setSubmitting(true);
    try {
      const r = await api.post('/kiosk/card/identify', { code });
      setSubmitting(false);
      if (r.requiresFace) setFaceStage({ pin: null, card: code, optional: false, locale: r.locale || null });
      else submitPin(null, null, r.locale || null, code);
    } catch (err) {
      setSubmitting(false);
      showErrorResult(err instanceof ApiError ? err.message || tr('Something went wrong.') : tr('No connection: use your PIN until it is back.'), true);
    }
  }

  function tapDigit(d) {
    if (submitting || result || faceStage) return;
    unlockAudio();
    const next = pin + d;
    setPin(next);
    if (next.length === PIN_LENGTH) handlePinComplete(next);
  }
  // The banner's own tap. Safari will refuse to prompt at all in some
  // situations unless the request comes straight out of a user gesture, so
  // this path matters beyond just being a retry button: it's the one that
  // reliably works after an automatic prime came back denied.
  async function enableCamera() {
    const outcome = await primeCamera();
    setCameraBlocked(outcome !== 'granted');
  }

  function tapClear() { if (!submitting) setPin(''); }
  function tapBackspace() { if (!submitting) setPin(pin.slice(0, -1)); }
  // A kiosk with a keyboard can type the PIN as well as tap it; Enter or
  // Escape clears a result early. A card scanner types like a keyboard too:
  // the digits inside a card code (it starts with letters) are not a PIN.
  const scanKeyAt = useRef(0);
  useEffect(() => {
    function onKey(e) {
      if (result && (e.key === 'Enter' || e.key === 'Escape')) { dismissResult(); return; }
      if (faceStage) return;
      if (e.key.length === 1 && !/^[0-9]$/.test(e.key)) { scanKeyAt.current = performance.now(); return; }
      if (/^[0-9]$/.test(e.key)) { if (performance.now() - scanKeyAt.current > 300) tapDigit(e.key); }
      else if (e.key === 'Backspace') tapBackspace();
      else if (e.key === 'Escape') tapClear();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const tone = result ? (result.kind === 'ok' ? (result.action === 'in' ? 'clockin' : 'clockout') : result.kind) : '';
  const clock = now.toLocaleTimeString(activeIntlLocale(), { hour: '2-digit', minute: '2-digit' });
  // The colon blinks; the seconds fill a line under the clock.
  const clockParts = clock.split(':');
  const seconds = now.getSeconds();
  const dateLine = now.toLocaleDateString(activeIntlLocale(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

  function facts(r, loc) {
    const out = [];
    if (r.action === 'in') {
      if (r.status === 'late') out.push({ icon: 'warn', tone: 'warn', text: trIn(loc, '{time} late for your shift', { time: duration(r.minutesLate || 0, loc) }) });
      else if (r.status) out.push({ icon: 'checkCircle', tone: 'good', text: trIn(loc, 'On time') });
      if (r.shift) {
        out.push({ icon: 'clock', text: r.shift.second && r.shift.end ? trIn(loc, 'Your second shift today: {start} to {end}', { start: r.shift.start, end: r.shift.end })
          : r.shift.end ? trIn(loc, 'Your shift: {start} to {end}', { start: r.shift.start, end: r.shift.end }) : trIn(loc, 'Your shift starts at {start}', { start: r.shift.start }) });
      }
    } else if (r.workedMinutes != null) {
      out.push({ icon: 'clock', tone: 'good', text: trIn(loc, 'You worked {time} this shift', { time: duration(r.workedMinutes, loc) }) });
    }
    if (r.week && r.week.days) {
      out.push({ icon: 'calendar', text: r.week.hours > 0
        ? (r.week.days === 1 ? trIn(loc, 'This week: 1 day, {h} hours', { h: r.week.hours }) : trIn(loc, 'This week: {n} days, {h} hours', { n: r.week.days, h: r.week.hours }))
        : (r.week.days === 1 ? trIn(loc, 'This week: 1 day') : trIn(loc, 'This week: {n} days', { n: r.week.days })) });
    }
    if (r.action === 'in' && r.lateThisMonth > 1) out.push({ icon: 'warn', tone: 'warn', text: trIn(loc, 'Late {n} times this month', { n: r.lateThisMonth }) });
    return out;
  }
  const rl = result && result.locale;   // the reader of this result

  return (
    <div className={'dk kiosk' + (tone ? ' is-' + tone : '')}>
      <span className="kiosk-orb is-a" aria-hidden="true" /><span className="kiosk-orb is-b" aria-hidden="true" /><span className="kiosk-orb is-c" aria-hidden="true" />
      <div className="kiosk-top">
        <div className="kiosk-brand"><i aria-hidden="true" />CHOU AND ASSOCIATES</div>
        <div className="kiosk-top-tools">
          {pendingCount > 0 && (
            <span className="kiosk-pending">
              <Icon name="cloud" />
              {pendingCount === 1 ? tr('1 tap syncing…') : tr('{n} taps syncing…', { n: pendingCount })}
            </span>
          )}
          <ThemeSwitch theme={theme} onChange={setTheme} className="kiosk-theme" />
        </div>
      </div>

      {result ? (
        <div className={'kiosk-card kiosk-result is-' + tone} role="status" aria-live="assertive">
          {tone === 'clockin' && <span className="kiosk-confetti" aria-hidden="true">{Array.from({ length: 36 }, (_, i) => <i key={i} style={{ '--i': i, '--x': (i * 53) % 97, '--r': ((i * 37) % 17) / 17 }} />)}</span>}
          {tone === 'clockout' && <span className="kiosk-bubbles" aria-hidden="true">{Array.from({ length: 14 }, (_, i) => <i key={i} style={{ '--x': (i * 41) % 95, '--r': ((i * 29) % 13) / 13 }} />)}</span>}
          <div className="kiosk-result-mark">
            <Icon name={result.kind === 'ok' ? (result.action === 'in' ? 'checkCircle' : 'exit') : result.kind === 'pending' ? 'cloud' : 'xCircle'} />
          </div>
          {result.kind === 'ok' && (
            <>
              <p className="kiosk-result-kicker">{result.action === 'in' ? trIn(rl, 'Clocked in at {time}', { time: result.time }) : trIn(rl, 'Clocked out at {time}', { time: result.time })}</p>
              <h1 className="kiosk-result-title">{result.action === 'in' ? trIn(rl, 'Welcome, {name}', { name: result.firstName }) : trIn(rl, 'Goodbye, {name}', { name: result.firstName })}</h1>
              <p className="kiosk-result-name">{result.employeeName}</p>
              {facts(result, rl).length > 0 && (
                <ul className="kiosk-facts">
                  {facts(result, rl).map((f, i) => <li key={i} className={f.tone ? 'is-' + f.tone : ''}><Icon name={f.icon} /><span>{f.text}</span></li>)}
                </ul>
              )}
              {result.action === 'in' && (
                <div className="kiosk-remind" role="alert" lang={rl || activeLocale()}>
                  <Icon name="exit" />
                  <div>
                    <p className="kiosk-remind-title">{trIn(rl, 'Don\'t forget to clock out before you leave')}</p>
                    <p className="kiosk-remind-body">{result.shift && result.shift.end
                      ? trIn(rl, 'Your shift ends at {end}. When you go home, tap your PIN here again.', { end: result.shift.end })
                      : trIn(rl, 'When you go home, tap your PIN here again.')}</p>
                  </div>
                </div>
              )}
              {result.autoClosedShifts && result.autoClosedShifts.length > 0 && (() => {
                const last = result.autoClosedShifts[0];
                const earlier = result.autoClosedShifts.length - 1;
                return (
                  <div className="kiosk-notice" role="alertdialog" aria-labelledby="kiosk-notice-title">
                    <div className="kiosk-notice-title" id="kiosk-notice-title">
                      <Icon name="clock" /> {trIn(rl, 'Your last shift was not clocked out')}
                    </div>
                    <p className="kiosk-notice-body">
                      {trIn(rl, 'You clocked in at {clockIn} on {date} but didn\'t clock out, so the system clocked you out automatically at {clockOut}, {hours} hours later.', {
                        clockIn: last.clockIn, date: noticeDate(last.date, rl), clockOut: last.clockOut, hours: shiftHours(last)
                      })}
                    </p>
                    {earlier > 0 && (
                      <p className="kiosk-notice-body">
                        {earlier === 1
                          ? trIn(rl, 'One earlier shift was also clocked out automatically.')
                          : trIn(rl, '{n} earlier shifts were also clocked out automatically.', { n: earlier })}
                      </p>
                    )}
                    <p className="kiosk-notice-body kiosk-notice-hint">
                      {trIn(rl, 'If you left at a different time, tell your supervisor so they can correct it. Remember to clock out at the end of every shift.')}
                    </p>
                  </div>
                );
              })()}
            </>
          )}
          {result.kind === 'pending' && (
            <>
              <p className="kiosk-result-kicker">{tr('No connection')}</p>
              <h1 className="kiosk-result-title">{tr('Recorded')}<Also locales={staffLocales} k="Recorded" /></h1>
              <p className="kiosk-result-name">{tr('No connection — this will sync automatically once you\'re back online.')}<Also locales={staffLocales} k={'No connection — this will sync automatically once you\'re back online.'} /></p>
            </>
          )}
          {result.kind === 'error' && (
            <>
              <p className="kiosk-result-kicker">{tr('Not clocked')}<Also locales={staffLocales} k="Not clocked" /></p>
              <h1 className="kiosk-result-title">{CARD_REFUSED_TEXT.has(result.message) ? tr(result.message) : result.message}{result.message === 'Incorrect PIN.' && <Also locales={staffLocales} k="Incorrect PIN." />}</h1>
              {!result.card && <p className="kiosk-result-name">{tr('Check your PIN and try again. If it keeps happening, ask your supervisor.')}<Also locales={staffLocales} k="Check your PIN and try again. If it keeps happening, ask your supervisor." /></p>}
            </>
          )}
          <button type="button" className="kiosk-done" onClick={dismissResult} autoFocus>{result.kind === 'ok' ? (result.autoClosedShifts && result.autoClosedShifts.length ? trIn(rl, 'OK, got it') : trIn(rl, 'Done')) : tr('Done')}</button>
          <span className="kiosk-timer" aria-hidden="true"><span key={result.time + result.kind} style={{ animationDuration: (result.ms || RESULT_DISPLAY_MS) + 'ms' }} /></span>
        </div>
      ) : (
        <div className="kiosk-card">
          <div className="kiosk-side">
            <p className="dk-eyebrow">{dateLine}</p>
            <div className="kiosk-clock" aria-label={clock}>
              {clockParts.length === 2 ? <>{clockParts[0]}<span className="kiosk-colon">:</span>{clockParts[1]}</> : clock}
              <small className="kiosk-sec">{String(seconds).padStart(2, '0')}</small>
            </div>
            <span className="kiosk-tick" aria-hidden="true"><i key={now.getMinutes()} style={{ width: ((seconds + 1) / 60) * 100 + '%' }} /></span>
            <h1 className="kiosk-title">{tr('Clock in or out')}<Also locales={staffLocales} k="Clock in or out" /></h1>
            <p className="dk-muted">{tr('Tap your 4-digit PIN. The same PIN clocks you in when you arrive and out when you leave.')}<Also locales={staffLocales} k="Tap your 4-digit PIN. The same PIN clocks you in when you arrive and out when you leave." /></p>
            <ol className="kiosk-steps">
              <li><span>1</span><div>{tr('Tap your PIN')}<Also locales={staffLocales} k="Tap your PIN" /></div></li>
              <li><span>2</span><div>{tr('Look at the camera if it asks')}<Also locales={staffLocales} k="Look at the camera if it asks" /></div></li>
              <li><span>3</span><div>{tr('Check your name on the screen')}<Also locales={staffLocales} k="Check your name on the screen" /></div></li>
            </ol>
            <p className="kiosk-leaving"><Icon name="exit" /><span>{tr('Going home? Clock out first: tap your PIN again.')}<Also locales={staffLocales} k="Going home? Clock out first: tap your PIN again." /></span></p>
            {cameraBlocked && (
              <button type="button" className="kiosk-camera-warning" onClick={enableCamera}>
                <Icon name="xCircle" />
                <span>
                  <strong>{tr('This kiosk can’t use its camera.')}</strong>
                  {tr('Tap here and choose Allow. Staff who clock in by face can’t use this device until someone does.')}
                </span>
              </button>
            )}
          </div>
          <div className="kiosk-main">
            {faceStage ? (
              <div className="kiosk-face-wrap">
                <FaceCapture
                  mode="kiosk"
                  title={trIn(faceStage.locale, 'Confirm it\'s you')}
                  subtitle={trIn(faceStage.locale, 'Hold still and look at the camera to finish clocking in or out.')}
                  timeoutMs={faceStage.optional ? FACE_TIMEOUT_OFFLINE_MS : FACE_TIMEOUT_REQUIRED_MS}
                  onCapture={(descriptor) => {
                    const p = faceStage.pin, loc = faceStage.locale, card = faceStage.card;
                    setFaceStage(null);
                    submitPin(p, descriptor, loc, card);
                  }}
                  onCancel={() => { setFaceStage(null); setPin(''); }}
                  onTimeout={() => {
                    const p = faceStage.pin, optional = faceStage.optional;
                    setFaceStage(null);
                    if (optional) submitPin(p);
                    else showErrorResult(tr("Couldn't see your face clearly — try again."));
                  }}
                  onError={(message, name) => {
                    const p = faceStage.pin, optional = faceStage.optional;
                    setFaceStage(null);
                    if (name === 'NotAllowedError') setCameraBlocked(true);
                    if (optional) submitPin(p);
                    else showErrorResult(message);
                  }}
                />
              </div>
            ) : (
              <>
                <div className={'kiosk-pin' + (submitting ? ' is-checking' : '')} aria-label={tr('PIN')}>
                  {Array.from({ length: PIN_LENGTH }).map((_, i) => <span key={i} className={i < pin.length ? 'is-on' : ''} />)}
                </div>
                <p className="kiosk-pin-note" role="status">{submitting ? tr('Checking…') : pin.length ? tr('{n} of 4', { n: pin.length }) : <>{tr('Enter your PIN')}<Also locales={staffLocales} k="Enter your PIN" /></>}</p>
                {cardScan ? (
                  <div className="kiosk-card-scan">
                    <QrScanner onCode={(code) => { if (/^bplid-/i.test(code)) handleCard(code); }} facing="user" />
                    <p>{tr('Hold your ID card up to the camera, the QR code facing it.')}</p>
                    <button type="button" className="kiosk-card-btn" onClick={() => setCardScan(false)}>{tr('Use my PIN instead')}</button>
                  </div>
                ) : <>
                  <div className="kiosk-keypad">
                    {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
                      <button key={d} type="button" disabled={submitting} onClick={() => tapDigit(d)}>{d}</button>
                    ))}
                    <button type="button" className="is-muted" disabled={submitting} onClick={tapClear}>{tr('Clear')}</button>
                    <button type="button" disabled={submitting} onClick={() => tapDigit('0')}>0</button>
                    <button type="button" className="is-muted" disabled={submitting} onClick={tapBackspace} aria-label={tr('Backspace')}><Icon name="backspace" /></button>
                  </div>
                  <button type="button" className="kiosk-card-btn" disabled={submitting} onClick={() => { unlockAudio(); setCardScan(true); }}>🪪 {tr('Scan my ID card')}</button>
                </>}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
