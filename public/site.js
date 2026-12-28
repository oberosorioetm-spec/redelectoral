(() => {
  const COOKIE_KEY = 'red_electoral_cookie_notice_v1';

  function getConsent() {
    try {
      const value = localStorage.getItem(COOKIE_KEY);
      if (value === 'accepted' || value === 'rejected') return value;
    } catch { /* almacenamiento no disponible */ }
    return null;
  }

  function setConsent(value) {
    try {
      localStorage.setItem(COOKIE_KEY, value);
    } catch { /* almacenamiento no disponible */ }
  }

  function sendPageview() {
    if (getConsent() !== 'accepted') return;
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

  function dismissBanner(banner) {
    const prefersReduced = typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReduced) {
      banner.remove();
      return;
    }
    banner.classList.add('is-closing');
    window.setTimeout(() => banner.remove(), 220);
  }

  function showCookieNotice() {
    if (getConsent() !== null) return;
    if (document.querySelector('.cookie-banner')) return;

    const banner = document.createElement('aside');
    banner.className = 'cookie-banner';
    banner.setAttribute('role', 'region');
    banner.setAttribute('aria-label', 'Preferencias de cookies');
    banner.innerHTML = `
      <div class="cookie-main">
        <p class="cookie-text">Usamos <strong>cookies esenciales</strong> para mantener tu sesión segura y, si lo aceptas, métricas internas agregadas (sin rastreadores publicitarios).</p>
        <div class="cookie-actions">
          <a class="cookie-info-btn" id="cookie-info-btn" href="./terminos.html">Más información</a>
          <button type="button" class="cookie-reject-btn" id="cookie-reject-btn">Rechazar</button>
          <button type="button" class="cookie-accept-btn" id="cookie-accept-btn">Aceptar</button>
        </div>
      </div>
    `;
    document.body.appendChild(banner);

    banner.querySelector('#cookie-reject-btn')?.addEventListener('click', () => {
      setConsent('rejected');
      dismissBanner(banner);
    });

    banner.querySelector('#cookie-accept-btn')?.addEventListener('click', () => {
      setConsent('accepted');
      sendPageview();
      dismissBanner(banner);
    });
  }

  function init() {
    showCookieNotice();
    sendPageview();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
