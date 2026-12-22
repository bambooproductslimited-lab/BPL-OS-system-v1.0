// The safety net for a white screen (pos-site.html, kds-site.html, pos.html):
// a plain script, kept apart from the app, that still runs when the app's
// own code does not (a file that did not arrive whole, a browser too old
// for it, a bad copy kept for offline use). If nothing has shown on the
// page 15 seconds after it opened, it says so and offers one button that
// throws away the copies this device kept for offline use (never the
// orders it is holding: those are in its storage, which is left alone) and
// loads the page fresh. The first error the page met is shown small, so a
// photo of the screen says what went wrong.
(function () {
  var firstError = '';
  window.addEventListener('error', function (e) {
    if (firstError) return;
    var where = e && e.filename ? ' (' + String(e.filename).split('/').pop() + (e.lineno ? ':' + e.lineno : '') + ')' : '';
    firstError = (e && e.message ? e.message : 'a file did not load') + where;
  }, true);
  window.addEventListener('unhandledrejection', function (e) {
    if (!firstError && e && e.reason) firstError = String(e.reason && e.reason.message || e.reason);
  });
  function zh() { return /^zh/i.test(navigator.language || ''); }
  function fresh() {
    var btn = document.getElementById('bw-btn');
    if (btn) { btn.disabled = true; btn.textContent = zh() ? '正在重新加载…' : 'Reloading…'; }
    var jobs = [];
    try { if (navigator.serviceWorker && navigator.serviceWorker.getRegistrations) jobs.push(navigator.serviceWorker.getRegistrations().then(function (rs) { return Promise.all(rs.map(function (r) { return r.unregister(); })); })); } catch (_e) { firstError = firstError || String(_e); }
    try { if (window.caches && caches.keys) jobs.push(caches.keys().then(function (ks) { return Promise.all(ks.map(function (k) { return caches.delete(k); })); })); } catch (_e) { firstError = firstError || String(_e); }
    var go = function () { location.replace(location.pathname + '?fresh=' + Date.now()); };
    Promise.all(jobs).then(go, go);
    setTimeout(go, 4000);
  }
  setTimeout(function () {
    var root = document.getElementById('root');
    if (!root || root.childElementCount > 0) return;
    var box = document.createElement('div');
    box.setAttribute('style', 'position:fixed;inset:0;display:flex;align-items:center;justify-content:center;padding:24px;background:#0b1220;color:#e5e7eb;font:16px/1.5 -apple-system,system-ui,sans-serif;text-align:center;z-index:99999');
    box.innerHTML = '<div style="max-width:460px">' +
      '<p style="font-size:22px;font-weight:700;margin:0 0 8px">' + (zh() ? '页面没有打开' : 'This screen did not open') + '</p>' +
      '<p style="margin:0 0 20px;color:#9ca3af">' + (zh() ? '点下面的按钮重新加载。保存在这台设备上的订单不会丢失。' : 'Tap below to load it fresh. Orders kept on this device are not lost.') + '</p>' +
      '<button id="bw-btn" type="button" style="font:inherit;font-weight:700;padding:14px 28px;border:0;border-radius:12px;background:#22c55e;color:#04210f">' + (zh() ? '重新加载' : 'Load it again') + '</button>' +
      '<p id="bw-err" style="margin:22px 0 0;font-size:12px;color:#6b7280;word-break:break-word"></p></div>';
    document.body.appendChild(box);
    document.getElementById('bw-err').textContent = firstError;
    document.getElementById('bw-btn').addEventListener('click', fresh);
    // The app may still turn up (a very slow line): then the notice goes.
    var t = setInterval(function () { if (root.childElementCount > 0) { clearInterval(t); if (box.parentNode) box.parentNode.removeChild(box); } }, 1000);
  }, 15000);
})();
