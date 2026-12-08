import { docTr } from './i18n.jsx';

// The customer's full details for the Customer box on an estimate,
// quotation or invoice (the preview and the page behind a share link), in
// the document language: name, who to address it to, the (billing)
// address, phone, email and tax number, whichever are on file. The PDF
// uses the same lines (backend documentPdf.service.js customerLines).
export function customerLines(c, name, email) {
  const x = c || {};
  const lines = [x.name || name || '—'];
  if (x.contactPerson && x.contactPerson !== (x.name || name)) lines.push(docTr('Attention: {name}', { name: x.contactPerson }));
  const address = x.billingAddress || x.address || x.location;
  if (address) lines.push(address);
  if (x.phone) lines.push(x.phone);
  if (x.email || email) lines.push(x.email || email);
  if (x.taxId) lines.push(docTr('TIN: {tin}', { tin: x.taxId }));
  return lines;
}
