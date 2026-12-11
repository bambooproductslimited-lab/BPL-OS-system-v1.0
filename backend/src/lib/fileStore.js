// Where uploaded files live: Cloudflare R2 when it is configured
// (lib/storage.js — Render's own disk is wiped on every deploy), otherwise
// the stored_files table (migration 0080), so chat attachments and profile
// photos work on a deployment that has not set R2 up. A key starting 'db:'
// is a stored_files row; anything else is an R2 object key.
var { pool } = require('../db/pool');
var storage = require('./storage');

// Kept in the database only when there is no R2: a database is not a good
// place for big files, so the cap is lower there.
var MAX_DB_BYTES = 15 * 1024 * 1024;

async function put(originalName, buffer, contentType, db) {
  if (storage.configured) {
    try {
      return await storage.uploadFile(originalName, buffer, contentType);
    } catch (e) {
      // The storage SDK's own errors mean nothing to the person uploading;
      // the detail goes to the server log.
      console.error('[file storage] R2 upload failed:', e);
      var { fail: failR2 } = require('../utils/errors');
      failR2('unavailable', 'The file couldn\'t be saved — file storage (Cloudflare R2) refused it. Try again; if it keeps happening, an administrator should check the R2 settings on the server.');
    }
  }
  if (buffer.length > MAX_DB_BYTES) {
    var { fail } = require('../utils/errors');
    fail('invalid', 'That file is too big (over 15 MB). Ask an administrator to connect file storage (Cloudflare R2) for bigger files.');
  }
  var res = await (db || pool).query(
    'INSERT INTO stored_files (content_type, size, data) VALUES ($1, $2, $3) RETURNING id',
    [contentType || 'application/octet-stream', buffer.length, buffer]
  );
  return 'db:' + res.rows[0].id;
}

// { contentType, size?, buffer } or { contentType, stream }.
async function get(key) {
  if (String(key).startsWith('db:')) {
    var r = (await pool.query('SELECT content_type, size, data FROM stored_files WHERE id = $1', [key.slice(3)])).rows[0];
    if (!r) return null;
    return { contentType: r.content_type, size: r.size, buffer: r.data };
  }
  try {
    return await storage.getObjectStream(key);
  } catch (e) {
    // Not there: like a missing row. Refused (the key, the settings, the
    // bucket): said plainly in the log, at most once a minute, instead of
    // a stack for every picture on the page (services/storageHealth).
    var code = storage.codeOf(e);
    if (code === 'NoSuchKey') return null;
    if (Date.now() - lastRefusal > 60000) {
      lastRefusal = Date.now();
      console.error('[file storage] Cloudflare R2 refused to give a file (' + code + '). Photos and files cannot be shown until this is fixed: open /api/health/storage for what to do.');
    }
    var { fail } = require('../utils/errors');
    fail('unavailable', 'This file cannot be shown right now: file storage (Cloudflare R2) refused it (' + code + ').');
  }
}
var lastRefusal = 0;

// Only what a stored file is (its type and size), without keeping it open:
// a download from R2 left unread holds one of its connections until the
// server restarts.
async function info(key) {
  var f = await get(key);
  if (!f) return null;
  if (f.stream) closeStream(f.stream);
  return { contentType: f.contentType, size: f.size };
}
function closeStream(stream) { try { if (stream && typeof stream.destroy === 'function') stream.destroy(); } catch { /* already closed */ } }
// A stored file's stream sent as the response, closed whatever happens: the
// browser going away mid-download (a page closed, a picture scrolled past)
// ends the R2 download too, instead of leaving it open.
function pipeOut(stream, res) {
  require('stream').pipeline(stream, res, function () { closeStream(stream); });
}

async function del(key, db) {
  if (!key) return;
  try {
    if (String(key).startsWith('db:')) await (db || pool).query('DELETE FROM stored_files WHERE id = $1', [key.slice(3)]);
    else if (storage.configured) await storage.deleteFile(key);
  } catch { /* a file that cannot be removed must not break what removed its record */ }
}

// Sends a stored file as the response (the caller has checked access).
async function send(res, key, fileName, inline) {
  var f = await get(key);
  if (!f) { res.status(404).json({ error: { code: 'notfound', message: 'File not found.' } }); return; }
  res.setHeader('Content-Type', f.contentType || 'application/octet-stream');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, max-age=86400');
  if (fileName) {
    res.setHeader('Content-Disposition', (inline ? 'inline' : 'attachment') + '; filename="' + String(fileName).replace(/["\r\n]/g, '') + '"');
  }
  if (f.buffer) { res.end(f.buffer); return; }
  pipeOut(f.stream, res);
}

module.exports = { put: put, get: get, info: info, del: del, send: send, pipeOut: pipeOut, closeStream: closeStream, MAX_DB_BYTES: MAX_DB_BYTES };
