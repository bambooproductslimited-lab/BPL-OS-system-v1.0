// The entities a work order is for: one work order system (the tasks
// table), one board per entity, each with its own numbers (migration 0259).
// Every WO is on exactly one board; a new one must say which.
//
//   board      what the screens call it   numbers    form and steps
//   bpl        BPL (the factory)          WO-0001    the workshop's
//   property   Property Management        PWO-1001   property jobs' own
//   marketing  Marketing                  MWO-0001   Marketing's own
//   garden     Bamboo Garden              BGWO-0001  the workshop's
//   starbar    Star Bar                   SBWO-0001  the workshop's
//
// `type` is the key in the Work orders page's address (?type=factory …),
// kept as it was for the boards that already had one. In the order of the
// Work orders page's switch.
var ENTITIES = [
  { board: 'bpl', type: 'factory', name: 'BPL', prefix: 'WO-', seq: 'tasks_wo_no_seq', company: 'BPL',
    says: ['bpl', 'factory', 'workshop', 'bamboo products', 'bamboo products limited', 'bpl wo'] },
  { board: 'property', type: 'property', name: 'Property Management', prefix: 'PWO-', seq: 'tasks_pwo_no_seq', company: null,
    says: ['property', 'property management', 'property mgmt', 'property mgmt.', 'maintenance', 'maintenance & it', 'pm', 'pwo'] },
  { board: 'marketing', type: 'marketing', name: 'Marketing', prefix: 'MWO-', seq: 'tasks_mk_wo_no_seq', company: 'BPL',
    says: ['marketing', 'marketing wo', 'mwo'] },
  { board: 'garden', type: 'garden', name: 'Bamboo Garden', prefix: 'BGWO-', seq: 'tasks_bg_wo_no_seq', company: 'BGN',
    says: ['bamboo garden', 'garden', 'bgn', 'bgwo'] },
  { board: 'starbar', type: 'starbar', name: 'Star Bar', prefix: 'SBWO-', seq: 'tasks_sb_wo_no_seq', company: 'SBR',
    says: ['star bar', 'starbar', 'star bar restaurant', 'sbr', 'sbwo'] }
];
var BY_BOARD = {};
ENTITIES.forEach(function (e) { BY_BOARD[e.board] = e; });
var BOARDS = ENTITIES.map(function (e) { return e.board; });

function of(board) { return BY_BOARD[board] || null; }
// What a person typed or a tool was sent ("Star Bar", "SBR", "starbar"), as a board; null when it names none.
function find(said) {
  var s = String(said || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!s) return null;
  for (var i = 0; i < ENTITIES.length; i++) {
    var e = ENTITIES[i];
    if (e.board === s || e.type === s || e.name.toLowerCase() === s || e.says.indexOf(s) >= 0) return e.board;
  }
  return null;
}
function names() { return ENTITIES.map(function (e) { return e.name; }).join(', '); }
// The board a WO number belongs to, by its prefix (BGWO-0003 → garden).
function boardOfNumber(ref) {
  var m = /^([A-Z]+)-0*(\d+)$/.exec(String(ref || '').trim().toUpperCase());
  if (!m) return null;
  var e = ENTITIES.filter(function (x) { return x.prefix === m[1] + '-'; })[0];
  return e ? { board: e.board, n: Number(m[2]), ref: e.prefix + m[2].padStart(4, '0') } : null;
}

module.exports = { ENTITIES: ENTITIES, BOARDS: BOARDS, of: of, find: find, names: names, boardOfNumber: boardOfNumber };
