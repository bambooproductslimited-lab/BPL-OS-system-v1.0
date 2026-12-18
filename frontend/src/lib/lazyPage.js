import { lazy } from 'react';

// A screen downloaded the first time it is opened, rather than with the
// app: a phone opening the OS fetches the shell and the one page it shows,
// not every page there is (App.jsx).
//
// After an upload the page in an open tab can ask for a file name the new
// build no longer uses. Old files stay on the server, so that is rare; when
// a download fails anyway (a dropped connection, say), the page is loaded
// afresh once, which picks up the current files. A second failure in the
// same minute is shown as an error, not looped on.
const KEY = 'bamboo-lazy-reload';

export function lazyPage(load) {
  return lazy(() => load().catch((e) => {
    let last = 0;
    try { last = Number(sessionStorage.getItem(KEY)) || 0; } catch { /* storage blocked */ }
    if (Date.now() - last > 60000) {
      try { sessionStorage.setItem(KEY, String(Date.now())); } catch { /* storage blocked */ }
      window.location.reload();
      return new Promise(() => {}); // the page is reloading
    }
    throw e;
  }));
}
