(() => {
  const COOKIE_KEY = 'red_electoral_cookie_notice_v1';

  function sendPageview() {
    if (navigator.doNotTrack === '1' || navigator.globalPrivacyControl === true) return;
    if (location.protocol === 'file:') return;
    if (/\.github\.io$/i.test(location.hostname)) return;
    try {
      const payload = JSON.stringify({ event: 'pageview', path: location.pathname || '/' });
      if (navigator.sendBeacon) {
        const blob = new Blob([payload], { type: 'application/json' });
        navigator.sendBeacon('/api/metrics/event', blob);
      } else {
        fetch('/api/metrics/event', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: payload,
          keepalive: true,
        }).catch(() => {});
      }
    } catch { /* analítica opcional */ }
  }

  function showCookieNotice() {
    try {
      if (localStorage.getItem(COOKIE_KEY) === 'accepted') return;
    } catch { return; }
    if (document.querySelector('.cookie-banner')) return;

    const banner = document.createElement('aside');
    banner.className = 'cookie-banner';
    banner.setAttribute('role', 'region');
    banner.setAttribute('aria-label', 'Aviso de cookies');
    banner.innerHTML = `
      <p>Usamos únicamente <strong>cookies esenciales</strong> para mantener tu sesión segura (sin rastreadores publicitarios). <a href="./privacidad.html">Política de privacidad</a></p>
      <button type="button" class="cookie-accept-btn" id="cookie-accept-btn">Entendido</button>
    `;
    document.body.appendChild(banner);
    banner.querySelector('#cookie-accept-btn')?.addEventListener('click', () => {
      try { localStorage.setItem(COOKIE_KEY, 'accepted'); } catch { /* noop */ }
      banner.remove();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => { showCookieNotice(); sendPageview(); }, { once: true });
  } else {
    showCookieNotice();
    sendPageview();
  }
})();
