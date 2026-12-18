// Admin → "ADS Submissions" tab. Loaded by admin.html; talks to /api/admin/adsub/*.
(function () {
  var root;
  var S = { subs: [], cats: [], stats: {}, statuses: [], settings: { methods: [] }, filter: '', catFilter: '', q: '', view: 'subs', rejecting: null, editCat: null };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var naira = function (n) { return '₦' + Math.round(Number(n || 0)).toLocaleString('en-NG'); };
  var $ = function (id) { return document.getElementById(id); };
  var inp = 'width:100%;padding:10px 12px;border-radius:8px;border:1px solid var(--border2,#333);background:var(--bg3,#111);color:var(--t1,#fff);font:inherit;box-sizing:border-box';
  var card = 'border:1px solid var(--border2,#333);border-radius:12px;padding:14px;margin-bottom:12px;background:var(--bg2,transparent)';
  var btn = 'padding:9px 14px;border-radius:9px;border:1px solid var(--border2,#333);background:var(--bg3,#111);color:var(--t1,#fff);font-weight:600;font-size:13px;font-family:inherit;cursor:pointer';
  var btnP = 'padding:9px 14px;border-radius:9px;border:0;background:var(--gold,#f5b81c);color:#111;font-weight:700;font-size:13px;font-family:inherit;cursor:pointer';
  var COLORS = { pending: '#f5b81c', approved: '#60a5fa', published: '#34d399', rejected: '#ff8aa0' };

  function hdr(json) {
    var h = {}; if (json) h['Content-Type'] = 'application/json';
    try { if (typeof currentRole !== 'undefined' && currentRole === 'staff') h.Authorization = 'Bearer ' + staffToken; else h['x-admin-passcode'] = adminPass; } catch (e) {}
    return h;
  }
  async function call(method, url, body) {
    var opt = { method: method, headers: hdr(true) };
    if (body) opt.body = JSON.stringify(body);
    var r = await fetch(url, opt);
    var j = await r.json().catch(function () { return {}; });
    if (!r.ok) throw new Error(j.error || ('Request failed (' + r.status + ')'));
    return j;
  }
  function say(msg, bad) {
    var f = $('adsFb'); if (!f) return;
    f.style.color = bad ? '#ff9ea6' : '#7be0a4'; f.textContent = msg;
    if (msg) setTimeout(function () { if (f.textContent === msg) f.textContent = ''; }, 5000);
  }
  var fmtDate = function (d) { try { return new Date(d).toLocaleString('en-NG', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch (e) { return ''; } };
  var badge = function (st, label) { var c = COLORS[st] || '#999'; return '<span style="display:inline-block;padding:3px 10px;border-radius:99px;font-size:12px;font-weight:700;background:' + c + '26;color:' + c + '">' + esc(label || st) + '</span>'; };

  window.adsAdmLoad = async function () {
    root = $('adsAdmRoot'); if (!root) return;
    if (!S.cats.length && !S.subs.length) root.innerHTML = 'Loading…';
    try {
      var qs = [];
      if (S.filter) qs.push('status=' + encodeURIComponent(S.filter));
      if (S.catFilter) qs.push('categoryId=' + encodeURIComponent(S.catFilter));
      if (S.q) qs.push('q=' + encodeURIComponent(S.q));
      var r = await call('GET', '/api/admin/adsub/overview' + (qs.length ? '?' + qs.join('&') : ''));
      S.subs = r.submissions || []; S.cats = r.categories || []; S.stats = r.stats || {}; S.statuses = r.statuses || []; S.settings = r.settings || { methods: [] };
      render();
    } catch (e) { root.innerHTML = '<div style="color:#ff9ea6">' + esc(e.message) + '</div>'; }
  };

  function render() {
    var st = S.stats;
    var tabs = [['subs', 'Submissions'], ['cats', 'Platforms & prices'], ['set', 'Settings']];
    var on = S.settings.enabled !== false;
    root.innerHTML =
      '<div style="' + card + ';display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;border-color:' + (on ? '#34d399' : '#ff8aa0') + '">' +
      '<div><div style="font-weight:800">Post ADS on customer panel: <span style="color:' + (on ? '#34d399' : '#ff8aa0') + '">' + (on ? 'ON' : 'OFF') + '</span></div>' +
      '<div style="font-size:12.5px;opacity:.75;margin-top:3px">' + (on ? 'Customers can see the Post ADS button and submit ads.' : 'Hidden from customers. The Post ADS button is removed from their dashboard and the page is closed.') + '</div></div>' +
      '<button type="button" id="adsMaster" style="' + (on ? btn : btnP) + '">' + (on ? 'Turn OFF' : 'Turn ON') + '</button></div>' +
      '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:10px;margin-bottom:14px">' +
      [['Pending', st.pending, COLORS.pending], ['Approved', st.approved, COLORS.approved], ['Posted', st.published, COLORS.published], ['Rejected', st.rejected, COLORS.rejected], ['Revenue kept', naira(st.revenue), 'var(--t1,#fff)']]
        .map(function (x) { return '<div style="' + card + ';margin:0;text-align:center"><div style="font-size:12px;opacity:.7">' + x[0] + '</div><div style="font-weight:800;font-size:20px;color:' + x[2] + '">' + esc(x[1] == null ? 0 : x[1]) + '</div></div>'; }).join('') +
      '</div>' +
      '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px">' + tabs.map(function (t) { return '<button type="button" data-view="' + t[0] + '" style="' + (S.view === t[0] ? btnP : btn) + '">' + t[1] + '</button>'; }).join('') + '</div>' +
      '<div id="adsFb" style="min-height:18px;margin-bottom:8px;font-size:13px"></div>' +
      '<div id="adsBody"></div>';
    $('adsMaster').onclick = async function () {
      var b = this; b.disabled = true;
      try { await call('POST', '/api/admin/adsub/settings', { enabled: !on }); await window.adsAdmLoad(); say(!on ? 'Post ADS is now ON for customers.' : 'Post ADS is now OFF and hidden from customers.'); }
      catch (er) { b.disabled = false; say(er.message, true); }
    };
    root.querySelectorAll('[data-view]').forEach(function (b) { b.onclick = function () { S.view = b.getAttribute('data-view'); render(); }; });
    if (S.view === 'subs') renderSubs(); else if (S.view === 'cats') renderCats(); else renderSettings();
  }

  /* ---------------- submissions ---------------- */
  function renderSubs() {
    var body = $('adsBody');
    var opts = '<option value="">All platforms</option>' + S.cats.map(function (c) { return '<option value="' + esc(c.id) + '"' + (S.catFilter === c.id ? ' selected' : '') + '>' + esc(c.name) + '</option>'; }).join('');
    var chips = [['', 'All']].concat(S.statuses.map(function (s) { return [s.value, s.label]; }));
    body.innerHTML =
      '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px">' +
      chips.map(function (c) { return '<button type="button" data-f="' + c[0] + '" style="' + (S.filter === c[0] ? btnP : btn) + '">' + esc(c[1]) + '</button>'; }).join('') + '</div>' +
      '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px"><input id="adsQ" style="' + inp + ';flex:1;min-width:180px" placeholder="Search name, ref, customer, contact" value="' + esc(S.q) + '">' +
      '<select id="adsCat" style="' + inp + ';width:auto;min-width:160px">' + opts + '</select>' +
      '<button type="button" id="adsCsv" style="' + btn + '">Export CSV</button></div>' +
      '<div id="adsList"></div>';
    body.querySelectorAll('[data-f]').forEach(function (b) { b.onclick = function () { S.filter = b.getAttribute('data-f'); window.adsAdmLoad(); }; });
    var qt; $('adsQ').oninput = function () { var v = this.value; clearTimeout(qt); qt = setTimeout(function () { S.q = v.trim(); window.adsAdmLoad(); }, 450); };
    $('adsCat').onchange = function () { S.catFilter = this.value; window.adsAdmLoad(); };
    $('adsCsv').onclick = exportCsv;
    var list = $('adsList');
    if (!S.subs.length) { list.innerHTML = '<div style="opacity:.7;padding:20px;text-align:center">No ads found.</div>'; return; }
    list.innerHTML = S.subs.map(subCard).join('');
    list.querySelectorAll('[data-act]').forEach(function (b) { b.onclick = function () { act(b.getAttribute('data-act'), b.getAttribute('data-id')); }; });
  }
  function credBlock(s) {
    var c = s.creds;
    if (!c) return s.credsWipedAt ? '<div style="margin:3px 0;font-size:13px;opacity:.6">🔒 Credentials were deleted after posting / rejecting.</div>' : '';
    var shown = !!(S.reveal && S.reveal[s.id]);
    var line = function (k, v) { return v ? '<div style="margin:3px 0;font-size:13.5px"><span style="opacity:.65">' + k + ':</span> ' + (shown ? '<span style="user-select:all;white-space:pre-wrap;word-break:break-all">' + esc(v) + '</span>' : '••••••••') + '</div>' : ''; };
    return '<div style="margin:8px 0;padding:10px 12px;border-radius:10px;border:1px dashed rgba(245,184,28,.5);background:rgba(245,184,28,.07)">' +
      '<div style="font-weight:700;font-size:13px;margin-bottom:4px">🔐 Account credentials (private)</div>' +
      line('Password', c.password) + line('Activation / verification code', c.code) + line('Other login details', c.other) +
      '<button type="button" data-act="reveal" data-id="' + esc(s.id) + '" style="' + btn + ';margin-top:6px">' + (shown ? 'Hide' : 'Show') + ' credentials</button>' +
      '<div style="font-size:12px;opacity:.65;margin-top:6px">Deleted automatically when you mark the ad as posted or reject it.</div></div>';
  }
  function subCard(s) {
    var row = function (k, v) { return v ? '<div style="margin:3px 0;font-size:13.5px"><span style="opacity:.65">' + k + ':</span> ' + esc(v) + '</div>' : ''; };
    var a = function (act, label, primary) { return '<button type="button" data-act="' + act + '" data-id="' + esc(s.id) + '" style="' + (primary ? btnP : btn) + '">' + label + '</button>'; };
    var acts = '';
    if (s.status === 'pending') acts = a('approved', 'Approve', true) + a('published', 'Mark as posted') + a('reject', 'Reject');
    else if (s.status === 'approved') acts = a('published', 'Mark as posted', true) + a('pending', 'Back to pending') + a('reject', 'Reject');
    else if (s.status === 'published') acts = a('approved', 'Unpublish') + a('reject', 'Reject');
    else if (s.status === 'rejected' && !s.refunded) acts = a('pending', 'Reopen');
    acts += a('copy', 'Copy details') + (s.imageUrl ? '<a href="' + esc(s.imageUrl) + '" target="_blank" rel="noopener" download style="' + btn + ';text-decoration:none;display:inline-block">Open / download image</a>' : '') + a('delete', 'Delete');
    var rej = S.rejecting === s.id
      ? '<div style="' + card + ';margin:10px 0 0"><div style="font-weight:700;margin-bottom:8px">Reject this ad</div>' +
        '<label style="display:flex;gap:8px;align-items:center;font-size:13.5px;margin-bottom:8px"><input type="checkbox" id="rejRefund" checked> Refund ' + naira(s.amount) + ' to the customer’s wallet</label>' +
        '<input id="rejNote" style="' + inp + ';margin-bottom:8px" maxlength="500" placeholder="Reason shown to the customer (optional)">' +
        '<button type="button" data-act="rejectgo" data-id="' + esc(s.id) + '" style="' + btnP + '">Confirm reject</button> <button type="button" data-act="rejectcancel" data-id="' + esc(s.id) + '" style="' + btn + '">Cancel</button></div>' : '';
    return '<div style="' + card + '"><div style="display:flex;gap:14px;flex-wrap:wrap">' +
      (s.imageUrls || []).map(function (u) { return '<a href="' + esc(u) + '" target="_blank" rel="noopener"><img src="' + esc(u) + '" alt="" loading="lazy" style="width:90px;height:90px;object-fit:cover;border-radius:10px;background:#000;display:block"></a>'; }).join('') +
      '<div style="flex:1;min-width:220px"><div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:6px"><b style="font-size:16px;word-break:break-word">' + esc(s.title) + '</b>' + badge(s.status, s.statusLabel) + (s.refunded ? badge('rejected', 'Refunded') : '') + '</div>' +
      row('Ref', s.ref) + row('Type of ADS', s.adType) + row('Platform', s.categoryName) + (s.details || []).map(function (d) { return row(esc(d.label), d.value); }).join('') + row('Description', s.description) + row('Location', s.location) + row('Other details', s.extra) +
      row('Contact', s.contactMethod + ' — ' + s.contactDetails) + row('Account login (email / phone / username)', s.fbAccount) + credBlock(s) + row('Customer', (s.customer.name || '') + (s.customer.email ? ' <' + s.customer.email + '>' : '')) +
      row('Duration', (s.days || 1) + ' day(s) × ' + naira(s.pricePerDay || s.amount) + ' per day') + row('Paid', naira(s.amount)) + row('Submitted', fmtDate(s.createdAt)) + (s.publishedAt ? row('Published', fmtDate(s.publishedAt)) + row('Ad should end', fmtDate(s.endsAt)) : '') +
      '<textarea id="note_' + esc(s.id) + '" style="' + inp + ';margin-top:8px;min-height:50px" maxlength="500" placeholder="Admin note (visible to customer if rejected)">' + esc(s.adminNote || '') + '</textarea>' +
      '<div style="margin-top:6px"><button type="button" data-act="savenote" data-id="' + esc(s.id) + '" style="' + btn + '">Save note</button></div></div></div>' +
      '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px">' + acts + '</div>' + rej + '</div>';
  }
  function find(id) { return S.subs.filter(function (x) { return x.id === id; })[0]; }
  function detailsText(s) {
    return ['ADS ' + s.ref, 'Platform: ' + s.categoryName].concat((s.details || []).map(function (d) { return d.label + ': ' + d.value; }), ['Title / name: ' + s.title, 'Description: ' + s.description, s.location ? 'Location: ' + s.location : '', s.extra ? 'Details: ' + s.extra : '',
      'Run for: ' + (s.days || 1) + ' day(s)', 'Contact (' + s.contactMethod + '): ' + s.contactDetails, s.fbAccount ? 'Account login: ' + s.fbAccount : '', s.creds && s.creds.password ? 'Password: ' + s.creds.password : '', s.creds && s.creds.code ? 'Activation code: ' + s.creds.code : '', s.creds && s.creds.other ? 'Other login details: ' + s.creds.other : '', 'Type of ADS: ' + (s.adType || '-'), 'Pictures: ' + (s.imageUrls || []).map(function (u) { return /^https?:/.test(u) ? u : location.origin + u; }).join(' ')]).filter(Boolean).join('\n');
  }
  async function act(a, id) {
    var s = find(id); if (!s) return;
    try {
      if (a === 'copy') {
        try { await navigator.clipboard.writeText(detailsText(s)); say('Details copied. Paste them wherever you publish the ad.'); }
        catch (e) { window.prompt('Copy the details:', detailsText(s)); }
        return;
      }
      if (a === 'reveal') { S.reveal = S.reveal || {}; S.reveal[id] = !S.reveal[id]; return renderSubs(); }
      if (a === 'reject') { S.rejecting = id; return renderSubs(); }
      if (a === 'rejectcancel') { S.rejecting = null; return renderSubs(); }
      if (a === 'rejectgo') {
        await call('PATCH', '/api/admin/adsub/submissions/' + id, { status: 'rejected', refund: $('rejRefund').checked, adminNote: $('rejNote').value || (s.adminNote || '') });
        S.rejecting = null; say('Ad rejected.'); return window.adsAdmLoad();
      }
      if (a === 'savenote') { await call('PATCH', '/api/admin/adsub/submissions/' + id, { adminNote: $('note_' + id).value }); return say('Note saved.'); }
      if (a === 'delete') {
        if (!confirm('Delete this ad permanently? This does NOT refund the customer (reject with refund instead if they should be refunded).')) return;
        await call('DELETE', '/api/admin/adsub/submissions/' + id); say('Ad deleted.'); return window.adsAdmLoad();
      }
      var note = $('note_' + id); var body = { status: a }; if (note) body.adminNote = note.value;
      await call('PATCH', '/api/admin/adsub/submissions/' + id, body);
      say('Status updated.'); window.adsAdmLoad();
    } catch (e) { say(e.message, true); }
  }
  function exportCsv() {
    var cols = ['ref', 'status', 'categoryName', 'title', 'description', 'location', 'extra', 'days', 'pricePerDay', 'contactMethod', 'contactDetails', 'fbAccount', 'amount', 'imageUrl', 'createdAt'];
    var q = function (v) { v = String(v == null ? '' : v); if (/^[=+\-@]/.test(v)) v = "'" + v; return '"' + v.replace(/"/g, '""') + '"'; };   // also blocks spreadsheet formula injection
    var rows = [cols.concat(['customer', 'customerEmail']).join(',')].concat(S.subs.map(function (s) {
      return cols.map(function (c) { var v = s[c]; if (c === 'imageUrl' && v && !/^https?:/.test(v)) v = location.origin + v; return q(v); }).concat([q(s.customer.name), q(s.customer.email)]).join(',');
    }));
    var blob = new Blob(['﻿' + rows.join('\n')], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'ads-submissions.csv'; document.body.appendChild(a); a.click(); a.remove();
  }

  /* ---------------- categories ---------------- */
  var isUrl = function (v) { return /^(\/uploads\/|https?:\/\/)/.test(v || ''); };
  function renderCats() {
    var body = $('adsBody');
    var e = S.editCat || {};
    var logoUrl = isUrl(e.icon) ? e.icon : '';
    body.innerHTML =
      '<div style="' + card + '"><div style="font-weight:800;margin-bottom:4px">' + (e.id ? 'Edit platform' : 'Add platform') + '</div><div style="font-size:12.5px;opacity:.7;margin-bottom:10px">Set the price for ONE day. The customer picks the number of days and the total is calculated automatically (e.g. ₦4,000 per day × 5 days = ₦20,000).</div>' +
      '<div style="display:grid;grid-template-columns:70px 1fr 140px;gap:8px;margin-bottom:8px"><input id="cIcon" style="' + inp + '" maxlength="8" placeholder="📣" value="' + esc(/^(\/|https?:)/.test(e.icon || '') ? '' : e.icon || '') + '"><input id="cName" style="' + inp + '" maxlength="60" placeholder="Platform name" value="' + esc(e.name || '') + '"><input id="cPrice" type="number" min="1" style="' + inp + '" placeholder="Price per day (₦)" value="' + esc(e.price || '') + '"></div>' +
      '<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:8px"><div id="cLogoPrev" style="width:44px;height:44px;border-radius:10px;border:1px dashed var(--border2,#333);display:flex;align-items:center;justify-content:center;overflow:hidden;font-size:22px">' + (isUrl(e.icon) ? '<img src="' + esc(e.icon) + '" alt="" style="width:100%;height:100%;object-fit:contain">' : esc(e.icon || '📣')) + '</div>' +
      '<label style="' + btn + '">Upload logo<input id="cLogo" type="file" accept="image/png,image/jpeg,image/webp,image/gif" style="display:none"></label>' +
      '<button type="button" id="cLogoClear" style="' + btn + ';' + (isUrl(e.icon) ? '' : 'display:none') + '">Remove logo</button>' +
      '<span style="font-size:12px;opacity:.65">Shown on the platform button in the ADS page. Max 2 MB. No logo? the emoji box above is used.</span></div>' +
      '<input id="cDesc" style="' + inp + ';margin-bottom:8px" maxlength="200" placeholder="Short description shown to customers" value="' + esc(e.description || '') + '">' +
      '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><label style="font-size:13px;opacity:.8">Order</label><input id="cSort" type="number" style="' + inp + ';width:90px" value="' + esc(e.sortOrder || 0) + '">' +
      '<button type="button" id="cSave" style="' + btnP + '">' + (e.id ? 'Save changes' : 'Add platform') + '</button>' + (e.id ? '<button type="button" id="cCancel" style="' + btn + '">Cancel</button>' : '') + '</div></div>' +
      S.cats.map(function (c) {
        return '<div style="' + card + ';display:flex;gap:12px;align-items:center;flex-wrap:wrap;opacity:' + (c.active ? 1 : .6) + '"><div style="font-size:26px">' + (/^(\/|https?:)/.test(c.icon || '') ? '<img src="' + esc(c.icon) + '" alt="" style="width:30px;height:30px;object-fit:contain">' : esc(c.icon)) + '</div>' +
          '<div style="flex:1;min-width:160px"><b>' + esc(c.name) + '</b> ' + (c.active ? badge('published', 'Enabled') : badge('rejected', 'Disabled')) + '<div style="font-size:13px;opacity:.7">' + esc(c.description) + '</div></div>' +
          '<b style="font-size:16px">' + naira(c.price) + ' <span style="font-weight:500;font-size:12px;opacity:.7">/ day</span></b>' +
          '<button type="button" data-ce="' + esc(c.id) + '" style="' + btn + '">Edit</button>' +
          '<button type="button" data-ct="' + esc(c.id) + '" style="' + btn + '">' + (c.active ? 'Disable' : 'Enable') + '</button>' +
          '<button type="button" data-cd="' + esc(c.id) + '" style="' + btn + '">Delete</button></div>';
      }).join('');
    $('cSave').onclick = async function () {
      var b = { icon: logoUrl || $('cIcon').value, name: $('cName').value, price: $('cPrice').value, description: $('cDesc').value, sortOrder: $('cSort').value };
      try {
        if (e.id) await call('PUT', '/api/admin/adsub/categories/' + e.id, b); else await call('POST', '/api/admin/adsub/categories', b);
        S.editCat = null; say('Platform saved.'); window.adsAdmLoad();
      } catch (er) { say(er.message, true); }
    };
    $('cLogo').onchange = async function () {
      var f = this.files && this.files[0]; if (!f) return;
      if (f.size > 2 * 1024 * 1024) { say('Logo is too large. Maximum size is 2 MB.', true); this.value = ''; return; }
      var fd = new FormData(); fd.append('logo', f);
      try {
        say('Uploading logo…');
        var r = await fetch('/api/admin/adsub/logo', { method: 'POST', headers: hdr(false), body: fd });
        var j = await r.json().catch(function () { return {}; });
        if (!r.ok) throw new Error(j.error || 'Upload failed');
        logoUrl = j.url;
        $('cLogoPrev').innerHTML = '<img src="' + esc(logoUrl) + '" alt="" style="width:100%;height:100%;object-fit:contain">';
        $('cLogoClear').style.display = '';
        say('Logo uploaded. Press Save to apply it.');
      } catch (er) { say(er.message, true); }
    };
    $('cLogoClear').onclick = function () { logoUrl = ''; $('cLogoPrev').textContent = $('cIcon').value || '📣'; this.style.display = 'none'; $('cLogo').value = ''; };
    if ($('cCancel')) $('cCancel').onclick = function () { S.editCat = null; renderCats(); };
    body.querySelectorAll('[data-ce]').forEach(function (b) { b.onclick = function () { S.editCat = S.cats.filter(function (c) { return c.id === b.getAttribute('data-ce'); })[0]; renderCats(); window.scrollTo({ top: 0, behavior: 'smooth' }); }; });
    body.querySelectorAll('[data-ct]').forEach(function (b) { b.onclick = async function () { var c = S.cats.filter(function (x) { return x.id === b.getAttribute('data-ct'); })[0]; try { await call('PUT', '/api/admin/adsub/categories/' + c.id, { active: !c.active }); window.adsAdmLoad(); } catch (er) { say(er.message, true); } }; });
    body.querySelectorAll('[data-cd]').forEach(function (b) { b.onclick = async function () { if (!confirm('Delete this platform? Past ads keep its name. (Disable it instead to hide it temporarily.)')) return; try { await call('DELETE', '/api/admin/adsub/categories/' + b.getAttribute('data-cd')); window.adsAdmLoad(); } catch (er) { say(er.message, true); } }; });
  }

  /* ---------------- settings ---------------- */
  function renderSettings() {
    var s = S.settings, body = $('adsBody');
    var kinds = [['phone', 'Phone number'], ['handle', 'Username or number'], ['email', 'Email'], ['any', 'Any text']];
    var types = (s.adTypes || []).slice();
    var typeChips = types.map(function (t, i) {
      return '<span style="display:inline-flex;align-items:center;gap:4px;padding:5px 4px 5px 12px;border-radius:99px;border:1px solid var(--border2,#333);background:var(--bg3,#111);font-size:13px">' + esc(t) +
        '<button type="button" data-tr="' + i + '" title="Remove this type" aria-label="Remove ' + esc(t) + '" style="border:0;background:none;color:inherit;cursor:pointer;font-size:17px;line-height:1;padding:2px 7px;font-family:inherit">×</button></span>';
    }).join('') || '<span style="font-size:13px;opacity:.7">No types yet. Add one below.</span>';
    body.innerHTML =
      '<div style="' + card + '"><div style="font-weight:800;margin-bottom:10px">ADS feature</div>' +
      '<label style="display:flex;gap:8px;align-items:center;margin-bottom:10px"><input type="checkbox" id="sEnabled"' + (s.enabled ? ' checked' : '') + '> ADS submissions are open to customers</label>' +
      '<div style="display:flex;gap:8px;align-items:center;margin-bottom:10px;flex-wrap:wrap"><label style="font-size:13.5px">Longest duration a customer can choose (days)</label><input id="sMaxDays" type="number" min="1" max="365" style="' + inp + ';width:100px" value="' + esc(s.maxDays || 30) + '"></div>' +
      '<div style="font-size:13.5px;font-weight:700;margin-bottom:4px">Types of ADS customers can choose</div>' +
      '<div style="font-size:12.5px;opacity:.7;margin-bottom:8px">Add any kind you want, e.g. Dating Ads, Celebrity Ads, Car Rental Ads. Adding or removing saves straight away.</div>' +
      '<div id="tList" style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:10px">' + typeChips + '</div>' +
      '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px"><input id="tNew" maxlength="60" autocomplete="off" placeholder="Type a new kind of ADS" style="' + inp + ';flex:1;min-width:180px;width:auto"><button type="button" id="tAdd" style="' + btnP + '">+ Add type</button></div>' +
      '<input id="sNotice" style="' + inp + '" maxlength="300" placeholder="Optional notice shown at the top of the ADS page" value="' + esc(s.notice || '') + '"></div>' +
      '<div style="' + card + '"><div style="font-weight:800;margin-bottom:10px">Contact methods customers can choose</div><div id="mList">' +
      (s.methods || []).map(function (m, i) {
        return '<div style="display:flex;gap:8px;margin-bottom:8px;flex-wrap:wrap;align-items:center"><input data-mn="' + i + '" style="' + inp + ';flex:1;min-width:130px" maxlength="40" value="' + esc(m.name) + '">' +
          '<select data-mk="' + i + '" style="' + inp + ';width:auto">' + kinds.map(function (k) { return '<option value="' + k[0] + '"' + (m.kind === k[0] ? ' selected' : '') + '>' + k[1] + '</option>'; }).join('') + '</select>' +
          '<label style="font-size:13px;display:flex;gap:5px;align-items:center"><input type="checkbox" data-ma="' + i + '"' + (m.active !== false ? ' checked' : '') + '> On</label>' +
          '<button type="button" data-mr="' + i + '" style="' + btn + '">Remove</button></div>';
      }).join('') + '</div><button type="button" id="mAdd" style="' + btn + '">+ Add method</button></div>' +
      '<button type="button" id="sSave" style="' + btnP + '">Save settings</button>';
    var collect = function () {
      var list = (s.methods || []).map(function (m, i) {
        return { name: (body.querySelector('[data-mn="' + i + '"]') || {}).value, kind: (body.querySelector('[data-mk="' + i + '"]') || {}).value, active: !!(body.querySelector('[data-ma="' + i + '"]') || {}).checked };
      });
      return list;
    };
    $('mAdd').onclick = function () { s.methods = collect(); s.methods.push({ name: '', kind: 'any', active: true }); s.enabled = $('sEnabled').checked; s.notice = $('sNotice').value; renderSettings(); };
    body.querySelectorAll('[data-mr]').forEach(function (b) { b.onclick = function () { s.methods = collect(); s.methods.splice(+b.getAttribute('data-mr'), 1); s.enabled = $('sEnabled').checked; s.notice = $('sNotice').value; renderSettings(); }; });

    // Types of ADS: add / remove one at a time, saved right away
    var saveTypes = async function (list, okMsg) {
      try { await call('POST', '/api/admin/adsub/settings', { adTypes: list }); await window.adsAdmLoad(); say(okMsg); }
      catch (er) { say(er.message, true); }
    };
    var addType = function () {
      var v = $('tNew').value.replace(/\s+/g, ' ').trim();
      if (!v) return say('Type the kind of ADS first.', true);
      if (types.some(function (t) { return t.toLowerCase() === v.toLowerCase(); })) return say('"' + v + '" is already in the list.', true);
      if (types.length >= 60) return say('You can have up to 60 types of ADS.', true);
      saveTypes(types.concat([v]), 'Added "' + v + '".');
    };
    $('tAdd').onclick = addType;
    $('tNew').onkeydown = function (e) { if (e.key === 'Enter') { e.preventDefault(); addType(); } };
    body.querySelectorAll('[data-tr]').forEach(function (b) {
      b.onclick = function () {
        var i = +b.getAttribute('data-tr');
        if (types.length <= 1) return say('Keep at least one type of ADS.', true);
        var gone = types[i];
        saveTypes(types.filter(function (_, j) { return j !== i; }), 'Removed "' + gone + '".');
      };
    });

    $('sSave').onclick = async function () {
      try { await call('POST', '/api/admin/adsub/settings', { enabled: $('sEnabled').checked, notice: $('sNotice').value, maxDays: $('sMaxDays').value, methods: collect().filter(function (m) { return m.name && m.name.trim(); }) }); say('Settings saved.'); window.adsAdmLoad(); }
      catch (er) { say(er.message, true); }
    };
  }
})();
