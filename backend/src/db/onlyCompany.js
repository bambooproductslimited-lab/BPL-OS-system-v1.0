// One company only: this codebase set up for a single restaurant on its own
// backend and database (STANDALONE_RESTAURANT.md), e.g. Royal Sports Bar.
// bootstrap.js runs it on every deploy; it does something only when
// ONLY_COMPANY_CODE and ONLY_COMPANY_NAME are set, and only on a database
// not yet in use.
//
// The migrations put two companies into every new database: Bamboo
// Products Limited (BPL, 0032) and Poki (PKI, 0056). With this, the new
// database holds the one company instead:
//  - BPL's row becomes it (its code and name), so the Administration
//    department and the CRM settings that the migrations and bootstrap
//    hang on it are its own;
//  - Poki is removed (screens outside Poki's own treat no Poki as "not
//    Poki's", poki.service.js pokiCompanyIdOrNone);
//  - Bamboo Products' social channels (marketing) are removed;
//  - the settings carry its name: company name, short name (the code), the
//    one site (instead of Tema Plant and Accra Office), and the terms on
//    documents.
//
// "Not yet in use": no company but BPL and PKI, at most one employee (the
// administrator bootstrap creates), and no customers, quotations,
// invoices, menu items or till sales. Anything else and nothing changes:
// it says why in the deploy's log. Once the company is there, it is done.

var KNOWN = ['BPL', 'PKI'];

function clean(opts) {
  return {
    code: String((opts && opts.code) || '').trim().toUpperCase(),
    name: String((opts && opts.name) || '').replace(/\s+/g, ' ').trim()
  };
}

// → { done: true, id } when it set the database up for the one company,
//   else { skipped: '<why>' }.
async function ensureOnlyCompany(client, opts) {
  var o = clean(opts);
  var log = (opts && opts.log) || function () {};
  if (!o.code && !o.name) return { skipped: 'not asked' };
  if (!o.code || !o.name) {
    log('One company only: ONLY_COMPANY_CODE and ONLY_COMPANY_NAME go together; nothing changed.');
    return { skipped: 'half set' };
  }
  if (!/^[A-Z0-9]{2,12}$/.test(o.code)) {
    log('One company only: ONLY_COMPANY_CODE must be 2 to 12 letters or digits; nothing changed.');
    return { skipped: 'bad code' };
  }
  if (o.name.length > 120) {
    log('One company only: ONLY_COMPANY_NAME is longer than 120 characters; nothing changed.');
    return { skipped: 'bad name' };
  }

  var companies = (await client.query('SELECT id, code, name FROM companies ORDER BY created_at')).rows;
  var mine = companies.filter(function (c) { return c.code === o.code; })[0];
  if (mine) return { skipped: 'already set up', id: mine.id };
  var others = companies.filter(function (c) { return KNOWN.indexOf(c.code) < 0; });
  if (others.length) {
    log('One company only: this database already has ' + others.map(function (c) { return c.code; }).join(', ') + '; nothing changed.');
    return { skipped: 'other companies' };
  }
  var used = (await client.query(
    'SELECT (SELECT count(*) FROM employees)::int AS employees, ' +
    '(SELECT count(*) FROM customers)::int + (SELECT count(*) FROM quotations)::int + (SELECT count(*) FROM invoices)::int + ' +
    '(SELECT count(*) FROM restaurant_menu_items)::int + (SELECT count(*) FROM restaurant_orders)::int AS records')).rows[0];
  if (used.employees > 1 || used.records > 0) {
    log('One company only: this database is already in use (' + used.employees + ' employees, ' + used.records + ' records); nothing changed.');
    return { skipped: 'in use' };
  }

  var bpl = companies.filter(function (c) { return c.code === 'BPL'; })[0];
  var pki = companies.filter(function (c) { return c.code === 'PKI'; })[0];
  var id;
  if (bpl) {
    id = bpl.id;
    await client.query('UPDATE companies SET code = $1, name = $2, status = $3, updated_at = now() WHERE id = $4', [o.code, o.name, 'active', id]);
  } else {
    id = (await client.query("INSERT INTO companies (code, name, status) VALUES ($1, $2, 'active') RETURNING id", [o.code, o.name])).rows[0].id;
  }
  await client.query('DELETE FROM marketing_channels WHERE company_id = $1', [id]);
  await client.query('DELETE FROM marketing_campaigns WHERE company_id = $1', [id]);
  if (pki) {
    // Nothing should hang on Poki in a new database; if something does, Poki stays.
    await client.query('SAVEPOINT only_company_poki');
    try {
      await client.query('DELETE FROM companies WHERE id = $1', [pki.id]);
      await client.query('RELEASE SAVEPOINT only_company_poki');
    } catch (e) {
      await client.query('ROLLBACK TO SAVEPOINT only_company_poki');
      log('One company only: Poki could not be removed (' + e.message + '); it stays.');
    }
  }
  var s = (await client.query('SELECT commercial FROM settings WHERE id = 1')).rows[0];
  if (s) {
    var commercial = s.commercial || {};
    if (commercial.templates && typeof commercial.templates.termsAndConditions === 'string') {
      commercial.templates.termsAndConditions = commercial.templates.termsAndConditions.replace(/Bamboo Products Limited/g, o.name);
    }
    await client.query('UPDATE settings SET company_name = $1, short_name = $2, plants = $3, commercial = $4 WHERE id = 1',
      [o.name, o.code, [o.name], JSON.stringify(commercial)]);
  }
  log('One company only: this database is set up for ' + o.code + ' — ' + o.name + '.');
  return { done: true, id: id };
}

module.exports = { ensureOnlyCompany: ensureOnlyCompany };
