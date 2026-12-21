/* Google Analytics 4 com Google Consent Mode v2 (LGPD).
   Tudo negado por padrão; analytics_storage só é concedido quando o leitor aceita.
   Carregar no <head>, antes de qualquer outra tag. */
(function () {
  var GA_ID = 'G-D9RS8C2VPY';
  var KEY = 'ld_consent'; // 'granted' | 'denied'
  window.dataLayer = window.dataLayer || [];
  function gtag() { dataLayer.push(arguments); }
  window.gtag = gtag;

  gtag('consent', 'default', {
    analytics_storage: 'denied',
    ad_storage: 'denied',
    ad_user_data: 'denied',
    ad_personalization: 'denied',
    functionality_storage: 'granted',
    security_storage: 'granted',
    wait_for_update: 500
  });

  var saved = null;
  try { saved = localStorage.getItem(KEY); } catch (e) {}
  if (saved === 'granted') gtag('consent', 'update', { analytics_storage: 'granted' });

  gtag('js', new Date());
  gtag('config', GA_ID);

  var s = document.createElement('script');
  s.async = true;
  s.src = 'https://www.googletagmanager.com/gtag/js?id=' + GA_ID;
  document.head.appendChild(s);

  function choose(v) {
    try { localStorage.setItem(KEY, v); } catch (e) {}
    gtag('consent', 'update', { analytics_storage: v });
    var b = document.getElementById('ck');
    if (b) b.remove();
  }

  function base() {
    var me = document.querySelector('script[src$="js/consent.js"]');
    return me ? me.getAttribute('src').replace(/js\/consent\.js$/, '') : '';
  }

  function banner() {
    if (document.getElementById('ck')) return;
    var st = document.createElement('style');
    st.textContent = '#ck{position:fixed;left:16px;right:16px;bottom:16px;z-index:50;max-width:720px;margin:0 auto;background:#131a22;border:1px solid #1d2731;border-radius:14px;padding:18px 20px;box-shadow:0 20px 60px rgba(0,0,0,.55);display:flex;flex-wrap:wrap;gap:14px 20px;align-items:center;color:#e8edf3;font:15px/1.5 Inter,system-ui,sans-serif}' +
      '#ck p{margin:0;flex:1 1 320px;color:#8b98a8}#ck a{color:#13c8f5;text-decoration:underline}' +
      '#ck .bt{display:flex;gap:10px;flex-wrap:wrap}#ck button{min-height:44px;padding:0 18px;border-radius:8px;font:600 15px Inter,system-ui,sans-serif;cursor:pointer;border:1px solid #0a6f8a;background:rgba(19,200,245,.06);color:#13c8f5}' +
      '#ck button.ok{background:#13c8f5;color:#04131a;border-color:#13c8f5}#ck button:focus-visible{outline:2px solid #13c8f5;outline-offset:2px}';
    document.head.appendChild(st);
    var d = document.createElement('div');
    d.id = 'ck';
    d.setAttribute('role', 'dialog');
    d.setAttribute('aria-label', 'Preferências de cookies');
    d.innerHTML = '<p>Usamos cookies do Google Analytics para entender, de forma agregada, como o site é lido. Eles só são ativados se você aceitar. <a href="' + base() + 'privacidade.html">Política de privacidade</a></p>' +
      '<div class="bt"><button type="button" id="ck-no">Recusar</button><button type="button" class="ok" id="ck-yes">Aceitar</button></div>';
    document.body.appendChild(d);
    document.getElementById('ck-yes').addEventListener('click', function () { choose('granted'); });
    document.getElementById('ck-no').addEventListener('click', function () { choose('denied'); });
  }

  window.ldCookiePrefs = banner;

  function init() {
    if (saved !== 'granted' && saved !== 'denied') banner();
    document.addEventListener('click', function (e) {
      var a = e.target.closest && e.target.closest('[data-cookies]');
      if (a) { e.preventDefault(); banner(); }
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
