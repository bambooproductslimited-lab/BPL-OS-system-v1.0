// A file read from R2 is always closed: sent to a browser that goes away
// mid-download, or opened only to see what it is. Left open, each one held
// one of R2's connections until a restart, and once all were held no photo
// could be saved or shown (December 2026). No database or R2 needed.
var test = require('node:test');
var assert = require('node:assert/strict');
var { PassThrough, Writable } = require('stream');
var storage = require('../src/lib/storage');
var fileStore = require('../src/lib/fileStore');

function fakeR2(stream) {
  storage.setForTests({ configured: true, client: { send: async function () { return { Body: stream, ContentType: 'image/jpeg' }; } } });
}
test.after(function () { storage.setForTests(null); });

test('opening a file only to see its type closes it', async function () {
  var body = new PassThrough();
  fakeR2(body);
  var f = await fileStore.info('photos/x.jpg');
  assert.equal(f.contentType, 'image/jpeg');
  assert.equal(body.destroyed, true);
});

test('a download the browser walks away from is closed', async function () {
  var body = new PassThrough();
  var res = new Writable({ write: function (c, e, cb) { cb(); } });
  res.setHeader = function () {};
  fakeR2(body);
  await fileStore.send(res, 'photos/x.jpg', 'x.jpg', true);
  body.write('part of a photo');
  res.destroy();               // the page was closed mid-download
  await new Promise(function (r) { setImmediate(r); });
  assert.equal(body.destroyed, true);
});

test('a download that finishes is closed too', async function () {
  var body = new PassThrough();
  var got = [];
  var res = new Writable({ write: function (c, e, cb) { got.push(c); cb(); } });
  res.setHeader = function () {};
  fakeR2(body);
  await fileStore.send(res, 'photos/x.jpg', 'x.jpg', true);
  body.end('a whole photo');
  await new Promise(function (r) { res.on('finish', r); });
  assert.equal(Buffer.concat(got).toString(), 'a whole photo');
});
