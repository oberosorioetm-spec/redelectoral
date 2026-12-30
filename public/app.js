const app = document.querySelector('#app');
const overlayRoot = document.querySelector('#form-overlay-root');
const headerUser = document.querySelector('#header-user');
const toast = document.querySelector('#toast');
const BRAND = window.GOVENTIA_BRAND || Object.freeze({
  name: 'GOVENTIA',
  institutionalName: 'GOVENTIA COLOMBIA',
  descriptor: 'Plataforma de gestión territorial.',
  shortDescriptor: 'Gestión territorial',
  slogan: 'Tecnología para la gestión y organización territorial.',
  description: 'GOVENTIA es una plataforma tecnológica integral diseñada para facilitar la administración, organización, supervisión y seguimiento de estructuras territoriales mediante herramientas digitales.',
  heroDescription: 'Centraliza la administración de tu estructura territorial, organiza equipos de trabajo y facilita el seguimiento de la información desde una plataforma integral.',
  exportPrefix: 'goventia',
  logoSrc: './goventia-logo.png',
  logoImg(className = '', { alt = 'GOVENTIA', decorative = false, lazy = false } = {}) {
    const cls = className ? ` class="${className}"` : '';
    const safeAlt = String(decorative ? '' : alt).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
    const ariaHidden = decorative ? ' aria-hidden="true"' : '';
    const loading = lazy ? ' loading="lazy"' : '';
    return `<img${cls} src="./goventia-logo.png" alt="${safeAlt}" width="320" height="212" decoding="async"${loading}${ariaHidden} />`;
  },
});
let state = null;
let campaignDraft = { name: '', scopeType: 'department', department: '', municipality: '', customMunicipality: '' };
let activeNav = null;
let mobileSidebarOpen = false;
let adminUserFilter = 'all';
let adminUserCampaignFilter = 'all';
let adminUserAction = null; // null | { type: 'create', campaignId: number } | { type: 'reset', userId: number }
let apiDraft = null;
let apiProbeResult = null;
let docLookupState = { query: '', loading: false, result: null, error: '' };
let newMemberRole = 'coordinator';
let teamRoleFilter = 'all';
let teamCreateOpen = false;
let teamMemberDraft = { displayName: '', documentNumber: '', phone: '', goalTarget: '' };
let territoryCreateMode = null; // null | 'municipality' | 'locality'
let territoryLocalityMuniId = null;
let supporterFilter = 'all';
let supporterSearch = '';
const DEFAULT_PAGE_SIZE = 25;
const listPages = { supporters: 1, audit: 1, sweep: 1 };

function paginateItems(items, page = 1, pageSize = DEFAULT_PAGE_SIZE) {
  const safeSize = Math.max(1, Number(pageSize) || DEFAULT_PAGE_SIZE);
  const totalItems = items.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / safeSize));
  const currentPage = Math.max(1, Math.min(totalPages, Number(page) || 1));
  const start = (currentPage - 1) * safeSize;
  const slice = items.slice(start, start + safeSize);
  return {
    items: slice,
    page: currentPage,
    pageSize: safeSize,
    totalItems,
    totalPages,
    startIndex: totalItems === 0 ? 0 : start + 1,
    endIndex: start + slice.length,
  };
}

function renderPaginationBar(listKey, info) {
  if (!info || info.totalPages <= 1) return '';
  const prevDisabled = info.page <= 1 ? ' disabled' : '';
  const nextDisabled = info.page >= info.totalPages ? ' disabled' : '';
  return `
    <nav class="pagination-bar" aria-label="Paginación">
      <span class="pagination-meta">Mostrando ${info.startIndex}–${info.endIndex} de ${info.totalItems}</span>
      <div class="pagination-controls">
        <button class="button button-secondary button-sm" type="button" data-page-target="${escapeHtml(listKey)}:${info.page - 1}"${prevDisabled}>Anterior</button>
        <span class="pill pill-blue">${info.page} / ${info.totalPages}</span>
        <button class="button button-secondary button-sm" type="button" data-page-target="${escapeHtml(listKey)}:${info.page + 1}"${nextDisabled}>Siguiente</button>
      </div>
    </nav>
  `;
}
let supporterOverlay = null; // null | { mode: 'create' | 'edit', supporterId?: number, draft: object, lookup?: object | null }
let goalRoleFilter = 'all';
let goalSearch = '';
let goalEditOverlay = null; // null | { memberId: number, displayName: string, username: string, role: string, eligible: number, currentTarget: number, draftTarget: string }
let sweepFilter = 'all'; // 'all' | 'pending' | 'voted'
let sweepSearch = '';
let witnessAssignId = null;
let auditEntityFilter = 'all';
let auditSearch = '';
let nextRenderAnimate = true;
let newLocalityKind = 'barrio';
let muniCustomMode = false;
let activeDrawer = null; // { type: 'edit' | 'reset' | 'localities', id: number }
let adminCampaignDrawer = null; // null | { mode: 'create' | 'edit', campaignId?: number, name: string, scopeType: 'department' | 'municipality', department: string, municipality: string, customMunicipality: string, useCustomMuni: boolean }
let activeOverlayClose = null;
let closingFocusOverlay = false;
let formValidationAriaBound = false;
let toastTimer;
let disclosureState = new Map();
let disclosureDelegatedBound = false;
let liveEventSource = null;
let liveStatus = 'idle'; // 'idle' | 'connecting' | 'live' | 'reconnecting'
let liveSyncTimer = null;
let liveSyncInFlight = false;
let pendingLiveSync = false;
let suppressLiveUntil = 0;
let lastLiveKey = '';
let liveHasConnected = false;
let livePulseTimer = null;
let liveFallbackTimer = null;
let livePulseActive = false;
let liveLifecycleBound = false;
const DEFAULT_IDLE_TIMEOUT_MS = 15 * 60 * 1000;
const IDLE_WARNING_MS = 60 * 1000;
const ACTIVITY_PING_INTERVAL_MS = 60 * 1000;
const SESSION_SYNC_STORAGE_KEY = 'red_session_sync_v1';
let idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS;
let lastUserActivityAt = Date.now();
let lastActivityPingAt = 0;
let idleWarned = false;
let idleMonitorTimer = null;
let sessionExpiredLock = false;
let sessionBroadcastChannel = null;
let idleListenersBound = false;
let lastMouseMoveAt = 0;
let liveSyncSeq = 0;
let latestAppliedSyncSeq = 0;
let lastLiveEventSeq = 0;
let lastSyncSignature = '';
let liveStatelessMode = false;
let liveSessionTimer = null;
let livePollTimer = null;
let verifySessionInFlight = null;
let livePollConsecutiveIdle = 0;
let livePollErrorStreak = 0;
let livePollRetryAfterMs = 0;

const isDisclosureOpen = (key, defaultOpen = false) => (
  disclosureState.has(key) ? Boolean(disclosureState.get(key)) : defaultOpen
);

function resetSessionUiState() {
  activeDrawer = null;
  adminCampaignDrawer = null;
  adminUserAction = null;
  teamRoleFilter = 'all';
  teamCreateOpen = false;
  teamMemberDraft = { displayName: '', documentNumber: '', phone: '', goalTarget: '' };
  territoryCreateMode = null;
  territoryLocalityMuniId = null;
  supporterOverlay = null;
  supporterFilter = 'all';
  supporterSearch = '';
  goalRoleFilter = 'all';
  goalSearch = '';
  goalEditOverlay = null;
  sweepFilter = 'all';
  sweepSearch = '';
  witnessAssignId = null;
  auditEntityFilter = 'all';
  auditSearch = '';
  nextRenderAnimate = true;
  disclosureState.clear();
  activeNav = null;
  apiDraft = null;
  apiProbeResult = null;
  docLookupState = { query: '', loading: false, result: null, error: '' };
  mobileSidebarOpen = false;
  closeFocusOverlay();
}

function recomputeSupportersSummary(list = state?.supporters || []) {
  const verifiedList = list.filter((s) => s.status === 'verified');
  const verified = verifiedList.length;
  const pending = list.filter((s) => s.status === 'pending').length;
  const invalid = list.filter((s) => s.status === 'invalid').length;
  const retired = list.filter((s) => s.status === 'retired').length;
  const voted = verifiedList.filter((s) => s.voted).length;
  return { total: list.length, eligible: verified + pending, verified, pending, invalid, retired, voted, pendingVote: verified - voted };
}

function patchMemberGoalLocally(memberId, goalTarget) {
  const mid = Number(memberId);
  if (state?.chief && Number(state.chief.id) === mid) state.chief.goalTarget = goalTarget;
  if (Array.isArray(state?.team)) {
    const m = state.team.find((x) => Number(x.id) === mid);
    if (m) m.goalTarget = goalTarget;
  }
  if (Array.isArray(state?.leaders)) {
    const l = state.leaders.find((x) => Number(x.id) === mid);
    if (l) l.goalTarget = goalTarget;
  }
}

function renderFast() {
  const scrollX = window.scrollX;
  const scrollY = window.scrollY;
  const active = document.activeElement;
  const restoreId = active && !active.closest?.('form') && active.id ? active.id : '';
  const selStart = restoreId && typeof active.selectionStart === 'number' ? active.selectionStart : null;
  const selEnd = restoreId && typeof active.selectionEnd === 'number' ? active.selectionEnd : null;

  nextRenderAnimate = false;
  render();

  if (restoreId) {
    const restored = document.getElementById(restoreId);
    if (restored) {
      restored.focus({ preventScroll: true });
      try {
        if (selStart !== null && typeof restored.setSelectionRange === 'function') {
          restored.setSelectionRange(selStart, selEnd ?? selStart);
        }
      } catch { /* ignore */ }
    }
  }
  window.scrollTo(scrollX, scrollY);
}

let searchDebounceTimer = null;

function bindSearchInput(selector, onValue, delayMs = 90) {
  document.querySelector(selector)?.addEventListener('input', (event) => {
    const input = event.currentTarget;
    const pos = input.selectionStart;
    onValue(input.value);
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = setTimeout(() => {
      searchDebounceTimer = null;
      const shouldRestore = document.activeElement === input || document.activeElement?.matches?.(selector);
      renderFast();
      if (shouldRestore) {
        const restored = document.querySelector(selector);
        if (restored) {
          restored.focus({ preventScroll: true });
          try {
            if (typeof pos === 'number') restored.setSelectionRange(pos, pos);
          } catch { /* ignore */ }
        }
      }
    }, delayMs);
  });
}

async function withSubmitBusy(form, fn, busyLabel = 'Guardando…') {
  if (!form || form.dataset.submitting === '1') return;
  form.dataset.submitting = '1';
  const btn = form.querySelector('button[type="submit"]');
  const labelEl = btn?.querySelector('span') || btn;
  const prevText = labelEl ? labelEl.textContent : '';
  if (btn) btn.disabled = true;
  if (labelEl) labelEl.textContent = busyLabel;
  try {
    return await fn();
  } finally {
    delete form.dataset.submitting;
    if (btn?.isConnected) btn.disabled = false;
    if (labelEl?.isConnected) labelEl.textContent = prevText;
  }
}

function syncDisclosureBulkButtons() {
  document.querySelectorAll('[data-toggle-all-disclosures]').forEach((btn) => {
    const prefix = btn.dataset.toggleAllDisclosures || '';
    const cards = [...document.querySelectorAll('details[data-disclosure-key]')].filter(
      (el) => String(el.dataset.disclosureKey || '').startsWith(prefix),
    );
    const allOpen = cards.length > 0 && cards.every((el) => el.open);
    btn.dataset.state = allOpen ? 'open' : 'closed';
    btn.innerHTML = `${icon('chevron')} <span>${allOpen ? 'Contraer todo' : 'Expandir todo'}</span>`;
    btn.setAttribute('aria-pressed', allOpen ? 'true' : 'false');
  });
}

function ensureDisclosureDelegation() {
  if (disclosureDelegatedBound || !app) return;
  disclosureDelegatedBound = true;
  app.addEventListener('toggle', (event) => {
    const target = event.target;
    if (!(target instanceof HTMLDetailsElement)) return;
    const key = target.dataset.disclosureKey;
    if (!key) return;
    disclosureState.set(key, target.open);
    syncDisclosureBulkButtons();
  requestAnimationFrame(() => { nextRenderAnimate = false; });
  }, true);

  app.addEventListener('click', (event) => {
    const pageBtn = event.target instanceof Element ? event.target.closest('[data-page-target]') : null;
    if (pageBtn && !pageBtn.disabled) {
      const [key, numStr] = String(pageBtn.dataset.pageTarget || '').split(':');
      const nextPage = Math.max(1, Number(numStr) || 1);
      if (key && key in listPages && listPages[key] !== nextPage) {
        listPages[key] = nextPage;
        renderFast();
      }
      return;
    }
    const btn = event.target instanceof Element ? event.target.closest('[data-toggle-all-disclosures]') : null;
    if (!btn) return;
    const prefix = btn.dataset.toggleAllDisclosures || '';
    const cards = [...document.querySelectorAll('details[data-disclosure-key]')].filter(
      (el) => String(el.dataset.disclosureKey || '').startsWith(prefix),
    );
    if (!cards.length) return;
    const nextOpen = !cards.every((el) => el.open);
    cards.forEach((el) => {
      el.open = nextOpen;
      disclosureState.set(el.dataset.disclosureKey, nextOpen);
    });
    syncDisclosureBulkButtons();
  requestAnimationFrame(() => { nextRenderAnimate = false; });
  });
}

function renderDisclosureCard({
  key,
  defaultOpen = false,
  suspended = false,
  editing = false,
  avatarHtml = '',
  titleHtml,
  subtitleHtml = '',
  bodyHtml,
}) {
  const openAttr = isDisclosureOpen(key, defaultOpen) ? ' open' : '';
  return `
    <details class="campaign-item disclosure-card ${suspended ? 'is-suspended' : ''} ${editing ? 'is-editing' : ''}" data-disclosure-key="${escapeHtml(key)}"${openAttr}>
      <summary class="disclosure-summary">
        <div class="disclosure-main">
          ${avatarHtml}
          <div class="campaign-row-copy">
            <div class="campaign-title-line">${titleHtml}</div>
            ${subtitleHtml ? `<span class="disclosure-sub">${subtitleHtml}</span>` : ''}
          </div>
        </div>
        <span class="disclosure-end">
          <span class="disclosure-hint" aria-hidden="true"></span>
          <span class="accordion-chevron" aria-hidden="true">${icon('chevron')}</span>
        </span>
      </summary>
      <div class="disclosure-body">
        ${bodyHtml}
      </div>
    </details>
  `;
}

const renderBulkDisclosureButton = (prefix) => (
  `<button class="team-filter-chip disclosure-bulk-btn" type="button" data-toggle-all-disclosures="${escapeHtml(prefix)}" aria-pressed="false">${icon('chevron')} <span>Expandir todo</span></button>`
);

function removeDialogAfterExit(dialog) {
  if (!dialog || !dialog.isConnected) return;
  if (prefersReducedMotion()) {
    dialog.remove();
    return;
  }
  dialog.dataset.closing = '1';
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    if (dialog.isConnected && !dialog.open) dialog.remove();
  };
  dialog.addEventListener('transitionend', (event) => {
    if (event.target === dialog && event.propertyName === 'opacity') cleanup();
  });
  setTimeout(cleanup, MOTION.modal + 60);
}

function closeFocusOverlay({ immediate = false } = {}) {
  const existing = overlayRoot?.querySelector('dialog.form-overlay-dialog:not([data-closing="1"])');
  document.body.classList.remove('overlay-open');
  activeOverlayClose = null;
  if (existing) {
    if (existing.open) {
      closingFocusOverlay = true;
      try {
        existing.close();
      } finally {
        closingFocusOverlay = false;
      }
    }
    if (immediate) existing.remove();
    else removeDialogAfterExit(existing);
  }
  if (pendingLiveSync) scheduleLiveSync(90);
}

function openFocusOverlay({ id, title, subtitle = '', badge = '', bodyHtml, onClose, maxWidth = 680 }) {
  if (!overlayRoot) return;
  activeOverlayClose = typeof onClose === 'function' ? onClose : closeFocusOverlay;

  const headHtml = `
    <div class="form-overlay-head">
      <div class="form-overlay-title">
        <h1 id="form-overlay-title">${escapeHtml(title)}</h1>
        ${subtitle ? `<p>${escapeHtml(subtitle)}</p>` : ''}
      </div>
      <div class="grouped-row-end form-overlay-meta">
        ${badge ? `<span class="pill pill-blue">${escapeHtml(badge)}</span>` : ''}
        <button class="form-overlay-close" type="button" id="form-overlay-close-btn" aria-label="Cerrar formulario">&times;</button>
      </div>
    </div>
  `;

  overlayRoot.querySelectorAll('dialog[data-closing="1"]').forEach((d) => d.remove());
  const existingDialog = overlayRoot.querySelector('dialog.form-overlay-dialog:not([data-closing="1"])');
  const isSameOverlay = Boolean(existingDialog && existingDialog.open && existingDialog.dataset.overlayId === String(id));

  if (isSameOverlay) {
    existingDialog.style.setProperty('--overlay-max', `${maxWidth}px`);
    const card = existingDialog.querySelector('.form-overlay-card');
    if (card) card.innerHTML = `${headHtml}${bodyHtml}`;
  } else {
    if (existingDialog) {
      closingFocusOverlay = true;
      try {
        if (existingDialog.open) existingDialog.close();
      } finally {
        closingFocusOverlay = false;
      }
      existingDialog.remove();
    }
    const dialog = document.createElement('dialog');
    dialog.className = 'form-overlay-dialog';
    dialog.dataset.overlayId = String(id);
    dialog.setAttribute('closedby', 'any');
    dialog.setAttribute('aria-labelledby', 'form-overlay-title');
    dialog.style.setProperty('--overlay-max', `${maxWidth}px`);
    dialog.innerHTML = `<div class="form-overlay-card">${headHtml}${bodyHtml}</div>`;
    overlayRoot.replaceChildren(dialog);

    dialog.addEventListener('close', () => {
      dialog.returnValue = '';
      if (closingFocusOverlay) return;
      const closeHandler = activeOverlayClose;
      activeOverlayClose = null;
      document.body.classList.remove('overlay-open');
      removeDialogAfterExit(dialog);
      if (closeHandler && closeHandler !== closeFocusOverlay) closeHandler();
      if (pendingLiveSync) scheduleLiveSync(90);
    });
    bindDialogLightDismissFallback(dialog);
    dialog.showModal();
  }

  document.body.classList.add('overlay-open');
  overlayRoot.querySelector('#form-overlay-close-btn')?.addEventListener('click', () => {
    const closeHandler = activeOverlayClose;
    if (!closeHandler) return;
    if (lastOverlaySharedOrigin?.sourceSelector) {
      const originSel = lastOverlaySharedOrigin.sourceSelector;
      const overlayTitle = overlayRoot.querySelector('#form-overlay-title');
      lastOverlaySharedOrigin = null;
      transitionView(() => {
        closeHandler();
      }, { sharedEl: overlayTitle, targetSelector: originSel, crossfade: false, mode: 'crossfade' });
      return;
    }
    closeHandler();
  });
  bindPasswordToggles();

  if (!isSameOverlay) {
    const activeDialog = overlayRoot.querySelector('dialog.form-overlay-dialog');
    const hasFocusedInside = activeDialog?.contains(document.activeElement) && document.activeElement !== activeDialog;
    if (!hasFocusedInside) {
      const firstField = overlayRoot.querySelector('.form-overlay-card [autofocus], .form-overlay-card input:not([type="hidden"]):not([disabled]), .form-overlay-card select:not([disabled]), .form-overlay-card textarea:not([disabled])');
      firstField?.focus();
    }
  }
}

const getColombiaCatalog = () => window.COLOMBIA_DIVIPOLA || {};
const getColombiaDepartments = () => Object.keys(getColombiaCatalog());
const getColombiaMunicipalities = (department) => {
  if (!department) return [];
  const catalog = getColombiaCatalog();
  if (catalog[department]) return catalog[department];
  const target = department.trim().toLocaleLowerCase('es-CO');
  const match = Object.keys(catalog).find((k) => k.toLocaleLowerCase('es-CO') === target);
  return match ? catalog[match] : [];
};
const accordionHead = (title, badgeHtml = '') => `<summary><span>${escapeHtml(title)}</span><span class="accordion-meta">${badgeHtml}<span class="accordion-chevron" aria-hidden="true">${icon('chevron')}</span></span></summary>`;

const prefersReducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const isStaticPreview = () => location.hostname.endsWith('github.io');

const icon = (name, cls = '') => {
  const paths = {
    arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    back: '<path d="M19 12H5m6 6-6-6 6-6"/>',
    shield: '<path d="M12 3 5 6v5c0 4.2 2.9 7.7 7 9 4.1-1.3 7-4.8 7-9V6l-7-3Z"/><path d="m9 12 2 2 4-4"/>',
    pin: '<path d="M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.5"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    lock: '<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
    check: '<path d="m5 12 4 4L19 6"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/>',
    grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
    activity: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
    globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.3 2.5 3.4 5.5 3.4 9s-1.1 6.5-3.4 9c-2.3-2.5-3.4-5.5-3.4-9S9.7 5.5 12 3Z"/>',
    people: '<path d="M16 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M10 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM20 8v6m3-3h-6"/>',
    logout: '<path d="M10 17l5-5-5-5m5 5H3"/><path d="M12 3h7a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-7"/>',
    menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
    list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
    target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.5"/>',
    calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/>',
    file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z"/><path d="M14 3v5h5"/>',
    chevron: '<path d="m6 9 6 6 6-6"/>',
    edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
    pause: '<rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/>',
    play: '<polygon points="6 4 20 12 6 20 6 4"/>',
    trash: '<path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M10 11v6M14 11v6"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
    eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
    eyeOff: '<path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c6.4 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.53 13.53 0 0 0 2 12s3.6 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><path d="m2 2 20 20"/>',
    user: '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  };
  return `<svg class="${cls}" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.info}</svg>`;
};

const escapeHtml = (value = '') => String(value).replace(/[&<>"'`]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' })[char]);
const UNSAFE_INPUT_CHARS_RE = /[\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069]/;
const hasUnsafeInputChars = (value = '') => typeof value !== 'string' || UNSAFE_INPUT_CHARS_RE.test(value);
const validateClientPassword = (value = '') => {
  if (typeof value !== 'string' || value.length < 12 || value.length > 128) {
    return 'Usa una contraseña de entre 12 y 128 caracteres.';
  }
  if (value.trim().length < 12 || hasUnsafeInputChars(value)) {
    return 'Usa una contraseña de al menos 12 caracteres válidos (sin solo espacios ni caracteres de control).';
  }
  return '';
};
const roleLabel = (role) => ({
  global_admin: 'Admin global',
  candidate: 'Candidato',
  chief: 'Jefe de campaña',
  coordinator: 'Coordinador',
  leader: 'Líder',
  witness: 'Testigo',
}[role] || role);
const PERSON_NAME_FIELDS = new Set([
  'displayName',
  'candidateName',
  'fullName',
  'display_name',
  'candidate_name',
  'leaderName',
  'coordinatorName',
  'witnessName',
]);

function formatPersonName(value = '') {
  return String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .split(' ')
    .filter(Boolean)
    .map((word) => word.replace(/(^|[-'])(\p{L})(\p{L}*)/gu, (_, sep, first, rest) =>
      `${sep}${first.toLocaleUpperCase('es-CO')}${rest.toLocaleLowerCase('es-CO')}`
    ))
    .join(' ');
}

function normalizePersonNamesInTree(node) {
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node)) {
    for (const item of node) normalizePersonNamesInTree(item);
    return node;
  }
  for (const key of Object.keys(node)) {
    const val = node[key];
    if (typeof val === 'string' && PERSON_NAME_FIELDS.has(key)) {
      node[key] = formatPersonName(val);
    } else if (val && typeof val === 'object') {
      normalizePersonNamesInTree(val);
    }
  }
  return node;
}

const initials = (name = '') => formatPersonName(name).split(/\s+/).slice(0, 2).map((part) => part[0]?.toLocaleUpperCase('es-CO') || '').join('') || 'R';

function showToast(message) {
  toast.textContent = message;
  toast.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('visible'), 3400);
}

async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  const isMutation = Boolean(options.method && options.method !== 'GET');
  if (state?.csrf && isMutation) headers['X-CSRF-Token'] = state.csrf;
  if (isMutation) suppressLiveUntil = Date.now() + 500;
  const response = await fetch(path, { ...options, headers, credentials: 'same-origin', cache: 'no-store' });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const err = new Error(body.error || 'No se pudo completar la acción.');
    err.data = body;
    err.status = response.status;
    if (
      response.status === 401
      && state?.user
      && !sessionExpiredLock
      && !path.startsWith('/api/login')
      && !path.startsWith('/api/change-password')
      && !path.startsWith('/api/logout')
    ) {
      forceClientSessionClose({ reason: 'expired', broadcast: true });
    }
    throw err;
  }
  return body;
}

const isEditingActiveForm = () => {
  if (document.body.classList.contains('overlay-open')) return true;
  if (document.querySelector('dialog[open]')) return true;
  const active = document.activeElement;
  if (!active || !['INPUT', 'SELECT', 'TEXTAREA'].includes(active.tagName || '')) return false;
  return Boolean(active.closest('form'));
};

function updateLivePillDom() {
  const pill = document.querySelector('#live-status-pill');
  if (!pill) return;
  pill.dataset.status = liveStatus;
  pill.classList.toggle('is-updated', livePulseActive);
  const label = livePulseActive
    ? 'Actualizado'
    : (liveStatus === 'live'
      ? 'En vivo'
      : liveStatus === 'reconnecting'
        ? 'Reconectando'
        : liveStatus === 'offline'
          ? 'Sin conexión'
          : 'Conectando');
  pill.setAttribute('aria-label', `Estado de sincronización: ${label}`);
  const textEl = pill.querySelector('.live-label');
  if (textEl) textEl.textContent = label;
}

function pulseLivePill() {
  livePulseActive = true;
  updateLivePillDom();
  clearTimeout(livePulseTimer);
  livePulseTimer = setTimeout(() => {
    livePulseActive = false;
    updateLivePillDom();
  }, 1600);
}

function stopIdleMonitor() {
  clearInterval(idleMonitorTimer);
  idleMonitorTimer = null;
  idleWarned = false;
}

function broadcastSessionEvent(type, extra = {}) {
  const payload = { type, ts: Date.now(), userId: state?.user?.id || null, ...extra };
  try {
    sessionBroadcastChannel?.postMessage(payload);
  } catch { /* noop */ }
  try {
    localStorage.setItem(SESSION_SYNC_STORAGE_KEY, JSON.stringify({ ...payload, nonce: Math.random() }));
  } catch { /* noop */ }
}

function handleCrossTabSessionEvent(msg) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'logout' || msg.type === 'expired') {
    if (state?.user) {
      forceClientSessionClose({ reason: msg.type === 'expired' ? 'expired' : 'logout', broadcast: false });
    }
    return;
  }
  if (msg.type === 'activity' && state?.user && !sessionExpiredLock) {
    if (msg.userId && state.user.id && Number(msg.userId) !== Number(state.user.id)) return;
    if (Date.now() - lastUserActivityAt >= idleTimeoutMs) return;
    const incomingTs = Number(msg.ts) || 0;
    if (incomingTs > lastUserActivityAt) {
      lastUserActivityAt = incomingTs;
      idleWarned = false;
    }
  }
}

function ensureSessionSyncChannel() {
  if (sessionBroadcastChannel || typeof window === 'undefined') return;
  if (typeof BroadcastChannel === 'function') {
    try {
      sessionBroadcastChannel = new BroadcastChannel('red-electoral-session');
      sessionBroadcastChannel.addEventListener('message', (event) => handleCrossTabSessionEvent(event.data));
    } catch { /* noop */ }
  }
  window.addEventListener('storage', (event) => {
    if (event.key !== SESSION_SYNC_STORAGE_KEY || !event.newValue) return;
    try {
      handleCrossTabSessionEvent(JSON.parse(event.newValue));
    } catch { /* noop */ }
  });
}

function applyServerSessionMeta(meta) {
  if (!meta || typeof meta !== 'object') return;
  if (Number(meta.idleTimeoutMs) > 0) idleTimeoutMs = Number(meta.idleTimeoutMs);
  if (typeof meta.idleRemainingMs === 'number' && Number.isFinite(meta.idleRemainingMs)) {
    const serverLastActive = Date.now() - Math.max(0, idleTimeoutMs - meta.idleRemainingMs);
    if (meta.idleRemainingMs <= 0) {
      forceClientSessionClose({ reason: 'expired', broadcast: true });
      return;
    }
    lastUserActivityAt = Math.min(lastUserActivityAt, serverLastActive);
  }
}

async function pingServerActivity() {
  if (!state?.user || sessionExpiredLock || isStaticPreview()) return;
  if (Date.now() - lastUserActivityAt >= idleTimeoutMs) return;
  lastActivityPingAt = Date.now();
  try {
    const res = await fetch('/api/session/activity', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(state?.csrf ? { 'X-CSRF-Token': state.csrf } : {}),
      },
      credentials: 'same-origin',
      cache: 'no-store',
      body: '{}',
    });
    if (res.status === 401) {
      forceClientSessionClose({ reason: 'expired', broadcast: true });
    }
  } catch {
    // Transient network error; next verifySessionAndSync checks server truth
  }
}

function recordRealUserActivity(kind = 'interaction') {
  if (!state?.user || sessionExpiredLock || isStaticPreview()) return;
  const now = Date.now();
  if (kind === 'mousemove') {
    if (now - lastMouseMoveAt < 2000) return;
    lastMouseMoveAt = now;
  }
  if (idleTimeoutMs > 0 && now - lastUserActivityAt >= idleTimeoutMs) {
    forceClientSessionClose({ reason: 'expired', broadcast: true });
    return;
  }
  lastUserActivityAt = now;
  idleWarned = false;
  if (livePollConsecutiveIdle > 0) livePollConsecutiveIdle = 0;
  broadcastSessionEvent('activity', { ts: now });
  if (now - lastActivityPingAt >= ACTIVITY_PING_INTERVAL_MS) {
    pingServerActivity();
  }
}

function bindIdleActivityListeners() {
  ensureSessionSyncChannel();
  if (idleListenersBound || typeof document === 'undefined') return;
  idleListenersBound = true;
  for (const evName of ['pointerdown', 'keydown', 'touchstart', 'wheel', 'scroll']) {
    document.addEventListener(evName, () => recordRealUserActivity(evName), { passive: true, capture: true });
  }
  document.addEventListener('mousemove', () => recordRealUserActivity('mousemove'), { passive: true });
}

function startIdleMonitor() {
  bindIdleActivityListeners();
  stopIdleMonitor();
  if (!state?.user || isStaticPreview()) return;
  idleMonitorTimer = setInterval(() => {
    if (!state?.user || sessionExpiredLock || idleTimeoutMs <= 0) return;
    const remaining = idleTimeoutMs - (Date.now() - lastUserActivityAt);
    if (remaining <= 0) {
      forceClientSessionClose({ reason: 'expired', broadcast: true });
      return;
    }
    if (remaining <= IDLE_WARNING_MS && !idleWarned) {
      idleWarned = true;
      showToast('Tu sesión se cerrará en 60 segundos por inactividad. Interactúa para continuar.');
    }
  }, 1000);
}

async function forceClientSessionClose({ reason = 'expired', broadcast = true } = {}) {
  if (sessionExpiredLock && !state?.user) return;
  const hadUser = Boolean(state?.user);
  const csrfToken = state?.csrf || '';
  sessionExpiredLock = true;
  stopIdleMonitor();
  disconnectLiveEvents();
  if (broadcast) broadcastSessionEvent(reason === 'expired' ? 'expired' : 'logout');
  state = { user: null, csrf: null, campaign: null };
  lastSyncSignature = '';
  lastLiveEventSeq = 0;
  resetSessionUiState();
  if (hadUser && !isStaticPreview()) {
    try {
      await fetch('/api/logout', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}),
        },
        credentials: 'same-origin',
        cache: 'no-store',
        body: '{}',
      });
    } catch { /* noop */ }
  }
  if (!isStaticPreview()) {
    history.replaceState({}, '', reason === 'expired' ? '/?acceso=1' : '/');
  }
  render();
  if (reason === 'expired') {
    showToast('Tu sesión se cerró automáticamente por inactividad.');
  } else if (reason === 'logout') {
    showToast('Sesión cerrada');
  }
}

function disconnectLiveEvents() {
  clearTimeout(liveSyncTimer);
  clearTimeout(livePulseTimer);
  clearInterval(liveFallbackTimer);
  clearInterval(liveSessionTimer);
  clearTimeout(livePollTimer);
  clearInterval(livePollTimer);
  liveSyncTimer = null;
  livePulseTimer = null;
  liveFallbackTimer = null;
  liveSessionTimer = null;
  livePollTimer = null;
  verifySessionInFlight = null;
  livePollConsecutiveIdle = 0;
  livePollErrorStreak = 0;
  livePollRetryAfterMs = 0;
  livePulseActive = false;
  liveHasConnected = false;
  liveStatelessMode = false;
  pendingLiveSync = false;
  lastLiveKey = '';
  liveStatus = 'idle';
  if (liveEventSource) {
    try { liveEventSource.close(); } catch { /* noop */ }
    liveEventSource = null;
  }
  updateLivePillDom();
}

function bindLiveLifecycleListeners() {
  if (liveLifecycleBound) return;
  liveLifecycleBound = true;
  document.addEventListener('focusout', () => {
    setTimeout(() => {
      if (pendingLiveSync && !isEditingActiveForm()) scheduleLiveSync(80);
    }, 30);
  });
  const resumeSync = () => {
    if (document.hidden || !state?.user || state.user.mustChangePassword || sessionExpiredLock || isStaticPreview()) return;
    if (!navigator.onLine) {
      liveStatus = 'offline';
      updateLivePillDom();
      return;
    }
    // Always verify session validity on return BEFORE allowing activity renewals
    verifySessionAndSync({ showPulse: false });
    connectLiveEvents();
  };
  document.addEventListener('visibilitychange', resumeSync);
  window.addEventListener('focus', resumeSync);
  window.addEventListener('online', () => {
    if (!state?.user || sessionExpiredLock || isStaticPreview()) return;
    liveStatus = 'reconnecting';
    updateLivePillDom();
    verifySessionAndSync({ showPulse: false });
    connectLiveEvents();
  });
  window.addEventListener('offline', () => {
    if (!state?.user || isStaticPreview()) return;
    liveStatus = 'offline';
    updateLivePillDom();
  });
}

function computeStatelessPollDelayMs() {
  if (livePollErrorStreak > 0) {
    return Math.min(60_000, Math.max(livePollRetryAfterMs, 5000 * (2 ** livePollErrorStreak)));
  }
  const idleMs = Date.now() - lastUserActivityAt;
  if (idleMs > 60_000 && livePollConsecutiveIdle >= 3) {
    return 15_000;
  }
  return 5_000;
}

function scheduleStatelessPoll() {
  clearTimeout(livePollTimer);
  if (!liveStatelessMode || !state?.user || state.user.mustChangePassword || sessionExpiredLock || isStaticPreview()) {
    livePollTimer = null;
    return;
  }
  const delay = computeStatelessPollDelayMs();
  livePollTimer = setTimeout(async () => {
    livePollTimer = null;
    if (!liveStatelessMode || !state?.user || state.user.mustChangePassword || sessionExpiredLock || isStaticPreview()) return;
    if (!document.hidden) {
      await verifySessionAndSync({ showPulse: true });
    }
    scheduleStatelessPoll();
  }, delay);
}

async function verifySessionAndSync({ showPulse = false, forceState = false } = {}) {
  if (!state?.user || sessionExpiredLock || isStaticPreview()) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    liveStatus = 'offline';
    updateLivePillDom();
    return;
  }
  if (verifySessionInFlight && !forceState) return verifySessionInFlight;
  const seq = ++liveSyncSeq;
  const task = (async () => {
    try {
      const query = !forceState && lastSyncSignature ? `?since=${encodeURIComponent(lastSyncSignature)}` : '';
      const response = await fetch(`/api/session/check${query}`, {
        method: 'GET',
        headers: { 'X-Red-Sync': 'background' },
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (seq < latestAppliedSyncSeq) return;
      if (response.status === 401) {
        forceClientSessionClose({ reason: 'expired', broadcast: true });
        return;
      }
      if (!response.ok) {
        if (response.status === 429 || response.status >= 500) {
          livePollErrorStreak = Math.min(livePollErrorStreak + 1, 5);
          const ra = response.headers?.get?.('retry-after');
          const raSec = ra !== null && ra !== undefined && ra !== '' ? Number(ra) : NaN;
          if (Number.isFinite(raSec) && raSec > 0) {
            livePollRetryAfterMs = Math.min(60_000, Math.max(5000, raSec * 1000));
          }
        }
        liveStatus = navigator.onLine ? 'reconnecting' : 'offline';
        updateLivePillDom();
        return;
      }
      const data = await response.json().catch(() => ({}));
      if (seq < latestAppliedSyncSeq) return;
      if (!data?.valid || !data?.dbConnected) {
        livePollErrorStreak = Math.min(livePollErrorStreak + 1, 5);
        liveStatus = navigator.onLine ? 'reconnecting' : 'offline';
        updateLivePillDom();
        return;
      }
      latestAppliedSyncSeq = seq;
      livePollErrorStreak = 0;
      livePollRetryAfterMs = 0;
      applyServerSessionMeta(data);
      if (sessionExpiredLock || !state?.user) return;
      liveStatus = 'live';
      updateLivePillDom();
      if (data.syncSignature) lastSyncSignature = data.syncSignature;
      if (data.changed && data.state) {
        livePollConsecutiveIdle = 0;
        if (isEditingActiveForm()) {
          state = data.state;
          pendingLiveSync = true;
          return;
        }
        state = data.state;
        renderFast();
        if (showPulse) pulseLivePill();
      } else {
        livePollConsecutiveIdle += 1;
      }
    } catch {
      if (seq < latestAppliedSyncSeq) return;
      livePollErrorStreak = Math.min(livePollErrorStreak + 1, 5);
      liveStatus = (typeof navigator !== 'undefined' && navigator.onLine === false) ? 'offline' : 'reconnecting';
      updateLivePillDom();
    } finally {
      if (verifySessionInFlight === task) verifySessionInFlight = null;
    }
  })();
  verifySessionInFlight = task;
  return task;
}

function scheduleLiveSync(delay = 140, { showPulse = true } = {}) {
  clearTimeout(liveSyncTimer);
  if (!state?.user || state.user.mustChangePassword || sessionExpiredLock || isStaticPreview()) return;
  if (isEditingActiveForm()) {
    pendingLiveSync = true;
    return;
  }
  liveSyncTimer = setTimeout(async () => {
    if (liveSyncInFlight || isEditingActiveForm()) {
      pendingLiveSync = true;
      return;
    }
    liveSyncInFlight = true;
    pendingLiveSync = false;
    try {
      await verifySessionAndSync({ showPulse });
    } finally {
      liveSyncInFlight = false;
      if (pendingLiveSync && !isEditingActiveForm()) scheduleLiveSync(100, { showPulse });
    }
  }, delay);
}

function connectLiveEvents() {
  bindLiveLifecycleListeners();
  if (!state?.user || state.user.mustChangePassword || sessionExpiredLock || isStaticPreview() || typeof EventSource !== 'function') {
    disconnectLiveEvents();
    return;
  }
  const key = `${state.user.id || ''}:${state.user.role || ''}:${state.campaign?.id || ''}`;
  if (
    lastLiveKey === key
    && ((liveEventSource && liveEventSource.readyState !== EventSource.CLOSED) || (liveStatelessMode && livePollTimer))
  ) {
    updateLivePillDom();
    return;
  }
  disconnectLiveEvents();
  lastLiveKey = key;
  liveStatus = (typeof navigator !== 'undefined' && navigator.onLine === false) ? 'offline' : 'connecting';
  updateLivePillDom();
  const es = new EventSource('/api/events');
  liveEventSource = es;
  es.addEventListener('ready', (event) => {
    if (liveEventSource !== es) return;
    let payload = {};
    try { payload = JSON.parse(event.data || '{}'); } catch { payload = {}; }
    if (payload.stateless) {
      liveStatelessMode = true;
      try { es.close(); } catch { /* noop */ }
      liveEventSource = null;
      verifySessionAndSync({ showPulse: false }).finally(() => {
        scheduleStatelessPoll();
      });
      return;
    }
    const isReconnect = liveHasConnected;
    liveHasConnected = true;
    liveStatus = 'live';
    updateLivePillDom();
    if (isReconnect) {
      verifySessionAndSync({ showPulse: false });
    }
  });
  es.addEventListener('update', (event) => {
    if (liveEventSource !== es) return;
    let payload = {};
    try { payload = JSON.parse(event.data || '{}'); } catch { payload = {}; }
    if (payload.seq && Number(payload.seq) <= lastLiveEventSeq) return;
    if (payload.seq) lastLiveEventSeq = Number(payload.seq);
    liveHasConnected = true;
    liveStatus = 'live';
    updateLivePillDom();
    if (Date.now() < suppressLiveUntil) return;
    scheduleLiveSync(100, { showPulse: true });
  });
  es.addEventListener('error', () => {
    if (liveEventSource !== es) return;
    liveStatus = (typeof navigator !== 'undefined' && navigator.onLine === false)
      ? 'offline'
      : (es.readyState === EventSource.CLOSED ? 'idle' : 'reconnecting');
    updateLivePillDom();
    verifySessionAndSync({ showPulse: false });
  });
  liveSessionTimer = setInterval(() => {
    if (liveStatelessMode) return;
    if (document.hidden || !state?.user || state.user.mustChangePassword || sessionExpiredLock || isStaticPreview()) return;
    verifySessionAndSync({ showPulse: false });
  }, 30000);
  liveFallbackTimer = setInterval(() => {
    if (document.hidden || !state?.user || state.user.mustChangePassword || sessionExpiredLock || isStaticPreview()) return;
    if (liveStatus !== 'live' && !liveStatelessMode) verifySessionAndSync({ showPulse: false });
  }, 12000);
}

async function refreshState() {
  const fresh = normalizePersonNamesInTree(await api('/api/state'));
  state = fresh;
  if (fresh?.user) {
    sessionExpiredLock = false;
    lastSyncSignature = fresh.syncSignature || '';
    lastUserActivityAt = Date.now();
    lastActivityPingAt = Date.now();
    applyServerSessionMeta(fresh.sessionMeta);
    if (!sessionExpiredLock) startIdleMonitor();
  } else {
    lastSyncSignature = '';
    stopIdleMonitor();
    disconnectLiveEvents();
  }
  render();
}

/* Navegación por rol */
function getRoleNavItems() {
  const role = state?.user?.role;
  const teamCount = state?.team?.length ?? null;
  const muniCount = state?.territories?.municipalities?.length ?? null;

  const supSummary = state?.supportersSummary || { eligible: 0, verified: 0, voted: 0 };
  const sweepBadge = `${supSummary.voted ?? 0}/${supSummary.verified ?? 0}`;

  const stationsCount = (state?.pollingStations || []).length;
  const witnessesTotal = (state?.team || []).filter((m) => m.role === 'witness').length;
  const coordWitnessCount = (state?.witnessAssignments || []).length;

  if (role === 'global_admin') {
    const totalUsers = state?.systemOverview?.counts?.totalUsers ?? null;
    const apiReady = Boolean(state?.apiConfig?.baseUrl);
    return [
      { id: 'dashboard', label: 'Dashboard', icon: 'grid', live: true },
      { id: 'campaign', label: 'Campaña', icon: 'globe', live: true },
      { id: 'users', label: 'Usuarios y contraseñas', icon: 'people', live: true, badge: totalUsers !== null ? String(totalUsers) : null },
      { id: 'api-config', label: 'Conexión API', icon: 'shield', live: true, badge: apiReady ? 'Lista' : null },
      { id: 'api-usage', label: 'Uso de la API', icon: 'target', live: true },
      { id: 'doc-lookup', label: 'Consulta de documento', icon: 'search', live: true },
    ];
  }
  if (role === 'candidate') {
    if (!state.campaign) {
      return [
        { id: 'setup', label: 'Configuración inicial', icon: 'grid', live: true },
        { id: 'team', label: 'Equipo y roles', icon: 'people', live: false, badge: 'Pronto', description: 'Crea el jefe de campaña, coordinadores, líderes y testigos al definir el territorio.' },
        { id: 'territories', label: 'Territorios', icon: 'pin', live: false, badge: 'Pronto', description: 'Disponible al completar el alcance territorial de la campaña.' },
        { id: 'supporters', label: 'Simpatizantes', icon: 'list', live: false, badge: 'Pronto', description: 'Consulta y corrige los simpatizantes registrados en toda la campaña.' },
        { id: 'goals', label: 'Metas', icon: 'target', live: false, badge: 'Pronto', description: 'Supervisa el avance de metas por coordinador y líder.' },
        { id: 'sweep', label: 'Barrido electoral', icon: 'check', live: false, badge: 'Pronto', description: 'Marca votantes verificados y consulta el conteo automático por mesa.' },
        { id: 'audit', label: 'Auditoría y reportes', icon: 'file', live: false, badge: 'Pronto', description: 'Revisa el resumen ejecutivo, la auditoría de cambios y descarga reportes.' },
      ];
    }
    const totalPeople = (teamCount || 0) + (state?.chief ? 1 : 0);
    const eligibleSupporters = supSummary.eligible ?? 0;
    const totalTeamTarget = Number(state?.chief?.goalTarget || 0) + (state?.team || []).reduce((sum, m) => sum + Number(m.goalTarget || 0), 0);
    const goalsPctBadge = totalTeamTarget > 0 ? `${Math.round((eligibleSupporters / totalTeamTarget) * 100)}%` : String(eligibleSupporters);
    const auditCount = (state?.auditLogs || []).length;
    return [
      { id: 'resumen', label: 'Resumen', icon: 'grid', live: true },
      { id: 'team', label: 'Equipo y roles', icon: 'people', live: true, badge: String(totalPeople) },
      { id: 'territories', label: 'Territorios', icon: 'pin', live: true, badge: muniCount !== null ? String(muniCount) : null },
      { id: 'stations', label: 'Puestos y mesas', icon: 'globe', live: true, badge: String(stationsCount) },
      { id: 'supporters', label: 'Simpatizantes', icon: 'list', live: true, badge: String(eligibleSupporters) },
      { id: 'doc-lookup', label: 'Consulta de documento', icon: 'search', live: true },
      { id: 'goals', label: 'Metas', icon: 'target', live: true, badge: goalsPctBadge },
      { id: 'witnesses', label: 'Testigos', icon: 'shield', live: true, badge: String(witnessesTotal) },
      { id: 'sweep', label: 'Barrido electoral', icon: 'check', live: true, badge: sweepBadge },
      { id: 'audit', label: 'Auditoría y reportes', icon: 'file', live: true, badge: String(auditCount) },
    ];
  }
  if (role === 'chief') {
    const eligibleSupporters = supSummary.eligible ?? 0;
    const totalTeamTarget = (state?.team || []).reduce((sum, m) => sum + Number(m.goalTarget || 0), 0);
    const goalsPctBadge = totalTeamTarget > 0 ? `${Math.round((eligibleSupporters / totalTeamTarget) * 100)}%` : String(eligibleSupporters);
    const auditCount = (state?.auditLogs || []).length;
    return [
      { id: 'team', label: 'Equipo y cuentas', icon: 'people', live: true, badge: teamCount !== null ? String(teamCount) : null },
      { id: 'territories', label: 'Territorios', icon: 'pin', live: true, badge: muniCount !== null ? String(muniCount) : null },
      { id: 'stations', label: 'Puestos y mesas', icon: 'globe', live: true, badge: String(stationsCount) },
      { id: 'supporters', label: 'Simpatizantes', icon: 'list', live: true, badge: String(eligibleSupporters) },
      { id: 'doc-lookup', label: 'Consulta de documento', icon: 'search', live: true },
      { id: 'goals', label: 'Metas', icon: 'target', live: true, badge: goalsPctBadge },
      { id: 'sweep', label: 'Barrido electoral', icon: 'check', live: true, badge: sweepBadge },
      { id: 'witnesses', label: 'Testigos', icon: 'shield', live: true, badge: String(witnessesTotal) },
      { id: 'audit', label: 'Auditoría y reportes', icon: 'file', live: true, badge: String(auditCount) },
    ];
  }
  if (role === 'coordinator') {
    const eligibleSupporters = supSummary.eligible ?? 0;
    const coordTarget = Number(state?.user?.goalTarget || 0);
    const goalsPctBadge = coordTarget > 0 ? `${Math.round((eligibleSupporters / coordTarget) * 100)}%` : String(eligibleSupporters);
    return [
      { id: 'zone', label: 'Mi municipio y líderes', icon: 'pin', live: true },
      { id: 'supporters', label: 'Simpatizantes', icon: 'list', live: true, badge: String(eligibleSupporters) },
      { id: 'doc-lookup', label: 'Consulta de documento', icon: 'search', live: true },
      { id: 'goals', label: 'Metas de zona', icon: 'target', live: true, badge: goalsPctBadge },
      { id: 'witnesses', label: 'Testigos', icon: 'shield', live: true, badge: String(coordWitnessCount) },
      { id: 'sweep', label: 'Barrido electoral', icon: 'check', live: true, badge: sweepBadge },
      { id: 'reports', label: 'Reportes de zona', icon: 'file', live: true, badge: String(eligibleSupporters) },
    ];
  }
  if (role === 'leader') {
    const eligibleSupporters = supSummary.eligible ?? 0;
    const myTarget = Number(state?.user?.goalTarget || 0);
    const goalsPctBadge = myTarget > 0 ? `${Math.round((eligibleSupporters / myTarget) * 100)}%` : String(eligibleSupporters);
    return [
      { id: 'territory', label: 'Mi territorio', icon: 'pin', live: true },
      { id: 'supporters', label: 'Simpatizantes', icon: 'list', live: true, badge: String(eligibleSupporters) },
      { id: 'doc-lookup', label: 'Consulta de documento', icon: 'search', live: true },
      { id: 'goals', label: 'Mi meta', icon: 'target', live: true, badge: goalsPctBadge },
      { id: 'sweep', label: 'Barrido electoral', icon: 'check', live: true, badge: sweepBadge },
    ];
  }
  return [
    { id: 'mesa', label: 'Mi mesa asignada', icon: 'pin', live: true },
    { id: 'sweep', label: 'Lista y barrido', icon: 'check', live: true, badge: sweepBadge },
  ];
}

/* Sistema global de movimiento: Crossfade, Shared Element y Magnification */
const MOTION = Object.freeze({
  micro: 180,
  hover: 220,
  blur: 400,
  modal: 400,
  crossfade: 450,
  nav: 500,
  shared: 600,
  dockMaxScale: 1.18,
  dockRadius: 124,
  dockStiffness: 0.22,
  dockDamping: 0.72,
});
const magnifiedNavs = new WeakSet();
let activeVtToken = 0;
let activeViewTransition = null;
let lastNavSharedOrigin = null;
let lastOverlaySharedOrigin = null;

function describeCardTitleSelector(triggerEl) {
  if (!triggerEl) return null;
  const disclosure = triggerEl.closest('[data-disclosure-key]');
  if (disclosure?.dataset?.disclosureKey) {
    return `[data-disclosure-key="${CSS.escape(disclosure.dataset.disclosureKey)}"] .campaign-title-line strong`;
  }
  const adminJump = triggerEl.closest('[data-admin-jump]');
  if (adminJump?.dataset?.adminJump) {
    return `[data-admin-jump="${CSS.escape(adminJump.dataset.adminJump)}"]`;
  }
  const jumpTab = triggerEl.closest('[data-jump-tab]');
  if (jumpTab?.dataset?.jumpTab) {
    return `[data-jump-tab="${CSS.escape(jumpTab.dataset.jumpTab)}"]`;
  }
  return null;
}

function findCardTitleElement(triggerEl) {
  if (!triggerEl) return null;
  const card = triggerEl.closest('.metric-pill, .disclosure-card, .role-guide-card, .glass-card, .grouped-row');
  if (!card) return null;
  const selectors = [
    '.campaign-title-line strong',
    '.grouped-row-copy strong',
    '.role-guide-top strong',
    'h2',
    'h3',
    ':scope > span',
    'strong',
  ];
  for (const sel of selectors) {
    const el = card.querySelector(sel);
    if (el && el.getBoundingClientRect().width > 0) return el;
  }
  return null;
}

function clearSharedViewTransitionTags() {
  document.querySelectorAll('[data-vt-shared]').forEach((el) => {
    el.style.viewTransitionName = '';
    delete el.dataset.vtShared;
  });
}

function finishViewTransitionState(token) {
  if (token !== activeVtToken) return;
  activeViewTransition = null;
  clearSharedViewTransitionTags();
  delete document.documentElement.dataset.vtMode;
  document.body.classList.remove('is-view-transitioning');
}

function triggerShellCrossfadeFallback(durationMs = MOTION.crossfade) {
  const shell = document.querySelector('.shell-content');
  if (!shell || prefersReducedMotion()) return;
  shell.classList.remove('is-crossfading');
  void shell.offsetWidth;
  shell.classList.add('is-crossfading');
  const clear = () => shell.classList.remove('is-crossfading');
  shell.addEventListener('animationend', clear, { once: true });
  setTimeout(clear, durationMs + 40);
}

function transitionView(updateFn, {
  sharedEl = null,
  targetSelector = '.page-intro h1',
  crossfade = true,
  mode = 'crossfade',
  returnOrigin = null,
} = {}) {
  const token = ++activeVtToken;
  if (activeViewTransition) {
    try { activeViewTransition.skipTransition?.(); } catch { /* noop */ }
    activeViewTransition = null;
  }
  clearSharedViewTransitionTags();
  if (returnOrigin) {
    if (returnOrigin.type === 'nav') lastNavSharedOrigin = returnOrigin;
    else if (returnOrigin.type === 'overlay') lastOverlaySharedOrigin = returnOrigin;
  }
  if (prefersReducedMotion() || typeof document.startViewTransition !== 'function') {
    updateFn();
    if (crossfade) triggerShellCrossfadeFallback(mode === 'nav' ? MOTION.nav : MOTION.crossfade);
    return;
  }
  document.documentElement.dataset.vtMode = mode;
  document.body.classList.add('is-view-transitioning');
  const hasShared = Boolean(sharedEl && sharedEl.isConnected && sharedEl.getBoundingClientRect().width > 0);
  if (hasShared) {
    sharedEl.style.viewTransitionName = 'shared-card-title';
    sharedEl.dataset.vtShared = '1';
  }
  try {
    const vt = document.startViewTransition(() => {
      if (hasShared && sharedEl.isConnected) {
        sharedEl.style.viewTransitionName = '';
        delete sharedEl.dataset.vtShared;
      }
      if (crossfade && document.querySelector('.shell-content')) {
        nextRenderAnimate = false;
      }
      updateFn();
      if (hasShared && targetSelector) {
        const matched = document.querySelector(targetSelector);
        const targetEl = matched && targetSelector.startsWith('[data-')
          ? (findCardTitleElement(matched) || matched)
          : matched;
        if (targetEl && targetEl.getBoundingClientRect().width > 0) {
          targetEl.style.viewTransitionName = 'shared-card-title';
          targetEl.dataset.vtShared = '1';
        }
      }
    });
    activeViewTransition = vt;
    vt.ready?.catch(() => {});
    vt.finished?.catch(() => {}).finally(() => finishViewTransitionState(token));
  } catch {
    finishViewTransitionState(token);
    updateFn();
    if (crossfade) triggerShellCrossfadeFallback(mode === 'nav' ? MOTION.nav : MOTION.crossfade);
  }
}

function bindSidebarMagnification(navEl) {
  if (!navEl || magnifiedNavs.has(navEl) || prefersReducedMotion()) return;
  magnifiedNavs.add(navEl);
  const physics = new WeakMap();
  let rafId = 0;
  let lastTime = 0;

  const getItemState = (item) => {
    let st = physics.get(item);
    if (!st) {
      st = { current: 0, velocity: 0, target: 0, lastWritten: '' };
      physics.set(item, st);
    }
    return st;
  };

  const step = (now) => {
    const dt = lastTime ? Math.min(32, now - lastTime) / 16.667 : 1;
    lastTime = now;
    const items = navEl.querySelectorAll('.sidebar-item');
    let moving = false;

    for (const item of items) {
      const st = getItemState(item);
      const force = (st.target - st.current) * MOTION.dockStiffness * dt;
      st.velocity = (st.velocity + force) * Math.pow(MOTION.dockDamping, dt);
      st.current += st.velocity * dt;

      if (Math.abs(st.target - st.current) < 0.001 && Math.abs(st.velocity) < 0.001) {
        st.current = st.target;
        st.velocity = 0;
      } else {
        moving = true;
      }

      const formatted = st.current <= 0.0005 ? '0' : Math.min(1, st.current).toFixed(4);
      if (formatted !== st.lastWritten) {
        st.lastWritten = formatted;
        item.style.setProperty('--mag', formatted);
      }
    }

    if (moving) {
      rafId = requestAnimationFrame(step);
    } else {
      rafId = 0;
      lastTime = 0;
      if (!navEl.matches(':hover')) navEl.classList.remove('is-magnifying');
    }
  };

  const startLoop = () => {
    if (!rafId) {
      lastTime = 0;
      rafId = requestAnimationFrame(step);
    }
  };

  navEl.addEventListener('pointermove', (event) => {
    if (event.pointerType === 'touch') return;
    navEl.classList.add('is-magnifying');
    const pointerY = event.clientY;
    navEl.querySelectorAll('.sidebar-item').forEach((item) => {
      const rect = item.getBoundingClientRect();
      const cy = rect.top + rect.height / 2;
      const dist = Math.abs(pointerY - cy);
      const t = dist < MOTION.dockRadius ? Math.cos((dist / MOTION.dockRadius) * (Math.PI / 2)) : 0;
      getItemState(item).target = t * t;
    });
    startLoop();
  }, { passive: true });

  navEl.addEventListener('pointerleave', () => {
    navEl.querySelectorAll('.sidebar-item').forEach((item) => {
      getItemState(item).target = 0;
    });
    startLoop();
  });
}

function bindScrollReveals() {
  const els = document.querySelectorAll('[data-reveal]');
  if (!els.length) return;
  if (prefersReducedMotion() || !('IntersectionObserver' in window)) {
    els.forEach((el) => el.classList.add('is-visible'));
    return;
  }
  const io = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting) {
        entry.target.classList.add('is-visible');
        io.unobserve(entry.target);
      }
    }
  }, { threshold: 0.12, rootMargin: '0px 0px -24px 0px' });
  els.forEach((el) => io.observe(el));
}

function animateCounters() {
  if (prefersReducedMotion() || !nextRenderAnimate) return;
  document.querySelectorAll('[data-count]').forEach((el) => {
    const target = Number(el.dataset.count);
    if (!Number.isFinite(target) || target <= 0) return;
    const start = performance.now();
    const duration = 420;
    const tick = (now) => {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      el.textContent = String(Math.round(target * eased));
      if (t < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

const isLoginRoute = () => new URLSearchParams(location.search).has('acceso') || /^\/acceso\/?$/i.test(location.pathname);

function cleanAuthenticatedUrl() {
  if (!state?.user || typeof history?.replaceState !== 'function') return;
  const targetPath = isStaticPreview() ? location.pathname : '/';
  if (location.pathname !== targetPath || location.search !== '' || location.hash !== '') {
    history.replaceState({}, '', targetPath);
  }
}

function renderHeader() {
  if (!state?.user) {
    const showBack = isLoginRoute();
    headerUser.hidden = !showBack;
    headerUser.style.display = showBack ? 'flex' : 'none';
    headerUser.innerHTML = showBack
      ? `<a class="back-pill" href="./" aria-label="Volver a la portada">${icon('back')}<span class="back-pill-long">Volver a la portada</span><span class="back-pill-short">Inicio</span></a>`
      : '';
    return;
  }
  const roleText = roleLabel(state.user.role);
  const displayName = formatPersonName(state.user.displayName);
  const subText = roleText.toLowerCase() === displayName.toLowerCase()
    ? `@${state.user.username}`
    : roleText;
  const liveStatusText = livePulseActive
    ? 'Actualizado'
    : (liveStatus === 'live' ? 'En vivo' : liveStatus === 'reconnecting' ? 'Reconectando' : 'Conectando');
  const liveBadgeHtml = (!state.user.mustChangePassword && !isStaticPreview())
    ? `<span class="live-pill ${livePulseActive ? 'is-updated' : ''}" id="live-status-pill" data-status="${escapeHtml(liveStatus)}" title="Sincronización automática en tiempo real" aria-label="Estado de sincronización: ${escapeHtml(liveStatusText)}"><span class="live-dot" aria-hidden="true"></span><span class="live-label">${escapeHtml(liveStatusText)}</span></span>`
    : '';
  headerUser.hidden = false;
  headerUser.style.display = 'flex';
  headerUser.innerHTML = `${liveBadgeHtml}<div class="header-user-pill"><span class="header-avatar">${escapeHtml(initials(displayName))}</span><span class="header-user-copy"><strong>${escapeHtml(displayName)}</strong><span>${escapeHtml(subText)}</span></span><span class="header-divider" aria-hidden="true"></span><button class="text-button" id="logout-button" type="button" aria-label="Cerrar sesión">${icon('logout')}<span>Salir</span></button></div>`;
  document.querySelector('#logout-button')?.addEventListener('click', confirmLogout);
}

function bindFormValidationAria() {
  if (formValidationAriaBound) return;
  formValidationAriaBound = true;
  const supportsUserInvalid = Boolean(window.CSS?.supports?.('selector(:user-invalid)'));
  const flagged = new WeakSet();
  const dirty = new WeakMap();

  const syncControl = (el) => {
    if (!el?.matches?.('input, select, textarea') || el.type === 'hidden' || !el.willValidate) return;
    let invalid = false;
    if (supportsUserInvalid) {
      invalid = el.matches(':user-invalid');
    } else {
      const st = dirty.get(el);
      invalid = Boolean(st?.blurred && st?.interacted && !el.validity.valid);
      el.classList.toggle('user-invalid-fallback', invalid);
    }
    if (invalid) {
      el.setAttribute('aria-invalid', 'true');
      flagged.add(el);
    } else if (flagged.has(el) || el.getAttribute('aria-invalid') !== 'true') {
      el.setAttribute('aria-invalid', 'false');
      flagged.delete(el);
    }
  };

  document.addEventListener('blur', (event) => {
    const el = event.target;
    if (!el?.matches?.('input, select, textarea')) return;
    if (el.tagName === 'INPUT' && el.type === 'text' && PERSON_NAME_FIELDS.has(el.name) && el.value.trim()) {
      el.value = formatPersonName(el.value);
    }
    const st = dirty.get(el) || { interacted: false, blurred: false };
    st.blurred = true;
    dirty.set(el, st);
    syncControl(el);
  }, true);

  document.addEventListener('input', (event) => {
    const el = event.target;
    if (!el?.matches?.('input, select, textarea')) return;
    const st = dirty.get(el) || { interacted: false, blurred: false };
    st.interacted = true;
    dirty.set(el, st);
    if (el.hasAttribute('aria-invalid') || flagged.has(el)) syncControl(el);
  });

  document.addEventListener('change', (event) => {
    const el = event.target;
    if (!el?.matches?.('input, select, textarea')) return;
    const st = dirty.get(el) || { interacted: false, blurred: false };
    st.interacted = true;
    dirty.set(el, st);
    syncControl(el);
  }, true);

  document.addEventListener('invalid', (event) => {
    const el = event.target;
    dirty.set(el, { interacted: true, blurred: true });
    syncControl(el);
  }, true);

  document.addEventListener('reset', (event) => {
    const controls = [...(event.target?.elements || [])];
    setTimeout(() => {
      for (const el of controls) {
        dirty.delete(el);
        el.classList?.remove('user-invalid-fallback');
        if (el.matches?.('input, select, textarea') && flagged.has(el)) {
          el.setAttribute('aria-invalid', 'false');
          flagged.delete(el);
        }
      }
    });
  }, true);
}

function render() {
  cleanAuthenticatedUrl();
  ensureDisclosureDelegation();
  bindFormValidationAria();
  const welcomeMode = !isLoginRoute() && !state?.user;
  const authMode = (!state?.user && !welcomeMode) || Boolean(state?.user?.mustChangePassword);
  const hasSidebar = Boolean(state?.user && !state.user.mustChangePassword);
  document.body.classList.remove('boot-pending');
  delete document.body.dataset.noSession;
  document.body.classList.toggle('welcome-active', welcomeMode);
  document.body.classList.toggle('auth-active', authMode);
  document.body.classList.toggle('has-sidebar', hasSidebar);
  document.querySelector('.topbar').hidden = welcomeMode || authMode;
  connectLiveEvents();
  renderHeader();
  if (!state?.user) {
    closeFocusOverlay();
    return welcomeMode ? renderWelcome() : renderLogin();
  }
  if (state.user.mustChangePassword) {
    closeFocusOverlay();
    return renderPasswordChange();
  }

  const navItems = getRoleNavItems();
  if (!navItems.some((item) => item.id === activeNav)) {
    activeNav = navItems[0]?.id || null;
  }
  const currentItem = navItems.find((item) => item.id === activeNav) || navItems[0];
  if (currentItem && !currentItem.live) {
    closeFocusOverlay();
    return renderComingSoon(currentItem);
  }

  const mayHaveOverlay = (state.user.role === 'global_admin' && (activeNav === 'campaign' || activeNav === 'users'))
    || (['candidate', 'chief'].includes(state.user.role) && ['team', 'territories', 'supporters', 'goals', 'witnesses'].includes(activeNav))
    || (state.user.role === 'coordinator' && ['supporters', 'goals'].includes(activeNav))
    || (state.user.role === 'leader' && activeNav === 'supporters');
  if (!mayHaveOverlay) closeFocusOverlay();
  document.body.classList.toggle('fast-render', !nextRenderAnimate);

  if (activeNav === 'doc-lookup') return renderDocumentLookup();
  if (state.user.role === 'global_admin') return renderAdmin();
  if (state.user.role === 'candidate') return renderCandidate();
  if (state.user.role === 'chief') return renderManagementDashboard();
  if (state.user.role === 'coordinator') return renderCoordinatorDashboard();
  if (state.user.role === 'leader') return renderLeaderDashboard();
  return renderWitnessDashboard();
}

/* Estructura de navegación lateral */
function renderWithSidebar(mainHtml) {
  const navItems = getRoleNavItems();
  const campaignName = state.user.role === 'global_admin'
    ? 'Panel administrativo'
    : (state.campaign?.name || BRAND.name);
  const openClass = mobileSidebarOpen ? 'is-open' : '';

  if (!nextRenderAnimate) {
    const existingShell = app.querySelector('.app-shell');
    const existingContent = existingShell?.querySelector('.shell-content');
    const existingBtns = existingShell ? [...existingShell.querySelectorAll('.sidebar-item[data-nav]')] : [];
    const sameNav = existingBtns.length === navItems.length
      && existingBtns.every((btn, idx) => btn.dataset.nav === navItems[idx].id);
    if (existingShell && existingContent && sameNav) {
      const campStrong = existingShell.querySelector('.sidebar-role-head strong');
      if (campStrong) campStrong.textContent = campaignName;
      const userSpan = existingShell.querySelector('.sidebar-role-head > span');
      if (userSpan) userSpan.textContent = `@${state.user.username}`;
      existingShell.querySelector('.sidebar')?.classList.toggle('is-open', mobileSidebarOpen);
      document.querySelector('#sidebar-backdrop')?.classList.toggle('is-open', mobileSidebarOpen);
      document.querySelector('#open-mobile-nav')?.setAttribute('aria-expanded', String(mobileSidebarOpen));
      existingBtns.forEach((btn, idx) => {
        const item = navItems[idx];
        const isActive = activeNav === item.id;
        btn.classList.toggle('is-active', isActive);
        btn.setAttribute('aria-current', isActive ? 'page' : 'false');
        let badgeEl = btn.querySelector('.sidebar-badge');
        if (item.badge) {
          if (!badgeEl) {
            badgeEl = document.createElement('span');
            badgeEl.className = 'sidebar-badge';
            btn.appendChild(badgeEl);
          }
          badgeEl.textContent = item.badge;
        } else if (badgeEl) {
          badgeEl.remove();
        }
      });
      existingContent.innerHTML = mainHtml;
      syncDisclosureBulkButtons();
      bindSidebarMagnification(existingShell.querySelector('.sidebar-nav'));
      requestAnimationFrame(() => { nextRenderAnimate = false; });
      return;
    }
  }

  app.innerHTML = `
    <div class="mobile-nav-bar">
      <button class="mobile-nav-trigger" id="open-mobile-nav" type="button" aria-expanded="${mobileSidebarOpen}">${icon('menu')} Menú de ${escapeHtml(roleLabel(state.user.role))}</button>
    </div>
    <div class="sidebar-backdrop ${openClass}" id="sidebar-backdrop"></div>
    <div class="app-shell">
      <aside class="sidebar ${openClass}" aria-label="Menú del rol">
        <div class="sidebar-brand">
          ${BRAND.logoImg('sidebar-brand-mark-img', { decorative: true })}
          <strong>${escapeHtml(BRAND.name)}</strong>
        </div>
        <div class="sidebar-role-head">
          ${state.user.role === 'global_admin' ? '' : `<div class="sidebar-role-kicker"><span class="context-dot"></span> ${escapeHtml(roleLabel(state.user.role))}</div>`}
          <strong>${escapeHtml(campaignName)}</strong>
          <span>@${escapeHtml(state.user.username)}</span>
        </div>
        <nav class="sidebar-nav">
          ${navItems.map((item) => `
            <button type="button" class="sidebar-item ${activeNav === item.id ? 'is-active' : ''}" data-nav="${item.id}" aria-current="${activeNav === item.id ? 'page' : 'false'}">
              <span class="sidebar-item-main">
                <span class="sidebar-item-ico">${icon(item.icon)}</span>
                <span class="sidebar-item-label">${escapeHtml(item.label)}</span>
              </span>
              ${item.badge ? `<span class="sidebar-badge">${escapeHtml(item.badge)}</span>` : ''}
            </button>
          `).join('')}
        </nav>
        <div class="sidebar-footer">
          <button type="button" class="sidebar-logout" id="sidebar-logout">${icon('logout')} Cerrar sesión</button>
        </div>
      </aside>
      <div class="shell-content">${mainHtml}</div>
    </div>
  `;
  syncDisclosureBulkButtons();
  bindSidebarMagnification(document.querySelector('.sidebar-nav'));
  requestAnimationFrame(() => { nextRenderAnimate = false; });

  document.querySelectorAll('[data-nav]').forEach((btn) => btn.addEventListener('click', () => {
    const nextTab = btn.dataset.nav;
    const wasOpen = mobileSidebarOpen;
    mobileSidebarOpen = false;
    if (nextTab === activeNav && !activeDrawer && !adminCampaignDrawer && !adminUserAction && !teamCreateOpen && !supporterOverlay && !goalEditOverlay) {
      if (wasOpen) {
        document.querySelector('.sidebar')?.classList.remove('is-open');
        document.querySelector('#sidebar-backdrop')?.classList.remove('is-open');
        document.querySelector('#open-mobile-nav')?.setAttribute('aria-expanded', 'false');
      }
      return;
    }
    const isReverseNav = Boolean(
      lastNavSharedOrigin
      && lastNavSharedOrigin.toNav === activeNav
      && lastNavSharedOrigin.fromNav === nextTab
      && lastNavSharedOrigin.sourceSelector
    );
    const reverseSharedEl = isReverseNav ? document.querySelector('.page-intro h1') : null;
    const reverseTargetSel = isReverseNav ? lastNavSharedOrigin.sourceSelector : null;
    if (isReverseNav) lastNavSharedOrigin = null;
    lastOverlaySharedOrigin = null;
    transitionView(() => {
      activeNav = nextTab;
      activeDrawer = null;
      adminCampaignDrawer = null;
      adminUserAction = null;
      teamCreateOpen = false;
      territoryCreateMode = null;
      territoryLocalityMuniId = null;
      supporterOverlay = null;
      goalRoleFilter = 'all';
      goalSearch = '';
      goalEditOverlay = null;
      auditEntityFilter = 'all';
      auditSearch = '';
      closeFocusOverlay({ immediate: true });
      render();
    }, {
      sharedEl: reverseSharedEl,
      targetSelector: reverseTargetSel || '.page-intro h1',
      crossfade: true,
      mode: 'nav',
    });
    window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  }));
  document.querySelector('#sidebar-logout')?.addEventListener('click', confirmLogout);
  document.querySelector('#open-mobile-nav')?.addEventListener('click', () => {
    mobileSidebarOpen = true;
    document.querySelector('.sidebar')?.classList.add('is-open');
    document.querySelector('#sidebar-backdrop')?.classList.add('is-open');
    document.querySelector('#open-mobile-nav')?.setAttribute('aria-expanded', 'true');
  });
  document.querySelector('#sidebar-backdrop')?.addEventListener('click', () => {
    mobileSidebarOpen = false;
    document.querySelector('.sidebar')?.classList.remove('is-open');
    document.querySelector('#sidebar-backdrop')?.classList.remove('is-open');
    document.querySelector('#open-mobile-nav')?.setAttribute('aria-expanded', 'false');
  });
}

function renderComingSoon(item) {
  renderWithSidebar(`
    ${pageIntro(item.label, item.description || 'Esta sección se habilitará en los próximos sprints del MVP.', `${roleLabel(state.user.role)} · Próximamente`)}
    <section class="glass-card anim-rise" style="max-width:680px;--stagger:1" data-glass>
      <div class="glass-card-head">
        <div>
          <h2>Módulo planeado en el backlog</h2>
          <p>${escapeHtml(item.description || 'Seguimos avanzando sprint a sprint según el plan aprobado.')}</p>
        </div>
        <span class="pill pill-blue">Próximo sprint</span>
      </div>
      <div class="action-row">
        <button class="button button-primary" type="button" id="back-to-live">${icon('back')} Volver a la vista principal</button>
      </div>
    </section>
  `);
  document.querySelector('#back-to-live')?.addEventListener('click', (e) => {
    const sharedEl = findCardTitleElement(e.currentTarget);
    transitionView(() => {
      activeNav = getRoleNavItems()[0]?.id || null;
      render();
    }, { sharedEl, targetSelector: '.page-intro h1' });
  });
}

/* Portada pública */
const renderBackdrop = () => `<div class="w-backdrop" aria-hidden="true">
  <div class="w-orb w-orb-1"></div>
  <div class="w-orb w-orb-2"></div>
  <div class="w-orb w-orb-3"></div>
</div>`;

function renderWelcome() {
  const territoryCatalog = window.COLOMBIA_DIVIPOLA || { 'Amazonas': ['El Encanto'] };
  const sortEs = (a, b) => a.localeCompare(b, 'es-CO');
  const sortedDepts = Object.keys(territoryCatalog).sort(sortEs);
  const initialDept = sortedDepts[0] || 'Amazonas';
  const initialMunis = (territoryCatalog[initialDept] || [initialDept]).slice().sort(sortEs);
  const initialMuni = initialMunis[0] || initialDept;
  const cachedInitial = window.__redColombiaInfo?.[initialDept]?.[initialMuni];
  const initialMeta = Array.isArray(cachedInitial) && cachedInitial[0]
    ? `${initialDept} · ${cachedInitial[0]}`
    : initialDept;
  const initialDesc = Array.isArray(cachedInitial) && cachedInitial[1]
    ? cachedInitial[1]
    : 'Cargando reseña cultural del municipio…';

  app.innerHTML = `<div class="welcome-root">
    ${renderBackdrop()}

    <div class="w-scroll-progress" id="w-scroll-progress" aria-hidden="true"></div>
    <div class="w-menu-backdrop" id="w-menu-backdrop" aria-hidden="true"></div>
    <div class="w-nav-shell">
      <nav class="w-nav" aria-label="Navegación principal">
        <a class="w-brand" href="#inicio" aria-label="${escapeHtml(BRAND.name)}, inicio">
          ${BRAND.logoImg('w-brand-logo-mark', { decorative: true })}
          <span class="w-brand-text"><strong>${escapeHtml(BRAND.name)}</strong><small>${escapeHtml(BRAND.shortDescriptor)}</small></span>
        </a>
        <div class="w-nav-links">
          <a href="#inicio">Inicio</a>
          <a href="#plataforma">Plataforma</a>
          <a href="#herramientas">Herramientas</a>
          <a href="#seguridad">Seguridad</a>
          <a href="#contacto">Contacto</a>
        </div>
        <div class="w-nav-actions">
          <a class="w-btn w-btn-primary w-btn-sm" href="./?acceso=1">INGRESAR ${icon('arrow')}</a>
          <button type="button" class="w-menu-toggle" id="w-menu-toggle" aria-expanded="false" aria-controls="w-mobile-menu" aria-label="Abrir menú de navegación">${icon('menu')}</button>
        </div>
      </nav>
      <div class="w-mobile-menu" id="w-mobile-menu" role="navigation" aria-label="Menú móvil">
        <a href="#inicio">Inicio</a>
        <a href="#plataforma">Plataforma</a>
        <a href="#herramientas">Herramientas</a>
        <a href="#territorio">Territorio</a>
        <a href="#seguridad">Seguridad</a>
        <a href="#contacto">Contacto</a>
      </div>
    </div>

    <section class="w-hero" id="inicio" aria-labelledby="welcome-title">
      <div class="w-hero-copy">
        <h1 id="welcome-title" data-reveal style="--delay:1">${escapeHtml(BRAND.name)}</h1>
        <p class="w-hero-subtitle" data-reveal style="--delay:1">${escapeHtml(BRAND.slogan.toUpperCase())}</p>
        <p class="w-hero-lead" data-reveal style="--delay:2">${escapeHtml(BRAND.heroDescription)}</p>
        <div class="w-hero-actions" data-reveal style="--delay:3">
          <a class="w-btn w-btn-primary" href="./?acceso=1">Ingresar a la plataforma ${icon('arrow')}</a>
          <a class="w-btn w-btn-glass" href="#herramientas">Conocer nuestras herramientas</a>
        </div>
        <div class="w-hero-meta" data-reveal style="--delay:4">
          <span>${icon('lock')} Acceso por rol y campaña</span>
          <span>${icon('pin')} Municipios, barrios y veredas</span>
          <span>${icon('check')} Computador, tableta y móvil</span>
        </div>
      </div>

      <div class="w-showcase-wrap" data-reveal style="--delay:2">
        <div class="w-showcase" aria-label="Estructura real del panel de ${escapeHtml(BRAND.name)}">
          <div class="w-showcase-head">
            <span class="w-window-dots" aria-hidden="true"><span></span><span></span><span></span></span>
            <span class="w-showcase-title-group">${BRAND.logoImg('w-showcase-mark', { decorative: true })}<span class="w-showcase-title">Panel ${escapeHtml(BRAND.name)}</span></span>
            <span class="w-showcase-badge">Acceso por rol</span>
          </div>
          <div class="w-mock-modules">
            <div class="w-mock-mod"><span>Estructura</span><strong>Equipos y roles</strong></div>
            <div class="w-mock-mod"><span>Cobertura</span><strong>Municipios y zonas</strong></div>
            <div class="w-mock-mod"><span>Seguimiento</span><strong>Metas y barrido</strong></div>
            <div class="w-mock-mod"><span>Auditoría</span><strong>Reportes Excel y CSV</strong></div>
          </div>
          <div class="w-mock-list">
            <div class="w-mock-row">
              <div class="w-mock-row-left">
                <span class="w-mock-ico">${icon('shield')}</span>
                <div><strong>Candidato y Jefe</strong><small>Dirección y supervisión de campaña</small></div>
              </div>
              <span class="w-mock-status">Control por campaña</span>
            </div>
            <div class="w-mock-row">
              <div class="w-mock-row-left">
                <span class="w-mock-ico">${icon('pin')}</span>
                <div><strong>Coordinadores</strong><small>Gestión de municipios y líderes asignados</small></div>
              </div>
              <span class="w-mock-status">Jurisdicción</span>
            </div>
            <div class="w-mock-row">
              <div class="w-mock-row-left">
                <span class="w-mock-ico">${icon('people')}</span>
                <div><strong>Líderes y testigos</strong><small>Registro en campo y seguimiento por mesa</small></div>
              </div>
              <span class="w-mock-status">Alcance acotado</span>
            </div>
          </div>
        </div>
      </div>
    </section>

    <section class="w-section" id="plataforma" aria-labelledby="plataforma-title">
      <div class="w-section-head" data-reveal>
        <h2 id="plataforma-title">Diseñada para operar con orden y claridad.</h2>
        <p>${escapeHtml(BRAND.description)}</p>
      </div>
      <div class="w-pillars">
        <article class="w-feature-card" data-reveal style="--delay:0">
          <span class="w-feature-ico">${icon('shield')}</span>
          <h3>SEGURIDAD</h3>
          <p>La información se administra mediante controles de acceso y permisos según los roles habilitados.</p>
        </article>
        <article class="w-feature-card" data-reveal style="--delay:1">
          <span class="w-feature-ico">${icon('file')}</span>
          <h3>TRANSPARENCIA</h3>
          <p>Información organizada para facilitar la supervisión y el seguimiento de la estructura territorial.</p>
        </article>
        <article class="w-feature-card" data-reveal style="--delay:2">
          <span class="w-feature-ico">${icon('target')}</span>
          <h3>CONTROL</h3>
          <p>Una visión centralizada de equipos, coordinadores y cobertura territorial.</p>
        </article>
      </div>
    </section>

    <section class="w-section" id="herramientas" aria-labelledby="herramientas-title">
      <div class="w-section-head" data-reveal>
        <h2 id="herramientas-title">Módulos integrados para toda la organización.</h2>
        <p>Solo herramientas reales disponibles dentro del sistema, separadas por campaña y por nivel de permiso.</p>
      </div>
      <div class="w-tools-grid">
        <article class="w-tool-card" data-reveal style="--delay:0">
          <div class="w-tool-head"><span class="w-tool-ico">${icon('people')}</span><h3>Coordinadores y líderes</h3></div>
          <p>Crea cuentas, asigna responsabilidades y gestiona el estado de cada integrante de la estructura.</p>
        </article>
        <article class="w-tool-card" data-reveal style="--delay:1">
          <div class="w-tool-head"><span class="w-tool-ico">${icon('grid')}</span><h3>Equipos territoriales</h3></div>
          <p>Organiza la jerarquía entre candidato, jefe de campaña, coordinadores, líderes y testigos.</p>
        </article>
        <article class="w-tool-card" data-reveal style="--delay:2">
          <div class="w-tool-head"><span class="w-tool-ico">${icon('globe')}</span><h3>Cobertura nacional DIVIPOLA</h3></div>
          <p>Referencia territorial DANE DIVIPOLA: 32 departamentos, Bogotá D.C. y 1.122 entidades (1.103 municipios, 18 áreas no municipalizadas y la isla de San Andrés).</p>
        </article>
        <article class="w-tool-card" data-reveal style="--delay:0">
          <div class="w-tool-head"><span class="w-tool-ico">${icon('pin')}</span><h3>Municipios y zonas</h3></div>
          <p>Registra municipios, barrios y veredas con validaciones para evitar cruces de jurisdicción.</p>
        </article>
        <article class="w-tool-card" data-reveal style="--delay:1">
          <div class="w-tool-head"><span class="w-tool-ico">${icon('activity')}</span><h3>Estadísticas e indicadores</h3></div>
          <p>Seguimiento automático de simpatizantes elegibles, metas definidas y avance por responsable.</p>
        </article>
        <article class="w-tool-card" data-reveal style="--delay:2">
          <div class="w-tool-head"><span class="w-tool-ico">${icon('list')}</span><h3>Puestos de votación</h3></div>
          <p>Administra puestos, número de mesas y asignación sin duplicados de testigos electorales.</p>
        </article>
        <article class="w-tool-card" data-reveal style="--delay:0">
          <div class="w-tool-head"><span class="w-tool-ico">${icon('calendar')}</span><h3>Generación de reportes</h3></div>
          <p>Resúmenes ejecutivos de simpatizantes, cumplimiento de metas y cobertura por municipio.</p>
        </article>
        <article class="w-tool-card" data-reveal style="--delay:1">
          <div class="w-tool-head"><span class="w-tool-ico">${icon('file')}</span><h3>Exportación a Excel y CSV</h3></div>
          <p>Descarga hojas organizadas en formato .xlsx y .csv respetando el alcance de cada rol.</p>
        </article>
        <article class="w-tool-card" data-reveal style="--delay:2">
          <div class="w-tool-head"><span class="w-tool-ico">${icon('lock')}</span><h3>Usuarios y permisos</h3></div>
          <p>Control de acceso por rol, cambio obligatorio de clave temporal y revocación de sesiones.</p>
        </article>
      </div>
    </section>

    <section class="w-section" id="territorio" aria-labelledby="territorio-title">
      <div class="w-section-head" data-reveal>
        <h2 id="territorio-title">UNA VISIÓN COMPLETA DEL TERRITORIO.</h2>
        <p>Organiza la estructura territorial, visualiza su distribución y facilita el seguimiento de los equipos desde una plataforma centralizada.</p>
      </div>
      <div class="w-territory-panel" data-reveal>
        <div class="w-territory-info">
          <div class="w-territory-selected" id="w-muni-detail" aria-live="polite">
            <span id="w-muni-meta">${escapeHtml(initialMeta)}</span>
            <strong id="w-muni-name">${escapeHtml(initialMuni)}</strong>
            <p id="w-muni-desc">${escapeHtml(initialDesc)}</p>
          </div>
          <div class="w-territory-controls">
            <div>
              <label for="w-dept-select" class="w-section-kicker" style="margin-bottom:6px">Departamento</label>
              <select id="w-dept-select" class="w-territory-select" aria-label="Seleccionar departamento de Colombia">
                ${sortedDepts.map((dept) => `
                  <option value="${escapeHtml(dept)}" ${dept === initialDept ? 'selected' : ''}>${escapeHtml(dept)} (${(territoryCatalog[dept] || []).length})</option>
                `).join('')}
              </select>
            </div>
            <div>
              <label for="w-muni-search" class="w-section-kicker" id="w-muni-search-label" style="margin-bottom:6px">Buscar municipio de ${escapeHtml(initialDept)}</label>
              <input type="search" id="w-muni-search" class="w-territory-search" placeholder="Filtrar municipios oficiales…" aria-label="Filtrar municipios oficiales" />
            </div>
          </div>
        </div>
        <div class="w-muni-grid" id="w-muni-grid" role="group" aria-label="Municipios oficiales del departamento seleccionado">
          ${initialMunis.map((name) => `
            <button type="button" class="w-muni-chip ${name === initialMuni ? 'is-active' : ''}" data-w-muni="${escapeHtml(name)}" aria-pressed="${name === initialMuni ? 'true' : 'false'}">
              <span>${escapeHtml(name)}</span>
            </button>
          `).join('')}
        </div>
      </div>
    </section>

    <section class="w-section" aria-labelledby="seguimiento-title">
      <div class="w-section-head" data-reveal>
        <h2 id="seguimiento-title">INFORMACIÓN QUE FACILITA LAS DECISIONES.</h2>
        <p>Explora cómo el panel interno organiza cada frente operativo de la campaña sin saturar la pantalla.</p>
      </div>
      <div class="w-tabs-wrap" data-reveal>
        <div class="w-tablist" role="tablist" aria-label="Vistas de seguimiento">
          <button type="button" class="w-tab is-active" role="tab" aria-selected="true" data-w-tab="indicadores">Panel de indicadores</button>
          <button type="button" class="w-tab" role="tab" aria-selected="false" data-w-tab="distribucion">Distribución territorial</button>
          <button type="button" class="w-tab" role="tab" aria-selected="false" data-w-tab="coordinadores">Seguimiento de coordinadores</button>
          <button type="button" class="w-tab" role="tab" aria-selected="false" data-w-tab="reportes">Reportes descargables</button>
        </div>
        <div class="w-tab-panel" id="w-tab-panel" role="tabpanel" aria-live="polite">
          <div>
            <h3>Panel de indicadores</h3>
            <p>Visualiza el estado operativo de la campaña con métricas calculadas automáticamente a partir de registros elegibles.</p>
          </div>
          <ul class="w-check-list">
            <li>${icon('check')}<span>Conteo separado de registros verificados, pendientes, inválidos y retirados.</span></li>
            <li>${icon('check')}<span>Cumplimiento de metas calculado únicamente sobre simpatizantes elegibles.</span></li>
            <li>${icon('check')}<span>Sincronización en vivo sin necesidad de recargar la página.</span></li>
          </ul>
        </div>
      </div>
    </section>

    <section class="w-section" id="seguridad" aria-labelledby="seguridad-title">
      <div class="w-section-head" data-reveal>
        <h2 id="seguridad-title">TU INFORMACIÓN, BAJO CONTROL.</h2>
        <p>${escapeHtml(BRAND.name)} incorpora mecanismos de administración de usuarios y permisos para facilitar el control de acceso a la información y la gestión responsable de los datos.</p>
      </div>
      <div class="w-security-grid">
        <article class="w-feature-card" data-reveal style="--delay:0">
          <span class="w-feature-ico">${icon('people')}</span>
          <h3>Administración de usuarios</h3>
          <p>Altas con clave temporal de cambio obligatorio, suspensión inmediata y revocación de sesiones activas.</p>
        </article>
        <article class="w-feature-card" data-reveal style="--delay:1">
          <span class="w-feature-ico">${icon('shield')}</span>
          <h3>Permisos por roles</h3>
          <p>Cada solicitud se valida en el servidor según rol y campaña asignada; no depende de controles visuales.</p>
        </article>
        <article class="w-feature-card" data-reveal style="--delay:2">
          <span class="w-feature-ico">${icon('lock')}</span>
          <h3>Acceso controlado</h3>
          <p>Sesiones en cookies HttpOnly seguras con expiración por inactividad, límite de intentos y soporte MFA (TOTP).</p>
        </article>
        <article class="w-feature-card" data-reveal style="--delay:3">
          <span class="w-feature-ico">${icon('file')}</span>
          <h3>Privacidad y trazabilidad</h3>
          <p>Políticas RLS en base de datos por usuario/campaña y registro de cambios relevantes con autor y fecha.</p>
        </article>
      </div>
    </section>

    <section class="w-section" id="flujo-operativo" aria-labelledby="flujo-title">
      <div class="w-section-head" data-reveal>
        <h2 id="flujo-title">CÓMO OPERA ${escapeHtml(BRAND.name)} EN TERRITORIO.</h2>
        <p>Un flujo de trabajo estructurado para conectar la configuración territorial, los equipos de campo y los reportes ejecutivos en una sola sesión.</p>
      </div>
      <div class="w-workflow-grid">
        <article class="w-workflow-step" data-reveal style="--delay:0">
          <span class="w-workflow-num">01</span>
          <h3>Configuración territorial</h3>
          <p>Define el alcance departamental o municipal, registra localidades y vincula los puestos de votación oficiales.</p>
        </article>
        <article class="w-workflow-step" data-reveal style="--delay:1">
          <span class="w-workflow-num">02</span>
          <h3>Asignación de equipos</h3>
          <p>Crea cuentas para jefes, coordinadores, líderes y testigos con metas individuales y alcance territorial delimitado.</p>
        </article>
        <article class="w-workflow-step" data-reveal style="--delay:2">
          <span class="w-workflow-num">03</span>
          <h3>Registro y control</h3>
          <p>Captura simpatizantes validando documentos únicos en tiempo real y haz seguimiento al barrido en jornada.</p>
        </article>
        <article class="w-workflow-step" data-reveal style="--delay:3">
          <span class="w-workflow-num">04</span>
          <h3>Reportes y auditoría</h3>
          <p>Consulta indicadores en vivo, revisa la bitácora de actividad y exporta consolidados en Excel (.xlsx) o CSV.</p>
        </article>
      </div>
    </section>

    <footer class="w-footer" id="contacto">
      <div class="w-footer-brand">
        <a class="w-brand" href="#inicio" aria-label="${escapeHtml(BRAND.name)}">
          ${BRAND.logoImg('w-brand-logo-mark w-brand-logo-mark-lg', { decorative: true, lazy: true })}
          <span class="w-brand-text"><strong>${escapeHtml(BRAND.name)}</strong><small>${escapeHtml(BRAND.institutionalName)} · ${escapeHtml(BRAND.shortDescriptor)}</small></span>
        </a>
        <p>${escapeHtml(BRAND.description)}</p>
      </div>
      <div class="w-footer-col">
        <h3>Legal y datos</h3>
        <nav class="w-footer-links" aria-label="Enlaces legales">
          <a href="./privacidad.html">Política de privacidad</a>
          <a href="./privacidad.html">Tratamiento de datos personales</a>
          <a href="./terminos.html">Términos y condiciones</a>
        </nav>
      </div>
      <div class="w-footer-col">
        <h3>Contacto y soporte</h3>
        <p class="w-footer-note">El soporte y las solicitudes de acceso o datos se atienden directamente a través del candidato, jefe de campaña o administrador global de tu organización.</p>
      </div>
    </footer>
  </div>`;

  // Menú móvil con fondo difuminado y cierre al tocar fuera o pulsar Escape
  const menuToggle = document.querySelector('#w-menu-toggle');
  const mobileMenu = document.querySelector('#w-mobile-menu');
  const menuBackdrop = document.querySelector('#w-menu-backdrop');
  const welcomeRoot = document.querySelector('.welcome-root');
  const setMobileMenuOpen = (open) => {
    if (!mobileMenu) return;
    mobileMenu.classList.toggle('is-open', open);
    menuBackdrop?.classList.toggle('is-open', open);
    welcomeRoot?.classList.toggle('is-menu-open', open);
    menuToggle?.setAttribute('aria-expanded', String(open));
  };
  menuToggle?.addEventListener('click', (event) => {
    event.stopPropagation();
    if (!mobileMenu) return;
    setMobileMenuOpen(!mobileMenu.classList.contains('is-open'));
  });
  menuBackdrop?.addEventListener('click', () => setMobileMenuOpen(false));
  if (window.__redWelcomeMenuAbort) window.__redWelcomeMenuAbort.abort();
  const menuAc = new AbortController();
  window.__redWelcomeMenuAbort = menuAc;
  document.addEventListener('pointerdown', (event) => {
    if (!mobileMenu?.classList.contains('is-open')) return;
    const target = event.target;
    if (target instanceof Node && !mobileMenu.contains(target) && !menuToggle?.contains(target)) {
      setMobileMenuOpen(false);
    }
  }, { signal: menuAc.signal });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && mobileMenu?.classList.contains('is-open')) {
      setMobileMenuOpen(false);
      menuToggle?.focus();
    }
  }, { signal: menuAc.signal });
  mobileMenu?.querySelectorAll('a').forEach((link) => link.addEventListener('click', () => setMobileMenuOpen(false)));

  // Selector nacional de departamentos y municipios (DIVIPOLA) con descripciones propias
  const CORDOBA_INFO = {
    'Ayapel': { subregion: 'San Jorge', desc: 'Alberga uno de los complejos cenagosos más extensos de Colombia, clave para aves migratorias, pesca artesanal y la vida fluvial del San Jorge.' },
    'Buenavista': { subregion: 'San Jorge', desc: 'Población tranquila al sur del río San Jorge conocida por sus extensiones de pastos, fincas tradicionales y cercanía con la Troncal de Occidente.' },
    'Canalete': { subregion: 'Costanera', desc: 'Asentado entre colinas verdes que bajan hacia el límite con Antioquia; destaca por el cultivo de ñame, plátano y sus arroyos rurales.' },
    'Cereté': { subregion: 'Medio Sinú', desc: 'Llamada la Capital del Oro Blanco por su historia algodonera y famosa además por su movimiento cultural literario y el caño Bugre.' },
    'Chimá': { subregion: 'Bajo Sinú', desc: 'Tierra de arraigada fe popular en torno al beato Domingo de Vidal, rodeada por humedales y ciénagas donde vive la tradición zenú.' },
    'Chinú': { subregion: 'Sabanas', desc: 'Reconocida en toda la región por sus talleres familiares de calzado, el dinamismo de su plaza comercial y el encuentro cultural sabanero.' },
    'Ciénaga de Oro': { subregion: 'Medio Sinú', desc: 'Célebre por su Semana Santa patrimonial, el sonido de sus bandas de viento y los paisajes rurales de la margen derecha del Sinú.' },
    'Cotorra': { subregion: 'Bajo Sinú', desc: 'Fundada como municipio independiente en 1997; su vida comunitaria gira alrededor del río Sinú, los cultivos de pancoger y sus corregimientos vecinos.' },
    'La Apartada': { subregion: 'San Jorge', desc: 'Punto de encuentro vial entre Córdoba y el Bajo Cauca antioqueño, atravesada por el río San Jorge y muy activa en transporte y comercio.' },
    'Lorica': { subregion: 'Bajo Sinú', desc: 'Santa Cruz de Lorica es monumento nacional: su centro histórico mezcla arquitectura republicana y libanesa frente al mercado público sobre el Sinú.' },
    'Los Córdobas': { subregion: 'Costanera', desc: 'Mirador natural del litoral cordobés sobre el mar Caribe, con playas tranquilas, palmares de coco y atardeceres abiertos frente al golfo.' },
    'Momil': { subregion: 'Bajo Sinú', desc: 'Enclave arqueológico fundamental del pueblo zenú junto a la ciénaga Grande, distinguido por sus piezas de barro cocido y cestería tradicional.' },
    'Montelíbano': { subregion: 'San Jorge', desc: 'Epicentro económico del sur del departamento impulsado por la extracción de ferroníquel en Cerro Matoso y una amplia oferta de servicios urbanos.' },
    'Montería': { subregion: 'Medio Sinú', desc: 'Capital de Córdoba, levantada a orillas del río Sinú; referente por la Ronda del Sinú, su vida universitaria y las ferias ganaderas del Caribe.' },
    'Moñitos': { subregion: 'Costanera', desc: 'Balneario del Caribe cordobés famoso por su muelle peatonal sobre el mar, sus islas coralinas cercanas y la pesca de pargo y robalo.' },
    'Planeta Rica': { subregion: 'San Jorge', desc: 'Cruce estratégico entre la Costa Caribe y el interior del país; conocida como la Ciudad Bella y Cordial por sus parques y tradición ferial.' },
    'Pueblo Nuevo': { subregion: 'San Jorge', desc: 'Territorio de sabanas onduladas sobre la carretera Troncal, donde la siembra de arroz, palma y madera sostiene el ritmo comercial local.' },
    'Puerto Escondido': { subregion: 'Costanera', desc: 'Cuna del bullerengue cordobés y sede de su festival nacional; combina playas amplias, tradición afrocaribeña y volcanes naturales de lodo.' },
    'Puerto Libertador': { subregion: 'San Jorge', desc: 'Enclavado al pie de la serranía de San Jerónimo, reúne veredas cafeteras y cacaoteras, yacimientos de carbón y senderos hacia el sur montañoso.' },
    'Purísima de la Concepción': { subregion: 'Bajo Sinú', desc: 'Pueblo de raíces históricas en la margen oriental de la ciénaga Grande, célebre por sus fiestas patronales y sus dulces tradicionales de Semana Santa.' },
    'Sahagún': { subregion: 'Sabanas', desc: 'Llamada la Ciudad Cultural por sus colegios, bandas de música y escritores; articula buena parte del comercio y la educación de las Sabanas.' },
    'San Andrés de Sotavento': { subregion: 'Sabanas', desc: 'Sede ancestral del resguardo indígena zenú, donde generaciones enteras preservan el trenzado de caña flecha y la organización comunitaria.' },
    'San Antero': { subregion: 'Costanera', desc: 'Hogar de la bahía de Cispatá y sus bosques de manglar protegidos; punto clave para ecoturismo, avistamiento marino y playa Blanca.' },
    'San Bernardo del Viento': { subregion: 'Costanera', desc: 'Donde el río Sinú abraza al mar Caribe en una delta fértil; conocido por el arroz, las cabañas frente a playa del Viento y los surfistas.' },
    'San Carlos': { subregion: 'Medio Sinú', desc: 'Territorio llano y acogedor entre Montería y Planeta Rica, con fuerte arraigo familiar en fiestas en corraleja, maíz y frutales de patio.' },
    'San José de Uré': { subregion: 'San Jorge', desc: 'Municipio joven nacido entre quebradas cristalinas de la serranía de Ayapel, rodeado de reservas naturales y comunidades afro y campesinas.' },
    'San Pelayo': { subregion: 'Medio Sinú', desc: 'Capital Mundial del Porro: cada junio reúne a músicos y bailadores en el Festival Nacional del Porro al compás de trompetas y clarinetes.' },
    'Tierralta': { subregion: 'Alto Sinú', desc: 'El municipio más extenso de Córdoba; resguarda el embalse hidroeléctrico de Urrá y sirve de puerta hacia el Parque Nacional Natural Paramillo.' },
    'Tuchín': { subregion: 'Sabanas', desc: 'Corazón artesanal del sombrero vueltiao, símbolo cultural de Colombia elaborado a mano en fibra de caña flecha por familias zenúes.' },
    'Valencia': { subregion: 'Alto Sinú', desc: 'Referente del Alto Sinú por sus cultivos extensivos de papaya, plátano y cacao, además de su relieve verde camino hacia Urabá.' },
  };
  const DEPT_INFO = {
    'Amazonas': { region: 'Amazonía', capital: 'Leticia', capitalDesc: 'Capital amazónica sobre el río Amazonas, en la triple frontera con Brasil y Perú; puerta al turismo de selva y biodiversidad.' },
    'Antioquia': { region: 'Andina', capital: 'Medellín', capitalDesc: 'Capital industrial, tecnológica y de innovación del valle de Aburrá, rodeada de montañas y conectada por el Metro.' },
    'Arauca': { region: 'Orinoquía', capital: 'Arauca', capitalDesc: 'Capital llanera a orillas del río Arauca, en frontera con Venezuela; marcada por el joropo y el paisaje de sabana.' },
    'Atlántico': { region: 'Caribe', capital: 'Barranquilla', capitalDesc: 'Principal puerto fluvial y marítimo del Caribe colombiano, famosa por su Carnaval patrimonial y su dinámica industrial.' },
    'Bogotá D.C.': { region: 'Andina', capital: 'Bogotá D.C.', capitalDesc: 'Capital de Colombia en la sabana cundiboyacense; centro político, financiero, cultural y universitario del país.' },
    'Bolívar': { region: 'Caribe', capital: 'Cartagena de Indias', capitalDesc: 'Ciudad amurallada patrimonio de la humanidad sobre el mar Caribe; polo turístico, portuario e histórico.' },
    'Boyacá': { region: 'Andina', capital: 'Tunja', capitalDesc: 'Capital de altura en el altiplano cundiboyacense, reconocida por su legado colonial, historia independentista y vida académica.' },
    'Caldas': { region: 'Andina', capital: 'Manizales', capitalDesc: 'Ciudad universitaria asentada en la cordillera Central dentro del Paisaje Cultural Cafetero, frente al nevado del Ruiz.' },
    'Caquetá': { region: 'Amazonía', capital: 'Florencia', capitalDesc: 'Puerta de entrada a la Amazonía colombiana desde el piedemonte andino, con intensa riqueza hídrica y natural.' },
    'Casanare': { region: 'Orinoquía', capital: 'Yopal', capitalDesc: 'Capital del piedemonte llanero, centro agroindustrial, petrolero y cultural de la Orinoquía.' },
    'Cauca': { region: 'Pacífica / Andina', capital: 'Popayán', capitalDesc: 'La Ciudad Blanca de Colombia, célebre por su arquitectura colonial, su Semana Santa y su tradición gastronómica.' },
    'Cesar': { region: 'Caribe', capital: 'Valledupar', capitalDesc: 'Capital Mundial del Vallenato a orillas del río Guatapurí y al pie de la Sierra Nevada de Santa Marta.' },
    'Chocó': { region: 'Pacífica', capital: 'Quibdó', capitalDesc: 'Capital pluvial a orillas del río Atrato, centro cultural del Pacífico colombiano y sede de las fiestas de San Pacho.' },
    'Córdoba': { region: 'Caribe', capital: 'Montería', capitalDesc: CORDOBA_INFO['Montería'].desc },
    'Cundinamarca': { region: 'Andina', capital: 'Bogotá D.C.', capitalDesc: 'Departamento andino que rodea la capital del país, con municipios de vocación agroindustrial, turística y residencial.' },
    'Guainía': { region: 'Amazonía', capital: 'Inírida', capitalDesc: 'Capital de la estrella fluvial del oriente, cercana a los cerros de Mavecure y a ríos de selva y sabana.' },
    'Guaviare': { region: 'Amazonía', capital: 'San José del Guaviare', capitalDesc: 'Enclave de transición entre llanura y selva amazónica, famoso por las pinturas rupestres de la serranía de La Lindosa.' },
    'Huila': { region: 'Andina', capital: 'Neiva', capitalDesc: 'Capital opita junto al río Magdalena, reconocida por el Festival del Bambuco y su cercanía al desierto de la Tatacoa.' },
    'La Guajira': { region: 'Caribe', capital: 'Riohacha', capitalDesc: 'Capital frente al mar Caribe en el extremo norte, tierra del pueblo wayúu, los flamencos y los paisajes desérticos.' },
    'Magdalena': { region: 'Caribe', capital: 'Santa Marta', capitalDesc: 'Bahía histórica junto a la Sierra Nevada y puerta al Parque Tayrona; la ciudad más antigua de Colombia.' },
    'Meta': { region: 'Orinoquía', capital: 'Villavicencio', capitalDesc: 'Puerta al Llano desde Bogotá; dinamiza el comercio, el turismo llanero y la producción agropecuaria del oriente.' },
    'Nariño': { region: 'Pacífica / Andina', capital: 'Pasto', capitalDesc: 'Ciudad sorpresa al pie del volcán Galeras, famosa por el Carnaval de Negros y Blancos y sus artesanías en barniz.' },
    'Norte de Santander': { region: 'Andina', capital: 'Cúcuta', capitalDesc: 'Principal paso fronterizo terrestre con Venezuela; importante centro comercial e histórico en el nororiente del país.' },
    'Putumayo': { region: 'Amazonía', capital: 'Mocoa', capitalDesc: 'Capital en el piedemonte amazónico rodeada de cascadas, selva húmeda y caminos hacia el sur del país.' },
    'Quindío': { region: 'Andina', capital: 'Armenia', capitalDesc: 'Corazón del Eje Cafetero, distinguido por sus fincas de café, parques temáticos y arquitectura de bahareque.' },
    'Risaralda': { region: 'Andina', capital: 'Pereira', capitalDesc: 'Querendona, trasnochadora y morena: centro comercial, cafetero y de servicios clave del occidente andino.' },
    'San Andrés y Providencia': { region: 'Insular', capital: 'San Andrés', capitalDesc: 'Archipiélago caribeño reserva de biósfera Seaflower, célebre por su mar de siete colores y la cultura raizal.' },
    'Santander': { region: 'Andina', capital: 'Bucaramanga', capitalDesc: 'La Ciudad de los Parques en la cordillera Oriental; centro universitario, empresarial y de deportes de aventura.' },
    'Sucre': { region: 'Caribe', capital: 'Sincelejo', capitalDesc: 'Capital de las Sabanas de Sucre, cercana al golfo de Morrosquillo y referente ganadero y cultural del Caribe.' },
    'Tolima': { region: 'Andina', capital: 'Ibagué', capitalDesc: 'Capital Musical de Colombia al pie de los nevados del Tolima, sede del Festival Folclórico Colombiano.' },
    'Valle del Cauca': { region: 'Pacífica / Andina', capital: 'Cali', capitalDesc: 'Capital Mundial de la Salsa y polo económico del suroccidente colombiano, con fuerte industria y cultura deportiva.' },
    'Vaupés': { region: 'Amazonía', capital: 'Mitú', capitalDesc: 'Capital selvática sobre el río Vaupés, rodeada de bosques primarios y comunidades indígenas de gran riqueza lingüística.' },
    'Vichada': { region: 'Orinoquía', capital: 'Puerto Carreño', capitalDesc: 'Capital en la confluencia de los ríos Meta y Orinoco, en frontera con Venezuela, con paisajes de sabana y piedra.' },
  };
  const deptSelect = document.querySelector('#w-dept-select');
  const muniSearch = document.querySelector('#w-muni-search');
  const muniSearchLabel = document.querySelector('#w-muni-search-label');
  const muniGrid = document.querySelector('#w-muni-grid');
  const muniDetailEl = document.querySelector('#w-muni-detail');
  const muniMetaEl = document.querySelector('#w-muni-meta');
  const muniNameEl = document.querySelector('#w-muni-name');
  const muniDescEl = document.querySelector('#w-muni-desc');
  let muniSwapTimer = null;
  let activeDept = initialDept;
  let activeMuni = initialMuni;

  const loadColombiaInfo = () => {
    if (window.__redColombiaInfo) return Promise.resolve(window.__redColombiaInfo);
    if (window.__redColombiaInfoPromise) return window.__redColombiaInfoPromise;
    window.__redColombiaInfoPromise = fetch('./colombia-info.json', { credentials: 'same-origin' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data && typeof data === 'object') window.__redColombiaInfo = data;
        return window.__redColombiaInfo || null;
      })
      .catch(() => null);
    return window.__redColombiaInfoPromise;
  };

  const getMuniDetail = (dept, muni) => {
    if (dept === 'Córdoba' && CORDOBA_INFO[muni]) {
      return {
        meta: `Córdoba · Subregión ${CORDOBA_INFO[muni].subregion}`,
        desc: CORDOBA_INFO[muni].desc,
      };
    }
    const dInfo = DEPT_INFO[dept];
    const ext = window.__redColombiaInfo?.[dept]?.[muni];
    if (Array.isArray(ext) && ext[0] && ext[1]) {
      const capTag = dInfo && dInfo.capital === muni && dept !== 'Bogotá D.C.' ? ' · Capital' : '';
      return {
        meta: `${dept} · ${ext[0]}${capTag}`,
        desc: ext[1],
      };
    }
    if (dInfo && dInfo.capital === muni) {
      return {
        meta: `${dept} · Región ${dInfo.region} · Capital`,
        desc: dInfo.capitalDesc,
      };
    }
    return {
      meta: `${dept} · Región ${dInfo?.region || 'Colombia'}`,
      desc: window.__redColombiaInfo
        ? `Localidad de la región ${dInfo?.region || 'colombiana'} en el departamento de ${dept}.`
        : 'Cargando reseña cultural del municipio…',
    };
  };

  const selectMunicipality = (dept, muni, { animate = true } = {}) => {
    activeMuni = muni;
    const info = getMuniDetail(dept, muni);
    muniGrid?.querySelectorAll('.w-muni-chip').forEach((el) => {
      const active = el.dataset.wMuni === muni;
      el.classList.toggle('is-active', active);
      el.setAttribute('aria-pressed', String(active));
    });
    const applyMuni = () => {
      if (muniMetaEl) muniMetaEl.textContent = info.meta;
      if (muniNameEl) muniNameEl.textContent = muni;
      if (muniDescEl) muniDescEl.textContent = info.desc;
      muniDetailEl?.classList.remove('is-swapping');
    };
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (!animate || reduced || !muniDetailEl) { applyMuni(); return; }
    clearTimeout(muniSwapTimer);
    muniDetailEl.classList.add('is-swapping');
    applyMuni();
    requestAnimationFrame(() => muniDetailEl.classList.remove('is-swapping'));
  };

  // Precargar descripciones culturales en segundo plano para respuesta inmediata
  loadColombiaInfo().then((data) => {
    if (!data || !muniNameEl?.isConnected) return;
    if (activeDept === 'Córdoba' && CORDOBA_INFO[activeMuni]) return;
    selectMunicipality(activeDept, activeMuni, { animate: false });
  });

  const renderDepartmentMunis = (dept) => {
    activeDept = dept;
    const list = ((window.COLOMBIA_DIVIPOLA && window.COLOMBIA_DIVIPOLA[dept]) || []).slice().sort((a, b) => a.localeCompare(b, 'es-CO'));
    const defaultMuni = list[0] || dept;
    if (muniSearchLabel) muniSearchLabel.textContent = `Buscar municipio de ${dept}`;
    if (muniSearch) muniSearch.value = '';
    if (muniGrid) {
      muniGrid.innerHTML = list.map((name) => `
        <button type="button" class="w-muni-chip ${name === defaultMuni ? 'is-active' : ''}" data-w-muni="${escapeHtml(name)}" aria-pressed="${name === defaultMuni ? 'true' : 'false'}">
          <span>${escapeHtml(name)}</span>
        </button>
      `).join('');
      muniGrid.scrollTop = 0;
    }
    selectMunicipality(dept, defaultMuni, { animate: true });
  };

  deptSelect?.addEventListener('change', () => {
    renderDepartmentMunis(deptSelect.value);
  });
  muniGrid?.addEventListener('click', (event) => {
    const btn = event.target instanceof Element ? event.target.closest('[data-w-muni]') : null;
    if (!btn) return;
    selectMunicipality(activeDept, btn.dataset.wMuni || '', { animate: true });
  });
  muniSearch?.addEventListener('input', () => {
    const q = muniSearch.value.trim().toLocaleLowerCase('es-CO');
    muniGrid?.querySelectorAll('[data-w-muni]').forEach((el) => {
      const match = !q || (el.dataset.wMuni || '').toLocaleLowerCase('es-CO').includes(q);
      el.hidden = !match;
    });
  });

  // Pestañas de seguimiento (contenido real del sistema)
  const tabContent = {
    indicadores: {
      title: 'Panel de indicadores',
      desc: 'Visualiza el estado operativo de la campaña con métricas calculadas automáticamente a partir de registros elegibles.',
      bullets: [
        'Conteo separado de registros verificados, pendientes, inválidos y retirados.',
        'Cumplimiento de metas calculado únicamente sobre simpatizantes elegibles.',
        'Sincronización en vivo sin necesidad de recargar la página.',
      ],
    },
    distribucion: {
      title: 'Distribución territorial',
      desc: 'Consulta cómo se organiza la campaña entre municipios, barrios y veredas respetando los límites de cada zona.',
      bullets: [
        'Estructura departamental o municipal según el alcance configurado.',
        'Localidades vinculadas únicamente a su municipio correspondiente.',
        'Comparación territorial para candidato y jefe de campaña.',
      ],
    },
    coordinadores: {
      title: 'Seguimiento de coordinadores',
      desc: 'Cada coordinador supervisa su zona asignada y acompaña el trabajo de sus líderes y testigos de mesa.',
      bullets: [
        'Metas individuales con porcentaje de avance automático.',
        'Control de testigos por mesa con liberación ante inasistencia.',
        'Auditoría de cambios con autor, rol y fecha.',
      ],
    },
    reportes: {
      title: 'Reportes descargables',
      desc: 'Exporta información estructurada para revisión ejecutiva o respaldo operativo en hojas de cálculo.',
      bullets: [
        'Exportación en Excel (.xlsx) y CSV con columnas independientes.',
        'Reportes acotados automáticamente al alcance del rol.',
        'Descargas registradas en el historial de auditoría.',
      ],
    },
  };
  const tabPanel = document.querySelector('#w-tab-panel');
  let tabSwapTimer = null;
  document.querySelectorAll('[data-w-tab]').forEach((tabBtn) => {
    tabBtn.addEventListener('click', () => {
      const key = tabBtn.dataset.wTab;
      const item = tabContent[key];
      if (!item || !tabPanel) return;
      document.querySelectorAll('[data-w-tab]').forEach((b) => {
        const active = b === tabBtn;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-selected', String(active));
      });
      const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      const renderTabBody = () => {
        tabPanel.innerHTML = `
          <div>
            <h3>${escapeHtml(item.title)}</h3>
            <p>${escapeHtml(item.desc)}</p>
          </div>
          <ul class="w-check-list">
            ${item.bullets.map((b) => `<li>${icon('check')}<span>${escapeHtml(b)}</span></li>`).join('')}
          </ul>
        `;
        requestAnimationFrame(() => tabPanel.classList.remove('is-swapping'));
      };
      if (reduced) { renderTabBody(); return; }
      clearTimeout(tabSwapTimer);
      tabPanel.classList.add('is-swapping');
      renderTabBody();
    });
  });

  // Barra de progreso de scroll y tilt sutil 3D (con limpieza y respeto a reduced-motion)
  const progressBar = document.querySelector('#w-scroll-progress');
  const showcaseEl = document.querySelector('.w-showcase');
  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const finePointer = window.matchMedia?.('(hover: hover) and (pointer: fine)').matches;
  let scrollRaf = 0;
  const updateScrollProgress = () => {
    scrollRaf = 0;
    if (!progressBar || document.visibilityState === 'hidden') return;
    const maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
    const ratio = Math.max(0, Math.min(1, window.scrollY / maxScroll));
    progressBar.style.transform = `scaleX(${ratio.toFixed(4)})`;
  };
  const onScroll = () => {
    if (!scrollRaf) scrollRaf = requestAnimationFrame(updateScrollProgress);
  };
  if (!reducedMotion && progressBar) {
    window.addEventListener('scroll', onScroll, { passive: true });
    updateScrollProgress();
  }
  if (!reducedMotion && finePointer && showcaseEl) {
    let tiltRaf = 0;
    let targetX = 0;
    let targetY = 0;
    const applyTilt = () => {
      tiltRaf = 0;
      if (document.visibilityState === 'hidden') return;
      showcaseEl.style.setProperty('--tilt-x', `${targetX.toFixed(2)}deg`);
      showcaseEl.style.setProperty('--tilt-y', `${targetY.toFixed(2)}deg`);
    };
    showcaseEl.addEventListener('pointermove', (e) => {
      const rect = showcaseEl.getBoundingClientRect();
      const px = (e.clientX - rect.left) / Math.max(1, rect.width) - 0.5;
      const py = (e.clientY - rect.top) / Math.max(1, rect.height) - 0.5;
      targetX = -py * 4.4;
      targetY = px * 4.4;
      if (!tiltRaf) tiltRaf = requestAnimationFrame(applyTilt);
    }, { passive: true });
    showcaseEl.addEventListener('pointerleave', () => {
      targetX = 0;
      targetY = 0;
      if (!tiltRaf) tiltRaf = requestAnimationFrame(applyTilt);
    });
  }

  // Limpiar cualquier #hash de la URL y arrancar siempre arriba al refrescar la portada
  if (typeof history !== 'undefined') {
    try { history.scrollRestoration = 'manual'; } catch { /* noop */ }
    if (window.location.hash) {
      try { history.replaceState(null, '', `${window.location.pathname}${window.location.search}`); } catch { /* noop */ }
    }
  }
  window.scrollTo(0, 0);

  // Scroll suave sin añadir #hash a la barra de direcciones
  document.querySelectorAll('.welcome-root a[href^="#"]').forEach((anchor) => {
    anchor.addEventListener('click', (event) => {
      const targetId = (anchor.getAttribute('href') || '').slice(1);
      if (!targetId) return;
      event.preventDefault();
      if (targetId === 'inicio') {
        window.scrollTo({ top: 0, behavior: reducedMotion ? 'auto' : 'smooth' });
      } else {
        const el = document.getElementById(targetId);
        el?.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'start' });
      }
      if (window.location.hash) {
        try { history.replaceState(null, '', `${window.location.pathname}${window.location.search}`); } catch { /* noop */ }
      }
    });
  });

  bindScrollReveals();
}

/* Autenticación */
const REMEMBERED_USER_KEY = 'red_electoral_remembered_user';

function getRememberedUsername() {
  try { return String(localStorage.getItem(REMEMBERED_USER_KEY) || '').trim(); } catch { return ''; }
}

function setRememberedUsername(username, remember) {
  try {
    const clean = String(username || '').trim();
    if (remember && clean) localStorage.setItem(REMEMBERED_USER_KEY, clean);
    else localStorage.removeItem(REMEMBERED_USER_KEY);
  } catch { /* almacenamiento opcional */ }
}

function renderLogin(error = '', suspended = null, usernameValue = '', mfaRequired = false) {
  const rememberedUser = getRememberedUsername();
  const resolvedUsername = usernameValue || rememberedUser;
  const rememberChecked = Boolean(rememberedUser);
  const staticNotice = isStaticPreview()
    ? `<div class="notice auth-notice">${icon('info')}<span>Esta es la vista pública en GitHub Pages. Para iniciar sesión con cuentas reales, ejecuta el servidor Node.js (<code>node server.mjs</code>) o publícalo en un hosting Node.</span></div>`
    : '';
  const suspensionHtml = suspended
    ? `<div class="suspension-alert" role="alert">
        <div class="suspension-alert-head">
          <span class="pill pill-red">${suspended.scope === 'campaign' ? 'Campaña suspendida' : 'Cuenta suspendida'}</span>
          ${suspended.byRole ? `<span class="pill pill-amber">${escapeHtml(suspended.byRole)}</span>` : ''}
        </div>
        <strong>${suspended.scope === 'campaign' ? `Campaña "${escapeHtml(suspended.campaignName || 'tu campaña')}" suspendida` : 'Tu cuenta ha sido suspendida'}</strong>
        <p class="suspension-alert-by">Suspendida por: <span>${escapeHtml(suspended.byName || 'Administración')}${suspended.byRole ? ` (${escapeHtml(suspended.byRole)})` : ''}${suspended.byUsername ? ` · @${escapeHtml(suspended.byUsername)}` : ''}</span></p>
        <p class="suspension-alert-note">Comunícate con esta persona o con el administrador de tu campaña si necesitas reactivar tu acceso.</p>
      </div>`
    : error
      ? `<p class="form-error" role="alert">${escapeHtml(error)}</p>`
      : '';
  app.innerHTML = `<section class="auth-stage" aria-label="Inicio de sesión">
    ${renderBackdrop()}
    <a class="auth-back-home" href="./" aria-label="Volver al inicio de ${escapeHtml(BRAND.name)}">${icon('back')}${BRAND.logoImg('auth-back-mark', { decorative: true })}<span>${escapeHtml(BRAND.name)}</span></a>
    <div class="auth-wrapper">
      <div class="auth-panel auth-login-panel">
        <div class="auth-brand-lockup">${BRAND.logoImg('auth-brand-logo', { alt: BRAND.name })}<span class="auth-brand-name">${escapeHtml(BRAND.name)}</span></div>
        <h1>Bienvenido</h1>
        <p class="auth-subtitle">Inicia sesión para continuar en ${escapeHtml(BRAND.name)}</p>
        ${staticNotice}
        <form id="login-form">
          <div class="auth-input-group">
            <div class="auth-electric-glow" aria-hidden="true"></div>
            <div class="auth-electric-border" aria-hidden="true"></div>
            <input type="text" id="username" name="username" placeholder=" " autocomplete="username" autocapitalize="none" spellcheck="false" required autofocus value="${escapeHtml(resolvedUsername)}" />
            <label for="username">Usuario</label>
          </div>
          <div class="auth-input-group auth-input-with-toggle">
            <div class="auth-electric-glow" aria-hidden="true"></div>
            <div class="auth-electric-border" aria-hidden="true"></div>
            <input type="password" id="password" name="password" placeholder=" " autocomplete="current-password" required />
            <label for="password">Contraseña</label>
            <button type="button" class="auth-password-toggle" data-toggle-password="password" aria-label="Mostrar contraseña" aria-pressed="false">${icon('eye')}</button>
          </div>
          ${mfaRequired ? `<div class="auth-input-group">
            <div class="auth-electric-glow" aria-hidden="true"></div>
            <div class="auth-electric-border" aria-hidden="true"></div>
            <input type="text" id="totp-code" name="totpCode" placeholder=" " inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required />
            <label for="totp-code">Código de verificación (6 dígitos)</label>
          </div>` : ''}
          <div class="hp-field" aria-hidden="true"><label for="hp-website">Sitio web</label><input id="hp-website" name="website" type="text" tabindex="-1" autocomplete="off" /></div>
          <div class="auth-options">
            <label class="auth-checkbox">
              <input type="checkbox" id="remember-username" ${rememberChecked ? 'checked' : ''} />
              <span>Recordar usuario</span>
            </label>
            <button type="button" class="auth-link-btn" id="auth-forgot-btn" aria-expanded="false" aria-controls="auth-forgot-note">¿Olvidaste tu clave?</button>
          </div>
          <div class="auth-help-note" id="auth-forgot-note" hidden>
            Si olvidaste tu contraseña, pídele al administrador de tu campaña restablecerla en <strong>Equipo y roles</strong> o <strong>Usuarios y contraseñas</strong>.
          </div>
          ${suspensionHtml}
          <button type="submit" class="auth-main-btn"><span>Iniciar sesión</span></button>
        </form>
      </div>
    </div>
    <p class="auth-quiet-footer">${escapeHtml(BRAND.institutionalName)} · <a href="./privacidad.html">Privacidad</a> · <a href="./terminos.html">Términos</a></p>
  </section>`;

  const forgotBtn = document.querySelector('#auth-forgot-btn');
  const forgotNote = document.querySelector('#auth-forgot-note');
  forgotBtn?.addEventListener('click', () => {
    if (!forgotNote) return;
    const willOpen = forgotNote.hidden;
    forgotNote.hidden = !willOpen;
    forgotBtn.setAttribute('aria-expanded', String(willOpen));
  });
  document.querySelector('#login-form')?.addEventListener('submit', login);
  bindPasswordToggles();
}

async function login(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const formData = new FormData(form);
  const username = String(formData.get('username') || '').trim();
  const password = String(formData.get('password') || '');
  const totpCode = String(formData.get('totpCode') || '').replace(/\s+/g, '');
  const website = String(formData.get('website') || '');
  const remember = Boolean(form.querySelector('#remember-username')?.checked);
  if (!username || !password) {
    renderLogin('Ingresa tu usuario y contraseña.', null, username);
    return;
  }
  const button = form.querySelector('button[type="submit"]');
  const label = button?.querySelector('span');
  if (button) button.disabled = true;
  if (label) label.textContent = 'Ingresando…';
  try {
    const payload = { username, password, website, ...(totpCode ? { totpCode } : {}) };
    const result = await api('/api/login', { method: 'POST', body: JSON.stringify(payload) });
    if (result?.mfaRequired) {
      renderLogin('Ingresa el código de 6 dígitos de tu aplicación autenticadora o SMS.', null, username, true);
      const pwInput = document.querySelector('#password');
      if (pwInput) pwInput.value = password;
      document.querySelector('#totp-code')?.focus();
      return;
    }
    setRememberedUsername(username, remember);
    resetSessionUiState();
    sessionExpiredLock = false;
    lastUserActivityAt = Date.now();
    lastActivityPingAt = Date.now();
    idleWarned = false;
    state = normalizePersonNamesInTree(await api('/api/state'));
    lastSyncSignature = state?.syncSignature || '';
    applyServerSessionMeta(state?.sessionMeta);
    startIdleMonitor();
    cleanAuthenticatedUrl();
    render();
    showToast(`Hola, ${formatPersonName(result.user.displayName)}`);
  } catch (error) {
    renderLogin(error.message, error.data?.suspended || null, username, Boolean(totpCode));
  }
}

function renderPasswordChange(error = '') {
  app.innerHTML = `<section class="auth-stage" aria-label="Cambio de contraseña">
    ${renderBackdrop()}
    <div class="auth-wrapper">
      <div class="auth-panel auth-single-panel">
        <div class="auth-brand-lockup">${BRAND.logoImg('auth-brand-logo', { alt: BRAND.name })}<span class="auth-brand-name">${escapeHtml(BRAND.name)}</span></div>
        <h1>Elige tu contraseña</h1>
        <p class="auth-subtitle">Por seguridad, cambia la contraseña temporal antes de continuar.</p>
        <form id="change-password-form">
          <div class="auth-input-group auth-input-with-toggle">
            <div class="auth-electric-glow" aria-hidden="true"></div>
            <div class="auth-electric-border" aria-hidden="true"></div>
            <input id="new-password" name="password" type="password" placeholder=" " autocomplete="new-password" minlength="12" required />
            <label for="new-password">Nueva contraseña</label>
            <button type="button" class="auth-password-toggle" data-toggle-password="new-password" aria-label="Mostrar contraseña" aria-pressed="false">${icon('eye')}</button>
          </div>
          <p class="auth-field-hint">Usa al menos 12 caracteres.</p>
          <div class="auth-input-group auth-input-with-toggle">
            <div class="auth-electric-glow" aria-hidden="true"></div>
            <div class="auth-electric-border" aria-hidden="true"></div>
            <input id="confirm-password" name="confirmPassword" type="password" placeholder=" " autocomplete="new-password" minlength="12" required />
            <label for="confirm-password">Confirmar contraseña</label>
            <button type="button" class="auth-password-toggle" data-toggle-password="confirm-password" aria-label="Mostrar contraseña" aria-pressed="false">${icon('eye')}</button>
          </div>
          ${error ? `<p class="form-error" role="alert">${escapeHtml(error)}</p>` : ''}
          <button type="submit" class="auth-main-btn"><span>Guardar contraseña</span></button>
        </form>
        <div class="auth-switch-area auth-single-foot">
          <button type="button" class="auth-link-btn auth-logout-link" id="auth-logout-btn">Cerrar sesión</button>
        </div>
      </div>
    </div>
    <p class="auth-quiet-footer">${escapeHtml(BRAND.institutionalName)} · <a href="./privacidad.html">Privacidad</a> · <a href="./terminos.html">Términos</a></p>
  </section>`;
  document.querySelector('#change-password-form')?.addEventListener('submit', changePassword);
  document.querySelector('#auth-logout-btn')?.addEventListener('click', confirmLogout);
  bindPasswordToggles();
}

async function changePassword(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const data = Object.fromEntries(new FormData(form));
  const passErr = validateClientPassword(data.password);
  if (passErr) return renderPasswordChange(passErr);
  if (data.password !== data.confirmPassword) return renderPasswordChange('Las contraseñas no coinciden.');
  await withSubmitBusy(form, async () => {
    try {
      const result = await api('/api/change-password', { method: 'POST', body: JSON.stringify({ ...data, csrf: state.csrf }) });
      state.csrf = result.csrf;
      await refreshState();
      showToast('Contraseña actualizada');
    } catch (error) { renderPasswordChange(error.message); }
  }, 'Guardando…');
}

function pageIntro(title, copy = '', eyebrow = BRAND.name, meta = '') {
  const eyebrowHtml = eyebrow ? `<p class="context-label"><span class="context-dot"></span>${escapeHtml(eyebrow)}</p>` : '';
  const copyHtml = copy ? `<p class="intro-copy">${escapeHtml(copy)}</p>` : '';
  return `<div class="page-intro anim-rise" style="--stagger:0"><div>${eyebrowHtml}<h1>${escapeHtml(title)}</h1>${copyHtml}</div>${meta ? `<div class="intro-meta">${meta}</div>` : ''}</div>`;
}

function stepsBar(current) {
  const items = [
    ['Candidato', 'Cuenta principal'], ['Campaña', 'Alcance territorial'], ['Jefe', 'Equipo de campaña'],
  ];
  return `<div class="steps-bar" aria-label="Pasos de configuración">${items.map(([title, detail], index) => {
    const status = index + 1 < current ? 'is-done' : index + 1 === current ? 'is-current' : '';
    const mark = index + 1 < current ? icon('check') : String(index + 1);
    return `<div class="step-item ${status}" ${index + 1 === current ? 'aria-current="step"' : ''}><span class="step-number">${mark}</span><span class="step-label"><strong>${title}</strong><span>${detail}</span></span></div>`;
  }).join('')}</div>`;
}

function sidePanel(campaign = state.campaign, candidate = null, chief = null) {
  const location = campaign ? campaign.scope_type === 'department' ? `Departamento de ${campaign.department}` : `${campaign.municipality}, ${campaign.department}` : 'El territorio aparecerá aquí';
  const roles = [
    ['Candidato', candidate?.display_name || candidate?.displayName, Boolean(candidate && !candidate.blocked)],
    ['Jefe de campaña', chief?.display_name || chief?.displayName, Boolean(chief && !chief.blocked)],
  ];
  return `<aside class="side-stack anim-rise" style="--stagger:2">
    <section class="side-panel" data-glass><div class="side-panel-head"><h3>Tu campaña</h3><span class="preview-tag">Vista previa</span></div><div class="campaign-preview"><p class="preview-campaign-name">${escapeHtml(campaign?.name || campaignDraft.name || 'Nombre de campaña')}</p><div class="preview-location">${icon('pin')}${escapeHtml(location)}</div><div class="preview-divider"></div><div class="preview-roles">${roles.map(([role, name, ready]) => `<div class="role-preview"><span class="role-info"><span class="role-avatar ${ready ? 'ready' : ''}">${ready ? escapeHtml(initials(name)) : '—'}</span><span class="role-name"><strong>${role}</strong><span>${ready ? escapeHtml(name) : 'Pendiente de crear'}</span></span></span><span class="role-status ${ready ? 'ready' : ''}">${ready ? 'Lista' : 'Pendiente'}</span></div>`).join('')}</div></div></section>
    <section class="side-panel" data-glass><div class="side-panel-head"><h3>Acceso protegido</h3></div><div class="aside-list"><div class="aside-list-row">${icon('lock')}<span>Las contraseñas se guardan protegidas en el servidor.</span></div><div class="aside-list-row">${icon('people')}<span>Los electores no necesitan una cuenta para estar en el registro.</span></div></div></section>
    <p class="side-caption">${icon('info')} Este espacio es para una sola campaña regional. El territorio podrá ser un departamento o un municipio.</p>
  </aside>`;
}

function renderShell({ title, description, eyebrow, step, content, campaign = state.campaign, candidate = null, chief = null }) {
  renderWithSidebar(`${pageIntro(title, description, eyebrow, `${icon('clock', 'meta-clock')} Configuración inicial`)}<div class="setup-layout"><section class="workspace anim-rise" style="--stagger:1" data-glass>${stepsBar(step)}<div class="step-content">${content}</div></section>${sidePanel(campaign, candidate, chief)}</div>`);
}

/* Administración global */
function getAdminOverview() {
  if (state.systemOverview) return state.systemOverview;
  const accounts = [];
  if (state.user) {
    accounts.push({
      id: state.user.id,
      displayName: state.user.displayName,
      username: state.user.username,
      role: state.user.role,
      blocked: false,
      mustChangePassword: Boolean(state.user.mustChangePassword),
    });
  }
  if (state.candidate) {
    accounts.push({
      id: state.candidate.id,
      displayName: state.candidate.display_name,
      username: state.candidate.username,
      role: 'candidate',
      blocked: Boolean(state.candidate.blocked),
      mustChangePassword: Boolean(state.candidate.mustChangePassword),
    });
  }
  return {
    accounts,
    counts: {
      totalUsers: accounts.length,
      activeUsers: accounts.filter((a) => !a.blocked).length,
      blockedUsers: accounts.filter((a) => a.blocked).length,
      municipalities: 0,
      localities: 0,
    },
  };
}

function renderAdmin(error = '') {
  if (activeNav === 'campaign') return renderAdminCampaign();
  if (activeNav === 'users') return renderAdminUsers(error);
  if (activeNav === 'api-config') return renderAdminApiConfig();
  if (activeNav === 'api-usage') return renderAdminApiUsage();
  return renderAdminDashboard();
}

function renderAdminDashboard() {
  const campaign = state.campaign;
  const overview = getAdminOverview();
  const counts = overview.counts;
  const campaignsList = Array.isArray(state.campaigns) && state.campaigns.length
    ? state.campaigns
    : (campaign ? [campaign] : []);
  const activeCampaigns = campaignsList.filter((c) => c.status !== 'suspended').length;
  const suspendedCampaigns = campaignsList.length - activeCampaigns;
  const totalQueries = Number(state.apiUsage?.totalQueries || 0);
  const apiCfg = state.apiConfig;
  const apiLabel = !apiCfg?.baseUrl
    ? 'Pendiente'
    : apiCfg.lastTestStatus === 'ok'
      ? 'Verificada'
      : apiCfg.lastTestStatus === 'error'
        ? 'Con error'
        : 'Lista';
  const apiTone = !apiCfg?.baseUrl
    ? 'pill-amber'
    : apiCfg.lastTestStatus === 'error'
      ? 'pill-red'
      : 'pill-green';

  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const campaignsSub = campaignsList.length === 0
    ? 'Sin campañas aún'
    : suspendedCampaigns > 0
      ? `${plural(activeCampaigns, 'activa', 'activas')} · ${plural(suspendedCampaigns, 'suspendida', 'suspendidas')}`
      : `${plural(activeCampaigns, 'activa', 'activas')}`;
  const usersSub = `${plural(counts.activeUsers, 'activa', 'activas')} · ${counts.blockedUsers} bloq.`;

  const recentCampaignsHtml = campaignsList.length === 0
    ? `
      <div class="empty-state" style="padding:22px 16px">
        <p style="margin:0 0 14px;color:var(--subtle)">Todavía no hay campañas creadas.</p>
        <button class="button button-primary button-sm" type="button" data-dash-new-campaign>${icon('plus')} Crear primera campaña</button>
      </div>
    `
    : `<div class="grouped-list">
        ${campaignsList.slice(0, 4).map((c) => {
          const cid = Number(c.id || 1);
          const isSuspended = c.status === 'suspended';
          const userCount = overview.accounts.filter((a) => Number(a.campaignId || 0) === cid && a.role !== 'global_admin').length;
          const place = c.municipality ? `${c.municipality}, ${c.department}` : c.department;
          const metaLine = c.candidate_name ? `${place} · ${c.candidate_name}` : place;
          return `
            <div class="grouped-row">
              <div class="grouped-row-main">
                <span class="member-avatar ${isSuspended ? 'is-blocked' : ''}">${escapeHtml(initials(c.name))}</span>
                <div class="grouped-row-copy">
                  <strong>${escapeHtml(c.name)}</strong>
                  <span>${escapeHtml(metaLine)}</span>
                </div>
              </div>
              <div class="grouped-row-end">
                <span class="pill">${plural(userCount, 'usuario', 'usuarios')}</span>
                <span class="pill ${isSuspended ? 'pill-amber' : 'pill-green'}">${isSuspended ? 'Suspendida' : 'Activa'}</span>
              </div>
            </div>
          `;
        }).join('')}
      </div>`;

  renderWithSidebar(`
    ${pageIntro('Panel general', '', '')}

    <div class="metrics-strip metrics-strip-3">
      <button type="button" class="metric-pill metric-pill-link anim-rise" style="--stagger:1" data-glass data-admin-jump="campaign">
        <span>Campañas</span>
        <strong data-count="${campaignsList.length}">${campaignsList.length}</strong>
        <small>${escapeHtml(campaignsSub)}</small>
      </button>
      <button type="button" class="metric-pill metric-pill-link anim-rise" style="--stagger:2" data-glass data-admin-jump="users">
        <span>Usuarios</span>
        <strong data-count="${counts.totalUsers}">${counts.totalUsers}</strong>
        <small>${escapeHtml(usersSub)}</small>
      </button>
      <button type="button" class="metric-pill metric-pill-link anim-rise" style="--stagger:3" data-glass data-admin-jump="api-config">
        <span>API electoral</span>
        <strong>${escapeHtml(apiLabel)}</strong>
        <small>${plural(totalQueries, 'consulta realizada', 'consultas realizadas')}</small>
      </button>
    </div>

    <div class="dash-grid-balanced">
      <section class="glass-card anim-rise" style="--stagger:3" data-glass>
        <div class="glass-card-head">
          <div><h2>Campañas</h2><p>Vista rápida de las campañas registradas.</p></div>
          <button class="button button-secondary button-sm" type="button" data-admin-jump="campaign">Administrar</button>
        </div>
        ${recentCampaignsHtml}
      </section>

      <section class="glass-card anim-rise" style="--stagger:4" data-glass>
        <div class="glass-card-head">
          <div><h2>Conexión API</h2><p>Estado del enlace externo de consulta.</p></div>
          <span class="pill ${apiTone}">${escapeHtml(apiLabel)}</span>
        </div>
        <div class="grouped-list">
          <div class="grouped-row">
            <span class="kv-label">Endpoint</span>
            <strong class="kv-value" style="max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(apiCfg?.baseUrl || 'Sin configurar')}</strong>
          </div>
          <div class="grouped-row">
            <span class="kv-label">Consultas</span>
            <strong class="kv-value">${totalQueries}</strong>
          </div>
        </div>
        <div class="action-row">
          <button class="button button-secondary" type="button" data-admin-jump="api-config">${icon('shield')} ${apiCfg?.baseUrl ? 'Gestionar API' : 'Configurar API'}</button>
        </div>
      </section>
    </div>
  `);

  document.querySelectorAll('[data-admin-jump]').forEach((btn) => btn.addEventListener('click', () => {
    const sharedEl = findCardTitleElement(btn);
    const fromNav = activeNav;
    const toNav = btn.dataset.adminJump;
    const srcSel = describeCardTitleSelector(btn);
    transitionView(() => {
      activeNav = toNav;
      activeDrawer = null;
      adminCampaignDrawer = null;
      adminUserAction = null;
      render();
    }, {
      sharedEl,
      targetSelector: '.page-intro h1',
      mode: 'nav',
      returnOrigin: srcSel ? { type: 'nav', fromNav, toNav, sourceSelector: srcSel } : null,
    });
  }));
  document.querySelectorAll('[data-dash-new-campaign]').forEach((btn) => btn.addEventListener('click', () => {
    activeNav = 'campaign';
    activeDrawer = null;
    adminUserAction = null;
    adminCampaignDrawer = buildAdminCampaignDraft(null);
    render();
  }));
  animateCounters();
}

let outsideClickBound = false;
function bindCampaignDrawerOutsideClick() {
  outsideClickBound = true;
}

function buildAdminCampaignDraft(campaign = null) {
  if (!campaign) {
    return {
      mode: 'create',
      name: '',
      candidateName: '',
      candidateDocument: '',
      candidatePhone: '',
      department: '',
      municipality: '',
      customMunicipality: '',
      useCustomMuni: false,
    };
  }
  const munis = getColombiaMunicipalities(campaign.department);
  const currentMuni = campaign.municipality || '';
  const isWholeDept = campaign.scope_type === 'department' && !currentMuni;
  const inCatalog = !currentMuni || munis.includes(currentMuni);
  return {
    mode: 'edit',
    campaignId: Number(campaign.id),
    name: campaign.name || '',
    candidateName: campaign.candidate_name || '',
    candidateDocument: campaign.candidate_document || '',
    candidatePhone: campaign.candidate_phone || '',
    department: campaign.department || '',
    municipality: isWholeDept ? '__all__' : inCatalog ? currentMuni : '__other__',
    customMunicipality: inCatalog ? '' : currentMuni,
    useCustomMuni: Boolean(!isWholeDept && currentMuni && !inCatalog),
  };
}

function renderAdminCampaignEditorForm(draft, formId, submitLabel) {
  const departments = getColombiaDepartments();
  const hasKnownDept = !draft.department || departments.includes(draft.department);
  const municipalities = getColombiaMunicipalities(draft.department);
  const selectedMuni = draft.useCustomMuni ? '__other__' : draft.municipality;

  return `
    <form id="${formId}">
      <div class="form-grid">
        <div class="field span-2">
          <label for="${formId}-name">Nombre de la campaña</label>
          <input id="${formId}-name" name="name" required maxlength="80" value="${escapeHtml(draft.name)}" placeholder="Ej. Unidos por Antioquia 2027" />
        </div>
        <div class="field span-2">
          <label for="${formId}-cand-name">Nombre del candidato</label>
          <input id="${formId}-cand-name" name="candidateName" required maxlength="80" value="${escapeHtml(draft.candidateName)}" placeholder="Nombre completo del candidato" />
        </div>
        <div class="field">
          <label for="${formId}-cand-doc">Número de documento</label>
          <input id="${formId}-cand-doc" name="candidateDocument" required maxlength="30" inputmode="numeric" value="${escapeHtml(draft.candidateDocument)}" placeholder="Ej. 1020304050" />
        </div>
        <div class="field">
          <label for="${formId}-cand-phone">Teléfono</label>
          <input id="${formId}-cand-phone" name="candidatePhone" type="tel" required maxlength="25" inputmode="tel" value="${escapeHtml(draft.candidatePhone)}" placeholder="Ej. 3001234567" />
        </div>
        <div class="field">
          <label for="${formId}-dept">Departamento</label>
          <select id="${formId}-dept" name="department" required>
            <option value="">Selecciona departamento</option>
            ${!hasKnownDept ? `<option value="${escapeHtml(draft.department)}" selected>${escapeHtml(draft.department)}</option>` : ''}
            ${departments.map((d) => `<option value="${escapeHtml(d)}" ${draft.department === d ? 'selected' : ''}>${escapeHtml(d)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label for="${formId}-muni">Municipio</label>
          <select id="${formId}-muni" name="municipalitySelect" ${draft.useCustomMuni ? '' : 'required'} ${!draft.department ? 'disabled' : ''}>
            <option value="">${draft.department ? 'Selecciona municipio' : 'Elige departamento'}</option>
            ${draft.department ? `<option value="__all__" ${selectedMuni === '__all__' ? 'selected' : ''}>Todo el departamento</option>` : ''}
            ${municipalities.map((m) => `<option value="${escapeHtml(m)}" ${selectedMuni === m ? 'selected' : ''}>${escapeHtml(m)}</option>`).join('')}
            ${draft.department ? `<option value="__other__" ${draft.useCustomMuni ? 'selected' : ''}>Otro municipio (escribir manualmente)</option>` : ''}
          </select>
        </div>
        ${draft.useCustomMuni ? `
          <div class="field span-2">
            <label for="${formId}-muni-custom">Otro municipio</label>
            <input id="${formId}-muni-custom" name="customMunicipality" required maxlength="80" value="${escapeHtml(draft.customMunicipality)}" placeholder="Escribe el municipio" />
          </div>
        ` : ''}
      </div>
      <p class="form-error" id="${formId}-error" role="alert" hidden></p>
      <div class="form-footer">
        <span class="field-hint">Al guardar se actualizará la información y cobertura DIVIPOLA de la campaña.</span>
        <div class="form-footer-actions">
          <button class="button button-secondary" type="button" data-cancel-campaign-drawer>Cancelar</button>
          <button class="button button-primary" type="submit">${escapeHtml(submitLabel)}</button>
        </div>
      </div>
    </form>
  `;
}

function renderAdminCampaign() {
  const campaigns = Array.isArray(state.campaigns) && state.campaigns.length
    ? state.campaigns
    : (state.campaign ? [state.campaign] : []);

  const campaignListHtml = campaigns.length === 0
    ? `
      <div class="role-guide-grid">
        <article class="role-guide-card">
          <div class="role-guide-top"><strong>1. Territorio DIVIPOLA</strong><span class="pill pill-blue">Alcance</span></div>
          <p>Selecciona departamento y municipio o cobertura departamental completa.</p>
        </article>
        <article class="role-guide-card">
          <div class="role-guide-top"><strong>2. Candidato automático</strong><span class="pill pill-green">Acceso</span></div>
          <p>Al registrar la campaña se crea al instante el usuario y la clave temporal del candidato.</p>
        </article>
        <article class="role-guide-card">
          <div class="role-guide-top"><strong>3. Equipo organizado</strong><span class="pill">Jerarquía</span></div>
          <p>Las cuentas de jefe, coordinadores, líderes y testigos quedan agrupadas bajo su campaña.</p>
        </article>
        <article class="role-guide-card">
          <div class="role-guide-top"><strong>4. Control de estado</strong><span class="pill">Gestión</span></div>
          <p>Desde esta lista podrás editar datos, suspender temporalmente o eliminar campañas.</p>
        </article>
      </div>
      <div class="action-row">
        <button class="button button-primary" type="button" id="open-create-campaign">${icon('plus')} Crear campaña</button>
      </div>
    `
    : `<div class="campaign-list">
        ${campaigns.map((c) => {
          const cid = Number(c.id || 1);
          const isSuspended = c.status === 'suspended';
          const isEditing = adminCampaignDrawer?.mode === 'edit' && adminCampaignDrawer.campaignId === cid;
          const scopeLabel = c.scope_type === 'department' && !c.municipality ? 'Departamental' : 'Municipal';
          const placeLabel = c.municipality
            ? `${c.municipality}, ${c.department}`
            : `Todo ${c.department}`;
          const candidateParts = [
            c.candidate_name ? `Candidato: ${c.candidate_name}` : null,
            c.candidate_document ? `Doc: ${c.candidate_document}` : null,
            c.candidate_phone ? `Tel: ${c.candidate_phone}` : null,
          ].filter(Boolean);

          return renderDisclosureCard({
            key: `campaign:${cid}`,
            defaultOpen: campaigns.length === 1,
            suspended: isSuspended,
            editing: isEditing,
            avatarHtml: `<span class="campaign-row-icon">${icon('globe')}</span>`,
            titleHtml: `
              <strong>${escapeHtml(c.name)}</strong>
              <span class="pill ${isSuspended ? 'pill-amber' : 'pill-green'}">${isSuspended ? 'Suspendida' : 'Activa'}</span>
              <span class="pill pill-blue">${scopeLabel}</span>
            `,
            subtitleHtml: `${escapeHtml(placeLabel)}${c.candidate_name ? ` · ${escapeHtml(c.candidate_name)}` : ''}`,
            bodyHtml: `
              <div class="disclosure-details-grid">
                <div class="disclosure-detail-box">
                  <span>Cobertura</span>
                  <strong>${escapeHtml(placeLabel)} (${escapeHtml(scopeLabel)})</strong>
                </div>
                <div class="disclosure-detail-box">
                  <span>Candidato y contacto</span>
                  <strong>${escapeHtml(candidateParts.length ? candidateParts.join(' · ') : 'Pendiente por completar')}</strong>
                </div>
              </div>
              <div class="disclosure-actions-bar">
                <div class="campaign-row-actions">
                  <button class="button button-secondary button-sm" type="button" data-edit-campaign="${cid}">${icon('edit')} Editar</button>
                  <button class="button ${isSuspended ? 'button-secondary' : 'button-amber'} button-sm" type="button" data-suspend-campaign="${cid}" data-suspended="${isSuspended ? '1' : '0'}">${icon(isSuspended ? 'play' : 'pause')} ${isSuspended ? 'Reactivar' : 'Suspender'}</button>
                  <button class="button button-danger button-sm" type="button" data-delete-campaign="${cid}">${icon('trash')} Eliminar</button>
                </div>
              </div>
            `,
          });
        }).join('')}
      </div>`;

  renderWithSidebar(`
    ${pageIntro('Campañas', '', '')}

    <section class="glass-card anim-rise" style="--stagger:1" data-glass>
      <div class="glass-card-head">
        <div><h2>Lista de campañas</h2></div>
        <div class="grouped-row-end">
          <span class="pill ${campaigns.length ? 'pill-blue' : 'pill-amber'}">${campaigns.length} ${campaigns.length === 1 ? 'registrada' : 'registradas'}</span>
          ${campaigns.length > 0 ? renderBulkDisclosureButton('campaign:') : ''}
          ${campaigns.length > 0 ? `<button class="button button-primary button-sm" type="button" id="toggle-create-campaign">${icon('plus')} Nueva campaña</button>` : ''}
        </div>
      </div>
      ${campaignListHtml}
    </section>
  `);

  if (adminCampaignDrawer) {
    const isEdit = adminCampaignDrawer.mode === 'edit';
    const formId = isEdit ? 'edit-campaign-form' : 'create-campaign-form';
    openFocusOverlay({
      id: isEdit ? `campaign-edit-${adminCampaignDrawer.campaignId}` : 'campaign-create',
      title: isEdit ? 'Editar campaña' : 'Nueva campaña',
      subtitle: 'Completa los datos de la campaña y del candidato.',
      badge: isEdit ? 'Edición' : 'Nueva',
      bodyHtml: renderAdminCampaignEditorForm(adminCampaignDrawer, formId, isEdit ? 'Guardar cambios' : 'Crear campaña'),
      maxWidth: 840,
      onClose: () => {
        adminCampaignDrawer = null;
        closeFocusOverlay();
        render();
      },
    });
  } else {
    closeFocusOverlay();
  }

  const openCreate = () => {
    adminCampaignDrawer = buildAdminCampaignDraft(null);
    render();
  };
  document.querySelector('#toggle-create-campaign')?.addEventListener('click', openCreate);
  document.querySelector('#open-create-campaign')?.addEventListener('click', openCreate);

  document.querySelectorAll('[data-cancel-campaign-drawer]').forEach((btn) => btn.addEventListener('click', () => {
    adminCampaignDrawer = null;
    closeFocusOverlay();
    render();
  }));

  document.querySelectorAll('[data-edit-campaign]').forEach((btn) => btn.addEventListener('click', () => {
    const id = Number(btn.dataset.editCampaign);
    const target = campaigns.find((c) => Number(c.id || 1) === id);
    if (!target) return;
    const isClosing = adminCampaignDrawer?.mode === 'edit' && adminCampaignDrawer.campaignId === id;
    const apply = () => {
      adminCampaignDrawer = isClosing ? null : buildAdminCampaignDraft(target);
      render();
    };
    if (isClosing) return apply();
    const srcSel = describeCardTitleSelector(btn);
    transitionView(apply, {
      sharedEl: findCardTitleElement(btn),
      targetSelector: '#form-overlay-title',
      crossfade: false,
      returnOrigin: srcSel ? { type: 'overlay', sourceSelector: srcSel } : null,
    });
  }));

  document.querySelectorAll('[data-suspend-campaign]').forEach((btn) => btn.addEventListener('click', async () => {
    const id = Number(btn.dataset.suspendCampaign);
    const nextSuspended = btn.dataset.suspended !== '1';
    btn.disabled = true;
    try {
      await api(`/api/admin/campaigns/${id}/suspend`, { method: 'POST', body: JSON.stringify({ suspended: nextSuspended }) });
      await refreshState();
      showToast(nextSuspended ? 'Campaña suspendida' : 'Campaña reactivada');
    } catch (error) {
      btn.disabled = false;
      showToast(error.message);
    }
  }));

  document.querySelectorAll('[data-delete-campaign]').forEach((btn) => btn.addEventListener('click', () => {
    const id = Number(btn.dataset.deleteCampaign);
    const target = campaigns.find((c) => Number(c.id || 1) === id);
    if (target) confirmDeleteCampaign(target);
  }));

  const bindDrawerForm = (formId, onSubmit) => {
    const form = document.querySelector(`#${formId}`);
    if (!form) return;
    const errEl = document.querySelector(`#${formId}-error`);
    const syncDraftInputs = () => {
      if (!adminCampaignDrawer) return;
      const fd = new FormData(form);
      adminCampaignDrawer.name = String(fd.get('name') ?? adminCampaignDrawer.name ?? '');
      adminCampaignDrawer.candidateName = String(fd.get('candidateName') ?? adminCampaignDrawer.candidateName ?? '');
      adminCampaignDrawer.candidateDocument = String(fd.get('candidateDocument') ?? adminCampaignDrawer.candidateDocument ?? '');
      adminCampaignDrawer.candidatePhone = String(fd.get('candidatePhone') ?? adminCampaignDrawer.candidatePhone ?? '');
      adminCampaignDrawer.department = String(fd.get('department') ?? adminCampaignDrawer.department ?? '');
      const muniVal = fd.get('municipalitySelect');
      if (muniVal !== null) {
        if (muniVal === '__other__') {
          adminCampaignDrawer.useCustomMuni = true;
          adminCampaignDrawer.municipality = '__other__';
        } else {
          adminCampaignDrawer.useCustomMuni = false;
          adminCampaignDrawer.municipality = String(muniVal);
        }
      }
      const customVal = fd.get('customMunicipality');
      if (customVal !== null) adminCampaignDrawer.customMunicipality = String(customVal);
    };

    form.querySelector(`#${formId}-dept`)?.addEventListener('change', (e) => {
      syncDraftInputs();
      adminCampaignDrawer.department = e.target.value;
      adminCampaignDrawer.municipality = '';
      adminCampaignDrawer.customMunicipality = '';
      adminCampaignDrawer.useCustomMuni = false;
      render();
    });
    form.querySelector(`#${formId}-muni`)?.addEventListener('change', (e) => {
      syncDraftInputs();
      if (e.target.value === '__other__') {
        adminCampaignDrawer.useCustomMuni = true;
        adminCampaignDrawer.municipality = '__other__';
        render();
        document.querySelector(`#${formId}-muni-custom`)?.focus();
      } else {
        adminCampaignDrawer.useCustomMuni = false;
        adminCampaignDrawer.municipality = e.target.value;
      }
    });
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      errEl.hidden = true;
      const data = Object.fromEntries(new FormData(form));
      const isWholeDept = data.municipalitySelect === '__all__';
      const muniValue = isWholeDept
        ? null
        : data.municipalitySelect && data.municipalitySelect !== '__other__'
          ? data.municipalitySelect
          : (data.customMunicipality || '').trim();
      const submitBtn = form.querySelector('button[type="submit"]');
      if (hasUnsafeInputChars(String(data.name || '')) || hasUnsafeInputChars(String(data.candidateName || '')) || hasUnsafeInputChars(String(data.candidateDocument || '')) || hasUnsafeInputChars(String(data.candidatePhone || ''))) {
        errEl.textContent = 'Los campos contienen caracteres de control no permitidos.';
        errEl.hidden = false;
        return;
      }
      submitBtn.disabled = true;
      try {
        await onSubmit({
          name: data.name,
          candidateName: data.candidateName,
          candidateDocument: data.candidateDocument,
          candidatePhone: data.candidatePhone,
          scopeType: isWholeDept ? 'department' : 'municipality',
          department: data.department,
          municipality: muniValue,
        });
      } catch (error) {
        errEl.textContent = error.message;
        errEl.hidden = false;
        submitBtn.disabled = false;
      }
    });
  };

  bindDrawerForm('create-campaign-form', async (payload) => {
    const res = await api('/api/admin/campaigns', { method: 'POST', body: JSON.stringify(payload) });
    adminCampaignDrawer = null;
    await refreshState();
    if (res.candidateAccount) {
      showCredentialsModal({
        title: 'Campaña y candidato creados',
        subtitle: `La cuenta del candidato quedó vinculada automáticamente a "${res.campaign?.name || payload.name}".`,
        displayName: res.candidateAccount.displayName,
        username: res.candidateAccount.username,
        password: res.candidateAccount.temporaryPassword,
        role: 'candidate',
      });
    } else if (res.candidateNotice) {
      showToast(res.candidateNotice);
    } else {
      showToast('Campaña creada');
    }
  });

  bindDrawerForm('edit-campaign-form', async (payload) => {
    const id = adminCampaignDrawer?.campaignId;
    const res = await api(`/api/admin/campaigns/${id}`, { method: 'PATCH', body: JSON.stringify(payload) });
    adminCampaignDrawer = null;
    await refreshState();
    showToast(res.campaign?.schemaPendingMigration
      ? 'Campaña actualizada (ejecuta 004_campaign_management.sql en Supabase para guardar documento y teléfono)'
      : 'Campaña actualizada');
  });
}

function renderAdminAccountRow(acc) {
  const isResetting = adminUserAction?.type === 'reset' && adminUserAction.userId === Number(acc.id);
  const canManage = acc.role !== 'global_admin';

  return `
    <div class="grouped-row admin-account-row">
      <div class="admin-account-top">
        <div class="grouped-row-main">
          <span class="member-avatar ${acc.blocked ? 'is-blocked' : ''}">${escapeHtml(initials(acc.displayName))}</span>
          <div class="grouped-row-copy">
            <strong>${escapeHtml(acc.displayName)}</strong>
            <span>@${escapeHtml(acc.username)} · ${escapeHtml(roleLabel(acc.role))}</span>
          </div>
        </div>
        <div class="grouped-row-end admin-account-actions">
          <span class="pill pill-blue">${escapeHtml(roleLabel(acc.role))}</span>
          <span class="pill ${acc.blocked ? 'pill-red' : acc.mustChangePassword ? 'pill-amber' : 'pill-green'}">${acc.blocked ? 'Bloqueada' : acc.mustChangePassword ? 'Clave temporal' : 'Activa'}</span>
          ${canManage ? `
            <button class="button ${acc.blocked ? 'button-secondary' : 'button-danger'} button-sm" type="button" data-admin-block-user="${acc.id}" data-blocked="${acc.blocked ? '1' : '0'}">${acc.blocked ? 'Desbloquear' : 'Bloquear'}</button>
            <button class="button button-secondary button-sm" type="button" data-admin-reset-user="${acc.id}">${isResetting ? 'Cerrar' : 'Restablecer clave'}</button>
          ` : ''}
        </div>
      </div>
      ${isResetting ? `
        <form class="inline-drawer" data-admin-reset-form="${acc.id}" style="margin-top:0">
          <div class="field">
            <label for="reset-pass-${acc.id}">Nueva contraseña temporal (opcional: déjala vacía para generar una automática)</label>
            <div class="password-wrap">
              <input id="reset-pass-${acc.id}" name="temporaryPassword" type="password" minlength="12" maxlength="128" autocomplete="new-password" placeholder="Generar automáticamente o escribe 12+ caracteres" />
              <button class="show-password" type="button" data-toggle-password="reset-pass-${acc.id}">Ver</button>
            </div>
          </div>
          <p class="form-error" id="reset-err-${acc.id}" role="alert" hidden></p>
          <div class="inline-drawer-actions">
            <button class="button button-quiet button-sm" type="button" data-cancel-admin-user-action>Cancelar</button>
            <button class="button button-primary button-sm" type="submit">Guardar nueva clave</button>
          </div>
        </form>
      ` : ''}
    </div>
  `;
}

function renderAdminUsers() {
  const campaigns = Array.isArray(state.campaigns) && state.campaigns.length
    ? state.campaigns
    : (state.campaign ? [state.campaign] : []);
  const overview = getAdminOverview();

  const matchesRole = (acc) => {
    if (adminUserFilter === 'all') return true;
    return acc.role === adminUserFilter;
  };

  const visibleCampaigns = adminUserCampaignFilter === 'all'
    ? campaigns
    : campaigns.filter((c) => Number(c.id || 1) === Number(adminUserCampaignFilter));

  const assignedAccounts = (campaignId) => overview.accounts
    .filter((acc) => Number(acc.campaignId || 0) === Number(campaignId) && acc.role !== 'global_admin')
    .filter(matchesRole);

  const unassignedAccounts = overview.accounts
    .filter((acc) => !acc.campaignId || acc.role === 'global_admin')
    .filter(matchesRole);

  const filtersCard = `
    <section class="glass-card anim-rise" style="--stagger:0" data-glass>
      <div class="glass-card-head">
        <div><h2>Filtrar cuentas por campaña y rol</h2></div>
        <span class="pill pill-blue">${overview.counts.totalUsers} cuentas</span>
      </div>
      <div class="form-grid">
        <div class="field">
          <label for="admin-user-campaign-filter">Campaña</label>
          <select id="admin-user-campaign-filter">
            <option value="all" ${adminUserCampaignFilter === 'all' ? 'selected' : ''}>Todas las campañas (${campaigns.length})</option>
            ${campaigns.map((c) => `<option value="${Number(c.id || 1)}" ${Number(adminUserCampaignFilter) === Number(c.id || 1) ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label for="admin-user-filter">Rol dentro de campaña</label>
          <select id="admin-user-filter">
            <option value="all" ${adminUserFilter === 'all' ? 'selected' : ''}>Todos los roles (${overview.accounts.length})</option>
            <option value="candidate" ${adminUserFilter === 'candidate' ? 'selected' : ''}>Candidatos</option>
            <option value="chief" ${adminUserFilter === 'chief' ? 'selected' : ''}>Jefes de campaña</option>
            <option value="coordinator" ${adminUserFilter === 'coordinator' ? 'selected' : ''}>Coordinadores</option>
            <option value="leader" ${adminUserFilter === 'leader' ? 'selected' : ''}>Líderes</option>
            <option value="witness" ${adminUserFilter === 'witness' ? 'selected' : ''}>Testigos</option>
            <option value="global_admin" ${adminUserFilter === 'global_admin' ? 'selected' : ''}>Admin global</option>
          </select>
        </div>
      </div>
    </section>
  `;

  const campaignGroupsHtml = visibleCampaigns.length === 0
    ? `<section class="glass-card anim-rise" style="--stagger:1" data-glass>
        <div class="notice">${icon('info')}<span>Aún no hay campañas creadas. Al crear una campaña en la sección Campaña, se creará automáticamente la cuenta y contraseña de su candidato.</span></div>
        <div class="action-row"><button class="button button-primary" type="button" data-admin-jump="campaign">${icon('globe')} Ir a Campañas</button></div>
      </section>`
    : visibleCampaigns.map((c, idx) => {
        const cid = Number(c.id || 1);
        const accounts = assignedAccounts(cid);
        const isCreating = adminUserAction?.type === 'create' && adminUserAction.campaignId === cid;
        const isSuspended = c.status === 'suspended';
        const placeLabel = c.municipality ? `${c.municipality}, ${c.department}` : `Todo ${c.department}`;

        return `
          <section class="glass-card anim-rise" style="--stagger:${Math.min(idx + 1, 5)}" data-glass>
            <details class="glass-accordion" open>
              ${accordionHead(
                `${c.name} · ${placeLabel}`,
                `<span class="pill ${isSuspended ? 'pill-amber' : 'pill-green'}">${isSuspended ? 'Suspendida' : 'Activa'}</span><span class="pill pill-blue">${accounts.length} usuario${accounts.length === 1 ? '' : 's'}</span>`,
              )}
              <div class="accordion-body">
                <div class="action-row" style="margin-top:0;margin-bottom:14px;justify-content:flex-end">
                  <button class="button button-primary button-sm" type="button" data-open-camp-user="${cid}">${icon('plus')} Agregar usuario</button>
                </div>
                ${accounts.length === 0
                  ? `<div class="empty-state">
                      <p>No hay usuarios que coincidan con este filtro en "${escapeHtml(c.name)}".</p>
                      ${adminUserFilter !== 'all' ? `<div class="empty-state-actions"><button class="button button-secondary button-sm" type="button" data-reset-admin-user-filters>Mostrar todos</button></div>` : ''}
                    </div>`
                  : `<div class="grouped-list">${accounts.map(renderAdminAccountRow).join('')}</div>`}
              </div>
            </details>
          </section>
        `;
      }).join('');

  const systemSection = adminUserCampaignFilter === 'all' ? `
    <section class="glass-card anim-rise" style="--stagger:4" data-glass>
      <details class="glass-accordion">
        ${accordionHead('Administración global y acceso maestro', `<span class="pill">${unassignedAccounts.length} cuenta${unassignedAccounts.length === 1 ? '' : 's'}</span>`)}
        <div class="accordion-body">
          ${unassignedAccounts.length
            ? `<div class="grouped-list" style="margin-bottom:16px">${unassignedAccounts.map(renderAdminAccountRow).join('')}</div>`
            : ''}
          <details class="glass-accordion nested-accordion">
            ${accordionHead(`Cambiar contraseña maestra (@${state.user.username})`, '<span class="pill">Seguridad</span>')}
            <div class="accordion-body">
              <form id="admin-own-pass-form">
                <div class="form-grid">
                  <div class="field span-2"><label for="admin-current-pass">Contraseña actual</label><div class="password-wrap"><input id="admin-current-pass" name="currentPassword" type="password" required autocomplete="current-password" placeholder="Tu contraseña actual" /><button class="show-password" type="button" data-toggle-password="admin-current-pass">Ver</button></div></div>
                  <div class="field"><label for="admin-new-pass">Nueva contraseña</label><div class="password-wrap"><input id="admin-new-pass" name="password" type="password" required minlength="12" maxlength="128" autocomplete="new-password" placeholder="12 caracteres o más" /><button class="show-password" type="button" data-toggle-password="admin-new-pass">Ver</button></div></div>
                  <div class="field"><label for="admin-confirm-pass">Confirmar contraseña</label><div class="password-wrap"><input id="admin-confirm-pass" name="confirmPassword" type="password" required minlength="12" maxlength="128" autocomplete="new-password" placeholder="Escríbela de nuevo" /><button class="show-password" type="button" data-toggle-password="admin-confirm-pass">Ver</button></div></div>
                </div>
                <p class="form-error" id="admin-own-pass-error" role="alert" hidden></p>
                <div class="inline-drawer-actions"><button class="button button-primary" type="submit">Actualizar mi contraseña</button></div>
              </form>
            </div>
          </details>
        </div>
      </details>
    </section>
  ` : '';

  renderWithSidebar(`
    ${pageIntro('Usuarios y contraseñas', '', '')}
    <div class="dash-stack">
      ${filtersCard}
      ${campaignGroupsHtml}
      ${systemSection}
    </div>
  `);

  const targetCampaign = adminUserAction?.type === 'create'
    ? campaigns.find((c) => Number(c.id || 1) === Number(adminUserAction.campaignId))
    : null;

  if (targetCampaign) {
    const cid = Number(targetCampaign.id || 1);
    openFocusOverlay({
      id: `camp-user-create-${cid}`,
      title: 'Agregar usuario a campaña',
      subtitle: `Se creará vinculado directamente a "${targetCampaign.name}" con clave temporal de primer ingreso.`,
      badge: targetCampaign.name,
      maxWidth: 800,
      onClose: () => {
        adminUserAction = null;
        closeFocusOverlay();
        renderAdminUsers();
      },
      bodyHtml: `
        <form data-create-camp-user-form="${cid}">
          <div class="form-grid">
            <div class="field">
              <label for="camp-user-name-${cid}">Nombre completo</label>
              <input id="camp-user-name-${cid}" name="displayName" required maxlength="80" placeholder="Nombre y apellido" />
            </div>
            <div class="field">
              <label for="camp-user-role-${cid}">Rol en esta campaña</label>
              <select id="camp-user-role-${cid}" name="role" required>
                <option value="chief">Jefe de campaña</option>
                <option value="coordinator">Coordinador</option>
                <option value="leader">Líder</option>
                <option value="witness">Testigo</option>
              </select>
            </div>
            <div class="field">
              <label for="camp-user-username-${cid}">Usuario (opcional)</label>
              <input id="camp-user-username-${cid}" name="username" minlength="3" maxlength="40" pattern="[A-Za-z0-9._-]{3,40}" autocomplete="off" placeholder="Auto si se deja vacío" />
            </div>
            <div class="field">
              <label for="camp-user-pass-${cid}">Contraseña temporal (opcional)</label>
              <div class="password-wrap">
                <input id="camp-user-pass-${cid}" name="temporaryPassword" type="password" minlength="12" maxlength="128" autocomplete="new-password" placeholder="Auto si se deja vacía" />
                <button class="show-password" type="button" data-toggle-password="camp-user-pass-${cid}">Ver</button>
              </div>
            </div>
          </div>
          <p class="form-error" id="camp-user-err-${cid}" role="alert" hidden></p>
          <div class="form-footer">
            <span class="field-hint">Se generará acceso vinculado exclusivamente a esta campaña.</span>
            <div class="form-footer-actions">
              <button class="button button-secondary" type="button" data-cancel-admin-user-action>Cancelar</button>
              <button class="button button-primary" type="submit">Crear usuario y clave</button>
            </div>
          </div>
        </form>
      `,
    });
  } else {
    closeFocusOverlay();
  }

  document.querySelector('#admin-user-campaign-filter')?.addEventListener('change', (event) => {
    adminUserCampaignFilter = event.currentTarget.value;
    adminUserAction = null;
    closeFocusOverlay();
    renderAdminUsers();
  });
  document.querySelector('#admin-user-filter')?.addEventListener('change', (event) => {
    adminUserFilter = event.currentTarget.value;
    adminUserAction = null;
    closeFocusOverlay();
    renderAdminUsers();
  });
  document.querySelectorAll('[data-reset-admin-user-filters]').forEach((btn) => btn.addEventListener('click', () => {
    adminUserFilter = 'all';
    adminUserCampaignFilter = 'all';
    renderAdminUsers();
  }));
  document.querySelectorAll('[data-admin-jump]').forEach((btn) => btn.addEventListener('click', () => {
    const sharedEl = findCardTitleElement(btn);
    transitionView(() => {
      activeNav = btn.dataset.adminJump;
      adminUserAction = null;
      closeFocusOverlay();
      render();
    }, { sharedEl, targetSelector: '.page-intro h1' });
  }));
  document.querySelectorAll('[data-cancel-admin-user-action]').forEach((btn) => btn.addEventListener('click', () => {
    adminUserAction = null;
    closeFocusOverlay();
    renderAdminUsers();
  }));
  document.querySelectorAll('[data-open-camp-user]').forEach((btn) => btn.addEventListener('click', () => {
    const cid = Number(btn.dataset.openCampUser);
    adminUserAction = { type: 'create', campaignId: cid };
    renderAdminUsers();
  }));
  document.querySelectorAll('[data-admin-reset-user]').forEach((btn) => btn.addEventListener('click', () => {
    const uid = Number(btn.dataset.adminResetUser);
    adminUserAction = adminUserAction?.type === 'reset' && adminUserAction.userId === uid ? null : { type: 'reset', userId: uid };
    renderAdminUsers();
  }));
  document.querySelectorAll('[data-admin-block-user]').forEach((btn) => btn.addEventListener('click', async () => {
    const uid = Number(btn.dataset.adminBlockUser);
    const nextBlocked = btn.dataset.blocked !== '1';
    btn.disabled = true;
    try {
      await api(`/api/admin/users/${uid}/block`, { method: 'POST', body: JSON.stringify({ blocked: nextBlocked }) });
      await refreshState();
      showToast(nextBlocked ? 'Cuenta bloqueada' : 'Cuenta desbloqueada');
    } catch (error) {
      btn.disabled = false;
      showToast(error.message);
    }
  }));
  document.querySelectorAll('[data-create-camp-user-form]').forEach((form) => form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const cid = Number(form.dataset.createCampUserForm);
    const errEl = document.querySelector(`#camp-user-err-${cid}`);
    errEl.hidden = true;
    const raw = Object.fromEntries(new FormData(form));
    const submitBtn = form.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    try {
      const res = await api(`/api/admin/campaigns/${cid}/users`, {
        method: 'POST',
        body: JSON.stringify({
          displayName: raw.displayName,
          role: raw.role,
          username: (raw.username || '').trim() || undefined,
          temporaryPassword: (raw.temporaryPassword || '').trim() || undefined,
        }),
      });
      adminUserAction = null;
      await refreshState();
      const campName = campaigns.find((c) => Number(c.id || 1) === cid)?.name || 'la campaña';
      showCredentialsModal({
        title: 'Usuario creado en campaña',
        subtitle: `Cuenta vinculada a "${campName}".`,
        displayName: res.member.displayName,
        username: res.member.username,
        password: res.temporaryPassword,
        role: res.member.role,
      });
    } catch (error) {
      errEl.textContent = error.message;
      errEl.hidden = false;
      submitBtn.disabled = false;
    }
  }));
  document.querySelectorAll('[data-admin-reset-form]').forEach((form) => form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const uid = Number(form.dataset.adminResetForm);
    const errEl = document.querySelector(`#reset-err-${uid}`);
    errEl.hidden = true;
    const raw = Object.fromEntries(new FormData(form));
    const submitBtn = form.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    try {
      const res = await api(`/api/admin/users/${uid}/reset-password`, {
        method: 'POST',
        body: JSON.stringify({ temporaryPassword: (raw.temporaryPassword || '').trim() || undefined }),
      });
      adminUserAction = null;
      await refreshState();
      showCredentialsModal({
        title: 'Contraseña temporal restablecida',
        subtitle: 'Comparte esta clave temporal privada; deberá cambiarla al entrar.',
        displayName: res.member.displayName,
        username: res.member.username,
        password: res.temporaryPassword,
        role: res.member.role,
      });
    } catch (error) {
      errEl.textContent = error.message;
      errEl.hidden = false;
      submitBtn.disabled = false;
    }
  }));
  document.querySelector('#admin-own-pass-form')?.addEventListener('submit', updateOwnAdminPassword);
  bindPasswordToggles();
}

async function updateOwnAdminPassword(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const data = Object.fromEntries(new FormData(form));
  const errEl = document.querySelector('#admin-own-pass-error');
  errEl.hidden = true;
  const passErr = validateClientPassword(data.password);
  if (passErr) {
    errEl.hidden = false;
    errEl.textContent = passErr;
    return;
  }
  if (data.password !== data.confirmPassword) {
    errEl.hidden = false;
    errEl.textContent = 'Las contraseñas no coinciden.';
    return;
  }
  await withSubmitBusy(form, async () => {
    try {
      const result = await api('/api/change-password', { method: 'POST', body: JSON.stringify({ ...data, csrf: state.csrf }) });
      state.csrf = result.csrf;
      form.reset();
      showToast('Tu contraseña de Admin global fue actualizada');
    } catch (error) {
      errEl.hidden = false;
      errEl.textContent = error.message;
    }
  }, 'Actualizando…');
}

/* Administración global: conexión API y métricas de uso */
function getApiDraft() {
  const saved = state.apiConfig;
  if (!apiDraft) {
    apiDraft = {
      baseUrl: saved?.baseUrl || '',
      httpMethod: saved?.httpMethod || 'GET',
      docParam: saved?.docParam || 'documento',
      authType: saved?.authType || 'none',
      authHeader: saved?.authHeader || 'X-API-Key',
      authToken: '',
      timeoutMs: String(saved?.timeoutMs || 6000),
    };
  }
  return apiDraft;
}

function renderAdminApiConfig() {
  const saved = state.apiConfig;
  const draft = getApiDraft();
  const probe = apiProbeResult || (saved?.lastTestStatus ? {
    status: saved.lastTestStatus,
    httpCode: saved.lastTestHttpCode,
    message: saved.lastTestMessage,
    responsePreview: saved.lastTestResponse || '',
    detectedFields: (() => {
      try {
        const parsed = JSON.parse(saved.lastTestResponse || 'null');
        const sample = Array.isArray(parsed) ? parsed[0] : (parsed?.data && typeof parsed.data === 'object' ? parsed.data : parsed);
        return sample && typeof sample === 'object' ? Object.keys(sample).slice(0, 16) : [];
      } catch { return []; }
    })(),
  } : null);

  renderWithSidebar(`
    ${pageIntro('Conexión de la API electoral', '', '')}
    <div class="dash-grid-balanced">
      <section class="glass-card anim-rise" style="--stagger:1" data-glass>
        <div class="glass-card-head">
          <div><h2>Parámetros de conexión</h2><p>La llave de autenticación se guarda únicamente en el servidor.</p></div>
          <span class="pill ${saved?.baseUrl ? 'pill-green' : 'pill-amber'}">${saved?.baseUrl ? 'Guardada' : 'Sin configurar'}</span>
        </div>
        <form id="api-config-form">
          <div class="form-grid">
            <div class="field span-2">
              <label for="api-url">URL del endpoint</label>
              <input id="api-url" name="baseUrl" type="url" required placeholder="https://api.proveedor.gov.co/consulta" value="${escapeHtml(draft.baseUrl)}" />
              <p class="field-hint">Solo URLs públicas (http:// o https://). Se bloquean direcciones locales o internas.</p>
            </div>
            <div class="field">
              <label for="api-method">Método HTTP</label>
              <select id="api-method" name="httpMethod">
                <option value="GET" ${draft.httpMethod === 'GET' ? 'selected' : ''}>GET</option>
                <option value="POST" ${draft.httpMethod === 'POST' ? 'selected' : ''}>POST</option>
              </select>
            </div>
            <div class="field">
              <label for="api-doc-param">Campo de documento</label>
              <input id="api-doc-param" name="docParam" required pattern="[A-Za-z0-9._-]{1,50}" placeholder="documento" value="${escapeHtml(draft.docParam)}" />
            </div>
            <div class="field span-2">
              <label for="api-auth">Autenticación</label>
              <select id="api-auth" name="authType">
                <option value="none" ${draft.authType === 'none' ? 'selected' : ''}>Ninguna</option>
                <option value="bearer" ${draft.authType === 'bearer' ? 'selected' : ''}>Bearer Token</option>
                <option value="header" ${draft.authType === 'header' ? 'selected' : ''}>Header personalizado</option>
              </select>
            </div>
            ${draft.authType === 'header' ? `
              <div class="field span-2">
                <label for="api-auth-header">Nombre del header</label>
                <input id="api-auth-header" name="authHeader" required placeholder="X-API-Key" value="${escapeHtml(draft.authHeader)}" />
              </div>` : ''}
            ${draft.authType !== 'none' ? `
              <div class="field span-2">
                <label for="api-auth-token">${saved?.hasToken ? 'Nuevo token o clave (opcional)' : 'Token o clave secreta'}</label>
                <div class="password-wrap">
                  <input id="api-auth-token" name="authToken" type="password" ${saved?.hasToken ? '' : 'required'} autocomplete="off" placeholder="${saved?.hasToken ? 'Token guardado · déjalo vacío para conservarlo' : 'Pega la clave de acceso'}" value="${escapeHtml(draft.authToken)}" />
                  <button class="show-password" type="button" data-toggle-password="api-auth-token">Ver</button>
                </div>
              </div>` : ''}
            <div class="field span-2">
              <label for="api-timeout">Tiempo máximo de espera (ms)</label>
              <input id="api-timeout" name="timeoutMs" type="number" min="1000" max="15000" step="500" required value="${escapeHtml(draft.timeoutMs)}" />
            </div>
          </div>
          <p class="form-error" id="api-config-error" role="alert" hidden></p>
          <div class="form-footer">
            <span class="field-hint">${saved?.hasToken ? 'Clave protegida activa' : 'Sin clave guardada'}</span>
            <button class="button button-primary" type="submit">Guardar conexión</button>
          </div>
        </form>
      </section>

      <div class="dash-stack">
        <section class="glass-card anim-rise" style="--stagger:2" data-glass>
          <div class="glass-card-head">
            <div><h2>Probar conexión</h2><p>Envía un documento de prueba para verificar que la API responde y ver qué campos entrega.</p></div>
          </div>
          ${!saved?.baseUrl
            ? `<div class="empty-state">Guarda primero la URL y parámetros de la API para ejecutar una prueba.</div>`
            : `<form id="api-test-form">
                <div class="field">
                  <label for="api-test-doc">Documento de prueba</label>
                  <input id="api-test-doc" name="testDocument" required minlength="3" maxlength="30" placeholder="Ej. 1000000000" value="1000000000" />
                </div>
                <p class="form-error" id="api-test-error" role="alert" hidden></p>
                <div class="action-row">
                  <button class="button button-primary" type="submit">${icon('activity')} Probar conexión ahora</button>
                </div>
              </form>`}
        </section>

        <section class="glass-card anim-rise" style="--stagger:3" data-glass>
          <details class="glass-accordion" open>
            ${accordionHead('Resultado de la prueba', probe ? `<span class="pill ${probe.status === 'ok' ? 'pill-green' : 'pill-red'}">${probe.status === 'ok' ? `HTTP ${probe.httpCode || 200}` : (probe.httpCode ? `Error ${probe.httpCode}` : 'Sin conexión')}</span>` : '')}
            <div class="accordion-body">
              ${!probe
                ? `<div class="empty-state">Todavía no se ha ejecutado ninguna prueba de conexión.</div>`
                : `<p class="field-hint" style="margin-bottom:10px">${escapeHtml(probe.message || 'Última comprobación registrada.')}</p>
                  ${probe.detectedFields?.length ? `
                    <span class="group-label">Campos detectados en la respuesta</span>
                    <div class="chip-grid" style="margin-bottom:12px">${probe.detectedFields.map((f) => `<span class="glass-chip">${escapeHtml(f)}</span>`).join('')}</div>
                  ` : ''}
                  ${probe.responsePreview ? `<pre class="code-glass">${escapeHtml(probe.responsePreview)}</pre>` : ''}`}
            </div>
          </details>
        </section>
      </div>
    </div>
  `);

  const syncDraftFromDom = () => {
    const form = document.querySelector('#api-config-form');
    if (!form) return;
    apiDraft = {
      ...getApiDraft(),
      baseUrl: form.elements.baseUrl?.value ?? '',
      docParam: form.elements.docParam?.value ?? 'documento',
      authHeader: form.elements.authHeader?.value ?? getApiDraft().authHeader,
      authToken: form.elements.authToken?.value ?? '',
      timeoutMs: form.elements.timeoutMs?.value ?? '6000',
    };
  };

  document.querySelector('#api-method')?.addEventListener('change', (event) => {
    syncDraftFromDom();
    apiDraft.httpMethod = event.currentTarget.value;
    renderAdminApiConfig();
  });
  document.querySelector('#api-auth')?.addEventListener('change', (event) => {
    syncDraftFromDom();
    apiDraft.authType = event.currentTarget.value;
    renderAdminApiConfig();
  });

  document.querySelector('#api-config-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    syncDraftFromDom();
    const errEl = document.querySelector('#api-config-error');
    errEl.hidden = true;
    const submitBtn = event.currentTarget.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    try {
      const payload = { ...apiDraft, timeoutMs: Number(apiDraft.timeoutMs) };
      await api('/api/admin/api-config', { method: 'PUT', body: JSON.stringify(payload) });
      apiDraft = null;
      await refreshState();
      showToast('Configuración de API guardada');
    } catch (error) {
      submitBtn.disabled = false;
      errEl.hidden = false;
      errEl.textContent = error.message;
    }
  });

  document.querySelector('#api-test-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const errEl = document.querySelector('#api-test-error');
    errEl.hidden = true;
    const btn = form.querySelector('button[type="submit"]');
    btn.disabled = true;
    btn.textContent = 'Probando…';
    try {
      const data = Object.fromEntries(new FormData(form));
      const res = await api('/api/admin/api-config/test', { method: 'POST', body: JSON.stringify(data) });
      apiProbeResult = res.result;
      await refreshState();
      showToast(res.result.status === 'ok' ? 'Conexión verificada' : 'La prueba reportó un error');
    } catch (error) {
      btn.disabled = false;
      btn.innerHTML = `${icon('activity')} Probar conexión ahora`;
      errEl.hidden = false;
      errEl.textContent = error.message;
    }
  });

  bindPasswordToggles();
}

function renderAdminApiUsage() {
  const usage = state.apiUsage || { totalQueries: 0, byUser: [] };
  const maxCount = Math.max(1, ...usage.byUser.map((u) => u.queryCount));

  renderWithSidebar(`
    ${pageIntro('Uso de la API electoral', '', '')}
    <div class="metrics-strip">
      <div class="metric-pill anim-rise" style="--stagger:1" data-glass>
        <span>Total de la campaña</span>
        <strong data-count="${usage.totalQueries}">${usage.totalQueries}</strong>
        <small>Consultas registradas</small>
      </div>
      <div class="metric-pill anim-rise" style="--stagger:2" data-glass>
        <span>Personas con consultas</span>
        <strong data-count="${usage.byUser.length}">${usage.byUser.length}</strong>
        <small>Usuarios del equipo</small>
      </div>
      <div class="metric-pill anim-rise" style="--stagger:3" data-glass>
        <span>Estado de conexión</span>
        <strong style="font-size:21px">${state.apiConfig?.baseUrl ? 'Configurada' : 'Pendiente'}</strong>
        <small>${state.apiConfig?.lastTestStatus === 'ok' ? 'Última prueba exitosa' : 'Sin verificar aún'}</small>
      </div>
      <div class="metric-pill anim-rise" style="--stagger:4" data-glass>
        <span>Privacidad PRD</span>
        <strong style="font-size:21px">Activa</strong>
        <small>Sin documentos ni resultados</small>
      </div>
    </div>

    <section class="glass-card anim-rise" style="--stagger:3" data-glass>
      <details class="glass-accordion" open>
        ${accordionHead('Consultas por usuario', `<span class="pill pill-blue">${usage.totalQueries} totales</span>`)}
        <div class="accordion-body">
          ${usage.byUser.length === 0
            ? `<div class="empty-state">
                <p>Aún no se registran consultas de equipo hacia la API electoral.</p>
                ${!state.apiConfig?.baseUrl ? `<div class="empty-state-actions"><button class="button button-primary button-sm" type="button" data-admin-jump="api-config">${icon('shield')} Configurar API electoral</button></div>` : ''}
              </div>`
            : `<div class="grouped-list">
                ${usage.byUser.map((row) => {
                  const pct = Math.max(8, Math.round((row.queryCount / maxCount) * 100));
                  return `<div class="grouped-row">
                    <div class="grouped-row-main">
                      <span class="member-avatar">${escapeHtml(initials(row.username))}</span>
                      <div class="grouped-row-copy">
                        <strong>@${escapeHtml(row.username)}</strong>
                        <span>Usuario del equipo</span>
                      </div>
                    </div>
                    <div class="grouped-row-end">
                      <div class="usage-meter" aria-hidden="true"><span style="width:${pct}%"></span></div>
                      <span class="pill pill-blue">${row.queryCount} ${row.queryCount === 1 ? 'consulta' : 'consultas'}</span>
                    </div>
                  </div>`;
                }).join('')}
              </div>`}
          <div class="notice" style="margin-top:16px;margin-bottom:0">${icon('shield')}<span>Por política de privacidad del PRD, esta pantalla nunca muestra cédulas consultadas, puestos devueltos ni detalles de simpatizantes.</span></div>
        </div>
      </details>
    </section>
  `);
  document.querySelectorAll('[data-admin-jump]').forEach((btn) => btn.addEventListener('click', () => {
    const sharedEl = findCardTitleElement(btn);
    transitionView(() => {
      activeNav = btn.dataset.adminJump;
      render();
    }, { sharedEl, targetSelector: '.page-intro h1' });
  }));
  animateCounters();
}

/* Configuración y panel de candidato */
function renderCandidate(error = '') {
  if (!state.campaign) return renderCampaignForm(error);
  renderManagementDashboard();
}

function renderCampaignForm(error = '') {
  const scopeType = campaignDraft.scopeType;
  const departments = getColombiaDepartments();
  const municipalities = getColombiaMunicipalities(campaignDraft.department);
  const isOtherMuni = campaignDraft.municipality === '__other__' || (campaignDraft.municipality && !municipalities.includes(campaignDraft.municipality));

  const deptSelect = `<div class="field">
    <label for="department">Departamento</label>
    <select id="department" name="department" required>
      <option value="">Selecciona un departamento…</option>
      ${departments.map((d) => `<option value="${escapeHtml(d)}" ${d === campaignDraft.department ? 'selected' : ''}>${escapeHtml(d)}</option>`).join('')}
    </select>
    ${scopeType === 'department' ? '<p class="field-hint">La campaña abarcará los municipios de este departamento.</p>' : ''}
  </div>`;

  const muniSelect = scopeType === 'municipality'
    ? `<div class="field">
        <label for="municipality-select">Municipio</label>
        <select id="municipality-select" ${!campaignDraft.department ? 'disabled' : ''} required>
          <option value="">${campaignDraft.department ? 'Selecciona un municipio…' : 'Elige primero el departamento'}</option>
          ${municipalities.map((m) => `<option value="${escapeHtml(m)}" ${m === campaignDraft.municipality ? 'selected' : ''}>${escapeHtml(m)}</option>`).join('')}
          ${campaignDraft.department ? `<option value="__other__" ${isOtherMuni ? 'selected' : ''}>Otro municipio (escribir manualmente)</option>` : ''}
        </select>
      </div>
      ${isOtherMuni ? `<div class="field span-2"><label for="municipality-custom">Nombre del municipio</label><input id="municipality-custom" name="customMunicipality" required maxlength="80" placeholder="Escribe el municipio" value="${escapeHtml(campaignDraft.customMunicipality || (campaignDraft.municipality !== '__other__' ? campaignDraft.municipality : ''))}" /></div>` : ''}`
    : '';

  const territoryFields = `<div class="territory-fields ${scopeType === 'department' ? 'one-col' : ''}">${deptSelect}${muniSelect}</div>`;
  const content = `<div class="step-heading"><h2>Define el alcance de tu campaña</h2><p>Elige en las listas desplegables el alcance, departamento y municipio de tu campaña.</p></div>
    <form id="campaign-form"><div class="field"><label for="campaign-name">Nombre de campaña</label><input id="campaign-name" name="name" required maxlength="80" placeholder="Ej. Unidos por el territorio" value="${escapeHtml(campaignDraft.name)}" /></div>
    <div class="field" style="margin-top:18px">
      <label for="campaign-scope">¿Qué territorio cubrirá?</label>
      <select id="campaign-scope" name="scopeType">
        <option value="department" ${scopeType === 'department' ? 'selected' : ''}>Un departamento (varios municipios)</option>
        <option value="municipality" ${scopeType === 'municipality' ? 'selected' : ''}>Un municipio (una sola localidad)</option>
      </select>
    </div>
    <div id="territory-fields">${territoryFields}</div>
    ${error ? `<p class="form-error" role="alert">${escapeHtml(error)}</p>` : ''}
    <div class="form-footer"><p class="privacy-note">${icon('globe')} La campaña tendrá un solo alcance territorial y un solo candidato.</p><button class="button button-primary" type="submit">Guardar territorio ${icon('arrow')}</button></div></form>`;
  renderShell({ title: 'Prepara la campaña', description: 'Define el territorio y crea el equipo inicial con el acceso correcto.', eyebrow: 'Candidato · Paso 2 de 3', step: 2, content });

  const nameInput = document.querySelector('#campaign-name');
  nameInput.addEventListener('input', () => {
    campaignDraft.name = nameInput.value;
    const preview = document.querySelector('.preview-campaign-name');
    if (preview) preview.textContent = nameInput.value || 'Nombre de campaña';
  });
  document.querySelector('#campaign-scope')?.addEventListener('change', (event) => {
    campaignDraft.scopeType = event.currentTarget.value;
    if (campaignDraft.scopeType === 'department') {
      campaignDraft.municipality = '';
      campaignDraft.customMunicipality = '';
    }
    renderCampaignForm();
  });
  document.querySelector('#department')?.addEventListener('change', (event) => {
    campaignDraft.department = event.currentTarget.value;
    campaignDraft.municipality = '';
    campaignDraft.customMunicipality = '';
    renderCampaignForm();
  });
  document.querySelector('#municipality-select')?.addEventListener('change', (event) => {
    campaignDraft.municipality = event.currentTarget.value;
    if (campaignDraft.municipality !== '__other__') campaignDraft.customMunicipality = '';
    renderCampaignForm();
  });
  document.querySelector('#municipality-custom')?.addEventListener('input', (event) => {
    campaignDraft.customMunicipality = event.currentTarget.value;
  });
  document.querySelector('#campaign-form').addEventListener('submit', saveCampaign);
}

async function saveCampaign(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const scopeType = campaignDraft.scopeType;
  const municipality = scopeType === 'municipality'
    ? (campaignDraft.municipality === '__other__' ? campaignDraft.customMunicipality.trim() : (campaignDraft.municipality || campaignDraft.customMunicipality.trim()))
    : '';
  const data = {
    name: form.elements.name.value,
    scopeType,
    department: campaignDraft.department,
    municipality,
  };
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    await api('/api/campaign', { method: 'POST', body: JSON.stringify(data) });
    campaignDraft = { name: '', scopeType: 'department', department: '', municipality: '', customMunicipality: '' };
    await refreshState();
    showToast('Territorio de campaña guardado');
  } catch (error) { renderCampaignForm(error.message); }
}

function renderChiefForm(error = '') {
  const content = `<div class="step-heading"><h2>Crea el acceso del jefe de campaña</h2><p>Podrá organizar coordinadores, líderes, metas y los puestos de votación.</p></div>
    <div class="notice">${icon('info')}<span>Entrega la contraseña temporal directamente al jefe. Tendrá que cambiarla en su primer ingreso.</span></div>
    <form id="chief-form"><div class="form-grid"><div class="field span-2"><label for="chief-name">Nombre del jefe de campaña</label><input id="chief-name" name="displayName" required maxlength="80" autocomplete="name" placeholder="Nombre y apellido" /></div><div class="field span-2"><label for="chief-user">Usuario único</label><input id="chief-user" name="username" required minlength="3" maxlength="40" pattern="[A-Za-z0-9._-]{3,40}" autocomplete="off" placeholder="Ej. jefe.campana" /><p class="field-hint">3–40 caracteres: letras, números, punto, guion o guion bajo.</p></div><div class="field span-2"><label for="chief-temp">Contraseña temporal</label><div class="password-wrap"><input id="chief-temp" name="temporaryPassword" type="password" required minlength="12" maxlength="128" autocomplete="new-password" placeholder="12 caracteres o más"/><button class="show-password" type="button" data-toggle-password="chief-temp">Ver</button></div></div></div><label class="check-row"><input type="checkbox" name="confirmShare" required /><span>Confirmo que entregaré esta contraseña temporal de forma privada.</span></label><p class="form-error" id="chief-error" role="alert" hidden></p><div class="form-footer"><p class="privacy-note">${icon('shield')} El usuario debe ser único en toda la plataforma.</p><button class="button button-primary" type="submit">Crear cuenta del jefe ${icon('arrow')}</button></div></form>`;
  renderShell({ title: 'Prepara la campaña', description: 'Define el territorio y crea el equipo inicial con el acceso correcto.', eyebrow: 'Candidato · Paso 3 de 3', step: 3, content, campaign: state.campaign, candidate: state.user, chief: null });
  document.querySelector('#chief-form').addEventListener('submit', createChief);
  bindPasswordToggles();
}

async function createChief(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const values = Object.fromEntries(new FormData(form));
  delete values.confirmShare;
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    await api('/api/candidate/chief', { method: 'POST', body: JSON.stringify(values) });
    await refreshState();
    showToast('Cuenta del jefe creada');
  } catch (error) {
    button.disabled = false;
    const target = document.querySelector('#chief-error');
    target.hidden = false;
    target.textContent = error.message;
  }
}

function renderCandidateSummaryTab({ campaign, chief, coordinators, leaders, witnesses, municipalities, localities }) {
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const chiefStatus = !chief ? 'Pendiente' : chief.blocked ? 'Bloqueada' : 'Activa';
  const chiefTone = !chief ? 'pill-amber' : chief.blocked ? 'pill-red' : 'pill-green';
  const supSummary = state.supportersSummary || { total: 0, eligible: 0, verified: 0, pending: 0, invalid: 0, retired: 0 };

  return `
    <div class="dash-grid-balanced">
      <section class="glass-card anim-rise" style="--stagger:2" data-glass>
        <div class="glass-card-head">
          <div><h2>Simpatizantes y electores</h2></div>
          <span class="pill pill-blue">${supSummary.eligible} elegibles</span>
        </div>
        <div class="grouped-list">
          <div class="grouped-row">
            <div class="grouped-row-copy"><strong>Verificados</strong><span>Con puesto, mesa y aceptación confirmada</span></div>
            <span class="pill pill-green">${supSummary.verified}</span>
          </div>
          <div class="grouped-row">
            <div class="grouped-row-copy"><strong>Pendientes por completar</strong><span>Falta puesto, mesa o ubicación</span></div>
            <span class="pill pill-amber">${supSummary.pending}</span>
          </div>
          <div class="grouped-row">
            <div class="grouped-row-copy"><strong>Inválidos o retirados</strong><span>No cuentan para metas (${supSummary.invalid} inv. · ${supSummary.retired} ret.)</span></div>
            <span class="pill">${supSummary.invalid + supSummary.retired}</span>
          </div>
          <div class="grouped-row">
            <div class="grouped-row-copy"><strong>Total en lista</strong><span>Incluye elegibles e historial conservado</span></div>
            <span class="pill pill-blue">${supSummary.total}</span>
          </div>
        </div>
        <div class="action-row">
          <button class="button button-primary button-sm" type="button" data-jump-tab="supporters">${icon('list')} Gestionar simpatizantes</button>
          <button class="button button-secondary button-sm" type="button" data-jump-tab="goals">${icon('target')} Metas</button>
          <button class="button button-secondary button-sm" type="button" data-jump-tab="sweep">${icon('check')} Barrido</button>
        </div>
      </section>

      <section class="glass-card anim-rise" style="--stagger:3" data-glass>
        <div class="glass-card-head">
          <div><h2>Equipo y estructura</h2><p>${escapeHtml(campaign.name)}</p></div>
          <button class="button button-secondary button-sm" type="button" data-jump-tab="team">Gestionar equipo</button>
        </div>
        <div class="grouped-list">
          <div class="grouped-row">
            <div class="grouped-row-copy">
              <strong>Jefe de campaña</strong>
              <span>${chief ? `${escapeHtml(chief.display_name)} (@${escapeHtml(chief.username)})` : 'Pendiente por crear en Equipo y roles'}</span>
            </div>
            <span class="pill ${chiefTone}">${chiefStatus}</span>
          </div>
          <div class="grouped-row">
            <div class="grouped-row-copy"><strong>Coordinadores</strong><span>${plural(coordinators.length, 'municipio asignable', 'municipios asignables')}</span></div>
            <span class="pill pill-blue">${coordinators.length}</span>
          </div>
          <div class="grouped-row">
            <div class="grouped-row-copy"><strong>Líderes en territorio</strong><span>Registran simpatizantes en barrios y veredas</span></div>
            <span class="pill pill-blue">${leaders.length}</span>
          </div>
          <div class="grouped-row">
            <div class="grouped-row-copy"><strong>Testigos y territorios</strong><span>${plural(witnesses.length, 'testigo', 'testigos')} · ${plural(municipalities.length, 'municipio', 'municipios')} · ${plural(localities.length, 'localidad', 'localidades')}</span></div>
            <span class="pill">${witnesses.length}</span>
          </div>
        </div>
        <div class="action-row">
          ${!chief
            ? `<button class="button button-primary button-sm" type="button" data-jump-tab="team" data-prefer-role="chief">${icon('people')} Crear jefe de campaña</button>`
            : `<button class="button button-primary button-sm" type="button" data-jump-tab="team">${icon('people')} Equipo y roles</button>`}
          <button class="button button-secondary button-sm" type="button" data-jump-tab="territories">${icon('pin')} Territorios</button>
          <button class="button button-secondary button-sm" type="button" data-jump-tab="stations">${icon('globe')} Puestos y mesas</button>
          <button class="button button-secondary button-sm" type="button" data-jump-tab="witnesses">${icon('shield')} Testigos</button>
        </div>
      </section>
    </div>
  `;
}

/* Panel de candidato y jefe de campaña */
function renderManagementDashboard() {
  const isCandidate = state.user.role === 'candidate';
  const isChief = state.user.role === 'chief';
  const campaign = state.campaign;
  const chief = state.chief || null;
  const team = state.team || [];
  const municipalities = state.territories?.municipalities || [];
  const localities = state.territories?.localities || [];
  const coordinators = team.filter((m) => m.role === 'coordinator');
  const leaders = team.filter((m) => m.role === 'leader');
  const witnesses = team.filter((m) => m.role === 'witness');
  const scopeLabel = campaign
    ? (campaign.municipality ? `${campaign.municipality}, ${campaign.department}` : `Todo ${campaign.department}`)
    : 'Sin territorio';

  const currentSection = activeNav === 'territories'
    ? 'territories'
    : activeNav === 'stations'
      ? 'stations'
      : activeNav === 'supporters'
        ? 'supporters'
        : activeNav === 'goals'
          ? 'goals'
          : activeNav === 'witnesses'
            ? 'witnesses'
            : activeNav === 'sweep'
              ? 'sweep'
              : activeNav === 'audit'
                ? 'audit'
                : activeNav === 'team'
                  ? 'team'
                  : isCandidate
                    ? 'resumen'
                    : 'team';

  if (isCandidate && !chief && !['coordinator', 'leader', 'witness', 'chief'].includes(newMemberRole)) {
    newMemberRole = 'chief';
  }
  if (isCandidate && chief && newMemberRole === 'chief') {
    newMemberRole = 'coordinator';
  }

  const supSummary = state.supportersSummary || { total: 0, eligible: 0, verified: 0, pending: 0, invalid: 0, retired: 0 };
  const totalTeamCount = team.length + (chief ? 1 : 0);
  const totalGoalTarget = Number(chief?.goalTarget || 0) + team.reduce((sum, m) => sum + Number(m.goalTarget || 0), 0);
  const stations = state.pollingStations || [];
  const witnessAssignments = state.witnessAssignments || [];
  const totalTablesConfigured = stations.reduce((sum, st) => sum + Number(st.tablesCount || 0), 0);
  const introTitle = currentSection === 'resumen'
    ? (campaign?.name || 'Resumen de campaña')
    : currentSection === 'team'
      ? 'Equipo y roles'
      : currentSection === 'stations'
        ? 'Puestos y mesas'
        : currentSection === 'supporters'
          ? 'Simpatizantes'
          : currentSection === 'goals'
            ? 'Metas de campaña'
            : currentSection === 'witnesses'
              ? 'Testigos electorales'
              : currentSection === 'sweep'
                ? 'Barrido electoral'
                : currentSection === 'audit'
                  ? 'Auditoría y reportes'
                  : 'Territorios de campaña';
  const introSub = currentSection === 'resumen'
    ? ''
    : currentSection === 'team'
      ? ''
      : currentSection === 'stations'
        ? ''
        : currentSection === 'supporters'
          ? ''
          : currentSection === 'goals'
            ? ''
            : currentSection === 'witnesses'
              ? ''
              : currentSection === 'sweep'
                ? ''
                : currentSection === 'audit'
                  ? ''
                  : campaign?.scope_type === 'municipality'
                    ? ''
                    : `Registra municipios de ${campaign?.department || 'la campaña'}, sus barrios o veredas y asigna coordinadores territoriales.`;

  const metricsHtml = currentSection === 'resumen'
    ? `<div class="metrics-strip">
        <div class="metric-pill anim-rise" style="--stagger:1" data-glass><span>Simpatizantes</span><strong data-count="${supSummary.eligible}">${supSummary.eligible}</strong><small>${supSummary.verified} verificados · ${supSummary.pending} pendientes</small></div>
        <div class="metric-pill anim-rise" style="--stagger:2" data-glass><span>Meta de campaña</span><strong data-count="${totalGoalTarget}">${totalGoalTarget}</strong><small>Simpatizantes esperados</small></div>
        <div class="metric-pill anim-rise" style="--stagger:3" data-glass><span>Equipo activo</span><strong data-count="${totalTeamCount}">${totalTeamCount}</strong><small>${chief ? 'Con jefe' : 'Sin jefe'} · ${coordinators.length} coord. · ${leaders.length} líd.</small></div>
        <div class="metric-pill anim-rise" style="--stagger:4" data-glass><span>Territorios</span><strong data-count="${municipalities.length}">${municipalities.length}</strong><small>${localities.length} barrios y veredas</small></div>
      </div>`
    : currentSection === 'team'
      ? `<div class="metrics-strip">
          <div class="metric-pill anim-rise" style="--stagger:1" data-glass><span>Coordinadores</span><strong data-count="${coordinators.length}">${coordinators.length}</strong></div>
          <div class="metric-pill anim-rise" style="--stagger:2" data-glass><span>Líderes</span><strong data-count="${leaders.length}">${leaders.length}</strong></div>
          <div class="metric-pill anim-rise" style="--stagger:3" data-glass><span>Testigos</span><strong data-count="${witnesses.length}">${witnesses.length}</strong></div>
          <div class="metric-pill anim-rise" style="--stagger:4" data-glass><span>Barrios y veredas</span><strong data-count="${localities.length}">${localities.length}</strong></div>
        </div>`
      : currentSection === 'stations'
        ? `<div class="metrics-strip">
            <div class="metric-pill anim-rise" style="--stagger:1" data-glass><span>Puestos configurados</span><strong data-count="${stations.length}">${stations.length}</strong></div>
            <div class="metric-pill anim-rise" style="--stagger:2" data-glass><span>Mesas habilitadas</span><strong data-count="${totalTablesConfigured}">${totalTablesConfigured}</strong></div>
            <div class="metric-pill anim-rise" style="--stagger:3" data-glass><span>Municipios cubiertos</span><strong data-count="${new Set(stations.map((s) => s.municipalityId)).size}">${new Set(stations.map((s) => s.municipalityId)).size}</strong></div>
            <div class="metric-pill anim-rise" style="--stagger:4" data-glass><span>Testigos disponibles</span><strong data-count="${witnesses.length}">${witnesses.length}</strong></div>
          </div>`
        : currentSection === 'witnesses'
          ? renderWitnessMetricsHtml(witnesses, witnessAssignments)
          : currentSection === 'supporters'
            ? renderSupportersMetricsHtml(supSummary)
            : currentSection === 'goals'
              ? renderGoalsMetricsHtml({ supSummary, coordinators, leaders })
              : currentSection === 'sweep'
                ? renderSweepMetricsHtml(state.supporters || [], supSummary)
                : currentSection === 'audit'
                  ? renderAuditReportsMetricsHtml({ supSummary, coordinators, leaders, municipalities, localities })
                  : '';

  const orderedMembers = [
    ...(isCandidate && chief ? [{
      id: chief.id,
      displayName: chief.display_name,
      username: chief.username,
      role: 'chief',
      documentNumber: chief.documentNumber,
      phone: chief.phone,
      goalTarget: chief.goalTarget,
      blocked: chief.blocked,
      mustChangePassword: chief.mustChangePassword,
    }] : []),
    ...team.filter((m) => m.role === 'coordinator'),
    ...team.filter((m) => m.role === 'leader'),
    ...team.filter((m) => m.role === 'witness'),
  ];

  const bodyHtml = currentSection === 'resumen'
    ? renderCandidateSummaryTab({ campaign, chief, coordinators, leaders, witnesses, municipalities, localities })
    : currentSection === 'team'
      ? renderTeamTab({ orderedMembers, coordinators, witnesses, leaders, municipalities, localities, isCandidate, isChief })
      : currentSection === 'stations'
        ? renderStationsSection({ municipalities, stations })
        : currentSection === 'supporters'
          ? renderSupportersSection()
          : currentSection === 'goals'
            ? renderManagementGoalsSection({ coordinators, leaders })
            : currentSection === 'witnesses'
              ? renderWitnessManagementSection({ witnesses, stations, assignments: witnessAssignments, canAssign: true })
              : currentSection === 'sweep'
                ? renderSweepSection({ isScopedRole: false })
                : currentSection === 'audit'
                  ? renderAuditReportsSection({ municipalities, localities, coordinators, leaders })
                  : renderTerritoriesTab({ campaign, municipalities, localities, coordinators });

  renderWithSidebar(`
    ${pageIntro(introTitle, introSub, '')}
    ${metricsHtml}
    ${bodyHtml}
  `);

  document.querySelectorAll('[data-jump-tab]').forEach((btn) => btn.addEventListener('click', () => {
    const sharedEl = findCardTitleElement(btn);
    const fromNav = activeNav;
    const toNav = btn.dataset.jumpTab;
    const srcSel = describeCardTitleSelector(btn);
    transitionView(() => {
      activeNav = toNav;
      teamCreateOpen = Boolean(btn.dataset.preferRole);
      territoryCreateMode = null;
      supporterOverlay = null;
      goalEditOverlay = null;
      witnessAssignId = null;
      if (btn.dataset.preferRole) newMemberRole = btn.dataset.preferRole;
      teamMemberDraft = { displayName: '', documentNumber: '', phone: '', goalTarget: '' };
      activeDrawer = null;
      render();
    }, {
      sharedEl,
      targetSelector: '.page-intro h1',
      mode: 'nav',
      returnOrigin: srcSel ? { type: 'nav', fromNav, toNav, sourceSelector: srcSel } : null,
    });
    window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  }));
  if (currentSection === 'team') {
    const activeMember = activeDrawer
      ? orderedMembers.find((m) => Number(m.id) === Number(activeDrawer.id))
      : null;

    if (teamCreateOpen) {
      openFocusOverlay({
        id: 'team-member-create',
        title: 'Nuevo integrante',
        subtitle: 'Completa su documento, teléfono y meta para generar su usuario y contraseña temporal automáticamente.',
        badge: 'Nuevo',
        maxWidth: 840,
        onClose: () => {
          teamCreateOpen = false;
          closeFocusOverlay();
          renderManagementDashboard();
        },
        bodyHtml: renderTeamCreateOverlayForm({ campaign, isCandidate, chief, coordinators, municipalities }),
      });
    } else if (activeMember && ['edit', 'reset', 'localities'].includes(activeDrawer?.type)) {
      const overlayMeta = {
        edit: { title: 'Editar integrante', subtitle: `Actualiza los datos y meta de ${activeMember.displayName}.`, badge: roleLabel(activeMember.role), maxWidth: 820 },
        reset: { title: 'Restablecer contraseña', subtitle: `Genera una nueva clave temporal para @${activeMember.username}.`, badge: 'Credenciales', maxWidth: 680 },
        localities: { title: 'Territorios asignados', subtitle: `Selecciona barrios o veredas para ${activeMember.displayName}.`, badge: 'Líder', maxWidth: 720 },
      }[activeDrawer.type];
      openFocusOverlay({
        id: `team-action-${activeDrawer.type}-${activeMember.id}`,
        ...overlayMeta,
        onClose: () => {
          activeDrawer = null;
          closeFocusOverlay();
          renderManagementDashboard();
        },
        bodyHtml: renderTeamMemberActionOverlayForm(activeMember, activeDrawer.type, { coordinators, localities, isCandidate }),
      });
    } else {
      closeFocusOverlay();
    }
    bindTeamTabEvents(orderedMembers);
  } else if (currentSection === 'territories') {
    if (territoryCreateMode) {
      openFocusOverlay({
        id: `territory-create-${territoryCreateMode}`,
        title: territoryCreateMode === 'municipality' ? 'Agregar municipio' : 'Agregar barrio o vereda',
        subtitle: territoryCreateMode === 'municipality'
          ? `Habilita un nuevo municipio dentro de ${campaign.department}.`
          : `Registra una ubicación dentro de ${campaign?.scope_type === 'municipality' ? campaign.municipality : 'un municipio de la campaña'}.`,
        badge: territoryCreateMode === 'municipality' ? 'Municipio' : 'Ubicación',
        maxWidth: 680,
        onClose: () => {
          territoryCreateMode = null;
          territoryLocalityMuniId = null;
          muniCustomMode = false;
          closeFocusOverlay();
          renderManagementDashboard();
        },
        bodyHtml: renderTerritoryOverlayForm({ campaign, municipalities, mode: territoryCreateMode, preselectedMuniId: territoryLocalityMuniId }),
      });
    } else {
      closeFocusOverlay();
    }
    bindTerritoriesTabEvents();
  } else if (currentSection === 'stations') {
    closeFocusOverlay();
    bindStationsEvents();
  } else if (currentSection === 'supporters') {
    syncSupportersOverlay();
    bindSupportersEvents();
  } else if (currentSection === 'goals') {
    syncGoalEditOverlay();
    bindGoalsEvents();
  } else if (currentSection === 'witnesses') {
    syncWitnessAssignOverlay(witnesses, stations);
    bindWitnessManagementEvents(witnesses, stations);
  } else if (currentSection === 'sweep') {
    closeFocusOverlay();
    bindSweepEvents();
  } else if (currentSection === 'audit') {
    closeFocusOverlay();
    bindAuditReportsEvents();
  } else {
    closeFocusOverlay();
  }
  bindPasswordToggles();
  animateCounters();
}

function renderTeamCreateOverlayForm({ campaign, isCandidate, chief, coordinators, municipalities }) {
  const canCreateChief = isCandidate && !chief;
  const effectiveRole = (newMemberRole === 'chief' && !canCreateChief) ? 'coordinator' : newMemberRole;
  const isDeptCampaign = campaign?.scope_type === 'department';
  const roleExtraField = effectiveRole === 'coordinator' && isDeptCampaign
    ? `<div class="field"><label for="m-muni">Municipio inicial (opcional)</label><select id="m-muni" name="municipalityId"><option value="">Asignar después en Territorios</option>${municipalities.map((m) => `<option value="${m.id}">${escapeHtml(m.name)}</option>`).join('')}</select></div>`
    : effectiveRole === 'leader'
      ? `<div class="field"><label for="m-coord">Coordinador supervisor</label><select id="m-coord" name="coordinatorId"><option value="">Seleccionar coordinador…</option>${coordinators.map((c) => `<option value="${c.id}">${escapeHtml(c.displayName)}${c.municipalityName ? ` · ${escapeHtml(c.municipalityName)}` : ''}</option>`).join('')}</select></div>`
      : '';

  return `
    <form id="create-member-form">
      <div class="form-grid">
        <div class="field">
          <label for="m-role">Rol en campaña</label>
          <select id="m-role" name="role">
            ${canCreateChief ? `<option value="chief" ${effectiveRole === 'chief' ? 'selected' : ''}>Jefe de campaña</option>` : ''}
            <option value="coordinator" ${effectiveRole === 'coordinator' ? 'selected' : ''}>Coordinador</option>
            <option value="leader" ${effectiveRole === 'leader' ? 'selected' : ''}>Líder</option>
            <option value="witness" ${effectiveRole === 'witness' ? 'selected' : ''}>Testigo</option>
          </select>
        </div>
        <div class="field"><label for="m-name">Nombre completo</label><input id="m-name" name="displayName" required maxlength="80" value="${escapeHtml(teamMemberDraft.displayName)}" placeholder="Nombre y apellido" /></div>
        <div class="field"><label for="m-doc">Número de documento</label><input id="m-doc" name="documentNumber" required maxlength="30" inputmode="numeric" value="${escapeHtml(teamMemberDraft.documentNumber)}" placeholder="Ej. 1020304050" /></div>
        <div class="field"><label for="m-phone">Teléfono</label><input id="m-phone" name="phone" type="tel" required maxlength="25" inputmode="tel" value="${escapeHtml(teamMemberDraft.phone)}" placeholder="Ej. 3001234567" /></div>
        <div class="field ${roleExtraField ? '' : 'span-2'}"><label for="m-goal">Meta de simpatizantes / electores</label><input id="m-goal" name="goalTarget" type="number" min="0" max="1000000" step="1" required value="${escapeHtml(teamMemberDraft.goalTarget)}" placeholder="Ej. 50" /></div>
        ${roleExtraField}
      </div>
      <p class="form-error" id="team-form-error" role="alert" hidden></p>
      <div class="form-footer">
        <span class="field-hint">Su usuario y clave temporal se mostrarán al crear la cuenta para que la cambie al entrar.</span>
        <div class="form-footer-actions">
          <button class="button button-secondary" type="button" data-cancel-team-create>Cancelar</button>
          <button class="button button-primary" type="submit">Crear integrante</button>
        </div>
      </div>
    </form>
  `;
}

function renderTeamTab({ orderedMembers, coordinators, leaders, witnesses, isCandidate }) {
  const totalMembers = orderedMembers.length;
  const chiefCount = orderedMembers.filter((m) => m.role === 'chief').length;
  const visibleMembers = teamRoleFilter === 'all'
    ? orderedMembers
    : orderedMembers.filter((m) => m.role === teamRoleFilter);

  const filterChips = [
    { id: 'all', label: `Todos (${totalMembers})` },
    ...(isCandidate ? [{ id: 'chief', label: `Jefe de campaña (${chiefCount})` }] : []),
    { id: 'coordinator', label: `Coordinadores (${coordinators.length})` },
    { id: 'leader', label: `Líderes (${leaders.length})` },
    { id: 'witness', label: `Testigos (${witnesses.length})` },
  ];

  const emptyMessage = totalMembers === 0
    ? {
        title: 'Todavía no hay usuarios en esta campaña',
        copy: 'Pulsa + Nuevo integrante para registrar al jefe de campaña, coordinadores, líderes o testigos y generar sus credenciales.',
      }
    : {
        title: 'Sin cuentas en este filtro',
        copy: 'No hay integrantes registrados con ese rol. Cambia el filtro o registra un nuevo integrante.',
      };

  return `<div class="dash-stack">
    <section class="glass-card anim-rise" style="--stagger:2" data-glass>
      <div class="glass-card-head">
        <div><h2>Equipo de campaña</h2></div>
        <div class="grouped-row-end">
          <span class="pill ${totalMembers ? 'pill-blue' : 'pill-amber'}">${totalMembers} ${totalMembers === 1 ? 'cuenta' : 'cuentas'}</span>
          <button class="button button-primary button-sm" type="button" id="toggle-create-member">${icon('plus')} Nuevo integrante</button>
        </div>
      </div>

      ${totalMembers > 0 ? `
        <div class="disclosure-toolbar">
          <div class="team-filter-bar" role="tablist" aria-label="Filtrar equipo por rol">
            ${filterChips.map((chip) => `<button type="button" class="team-filter-chip ${teamRoleFilter === chip.id ? 'is-active' : ''}" data-team-filter="${chip.id}">${escapeHtml(chip.label)}</button>`).join('')}
          </div>
          ${visibleMembers.length > 0 ? renderBulkDisclosureButton('member:') : ''}
        </div>
      ` : ''}

      ${visibleMembers.length === 0
        ? `<div class="team-list-shell">
            ${totalMembers > 0 ? `<div class="team-list-cols">
              <span>Integrante y rol</span>
              <span>Credenciales de acceso</span>
              <span>Documento, teléfono y meta</span>
              <span>Acciones</span>
            </div>` : ''}
            <div class="team-list-empty">
              <strong>${escapeHtml(emptyMessage.title)}</strong>
              <p>${escapeHtml(emptyMessage.copy)}</p>
              <div class="empty-state-actions">
                ${totalMembers > 0 ? `<button class="button button-secondary button-sm" type="button" data-team-filter="all">Ver todos</button>` : ''}
                <button class="button button-primary button-sm" type="button" data-empty-create-member>${icon('plus')} Nuevo integrante</button>
              </div>
            </div>
          </div>`
        : `<div class="campaign-list">
            ${visibleMembers.map((m) => renderMemberListRow(m, { isCandidate })).join('')}
          </div>`}
    </section>
  </div>`;
}

function renderTeamMemberActionOverlayForm(m, type, { coordinators, localities, isCandidate }) {
  if (type === 'edit') {
    return `<form data-edit-form="${m.id}">
      <div class="form-grid">
        <div class="field"><label for="edit-name-${m.id}">Nombre completo</label><input id="edit-name-${m.id}" name="displayName" required maxlength="80" value="${escapeHtml(m.displayName)}" /></div>
        <div class="field"><label for="edit-user-${m.id}">Usuario</label><input id="edit-user-${m.id}" name="username" required minlength="3" maxlength="40" pattern="[A-Za-z0-9._-]{3,40}" value="${escapeHtml(m.username)}" /></div>
        <div class="field"><label for="edit-doc-${m.id}">Número de documento</label><input id="edit-doc-${m.id}" name="documentNumber" maxlength="30" inputmode="numeric" value="${escapeHtml(m.documentNumber || '')}" placeholder="Sin registrar" /></div>
        <div class="field"><label for="edit-phone-${m.id}">Teléfono</label><input id="edit-phone-${m.id}" name="phone" type="tel" maxlength="25" inputmode="tel" value="${escapeHtml(m.phone || '')}" placeholder="Sin registrar" /></div>
        <div class="field ${m.role === 'leader' ? '' : 'span-2'}"><label for="edit-goal-${m.id}">Meta de simpatizantes / electores</label><input id="edit-goal-${m.id}" name="goalTarget" type="number" min="0" max="1000000" step="1" value="${Number(m.goalTarget || 0)}" /></div>
        ${m.role === 'leader' ? `<div class="field"><label for="edit-coord-${m.id}">Coordinador supervisor</label><select id="edit-coord-${m.id}" name="coordinatorId"><option value="">Sin coordinador</option>${coordinators.map((c) => `<option value="${c.id}" ${c.id === m.coordinatorId ? 'selected' : ''}>${escapeHtml(c.displayName)}${c.municipalityName ? ` · ${escapeHtml(c.municipalityName)}` : ''}</option>`).join('')}</select></div>` : ''}
      </div>
      <div class="form-footer">
        <span class="field-hint">Los cambios de datos y meta se reflejarán de inmediato en la lista del equipo.</span>
        <div class="form-footer-actions">
          <button class="button button-secondary" type="button" data-close-drawer>Cancelar</button>
          <button class="button button-primary" type="submit">Guardar cambios</button>
        </div>
      </div>
    </form>`;
  }
  if (type === 'reset') {
    return `<form data-reset-form="${m.id}">
      <div class="field">
        <label for="reset-pass-${m.id}">Nueva contraseña temporal (opcional)</label>
        <div class="password-wrap">
          <input id="reset-pass-${m.id}" name="temporaryPassword" type="password" minlength="12" maxlength="128" placeholder="Déjala vacía para generar una automática" />
          <button class="show-password" type="button" data-toggle-password="reset-pass-${m.id}">Ver</button>
        </div>
        <p class="field-hint">Al guardarla se mostrará la nueva clave para compartirla; el integrante deberá cambiarla al entrar.</p>
      </div>
      <div class="form-footer">
        <span class="field-hint">Se cerrarán sesiones abiertas con la clave anterior.</span>
        <div class="form-footer-actions">
          <button class="button button-secondary" type="button" data-close-drawer>Cancelar</button>
          <button class="button button-primary" type="submit">Restablecer clave</button>
        </div>
      </div>
    </form>`;
  }
  if (type === 'localities' && isCandidate) {
    const sup = coordinators.find((c) => c.id === m.coordinatorId);
    const supMuniIds = new Set(sup?.municipalityIds?.length ? sup.municipalityIds : (sup?.municipalityId ? [sup.municipalityId] : []));
    const allowedLocs = supMuniIds.size ? localities.filter((l) => supMuniIds.has(l.municipalityId)) : [];
    const selectedIds = new Set((m.localities || []).map((l) => l.id));
    const supMunisLabel = sup?.municipalityName || 'sus municipios';
    return `<form data-leader-loc-form="${m.id}">
      ${!supMuniIds.size
        ? `<div class="notice">${icon('info')}<span>Asigna primero un municipio al coordinador supervisor para elegir barrios o veredas.</span></div>`
        : allowedLocs.length === 0
          ? `<div class="notice">${icon('info')}<span>No hay barrios o veredas registrados en ${escapeHtml(supMunisLabel)}.</span></div>`
          : `<span class="group-label">Barrios y veredas en ${escapeHtml(supMunisLabel)}</span>
             <div class="chip-grid">${allowedLocs.map((l) => `<label class="glass-chip glass-chip-check ${selectedIds.has(l.id) ? 'is-selected' : ''}"><input type="checkbox" name="localityIds" value="${l.id}" ${selectedIds.has(l.id) ? 'checked' : ''} />${escapeHtml(l.name)} <small>${escapeHtml(supMuniIds.size > 1 ? `${l.kind} · ${l.municipalityName}` : l.kind)}</small></label>`).join('')}</div>`}
      <div class="form-footer">
        <span class="field-hint">Los barrios o veredas seleccionados determinan la cobertura del líder.</span>
        <div class="form-footer-actions">
          <button class="button button-secondary" type="button" data-close-drawer>Cancelar</button>
          ${allowedLocs.length ? `<button class="button button-primary" type="submit">Guardar territorios</button>` : ''}
        </div>
      </div>
    </form>`;
  }
  return '';
}

function renderMemberListRow(m, { isCandidate }) {
  const statusPill = m.blocked
    ? '<span class="pill pill-red">Suspendida</span>'
    : m.mustChangePassword
      ? '<span class="pill pill-amber">Clave temporal</span>'
      : '<span class="pill pill-green">Activa</span>';

  let territoryText = 'Sin territorio asignado';
  if (m.role === 'chief') {
    territoryText = 'Administración operativa general de campaña';
  } else if (m.role === 'coordinator') {
    const muniCount = m.assignedMunicipalities?.length || (m.municipalityId ? 1 : 0);
    territoryText = m.municipalityName
      ? `${muniCount > 1 ? 'Municipios' : 'Municipio'}: ${m.municipalityName}`
      : 'Municipio pendiente';
  } else if (m.role === 'leader') {
    const sup = m.coordinatorName ? `Coord: ${m.coordinatorName}` : 'Sin coordinador';
    const locs = m.localities?.length ? ` · ${m.localities.map((l) => l.name).join(', ')}` : ' · Sin barrios/veredas';
    territoryText = `${sup}${locs}`;
  } else {
    territoryText = 'Mesa por asignar en etapa de testigos';
  }

  const infoParts = [
    m.documentNumber ? `Doc: ${m.documentNumber}` : 'Doc: pendiente',
    m.phone ? `Tel: ${m.phone}` : 'Tel: pendiente',
    `Meta: ${Number(m.goalTarget || 0)} simpatizantes`,
  ];

  const credStateText = m.blocked
    ? 'Acceso suspendido temporalmente'
    : m.mustChangePassword
      ? 'Clave temporal asignada · cambiará al entrar'
      : 'Contraseña propia activa';

  return renderDisclosureCard({
    key: `member:${m.id}`,
    defaultOpen: false,
    suspended: m.blocked,
    avatarHtml: `<span class="member-avatar ${m.blocked ? 'is-blocked' : ''}">${escapeHtml(initials(m.displayName))}</span>`,
    titleHtml: `
      <strong>${escapeHtml(m.displayName)}</strong>
      <span class="pill pill-blue">${escapeHtml(roleLabel(m.role))}</span>
      ${statusPill}
    `,
    subtitleHtml: `@${escapeHtml(m.username)} · Meta: ${Number(m.goalTarget || 0)} simpatizantes`,
    bodyHtml: `
      <div class="disclosure-details-grid">
        <div class="disclosure-detail-box">
          <span>Credenciales de acceso</span>
          <div class="team-cred-line">
            <span class="team-cred-chip">@${escapeHtml(m.username)}</span>
            <span class="team-cred-status">${escapeHtml(credStateText)}</span>
          </div>
        </div>
        <div class="disclosure-detail-box">
          <span>Territorio y supervisión</span>
          <strong>${escapeHtml(territoryText)}</strong>
        </div>
        <div class="disclosure-detail-box disclosure-detail-wide">
          <span>Documento, teléfono y meta</span>
          <strong>${escapeHtml(infoParts.join(' · '))}</strong>
        </div>
      </div>
      <div class="disclosure-actions-bar">
        <div class="campaign-row-actions">
          <button class="button button-secondary button-sm" type="button" data-open-drawer="edit:${m.id}">${icon('edit')} Editar</button>
          ${isCandidate && m.role === 'leader' ? `<button class="button button-secondary button-sm" type="button" data-open-drawer="localities:${m.id}">${icon('pin')} Territorios</button>` : ''}
          <button class="button button-secondary button-sm" type="button" data-open-drawer="reset:${m.id}">Restablecer clave</button>
          <button class="button ${m.blocked ? 'button-secondary' : 'button-amber'} button-sm" type="button" data-toggle-block="${m.id}" data-blocked="${m.blocked}">${icon(m.blocked ? 'play' : 'pause')} ${m.blocked ? 'Reactivar' : 'Suspender'}</button>
          <button class="button button-danger button-sm" type="button" data-delete-member="${m.id}">${icon('trash')} Eliminar</button>
        </div>
      </div>
    `,
  });
}

function bindTeamTabEvents(orderedMembers = []) {
  const openCreate = (preferRole = null) => {
    if (preferRole) newMemberRole = preferRole;
    teamMemberDraft = { displayName: '', documentNumber: '', phone: '', goalTarget: '' };
    activeDrawer = null;
    teamCreateOpen = true;
    renderManagementDashboard();
  };
  document.querySelector('#toggle-create-member')?.addEventListener('click', () => openCreate());
  document.querySelector('#open-create-member')?.addEventListener('click', () => openCreate());
  document.querySelectorAll('[data-empty-create-member]').forEach((btn) => btn.addEventListener('click', () => openCreate()));
  document.querySelectorAll('[data-team-filter]').forEach((btn) => btn.addEventListener('click', () => {
    const nextFilter = btn.dataset.teamFilter;
    if (nextFilter === teamRoleFilter) return;
    transitionView(() => {
      teamRoleFilter = nextFilter;
      renderManagementDashboard();
    }, { crossfade: true });
  }));
  document.querySelector('[data-cancel-team-create]')?.addEventListener('click', () => {
    teamCreateOpen = false;
    closeFocusOverlay();
    renderManagementDashboard();
  });

  document.querySelector('#m-role')?.addEventListener('change', (event) => {
    const form = document.querySelector('#create-member-form');
    if (form) {
      const fd = new FormData(form);
      teamMemberDraft = {
        displayName: String(fd.get('displayName') || ''),
        documentNumber: String(fd.get('documentNumber') || ''),
        phone: String(fd.get('phone') || ''),
        goalTarget: String(fd.get('goalTarget') || ''),
      };
    }
    newMemberRole = event.currentTarget.value;
    renderManagementDashboard();
  });

  document.querySelector('#create-member-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = Object.fromEntries(new FormData(form));
    const role = data.role || newMemberRole;
    data.role = role;
    const errEl = document.querySelector('#team-form-error');
    errEl.hidden = true;
    const btn = form.querySelector('button[type="submit"]');
    btn.disabled = true;
    try {
      if (role === 'chief') {
        const res = await api('/api/candidate/chief', { method: 'POST', body: JSON.stringify(data) });
        newMemberRole = 'coordinator';
        teamCreateOpen = false;
        teamMemberDraft = { displayName: '', documentNumber: '', phone: '', goalTarget: '' };
        closeFocusOverlay();
        await refreshState();
        showCredentialsModal({
          title: 'Jefe de campaña creado',
          subtitle: 'Comparte estas credenciales con el jefe de campaña. Al ingresar deberá cambiar su contraseña temporal.',
          displayName: res.chief.display_name,
          username: res.chief.username,
          password: res.temporaryPassword,
          role: 'chief',
          documentNumber: res.chief.documentNumber,
          phone: res.chief.phone,
          goalTarget: res.chief.goalTarget,
        });
      } else {
        const res = await api('/api/team', { method: 'POST', body: JSON.stringify(data) });
        teamCreateOpen = false;
        teamMemberDraft = { displayName: '', documentNumber: '', phone: '', goalTarget: '' };
        closeFocusOverlay();
        await refreshState();
        showCredentialsModal({
          title: 'Integrante creado',
          subtitle: 'Usuario y contraseña temporal generados automáticamente para su primer ingreso.',
          displayName: res.member.displayName,
          username: res.member.username,
          password: res.temporaryPassword,
          role: res.member.role,
          documentNumber: res.member.documentNumber,
          phone: res.member.phone,
          goalTarget: res.member.goalTarget,
        });
      }
    } catch (error) {
      btn.disabled = false;
      errEl.hidden = false;
      errEl.textContent = error.message;
    }
  });

  document.querySelectorAll('[data-open-drawer]').forEach((btn) => btn.addEventListener('click', () => {
    const [type, idStr] = btn.dataset.openDrawer.split(':');
    const id = Number(idStr);
    const isClosing = activeDrawer?.type === type && activeDrawer?.id === id;
    const apply = () => {
      teamCreateOpen = false;
      activeDrawer = isClosing ? null : { type, id };
      renderManagementDashboard();
    };
    if (isClosing) return apply();
    const srcSel = describeCardTitleSelector(btn);
    transitionView(apply, {
      sharedEl: findCardTitleElement(btn),
      targetSelector: '#form-overlay-title',
      crossfade: false,
      returnOrigin: srcSel ? { type: 'overlay', sourceSelector: srcSel } : null,
    });
  }));

  document.querySelectorAll('[data-close-drawer]').forEach((btn) => btn.addEventListener('click', () => {
    activeDrawer = null;
    closeFocusOverlay();
    renderManagementDashboard();
  }));

  document.querySelectorAll('[data-toggle-block]').forEach((btn) => btn.addEventListener('click', async () => {
    const id = Number(btn.dataset.toggleBlock);
    const blocked = btn.dataset.blocked !== 'true';
    btn.disabled = true;
    try {
      await api(`/api/team/${id}/block`, { method: 'POST', body: JSON.stringify({ blocked }) });
      await refreshState();
      showToast(blocked ? 'Integrante suspendido' : 'Integrante reactivado');
    } catch (error) {
      btn.disabled = false;
      showToast(error.message);
    }
  }));

  document.querySelectorAll('[data-delete-member]').forEach((btn) => btn.addEventListener('click', () => {
    const id = Number(btn.dataset.deleteMember);
    const member = orderedMembers.find((m) => Number(m.id) === id);
    if (member) confirmDeleteMember(member);
  }));

  document.querySelectorAll('[data-edit-form]').forEach((form) => form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const id = Number(form.dataset.editForm);
    const data = Object.fromEntries(new FormData(form));
    await withSubmitBusy(form, async () => {
      try {
        await api(`/api/team/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
        activeDrawer = null;
        closeFocusOverlay();
        await refreshState();
        showToast('Cuenta actualizada');
      } catch (error) { showToast(error.message); }
    }, 'Guardando…');
  }));

  document.querySelectorAll('[data-reset-form]').forEach((form) => form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const id = Number(form.dataset.resetForm);
    const raw = Object.fromEntries(new FormData(form));
    const payload = { temporaryPassword: (raw.temporaryPassword || '').trim() || undefined };
    await withSubmitBusy(form, async () => {
      try {
        const res = await api(`/api/team/${id}/reset-password`, { method: 'POST', body: JSON.stringify(payload) });
        activeDrawer = null;
        closeFocusOverlay();
        await refreshState();
        showCredentialsModal({
          title: 'Contraseña temporal restablecida',
          subtitle: 'Comparte esta clave privada; deberá cambiarla al iniciar sesión.',
          displayName: res.member.displayName,
          username: res.member.username,
          password: res.temporaryPassword,
          role: res.member.role,
          documentNumber: res.member.documentNumber,
          phone: res.member.phone,
          goalTarget: res.member.goalTarget,
        });
      } catch (error) { showToast(error.message); }
    }, 'Restableciendo…');
  }));

  document.querySelectorAll('[data-leader-loc-form]').forEach((form) => {
    form.querySelectorAll('input[type="checkbox"]').forEach((cb) => cb.addEventListener('change', () => {
      cb.closest('.glass-chip-check')?.classList.toggle('is-selected', cb.checked);
    }));
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const id = Number(form.dataset.leaderLocForm);
      const localityIds = [...form.querySelectorAll('input[name="localityIds"]:checked')].map((el) => Number(el.value));
      await withSubmitBusy(form, async () => {
        try {
          await api(`/api/leaders/${id}/localities`, { method: 'PUT', body: JSON.stringify({ localityIds }) });
          activeDrawer = null;
          closeFocusOverlay();
          await refreshState();
          showToast('Territorios del líder actualizados');
        } catch (error) { showToast(error.message); }
      }, 'Guardando…');
    });
  });
}

function renderTerritoryOverlayForm({ campaign, municipalities, mode, preselectedMuniId = null }) {
  if (mode === 'municipality') {
    const isDept = campaign?.scope_type === 'department';
    const catalogMunis = isDept ? getColombiaMunicipalities(campaign?.department) : [];
    const existingNames = new Set(municipalities.map((m) => m.name.trim().toLocaleLowerCase('es-CO')));
    const availableMunis = catalogMunis.filter((m) => !existingNames.has(m.toLocaleLowerCase('es-CO')));
    const showCatalogSelect = availableMunis.length > 0 && !muniCustomMode;

    return `
      <form id="add-muni-form">
        ${catalogMunis.length > 0
          ? `<div class="field">
              <label for="muni-select">Municipio</label>
              <select id="muni-select" name="selectedName" autofocus ${showCatalogSelect ? 'required' : ''}>
                <option value="">Selecciona un municipio…</option>
                ${availableMunis.map((m) => `<option value="${escapeHtml(m)}">${escapeHtml(m)}</option>`).join('')}
                <option value="__other__" ${muniCustomMode ? 'selected' : ''}>Otro municipio (escribir manualmente)</option>
              </select>
            </div>`
          : ''}
        ${!showCatalogSelect
          ? `<div class="field" style="margin-top:${catalogMunis.length > 0 ? '12px' : '0'}"><label for="muni-name">Nombre del municipio</label><input id="muni-name" name="name" required maxlength="80" autofocus placeholder="Ej. Medellín" /></div>`
          : ''}
        <p class="form-error" id="muni-error" role="alert" hidden></p>
        <div class="form-footer">
          <span class="field-hint">Quedará disponible para asignar coordinadores, barrios y veredas.</span>
          <div class="form-footer-actions">
            <button class="button button-secondary" type="button" data-cancel-territory-create>Cancelar</button>
            <button class="button button-primary" type="submit">Guardar municipio</button>
          </div>
        </div>
      </form>
    `;
  }

  const isSoleMunicipality = campaign?.scope_type === 'municipality' && municipalities.length === 1;
  const soleMuni = isSoleMunicipality ? municipalities[0] : null;
  const targetMuniId = Number(preselectedMuniId || soleMuni?.id || municipalities[0]?.id || 0);

  return `
    <form id="add-locality-form">
      <div class="form-grid">
        ${isSoleMunicipality
          ? `<div class="field">
              <label>Municipio de la campaña</label>
              <input type="hidden" name="municipalityId" value="${soleMuni.id}" />
              <div class="team-cred-chip" style="min-height:46px;padding:0 14px;width:100%;border-radius:14px">${escapeHtml(soleMuni.name)} · ${escapeHtml(campaign.department)}</div>
            </div>`
          : `<div class="field"><label for="loc-muni">Municipio</label><select id="loc-muni" name="municipalityId" required>${municipalities.map((m) => `<option value="${m.id}" ${Number(m.id) === targetMuniId ? 'selected' : ''}>${escapeHtml(m.name)}</option>`).join('')}</select></div>`}
        <div class="field">
          <label for="loc-kind">Tipo de ubicación</label>
          <select id="loc-kind" name="kind">
            <option value="barrio" ${newLocalityKind === 'barrio' ? 'selected' : ''}>Barrio</option>
            <option value="vereda" ${newLocalityKind === 'vereda' ? 'selected' : ''}>Vereda</option>
          </select>
        </div>
        <div class="field span-2"><label for="loc-name">Nombre del barrio o vereda</label><input id="loc-name" name="name" required maxlength="80" autofocus placeholder="Ej. El Poblado o Santa Elena" /></div>
      </div>
      <p class="form-error" id="loc-error" role="alert" hidden></p>
      <div class="form-footer">
        <span class="field-hint">Quedará asignado al municipio seleccionado para distribuirlo entre líderes.</span>
        <div class="form-footer-actions">
          <button class="button button-secondary" type="button" data-cancel-territory-create>Cancelar</button>
          <button class="button button-primary" type="submit">Agregar ubicación</button>
        </div>
      </div>
    </form>
  `;
}

function renderTerritoriesTab({ campaign, municipalities, localities, coordinators }) {
  const isDept = campaign?.scope_type === 'department';

  if (!isDept) {
    const soleMuni = municipalities[0] || { id: null, name: campaign?.municipality || 'Municipio' };
    const muniLocs = soleMuni.id
      ? localities.filter((l) => l.municipalityId === soleMuni.id)
      : localities;
    const barrios = muniLocs.filter((l) => l.kind === 'barrio');
    const veredas = muniLocs.filter((l) => l.kind === 'vereda');

    return `<div class="dash-stack">
      <section class="glass-card anim-rise" style="--stagger:1" data-glass>
        <div class="glass-card-head">
          <div>
            <h2>Barrios y veredas · ${escapeHtml(soleMuni.name)}</h2>
          </div>
          <div class="grouped-row-end">
            <span class="pill pill-blue">${muniLocs.length} ${muniLocs.length === 1 ? 'ubicación' : 'ubicaciones'}</span>
            <button class="button button-primary button-sm" type="button" id="open-add-locality" ${municipalities.length === 0 ? 'disabled' : ''}>${icon('plus')} Agregar barrio o vereda</button>
          </div>
        </div>

        ${muniLocs.length === 0
          ? `<div class="team-list-shell">
              <div class="team-list-empty">
                <strong>Aún no hay barrios o veredas en ${escapeHtml(soleMuni.name)}</strong>
                ${municipalities.length > 0 ? `<button class="button button-primary button-sm" type="button" data-empty-add-locality style="margin-top:6px">${icon('plus')} Agregar barrio o vereda</button>` : ''}
              </div>
            </div>`
          : `<div class="territory-group-grid">
              <div class="territory-group-box">
                <div class="territory-group-head">
                  <strong>Barrios</strong>
                  <span class="pill pill-blue">${barrios.length}</span>
                </div>
                ${barrios.length
                  ? `<div class="chip-grid">${barrios.map((l) => `<span class="glass-chip">${escapeHtml(l.name)} <small>Barrio</small></span>`).join('')}</div>`
                  : `<p class="field-hint">Sin barrios registrados aún en ${escapeHtml(soleMuni.name)}.</p>`}
              </div>
              <div class="territory-group-box">
                <div class="territory-group-head">
                  <strong>Veredas</strong>
                  <span class="pill pill-green">${veredas.length}</span>
                </div>
                ${veredas.length
                  ? `<div class="chip-grid">${veredas.map((l) => `<span class="glass-chip">${escapeHtml(l.name)} <small>Vereda</small></span>`).join('')}</div>`
                  : `<p class="field-hint">Sin veredas registradas aún en ${escapeHtml(soleMuni.name)}.</p>`}
              </div>
            </div>`}
      </section>
    </div>`;
  }

  return `<div class="dash-stack">
    <section class="glass-card anim-rise" style="--stagger:1" data-glass>
      <div class="glass-card-head">
        <div>
          <h2>Municipios y sus ubicaciones</h2>
          <p>Cada barrio o vereda aparece agrupado bajo el municipio creado en ${escapeHtml(campaign?.department || 'la campaña')}.</p>
        </div>
        <div class="grouped-row-end">
          <button class="button button-secondary button-sm" type="button" id="open-add-locality" ${municipalities.length === 0 ? 'disabled' : ''}>${icon('plus')} Agregar barrio o vereda</button>
          <button class="button button-primary button-sm" type="button" id="open-add-muni">${icon('plus')} Agregar municipio</button>
        </div>
      </div>

      ${municipalities.length === 0
        ? `<div class="team-list-shell">
            <div class="team-list-empty">
              <strong>Aún no hay municipios habilitados en ${escapeHtml(campaign?.department || 'esta campaña')}</strong>
              <p>Agrega al menos un municipio para registrar sus barrios o veredas y asignarlo a coordinadores.</p>
              <div class="empty-state-actions">
                <button class="button button-primary button-sm" type="button" data-empty-add-muni>${icon('plus')} Agregar municipio</button>
              </div>
            </div>
          </div>`
        : `<div class="campaign-list">
            ${municipalities.map((m) => {
              const locs = localities.filter((l) => l.municipalityId === m.id);
              const assignedCoords = coordinators.filter((c) => (c.municipalityIds || []).includes(m.id) || c.municipalityId === m.id);
              return `<article class="territory-muni-card">
                <div class="territory-muni-head">
                  <div class="grouped-row-main">
                    <span class="member-avatar">${escapeHtml(initials(m.name))}</span>
                    <div class="grouped-row-copy">
                      <strong>${escapeHtml(m.name)}</strong>
                      <span>${locs.length} ${locs.length === 1 ? 'ubicación' : 'ubicaciones'} · ${assignedCoords.length} ${assignedCoords.length === 1 ? 'coordinador' : 'coordinadores'}</span>
                    </div>
                  </div>
                  <div class="grouped-row-end">
                    <span class="pill pill-blue">${locs.length} barrios/veredas</span>
                    <button class="button button-secondary button-sm" type="button" data-add-loc-muni="${m.id}">${icon('plus')} Agregar barrio/vereda</button>
                  </div>
                </div>
                ${locs.length
                  ? `<div class="chip-grid">${locs.map((l) => `<span class="glass-chip">${escapeHtml(l.name)} <small>${escapeHtml(l.kind)}</small></span>`).join('')}</div>`
                  : `<p class="field-hint">Sin barrios ni veredas registrados aún en ${escapeHtml(m.name)}.</p>`}
              </article>`;
            }).join('')}
          </div>`}
    </section>

    <section class="glass-card anim-rise" style="--stagger:2" data-glass>
      <div class="glass-card-head">
        <div>
          <h2>Coordinadores y cobertura municipal</h2>
          <p>En campañas de Gobernación, Asamblea, Senado o Cámara puedes asignar uno o varios municipios a cada coordinador.</p>
        </div>
        <span class="pill pill-blue">${coordinators.length} ${coordinators.length === 1 ? 'coordinador' : 'coordinadores'}</span>
      </div>
      ${coordinators.length === 0
        ? `<div class="empty-state">
            <p>Aún no hay coordinadores creados en el equipo.</p>
            <div class="empty-state-actions">
              <button class="button button-primary button-sm" type="button" data-jump-tab="team" data-prefer-role="coordinator">${icon('plus')} Crear coordinador</button>
            </div>
          </div>`
        : municipalities.length === 0
          ? `<div class="empty-state">
              <p>Registra primero municipios arriba para asignarlos a tus coordinadores.</p>
              <div class="empty-state-actions">
                <button class="button button-primary button-sm" type="button" data-empty-add-muni>${icon('plus')} Agregar municipio</button>
              </div>
            </div>`
          : `<div class="campaign-list">${coordinators.map((c) => {
              const selectedSet = new Set(c.municipalityIds?.length ? c.municipalityIds : (c.municipalityId ? [c.municipalityId] : []));
              return `
                <article class="campaign-item">
                  <form class="coord-muni-form" data-coord-munis-form="${c.id}">
                    <div class="campaign-row-head">
                      <div class="grouped-row-main">
                        <span class="member-avatar">${escapeHtml(initials(c.displayName))}</span>
                        <div class="grouped-row-copy">
                          <strong>${escapeHtml(c.displayName)}</strong>
                          <span>@${escapeHtml(c.username)} · ${selectedSet.size ? `${selectedSet.size} municipio${selectedSet.size === 1 ? '' : 's'} asignado${selectedSet.size === 1 ? '' : 's'}` : 'Sin municipios asignados'}</span>
                        </div>
                      </div>
                      <button class="button button-primary button-sm" type="submit">Guardar municipios</button>
                    </div>
                    <div class="chip-grid">
                      ${municipalities.map((m) => `<label class="glass-chip glass-chip-check ${selectedSet.has(m.id) ? 'is-selected' : ''}"><input type="checkbox" name="municipalityIds" value="${m.id}" ${selectedSet.has(m.id) ? 'checked' : ''} />${escapeHtml(m.name)}</label>`).join('')}
                    </div>
                  </form>
                </article>`;
            }).join('')}</div>`}
    </section>
  </div>`;
}

function bindTerritoriesTabEvents() {
  const openAddMuni = () => {
    muniCustomMode = false;
    territoryLocalityMuniId = null;
    territoryCreateMode = 'municipality';
    renderManagementDashboard();
  };
  document.querySelector('#open-add-muni')?.addEventListener('click', openAddMuni);
  document.querySelectorAll('[data-empty-add-muni]').forEach((btn) => btn.addEventListener('click', openAddMuni));

  const openAddLocality = () => {
    territoryLocalityMuniId = null;
    territoryCreateMode = 'locality';
    renderManagementDashboard();
  };
  document.querySelector('#open-add-locality')?.addEventListener('click', openAddLocality);
  document.querySelector('[data-empty-add-locality]')?.addEventListener('click', openAddLocality);

  document.querySelectorAll('[data-add-loc-muni]').forEach((btn) => btn.addEventListener('click', () => {
    territoryLocalityMuniId = Number(btn.dataset.addLocMuni);
    territoryCreateMode = 'locality';
    renderManagementDashboard();
  }));

  document.querySelector('[data-cancel-territory-create]')?.addEventListener('click', () => {
    territoryCreateMode = null;
    territoryLocalityMuniId = null;
    muniCustomMode = false;
    closeFocusOverlay();
    renderManagementDashboard();
  });

  document.querySelector('#muni-select')?.addEventListener('change', (event) => {
    muniCustomMode = event.currentTarget.value === '__other__';
    if (muniCustomMode) renderManagementDashboard();
  });

  document.querySelector('#loc-kind')?.addEventListener('change', (event) => {
    newLocalityKind = event.currentTarget.value;
  });

  document.querySelector('#add-muni-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const raw = Object.fromEntries(new FormData(form));
    const name = raw.name?.trim() || (raw.selectedName && raw.selectedName !== '__other__' ? raw.selectedName.trim() : '');
    const errEl = document.querySelector('#muni-error');
    errEl.hidden = true;
    await withSubmitBusy(form, async () => {
      try {
        await api('/api/territories/municipalities', { method: 'POST', body: JSON.stringify({ name }) });
        muniCustomMode = false;
        territoryCreateMode = null;
        territoryLocalityMuniId = null;
        closeFocusOverlay();
        await refreshState();
        showToast('Municipio registrado');
      } catch (error) {
        errEl.hidden = false;
        errEl.textContent = error.message;
      }
    }, 'Guardando…');
  });

  document.querySelector('#add-locality-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = Object.fromEntries(new FormData(form));
    data.kind = newLocalityKind;
    const errEl = document.querySelector('#loc-error');
    errEl.hidden = true;
    await withSubmitBusy(form, async () => {
      try {
        await api('/api/territories/localities', { method: 'POST', body: JSON.stringify(data) });
        territoryCreateMode = null;
        territoryLocalityMuniId = null;
        closeFocusOverlay();
        await refreshState();
        showToast('Ubicación agregada');
      } catch (error) {
        errEl.hidden = false;
        errEl.textContent = error.message;
      }
    }, 'Guardando…');
  });

  document.querySelectorAll('[data-coord-munis-form]').forEach((form) => {
    form.querySelectorAll('input[type="checkbox"]').forEach((cb) => cb.addEventListener('change', () => {
      cb.closest('.glass-chip-check')?.classList.toggle('is-selected', cb.checked);
    }));
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const coordId = Number(form.dataset.coordMunisForm);
      const municipalityIds = [...form.querySelectorAll('input[name="municipalityIds"]:checked')].map((el) => Number(el.value));
      await withSubmitBusy(form, async () => {
        try {
          await api(`/api/coordinators/${coordId}/municipality`, { method: 'PUT', body: JSON.stringify({ municipalityIds }) });
          await refreshState();
          showToast('Municipios del coordinador guardados');
        } catch (error) {
          showToast(error.message);
        }
      }, 'Guardando…');
    });
  });
}

/* Panel de coordinador */
function renderCoordinatorDashboard() {
  if (activeNav === 'supporters') {
    const supSummary = state.supportersSummary || { total: 0, eligible: 0, verified: 0, pending: 0, invalid: 0, retired: 0 };
    renderWithSidebar(`
      ${pageIntro('Simpatizantes de mi zona', 'Consulta, registra, verifica, corrige, retira o reactiva simpatizantes de tus líderes supervisados.', `Coordinador · ${state.campaign?.name || 'Campaña'}`)}
      ${renderSupportersMetricsHtml(supSummary)}
      ${renderSupportersSection()}
    `);
    syncSupportersOverlay();
    bindSupportersEvents();
    animateCounters();
    return;
  }
  if (activeNav === 'goals') {
    renderCoordinatorGoalsDashboard();
    return;
  }
  if (activeNav === 'witnesses') {
    const assignments = state.witnessAssignments || [];
    renderWithSidebar(`
      ${pageIntro('Testigos de mi zona', 'Consulta los testigos asignados a mesas de tus municipios y confirma o corrige su asistencia.', `Coordinador · ${state.campaign?.name || 'Campaña'}`)}
      ${renderWitnessMetricsHtml([], assignments, { isCoordinator: true })}
      ${renderWitnessManagementSection({ witnesses: [], stations: state.pollingStations || [], assignments, canAssign: false })}
    `);
    bindWitnessManagementEvents([], state.pollingStations || []);
    return;
  }
  if (activeNav === 'sweep') {
    renderScopedSweepDashboard({
      title: 'Barrido electoral de zona',
      subtitle: 'Marca o desmarca qué simpatizantes verificados de tus líderes supervisados ya votaron.',
      eyebrow: `Coordinador · ${state.campaign?.name || 'Campaña'}`,
    });
    return;
  }
  if (activeNav === 'reports') {
    renderCoordinatorReportsDashboard();
    return;
  }

  const assignedMunis = state.assignedMunicipalities?.length
    ? state.assignedMunicipalities
    : (state.assignedMunicipality ? [state.assignedMunicipality] : []);
  const munisLabel = assignedMunis.map((m) => m.name).join(', ');
  const localities = state.localities || [];
  const leaders = state.leaders || [];

  renderWithSidebar(`
    ${pageIntro(
      assignedMunis.length > 1
        ? `Municipios: ${munisLabel}`
        : assignedMunis.length === 1
          ? `Municipio de ${assignedMunis[0].name}`
          : 'Tu zona de coordinación',
      assignedMunis.length
        ? 'Asigna barrios y veredas de tus municipios a los líderes bajo tu supervisión.'
        : 'Tu cuenta está lista. El jefe de campaña o el candidato te asignarán un municipio pronto.',
      `Coordinador · ${state.campaign?.name || 'Campaña'}`,
    )}
    <div class="metrics-strip">
      <div class="metric-pill anim-rise" style="--stagger:1" data-glass><span>${assignedMunis.length > 1 ? 'Municipios asignados' : 'Municipio asignado'}</span><strong style="font-size:20px">${escapeHtml(munisLabel || 'Pendiente')}</strong></div>
      <div class="metric-pill anim-rise" style="--stagger:2" data-glass><span>Barrios y veredas</span><strong data-count="${localities.length}">${localities.length}</strong></div>
      <div class="metric-pill anim-rise" style="--stagger:3" data-glass><span>Líderes a cargo</span><strong data-count="${leaders.length}">${leaders.length}</strong></div>
      <div class="metric-pill anim-rise" style="--stagger:4" data-glass><span>Con territorio</span><strong data-count="${leaders.filter((l) => l.localities.length > 0).length}">${leaders.filter((l) => l.localities.length > 0).length}</strong></div>
    </div>
    <section class="glass-card anim-rise" style="--stagger:3" data-glass>
      <details class="glass-accordion" open>
        ${accordionHead('Líderes y territorios asignados', `<span class="pill pill-blue">${leaders.length} líderes</span>`)}
        <div class="accordion-body">
          ${leaders.length === 0
            ? `<div class="empty-state">Todavía no tienes líderes asignados bajo tu supervisión.</div>`
            : `<div class="glass-list">${leaders.map((leader, idx) => {
                const selectedIds = new Set((leader.localities || []).map((l) => l.id));
                return `<form class="member-card anim-rise" style="--stagger:${Math.min(idx + 3, 10)}" data-coord-leader-form="${leader.id}" data-glass>
                  <details class="glass-accordion nested-accordion">
                    ${accordionHead(`${leader.displayName} (@${leader.username})`, `<span class="pill ${leader.localities.length ? 'pill-green' : ''}">${leader.localities.length} ${leader.localities.length === 1 ? 'territorio' : 'territorios'}</span>`)}
                    <div class="accordion-body">
                      ${!assignedMunis.length
                        ? `<p class="field-hint">Necesitas un municipio asignado para distribuir barrios y veredas.</p>`
                        : localities.length === 0
                          ? `<p class="field-hint">Aún no hay barrios ni veredas registrados en ${escapeHtml(munisLabel)}.</p>`
                          : `<div class="chip-grid">${localities.map((l) => `<label class="glass-chip glass-chip-check ${selectedIds.has(l.id) ? 'is-selected' : ''}"><input type="checkbox" name="localityIds" value="${l.id}" ${selectedIds.has(l.id) ? 'checked' : ''} />${escapeHtml(l.name)} <small>${escapeHtml(assignedMunis.length > 1 ? `${l.kind} · ${l.municipalityName}` : l.kind)}</small></label>`).join('')}</div>
                             <div class="inline-drawer-actions"><button class="button button-primary button-sm" type="submit">Guardar asignación</button></div>`}
                    </div>
                  </details>
                </form>`;
              }).join('')}</div>`}
        </div>
      </details>
    </section>
  `);

  document.querySelectorAll('[data-coord-leader-form]').forEach((form) => {
    form.querySelectorAll('input[type="checkbox"]').forEach((cb) => cb.addEventListener('change', () => {
      cb.closest('.glass-chip-check')?.classList.toggle('is-selected', cb.checked);
    }));
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const leaderId = Number(form.dataset.coordLeaderForm);
      const localityIds = [...form.querySelectorAll('input[name="localityIds"]:checked')].map((el) => Number(el.value));
      await withSubmitBusy(form, async () => {
        try {
          await api(`/api/leaders/${leaderId}/localities`, { method: 'PUT', body: JSON.stringify({ localityIds }) });
          await refreshState();
          showToast('Territorios guardados');
        } catch (error) { showToast(error.message); }
      }, 'Guardando…');
    });
  });
  animateCounters();
}

/* Paneles de líder y testigo */
function renderLeaderDashboard() {
  if (activeNav === 'supporters') {
    const supSummary = state.supportersSummary || { total: 0, eligible: 0, verified: 0, pending: 0, invalid: 0, retired: 0 };
    renderWithSidebar(`
      ${pageIntro('Mis simpatizantes', '', '')}
      ${renderSupportersMetricsHtml(supSummary)}
      ${renderSupportersSection()}
    `);
    syncSupportersOverlay();
    bindSupportersEvents();
    animateCounters();
    return;
  }
  if (activeNav === 'goals') {
    renderLeaderGoalsDashboard();
    return;
  }
  if (activeNav === 'sweep') {
    renderScopedSweepDashboard({
      title: 'Barrido electoral',
      subtitle: '',
      eyebrow: '',
    });
    return;
  }

  const sup = state.supervisor;
  const locs = state.assignedLocalities || [];
  renderWithSidebar(`
    ${pageIntro(`Hola, ${state.user.displayName}`, '', '')}
    <section class="glass-card anim-rise" style="max-width:740px;--stagger:1" data-glass>
      <details class="glass-accordion" open>
        ${accordionHead('Tu asignación vigente', `<span class="pill pill-blue">${locs.length} territorios</span>`)}
        <div class="accordion-body">
          <p class="field-hint" style="margin-bottom:12px">${sup ? `Supervisado por ${escapeHtml(sup.displayName)}${sup.municipalityName ? ` · ${escapeHtml(sup.municipalityName)}` : ''}` : 'Pendiente de asignación de coordinador.'}</p>
          ${locs.length
            ? `<div class="chip-grid">${locs.map((l) => `<span class="glass-chip">${escapeHtml(l.name)} <small>${escapeHtml(l.kind)} · ${escapeHtml(l.municipalityName)}</small></span>`).join('')}</div>`
            : `<div class="empty-state">Tu coordinador aún no te ha asignado barrios o veredas.</div>`}
        </div>
      </details>
      <div class="action-row">
        <button class="button button-primary button-sm" type="button" data-open-supporter-create>${icon('plus')} Registrar simpatizante</button>
      </div>
    </section>
  `);
  document.querySelector('[data-open-supporter-create]')?.addEventListener('click', () => {
    activeNav = 'supporters';
    openSupporterCreateOverlay();
    render();
  });
}

/* Módulo de simpatizantes */
function supporterStatusLabel(status) {
  if (status === 'verified') return { text: 'Verificado', tone: 'pill-green' };
  if (status === 'invalid') return { text: 'Inválido', tone: 'pill-red' };
  if (status === 'retired') return { text: 'Retirado', tone: '' };
  return { text: 'Pendiente', tone: 'pill-amber' };
}

function formatShortDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('es-CO', { day: '2-digit', month: 'short' });
}

function renderSupportersMetricsHtml(supSummary) {
  return `<div class="metrics-strip">
    <div class="metric-pill anim-rise" style="--stagger:1" data-glass><span>Elegibles</span><strong data-count="${supSummary.eligible}">${supSummary.eligible}</strong><small>Cuentan para metas</small></div>
    <div class="metric-pill anim-rise" style="--stagger:2" data-glass><span>Verificados</span><strong data-count="${supSummary.verified}">${supSummary.verified}</strong><small>Puesto y mesa completos</small></div>
    <div class="metric-pill anim-rise" style="--stagger:3" data-glass><span>Pendientes</span><strong data-count="${supSummary.pending}">${supSummary.pending}</strong><small>Faltan datos por completar</small></div>
    <div class="metric-pill anim-rise" style="--stagger:4" data-glass><span>Inválidos / Retirados</span><strong data-count="${supSummary.invalid + supSummary.retired}">${supSummary.invalid + supSummary.retired}</strong><small>${supSummary.invalid} inv. · ${supSummary.retired} ret.</small></div>
  </div>`;
}

function getAvailableLeadersForSupporterForm() {
  if (state.user.role === 'coordinator') return state.leaders || [];
  if (['candidate', 'chief'].includes(state.user.role)) return (state.team || []).filter((m) => m.role === 'leader');
  return [];
}

function openSupporterCreateOverlay() {
  const munis = state.territories?.municipalities || [];
  const defaultMuniId = state.campaign?.scope_type === 'municipality' && munis.length === 1 ? String(munis[0].id) : '';
  supporterOverlay = {
    mode: 'create',
    draft: {
      documentNumber: '',
      fullName: '',
      phone: '',
      municipalityId: defaultMuniId,
      localityId: '',
      pollingPlace: '',
      pollingTable: '',
      assignedLeaderId: '',
      acceptedSupport: false,
      apiLookupStatus: 'none',
      apiResultConfirmed: false,
    },
    lookup: null,
  };
}

function openSupporterEditOverlay(s) {
  supporterOverlay = {
    mode: 'edit',
    supporterId: Number(s.id),
    supporter: s,
    draft: {
      documentNumber: s.documentNumber || '',
      fullName: s.fullName || '',
      phone: s.phone || '',
      municipalityId: s.municipalityId ? String(s.municipalityId) : '',
      localityId: s.localityId ? String(s.localityId) : '',
      pollingPlace: s.pollingPlace || '',
      pollingTable: s.pollingTable || '',
      assignedLeaderId: s.assignedLeaderId ? String(s.assignedLeaderId) : '',
      acceptedSupport: true,
      apiLookupStatus: s.apiLookupStatus || 'none',
      apiResultConfirmed: Boolean(s.apiResultConfirmed),
    },
    lookup: null,
  };
}

function renderSupportersSection() {
  const list = state.supporters || [];
  const role = state.user.role;
  const searchTerm = supporterSearch.trim().toLocaleLowerCase('es-CO');

  const counts = {
    all: list.length,
    verified: list.filter((s) => s.status === 'verified').length,
    pending: list.filter((s) => s.status === 'pending').length,
    invalid: list.filter((s) => s.status === 'invalid').length,
    retired: list.filter((s) => s.status === 'retired').length,
  };

  const visible = list.filter((s) => {
    if (supporterFilter !== 'all' && s.status !== supporterFilter) return false;
    if (!searchTerm) return true;
    return [s.fullName, s.documentNumber, s.municipalityName, s.localityName, s.pollingPlace, s.assignedLeaderName]
      .filter(Boolean)
      .some((v) => String(v).toLocaleLowerCase('es-CO').includes(searchTerm));
  });
  const pagedSupporters = paginateItems(visible, listPages.supporters, DEFAULT_PAGE_SIZE);
  listPages.supporters = pagedSupporters.page;

  const filters = [
    { id: 'all', label: `Todos (${counts.all})` },
    { id: 'verified', label: `Verificados (${counts.verified})` },
    { id: 'pending', label: `Pendientes (${counts.pending})` },
    { id: 'invalid', label: `Inválidos (${counts.invalid})` },
    { id: 'retired', label: `Retirados (${counts.retired})` },
  ];

  return `
    <div class="dash-stack">
      <section class="glass-card anim-rise" style="--stagger:2" data-glass>
        <div class="glass-card-head">
          <div>
            <h2>Registro y gestión de simpatizantes</h2>
          </div>
          <div class="grouped-row-end">
            <span class="pill pill-blue">${list.length} ${list.length === 1 ? 'registro' : 'registros'}</span>
            <button class="button button-primary button-sm" type="button" id="open-create-supporter">${icon('plus')} Nuevo simpatizante</button>
          </div>
        </div>

        <div class="supporter-toolbar">
          <div class="supporter-search">
            <span class="supporter-search-ico">${icon('search')}</span>
            <input id="supporter-search-input" type="search" value="${escapeHtml(supporterSearch)}" placeholder="Buscar por nombre, documento o puesto…" aria-label="Buscar simpatizantes" />
          </div>
        </div>

        <div class="disclosure-toolbar">
          <div class="team-filter-bar" role="tablist" aria-label="Filtrar simpatizantes por estado">
            ${filters.map((f) => `<button type="button" class="team-filter-chip ${supporterFilter === f.id ? 'is-active' : ''}" data-supporter-filter="${f.id}">${escapeHtml(f.label)}</button>`).join('')}
          </div>
          ${visible.length > 0 ? renderBulkDisclosureButton('supporter:') : ''}
        </div>

        ${visible.length === 0
          ? `<div class="team-list-shell">
              <div class="team-list-empty">
                <strong>${list.length === 0 ? 'Aún no hay simpatizantes registrados' : 'No hay resultados con ese filtro'}</strong>
                ${list.length === 0 ? '' : '<p>Ajusta el texto de búsqueda o cambia el filtro de estado.</p>'}
                <div class="empty-state-actions">
                  ${list.length === 0
                    ? `<button class="button button-primary button-sm" type="button" data-empty-create-supporter>${icon('plus')} Nuevo simpatizante</button>`
                    : `<button class="button button-secondary button-sm" type="button" data-reset-supporter-filters>Limpiar filtros</button>`}
                </div>
              </div>
            </div>`
          : `<div class="campaign-list">
              ${pagedSupporters.items.map((s) => {
                const st = supporterStatusLabel(s.status);
                const locParts = [
                  s.municipalityName || 'Municipio pendiente',
                  s.localityName ? `${s.localityName} (${s.localityKind || 'ubicación'})` : 'Barrio/vereda pendiente',
                ];
                const pollText = s.pollingPlace
                  ? `Puesto: ${s.pollingPlace}${s.pollingTable ? ` · Mesa ${s.pollingTable}` : ' · Mesa pendiente'}`
                  : 'Puesto y mesa pendientes por completar';
                const canToggleInvalid = ['leader', 'coordinator'].includes(role) && s.status !== 'retired';
                const canReactivate = role === 'coordinator' && s.status === 'retired';

                return renderDisclosureCard({
                  key: `supporter:${s.id}`,
                  defaultOpen: false,
                  suspended: s.status === 'retired' || s.status === 'invalid',
                  avatarHtml: `<span class="member-avatar ${s.status === 'invalid' ? 'is-blocked' : ''}">${escapeHtml(initials(s.fullName))}</span>`,
                  titleHtml: `
                    <strong>${escapeHtml(s.fullName)}</strong>
                    <span class="pill ${st.tone}">${escapeHtml(st.text)}</span>
                    ${s.apiResultConfirmed ? '<span class="pill pill-blue">API confirmada</span>' : ''}
                  `,
                  subtitleHtml: `Doc: ${escapeHtml(s.documentNumber)} · ${escapeHtml(s.municipalityName || 'Municipio pendiente')}${s.pollingTable ? ` · Mesa ${escapeHtml(s.pollingTable)}` : ''}`,
                  bodyHtml: `
                    <div class="disclosure-details-grid">
                      <div class="disclosure-detail-box">
                        <span>Documento y contacto</span>
                        <div class="team-cred-line">
                          <span class="team-cred-chip">Doc: ${escapeHtml(s.documentNumber)}</span>
                          <span class="team-cred-status">${s.phone ? `Tel: ${escapeHtml(s.phone)}` : 'Sin teléfono'}</span>
                        </div>
                      </div>
                      <div class="disclosure-detail-box">
                        <span>Territorio y líder</span>
                        <strong>${escapeHtml(locParts.join(' · '))}${s.assignedLeaderName ? ` · Líder: ${escapeHtml(s.assignedLeaderName)}` : ''}</strong>
                      </div>
                      <div class="disclosure-detail-box">
                        <span>Puesto y mesa</span>
                        <strong>${escapeHtml(pollText)}</strong>
                      </div>
                      <div class="disclosure-detail-box">
                        <span>Aceptación registrada</span>
                        <strong>${escapeHtml(s.acceptedByName)}${formatShortDate(s.acceptedAt) ? ` · ${formatShortDate(s.acceptedAt)}` : ''}</strong>
                      </div>
                    </div>
                    <div class="disclosure-actions-bar">
                      <div class="campaign-row-actions">
                        <button class="button button-secondary button-sm" type="button" data-edit-supporter="${s.id}">${icon('edit')} Editar</button>
                        <button class="button button-secondary button-sm" type="button" data-lookup-supporter="${s.id}">${icon('search')} Consultar API</button>
                        ${canToggleInvalid
                          ? (s.status === 'invalid'
                            ? `<button class="button button-secondary button-sm" type="button" data-supporter-status="${s.id}:verified">${icon('check')} Verificar</button>`
                            : `<button class="button button-amber button-sm" type="button" data-supporter-status="${s.id}:invalid">Inválido</button>`)
                          : ''}
                        ${canReactivate
                          ? `<button class="button button-primary button-sm" type="button" data-supporter-status="${s.id}:verified">${icon('play')} Reactivar</button>`
                          : ''}
                        ${s.status !== 'retired'
                          ? `<button class="button button-danger button-sm" type="button" data-supporter-status="${s.id}:retired">${icon('trash')} Retirar</button>`
                          : ''}
                      </div>
                    </div>
                  `,
                });
              }).join('')}
            </div>
            ${renderPaginationBar('supporters', pagedSupporters)}`}
      </section>
    </div>
  `;
}

function renderSupporterOverlayForm() {
  if (!supporterOverlay) return '';
  const { mode, draft, lookup, supporter } = supporterOverlay;
  const munis = state.territories?.municipalities || [];
  const allLocalities = state.territories?.localities || [];
  const selectedMuniId = draft.municipalityId ? Number(draft.municipalityId) : null;
  const filteredLocalities = selectedMuniId
    ? allLocalities.filter((l) => Number(l.municipalityId) === selectedMuniId)
    : [];
  const allStations = state.pollingStations || [];
  const muniStations = selectedMuniId
    ? allStations.filter((st) => Number(st.municipalityId) === selectedMuniId)
    : allStations;
  const matchedStation = muniStations.find((st) => st.name.trim().toLocaleLowerCase('es-CO') === String(draft.pollingPlace || '').trim().toLocaleLowerCase('es-CO'));
  const tableSuggestions = matchedStation
    ? Array.from({ length: Math.min(50, matchedStation.tablesCount) }, (_, idx) => String(idx + 1))
    : [];
  const availableLeaders = getAvailableLeadersForSupporterForm();
  const canAssignLeader = state.user.role !== 'leader' && availableLeaders.length > 0;

  let lookupBannerHtml = '';
  if (lookup?.loading) {
    lookupBannerHtml = `<div class="api-lookup-banner"><div class="api-lookup-head"><strong>Consultando API electoral…</strong><span class="pill pill-blue">En curso</span></div><p>Buscando puesto y mesa para el documento ${escapeHtml(draft.documentNumber)}.</p></div>`;
  } else if (lookup) {
    const res = lookup.candidateResult;
    const isWarn = ['ambiguous', 'not_found', 'error', 'not_configured'].includes(lookup.status);
    lookupBannerHtml = `
      <div class="api-lookup-banner ${isWarn ? 'is-warn' : ''}">
        <div class="api-lookup-head">
          <strong>${res ? 'Resultado de la API electoral' : 'Consulta sin resultado automático'}</strong>
          <span class="pill ${res ? 'pill-green' : 'pill-amber'}">${escapeHtml(lookup.status === 'found' ? 'Resultado único' : lookup.status === 'ambiguous' ? 'Ambiguo' : lookup.status === 'partial' ? 'Parcial' : 'Manual')}</span>
        </div>
        <p>${escapeHtml(lookup.message || '')}</p>
        ${res ? `
          <div class="api-lookup-preview">
            ${res.fullName ? `<span class="glass-chip">Nombre: <strong>${escapeHtml(res.fullName)}</strong></span>` : ''}
            ${res.firstName ? `<span class="glass-chip">Nombres: <strong>${escapeHtml(res.firstName)}</strong></span>` : ''}
            ${res.lastName ? `<span class="glass-chip">Apellidos: <strong>${escapeHtml(res.lastName)}</strong></span>` : ''}
            ${res.age ? `<span class="glass-chip">Edad: <strong>${escapeHtml(res.age)}</strong></span>` : ''}
            ${res.department ? `<span class="glass-chip">Departamento: <strong>${escapeHtml(res.department)}</strong></span>` : ''}
            ${res.municipalityName ? `<span class="glass-chip">Municipio: <strong>${escapeHtml(res.municipalityName)}</strong></span>` : ''}
            ${res.pollingPlace ? `<span class="glass-chip">Puesto: <strong>${escapeHtml(res.pollingPlace)}</strong></span>` : ''}
            ${res.pollingTable ? `<span class="glass-chip">Mesa: <strong>${escapeHtml(res.pollingTable)}</strong></span>` : ''}
          </div>
          <div class="action-row" style="margin-top:4px">
            <button class="button button-primary button-sm" type="button" id="confirm-api-lookup">${icon('check')} Confirmar y aplicar resultado</button>
          </div>
        ` : ''}
      </div>
    `;
  }

  return `
    <form id="supporter-overlay-form">
      <div class="form-grid">
        <div class="field span-2">
          <label for="sup-doc">Número de documento (obligatorio)</label>
          <div class="doc-lookup-row">
            <input id="sup-doc" name="documentNumber" required maxlength="30" inputmode="numeric" value="${escapeHtml(draft.documentNumber)}" placeholder="Ej. 1020304050" />
            <button class="button button-secondary" type="button" id="sup-lookup-btn">${icon('search')} Consultar API</button>
          </div>
          ${lookupBannerHtml}
        </div>
        <div class="field">
          <label for="sup-name">Nombre completo (obligatorio)</label>
          <input id="sup-name" name="fullName" required maxlength="100" value="${escapeHtml(draft.fullName)}" placeholder="Nombre y apellido" />
        </div>
        <div class="field">
          <label for="sup-phone">Teléfono (opcional)</label>
          <input id="sup-phone" name="phone" type="tel" maxlength="25" inputmode="tel" value="${escapeHtml(draft.phone)}" placeholder="Ej. 3001234567" />
        </div>
        <div class="field">
          <label for="sup-muni">Municipio (opcional)</label>
          <select id="sup-muni" name="municipalityId">
            <option value="">Sin definir por ahora</option>
            ${munis.map((m) => `<option value="${m.id}" ${String(m.id) === String(draft.municipalityId) ? 'selected' : ''}>${escapeHtml(m.name)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label for="sup-loc">Barrio o vereda (opcional)</label>
          <select id="sup-loc" name="localityId" ${!selectedMuniId || filteredLocalities.length === 0 ? 'disabled' : ''}>
            <option value="">${!selectedMuniId ? 'Selecciona primero un municipio' : filteredLocalities.length === 0 ? 'Sin ubicaciones en este municipio' : 'Sin definir por ahora'}</option>
            ${filteredLocalities.map((l) => `<option value="${l.id}" ${String(l.id) === String(draft.localityId) ? 'selected' : ''}>${escapeHtml(l.name)} (${escapeHtml(l.kind)})</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label for="sup-place">Puesto de votación (opcional)</label>
          <input id="sup-place" name="pollingPlace" list="sup-stations-list" maxlength="120" value="${escapeHtml(draft.pollingPlace)}" placeholder="${muniStations.length ? 'Elige un puesto configurado…' : 'Ej. Institución Educativa Central'}" />
          <datalist id="sup-stations-list">${muniStations.map((st) => `<option value="${escapeHtml(st.name)}">`).join('')}</datalist>
        </div>
        <div class="field">
          <label for="sup-table">Mesa de votación (opcional)</label>
          <input id="sup-table" name="pollingTable" list="sup-tables-list" maxlength="30" value="${escapeHtml(draft.pollingTable)}" placeholder="${matchedStation ? `1 a ${matchedStation.tablesCount}` : 'Ej. 14'}" />
          <datalist id="sup-tables-list">${tableSuggestions.map((t) => `<option value="${t}">`).join('')}</datalist>
        </div>
        ${canAssignLeader ? `
          <div class="field span-2">
            <label for="sup-leader">Líder asignado (opcional)</label>
            <select id="sup-leader" name="assignedLeaderId">
              <option value="">Sin líder asignado</option>
              ${availableLeaders.map((l) => `<option value="${l.id}" ${String(l.id) === String(draft.assignedLeaderId) ? 'selected' : ''}>${escapeHtml(l.displayName)} (@${escapeHtml(l.username)})</option>`).join('')}
            </select>
          </div>
        ` : ''}
      </div>

      ${mode === 'create'
        ? `<label class="check-row"><input id="sup-accept" type="checkbox" name="acceptedSupport" ${draft.acceptedSupport ? 'checked' : ''} required /><span>Confirmo que esta persona aceptó apoyar la campaña libremente y autorizó el tratamiento de sus datos personales conforme a la <a href="./privacidad.html" target="_blank" rel="noopener noreferrer">Política de privacidad</a> (obligatorio).</span></label>`
        : `<div class="notice" style="margin-top:16px;margin-bottom:0">${icon('shield')}<span>Aceptación de apoyo confirmada por <strong>${escapeHtml(supporter?.acceptedByName || state.user.displayName)}</strong>${formatShortDate(supporter?.acceptedAt) ? ` el ${formatShortDate(supporter.acceptedAt)}` : ''}.</span></div>`}

      <p class="form-error" id="supporter-form-error" role="alert" hidden></p>
      <div class="form-footer">
        <span class="field-hint">${mode === 'create' ? 'Si faltan datos de puesto o mesa, se guardará como Pendiente para completarlo luego.' : 'Al completar municipio, puesto y mesa pasará automáticamente a Verificado.'}</span>
        <div class="form-footer-actions">
          <button class="button button-secondary" type="button" data-cancel-supporter-overlay>Cancelar</button>
          <button class="button button-primary" type="submit">${mode === 'create' ? 'Guardar simpatizante' : 'Guardar cambios'}</button>
        </div>
      </div>
    </form>
  `;
}

function syncSupportersOverlay() {
  if (!supporterOverlay) {
    closeFocusOverlay();
    return;
  }
  const isEdit = supporterOverlay.mode === 'edit';
  openFocusOverlay({
    id: isEdit ? `supporter-edit-${supporterOverlay.supporterId}` : 'supporter-create',
    title: isEdit ? 'Editar y validar simpatizante' : 'Nuevo simpatizante',
    subtitle: isEdit
      ? 'Actualiza los datos, vuelve a consultar la API electoral o completa el puesto y mesa manualmente.'
      : 'Solo documento, nombre y confirmación de apoyo son obligatorios; los demás datos pueden completarse después.',
    badge: isEdit ? 'Edición' : 'Nuevo',
    maxWidth: 840,
    onClose: () => {
      supporterOverlay = null;
      closeFocusOverlay();
      render();
    },
    bodyHtml: renderSupporterOverlayForm(),
  });
  bindSupporterOverlayEvents();
}

function syncSupporterDraftFromDom() {
  const form = document.querySelector('#supporter-overlay-form');
  if (!form || !supporterOverlay) return;
  const fd = new FormData(form);
  supporterOverlay.draft = {
    ...supporterOverlay.draft,
    documentNumber: String(fd.get('documentNumber') ?? supporterOverlay.draft.documentNumber ?? ''),
    fullName: String(fd.get('fullName') ?? supporterOverlay.draft.fullName ?? ''),
    phone: String(fd.get('phone') ?? supporterOverlay.draft.phone ?? ''),
    municipalityId: String(fd.get('municipalityId') ?? supporterOverlay.draft.municipalityId ?? ''),
    localityId: String(fd.get('localityId') ?? supporterOverlay.draft.localityId ?? ''),
    pollingPlace: String(fd.get('pollingPlace') ?? supporterOverlay.draft.pollingPlace ?? ''),
    pollingTable: String(fd.get('pollingTable') ?? supporterOverlay.draft.pollingTable ?? ''),
    assignedLeaderId: String(fd.get('assignedLeaderId') ?? supporterOverlay.draft.assignedLeaderId ?? ''),
    acceptedSupport: supporterOverlay.mode === 'edit' ? true : Boolean(form.querySelector('#sup-accept')?.checked),
  };
}

async function runSupporterLookup() {
  syncSupporterDraftFromDom();
  const doc = supporterOverlay?.draft?.documentNumber?.trim();
  if (!doc) {
    showToast('Escribe primero el número de documento');
    document.querySelector('#sup-doc')?.focus();
    return;
  }
  supporterOverlay.lookup = { loading: true };
  syncSupportersOverlay();
  try {
    const res = await api('/api/supporters/lookup', {
      method: 'POST',
      body: JSON.stringify({ documentNumber: doc }),
    });
    supporterOverlay.lookup = res;
    supporterOverlay.draft.apiLookupStatus = res.status || 'none';
    const foundName = res?.candidateResult?.fullName;
    if (foundName && (res.status === 'found' || res.status === 'partial') && !supporterOverlay.draft.fullName.trim()) {
      supporterOverlay.draft.fullName = formatPersonName(foundName);
    }
    syncSupportersOverlay();
  } catch (error) {
    supporterOverlay.lookup = { status: 'error', candidateResult: null, message: error.message };
    syncSupportersOverlay();
  }
}

function bindSupporterOverlayEvents() {
  document.querySelector('#sup-lookup-btn')?.addEventListener('click', runSupporterLookup);

  document.querySelector('#confirm-api-lookup')?.addEventListener('click', () => {
    syncSupporterDraftFromDom();
    const res = supporterOverlay?.lookup?.candidateResult;
    if (!res) return;
    if (res.fullName && !supporterOverlay.draft.fullName.trim()) supporterOverlay.draft.fullName = formatPersonName(res.fullName);
    if (res.pollingPlace) supporterOverlay.draft.pollingPlace = res.pollingPlace;
    if (res.pollingTable) supporterOverlay.draft.pollingTable = res.pollingTable;
    if (res.municipalityName) {
      const munis = state.territories?.municipalities || [];
      const match = munis.find((m) => m.name.trim().toLocaleLowerCase('es-CO') === res.municipalityName.trim().toLocaleLowerCase('es-CO'));
      if (match) supporterOverlay.draft.municipalityId = String(match.id);
    }
    supporterOverlay.draft.apiResultConfirmed = true;
    showToast('Datos electorales aplicados al formulario');
    syncSupportersOverlay();
  });

  document.querySelector('#sup-muni')?.addEventListener('change', () => {
    syncSupporterDraftFromDom();
    supporterOverlay.draft.localityId = '';
    syncSupportersOverlay();
  });

  document.querySelector('[data-cancel-supporter-overlay]')?.addEventListener('click', () => {
    supporterOverlay = null;
    closeFocusOverlay();
    render();
  });

  document.querySelector('#supporter-overlay-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    syncSupporterDraftFromDom();
    const form = event.currentTarget;
    const errEl = document.querySelector('#supporter-form-error');
    errEl.hidden = true;
    const d = supporterOverlay.draft;
    if (hasUnsafeInputChars(String(d.fullName || '')) || hasUnsafeInputChars(String(d.documentNumber || '')) || hasUnsafeInputChars(String(d.phone || ''))) {
      errEl.textContent = 'Los campos contienen caracteres de control no permitidos.';
      errEl.hidden = false;
      return;
    }
    const submitBtn = form.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    try {
      const payload = {
        documentNumber: d.documentNumber,
        fullName: d.fullName,
        phone: d.phone || null,
        municipalityId: d.municipalityId ? Number(d.municipalityId) : null,
        localityId: d.localityId ? Number(d.localityId) : null,
        pollingPlace: d.pollingPlace || null,
        pollingTable: d.pollingTable || null,
        assignedLeaderId: d.assignedLeaderId ? Number(d.assignedLeaderId) : null,
        apiLookupStatus: d.apiLookupStatus || 'none',
        apiResultConfirmed: Boolean(d.apiResultConfirmed),
        acceptedSupport: Boolean(d.acceptedSupport),
      };
      if (supporterOverlay.mode === 'create') {
        const res = await api('/api/supporters', { method: 'POST', body: JSON.stringify(payload) });
        if (res?.supporter) state.supporters = [res.supporter, ...(state.supporters || [])];
        showToast('Simpatizante registrado');
      } else {
        const res = await api(`/api/supporters/${supporterOverlay.supporterId}`, { method: 'PATCH', body: JSON.stringify(payload) });
        if (res?.supporter) {
          state.supporters = (state.supporters || []).map((s) => (Number(s.id) === Number(res.supporter.id) ? res.supporter : s));
        }
        showToast('Simpatizante actualizado');
      }
      state.supportersSummary = recomputeSupportersSummary(state.supporters || []);
      supporterOverlay = null;
      closeFocusOverlay();
      renderFast();
    } catch (error) {
      submitBtn.disabled = false;
      errEl.hidden = false;
      errEl.textContent = error.message;
    }
  });
}

function bindSupportersEvents() {
  bindSearchInput('#supporter-search-input', (value) => { supporterSearch = value; listPages.supporters = 1; });

  document.querySelectorAll('[data-supporter-filter]').forEach((btn) => btn.addEventListener('click', () => {
    const nextFilter = btn.dataset.supporterFilter;
    if (nextFilter === supporterFilter) return;
    transitionView(() => {
      supporterFilter = nextFilter;
      listPages.supporters = 1;
      render();
    }, { crossfade: true });
  }));

  const openCreateSup = () => {
    openSupporterCreateOverlay();
    render();
  };
  document.querySelector('#open-create-supporter')?.addEventListener('click', openCreateSup);
  document.querySelectorAll('[data-empty-create-supporter]').forEach((btn) => btn.addEventListener('click', openCreateSup));
  document.querySelectorAll('[data-reset-supporter-filters]').forEach((btn) => btn.addEventListener('click', () => {
    supporterFilter = 'all';
    supporterSearch = '';
    listPages.supporters = 1;
    render();
  }));

  document.querySelectorAll('[data-edit-supporter]').forEach((btn) => btn.addEventListener('click', () => {
    const id = Number(btn.dataset.editSupporter);
    const s = (state.supporters || []).find((x) => Number(x.id) === id);
    if (!s) return;
    const srcSel = describeCardTitleSelector(btn);
    transitionView(() => {
      openSupporterEditOverlay(s);
      render();
    }, {
      sharedEl: findCardTitleElement(btn),
      targetSelector: '#form-overlay-title',
      crossfade: false,
      returnOrigin: srcSel ? { type: 'overlay', sourceSelector: srcSel } : null,
    });
  }));

  document.querySelectorAll('[data-lookup-supporter]').forEach((btn) => btn.addEventListener('click', async () => {
    const id = Number(btn.dataset.lookupSupporter);
    const s = (state.supporters || []).find((x) => Number(x.id) === id);
    if (!s) return;
    openSupporterEditOverlay(s);
    syncSupportersOverlay();
    await runSupporterLookup();
  }));

  document.querySelectorAll('[data-supporter-status]').forEach((btn) => btn.addEventListener('click', async () => {
    const [idStr, status] = btn.dataset.supporterStatus.split(':');
    const sid = Number(idStr);
    const list = state.supporters || [];
    const target = list.find((x) => Number(x.id) === sid);
    if (!target) return;
    const prevSnapshot = { ...target };
    const optimisticStatus = status === 'verified'
      ? (target.municipalityId && target.pollingPlace && target.pollingTable ? 'verified' : 'pending')
      : status;
    target.status = optimisticStatus;
    state.supportersSummary = recomputeSupportersSummary(list);
    renderFast();
    try {
      const res = await api(`/api/supporters/${sid}/status`, { method: 'POST', body: JSON.stringify({ status }) });
      if (res?.supporter) {
        Object.assign(target, res.supporter);
        state.supportersSummary = recomputeSupportersSummary(state.supporters || []);
        renderFast();
      }
      const labels = { verified: 'Simpatizante verificado', invalid: 'Marcado como inválido', retired: 'Simpatizante retirado' };
      showToast(labels[status] || 'Estado actualizado');
    } catch (error) {
      Object.assign(target, prevSnapshot);
      state.supportersSummary = recomputeSupportersSummary(list);
      renderFast();
      showToast(error.message);
    }
  }));
}

/* Módulo de metas */
function computeGoalStats(supportersList, rawTarget) {
  const target = Math.max(0, Number(rawTarget || 0));
  let verified = 0;
  let pending = 0;
  let invalid = 0;
  let retired = 0;
  for (const s of supportersList) {
    if (s.status === 'verified') verified += 1;
    else if (s.status === 'pending') pending += 1;
    else if (s.status === 'invalid') invalid += 1;
    else if (s.status === 'retired') retired += 1;
  }
  const eligible = verified + pending;
  const excluded = invalid + retired;
  const pct = target > 0 ? Math.min(999, Math.round((eligible / target) * 100)) : 0;
  const barPct = target > 0 ? Math.min(100, Math.round((eligible / target) * 100)) : 0;
  const remaining = Math.max(0, target - eligible);
  const surplus = target > 0 && eligible > target ? eligible - target : 0;
  const complete = target > 0 && eligible >= target;
  const statusTone = target <= 0 ? 'pill-amber' : complete ? 'pill-green' : 'pill-blue';
  const statusLabel = target <= 0 ? 'Sin meta' : complete ? 'Meta cumplida' : 'En curso';
  return {
    verified,
    pending,
    invalid,
    retired,
    eligible,
    excluded,
    target,
    pct,
    barPct,
    remaining,
    surplus,
    complete,
    statusTone,
    statusLabel,
  };
}

function getMemberSupporters(member, allSupporters, allLeaders) {
  const uid = Number(member.id);
  if (member.role === 'leader') {
    return allSupporters.filter((s) => Number(s.assignedLeaderId) === uid);
  }
  if (member.role === 'coordinator') {
    const childIds = new Set(
      allLeaders.filter((l) => Number(l.coordinatorId) === uid).map((l) => Number(l.id)),
    );
    return allSupporters.filter(
      (s) => Number(s.registeredByUserId) === uid || childIds.has(Number(s.assignedLeaderId)),
    );
  }
  return [];
}

function renderGoalsMetricsHtml({ supSummary, coordinators, leaders }) {
  const coordsTarget = coordinators.reduce((sum, c) => sum + Number(c.goalTarget || 0), 0);
  const leadersTarget = leaders.reduce((sum, l) => sum + Number(l.goalTarget || 0), 0);
  const refTarget = leadersTarget > 0 ? leadersTarget : coordsTarget;
  const pct = refTarget > 0 ? Math.round((supSummary.eligible / refTarget) * 100) : 0;
  const excluded = (supSummary.invalid || 0) + (supSummary.retired || 0);

  return `<div class="metrics-strip">
    <div class="metric-pill anim-rise" style="--stagger:1" data-glass><span>Elegibles reales</span><strong data-count="${supSummary.eligible}">${supSummary.eligible}</strong><small>Excluye ${excluded} inv./ret.</small></div>
    <div class="metric-pill anim-rise" style="--stagger:2" data-glass><span>Meta coordinadores</span><strong data-count="${coordsTarget}">${coordsTarget}</strong><small>${coordinators.length} ${coordinators.length === 1 ? 'coordinador' : 'coordinadores'}</small></div>
    <div class="metric-pill anim-rise" style="--stagger:3" data-glass><span>Meta líderes</span><strong data-count="${leadersTarget}">${leadersTarget}</strong><small>${leaders.length} ${leaders.length === 1 ? 'líder' : 'líderes'}</small></div>
    <div class="metric-pill anim-rise" style="--stagger:4" data-glass><span>Avance global</span><strong>${pct}%</strong><small>${refTarget > 0 ? `${supSummary.eligible} de ${refTarget}` : 'Define metas abajo'}</small></div>
  </div>`;
}

function renderGoalMemberCard(member, allSupporters, allLeaders, { canEdit = true } = {}) {
  const memberSupporters = getMemberSupporters(member, allSupporters, allLeaders);
  const st = computeGoalStats(memberSupporters, member.goalTarget);
  const childLeaders = member.role === 'coordinator'
    ? allLeaders.filter((l) => Number(l.coordinatorId) === Number(member.id))
    : [];

  const territoryLine = member.role === 'coordinator'
    ? (member.municipalityName || 'Sin municipio asignado')
    : `${member.coordinatorName ? `Coord: ${member.coordinatorName}` : 'Sin coordinador'}${member.localities?.length ? ` · ${member.localities.map((l) => l.name).join(', ')}` : ''}`;

  const balanceText = st.target <= 0
    ? 'Aún sin meta asignada'
    : st.complete
      ? (st.surplus > 0 ? `+${st.surplus} sobre la meta` : 'Meta alcanzada al 100%')
      : `Faltan ${st.remaining} elegibles`;

  const childBreakdownHtml = childLeaders.length > 0
    ? `<div class="disclosure-detail-box disclosure-detail-wide">
        <span>Avance de líderes a cargo (${childLeaders.length})</span>
        <strong>${childLeaders.map((l) => {
          const ls = computeGoalStats(getMemberSupporters(l, allSupporters, allLeaders), l.goalTarget);
          return `${escapeHtml(l.displayName)}: ${ls.eligible}/${ls.target}`;
        }).join(' · ')}</strong>
      </div>`
    : '';

  return renderDisclosureCard({
    key: `goal:${member.id}`,
    defaultOpen: false,
    suspended: Boolean(member.blocked),
    avatarHtml: `<span class="member-avatar ${member.blocked ? 'is-blocked' : ''}">${escapeHtml(initials(member.displayName))}</span>`,
    titleHtml: `
      <strong>${escapeHtml(member.displayName)}</strong>
      <span class="pill pill-blue">${escapeHtml(roleLabel(member.role))}</span>
      <span class="pill ${st.statusTone}">${escapeHtml(st.statusLabel)}</span>
    `,
    subtitleHtml: `
      <span class="goal-mini-row">
        <span class="goal-mini-track" aria-hidden="true"><span class="goal-mini-fill ${st.complete ? 'is-complete' : ''}" style="width:${st.barPct}%"></span></span>
        <span class="goal-mini-text">${st.eligible} / ${st.target} elegibles (${st.pct}%)</span>
      </span>
    `,
    bodyHtml: `
      <div class="goal-progress-wrap">
        <div class="goal-progress-head">
          <div class="goal-progress-numbers">
            <strong>${st.eligible}</strong>
            <span>de ${st.target} simpatizantes elegibles</span>
          </div>
          <span class="goal-progress-pct ${st.complete ? 'is-complete' : ''}">${st.pct}%</span>
        </div>
        <div class="goal-progress-track" aria-hidden="true">
          <div class="goal-progress-fill ${st.complete ? 'is-complete' : ''}" style="width:${st.barPct}%"></div>
        </div>
      </div>
      <div class="disclosure-details-grid">
        <div class="disclosure-detail-box">
          <span>Elegibles que cuentan</span>
          <strong>${st.eligible} (${st.verified} verificados · ${st.pending} pendientes)</strong>
        </div>
        <div class="disclosure-detail-box">
          <span>Excluidos de meta</span>
          <strong>${st.excluded} (${st.invalid} inválidos · ${st.retired} retirados)</strong>
        </div>
        <div class="disclosure-detail-box">
          <span>Territorio y alcance</span>
          <strong>${escapeHtml(territoryLine)}</strong>
        </div>
        <div class="disclosure-detail-box">
          <span>Estado frente a la meta</span>
          <strong>${escapeHtml(balanceText)}</strong>
        </div>
        ${childBreakdownHtml}
      </div>
      ${canEdit ? `
        <div class="disclosure-actions-bar">
          <div class="campaign-row-actions">
            <button class="button button-primary button-sm" type="button" data-edit-goal="${member.id}" data-goal-eligible="${st.eligible}">${icon('target')} ${st.target > 0 ? 'Editar meta' : 'Definir meta'}</button>
          </div>
        </div>
      ` : ''}
    `,
  });
}

function renderManagementGoalsSection({ coordinators, leaders }) {
  const allSupporters = state.supporters || [];
  const allMembers = [...coordinators, ...leaders];
  const searchTerm = goalSearch.trim().toLocaleLowerCase('es-CO');

  const counts = {
    all: allMembers.length,
    coordinator: coordinators.length,
    leader: leaders.length,
    unset: allMembers.filter((m) => Number(m.goalTarget || 0) <= 0).length,
  };

  const visible = allMembers.filter((m) => {
    if (goalRoleFilter === 'coordinator' && m.role !== 'coordinator') return false;
    if (goalRoleFilter === 'leader' && m.role !== 'leader') return false;
    if (goalRoleFilter === 'unset' && Number(m.goalTarget || 0) > 0) return false;
    if (!searchTerm) return true;
    return [m.displayName, m.username, m.municipalityName, m.coordinatorName]
      .filter(Boolean)
      .some((v) => String(v).toLocaleLowerCase('es-CO').includes(searchTerm));
  });

  const filters = [
    { id: 'all', label: `Todos (${counts.all})` },
    { id: 'coordinator', label: `Coordinadores (${counts.coordinator})` },
    { id: 'leader', label: `Líderes (${counts.leader})` },
    { id: 'unset', label: `Sin meta (${counts.unset})` },
  ];

  return `
    <div class="dash-stack">
      <section class="glass-card anim-rise" style="--stagger:2" data-glass>
        <div class="glass-card-head">
          <div>
            <h2>Metas por coordinador y líder</h2>
          </div>
          <span class="pill pill-blue">${allMembers.length} ${allMembers.length === 1 ? 'responsable' : 'responsables'}</span>
        </div>

        <div class="supporter-toolbar">
          <div class="supporter-search">
            <span class="supporter-search-ico">${icon('search')}</span>
            <input id="goal-search-input" type="search" value="${escapeHtml(goalSearch)}" placeholder="Buscar coordinador o líder…" aria-label="Buscar metas del equipo" />
          </div>
        </div>

        ${allMembers.length > 0 ? `
          <div class="disclosure-toolbar">
            <div class="team-filter-bar" role="tablist" aria-label="Filtrar metas por rol">
              ${filters.map((f) => `<button type="button" class="team-filter-chip ${goalRoleFilter === f.id ? 'is-active' : ''}" data-goal-filter="${f.id}">${escapeHtml(f.label)}</button>`).join('')}
            </div>
            ${visible.length > 0 ? renderBulkDisclosureButton('goal:') : ''}
          </div>
        ` : ''}

        ${visible.length === 0
          ? `<div class="team-list-shell">
              <div class="team-list-empty">
                <strong>${allMembers.length === 0 ? 'Todavía no hay coordinadores ni líderes' : 'Sin resultados con ese filtro'}</strong>
                <p>${allMembers.length === 0 ? 'Crea coordinadores y líderes en Equipo para asignarles su meta de simpatizantes.' : 'Cambia la búsqueda o selecciona otro filtro de rol.'}</p>
                <div class="empty-state-actions">
                  ${allMembers.length === 0
                    ? `<button class="button button-primary button-sm" type="button" data-jump-tab="team" data-prefer-role="coordinator">${icon('plus')} Crear coordinador</button><button class="button button-secondary button-sm" type="button" data-jump-tab="team" data-prefer-role="leader">${icon('plus')} Crear líder</button>`
                    : `<button class="button button-secondary button-sm" type="button" data-reset-goal-filters>Limpiar filtros</button>`}
                </div>
              </div>
            </div>`
          : `<div class="campaign-list">
              ${visible.map((m) => renderGoalMemberCard(m, allSupporters, leaders, { canEdit: true })).join('')}
            </div>`}
      </section>
    </div>
  `;
}

function renderCoordinatorGoalsDashboard() {
  const allSupporters = state.supporters || [];
  const leaders = state.leaders || [];
  const zoneStats = computeGoalStats(allSupporters, state.user.goalTarget);
  const leadersTarget = leaders.reduce((sum, l) => sum + Number(l.goalTarget || 0), 0);

  renderWithSidebar(`
    ${pageIntro('Metas de mi zona', 'Consulta el cumplimiento de tu zona y ajusta las metas de los líderes bajo tu supervisión.', `Coordinador · ${state.campaign?.name || 'Campaña'}`)}
    <div class="metrics-strip">
      <div class="metric-pill anim-rise" style="--stagger:1" data-glass><span>Elegibles de zona</span><strong data-count="${zoneStats.eligible}">${zoneStats.eligible}</strong><small>Excluye ${zoneStats.excluded} inv./ret.</small></div>
      <div class="metric-pill anim-rise" style="--stagger:2" data-glass><span>Mi meta asignada</span><strong data-count="${zoneStats.target}">${zoneStats.target}</strong><small>${zoneStats.target > 0 ? `${zoneStats.pct}% completado` : 'Pendiente por definir'}</small></div>
      <div class="metric-pill anim-rise" style="--stagger:3" data-glass><span>Meta de mis líderes</span><strong data-count="${leadersTarget}">${leadersTarget}</strong><small>${leaders.length} ${leaders.length === 1 ? 'líder a cargo' : 'líderes a cargo'}</small></div>
      <div class="metric-pill anim-rise" style="--stagger:4" data-glass><span>Verificados / Pend.</span><strong>${zoneStats.verified} / ${zoneStats.pending}</strong><small>Registros que suman</small></div>
    </div>

    <div class="dash-stack">
      <section class="glass-card goal-hero-card anim-rise" style="--stagger:2" data-glass>
        <div class="glass-card-head" style="margin-bottom:0">
          <div>
            <h2>Avance consolidado de zona</h2>
            <p>Incluye tus registros directos y los de tus líderes supervisados, excluyendo inválidos y retirados.</p>
          </div>
          <span class="pill ${zoneStats.statusTone}">${escapeHtml(zoneStats.statusLabel)}</span>
        </div>
        <div class="goal-progress-wrap">
          <div class="goal-progress-head">
            <div class="goal-progress-numbers">
              <strong>${zoneStats.eligible}</strong>
              <span>de ${zoneStats.target} simpatizantes elegibles</span>
            </div>
            <span class="goal-progress-pct ${zoneStats.complete ? 'is-complete' : ''}">${zoneStats.pct}%</span>
          </div>
          <div class="goal-progress-track" aria-hidden="true">
            <div class="goal-progress-fill ${zoneStats.complete ? 'is-complete' : ''}" style="width:${zoneStats.barPct}%"></div>
          </div>
        </div>
      </section>

      <section class="glass-card anim-rise" style="--stagger:3" data-glass>
        <div class="glass-card-head">
          <div>
            <h2>Metas de mis líderes</h2>
            <p>Pulsa un líder para revisar sus elegibles, excluidos y actualizar su meta.</p>
          </div>
          <div class="grouped-row-end">
            <span class="pill pill-blue">${leaders.length} ${leaders.length === 1 ? 'líder' : 'líderes'}</span>
            ${leaders.length > 0 ? renderBulkDisclosureButton('goal:') : ''}
          </div>
        </div>
        ${leaders.length === 0
          ? `<div class="empty-state">Aún no tienes líderes asignados bajo tu supervisión.</div>`
          : `<div class="campaign-list">${leaders.map((l) => renderGoalMemberCard({ ...l, role: 'leader' }, allSupporters, leaders, { canEdit: true })).join('')}</div>`}
      </section>
    </div>
  `);

  syncGoalEditOverlay();
  bindGoalsEvents();
  animateCounters();
}

function renderLeaderGoalsDashboard() {
  const supSummary = state.supportersSummary || { total: 0, eligible: 0, verified: 0, pending: 0, invalid: 0, retired: 0 };
  const target = Math.max(0, Number(state.user.goalTarget || 0));
  const stats = computeGoalStats(state.supporters || [], target);
  const eligibleCount = supSummary.eligible;
  const excludedCount = (supSummary.invalid || 0) + (supSummary.retired || 0);
  const pct = target > 0 ? Math.min(999, Math.round((eligibleCount / target) * 100)) : 0;
  const barPct = target > 0 ? Math.min(100, Math.round((eligibleCount / target) * 100)) : 0;
  const remaining = Math.max(0, target - eligibleCount);
  const complete = target > 0 && eligibleCount >= target;

  renderWithSidebar(`
    ${pageIntro('Mi meta de simpatizantes', '', '')}
    <div class="metrics-strip">
      <div class="metric-pill anim-rise" style="--stagger:1" data-glass><span>Elegibles que suman</span><strong data-count="${eligibleCount}">${eligibleCount}</strong><small>Verificados + pendientes</small></div>
      <div class="metric-pill anim-rise" style="--stagger:2" data-glass><span>Mi meta</span><strong data-count="${target}">${target}</strong><small>${target > 0 ? 'Meta vigente' : 'Sin meta asignada'}</small></div>
      <div class="metric-pill anim-rise" style="--stagger:3" data-glass><span>Cumplimiento</span><strong>${pct}%</strong><small>${complete ? 'Meta cumplida' : target > 0 ? `Faltan ${remaining}` : 'En espera de meta'}</small></div>
      <div class="metric-pill anim-rise" style="--stagger:4" data-glass><span>Excluidos</span><strong data-count="${excludedCount}">${excludedCount}</strong><small>${supSummary.invalid} inv. · ${supSummary.retired} ret.</small></div>
    </div>

    <section class="glass-card goal-hero-card anim-rise" style="max-width:780px;--stagger:2" data-glass>
      <div class="glass-card-head" style="margin-bottom:0">
        <div>
          <h2>Progreso hacia tu meta</h2>
        </div>
        <span class="pill ${stats.statusTone}">${escapeHtml(target <= 0 ? 'Sin meta' : complete ? 'Meta cumplida' : 'En curso')}</span>
      </div>

      <div class="goal-progress-wrap">
        <div class="goal-progress-head">
          <div class="goal-progress-numbers">
            <strong>${eligibleCount}</strong>
            <span>de ${target} simpatizantes elegibles</span>
          </div>
          <span class="goal-progress-pct ${complete ? 'is-complete' : ''}">${pct}%</span>
        </div>
        <div class="goal-progress-track" aria-hidden="true">
          <div class="goal-progress-fill ${complete ? 'is-complete' : ''}" style="width:${barPct}%"></div>
        </div>
      </div>

      <div class="grouped-list">
        <div class="grouped-row">
          <div class="grouped-row-copy"><strong>Verificados</strong><span>Con puesto, mesa y aceptación confirmada</span></div>
          <span class="pill pill-green">${supSummary.verified}</span>
        </div>
        <div class="grouped-row">
          <div class="grouped-row-copy"><strong>Pendientes por completar</strong><span>Suman a tu meta mientras completas puesto y mesa</span></div>
          <span class="pill pill-amber">${supSummary.pending}</span>
        </div>
        <div class="grouped-row">
          <div class="grouped-row-copy"><strong>Inválidos o retirados</strong><span>Excluidos automáticamente del cálculo de meta</span></div>
          <span class="pill">${excludedCount}</span>
        </div>
      </div>

      <div class="action-row" style="margin-top:0">
        <button class="button button-primary button-sm" type="button" id="leader-goal-new-supporter">${icon('plus')} Registrar simpatizante</button>
      </div>
    </section>
  `);

  document.querySelector('#leader-goal-new-supporter')?.addEventListener('click', () => {
    activeNav = 'supporters';
    openSupporterCreateOverlay();
    render();
  });
  animateCounters();
}

function syncGoalEditOverlay() {
  if (!goalEditOverlay) {
    closeFocusOverlay();
    return;
  }
  const { memberId, displayName, username, role, eligible, draftTarget } = goalEditOverlay;
  const numVal = Math.max(0, Number(draftTarget || 0));
  const previewPct = numVal > 0 ? Math.min(999, Math.round((eligible / numVal) * 100)) : 0;

  openFocusOverlay({
    id: `goal-edit-${memberId}`,
    title: `Definir meta · ${displayName}`,
    subtitle: `Asigna la meta de simpatizantes elegibles para @${username}.`,
    badge: roleLabel(role),
    maxWidth: 540,
    onClose: () => {
      goalEditOverlay = null;
      closeFocusOverlay();
      render();
    },
    bodyHtml: `
      <form id="goal-edit-form">
        <div class="field">
          <label for="goal-target-input">Meta de simpatizantes / electores</label>
          <input id="goal-target-input" name="goalTarget" type="number" min="0" max="1000000" step="1" required inputmode="numeric" value="${escapeHtml(draftTarget)}" placeholder="Ej. 100" />
          <p class="field-hint">Solo cuentan registros verificados o pendientes; inválidos y retirados se excluyen.</p>
          <div class="goal-presets-row">
            <button type="button" class="goal-preset-chip" data-goal-add="25">+25</button>
            <button type="button" class="goal-preset-chip" data-goal-add="50">+50</button>
            <button type="button" class="goal-preset-chip" data-goal-add="100">+100</button>
            <button type="button" class="goal-preset-chip" data-goal-set="50">Fijar 50</button>
            <button type="button" class="goal-preset-chip" data-goal-set="100">Fijar 100</button>
          </div>
        </div>
        <div class="goal-live-preview">
          <span>Elegibles actuales: <strong>${eligible}</strong></span>
          <span id="goal-live-pct">Cumplimiento proyectado: <strong>${previewPct}%</strong></span>
        </div>
        <p class="form-error" id="goal-form-error" role="alert" hidden></p>
        <div class="form-footer">
          <span class="field-hint">El cambio actualiza el tablero al instante.</span>
          <div class="form-footer-actions">
            <button class="button button-secondary" type="button" data-cancel-goal-overlay>Cancelar</button>
            <button class="button button-primary" type="submit">Guardar meta</button>
          </div>
        </div>
      </form>
    `,
  });
  bindGoalOverlayEvents();
}

function bindGoalOverlayEvents() {
  const form = document.querySelector('#goal-edit-form');
  if (!form || form.dataset.bound === '1') return;
  form.dataset.bound = '1';

  document.querySelector('[data-cancel-goal-overlay]')?.addEventListener('click', () => {
    goalEditOverlay = null;
    closeFocusOverlay();
    render();
  });

  const targetInput = document.querySelector('#goal-target-input');
  const updateGoalPreview = () => {
    if (!targetInput || !goalEditOverlay) return;
    goalEditOverlay.draftTarget = targetInput.value;
    const raw = String(targetInput.value || '').trim();
    const val = raw === '' ? 0 : Math.max(0, Number(raw) || 0);
    const pct = val > 0 ? Math.min(999, Math.round((goalEditOverlay.eligible / val) * 100)) : 0;
    const previewEl = document.querySelector('#goal-live-pct');
    if (previewEl) previewEl.innerHTML = `Cumplimiento proyectado: <strong>${pct}%</strong>`;
  };
  targetInput?.addEventListener('input', updateGoalPreview);

  document.querySelectorAll('[data-goal-add]').forEach((btn) => btn.addEventListener('click', () => {
    if (!targetInput) return;
    const current = Math.max(0, parseInt(targetInput.value || '0', 10) || 0);
    targetInput.value = String(Math.min(1000000, current + Number(btn.dataset.goalAdd)));
    updateGoalPreview();
  }));

  document.querySelectorAll('[data-goal-set]').forEach((btn) => btn.addEventListener('click', () => {
    if (!targetInput) return;
    targetInput.value = String(Number(btn.dataset.goalSet));
    updateGoalPreview();
  }));

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!goalEditOverlay) return;
    const errEl = document.querySelector('#goal-form-error');
    errEl.hidden = true;
    const rawVal = String(new FormData(form).get('goalTarget') ?? '').trim();
    const val = rawVal === '' ? NaN : Number(rawVal);
    if (!Number.isInteger(val) || val < 0 || val > 1000000) {
      errEl.hidden = false;
      errEl.textContent = 'Ingresa un número entero válido entre 0 y 1.000.000.';
      targetInput?.focus();
      return;
    }
    const submitBtn = form.querySelector('button[type="submit"]');
    const originalText = submitBtn.textContent;
    submitBtn.disabled = true;
    submitBtn.textContent = 'Guardando…';
    const editedId = goalEditOverlay.memberId;
    const editedKey = `goal:${editedId}`;
    try {
      const res = await api(`/api/goals/${editedId}`, {
        method: 'PATCH',
        body: JSON.stringify({ goalTarget: val }),
      });
      disclosureState.set(editedKey, true);
      patchMemberGoalLocally(editedId, res?.member?.goalTarget ?? val);
      goalEditOverlay = null;
      closeFocusOverlay();
      renderFast();
      showToast(`Meta guardada (${val} simpatizantes)`);
    } catch (error) {
      submitBtn.disabled = false;
      submitBtn.textContent = originalText;
      errEl.hidden = false;
      errEl.textContent = error.message;
    }
  });
}

function bindGoalsEvents() {
  document.querySelectorAll('[data-goal-filter]').forEach((btn) => btn.addEventListener('click', () => {
    const nextFilter = btn.dataset.goalFilter;
    if (nextFilter === goalRoleFilter) return;
    transitionView(() => {
      goalRoleFilter = nextFilter;
      render();
    }, { crossfade: true });
  }));
  document.querySelectorAll('[data-reset-goal-filters]').forEach((btn) => btn.addEventListener('click', () => {
    goalRoleFilter = 'all';
    goalSearch = '';
    render();
  }));

  bindSearchInput('#goal-search-input', (value) => { goalSearch = value; });

  document.querySelectorAll('[data-edit-goal]').forEach((btn) => btn.addEventListener('click', () => {
    const memberId = Number(btn.dataset.editGoal);
    const eligible = Number(btn.dataset.goalEligible || 0);
    const allPool = [
      ...(state.team || []),
      ...(state.leaders || []),
      ...(state.chief ? [{ ...state.chief, role: 'chief' }] : []),
    ];
    const member = allPool.find((m) => Number(m.id) === memberId);
    if (!member) return;
    const existingTarget = Number(member.goalTarget || 0);
    transitionView(() => {
      goalEditOverlay = {
        memberId,
        displayName: member.displayName || member.display_name || '',
        username: member.username,
        role: member.role || 'leader',
        eligible,
        currentTarget: existingTarget,
        draftTarget: existingTarget > 0 ? String(existingTarget) : '',
      };
      syncGoalEditOverlay();
    }, { sharedEl: findCardTitleElement(btn), targetSelector: '#form-overlay-title', crossfade: false });
  }));
}

/* Auditoría y reportes */
function auditEntityMeta(entityType) {
  if (entityType === 'supporter') return { label: 'Simpatizante', tone: 'pill-blue' };
  if (entityType === 'goal') return { label: 'Meta', tone: 'pill-green' };
  if (entityType === 'team') return { label: 'Equipo', tone: '' };
  if (entityType === 'territory') return { label: 'Territorio', tone: 'pill-blue' };
  return { label: 'Sistema', tone: '' };
}

function formatDateTimeCo(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('es-CO', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

async function downloadExcelReport(scope, button = null) {
  if (button) button.disabled = true;
  try {
    const res = await fetch(`/api/reports/export?scope=${encodeURIComponent(scope)}&format=xlsx`, {
      credentials: 'same-origin',
      headers: { Accept: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || 'No se pudo generar el reporte.');
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const stamp = new Date().toISOString().slice(0, 10);
    link.href = url;
    link.download = `${BRAND.exportPrefix}-${scope}-${stamp}.xlsx`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('Reporte Excel descargado');
  } catch (error) {
    showToast(error.message);
  } finally {
    if (button) button.disabled = false;
  }
}

function renderReportDownloadCards({ isCoordinator = false }) {
  const cards = [
    {
      scope: 'supporters',
      title: isCoordinator ? 'Simpatizantes de mi zona' : 'Simpatizantes completo',
      desc: isCoordinator
        ? 'Incluye solo registros de tus líderes supervisados o capturados por ti, con puesto, mesa, estado y aceptación.'
        : '',
      badge: 'Excel',
    },
    {
      scope: 'goals',
      title: isCoordinator ? 'Metas de mis líderes' : 'Cumplimiento de metas',
      desc: isCoordinator
        ? 'Metas, elegibles válidos, excluidos y porcentaje de tus líderes a cargo.'
        : '',
      badge: 'Excel',
    },
    {
      scope: 'territories',
      title: isCoordinator ? 'Territorios de mi zona' : 'Resumen territorial',
      desc: isCoordinator
        ? 'Municipios asignados a tu coordinación, barrios/veredas y cobertura de simpatizantes.'
        : '',
      badge: 'Excel',
    },
  ];

  return `
    <div class="report-cards-grid">
      ${cards.map((card) => `
        <article class="report-card">
          <div>
            <div class="report-card-head">
              <span class="report-card-ico">${icon('file')}</span>
              <span class="pill pill-blue">${card.badge}</span>
            </div>
            <h3>${escapeHtml(card.title)}</h3>
            ${card.desc ? `<p>${escapeHtml(card.desc)}</p>` : ''}
          </div>
          <button class="button button-primary button-sm" type="button" data-download-report="${card.scope}">${icon('file')} Descargar Excel</button>
        </article>
      `).join('')}
    </div>
  `;
}

function renderAuditReportsMetricsHtml({ supSummary, coordinators, leaders, municipalities, localities }) {
  const leadersTarget = leaders.reduce((sum, l) => sum + Number(l.goalTarget || 0), 0);
  const coordsTarget = coordinators.reduce((sum, c) => sum + Number(c.goalTarget || 0), 0);
  const refTarget = leadersTarget > 0 ? leadersTarget : coordsTarget;
  const pct = refTarget > 0 ? Math.round((supSummary.eligible / refTarget) * 100) : 0;
  const auditCount = (state.auditLogs || []).length;

  return `<div class="metrics-strip">
    <div class="metric-pill anim-rise" style="--stagger:1" data-glass><span>Elegibles reales</span><strong data-count="${supSummary.eligible}">${supSummary.eligible}</strong><small>${supSummary.verified} verif. · ${supSummary.pending} pend.</small></div>
    <div class="metric-pill anim-rise" style="--stagger:2" data-glass><span>Cumplimiento global</span><strong>${pct}%</strong><small>${refTarget > 0 ? `vs ${refTarget} en meta` : 'Define metas en Metas'}</small></div>
    <div class="metric-pill anim-rise" style="--stagger:3" data-glass><span>Cobertura territorial</span><strong data-count="${municipalities.length}">${municipalities.length}</strong><small>${localities.length} barrios y veredas</small></div>
    <div class="metric-pill anim-rise" style="--stagger:4" data-glass><span>Eventos de auditoría</span><strong data-count="${auditCount}">${auditCount}</strong><small>Cambios registrados</small></div>
  </div>`;
}

function renderAuditReportsSection({ municipalities, localities, coordinators, leaders }) {
  const supporters = state.supporters || [];
  const logs = state.auditLogs || [];
  const searchTerm = auditSearch.trim().toLocaleLowerCase('es-CO');

  const counts = {
    all: logs.length,
    supporter: logs.filter((l) => l.entityType === 'supporter').length,
    goal: logs.filter((l) => l.entityType === 'goal').length,
    team: logs.filter((l) => l.entityType === 'team').length,
    territory: logs.filter((l) => l.entityType === 'territory').length,
  };

  const visibleLogs = logs.filter((l) => {
    if (auditEntityFilter !== 'all' && l.entityType !== auditEntityFilter) return false;
    if (!searchTerm) return true;
    return [l.summary, l.details, l.actorName, roleLabel(l.actorRole)]
      .filter(Boolean)
      .some((v) => String(v).toLocaleLowerCase('es-CO').includes(searchTerm));
  });
  const pagedLogs = paginateItems(visibleLogs, listPages.audit, DEFAULT_PAGE_SIZE);
  listPages.audit = pagedLogs.page;

  const filterChips = [
    { id: 'all', label: `Todos (${counts.all})` },
    { id: 'supporter', label: `Simpatizantes (${counts.supporter})` },
    { id: 'goal', label: `Metas (${counts.goal})` },
    { id: 'team', label: `Equipo (${counts.team})` },
    { id: 'territory', label: `Territorios (${counts.territory})` },
  ];

  return `
    <div class="dash-stack">
      <section class="glass-card anim-rise" style="--stagger:2" data-glass>
        <div class="glass-card-head">
          <div>
            <h2>Descarga de reportes de campaña</h2>
            <p>Exporta en Excel (.xlsx) con cada dato en su propia celda para simpatizantes, metas y territorio.</p>
          </div>
          <span class="pill pill-green">Excel (.xlsx)</span>
        </div>
        ${renderReportDownloadCards({ isCoordinator: false })}
      </section>

      <section class="glass-card anim-rise" style="--stagger:3" data-glass>
        <div class="glass-card-head">
          <div>
            <h2>Comparación territorial</h2>
          </div>
          <div class="grouped-row-end">
            <span class="pill pill-blue">${municipalities.length} ${municipalities.length === 1 ? 'municipio' : 'municipios'}</span>
            ${municipalities.length > 0 ? renderBulkDisclosureButton('territory-cmp:') : ''}
          </div>
        </div>
        ${municipalities.length === 0
          ? `<div class="empty-state">
              <p>Registra municipios en Territorios para comparar su cobertura.</p>
              <div class="empty-state-actions">
                <button class="button button-primary button-sm" type="button" data-jump-tab="territories">${icon('pin')} Ir a Territorios</button>
              </div>
            </div>`
          : `<div class="campaign-list">
              ${municipalities.map((m) => {
                const mid = Number(m.id);
                const muniSups = supporters.filter((s) => Number(s.municipalityId) === mid);
                const ver = muniSups.filter((s) => s.status === 'verified').length;
                const pen = muniSups.filter((s) => s.status === 'pending').length;
                const exc = muniSups.filter((s) => s.status === 'invalid' || s.status === 'retired').length;
                const elig = ver + pen;
                const verPct = elig > 0 ? Math.round((ver / elig) * 100) : 0;
                const mLocs = localities.filter((l) => Number(l.municipalityId) === mid);
                const mCoords = coordinators.filter((c) => (c.municipalityIds || []).includes(mid) || Number(c.municipalityId) === mid);
                const mCoordIds = new Set(mCoords.map((c) => Number(c.id)));
                const mLeaders = leaders.filter((l) => mCoordIds.has(Number(l.coordinatorId)) || (l.localities || []).some((loc) => Number(loc.municipalityId) === mid));

                return renderDisclosureCard({
                  key: `territory-cmp:${mid}`,
                  defaultOpen: false,
                  avatarHtml: `<span class="member-avatar">${escapeHtml(initials(m.name))}</span>`,
                  titleHtml: `
                    <strong>${escapeHtml(m.name)}</strong>
                    <span class="pill pill-blue">${elig} elegibles</span>
                    <span class="pill ${verPct >= 75 ? 'pill-green' : 'pill-amber'}">${verPct}% verificados</span>
                  `,
                  subtitleHtml: `${mLocs.length} barrios/veredas · ${mLeaders.length} líderes · ${ver} verificados · ${pen} pendientes`,
                  bodyHtml: `
                    <div class="disclosure-details-grid">
                      <div class="disclosure-detail-box">
                        <span>Simpatizantes que suman</span>
                        <strong>${elig} (${ver} verificados · ${pen} pendientes)</strong>
                      </div>
                      <div class="disclosure-detail-box">
                        <span>Excluidos y estructura</span>
                        <strong>${exc} excluidos · ${mCoords.length} coord. · ${mLeaders.length} líderes</strong>
                      </div>
                    </div>
                  `,
                });
              }).join('')}
            </div>`}
      </section>

      <section class="glass-card anim-rise" style="--stagger:4" data-glass>
        <div class="glass-card-head">
          <div>
            <h2>Auditoría de cambios</h2>
          </div>
          <span class="pill pill-blue">${logs.length} ${logs.length === 1 ? 'evento' : 'eventos'}</span>
        </div>

        <div class="supporter-toolbar">
          <div class="supporter-search">
            <span class="supporter-search-ico">${icon('search')}</span>
            <input id="audit-search-input" type="search" value="${escapeHtml(auditSearch)}" placeholder="Buscar por autor, acción o detalle…" aria-label="Buscar eventos de auditoría" />
          </div>
        </div>

        ${logs.length > 0 ? `
          <div class="disclosure-toolbar">
            <div class="team-filter-bar" role="tablist" aria-label="Filtrar auditoría por categoría">
              ${filterChips.map((f) => `<button type="button" class="team-filter-chip ${auditEntityFilter === f.id ? 'is-active' : ''}" data-audit-filter="${f.id}">${escapeHtml(f.label)}</button>`).join('')}
            </div>
            ${visibleLogs.length > 0 ? renderBulkDisclosureButton('audit:') : ''}
          </div>
        ` : ''}

        ${visibleLogs.length === 0
          ? `<div class="empty-state">
              <p>${logs.length === 0 ? 'Aún no hay cambios registrados en la auditoría de esta campaña.' : 'Sin eventos que coincidan con ese filtro.'}</p>
              ${logs.length > 0 ? `<div class="empty-state-actions"><button class="button button-secondary button-sm" type="button" data-reset-audit-filters>Limpiar filtros</button></div>` : ''}
            </div>`
          : `<div class="campaign-list">
              ${pagedLogs.items.map((log) => {
                const em = auditEntityMeta(log.entityType);
                const when = formatDateTimeCo(log.createdAt);
                return renderDisclosureCard({
                  key: `audit:${log.id}`,
                  defaultOpen: false,
                  avatarHtml: `<span class="member-avatar">${escapeHtml(initials(log.actorName))}</span>`,
                  titleHtml: `
                    <strong>${escapeHtml(log.summary)}</strong>
                    <span class="pill ${em.tone}">${escapeHtml(em.label)}</span>
                  `,
                  subtitleHtml: `${escapeHtml(log.actorName)} (${escapeHtml(roleLabel(log.actorRole))})${when ? ` · ${escapeHtml(when)}` : ''}`,
                  bodyHtml: `
                    <div class="disclosure-details-grid">
                      <div class="disclosure-detail-box">
                        <span>Autor del cambio</span>
                        <strong>${escapeHtml(log.actorName)} · ${escapeHtml(roleLabel(log.actorRole))}</strong>
                      </div>
                      <div class="disclosure-detail-box">
                        <span>Fecha y hora</span>
                        <strong>${escapeHtml(when || log.createdAt)}</strong>
                      </div>
                      <div class="disclosure-detail-box disclosure-detail-wide">
                        <span>Detalle registrado</span>
                        <strong>${escapeHtml(log.details || log.summary)}</strong>
                      </div>
                    </div>
                  `,
                });
              }).join('')}
            </div>
            ${renderPaginationBar('audit', pagedLogs)}`}
      </section>
    </div>
  `;
}

function bindAuditReportsEvents() {
  document.querySelectorAll('[data-download-report]').forEach((btn) => btn.addEventListener('click', () => {
    downloadExcelReport(btn.dataset.downloadReport, btn);
  }));
  document.querySelectorAll('[data-audit-filter]').forEach((btn) => btn.addEventListener('click', () => {
    const nextFilter = btn.dataset.auditFilter;
    if (nextFilter === auditEntityFilter) return;
    transitionView(() => {
      auditEntityFilter = nextFilter;
      listPages.audit = 1;
      render();
    }, { crossfade: true });
  }));
  document.querySelectorAll('[data-reset-audit-filters]').forEach((btn) => btn.addEventListener('click', () => {
    auditEntityFilter = 'all';
    auditSearch = '';
    listPages.audit = 1;
    render();
  }));
  bindSearchInput('#audit-search-input', (value) => { auditSearch = value; listPages.audit = 1; });
}

function renderCoordinatorReportsDashboard() {
  const supSummary = state.supportersSummary || { total: 0, eligible: 0, verified: 0, pending: 0, invalid: 0, retired: 0 };
  const assignedMunis = state.assignedMunicipalities?.length
    ? state.assignedMunicipalities
    : (state.assignedMunicipality ? [state.assignedMunicipality] : []);
  const leaders = state.leaders || [];

  renderWithSidebar(`
    ${pageIntro('Reportes de mi zona', 'Descarga en Excel (.xlsx) únicamente los simpatizantes, metas y territorios pertenecientes a tu coordinación.', `Coordinador · ${state.campaign?.name || 'Campaña'}`)}
    <div class="metrics-strip">
      <div class="metric-pill anim-rise" style="--stagger:1" data-glass><span>Elegibles de zona</span><strong data-count="${supSummary.eligible}">${supSummary.eligible}</strong><small>${supSummary.verified} verif. · ${supSummary.pending} pend.</small></div>
      <div class="metric-pill anim-rise" style="--stagger:2" data-glass><span>Excluidos</span><strong data-count="${supSummary.invalid + supSummary.retired}">${supSummary.invalid + supSummary.retired}</strong><small>${supSummary.invalid} inv. · ${supSummary.retired} ret.</small></div>
      <div class="metric-pill anim-rise" style="--stagger:3" data-glass><span>Líderes a cargo</span><strong data-count="${leaders.length}">${leaders.length}</strong></div>
      <div class="metric-pill anim-rise" style="--stagger:4" data-glass><span>Municipios asignados</span><strong data-count="${assignedMunis.length}">${assignedMunis.length}</strong></div>
    </div>
    <section class="glass-card anim-rise" style="--stagger:2" data-glass>
      <div class="glass-card-head">
        <div>
          <h2>Exportar reportes de zona</h2>
          <p>Cada archivo Excel organiza cada dato en columnas independientes respetando el alcance de tus municipios y líderes.</p>
        </div>
        <span class="pill pill-green">Excel (.xlsx)</span>
      </div>
      ${renderReportDownloadCards({ isCoordinator: true })}
    </section>
  `);
  bindAuditReportsEvents();
  animateCounters();
}

/* Barrido electoral */
function groupSweepTables(verifiedSupporters) {
  const map = new Map();
  for (const s of verifiedSupporters) {
    const place = s.pollingPlace || 'Puesto sin definir';
    const table = s.pollingTable || '—';
    const muni = s.municipalityName || 'Sin municipio';
    const key = `${muni}||${place}||${table}`;
    if (!map.has(key)) {
      map.set(key, { key, municipalityName: muni, pollingPlace: place, pollingTable: table, total: 0, voted: 0 });
    }
    const row = map.get(key);
    row.total += 1;
    if (s.voted) row.voted += 1;
  }
  return [...map.values()].sort((a, b) => (
    a.municipalityName.localeCompare(b.municipalityName, 'es-CO')
    || a.pollingPlace.localeCompare(b.pollingPlace, 'es-CO')
    || String(a.pollingTable).localeCompare(String(b.pollingTable), 'es-CO', { numeric: true })
  ));
}

function renderSweepMetricsHtml(supporters, supSummary) {
  const verified = (supporters || []).filter((s) => s.status === 'verified');
  const votedCount = verified.filter((s) => s.voted).length;
  const pendingVoteCount = verified.length - votedCount;
  const turnoutPct = verified.length > 0 ? Math.round((votedCount / verified.length) * 100) : 0;
  const tables = groupSweepTables(verified);
  const pendingSetup = Number(supSummary?.pending || 0);

  return `<div class="metrics-strip">
    <div class="metric-pill anim-rise" style="--stagger:1" data-glass><span>Ya votaron</span><strong data-count="${votedCount}">${votedCount}</strong><small>${turnoutPct}% de verificados</small></div>
    <div class="metric-pill anim-rise" style="--stagger:2" data-glass><span>Faltan por votar</span><strong data-count="${pendingVoteCount}">${pendingVoteCount}</strong><small>${verified.length ? 'Verificados en curso' : 'Sin verificados aún'}</small></div>
    <div class="metric-pill anim-rise" style="--stagger:3" data-glass><span>Verificados activos</span><strong data-count="${verified.length}">${verified.length}</strong><small>${pendingSetup > 0 ? `${pendingSetup} pend. de puesto/mesa` : 'Aptos para barrido'}</small></div>
    <div class="metric-pill anim-rise" style="--stagger:4" data-glass><span>Mesas con votos</span><strong data-count="${tables.length}">${tables.length}</strong><small>Conteo automático por mesa</small></div>
  </div>`;
}

function renderSweepSection({ isScopedRole = false } = {}) {
  const allSupporters = state.supporters || [];
  const verified = allSupporters.filter((s) => s.status === 'verified');
  const pendingSupporters = allSupporters.filter((s) => s.status === 'pending');
  const votedCount = verified.filter((s) => s.voted).length;
  const pendingVoteCount = verified.length - votedCount;
  const turnoutPct = verified.length > 0 ? Math.round((votedCount / verified.length) * 100) : 0;
  const complete = verified.length > 0 && votedCount === verified.length;
  const tables = groupSweepTables(verified);
  const searchTerm = sweepSearch.trim().toLocaleLowerCase('es-CO');

  const visible = verified.filter((s) => {
    if (sweepFilter === 'pending' && s.voted) return false;
    if (sweepFilter === 'voted' && !s.voted) return false;
    if (!searchTerm) return true;
    return [s.fullName, s.documentNumber, s.pollingPlace, s.pollingTable, s.municipalityName, s.assignedLeaderName]
      .filter(Boolean)
      .some((v) => String(v).toLocaleLowerCase('es-CO').includes(searchTerm));
  });
  const pagedSweep = paginateItems(visible, listPages.sweep, DEFAULT_PAGE_SIZE);
  listPages.sweep = pagedSweep.page;

  const filters = [
    { id: 'all', label: `Todos (${verified.length})` },
    { id: 'pending', label: `Por votar (${pendingVoteCount})` },
    { id: 'voted', label: `Ya votaron (${votedCount})` },
  ];

  return `
    <div class="dash-stack">
      <section class="glass-card goal-hero-card anim-rise" style="--stagger:2" data-glass>
        <div class="glass-card-head" style="margin-bottom:0">
          <div>
            <h2>Avance del barrido electoral</h2>
          </div>
          <span class="pill ${complete ? 'pill-green' : verified.length ? 'pill-blue' : ''}">${complete ? '100% votado' : verified.length ? 'En jornada' : 'Sin verificados'}</span>
        </div>
        <div class="goal-progress-wrap">
          <div class="goal-progress-head">
            <div class="goal-progress-numbers">
              <strong>${votedCount}</strong>
              <span>de ${verified.length} simpatizantes verificados votaron</span>
            </div>
            <span class="goal-progress-pct ${complete ? 'is-complete' : ''}">${turnoutPct}%</span>
          </div>
          <div class="goal-progress-track" aria-hidden="true">
            <div class="goal-progress-fill ${complete ? 'is-complete' : ''}" style="width:${turnoutPct}%"></div>
          </div>
        </div>
        ${pendingSupporters.length > 0 && state.user.role !== 'witness' ? `
          <div class="notice" style="margin-top:4px;margin-bottom:0">
            ${icon('info')}
            <span>Tienes <strong>${pendingSupporters.length}</strong> ${pendingSupporters.length === 1 ? 'simpatizante pendiente' : 'simpatizantes pendientes'} por completar puesto y mesa antes de aparecer en el barrido.</span>
            <button type="button" class="button button-secondary button-sm" data-sweep-go-supporters style="margin-left:auto">Completar en Simpatizantes</button>
          </div>
        ` : ''}
      </section>

      <section class="glass-card anim-rise" style="--stagger:3" data-glass>
        <div class="glass-card-head">
          <div>
            <h2>Totales automáticos por mesa</h2>
          </div>
          <div class="grouped-row-end">
            <span class="pill pill-blue">${tables.length} ${tables.length === 1 ? 'mesa' : 'mesas'}</span>
            ${tables.length > 0 ? renderBulkDisclosureButton('sweep-table:') : ''}
          </div>
        </div>
        ${tables.length === 0
          ? `<div class="empty-state">Aún no hay simpatizantes verificados con puesto y mesa asignados.</div>`
          : `<div class="campaign-list">
              ${tables.map((t) => {
                const tPct = t.total > 0 ? Math.round((t.voted / t.total) * 100) : 0;
                const tComplete = t.total > 0 && t.voted === t.total;
                return renderDisclosureCard({
                  key: `sweep-table:${t.key}`,
                  defaultOpen: false,
                  avatarHtml: `<span class="member-avatar">${escapeHtml(String(t.pollingTable).slice(0, 3))}</span>`,
                  titleHtml: `
                    <strong>${escapeHtml(t.pollingPlace)} · Mesa ${escapeHtml(t.pollingTable)}</strong>
                    <span class="pill ${tComplete ? 'pill-green' : 'pill-blue'}">${t.voted} / ${t.total} votaron</span>
                  `,
                  subtitleHtml: `${escapeHtml(t.municipalityName)} · ${tPct}% de participación · Faltan ${t.total - t.voted}`,
                  bodyHtml: `
                    <div class="goal-progress-wrap">
                      <div class="goal-progress-head">
                        <div class="goal-progress-numbers">
                          <strong>${t.voted}</strong>
                          <span>de ${t.total} votantes verificados en esta mesa</span>
                        </div>
                        <span class="goal-progress-pct ${tComplete ? 'is-complete' : ''}">${tPct}%</span>
                      </div>
                      <div class="goal-progress-track" aria-hidden="true">
                        <div class="goal-progress-fill ${tComplete ? 'is-complete' : ''}" style="width:${tPct}%"></div>
                      </div>
                    </div>
                  `,
                });
              }).join('')}
            </div>`}
      </section>

      <section class="glass-card anim-rise" style="--stagger:4" data-glass>
        <div class="glass-card-head">
          <div>
            <h2>Lista de votación</h2>
          </div>
          <span class="pill pill-blue">${visible.length} visibles</span>
        </div>

        <div class="supporter-toolbar">
          <div class="supporter-search">
            <span class="supporter-search-ico">${icon('search')}</span>
            <input id="sweep-search-input" type="search" value="${escapeHtml(sweepSearch)}" placeholder="Buscar nombre, cédula o mesa…" aria-label="Buscar simpatizantes en barrido" />
          </div>
        </div>

        ${verified.length > 0 ? `
          <div class="disclosure-toolbar">
            <div class="team-filter-bar" role="tablist" aria-label="Filtrar barrido por estado de voto">
              ${filters.map((f) => `<button type="button" class="team-filter-chip ${sweepFilter === f.id ? 'is-active' : ''}" data-sweep-filter="${f.id}">${escapeHtml(f.label)}</button>`).join('')}
            </div>
          </div>
        ` : ''}

        ${visible.length === 0
          ? `<div class="team-list-shell">
              <div class="team-list-empty">
                <strong>${verified.length === 0 ? 'Sin simpatizantes verificados para barrido' : 'Sin resultados con ese filtro'}</strong>
                ${verified.length === 0 ? '' : '<p>Cambia la búsqueda o selecciona otra pestaña.</p>'}
                ${verified.length === 0 && state.user.role !== 'witness'
                  ? `<div class="empty-state-actions"><button class="button button-primary button-sm" type="button" data-sweep-go-supporters>${icon('list')} Ir a Simpatizantes</button></div>`
                  : verified.length > 0
                    ? `<div class="empty-state-actions"><button class="button button-secondary button-sm" type="button" data-reset-sweep-filters>Limpiar filtros</button></div>`
                    : ''}
              </div>
            </div>`
          : `<div class="campaign-list">
              ${pagedSweep.items.map((s) => `
                <article class="campaign-item sweep-voter-row ${s.voted ? 'is-voted' : ''}">
                  <div class="sweep-voter-main">
                    <span class="member-avatar ${s.voted ? 'is-voted' : ''}">${s.voted ? icon('check') : escapeHtml(initials(s.fullName))}</span>
                    <div class="sweep-voter-copy">
                      <div class="sweep-voter-head">
                        <strong>${escapeHtml(s.fullName)}</strong>
                        <span class="pill ${s.voted ? 'pill-green' : 'pill-amber'}">${s.voted ? 'Ya votó' : 'Por votar'}</span>
                      </div>
                      <p>Doc: ${escapeHtml(s.documentNumber)} · ${escapeHtml(s.pollingPlace || 'Sin puesto')} · Mesa ${escapeHtml(s.pollingTable || '—')}${s.municipalityName ? ` · ${escapeHtml(s.municipalityName)}` : ''}</p>
                      ${s.voted && s.votedByName
                        ? `<small class="sweep-voter-meta">Marcado por ${escapeHtml(s.votedByName)}${formatDateTimeCo(s.votedAt) ? ` · ${escapeHtml(formatDateTimeCo(s.votedAt))}` : ''}</small>`
                        : (!isScopedRole && s.assignedLeaderName ? `<small class="sweep-voter-meta">Líder: ${escapeHtml(s.assignedLeaderName)}</small>` : '')}
                    </div>
                  </div>
                  <div class="sweep-voter-actions">
                    <button
                      type="button"
                      class="button ${s.voted ? 'button-secondary' : 'button-primary'} button-sm"
                      data-toggle-sweep="${s.id}"
                      data-next-voted="${s.voted ? 'false' : 'true'}"
                    >${s.voted ? 'Deshacer voto' : `${icon('check')} Marcar voto`}</button>
                  </div>
                </article>
              `).join('')}
            </div>
            ${renderPaginationBar('sweep', pagedSweep)}`}
      </section>
    </div>
  `;
}

function bindSweepEvents() {
  document.querySelectorAll('[data-sweep-filter]').forEach((btn) => btn.addEventListener('click', () => {
    const nextFilter = btn.dataset.sweepFilter;
    if (nextFilter === sweepFilter) return;
    transitionView(() => {
      sweepFilter = nextFilter;
      listPages.sweep = 1;
      render();
    }, { crossfade: true });
  }));

  bindSearchInput('#sweep-search-input', (value) => { sweepSearch = value; listPages.sweep = 1; });

  document.querySelectorAll('[data-sweep-go-supporters]').forEach((btn) => btn.addEventListener('click', () => {
    transitionView(() => {
      activeNav = 'supporters';
      render();
    }, { sharedEl: findCardTitleElement(btn), targetSelector: '.page-intro h1' });
  }));
  document.querySelectorAll('[data-reset-sweep-filters]').forEach((btn) => btn.addEventListener('click', () => {
    sweepFilter = 'all';
    sweepSearch = '';
    listPages.sweep = 1;
    render();
  }));

  document.querySelectorAll('[data-toggle-sweep]').forEach((btn) => btn.addEventListener('click', async () => {
    const supporterId = Number(btn.dataset.toggleSweep);
    const nextVoted = btn.dataset.nextVoted === 'true';
    const list = state.supporters || [];
    const target = list.find((s) => Number(s.id) === supporterId);
    if (!target) return;
    const prevSnapshot = { ...target };
    target.voted = nextVoted;
    target.votedByName = nextVoted ? state.user.displayName : null;
    target.votedAt = nextVoted ? new Date().toISOString() : null;
    state.supportersSummary = recomputeSupportersSummary(list);
    renderFast();
    try {
      const res = await api(`/api/supporters/${supporterId}/sweep`, {
        method: 'POST',
        body: JSON.stringify({ voted: nextVoted }),
      });
      if (res?.supporter) {
        Object.assign(target, res.supporter);
        state.supportersSummary = recomputeSupportersSummary(state.supporters || []);
        renderFast();
      }
      showToast(nextVoted ? 'Voto registrado en el barrido' : 'Marca de voto deshecha');
    } catch (error) {
      Object.assign(target, prevSnapshot);
      state.supportersSummary = recomputeSupportersSummary(list);
      renderFast();
      showToast(error.message);
    }
  }));
}

function renderScopedSweepDashboard({ title, subtitle, eyebrow }) {
  const supporters = state.supporters || [];
  const supSummary = state.supportersSummary || recomputeSupportersSummary(supporters);
  renderWithSidebar(`
    ${pageIntro(title, subtitle, eyebrow)}
    ${renderSweepMetricsHtml(supporters, supSummary)}
    ${renderSweepSection({ isScopedRole: true })}
  `);
  bindSweepEvents();
  animateCounters();
}

/* Puestos, mesas y testigos */
function renderStationsSection({ municipalities, stations }) {
  return `
    <div class="dash-stack">
      <section class="glass-card anim-rise" style="--stagger:2" data-glass>
        <div class="glass-card-head">
          <div>
            <h2>Registrar puesto de votación y mesas</h2>
          </div>
          <span class="pill pill-blue">${stations.length} puestos</span>
        </div>
        ${municipalities.length === 0
          ? `<div class="empty-state">
              <p>Agrega primero al menos un municipio en Territorios para crear puestos de votación.</p>
              <div class="empty-state-actions">
                <button class="button button-primary button-sm" type="button" data-jump-tab="territories">${icon('pin')} Ir a Territorios</button>
              </div>
            </div>`
          : `<form id="station-create-form">
              <div class="form-grid">
                <div class="field">
                  <label for="st-muni">Municipio</label>
                  <select id="st-muni" name="municipalityId" required>
                    ${municipalities.map((m) => `<option value="${m.id}">${escapeHtml(m.name)}</option>`).join('')}
                  </select>
                </div>
                <div class="field">
                  <label for="st-name">Nombre del puesto</label>
                  <input id="st-name" name="name" required maxlength="120" placeholder="Ej. I.E. Central" />
                </div>
                <div class="field">
                  <label for="st-tables">Cantidad de mesas</label>
                  <input id="st-tables" name="tablesCount" type="number" min="1" max="500" step="1" required value="5" />
                </div>
              </div>
              <p class="form-error" id="station-form-error" role="alert" hidden></p>
              <div class="inline-drawer-actions">
                <button class="button button-primary button-sm" type="submit">${icon('plus')} Agregar puesto</button>
              </div>
            </form>`}
      </section>

      <section class="glass-card anim-rise" style="--stagger:3" data-glass>
        <div class="glass-card-head">
          <div>
            <h2>Puestos configurados</h2>
          </div>
          <span class="pill pill-green">${stations.reduce((s, x) => s + Number(x.tablesCount || 0), 0)} mesas</span>
        </div>
        ${stations.length === 0
          ? `<div class="empty-state">Aún no hay puestos configurados. Registra el primero arriba.</div>`
          : `<div class="grouped-list">
              ${stations.map((st) => `
                <div class="grouped-row">
                  <div class="grouped-row-copy">
                    <strong>${escapeHtml(st.name)}</strong>
                    <span>${escapeHtml(st.municipalityName)} · Mesas 1 a ${st.tablesCount}</span>
                  </div>
                  <div class="grouped-row-end">
                    <span class="pill pill-blue">${st.tablesCount} ${st.tablesCount === 1 ? 'mesa' : 'mesas'}</span>
                    <button type="button" class="button button-danger button-sm" data-delete-station="${st.id}">${icon('trash')} Quitar</button>
                  </div>
                </div>
              `).join('')}
            </div>`}
      </section>
    </div>
  `;
}

function bindStationsEvents() {
  document.querySelector('#station-create-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const errEl = document.querySelector('#station-form-error');
    errEl.hidden = true;
    const fd = new FormData(form);
    const btn = form.querySelector('button[type="submit"]');
    btn.disabled = true;
    try {
      const res = await api('/api/polling-stations', {
        method: 'POST',
        body: JSON.stringify({
          municipalityId: Number(fd.get('municipalityId')),
          name: String(fd.get('name') || ''),
          tablesCount: Number(fd.get('tablesCount')),
        }),
      });
      if (res?.station) {
        state.pollingStations = [...(state.pollingStations || []), res.station]
          .sort((a, b) => a.municipalityName.localeCompare(b.municipalityName, 'es-CO') || a.name.localeCompare(b.name, 'es-CO'));
      }
      renderFast();
      showToast('Puesto y mesas registrados');
    } catch (error) {
      btn.disabled = false;
      errEl.hidden = false;
      errEl.textContent = error.message;
    }
  });

  document.querySelectorAll('[data-delete-station]').forEach((btn) => btn.addEventListener('click', async () => {
    const id = Number(btn.dataset.deleteStation);
    const prev = [...(state.pollingStations || [])];
    state.pollingStations = prev.filter((st) => Number(st.id) !== id);
    renderFast();
    try {
      await api(`/api/polling-stations/${id}`, { method: 'DELETE' });
      showToast('Puesto eliminado');
    } catch (error) {
      state.pollingStations = prev;
      renderFast();
      showToast(error.message);
    }
  }));
}

function attendanceMeta(status) {
  if (status === 'attended') return { label: 'Asistió', tone: 'pill-green' };
  if (status === 'absent') return { label: 'No asistió', tone: 'pill-red' };
  return { label: 'Pendiente', tone: 'pill-amber' };
}

function renderWitnessMetricsHtml(witnesses, assignments, { isCoordinator = false } = {}) {
  const assignedCount = assignments.filter((a) => a.active && a.attendanceStatus !== 'absent').length;
  const attendedCount = assignments.filter((a) => a.attendanceStatus === 'attended').length;
  const absentCount = assignments.filter((a) => a.attendanceStatus === 'absent').length;
  const totalCount = isCoordinator ? assignments.length : witnesses.length;

  return `<div class="metrics-strip">
    <div class="metric-pill anim-rise" style="--stagger:1" data-glass><span>${isCoordinator ? 'Testigos en zona' : 'Testigos creados'}</span><strong data-count="${totalCount}">${totalCount}</strong></div>
    <div class="metric-pill anim-rise" style="--stagger:2" data-glass><span>Mesas cubiertas</span><strong data-count="${assignedCount}">${assignedCount}</strong><small>Asignación activa</small></div>
    <div class="metric-pill anim-rise" style="--stagger:3" data-glass><span>Asistieron</span><strong data-count="${attendedCount}">${attendedCount}</strong></div>
    <div class="metric-pill anim-rise" style="--stagger:4" data-glass><span>No asistieron</span><strong data-count="${absentCount}">${absentCount}</strong><small>Mesas liberadas</small></div>
  </div>`;
}

function renderWitnessManagementSection({ witnesses, stations, assignments, canAssign }) {
  const byWitnessId = new Map(assignments.map((a) => [Number(a.witnessUserId), a]));
  const rows = canAssign
    ? witnesses.map((w) => ({
        witnessUserId: w.id,
        witnessName: w.displayName,
        witnessUsername: w.username,
        assignment: byWitnessId.get(Number(w.id)) || null,
      }))
    : assignments.map((a) => ({
        witnessUserId: a.witnessUserId,
        witnessName: a.witnessName,
        witnessUsername: a.witnessUsername,
        assignment: a,
      }));

  return `
    <div class="dash-stack">
      <section class="glass-card anim-rise" style="--stagger:2" data-glass>
        <div class="glass-card-head">
          <div>
            <h2>${canAssign ? 'Asignación y asistencia de testigos' : 'Asistencia de testigos en tu zona'}</h2>
            ${canAssign ? '' : '<p>Confirma si el testigo asistió o no asistió a la mesa asignada en tus municipios.</p>'}
          </div>
          <div class="grouped-row-end">
            <span class="pill pill-blue">${rows.length} ${rows.length === 1 ? 'testigo' : 'testigos'}</span>
            ${canAssign ? `<button type="button" class="button button-primary button-sm" data-jump-tab="team" data-prefer-role="witness">${icon('plus')} Crear testigo</button>` : ''}
          </div>
        </div>
        ${canAssign && stations.length === 0 ? `<div class="notice">${icon('info')}<span>Configura primero los puestos y mesas en <strong>Puestos y mesas</strong> para poder asignar testigos.</span><button type="button" class="button button-secondary button-sm" data-jump-tab="stations">Ir a Puestos y mesas</button></div>` : ''}
        ${rows.length === 0
          ? `<div class="empty-state">${canAssign
              ? `<p>Crea cuentas con rol Testigo para asignarlas a las mesas de votación.</p>
                 <div class="empty-state-actions">
                   <button type="button" class="button button-primary button-sm" data-jump-tab="team" data-prefer-role="witness">${icon('plus')} Crear testigo</button>
                   ${stations.length === 0 ? `<button type="button" class="button button-secondary button-sm" data-jump-tab="stations">${icon('globe')} Configurar puestos y mesas</button>` : ''}
                 </div>`
              : `<p>No hay testigos asignados en tus municipios por ahora.</p>`}</div>`
          : `<div class="campaign-list">
              ${rows.map((r) => {
                const a = r.assignment;
                const meta = a ? attendanceMeta(a.attendanceStatus) : { label: 'Sin mesa', tone: '' };
                const subtitle = a
                  ? `@${r.witnessUsername} · ${a.pollingPlace} · Mesa ${a.pollingTable}${a.municipalityName ? ` (${a.municipalityName})` : ''}${a.attendanceStatus === 'absent' ? ' · Mesa liberada' : ''}`
                  : `@${r.witnessUsername} · Pendiente de asignar a una mesa`;
                return `
                  <article class="campaign-item sweep-voter-row">
                    <div class="sweep-voter-main">
                      <span class="member-avatar">${escapeHtml(initials(r.witnessName))}</span>
                      <div class="sweep-voter-copy">
                        <div class="sweep-voter-head">
                          <strong>${escapeHtml(r.witnessName)}</strong>
                          <span class="pill ${meta.tone}">${escapeHtml(meta.label)}</span>
                        </div>
                        <p>${escapeHtml(subtitle)}</p>
                      </div>
                    </div>
                    <div class="campaign-row-actions">
                      ${canAssign && stations.length > 0 ? `<button type="button" class="button button-primary button-sm" data-open-witness-assign="${r.witnessUserId}">${icon('pin')} ${a && a.attendanceStatus !== 'absent' ? 'Cambiar mesa' : 'Asignar mesa'}</button>` : ''}
                      ${a ? `
                        <button type="button" class="button button-secondary button-sm" data-witness-attendance="${r.witnessUserId}:attended" ${a.attendanceStatus === 'attended' ? 'disabled' : ''}>${icon('check')} Asistió</button>
                        <button type="button" class="button button-amber button-sm" data-witness-attendance="${r.witnessUserId}:absent" ${a.attendanceStatus === 'absent' ? 'disabled' : ''}>No asistió</button>
                      ` : ''}
                    </div>
                  </article>
                `;
              }).join('')}
            </div>`}
      </section>
    </div>
  `;
}

function syncWitnessAssignOverlay(witnesses, stations) {
  if (!witnessAssignId) {
    closeFocusOverlay();
    return;
  }
  const witness = witnesses.find((w) => Number(w.id) === Number(witnessAssignId));
  if (!witness) {
    witnessAssignId = null;
    closeFocusOverlay();
    return;
  }
  const firstStation = stations[0];
  openFocusOverlay({
    id: `witness-assign-${witness.id}`,
    title: `Asignar mesa · ${witness.displayName}`,
    subtitle: `Selecciona puesto y mesa para @${witness.username}. Solo se admite un testigo activo por mesa.`,
    badge: 'Testigo',
    maxWidth: 560,
    onClose: () => {
      witnessAssignId = null;
      closeFocusOverlay();
      renderFast();
    },
    bodyHtml: `
      <form id="witness-assign-form">
        <div class="form-grid">
          <div class="field span-2">
            <label for="wa-station">Puesto de votación</label>
            <select id="wa-station" name="stationId" required>
              ${stations.map((st) => `<option value="${st.id}">${escapeHtml(st.municipalityName)} · ${escapeHtml(st.name)} (${st.tablesCount} mesas)</option>`).join('')}
            </select>
          </div>
          <div class="field span-2">
            <label for="wa-table">Número de mesa</label>
            <input id="wa-table" name="pollingTable" type="number" min="1" max="${firstStation ? firstStation.tablesCount : 500}" step="1" required value="1" />
          </div>
        </div>
        <p class="form-error" id="wa-form-error" role="alert" hidden></p>
        <div class="form-footer">
          <span class="field-hint">Si hay otro testigo activo en esa mesa, el sistema lo impedirá.</span>
          <div class="form-footer-actions">
            <button type="button" class="button button-secondary" data-cancel-wa>Cancelar</button>
            <button type="submit" class="button button-primary">Guardar asignación</button>
          </div>
        </div>
      </form>
    `,
  });
  bindWitnessOverlayEvents(stations);
}

function bindWitnessOverlayEvents(stations) {
  document.querySelector('[data-cancel-wa]')?.addEventListener('click', () => {
    witnessAssignId = null;
    closeFocusOverlay();
    renderFast();
  });

  document.querySelector('#wa-station')?.addEventListener('change', (e) => {
    const st = stations.find((x) => Number(x.id) === Number(e.currentTarget.value));
    const tableIn = document.querySelector('#wa-table');
    if (st && tableIn) tableIn.max = String(st.tablesCount);
  });

  document.querySelector('#witness-assign-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!witnessAssignId) return;
    const form = event.currentTarget;
    const errEl = document.querySelector('#wa-form-error');
    errEl.hidden = true;
    const fd = new FormData(form);
    const btn = form.querySelector('button[type="submit"]');
    btn.disabled = true;
    try {
      const res = await api(`/api/witnesses/${witnessAssignId}/assign`, {
        method: 'POST',
        body: JSON.stringify({
          stationId: Number(fd.get('stationId')),
          pollingTable: String(fd.get('pollingTable') || ''),
        }),
      });
      if (res?.assignment) {
        const list = (state.witnessAssignments || []).filter((a) => Number(a.witnessUserId) !== Number(witnessAssignId));
        state.witnessAssignments = [...list, res.assignment];
      }
      witnessAssignId = null;
      closeFocusOverlay();
      renderFast();
      showToast('Testigo asignado a la mesa');
    } catch (error) {
      btn.disabled = false;
      errEl.hidden = false;
      errEl.textContent = error.message;
    }
  });
}

function bindWitnessManagementEvents(witnesses, stations) {
  document.querySelectorAll('[data-open-witness-assign]').forEach((btn) => btn.addEventListener('click', () => {
    witnessAssignId = Number(btn.dataset.openWitnessAssign);
    transitionView(() => {
      syncWitnessAssignOverlay(witnesses, stations);
    }, { sharedEl: findCardTitleElement(btn), targetSelector: '#form-overlay-title', crossfade: false });
  }));

  document.querySelectorAll('[data-witness-attendance]').forEach((btn) => btn.addEventListener('click', async () => {
    const [widStr, attendanceStatus] = btn.dataset.witnessAttendance.split(':');
    const wid = Number(widStr);
    const list = state.witnessAssignments || [];
    const target = list.find((a) => Number(a.witnessUserId) === wid);
    if (!target) return;
    const prev = { ...target };
    target.attendanceStatus = attendanceStatus;
    target.active = attendanceStatus !== 'absent';
    renderFast();
    try {
      const res = await api(`/api/witnesses/${wid}/attendance`, {
        method: 'POST',
        body: JSON.stringify({ attendanceStatus }),
      });
      if (res?.assignment) {
        Object.assign(target, res.assignment);
        renderFast();
      }
      showToast(attendanceStatus === 'attended' ? 'Asistencia confirmada' : 'Marcado como no asistió (mesa liberada)');
    } catch (error) {
      Object.assign(target, prev);
      renderFast();
      showToast(error.message);
    }
  }));
}

function renderWitnessDashboard() {
  if (activeNav === 'sweep') {
    renderScopedSweepDashboard({
      title: 'Lista y barrido de mi mesa',
      subtitle: 'Solo ves simpatizantes verificados de tu mesa asignada; marca o deshaz quiénes ya votaron.',
      eyebrow: `Testigo · ${state.campaign?.name || 'Campaña'}`,
    });
    return;
  }

  const a = state.witnessAssignment;
  const supSummary = state.supportersSummary || { verified: 0, voted: 0 };
  const meta = a ? attendanceMeta(a.attendanceStatus) : { label: 'Sin asignar', tone: 'pill-amber' };

  renderWithSidebar(`
    ${pageIntro(`Hola, ${state.user.displayName}`, a ? `Mesa asignada: ${a.pollingPlace} · Mesa ${a.pollingTable}.` : 'Tu cuenta de testigo está lista; espera a que el jefe te asigne una mesa.', `Testigo · ${state.campaign?.name || 'Campaña'}`)}
    <div class="metrics-strip">
      <div class="metric-pill anim-rise" style="--stagger:1" data-glass><span>Puesto</span><strong style="font-size:18px">${escapeHtml(a?.pollingPlace || 'Pendiente')}</strong><small>${escapeHtml(a?.municipalityName || 'Sin asignar')}</small></div>
      <div class="metric-pill anim-rise" style="--stagger:2" data-glass><span>Mesa</span><strong>${escapeHtml(a?.pollingTable || '—')}</strong></div>
      <div class="metric-pill anim-rise" style="--stagger:3" data-glass><span>Asistencia</span><strong style="font-size:18px">${escapeHtml(meta.label)}</strong></div>
      <div class="metric-pill anim-rise" style="--stagger:4" data-glass><span>Votos en mi mesa</span><strong>${supSummary.voted || 0}/${supSummary.verified || 0}</strong><small>Conteo automático</small></div>
    </div>
    <section class="glass-card anim-rise" style="max-width:740px;--stagger:2" data-glass>
      <div class="glass-card-head">
        <div>
          <h2>Estado de tu asignación</h2>
          <p>${a && a.active && a.attendanceStatus !== 'absent'
            ? 'Tienes acceso activo a la lista de simpatizantes verificados de esta mesa.'
            : 'Cuando tengas una mesa asignada activa, podrás marcar el barrido de votación desde Lista y barrido.'}</p>
        </div>
        <span class="pill ${meta.tone}">${escapeHtml(meta.label)}</span>
      </div>
      ${a && a.active && a.attendanceStatus !== 'absent'
        ? `<div class="action-row" style="margin-top:0"><button type="button" class="button button-primary button-sm" id="witness-go-sweep">${icon('check')} Abrir lista y barrido de mesa</button></div>`
        : ''}
    </section>
  `);

  document.querySelector('#witness-go-sweep')?.addEventListener('click', (e) => {
    transitionView(() => {
      activeNav = 'sweep';
      render();
    }, { sharedEl: findCardTitleElement(e.currentTarget), targetSelector: '.page-intro h1' });
  });
}

/* Consulta de documento */
function openSupporterFromLookup(doc, res) {
  openSupporterCreateOverlay();
  supporterOverlay.draft.documentNumber = doc || '';
  if (res) {
    if (res.fullName) supporterOverlay.draft.fullName = res.fullName;
    if (res.pollingPlace) supporterOverlay.draft.pollingPlace = res.pollingPlace;
    if (res.pollingTable) supporterOverlay.draft.pollingTable = res.pollingTable;
    if (res.municipalityName) {
      const munis = state.territories?.municipalities || [];
      const match = munis.find((m) => m.name.trim().toLocaleLowerCase('es-CO') === res.municipalityName.trim().toLocaleLowerCase('es-CO'));
      if (match) supporterOverlay.draft.municipalityId = String(match.id);
    }
    supporterOverlay.draft.apiLookupStatus = res.pollingPlace && res.pollingTable ? 'found' : 'partial';
    supporterOverlay.draft.apiResultConfirmed = true;
    supporterOverlay.lookup = {
      ok: true,
      status: supporterOverlay.draft.apiLookupStatus,
      candidateResult: res,
      message: 'Datos cargados desde Consulta de documento.',
    };
  }
  activeNav = 'supporters';
  nextRenderAnimate = true;
  render();
}

function renderDocumentLookup() {
  const canRegister = ['candidate', 'chief', 'coordinator', 'leader'].includes(state.user.role) && Boolean(state.campaign);
  const { query, loading, result, error } = docLookupState;

  const statusTone = (st) => {
    if (st === 'found') return { cls: 'pill-green', label: 'Datos verificados · Disponible' };
    if (st === 'partial') return { cls: 'pill-blue', label: 'Resultado parcial · Disponible' };
    if (st === 'duplicate') return { cls: 'pill-amber', label: 'Ya registrado en la campaña' };
    if (st === 'not_found') return { cls: 'pill-green', label: 'Disponible para registro' };
    if (st === 'ambiguous') return { cls: 'pill-amber', label: 'Resultado ambiguo' };
    if (st === 'not_configured') return { cls: 'pill-green', label: 'Disponible para registro' };
    return { cls: 'pill-red', label: 'Sin respuesta' };
  };

  let resultHtml = '';
  if (loading) {
    resultHtml = `<div class="glass-card doc-lookup-result anim-rise" data-glass>
      <div class="doc-lookup-status-row">
        <strong>Consultando documento ${escapeHtml(query)}…</strong>
        <span class="pill pill-blue">En curso</span>
      </div>
      <p class="field-hint">Verificando duplicados en la campaña y consultando la fuente electoral configurada.</p>
    </div>`;
  } else if (error) {
    resultHtml = `<div class="glass-card doc-lookup-result anim-rise" data-glass>
      <div class="doc-lookup-status-row">
        <strong>No se pudo completar la consulta</strong>
        <span class="pill pill-red">Error</span>
      </div>
      <p class="form-error" role="alert" style="margin:8px 0 0">${escapeHtml(error)}</p>
    </div>`;
  } else if (result) {
    const tone = statusTone(result.status);
    const ex = result.existingSupporter;
    const cand = result.candidateResult;
    const fields = cand ? [
      ['Documento', result.documentNumber || query],
      ['Nombre completo', cand.fullName],
      ['Nombres', cand.firstName],
      ['Apellidos', cand.lastName],
      ['Edad', cand.age ? `${cand.age} años` : null],
      ['Departamento', cand.department],
      ['Municipio', cand.municipalityName],
      ['Puesto de votación', cand.pollingPlace],
      ['Mesa', cand.pollingTable],
    ].filter(([, v]) => v) : [];

    const existingFields = ex ? [
      ['Documento', ex.documentNumber],
      ['Nombre completo', ex.fullName],
      ['Estado', ({ verified: 'Verificado', pending: 'Pendiente', invalid: 'Inválido', retired: 'Retirado' }[ex.status] || ex.status)],
      ['Teléfono', ex.phone],
      ['Municipio', ex.municipalityName],
      ['Barrio / Vereda', ex.localityName],
      ['Puesto de votación', ex.pollingPlace],
      ['Mesa', ex.pollingTable],
      ['Líder asignado', ex.assignedLeaderName],
      ['Registrado por', ex.registeredByName],
    ].filter(([, v]) => v) : [];

    const showConfigBtn = state.user.role === 'global_admin' && result.status === 'not_configured';
    const hasActions = !result.duplicate && (canRegister || showConfigBtn);

    resultHtml = `<div class="glass-card doc-lookup-result anim-rise" data-glass>
      <div class="doc-lookup-status-row">
        <div>
          <h2>Documento ${escapeHtml(result.documentNumber || query)}</h2>
          <p>${escapeHtml(result.message || '')}</p>
        </div>
        <span class="pill ${tone.cls}">${escapeHtml(tone.label)}</span>
      </div>
      ${ex ? `<div class="disclosure-details-grid doc-lookup-grid">${existingFields.map(([k, v]) => `<div class="disclosure-detail-box"><span>${escapeHtml(k)}</span><strong>${escapeHtml(v)}</strong></div>`).join('')}</div>` : ''}
      ${!result.duplicate && fields.length > 0 ? `<div class="disclosure-details-grid doc-lookup-grid">${fields.map(([k, v]) => `<div class="disclosure-detail-box"><span>${escapeHtml(k)}</span><strong>${escapeHtml(v)}</strong></div>`).join('')}</div>` : ''}
      ${hasActions ? `
        <div class="action-row">
          ${canRegister ? `<button type="button" class="button button-primary" id="doc-lookup-register-btn">${icon('plus')} Registrar como simpatizante</button>` : ''}
          ${showConfigBtn ? `<button type="button" class="button button-quiet" id="doc-lookup-config-btn">${icon('shield')} Configurar API</button>` : ''}
        </div>` : ''}
    </div>`;
  }

  renderWithSidebar(`
    ${pageIntro('Consulta de documento', '', '')}
    <div class="dash-stack doc-lookup-section">
      <section class="glass-card anim-rise" style="--stagger:0" data-glass>
        <div class="glass-card-head">
          <div>
            <h2>Buscar por número de documento</h2>
            <p>Ingresa la cédula (4 a 30 caracteres alfanuméricos, sin puntos ni espacios).</p>
          </div>
        </div>
        <form id="doc-lookup-form" class="doc-lookup-form">
          <div class="field">
            <label for="doc-lookup-input">Número de documento</label>
            <div class="doc-lookup-row">
              <input id="doc-lookup-input" name="documentNumber" type="text" inputmode="numeric" maxlength="30" required placeholder="Ej. 1234567890" value="${escapeHtml(query)}" autocomplete="off" />
              <button type="submit" class="button button-primary" ${loading ? 'disabled' : ''}>${icon('search')} ${loading ? 'Consultando…' : 'Consultar'}</button>
            </div>
          </div>
        </form>
      </section>
      ${resultHtml}
    </div>
  `);

  const runDocLookup = async (rawDoc) => {
    const cleaned = String(rawDoc || '').trim().replace(/[\s.-]+/g, '').toUpperCase();
    if (!cleaned || cleaned.length < 4) {
      docLookupState = { query: String(rawDoc || '').trim(), loading: false, result: null, error: 'Escribe un número de documento válido (mínimo 4 caracteres).' };
      renderDocumentLookup();
      return;
    }
    docLookupState = { query: cleaned, loading: true, result: null, error: '' };
    renderDocumentLookup();
    try {
      const res = await api('/api/supporters/lookup', {
        method: 'POST',
        body: JSON.stringify({ documentNumber: cleaned }),
      });
      docLookupState = { query: cleaned, loading: false, result: res, error: '' };
      renderDocumentLookup();
    } catch (err) {
      docLookupState = { query: cleaned, loading: false, result: null, error: err.message || 'No se pudo consultar el documento.' };
      renderDocumentLookup();
    }
  };

  document.querySelector('#doc-lookup-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const rawDoc = String(new FormData(event.currentTarget).get('documentNumber') || '').trim();
    await runDocLookup(rawDoc);
  });

  document.querySelector('#doc-lookup-register-btn')?.addEventListener('click', () => {
    openSupporterFromLookup(docLookupState.result?.documentNumber || docLookupState.query, docLookupState.result?.candidateResult || null);
  });

  document.querySelector('#doc-lookup-config-btn')?.addEventListener('click', (e) => {
    transitionView(() => {
      activeNav = 'api-config';
      render();
    }, { sharedEl: findCardTitleElement(e.currentTarget), targetSelector: '.page-intro h1' });
  });
}

function bindPasswordToggles() {
  document.querySelectorAll('[data-toggle-password]').forEach((button) => button.addEventListener('click', () => {
    const input = document.getElementById(button.dataset.togglePassword);
    if (!input) return;
    const reveal = input.type === 'password';
    input.type = reveal ? 'text' : 'password';
    if (button.classList.contains('auth-password-toggle')) {
      button.innerHTML = icon(reveal ? 'eyeOff' : 'eye');
      button.setAttribute('aria-label', reveal ? 'Ocultar contraseña' : 'Mostrar contraseña');
      button.setAttribute('aria-pressed', String(reveal));
    } else {
      button.textContent = reveal ? 'Ocultar' : 'Ver';
    }
  }));
}

/* Diálogos de confirmación */
function bindDialogLightDismissFallback(dialog) {
  if ('closedBy' in HTMLDialogElement.prototype) return;
  const outside = (e) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  let pressedOutside = false;
  dialog.addEventListener('pointerdown', (e) => { pressedOutside = outside(e); });
  dialog.addEventListener('pointerup', (e) => { if (pressedOutside && outside(e)) dialog.close(); });
}

function createModalDialog({ id, labelledBy, wide = false, innerHtml }) {
  const modal = document.createElement('dialog');
  modal.id = id;
  modal.className = wide ? 'modal-dialog modal-card modal-dialog-wide' : 'modal-dialog modal-card';
  modal.setAttribute('closedby', 'any');
  modal.setAttribute('aria-labelledby', labelledBy);
  modal.innerHTML = innerHtml;
  document.body.appendChild(modal);

  modal.addEventListener('close', () => {
    modal.returnValue = '';
    removeDialogAfterExit(modal);
    if (pendingLiveSync) scheduleLiveSync(90);
  });
  bindDialogLightDismissFallback(modal);
  modal.showModal();

  const close = () => {
    if (modal.open) modal.close();
    else modal.remove();
  };
  return { modal, close };
}

function showCredentialsModal({ title, subtitle, displayName, username, password, role, documentNumber = null, phone = null, goalTarget = null }) {
  const existing = document.querySelector('#credentials-modal');
  if (existing) {
    if (existing.open && typeof existing.close === 'function') existing.close();
    existing.remove();
  }
  const { modal, close } = createModalDialog({
    id: 'credentials-modal',
    labelledBy: 'credentials-modal-title',
    wide: true,
    innerHtml: `
      <div class="modal-icon" style="color:var(--blue);background:rgba(0,122,255,.12);margin:0 0 14px">${icon('shield')}</div>
      <h1 id="credentials-modal-title">${escapeHtml(title)}</h1>
      <p style="margin-bottom:16px">${escapeHtml(subtitle)}</p>
      <div class="grouped-list" style="margin-bottom:16px">
        <div class="grouped-row"><span class="kv-label">Nombre</span><strong class="kv-value">${escapeHtml(displayName)}</strong></div>
        <div class="grouped-row"><span class="kv-label">Rol</span><strong class="kv-value">${escapeHtml(roleLabel(role))}</strong></div>
        ${documentNumber ? `<div class="grouped-row"><span class="kv-label">Documento</span><strong class="kv-value">${escapeHtml(documentNumber)}</strong></div>` : ''}
        ${phone ? `<div class="grouped-row"><span class="kv-label">Teléfono</span><strong class="kv-value">${escapeHtml(phone)}</strong></div>` : ''}
        ${goalTarget !== null && goalTarget !== undefined ? `<div class="grouped-row"><span class="kv-label">Meta</span><strong class="kv-value">${Number(goalTarget)} simpatizantes</strong></div>` : ''}
        <div class="grouped-row"><span class="kv-label">Usuario</span><strong class="kv-value">${escapeHtml(username)}</strong></div>
        <div class="grouped-row"><span class="kv-label">Contraseña temporal</span><strong class="kv-value" style="font-family:ui-monospace,monospace">${escapeHtml(password)}</strong></div>
      </div>
      <div class="modal-actions">
        <button type="button" class="button button-secondary" id="copy-credentials">Copiar credenciales</button>
        <button type="button" class="button button-primary" id="close-credentials" autofocus>Entendido</button>
      </div>
    `,
  });

  modal.querySelector('#close-credentials').addEventListener('click', close);
  modal.querySelector('#copy-credentials').addEventListener('click', async () => {
    const text = `Usuario: ${username}\nContraseña temporal: ${password}`;
    try {
      await navigator.clipboard?.writeText(text);
      showToast('Usuario y contraseña copiados');
    } catch {
      showToast(text);
    }
  });
}

function openConfirmDialog({ id, iconName, title, bodyHtml, cancelLabel = 'Cancelar', confirmLabel, onConfirm }) {
  if (document.querySelector(`#${id}`)) return;
  const { modal, close } = createModalDialog({
    id,
    labelledBy: `${id}-title`,
    innerHtml: `
      <div class="modal-icon">${icon(iconName)}</div>
      <h1 id="${id}-title">${escapeHtml(title)}</h1>
      <p>${bodyHtml}</p>
      <div class="modal-actions">
        <button type="button" class="button button-secondary" data-modal-cancel autofocus>${escapeHtml(cancelLabel)}</button>
        <button type="button" class="button button-danger-solid" data-modal-confirm>${escapeHtml(confirmLabel)}</button>
      </div>
    `,
  });

  const cancelBtn = modal.querySelector('[data-modal-cancel]');
  const confirmBtn = modal.querySelector('[data-modal-confirm]');
  cancelBtn.addEventListener('click', close);
  confirmBtn.addEventListener('click', () => onConfirm({ close, confirmBtn }));
}

function confirmDeleteMember(member) {
  openConfirmDialog({
    id: 'delete-member-modal',
    iconName: 'trash',
    title: '¿Eliminar integrante?',
    bodyHtml: `Se eliminará la cuenta de <strong>${escapeHtml(member.displayName)}</strong> (@${escapeHtml(member.username)} · ${escapeHtml(roleLabel(member.role))}). Esta acción no se puede deshacer.`,
    confirmLabel: 'Sí, eliminar',
    onConfirm: async ({ close, confirmBtn }) => {
      confirmBtn.disabled = true;
      try {
        await api(`/api/team/${Number(member.id)}`, { method: 'DELETE' });
        close();
        if (Number(activeDrawer?.id) === Number(member.id)) {
          activeDrawer = null;
          closeFocusOverlay();
        }
        await refreshState();
        showToast('Integrante eliminado');
      } catch (error) {
        confirmBtn.disabled = false;
        close();
        showToast(error.message);
      }
    },
  });
}

function confirmDeleteCampaign(campaign) {
  openConfirmDialog({
    id: 'delete-campaign-modal',
    iconName: 'trash',
    title: '¿Eliminar campaña?',
    bodyHtml: `Se eliminará la campaña <strong>${escapeHtml(campaign.name)}</strong> (${escapeHtml(campaign.department)}). Esta acción no se puede deshacer.`,
    confirmLabel: 'Sí, eliminar',
    onConfirm: async ({ close, confirmBtn }) => {
      confirmBtn.disabled = true;
      try {
        await api(`/api/admin/campaigns/${Number(campaign.id || 1)}`, { method: 'DELETE' });
        close();
        if (adminCampaignDrawer?.campaignId === Number(campaign.id || 1)) adminCampaignDrawer = null;
        await refreshState();
        showToast('Campaña eliminada');
      } catch (error) {
        confirmBtn.disabled = false;
        close();
        showToast(error.message);
      }
    },
  });
}

function confirmLogout() {
  openConfirmDialog({
    id: 'logout-modal',
    iconName: 'logout',
    title: '¿Cerrar sesión?',
    bodyHtml: `Vas a salir de la cuenta <strong>${escapeHtml(state?.user?.displayName || '')}</strong>. Podrás volver a ingresar cuando lo necesites.`,
    confirmLabel: 'Sí, cerrar sesión',
    onConfirm: ({ close }) => {
      close();
      performLogout();
    },
  });
}

async function performLogout() {
  await forceClientSessionClose({ reason: 'logout', broadcast: true });
}

function handleInitialLoadError(err) {
  document.body.classList.remove('boot-pending');
  delete document.body.dataset.noSession;
  if (isStaticPreview()) {
    state = { user: null, csrf: null };
    render();
    return;
  }
  const host = String(location.hostname || '').toLowerCase();
  const isLocalHost = host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
  const message = (err?.status >= 500 && err?.message)
    ? err.message
    : (isLocalHost
      ? 'Comprueba que la aplicación esté abierta en tu computador y vuelve a cargar esta página.'
      : 'El servicio no respondió en este momento. Verifica la configuración del servidor e inténtalo de nuevo.');
  app.innerHTML = `<section class="center-screen"><div class="login-card anim-rise" data-glass><h1>No se pudo conectar</h1><p>${escapeHtml(message)}</p><button class="button button-primary" id="retry">Intentar de nuevo</button></div></section>`;
  document.querySelector('#retry').addEventListener('click', () => location.reload());
}

if (document.body?.dataset?.noSession === '1' && !isStaticPreview()) {
  state = { user: null, csrf: null };
  render();
} else {
  refreshState().catch(handleInitialLoadError);
}
