import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { STORAGE_KEY, catalogueReady, getInitialLocale, isKnownLocale, loadCatalogue, localeMeta, registerLocaleSetter, setCurrentLocale, translate } from '../lib/i18n.jsx';
import { I18nContext } from '../lib/i18nContext.js';

// The React half of the translation layer — kept apart from lib/i18n.jsx so
// that module exports only plain functions and this one only a component.

export function I18nProvider({ children }) {
  const [locale, setLocaleState] = useState(getInitialLocale);
  // The chosen language's catalogue, downloaded on first use (lib/i18n.jsx).
  // Opening in French or Chinese waits that moment, so the first paint is
  // already in it; if it cannot be fetched (offline), English is shown.
  const [ready, setReady] = useState(() => catalogueReady(locale));
  useEffect(() => {
    if (ready) return undefined;
    let live = true;
    loadCatalogue(locale).catch(() => {}).finally(() => { if (live) setReady(true); });
    return () => { live = false; };
  }, [locale, ready]);

  // Set during render, not in an effect: children render with the new
  // language on the very same pass, so there is never a frame showing the
  // old one. Assigning module state during render is normally a smell —
  // here it is the point, and it is idempotent.
  setCurrentLocale(locale);

  // Purely local: state plus the localStorage cache that makes the next
  // first paint land in the right language. Saving the choice to the
  // signed-in user's row is LanguagePicker's job, since this provider also
  // wraps screens where nobody is signed in (login, /kiosk, /pos).
  const setLocale = useCallback((next) => {
    if (!isKnownLocale(next)) return;
    try { localStorage.setItem(STORAGE_KEY, next); } catch { /* storage blocked — won't persist on this device */ }
    // The screen stays in the old language until the new one has arrived.
    loadCatalogue(next).catch(() => {}).finally(() => setLocaleState(next));
  }, []);

  // Lets AuthProvider, which sits above this one, apply the language saved
  // on the signed-in user's row — see lib/i18n.jsx's adoptLocale. Declared
  // after setLocale, not beside setCurrentLocale above, because a const is
  // not readable before its own declaration.
  registerLocaleSetter(setLocale);

  useEffect(() => { document.documentElement.lang = locale; }, [locale]);

  const value = useMemo(() => ({
    locale,
    setLocale,
    intlLocale: localeMeta(locale).intl,
    t: (key, vars) => translate(locale, key, vars)
  }), [locale, setLocale]);

  // key={locale} remounts everything below on a language change — see the
  // currentLocale comment above for why that is the mechanism rather than a
  // shortcoming.
  // A moment, the first time only (an empty block, so the page's safety net, public/boot-watch.js, sees it started).
  if (!ready) return <div className="i18n-wait" />;
  return (
    <I18nContext.Provider value={value}>
      <Fragment key={locale}>{children}</Fragment>
    </I18nContext.Provider>
  );
}

