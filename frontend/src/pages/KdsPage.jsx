import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { tablePlace } from '../lib/tablePlace';
import { posFetch } from '../lib/posApi';
import { restaurantLogoUrl } from '../lib/restaurantLogos';
import DeviceLanguage from '../components/DeviceLanguage';
import { unlockAudio } from '../kiosk/kioskSounds';
import { loadSounds, playTone, saveSounds } from '../kiosk/kitchenTones';
import { activeIntlLocale, tr } from '../lib/i18n.jsx';
import { applyTheme, clearTheme, getInitialTheme, saveTheme } from '../lib/theme';
import ThemeSwitch from '../components/ThemeSwitch';
import { modsWords } from './till/tillBill';
import { buildKitchenChitBytes, buildRunnerTicketBytes, readPassPrntReply, reconnectBluetoothPrinter, reconnectPassPrnt, reconnectRawBt, reconnectShare, reconnectEposPrinter, reconnectSystemPrinter, reconnectUsbPrinter } from '../lib/thermalPrinter';
import PrinterPanel from '../components/PrinterPanel';
import { FulfillmentIcon, fulfillmentName } from './till/tillShared';
import { AllergyStrip } from './till/ServiceParts';
import { allergenWords, clashes } from './till/tillService';
import PrepDialog from './till/Prep';
import KdsSounds from './till/KdsSounds';
// The kitchen's reports, loaded when opened (till/KdsReports.jsx).
const KdsReports = lazy(() => import('./till/KdsReports'));
import { hubFetch } from './till/outage';
import { SITE } from '../lib/site';
import './till/till.css';
import '../components/DashKit.css';
import './RestaurantPosPage.css';
import './KdsPage.css';

// The kitchen display (KDS) — a full-screen page for a screen in the
// kitchen, at /kds, outside the app's sign-in like the till and the kiosk.
// It opens straight away, with no code or PIN (restaurantPos.service.js
// openKds): the restaurant is the website's (VITE_KDS_COMPANY: kds.
// starbartema.com is Star Bar's) or, in the OS, ?r=<code> (Star Bar
// unless said). The station ("Grill", "Bar"…, or all of them) is picked on
// the screen and kept on it; a tablet a manager set up in the till
// settings (Kitchen screens: restaurantKdsScreens.service.js) keeps the
// station it was given there.
//
// What the till sends (an open table's new round, or a sale when it is
// charged — restaurantKitchen.service.js fire) arrives as a ticket card
// with a ding: its number, the table, the waiter, any note, the dishes for
// this station, and what other stations are making for it. The card's top
// turns amber, then red, the longer it waits. A tap on a dish marks it
// done; Done finishes the card for this station. A ticket with every dish
// done moves to "Ready to serve", where it is served (taken off), or called
// back if that was a mistake. A dish taken off the order after it was sent
// is struck through in red, so the cook stops; a whole ticket cancelled
// stays up until a cook clears it. Above the cards, the "all day" count:
// how many of each dish are still to cook, across every ticket.
//
// The screen asks the server every few seconds and keeps working through a
// dropped connection (it shows the last it had, and says so). Timers run
// on the server's clock, whatever the screen's own clock says.
//
// Each ticket says dine in, to go, pickup or delivery (with the address and
// phone), and each dish its note. When the till settings ask for it
// (kitchen.printReady), finishing a ticket prints one for the runner: the
// number, who it is for and where it goes, every dish — on a thermal
// printer connected here, else through the device's print dialog.
//
// A screen for every station can show the Expo view instead (Square's
// expeditor screen): each order as one card with how far each station has
// got, glowing when all of it is ready, and "Hand over" to serve it — which
// also takes it off the ready-for-pickup board (ReadyBoardPage.jsx).

const SESSION_KEY = 'bamboo.kds.session';
const SCREEN_KEY = 'bamboo.kds.screen';
// The station picked on this screen ('all' or a station's id).
const STATION_KEY = 'bamboo.kds.station';
// Which restaurant's kitchen: the website's, or ?r= in the OS.
const KDS_COMPANY = (() => {
  try { const r = new URLSearchParams(window.location.search).get('r'); if (r) return r.trim().toUpperCase(); } catch { /* none asked for */ }
  return import.meta.env.VITE_KDS_COMPANY || 'SBR';
})();
// A new ticket rung again (keep ringing until someone taps) at most this many times.
const MAX_RINGS = 40;
const POLL_MS = 4000;
// Outage mode (pages/till/outage.js): what this screen keeps for when the
// internet is down — the last board, where the print hub answers on the
// restaurant's network — and how often it asks the hub for the tickets the
// tills sent it then.
const OUTAGE_KEY = 'bamboo.kds.outage';
const BOARD_KEY = 'bamboo.kds.board';
const HUB_POLL_MS = 3000;
const OUTAGE_EVERY_MS = 5 * 60000;
function readJson(key) { try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch { return null; } }

const EXPO_KEY = 'bamboo.kds.expo';

// The Expo view: every order, cooking or ready, with each station's part.
function ExpoBoard({ board, now, timing, busy, whereOf, onServe }) {
  const cards = board.ready.filter((t) => t.status !== 'cooking').map((t) => ({ t, ready: true }))
    .concat(board.ready.filter((t) => t.status === 'cooking').map((t) => ({ t, ready: false })))
    .concat(board.cooking.filter((t) => t.status !== 'cancelled' && !board.ready.some((r) => r.id === t.id)).map((t) => ({ t, ready: false })));
  if (!cards.length) {
    return <div className="kds-empty"><span className="kds-empty-art" aria-hidden="true">🧭</span><strong>{tr('Nothing to hand over')}</strong><p>{tr('Each order shows here with how far each station has got.')}</p></div>;
  }
  return cards.map(({ t, ready }, idx) => {
    const items = t.items.filter((i) => i.status !== 'cancelled');
    const done = items.filter((i) => i.status === 'done').length;
    const byStation = [];
    items.forEach((i) => {
      const k = i.stationName || tr('Kitchen');
      let s = byStation.find((x) => x.name === k);
      if (!s) { s = { name: k, done: 0, all: 0 }; byStation.push(s); }
      s.all += 1; if (i.status === 'done') s.done += 1;
    });
    const waitingOn = byStation.filter((s) => s.done < s.all).map((s) => s.name);
    const mins = (now - new Date(t.firedAt || t.createdAt).getTime()) / 60000;
    const tone = ready ? 'ready' : mins >= timing.lateAfter ? 'late' : mins >= timing.warnAfter ? 'warn' : 'ok';
    return (
      <article key={t.id} className={'kds-expo is-' + tone + (t.practice ? ' is-practice' : '')} style={{ '--d': Math.min(idx, 12), '--p': items.length ? done / items.length : 0 }}>
        {t.practice && <p className="kds-practice">{tr('PRACTICE: not a real order')}</p>}
        <header className="kds-expo-head">
          <span className="kds-no">#{t.number}</span>
          <span className="kds-where"><strong>{whereOf(t)}</strong><small>{t.waiterName || ''}</small></span>
          <span className="kds-timer">{ready && t.readyAt ? '✓ ' + mmss(now - new Date(t.readyAt).getTime()) : mmss(now - new Date(t.firedAt || t.createdAt).getTime())}</span>
        </header>
        <div className="kds-expo-bar" aria-label={tr('{done} of {all} dishes ready', { done, all: items.length })}><i /></div>
        <ul className="kds-expo-st is-plain">
          {byStation.map((s) => <li key={s.name} className={s.done === s.all ? 'is-done' : ''}><b>{s.done === s.all ? '✓' : s.done + '/' + s.all}</b>{s.name}</li>)}
        </ul>
        <ul className="kds-expo-items is-plain">
          {items.map((i) => <li key={i.id} className={'is-' + i.status}><b>{qtyText(i.qty)}×</b><span>{i.name}</span><i aria-hidden="true">{i.status === 'done' ? '✓' : ''}</i></li>)}
        </ul>
        <footer className="kds-ticket-foot">
          {ready ? <button type="button" className="kds-btn is-serve kds-expo-go" disabled={busy.has(t.id)} onClick={() => onServe(t)}>🛎️ {tr('Hand over')}</button>
            : <p className="kds-expo-wait">{tr('Waiting for {stations}', { stations: waitingOn.join(', ') })}</p>}
        </footer>
      </article>
    );
  });
}

function readKey(key, fallback) { try { const v = localStorage.getItem(key); return v === null ? fallback : v; } catch { return fallback; } }
function writeKey(key, value) { try { localStorage.setItem(key, value); } catch { /* remembered for this visit only */ } }
function qtyText(q) { return Number.isInteger(q) ? String(q) : String(Math.round(q * 100) / 100); }
function mmss(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  return m >= 60 ? Math.floor(m / 60) + ':' + String(m % 60).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0') : m + ':' + String(s % 60).padStart(2, '0');
}
function timeOf(iso) { return new Date(iso).toLocaleTimeString(activeIntlLocale(), { hour: '2-digit', minute: '2-digit' }); }
function whereOf(t) {
  if (t.fulfillment === 'togo') return (t.label || t.guestName || '') + ' · ' + tr('To go');
  if (t.fulfillment === 'pickup') return (t.label || t.guestName || '') + ' · ' + tr('Counter');
  if (t.fulfillment === 'delivery') return t.guestName || t.label || tr('Delivery');
  return tablePlace(t.tableName, t.label) || t.guestName || tr('Counter');
}

export default function KdsPage() {
  const [session, setSession] = useState(null);
  const [prepOpen, setPrepOpen] = useState(false); // the prep list (till/Prep.jsx)
  const [reportsOpen, setReportsOpen] = useState(false); // the kitchen's reports (till/KdsReports.jsx)
  const [checked, setChecked] = useState(false);
  const [openProblem, setOpenProblem] = useState(null); // why the kitchen screen did not open
  const stationRef = useRef(readKey(STATION_KEY, 'all'));
  const [board, setBoard] = useState(null);
  const [offline, setOffline] = useState(false);
  // Outage mode: the print hub, and the tickets the tills sent it with no internet.
  const [outage, setOutage] = useState(() => readJson(OUTAGE_KEY));
  const [hubTickets, setHubTickets] = useState(() => new Map());
  const [hubOk, setHubOk] = useState(null);
  const hubSince = useRef(0);
  const hubSeen = useRef(null);
  const outageAt = useRef(0);
  const [problem, setProblem] = useState(null);
  const [offset, setOffset] = useState(0); // the server's clock minus this screen's
  const [tick, setTick] = useState(() => Date.now());
  // This screen's sounds (kiosk/kitchenTones.js, till/KdsSounds.jsx), and a
  // new ticket still ringing until someone touches the screen.
  const [sounds, setSounds] = useState(loadSounds);
  const sound = sounds.on;
  const [soundsOpen, setSoundsOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false); // the More menu of the screen's tools
  const [moreRight, setMoreRight] = useState(false); // opens leftwards from a button on the right
  const moreRef = useRef(null);
  // A tap anywhere else closes More.
  useEffect(() => {
    if (!moreOpen) return undefined;
    const away = (e) => { if (moreRef.current && !moreRef.current.contains(e.target)) setMoreOpen(false); };
    const esc = (e) => { if (e.key === 'Escape') setMoreOpen(false); };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', esc); };
  }, [moreOpen]);
  const [ringing, setRinging] = useState(false);
  const ringRef = useRef(null); // { last, count } while a new ticket keeps ringing
  const [fresh, setFresh] = useState(() => new Set());
  const [busy, setBusy] = useState(() => new Set());
  const [showRecent, setShowRecent] = useState(false);
  const [expo, setExpo] = useState(() => readKey(EXPO_KEY, 'off') === 'on');
  const readySeen = useRef(null); // orders already all ready, to chime in the Expo view for new ones
  const [theme, setTheme] = useState(getInitialTheme);
  // A thermal printer at the kitchen, and the ticket being printed through
  // the print dialog when there is none.
  const [printer, setPrinter] = useState(null);
  const [printerOpen, setPrinterOpen] = useState(false); // how this screen prints (components/PrinterPanel.jsx)
  const [printing, setPrinting] = useState(null);
  const [paper, setPaper] = useState(null);
  const seenRef = useRef(null); // ticket ids already shown, to ding only for new ones
  // Each new ticket printed as it comes, on this screen's printer (kept on this device).
  const [autoPrint, setAutoPrint] = useState(() => { try { return localStorage.getItem('bamboo.kds.autoprint') === '1'; } catch { return false; } });
  const autoRef = useRef({ on: autoPrint, printer: null, company: '' });
  const soundRef = useRef(sounds);
  useEffect(() => { soundRef.current = sounds; }, [sounds]);
  // A new ticket: its tone, and again every so often until someone touches the screen.
  const ring = useCallback(() => {
    const s = soundRef.current;
    if (!s.on) return;
    playTone(s.newTone, s.volume);
    if (s.repeat > 0) { ringRef.current = { last: Date.now(), count: 0 }; setRinging(true); }
  }, []);
  useEffect(() => {
    const t = setInterval(() => {
      const r = ringRef.current, s = soundRef.current;
      if (!r) return;
      if (!s.on || !s.repeat || r.count >= MAX_RINGS) { ringRef.current = null; setRinging(false); return; }
      if (Date.now() - r.last >= s.repeat * 1000) { playTone(s.newTone, s.volume); r.last = Date.now(); r.count += 1; }
    }, 1000);
    const heard = () => { if (ringRef.current) { ringRef.current = null; setRinging(false); } };
    window.addEventListener('pointerdown', heard, true);
    window.addEventListener('keydown', heard, true);
    return () => { clearInterval(t); window.removeEventListener('pointerdown', heard, true); window.removeEventListener('keydown', heard, true); };
  }, []);
  function changeSounds(s) { setSounds(s); saveSounds(s); if (!s.on || !s.repeat) { ringRef.current = null; setRinging(false); } }
  const expoRef = useRef(false);
  useEffect(() => { autoRef.current = { on: autoPrint, printer, company: session ? session.companyName : '' }; }, [autoPrint, printer, session]);

  useEffect(() => {
    applyTheme(theme);
    saveTheme(theme);
  }, [theme]);
  useEffect(() => () => clearTheme(), []);
  useEffect(() => { const t = setInterval(() => setTick(Date.now()), 1000); return () => clearInterval(t); }, []);
  // The screen kept on this device (kds-sw.js): a tablet starting again after
  // a power cut opens it with the internet still down.
  useEffect(() => {
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/kds-sw.js', { scope: SITE === 'kds' ? '/' : '/kds' }).catch(() => {});
  }, []);
  useEffect(() => {
    (async () => {
      const sys = reconnectEposPrinter() || reconnectSystemPrinter() || reconnectPassPrnt() || reconnectRawBt() || reconnectShare();
      if (sys) { setPrinter(sys); return; }
      const usb = await reconnectUsbPrinter();
      if (usb) { setPrinter(usb); return; }
      const bt = await reconnectBluetoothPrinter();
      if (bt) setPrinter(bt);
    })();
  }, []);
  // Back from Star's PassPRNT app: why it did not print, if it did not.
  useEffect(() => {
    const said = () => { const r = readPassPrntReply(); if (r && !r.ok) setProblem(tr('The Star printer did not print: {message}', { message: r.message || tr('no answer from PassPRNT') })); };
    said();
    window.addEventListener('hashchange', said);
    return () => window.removeEventListener('hashchange', said);
  }, []);
  // The ticket in the print dialog: printed once it is on the page, with
  // everything else hidden only for this print (KdsPage.css).
  useEffect(() => {
    if (!paper) return undefined;
    const t = setTimeout(() => {
      const done = () => { document.body.classList.remove('kds-printing'); window.removeEventListener('afterprint', done); };
      window.addEventListener('afterprint', done);
      document.body.classList.add('kds-printing');
      window.print();
      setPaper(null);
    }, 60);
    return () => clearTimeout(t);
  }, [paper]);

  // Opening the kitchen screen: no code, no PIN. One at a time.
  const openRef = useRef(null);
  const openScreen = useCallback(() => {
    if (openRef.current) return openRef.current;
    openRef.current = (async () => {
      try {
        const s = await posFetch('POST', '/pos/kds/open', null, { code: KDS_COMPANY, screenToken: readKey(SCREEN_KEY, '') || undefined });
        writeKey(SESSION_KEY, JSON.stringify(s));
        seenRef.current = null;
        setSession(s); setOpenProblem(null);
        return s;
      } catch (err) {
        setOpenProblem(err.status ? err.message : tr('Cannot reach the server. Check the internet and reload.'));
        return null;
      } finally { openRef.current = null; }
    })();
    return openRef.current;
  }, []);
  // Its session ran out (or was refused): open it again.
  const signOut = useCallback(() => {
    try { localStorage.removeItem(SESSION_KEY); } catch { /* nothing kept */ }
    setSession(null); seenRef.current = null;
    openScreen();
  }, [openScreen]);
  function pickStation(v) {
    stationRef.current = v; writeKey(STATION_KEY, v);
    seenRef.current = null;
    if (session) load(session);
  }

  // New tickets on this station's printer, when asked to (autoPrint): the
  // same ticket a till prints for a station without a screen.
  function printNew(list, courses) {
    const a = autoRef.current;
    if (!a.on || !a.printer || !list.length) return;
    list.forEach((t) => {
      const chit = { station: t.items[0] && t.items[0].stationName ? t.items[0].stationName : tr('Kitchen'), number: t.number, label: t.label, tableName: t.tableName, waiterName: t.waiterName,
        fulfillment: t.fulfillment, course: t.course, guests: t.guests, allergy: t.allergy, allergens: t.allergens, note: t.note, sentAt: t.firedAt || t.createdAt,
        items: t.items.filter((i) => i.status === 'cooking').map((i) => ({ name: i.name, qty: i.qty, note: i.note, seat: i.seat, mods: i.mods, allergens: i.allergens })) };
      a.printer.write(buildKitchenChitBytes(chit, a.company, { courseName: t.course ? courses[t.course - 1] || '' : '', practice: !!t.practice })).catch(() => {});
    });
  }
  const load = useCallback(async (s) => {
    try {
      const pick = stationRef.current;
      const b = await posFetch('GET', '/pos/kds' + (pick && pick !== 'all' ? '?station=' + encodeURIComponent(pick) : ''), s.token);
      setOffset(new Date(b.now).getTime() - Date.now());
      setOffline(false); setProblem(null);
      // A ding, and a glow, for tickets not seen before (not on first load).
      const ids = b.cooking.map((t) => t.id);
      if (seenRef.current) {
        const added = ids.filter((id) => !seenRef.current.has(id));
        if (added.length) {
          ring();
          // Only what was just sent: a ticket moved here with the dishes of an
          // order joined, moved or partly paid keeps when it was first sent,
          // and is not printed again (that is the old order).
          const nowMs = new Date(b.now).getTime();
          printNew(b.cooking.filter((t) => added.includes(t.id) && t.status === 'cooking' && nowMs - new Date(t.firedAt || t.createdAt).getTime() < 3 * 60 * 1000), b.courses || []);
          setFresh((f) => new Set([...f, ...added]));
          setTimeout(() => setFresh((f) => { const n = new Set(f); added.forEach((id) => n.delete(id)); return n; }), 8000);
        }
        ids.forEach((id) => seenRef.current.add(id));
      } else seenRef.current = new Set(ids);
      // In the Expo view: a ding-dong when an order is all ready.
      const readyIds = b.ready.filter((t) => t.status !== 'cooking').map((t) => t.id);
      if (readySeen.current && expoRef.current && soundRef.current.on && readyIds.some((id) => !readySeen.current.has(id))) playTone(soundRef.current.readyTone, soundRef.current.volume);
      readySeen.current = new Set(readyIds);
      setBoard(b);
      writeKey(BOARD_KEY, JSON.stringify(b));
      // For an outage: where the print hub answers, kept on this device.
      if (Date.now() - outageAt.current > OUTAGE_EVERY_MS) {
        outageAt.current = Date.now();
        posFetch('GET', '/pos/kitchen/outage', s.token).then((o) => { writeKey(OUTAGE_KEY, JSON.stringify(o)); setOutage(o); }).catch(() => { outageAt.current = 0; });
      }
      return true;
    } catch (err) {
      if (err.status === 401) { signOut(); return 'signed-out'; }
      // The station picked here was taken away: every station again.
      if (err.status === 404 && stationRef.current !== 'all') { stationRef.current = 'all'; writeKey(STATION_KEY, 'all'); return false; }
      if (err.status) setProblem(err.message);
      else {
        setOffline(true);
        // Started again with no internet: the last board this screen had.
        setBoard((cur) => cur || readJson(BOARD_KEY));
      }
      return false;
    }
  }, [signOut, ring]);

  // Outage mode: the tickets the tills sent the print hub with no internet,
  // asked for every few seconds while there is a hub (new ones ding).
  useEffect(() => {
    const hub = outage && outage.hub;
    if (!session || !hub) return undefined;
    let stop = false;
    async function ask() {
      try {
        const r = await hubFetch(hub, 'GET', '/lan/tickets?since=' + hubSince.current, null, 4000);
        if (stop) return;
        hubSince.current = Math.max(0, Number(r.now || 0) - 5000);
        setHubOk(true);
        const list = r.tickets || [];
        if (!list.length) return;
        const added = hubSeen.current ? list.filter((t) => !t.doneAt && !hubSeen.current.has(t.id)) : [];
        if (!hubSeen.current) hubSeen.current = new Set();
        list.forEach((t) => hubSeen.current.add(t.id));
        setHubTickets((m) => { const n = new Map(m); list.forEach((t) => n.set(t.id, t)); return n; });
        if (added.length) {
          ring();
          setFresh((f) => new Set([...f, ...added.map((t) => t.id)]));
          setTimeout(() => setFresh((f) => { const n = new Set(f); added.forEach((t) => n.delete(t.id)); return n; }), 8000);
        }
      } catch { if (!stop) setHubOk(false); }
    }
    ask();
    const t = setInterval(ask, HUB_POLL_MS);
    return () => { stop = true; clearInterval(t); };
  }, [session, outage, ring]);
  async function hubDone(t, done) {
    unlockAudio();
    setBusy((b) => new Set(b).add(t.id));
    try {
      const r = await hubFetch(outage.hub, 'POST', '/lan/tickets/' + encodeURIComponent(t.id), { done }, 4000);
      setHubTickets((m) => new Map(m).set(t.id, r.ticket || { ...t, doneAt: done ? Date.now() : null }));
    } catch (err) { setProblem(tr('Could not reach the print hub: {message}', { message: err.message })); }
    finally { setBusy((b) => { const n = new Set(b); n.delete(t.id); return n; }); }
  }

  // Open straight away. With no internet, the session kept from before
  // (with its last board) until the internet is back.
  useEffect(() => {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null'); } catch { saved = null; }
    if (saved && !saved.open) saved = null; // a cook's sign-in from before: not kept
    openScreen().then((s) => {
      if (!s && saved) { setSession(saved); setOffline(true); setBoard((cur) => cur || readJson(BOARD_KEY)); }
      setChecked(true);
    });
  }, [openScreen]);


  // Ask again every few seconds (a manager may move the screen to another station).
  useEffect(() => {
    if (!session) return undefined;
    load(session);
    const t = setInterval(() => load(session), POLL_MS);
    return () => clearInterval(t);
  }, [session, load]);

  async function act(key, method, path, body) {
    unlockAudio();
    setBusy((b) => new Set(b).add(key));
    try { await posFetch(method, path, session.token, body); await load(session); } catch (err) {
      if (err.status === 401) signOut(); else if (err.status) setProblem(err.message); else setOffline(true);
    } finally { setBusy((b) => { const n = new Set(b); n.delete(key); return n; }); }
  }
  const printReady = !!(board && board.printReady);
  async function printTicket(t) {
    setPrinting(t.id);
    try {
      const full = await posFetch('POST', '/pos/kds/tickets/' + t.id + '/printed', session.token);
      if (printer) await printer.write(buildRunnerTicketBytes(full, session.companyName, { practice: !!(full.practice || t.practice) }));
      else setPaper(full);
    } catch (err) {
      if (err.status === 401) signOut(); else setProblem(tr('Could not print the ticket: {message}', { message: err.message }));
    } finally { setPrinting(null); }
  }
  async function toggleItem(i) {
    unlockAudio();
    setBusy((b) => new Set(b).add(i.id));
    try {
      const r = await posFetch('POST', '/pos/kds/items/' + i.id, session.token, { done: i.status !== 'done' });
      await load(session);
      // The last dish done: the ticket is ready — print it if asked.
      if (printReady && r.status === 'ready' && i.status !== 'done') { const t = (board.cooking || []).find((x) => x.id === r.ticketId); if (t) printTicket(t); }
    } catch (err) {
      if (err.status === 401) signOut(); else if (err.status) setProblem(err.message); else setOffline(true);
    } finally { setBusy((b) => { const n = new Set(b); n.delete(i.id); return n; }); }
  }
  async function finish(t) {
    unlockAudio();
    setBusy((b) => new Set(b).add(t.id));
    try {
      const r = await posFetch('POST', '/pos/kds/tickets/' + t.id + '/done', session.token, { station: board ? board.station : 'all' });
      await load(session);
      if (printReady && r.status === 'ready') printTicket(t);
    } catch (err) {
      if (err.status === 401) signOut(); else if (err.status) setProblem(err.message); else setOffline(true);
    } finally { setBusy((b) => { const n = new Set(b); n.delete(t.id); return n; }); }
  }
  const serve = (t) => act(t.id, 'POST', '/pos/kds/tickets/' + t.id + '/served', { from: 'kds' });
  const recall = (t) => act(t.id, 'POST', '/pos/kds/tickets/' + t.id + '/recall');
  function openSounds() { unlockAudio(); setSoundsOpen(true); }
  function toggleAutoPrint() {
    const on = !autoPrint;
    setAutoPrint(on);
    try { localStorage.setItem('bamboo.kds.autoprint', on ? '1' : '0'); } catch { /* this device only */ }
  }
  function fullScreen() {
    const el = document.documentElement;
    if (document.fullscreenElement || document.webkitFullscreenElement) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    else if (el.requestFullscreen) el.requestFullscreen().catch(() => {});
    else if (el.webkitRequestFullscreen) el.webkitRequestFullscreen();
  }

  const now = tick + offset;
  // How many of each dish are still to cook, across every ticket on screen.
  const allDay = useMemo(() => {
    const m = new Map();
    (board ? board.cooking : []).forEach((t) => t.items.forEach((i) => {
      if (i.status !== 'cooking') return;
      m.set(i.name, (m.get(i.name) || 0) + i.qty);
    }));
    return Array.from(m.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [board]);

  const themeButton = <ThemeSwitch theme={theme} onChange={setTheme} className="kds-tool" />;
  const clock = new Date(now).toLocaleTimeString(activeIntlLocale(), { hour: '2-digit', minute: '2-digit' });

  if (!checked) return null;
  // Opening, or it could not open: why, and try again.
  if (!session) {
    return (
      <div className="dk pos-shell pos-gate kds-gate">
        <span className="pos-orb is-a" aria-hidden="true" /><span className="pos-orb is-b" aria-hidden="true" />
        <div className="pos-gate-top"><DeviceLanguage className="pos-lang" />{themeButton}</div>
        <div className="pos-gate-card">
          <div className="pos-gate-side">
            <p className="dk-eyebrow">{tr('Kitchen screen')}</p>
            <div className="pos-clock">{clock}</div>
            {openProblem ? <p className="pos-pin-note is-bad" role="alert">{openProblem}</p> : <p className="dk-muted">{tr('Opening…')}</p>}
            {openProblem && <button type="button" className="btn btn-primary" onClick={() => { setOpenProblem(null); openScreen(); }}>{tr('Try again')}</button>}
          </div>
        </div>
      </div>
    );
  }

  const stations = board ? board.stations : [];
  const timing = board ? board.timing : { warnAfter: 10, lateAfter: 20 };
  // The station: picked on this screen, or a manager's for a screen set up in Till settings → Kitchen screens.
  const station = board ? board.station : 'all';
  // The print hub's tickets for this screen's station: still to cook, and
  // the last few done (to put one back, done by mistake).
  const mineOnHub = (t) => station === 'all' || !t.stationId || t.stationId === station;
  const hubCooking = Array.from(hubTickets.values()).filter((t) => !t.doneAt && mineOnHub(t)).sort((a, b) => a.createdAt - b.createdAt);
  const hubDoneList = Array.from(hubTickets.values()).filter((t) => t.doneAt && Date.now() - t.doneAt < 15 * 60000 && mineOnHub(t)).sort((a, b) => b.doneAt - a.doneAt).slice(0, 6);
  const here = (board && board.screen) || session.screen || null;
  const expoOn = expo && station === 'all';
  expoRef.current = expoOn;
  const picked = station !== 'all' ? stations.find((st) => st.id === station) : null;
  const stationName = here && here.stationName ? here.stationName : picked ? picked.name : tr('All stations');
  // A course that waited counts from when it was called.
  function toneOf(t) {
    const m = (now - new Date(t.firedAt || t.createdAt).getTime()) / 60000;
    return m >= timing.lateAfter ? 'late' : m >= timing.warnAfter ? 'warn' : 'ok';
  }

  return (
    <div className="dk kds" data-brand={session.companyCode}>
      <header className="kds-top">
        <div className="kds-who">
          {restaurantLogoUrl(session.companyCode) && <span className="kds-logo"><img src={restaurantLogoUrl(session.companyCode)} alt="" /></span>}
          <div className="kds-who-text">
            <strong>{here ? here.name : tr('Kitchen')} · {stationName}</strong>
            <small>{[session.companyName, session.employeeName].filter(Boolean).join(' · ')}</small>
          </div>
        </div>
        {here && here.id ? <span className="kds-station-pill" title={tr('A manager sets this screen\'s station in Till settings → Kitchen screens.')}>{stationName}</span> : (
          <select className="kds-station-pill kds-station-pick" value={station} aria-label={tr('Station')} onChange={(e) => pickStation(e.target.value)}>
            <option value="all">{tr('All stations')}</option>
            {stations.map((st) => <option key={st.id} value={st.id}>{st.name}</option>)}
          </select>
        )}
        <div className="kds-counts" aria-live="polite">
          <span className="is-cooking"><b>{board ? board.counts.cooking : '–'}</b>{tr('cooking')}</span>
          <span className="is-ready"><b>{board ? board.counts.ready : '–'}</b>{tr('ready')}</span>
        </div>
        <div className="kds-tools">
          <span className="kds-clock">{clock}</span>
          {/* Everything else on the screen's tools, behind More. */}
          <div className="kds-more" ref={moreRef}>
            <button type="button" className={'kds-tool is-text' + (moreOpen ? ' is-on' : '')} aria-haspopup="true" aria-expanded={moreOpen} onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMoreRight(r.left + r.width / 2 > window.innerWidth / 2); setMoreOpen((o) => !o); }}>☰ {tr('More')}</button>
            {moreOpen && (
              <div className={'kds-more-menu' + (moreRight ? ' is-right' : '')} role="group" aria-label={tr('More')}>
              <button type="button" className={'kds-tool is-text' + (sound ? ' is-on' : '')} onClick={() => { setMoreOpen(false); openSounds(); }} aria-haspopup="dialog" title={sound ? tr('Sounds: a tone for each new ticket. Tap to choose') : tr('Sound off. Tap to turn it on')}>{sound ? '🔔 ' + tr('Sounds') : '🔕 ' + tr('Sound off')}</button>
              <button type="button" className="kds-tool is-text" onClick={() => { setMoreOpen(false); fullScreen(); }}>⛶ {tr('Full screen')}</button>
              {station === 'all' && (
                <button type="button" className={'kds-tool is-text' + (expoOn ? ' is-on' : '')} aria-pressed={expoOn} title={tr('Each order with every station\'s part, to hand over when all of it is ready')}
                  onClick={() => { const on = !expo; setExpo(on); writeKey(EXPO_KEY, on ? 'on' : 'off'); }}>🧭 {tr('Expo')}</button>
              )}
              <button type="button" className={'kds-tool is-text' + (autoPrint ? ' is-on' : '')} aria-pressed={autoPrint} onClick={toggleAutoPrint}
                title={tr('Print each new ticket on this screen\'s printer as it comes')}>🧾 {autoPrint ? tr('Printing new tickets') : tr('Print new tickets')}</button>
              {(printReady || autoPrint) && (printer
                ? <button type="button" className="kds-tool is-text kds-printer" title={printer.name} onClick={() => { setMoreOpen(false); setPrinterOpen(true); }}>🖨 {tr('Printer ready')}</button>
                : <button type="button" className="kds-tool is-text" onClick={() => { setMoreOpen(false); setPrinterOpen(true); }} title={tr('Tickets print through the print dialog until a printer is connected.')}>🖨 {tr('Connect printer')}</button>)}
              <button type="button" className="kds-tool is-text" onClick={() => { setMoreOpen(false); setPrepOpen(true); }}>🔪 {tr('Prep list')}</button>
              <button type="button" className="kds-tool is-text" onClick={() => { setMoreOpen(false); setReportsOpen(true); }}>📊 {tr('Reports')}</button>
              <DeviceLanguage className="kds-lang" />
              {themeButton}
              </div>
            )}
          </div>
        </div>
      </header>
      {prepOpen && session && <PrepDialog token={session.token} onClose={() => setPrepOpen(false)} />}
      {soundsOpen && <KdsSounds sounds={sounds} onChange={changeSounds} onClose={() => setSoundsOpen(false)} />}
      {ringing && <div className="kds-ringing" role="status"><span aria-hidden="true">🔔</span>{tr('New ticket: tap anywhere on the screen to stop the ringing')}</div>}
      {reportsOpen && session && (
        <Suspense fallback={null}>
          <KdsReports token={session.token} companyName={session.companyName} printer={printer} onClose={() => setReportsOpen(false)} onSignedOut={() => { setReportsOpen(false); signOut(); }} />
        </Suspense>
      )}

      {offline && (
        <div className={'kds-banner is-offline' + (outage && outage.hub && hubOk ? ' is-hub' : '')} role="status">{outage && outage.hub
          ? (hubOk ? tr('No internet: new orders come through the print hub on the restaurant\'s network.') : tr('No internet, and the print hub does not answer. Showing the last tickets; ask the till for new ones.'))
          : tr('Cannot reach the server. Showing the last tickets; new ones will come in when it is back.')}</div>
      )}
      {(hubCooking.length > 0 || hubDoneList.length > 0) && (
        <section className="kds-outage" aria-label={tr('Taken with no internet')}>
          <h2 className="kds-outage-h"><span aria-hidden="true">📶</span>{tr('Taken with no internet')}<b>{hubCooking.length}</b><small>{tr('Sent through the print hub. Tap Done when it is out.')}</small></h2>
          {hubCooking.length > 0 && (
            <div className="kds-outage-list">
              {hubCooking.map((t, idx) => (
                <article key={t.id} className={'kds-ticket is-outage' + (fresh.has(t.id) ? ' is-fresh' : '')} style={{ '--d': Math.min(idx, 12) }}>
                  <header className="kds-ticket-head">
                    <span className="kds-no">#{String(t.number || '').replace(/^OFF-/, '')}</span>
                    <span className="kds-where"><strong>{whereOf(t)}</strong><small>{[station === 'all' ? t.station : null, t.waiterName, t.guests ? (t.guests === 1 ? tr('1 guest') : tr('{n} guests', { n: t.guests })) : null,
                      tr('sent {time}', { time: timeOf(t.sentAt) }), t.from ? tr('from {name}', { name: t.from }) : null].filter(Boolean).join(' · ')}</small></span>
                    <span className="kds-timer">{mmss(Date.now() - t.sentAt)}</span>
                  </header>
                  {t.course && <p className="kds-course">{tr(t.course)}{t.waits ? ' · ' + tr('Wait: cook it when it is called') : ''}</p>}
                  <AllergyStrip allergy={(t.allergens || []).length || t.allergy ? { list: t.allergens, note: t.allergy } : null} className="kds-allergy" />
                  {t.fulfillment && t.fulfillment !== 'dine_in' && <p className={'kds-ful is-' + t.fulfillment}><span className={'tl-ful is-' + t.fulfillment}><FulfillmentIcon kind={t.fulfillment} />{fulfillmentName(t.fulfillment)}</span></p>}
                  {t.note && <p className="kds-note"><span aria-hidden="true">✎</span>{t.note}</p>}
                  <ul className="kds-items">
                    {t.items.map((i, k) => {
                      const bad = clashes(i.allergens, { list: t.allergens });
                      return (
                        <li key={k}>
                          <div className={'kds-item is-cooking' + (bad.length ? ' is-clash' : '')}>
                            <b>{qtyText(i.qty)}×</b>
                            <span className="kds-item-name">{i.seat ? <em className="kds-seat">{tr('Seat {n}', { n: i.seat })}</em> : null}{i.name}
                              {bad.length > 0 && <small className="kds-item-clash">⚠ {tr('Has {allergens}', { allergens: bad.map((x) => allergenWords(x, tr)).join(', ') })}</small>}
                              {(i.mods || []).length > 0 && <span className="kds-item-mods">{i.mods.map((m, j) => <b key={j} className={'is-' + (m.how || 'add')}>{m.how === 'no' ? tr('No {name}', { name: m.name }) : m.how === 'extra' ? tr('Extra {name}', { name: m.name }) : m.how === 'side' ? tr('{name} on the side', { name: m.name }) : '+ ' + m.name}</b>)}</span>}
                              {i.note && <small className="kds-item-note">✎ {i.note}</small>}</span>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                  <footer className="kds-ticket-foot">
                    <button type="button" className="kds-btn is-done" disabled={busy.has(t.id)} onClick={() => hubDone(t, true)}>{tr('Done')} ✓</button>
                  </footer>
                </article>
              ))}
            </div>
          )}
          {hubDoneList.length > 0 && (
            <p className="kds-outage-done">
              <span>{tr('Done:')}</span>
              {hubDoneList.map((t) => (
                <button key={t.id} type="button" className="kds-outage-back" disabled={busy.has(t.id)} onClick={() => hubDone(t, false)} title={tr('Back to cooking')}>
                  #{String(t.number || '').replace(/^OFF-/, '')} · {whereOf(t)} <i aria-hidden="true">↺</i>
                </button>
              ))}
            </p>
          )}
        </section>
      )}
      {problem && <div className="kds-banner is-bad" role="alert">{problem}</div>}
      {board && stations.length === 0 && (
        <div className="kds-banner">{tr('No kitchen stations are set up yet, so the till sends nothing here. A manager sets them up in the app: Restaurants → Kitchen.')}</div>
      )}

      {allDay.length > 0 && (
        <div className="kds-allday" aria-label={tr('Still to cook')}>
          <span className="kds-allday-h">{tr('Still to cook')}</span>
          {allDay.slice(0, 12).map(([name, q]) => <span key={name} className="kds-allday-chip"><b>{qtyText(q)}</b>{name}</span>)}
        </div>
      )}

      <div className="kds-body">
        <main className={'kds-board' + (expoOn ? ' is-expo' : '')} aria-label={expoOn ? tr('Orders to hand over') : tr('Tickets cooking')}>
          {!board ? <p className="kds-empty">{offline ? tr('No internet, and nothing kept on this screen yet.') : tr('Loading…')}</p> : expoOn ? <ExpoBoard board={board} now={now} timing={timing} busy={busy} whereOf={whereOf} onServe={serve} /> : !board.cooking.length ? (
            <div className="kds-empty">
              <span className="kds-empty-art" aria-hidden="true">🍳</span>
              <strong>{tr('Nothing to cook right now')}</strong>
              <p>{tr('New orders from the till show here with a ding.')}</p>
            </div>
          ) : board.cooking.map((t, idx) => {
            const cancelled = t.status === 'cancelled';
            const mineLeft = t.items.filter((i) => i.status === 'cooking').length;
            const tone = cancelled ? 'cancelled' : toneOf(t);
            return (
              <article key={t.id} className={'kds-ticket is-' + tone + (fresh.has(t.id) ? ' is-fresh' : '') + (t.practice ? ' is-practice' : '')} style={{ '--d': Math.min(idx, 12) }}>
                {t.practice && <p className="kds-practice">{tr('PRACTICE: not a real order')}</p>}
                <header className="kds-ticket-head">
                  <span className="kds-no">#{t.number}</span>
                  <span className="kds-where"><strong>{whereOf(t)}</strong><small>{[t.waiterName, t.guests ? (t.guests === 1 ? tr('1 guest') : tr('{n} guests', { n: t.guests })) : null,
                    t.firedAt && t.course ? tr('called {time}', { time: timeOf(t.firedAt) }) : tr('sent {time}', { time: timeOf(t.createdAt) })].filter(Boolean).join(' · ')}</small></span>
                  <span className="kds-timer">{cancelled ? tr('Cancelled') : mmss(now - new Date(t.firedAt || t.createdAt).getTime())}</span>
                </header>
                {t.course > 0 && (board.courses || []).length > 0 && <p className={'kds-course is-c' + t.course}>{board.courses[t.course - 1] ? tr(board.courses[t.course - 1]) : tr('Course {n}', { n: t.course })}</p>}
                <AllergyStrip allergy={(t.allergens || []).length || t.allergy ? { list: t.allergens, note: t.allergy } : null} className="kds-allergy" />
                {t.fulfillment && (
                  <p className={'kds-ful is-' + t.fulfillment}>
                    <span className={'tl-ful is-' + t.fulfillment}><FulfillmentIcon kind={t.fulfillment} />{fulfillmentName(t.fulfillment)}</span>
                    {t.fulfillment === 'delivery' && <span className="kds-deliver">{t.deliveryAddress}{t.customerPhone ? ' · ' + t.customerPhone : ''}</span>}
                  </p>
                )}
                {cancelled && <p className="kds-cancel">{tr('Taken off the order. Stop cooking it.')}</p>}
                {t.note && <p className="kds-note"><span aria-hidden="true">✎</span>{t.note}</p>}
                <ul className="kds-items">
                  {t.items.map((i) => {
                    const bad = clashes(i.allergens, { list: t.allergens });
                    return (
                    <li key={i.id}>
                      <button type="button" className={'kds-item is-' + i.status + (bad.length ? ' is-clash' : '')} disabled={i.status === 'cancelled' || busy.has(i.id)} onClick={() => toggleItem(i)}
                        aria-pressed={i.status === 'done'} title={i.status === 'done' ? tr('Done. Tap to put it back') : i.status === 'cancelled' ? tr('Taken off the order') : tr('Tap when it is done')}>
                        <b>{qtyText(i.qty)}×</b>
                        <span className="kds-item-name">{i.seat ? <em className="kds-seat">{tr('Seat {n}', { n: i.seat })}</em> : null}{i.name}{station === 'all' && i.stationName && <em>{i.stationName}</em>}
                          {bad.length > 0 && <small className="kds-item-clash">⚠ {tr('Has {allergens}', { allergens: bad.map((k) => allergenWords(k, tr)).join(', ') })}</small>}
                          {(i.mods || []).length > 0 && <span className="kds-item-mods">{i.mods.map((m, k) => <b key={k} className={'is-' + (m.how || 'add')}>{m.how === 'no' ? tr('No {name}', { name: m.name }) : m.how === 'extra' ? tr('Extra {name}', { name: m.name }) : m.how === 'side' ? tr('{name} on the side', { name: m.name }) : '+ ' + m.name}</b>)}</span>}
                          {i.note && <small className="kds-item-note">✎ {i.note}</small>}</span>
                        <i className="kds-check" aria-hidden="true">{i.status === 'done' ? '✓' : i.status === 'cancelled' ? '✕' : ''}</i>
                      </button>
                    </li>
                    );
                  })}
                </ul>
                {t.elsewhere.length > 0 && (
                  <p className="kds-elsewhere">{tr('Also on this order:')} {t.elsewhere.map((e) => qtyText(e.qty) + '× ' + e.name + (e.stationName ? ' (' + e.stationName + ')' : '')).join(', ')}</p>
                )}
                <footer className="kds-ticket-foot">
                  {cancelled
                    ? <button type="button" className="kds-btn is-clear" disabled={busy.has(t.id)} onClick={() => serve(t)}>{tr('OK, clear it')}</button>
                    : <button type="button" className="kds-btn is-done" disabled={busy.has(t.id) || !mineLeft} onClick={() => finish(t)}>{printReady ? tr('Done · print ticket') : tr('Done')} ✓</button>}
                </footer>
              </article>
            );
          })}
        </main>

        <aside className="kds-side" aria-label={tr('Ready to serve')}>
          {board && (board.held || []).length > 0 && (
            <div className="kds-held">
              <h2 className="kds-side-h">⏸ {tr('Coming up')} <span>{board.held.length}</span></h2>
              <p className="kds-side-empty">{tr('The next courses: they come on the board when the waiter calls them.')}</p>
              {board.held.map((t) => (
                <div key={t.id} className="kds-held-row">
                  <span className="kds-no is-small">#{t.number}</span>
                  <span><strong>{t.practice && <em className="kds-practice-tag">{tr('Practice')}</em>}{whereOf(t)}</strong><small>{board.courses[t.course - 1] ? tr(board.courses[t.course - 1]) : tr('Course {n}', { n: t.course })} · {t.items.map((i) => qtyText(i.qty) + '× ' + i.name).join(', ')}</small></span>
                  {(t.allergens || []).length > 0 && <b className="kds-held-alert" title={t.allergy || ''}>⚠</b>}
                </div>
              ))}
            </div>
          )}
          <h2 className="kds-side-h">{tr('Ready to serve')} <span>{board ? board.ready.length : 0}</span></h2>
          {board && !board.ready.length && <p className="kds-side-empty">{tr('Finished tickets wait here until they are taken out.')}</p>}
          {board && board.ready.map((t) => {
            const waitingFor = t.status === 'cooking';
            return (
              <div key={t.id} className={'kds-ready' + (waitingFor ? ' is-waiting' : '')}>
                <div className="kds-ready-top">
                  <span className="kds-no is-small">#{t.number}</span>
                  <strong>{whereOf(t)}</strong>
                  <small>{waitingFor ? tr('waiting for another station') : t.readyAt ? tr('ready {time} ago', { time: mmss(now - new Date(t.readyAt).getTime()) }) : ''}</small>
                </div>
                {t.fulfillment && t.fulfillment !== 'dine_in' && <p className="kds-ready-ful"><span className={'tl-ful is-' + t.fulfillment}><FulfillmentIcon kind={t.fulfillment} />{fulfillmentName(t.fulfillment)}</span>{t.fulfillment === 'delivery' && <small>{t.deliveryAddress}</small>}</p>}
                <p className="kds-ready-items">{t.items.filter((i) => i.status === 'done').map((i) => qtyText(i.qty) + '× ' + i.name).join(', ')}</p>
                <div className="kds-ready-acts">
                  {!waitingFor && <button type="button" className="kds-btn is-serve" disabled={busy.has(t.id)} onClick={() => serve(t)}>{tr('Mark served')}</button>}
                  {printReady && !waitingFor && (
                    <button type="button" className="kds-btn is-ghost" disabled={printing === t.id} onClick={() => printTicket(t)}>
                      🖨 {printing === t.id ? tr('Printing…') : t.printedAt ? tr('Print again') : tr('Print ticket')}
                    </button>
                  )}
                  {t.items.some((i) => i.status === 'done') && (
                    <button type="button" className="kds-btn is-ghost" disabled={busy.has(t.id)} onClick={() => act(t.id, 'POST', '/pos/kds/items/' + t.items.find((i) => i.status === 'done').id, { done: false })}>{tr('Back to cooking')}</button>
                  )}
                </div>
              </div>
            );
          })}
          {board && board.recent.length > 0 && (
            <div className="kds-recent">
              <button type="button" className="kds-recent-h" onClick={() => setShowRecent(!showRecent)} aria-expanded={showRecent}>
                {tr('Served lately')} <span>{board.recent.length}</span> <i aria-hidden="true">{showRecent ? '▴' : '▾'}</i>
              </button>
              {showRecent && board.recent.map((t) => (
                <div key={t.id} className="kds-recent-row">
                  <span className="kds-no is-small">#{t.number}</span>
                  <span>{t.practice && <em className="kds-practice-tag">{tr('Practice')}</em>}{whereOf(t)}<small>{t.servedAt ? timeOf(t.servedAt) : ''}</small></span>
                  <button type="button" className="kds-btn is-ghost" disabled={busy.has(t.id)} onClick={() => recall(t)}>{tr('Bring it back')}</button>
                </div>
              ))}
            </div>
          )}
        </aside>
      </div>

      {printerOpen && <PrinterPanel printer={printer} onPrinter={setPrinter} companyName={session.companyName} onClose={() => setPrinterOpen(false)} />}
      {/* The runner's ticket, for the print dialog when no printer is connected. */}
      {paper && (
        <div className="kds-print" aria-hidden="true">
          <p className="kds-print-co">{session.companyName}</p>
          <p className="kds-print-no">#{paper.number} · {tr('READY')}</p>
          <p className="kds-print-where">{paper.fulfillment === 'togo' ? tr('To go') : paper.fulfillment === 'pickup' ? tr('Counter') : paper.fulfillment === 'delivery' ? tr('Delivery') : (paper.tableName || paper.label || tr('Counter'))}</p>
          {paper.fulfillment === 'dine_in' && <p>{fulfillmentName(paper.fulfillment)}</p>}
          {(paper.guestName || paper.label) && <p><b>{tr('For:')}</b> {paper.guestName || paper.label}</p>}
          {paper.fulfillment === 'delivery' && <p><b>{tr('To:')}</b> {paper.deliveryAddress}<br />{paper.customerPhone}</p>}
          {paper.waiterName && <p>{tr('Waiter: {name}', { name: paper.waiterName })}</p>}
          <ul>{paper.items.map((i) => <li key={i.id}><b>{qtyText(i.qty)} ×</b> {i.name}{(i.mods || []).length > 0 && <em> [{modsWords(i.mods, tr)}]</em>}{i.note && <em> — {i.note}</em>}</li>)}</ul>
          {paper.note && <p>✎ {paper.note}</p>}
          <p className="kds-print-time">{tr('Sent {time}', { time: timeOf(paper.createdAt) })}{paper.sentBy ? ' · ' + paper.sentBy : ''} · {tr('Ready {time}', { time: timeOf(new Date().toISOString()) })}</p>
        </div>
      )}
    </div>
  );
}
