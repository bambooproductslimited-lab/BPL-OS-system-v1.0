import { useState } from 'react';

// Whether a page's "More" sections are open, remembered per page on this
// device (the key is the page's own), so it stays how the person left it.
export function useMoreShown(key) {
  const [shown, setShown] = useState(() => { try { return localStorage.getItem(key) === '1'; } catch { return false; } });
  function toggle() {
    setShown((v) => { try { localStorage.setItem(key, v ? '0' : '1'); } catch { /* this visit only */ } return !v; });
  }
  return [shown, toggle];
}
