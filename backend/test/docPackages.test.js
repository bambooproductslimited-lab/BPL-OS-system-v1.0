// A package on a document (lines sharing a package name, shown as one row
// with a combined amount) still shows its quantities: a package of one line
// takes that line's quantity and price; a package of several says how many
// of each in its "Includes:" note. No database needed.
var test = require('node:test');
var assert = require('node:assert/strict');
var { displayItems } = require('../src/services/documentPdf.service');

test('a package of one line shows its quantity and price', function () {
  var rows = displayItems([{ description: 'Zq bamboo poles 1m', qty: 5000, unitPrice: 1.21, packageLabel: '40 FT Container' }], 'USD');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].description, '40 FT Container');
  assert.equal(rows[0].qty, '5000');
  assert.equal(rows[0].unitPrice, 'USD 1.21');
  assert.equal(rows[0].lineTotal, 'USD 6,050.00');
  assert.equal(rows[0].notes, 'Includes: Zq bamboo poles 1m');
});

test('a package of several lines says how many of each', function () {
  var rows = displayItems([
    { description: 'Zq poles 1m', qty: 3000, unitPrice: 1, packageLabel: 'Container' },
    { description: 'Zq loose line', qty: 2, unitPrice: 10 },
    { description: 'Zq poles 2m', qty: 1500, unitPrice: 2, packageLabel: 'Container' }
  ], 'GHS');
  assert.equal(rows.length, 2);
  assert.equal(rows[0].qty, '');
  assert.equal(rows[0].unitPrice, '');
  assert.equal(rows[0].lineTotal, 'GHS 6,000.00');
  assert.equal(rows[0].notes, 'Includes: 3000 × Zq poles 1m, 1500 × Zq poles 2m');
  assert.equal(rows[1].qty, '2');
});

test('the Customer box has the customer’s full details', function () {
  var { customerLines } = require('../src/services/documentPdf.service');
  assert.deepEqual(customerLines({ name: 'Zq Machine', contactPerson: 'Zq Kofi', address: 'Zq Street 1', billingAddress: '', phone: '0240000999', email: 'zq@example.com', taxId: 'C000Z' }),
    ['Zq Machine', 'Attention: Zq Kofi', 'Zq Street 1', '0240000999', 'zq@example.com', 'TIN: C000Z']);
  assert.deepEqual(customerLines({ name: 'Zq Only' }), ['Zq Only']);
});
