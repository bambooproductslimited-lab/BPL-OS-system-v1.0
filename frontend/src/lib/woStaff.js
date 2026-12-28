// Who may be put on whose work orders (backend services/woStaff.js): BPL's
// staff work across every entity; everyone else only on their own entity's
// (e.woEntity, from /employees). Those already on a WO stay listed (keep).
export const canBeOn = (board, e) => !e.woEntity || e.woEntity === 'bpl' || e.woEntity === board;
export function staffFor(employees, board, keep = []) {
  const kept = new Set((keep || []).filter(Boolean));
  return (employees || []).filter((e) => canBeOn(board, e) || kept.has(e.id));
}
