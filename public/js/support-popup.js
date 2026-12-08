// Support popup — shown every time a customer opens Gift Delivery or Websites.
// Usage: <script src="/js/support-popup.js" data-title="..." data-text="..." data-wa="..." defer></script>
(function () {
  var me = document.currentScript;
  if (!me) return;
  var title = me.getAttribute('data-title') || 'Need something else?';
  var text = me.getAttribute('data-text') || 'Contact support for more.';
  var waText = me.getAttribute('data-wa') || 'Hello, I need help.';
  var link = 'https://wa.me/2348128358120?text=' + encodeURIComponent(waText);

  function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }

  var css = '.spp-ov{position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;padding:16px;animation:sppf .2s ease}' +
    '.spp-box{width:100%;max-width:380px;background:#14171f;color:#f2f4f8;border:1px solid rgba(255,255,255,.12);border-radius:18px;padding:22px 20px 18px;text-align:center;box-shadow:0 20px 60px rgba(0,0,0,.5);font-family:inherit;animation:sppu .25s ease}' +
    '[data-theme="light"] .spp-box{background:#fff;color:#14171f;border-color:rgba(0,0,0,.1)}' +
    '.spp-ic{font-size:34px;line-height:1;margin-bottom:8px}' +
    '.spp-box h3{margin:0 0 8px;font-size:18px;font-weight:800}' +
    '.spp-box p{margin:0 0 16px;font-size:14px;line-height:1.5;opacity:.85}' +
    '.spp-wa{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;padding:13px;border-radius:12px;background:#25d366;color:#fff;font-weight:700;font-size:15px;text-decoration:none;margin-bottom:10px}' +
    '.spp-x{display:block;width:100%;padding:11px;border-radius:12px;border:1px solid rgba(128,128,128,.35);background:transparent;color:inherit;font-weight:600;font-size:14px;cursor:pointer}' +
    '@keyframes sppf{from{opacity:0}to{opacity:1}}@keyframes sppu{from{transform:translateY(14px);opacity:0}to{transform:none;opacity:1}}';

  function show() {
    var st = document.createElement('style');
    st.textContent = css;
    document.head.appendChild(st);
    var ov = document.createElement('div');
    ov.className = 'spp-ov';
    ov.setAttribute('role', 'dialog');
    ov.setAttribute('aria-modal', 'true');
    ov.innerHTML = '<div class="spp-box"><div class="ic spp-ic">&#128172;</div><h3>' + esc(title) + '</h3><p>' + esc(text) + '</p>' +
      '<a class="spp-wa" id="sppWa" target="_blank" rel="noopener noreferrer" href="' + esc(link) + '">Contact support on WhatsApp</a>' +
      '<button class="spp-x" type="button">Continue</button></div>';
    document.body.appendChild(ov);
    function close() { if (ov.parentNode) ov.parentNode.removeChild(ov); }
    ov.querySelector('.spp-x').addEventListener('click', close);
    ov.addEventListener('click', function (e) { if (e.target === ov) close(); });

    // Use the admin's configured support number when available.
    fetch('/api/site-links').then(function (r) { return r.json(); }).then(function (l) {
      var n = (l && (l.adminPhone || l.whatsappNumber)) || '';
      var a = document.getElementById('sppWa');
      if (n && a) a.href = 'https://wa.me/' + String(n).replace(/\D/g, '') + '?text=' + encodeURIComponent(waText);
    }).catch(function () {});
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', show);
  else show();
})();
