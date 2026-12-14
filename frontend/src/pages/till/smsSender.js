import { tr } from '../../lib/i18n.jsx';

// The restaurant's name for texts (an mNotify sender ID): at most 11
// letters, numbers and spaces. A first suggestion from the restaurant's
// name: whole words while they fit, else the name squeezed.
export function senderSuggestion(name) {
  const clean = String(name || '').replace(/[^A-Za-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (clean.length <= 11) return clean;
  let out = '';
  for (const w of clean.split(' ')) {
    const next = out ? out + ' ' + w : w;
    if (next.length > 11) break;
    out = next;
  }
  if (out.length >= 5) return out;
  return clean.replace(/ /g, '').slice(0, 11);
}

// mNotify's word on it, as the screen says it.
export function senderStateText(state) {
  switch (state) {
    case 'approved': return tr('Approved: texts go from this name');
    case 'pending': return tr('Waiting for mNotify to approve it');
    case 'rejected': return tr('mNotify turned it down');
    case 'refused': return tr('mNotify refused it: texts are not going');
    case 'not_registered': return tr('Not yet asked for on mNotify');
    case 'unchecked': return tr('Not checked with mNotify yet');
    default: return tr('mNotify did not say');
  }
}
