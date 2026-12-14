// The ways of paying a document shows (backend utils/documents.js
// payMethodsOf, commercialSettings bankDetailsFor): { bank, momo }. A
// document without its own choice: an invoice shows both, a quotation or
// an estimate none — as before these switches.
export const ALL_PAY = { bank: true, momo: true };
export const NO_PAY = { bank: false, momo: false };

const BANK_ONLY = ['accountName', 'accountType', 'accountNumber', 'bankName', 'branch', 'bankAddress', 'swift', 'sortCode'];
const MOMO_ONLY = ['momoProvider', 'momoName', 'momoNumber', 'momoBranch'];

export function payMethodsOf(doc, kind) {
  if (doc && doc.payMethods) return { bank: doc.payMethods.bank !== false, momo: doc.payMethods.momo !== false };
  return kind === 'invoice' ? ALL_PAY : NO_PAY;
}

// The bank box's details with what the document turns off left out.
export function payShown(details, methods) {
  if (!details) return null;
  const out = { ...details };
  if (methods && methods.bank === false) BANK_ONLY.forEach((k) => { delete out[k]; });
  if (methods && methods.momo === false) MOMO_ONLY.forEach((k) => { delete out[k]; });
  return out.accountNumber || out.momoNumber ? out : null;
}
