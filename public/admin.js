/**
 * VASTRA ATELIER ADMIN DASHBOARD CONTROLLER
 * Strictly enforces zero-leakage UI gating, server-side Chief Curator verification
 * (Google Sign-In ID token + server passcode fallback), in-memory Bearer token
 * management, 15-minute inactivity auto-lock, and real-time order/patron/inventory management.
 */

(function () {
  'use strict';

  const ALLOWED_ADMIN_EMAIL = 'kmbhanucharanreddy@gmail.com';
  const TRACKING_STAGES = ['Placed', 'Atelier Tailoring', 'Dispatched', 'Delivered'];
  const INQUIRY_STATUSES = ['New', 'Contacted', 'In Fitting', 'Completed', 'Archived'];
  const DEFAULT_IDLE_TIMEOUT_MS = 15 * 60 * 1000;

  // Strictly in-memory session state (never persisted to localStorage or sessionStorage)
  let adminToken = '';
  let adminProfile = null;
  let idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS;
  let lastActivityAt = Date.now();
  let idleIntervalId = null;
  let activityListenersAttached = false;
  let googleClientId = '131666702323-3a97a7nnfrkmg7avg5stc8c75i8f09bs.apps.googleusercontent.com';
  let needsFirstRunClaim = false;

  // Operational state (cleared completely on Lock / Sign Out)
  const state = {
    activeSection: 'orders',
    metrics: null,
    orders: [],
    patrons: [],
    festiveInventory: [],
    catalogInventory: [],
    inquiries: [],
    auditLogs: [],
    firestoreAuditLogs: [],
    firestoreLive: false,
    firestoreError: '',
    orderStageFilter: 'all',
    orderSearch: '',
    patronSearch: '',
    inventoryCollection: 'catalog',
    inventorySearch: '',
    auditFilter: 'all',
    auditSearch: '',
    pendingDeleteLogId: '',
    pendingPruneConfirm: false
  };

  // ================= SAFE RENDERING HELPERS =================
  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function sanitizeImageUrl(url) {
    if (!url || typeof url !== 'string') return '';
    const trimmed = url.trim();
    if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return trimmed;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.href;
    } catch {
      return '';
    }
    return '';
  }

  function formatINR(value) {
    if (value === null || value === undefined || value === '') return 'Bespoke';
    const num = Number(value);
    if (Number.isNaN(num)) return escapeHtml(String(value));
    return '₹' + num.toLocaleString('en-IN');
  }

  function formatTimestamp(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) +
      ' · ' +
      d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  let toastTimer = null;
  function showToast(message, isError = false) {
    const el = document.getElementById('adminToast');
    if (!el) return;
    el.textContent = message;
    el.classList.toggle('is-error', isError);
    el.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.classList.remove('is-visible');
    }, 3400);
  }

  // ================= AUTHORIZED API CLIENT =================
  async function adminFetch(url, options = {}) {
    if (!adminToken) {
      lockSession('unauthorized', 'Authentication required.');
      throw new Error('Missing admin session token');
    }

    const headers = {
      ...(options.headers || {}),
      Authorization: `Bearer ${adminToken}`
    };
    if (options.body && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }

    const res = await fetch(url, { ...options, headers });
    const data = await res.json().catch(() => ({ success: false, error: 'Invalid server response' }));

    if (res.status === 401 || res.status === 403) {
      const expired = data.code === 'SESSION_EXPIRED';
      lockSession(expired ? 'timeout' : 'forbidden', data.error || 'Unauthorized Atelier Access — Restricted to Chief Curator.');
      throw new Error(data.error || 'Forbidden');
    }

    if (!res.ok || data.success === false) {
      throw new Error(data.error || `Request failed (${res.status})`);
    }

    touchActivity();
    return data;
  }

  // ================= 15-MINUTE INACTIVITY WATCHDOG =================
  function touchActivity() {
    lastActivityAt = Date.now();
  }

  function formatCountdown(ms) {
    const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
    const mins = Math.floor(totalSeconds / 60);
    const secs = totalSeconds % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }

  function startIdleWatchdog() {
    stopIdleWatchdog();
    lastActivityAt = Date.now();

    if (!activityListenersAttached) {
      const onUserActivity = () => {
        if (adminToken) touchActivity();
      };
      ['pointerdown', 'keydown', 'scroll'].forEach(evt => {
        window.addEventListener(evt, onUserActivity, { passive: true });
      });
      activityListenersAttached = true;
    }

    idleIntervalId = setInterval(() => {
      if (!adminToken) return;
      const remaining = idleTimeoutMs - (Date.now() - lastActivityAt);
      const timerEl = document.getElementById('adminIdleCountdown');
      if (timerEl) {
        timerEl.textContent = formatCountdown(remaining);
      }
      if (remaining <= 0) {
        lockSession('timeout', 'Session locked automatically after 15 minutes of inactivity. Please re-authenticate.');
      }
    }, 1000);
  }

  function stopIdleWatchdog() {
    if (idleIntervalId) {
      clearInterval(idleIntervalId);
      idleIntervalId = null;
    }
  }

  function clearWorkspaceData() {
    state.metrics = null;
    state.orders = [];
    state.patrons = [];
    state.festiveInventory = [];
    state.catalogInventory = [];
    state.inquiries = [];
    state.auditLogs = [];
    state.firestoreAuditLogs = [];
    state.firestoreLive = false;
    state.firestoreError = '';
    state.pendingDeleteLogId = '';
    state.pendingPruneConfirm = false;
  }

  // ================= FIRESTORE AUDIT BRIDGE =================
  function inferAuditCategory(action) {
    const type = String(action || '').toUpperCase();
    if ([
      'LOGIN', 'LOGIN_ATTEMPT', 'LOGIN_SUCCESS', 'LOGOUT', 'SESSION_TIMEOUT',
      'PASSCODE_CLAIMED', 'PASSCODE_CLAIM_DENIED', 'API_ACCESS_DENIED'
    ].includes(type)) return 'AUTH';
    if (type.startsWith('ORDER_')) return 'ORDER';
    if (type.startsWith('INVENTORY_')) return 'INVENTORY';
    if (type.startsWith('INQUIRY_')) return 'INQUIRY';
    return 'SYSTEM';
  }

  function getActiveAuditEntries() {
    if (state.firestoreLive || window.VastraAdminFirebase?.isChiefCuratorSignedIn?.()) {
      return state.firestoreAuditLogs;
    }
    return (state.auditLogs || []).map(entry => ({
      id: entry.id || '',
      userEmail: entry.actorEmail || entry.userEmail || '',
      action: entry.eventType || entry.action || '',
      category: entry.category || inferAuditCategory(entry.eventType || entry.action),
      outcome: entry.outcome || 'SUCCESS',
      target: entry.target || '—',
      detail: entry.detail || '',
      source: entry.source || 'server-fallback',
      timestamp: entry.timestamp || '',
      storage: 'local'
    }));
  }

  async function logFirestoreAudit({ action, category, outcome = 'SUCCESS', target = 'Admin Console', detail = '' }) {
    const bridge = window.VastraAdminFirebase;
    if (!bridge || !bridge.isChiefCuratorSignedIn()) {
      return { persistedToFirestore: false, reason: 'LOCAL_FALLBACK' };
    }
    try {
      return await bridge.recordAuditEvent({ action, category, outcome, target, detail });
    } catch (err) {
      state.firestoreError = 'Firestore write rejected or unreachable. Check rules/network.';
      showToast('Firestore audit log write failed — see console for diagnostics.', true);
      return { persistedToFirestore: false, error: err };
    }
  }

  function startFirestoreAuditSubscription() {
    const bridge = window.VastraAdminFirebase;
    if (!bridge || !bridge.isChiefCuratorSignedIn()) {
      state.firestoreLive = false;
      return false;
    }

    const started = bridge.subscribeAuditLogs(
      (entries) => {
        state.firestoreLive = true;
        state.firestoreError = '';
        state.firestoreAuditLogs = entries;
        updateSidebarCounts();

        if (state.activeSection === 'audit' && adminToken) {
          const body = document.getElementById('adminWorkspaceBody');
          if (!body) return;
          const activeEl = document.activeElement;
          const preserveSearchFocus = activeEl && activeEl.id === 'auditSearchInput';
          const caretPos = preserveSearchFocus ? activeEl.selectionStart : null;
          renderAuditView(body);
          if (preserveSearchFocus) {
            const refocused = document.getElementById('auditSearchInput');
            if (refocused) {
              refocused.focus();
              const pos = typeof caretPos === 'number' ? caretPos : refocused.value.length;
              refocused.setSelectionRange(pos, pos);
            }
          }
        }
      },
      () => {
        state.firestoreError = 'Unable to stream audit_logs from Firestore. Falling back to server mirror.';
        state.firestoreLive = false;
        if (state.activeSection === 'audit' && adminToken) {
          const body = document.getElementById('adminWorkspaceBody');
          if (body) renderAuditView(body);
        }
      }
    );

    if (started) {
      state.firestoreLive = true;
    }
    return started;
  }

  async function lockSession(reason = 'manual', noticeMessage = '') {
    const previousToken = adminToken;
    const bridge = window.VastraAdminFirebase;

    // Persist LOGOUT or SESSION_TIMEOUT to Firestore before revoking Firebase Auth
    if (previousToken && bridge?.isChiefCuratorSignedIn?.()) {
      try {
        await Promise.race([
          bridge.recordAuditEvent({
            action: reason === 'timeout' ? 'SESSION_TIMEOUT' : 'LOGOUT',
            category: 'AUTH',
            outcome: 'SUCCESS',
            target: 'Admin Console',
            detail: reason === 'timeout'
              ? 'Admin session locked automatically after 15 minutes of inactivity.'
              : 'Chief Curator manually locked and signed out of the Atelier console.'
          }),
          new Promise(resolve => setTimeout(resolve, 2500))
        ]);
      } catch {
        // Non-blocking on sign-out
      }
    }

    if (bridge?.signOutFirebase) {
      await bridge.signOutFirebase().catch(() => {});
    }

    adminToken = '';
    adminProfile = null;
    stopIdleWatchdog();
    clearWorkspaceData();

    // Immediately destroy mounted dashboard DOM for zero leakage
    const mount = document.getElementById('adminWorkspaceMount');
    if (mount) {
      mount.innerHTML = '';
      mount.hidden = true;
    }

    if (previousToken) {
      fetch('/api/admin/auth/logout', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${previousToken}`
        },
        body: JSON.stringify({ reason })
      }).catch(() => {});
    }

    const gate = document.getElementById('adminGateContainer');
    if (gate) gate.hidden = false;

    const alertText = noticeMessage || (reason === 'manual' ? 'Atelier session locked. Re-authenticate to continue.' : '');
    const isInfo = reason === 'manual';
    renderGate(alertText, isInfo);
  }

  // ================= ZERO-LEAKAGE ACCESS GATE =================
  function renderGate(alertMessage = '', isInfo = false) {
    const gate = document.getElementById('adminGateContainer');
    const mount = document.getElementById('adminWorkspaceMount');
    if (mount) {
      mount.innerHTML = '';
      mount.hidden = true;
    }
    if (!gate) return;
    gate.hidden = false;

    const passcodeHeading = needsFirstRunClaim
      ? 'First-Run Chief Curator Passcode Setup'
      : 'Chief Curator Passcode Fallback';
    const passcodeSubtext = needsFirstRunClaim
      ? 'If Google Sign-In is unavailable in this preview frame, set a private passcode (min. 8 characters) to unlock the Chief Curator account.'
      : 'Use your server-verified Chief Curator passcode when Google Sign-In popups are restricted in an embedded frame.';
    const passcodeBtnLabel = needsFirstRunClaim
      ? 'Claim Passcode & Unlock Atelier'
      : 'Verify Passcode & Unlock';

    gate.innerHTML = `
      <div class="admin-gate__panel">
        <div class="admin-gate__brand">Vastra</div>
        <p class="admin-gate__kicker">Atelier Governance Chamber</p>
        <div class="admin-gate__rule"></div>

        <h1 class="admin-gate__title">Unauthorized Atelier Access — Restricted to Chief Curator</h1>
        <p class="admin-gate__subtitle">
          This console is exclusively whitelisted for the Vastra Chief Curator account. All access attempts and mutations are recorded in the security audit log.
        </p>

        ${alertMessage ? `
          <div class="admin-gate__alert ${isInfo ? 'admin-gate__alert--info' : ''}" role="alert">
            ${escapeHtml(alertMessage)}
          </div>
        ` : ''}

        <div class="admin-gate__gsi-wrap">
          <button type="button" id="btnFirebaseGoogleSignIn" class="btn-google-curator">
            <svg width="17" height="17" viewBox="0 0 24 24" aria-hidden="true">
              <path fill="#4285F4" d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.3h6.45a5.52 5.52 0 0 1-2.39 3.62v3h3.87c2.26-2.08 3.56-5.15 3.56-8.65z"/>
              <path fill="#34A853" d="M12 24c3.24 0 5.95-1.07 7.93-2.9l-3.87-3c-1.07.72-2.45 1.15-4.06 1.15-3.12 0-5.77-2.11-6.72-4.95H1.28v3.1A12 12 0 0 0 12 24z"/>
              <path fill="#FBBC05" d="M5.28 14.3a7.2 7.2 0 0 1 0-4.6V6.6H1.28a12 12 0 0 0 0 10.8l4-3.1z"/>
              <path fill="#EA4335" d="M12 4.75c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.94 1.19 15.23 0 12 0A12 12 0 0 0 1.28 6.6l4 3.1c.95-2.84 3.6-4.95 6.72-4.95z"/>
            </svg>
            <span>Sign in with Google · Firestore Sync</span>
          </button>
          <p class="gate-hint" style="margin:2px 0 0; text-align:center;">
            Authenticates Chief Curator via Firebase Google Sign-In and enables real-time Cloud Firestore audit persistence.
          </p>
        </div>

        <div class="admin-gate__divider"><span>Or Server-Verified Passcode</span></div>

        <p class="gate-hint">
          <strong style="color:var(--ivory); font-weight:500;">${escapeHtml(passcodeHeading)}</strong> — ${escapeHtml(passcodeSubtext)}
        </p>

        <form id="adminPasscodeForm" autocomplete="off">
          <div class="gate-field">
            <label for="adminEmailInput">Chief Curator Email</label>
            <input type="email" id="adminEmailInput" required placeholder="Enter authorized curator email" autocomplete="username">
          </div>
          <div class="gate-field">
            <label for="adminPasscodeInput">${needsFirstRunClaim ? 'Create Chief Curator Passcode (min. 8 chars)' : 'Chief Curator Passcode'}</label>
            <input type="password" id="adminPasscodeInput" required minlength="${needsFirstRunClaim ? 8 : 1}" placeholder="••••••••••••" autocomplete="${needsFirstRunClaim ? 'new-password' : 'current-password'}">
          </div>
          <div class="admin-gate__actions">
            <button type="submit" class="btn-gold" id="adminPasscodeSubmit">${escapeHtml(passcodeBtnLabel)}</button>
            <a href="/" class="btn-outline">Return to Vastra Home</a>
          </div>
        </form>
      </div>
    `;

    bindGateHandlers();
  }

  function bindGateHandlers() {
    const firebaseGoogleBtn = document.getElementById('btnFirebaseGoogleSignIn');
    if (firebaseGoogleBtn) {
      firebaseGoogleBtn.addEventListener('click', handleFirebaseGoogleSignIn);
    }

    const form = document.getElementById('adminPasscodeForm');
    if (!form) return;

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = document.getElementById('adminEmailInput')?.value?.trim() || '';
      const passcode = document.getElementById('adminPasscodeInput')?.value || '';
      const submitBtn = document.getElementById('adminPasscodeSubmit');

      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = 'Verifying on Server...';
      }

      const endpoint = needsFirstRunClaim ? '/api/admin/auth/claim' : '/api/admin/auth/passcode';
      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, passcode })
        });
        const data = await res.json().catch(() => ({ success: false, error: 'Verification failed.' }));

        if (!res.ok || !data.success) {
          if (data.needsFirstRunClaim) needsFirstRunClaim = true;
          renderGate(data.error || 'Unauthorized Atelier Access — Restricted to Chief Curator.');
          return;
        }

        needsFirstRunClaim = false;
        enterAuthenticatedWorkspace(data.token, data.admin, data.idleTimeoutMs, {
          authDetail: 'Chief Curator signed in via Server Passcode Fallback.'
        });
      } catch (err) {
        renderGate('Network error contacting authentication server.');
      }
    });
  }

  async function handleFirebaseGoogleSignIn() {
    const btn = document.getElementById('btnFirebaseGoogleSignIn');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Opening Google Sign-In...';
    }

    const bridge = window.VastraAdminFirebase;
    if (!bridge) {
      renderGate('Firebase Auth module is still loading. Please retry or use the Chief Curator Passcode fallback.');
      return;
    }

    try {
      const { idToken } = await bridge.signInWithGooglePopup();
      const res = await fetch('/api/admin/auth/firebase', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken })
      });
      const data = await res.json().catch(() => ({ success: false, error: 'Server verification failed.' }));

      if (!res.ok || !data.success) {
        await bridge.signOutFirebase().catch(() => {});
        renderGate(data.error || 'Unauthorized Atelier Access — Restricted to Chief Curator.');
        return;
      }

      await enterAuthenticatedWorkspace(data.token, data.admin, data.idleTimeoutMs, {
        recordFirestoreLogin: true,
        authDetail: 'Chief Curator signed in via Firebase Google Sign-In.'
      });
    } catch (err) {
      const code = err?.code || '';
      if (code === 'UNAUTHORIZED_CURATOR') {
        renderGate('Unauthorized Atelier Access — Restricted to Chief Curator.');
      } else if (code === 'auth/popup-blocked' || code === 'auth/cancelled-popup-request' || code === 'auth/unauthorized-domain') {
        renderGate('Google Sign-In popup was blocked in this preview frame. Use the Chief Curator Passcode fallback below.', true);
      } else if (code === 'auth/popup-closed-by-user') {
        renderGate('Google Sign-In was cancelled before completion.', true);
      } else {
        renderGate(err?.message || 'Unable to complete Firebase Google Sign-In. Use the Chief Curator Passcode fallback.');
      }
    }
  }

  // ================= AUTHENTICATED WORKSPACE MOUNT =================
  async function enterAuthenticatedWorkspace(token, admin, timeoutMs, options = {}) {
    if (!token || admin?.email?.toLowerCase() !== ALLOWED_ADMIN_EMAIL) {
      lockSession('forbidden', 'Unauthorized Atelier Access — Restricted to Chief Curator.');
      return;
    }

    adminToken = token;
    adminProfile = admin;
    idleTimeoutMs = Number(timeoutMs) || DEFAULT_IDLE_TIMEOUT_MS;

    const gate = document.getElementById('adminGateContainer');
    const mount = document.getElementById('adminWorkspaceMount');
    if (gate) {
      gate.innerHTML = '';
      gate.hidden = true;
    }
    if (mount) {
      mount.hidden = false;
      buildWorkspaceShell(mount);
    }

    startIdleWatchdog();

    // Activate Firestore real-time stream & log LOGIN if Firebase Auth is signed in
    if (window.VastraAdminFirebase?.isChiefCuratorSignedIn?.()) {
      startFirestoreAuditSubscription();
      if (options.recordFirestoreLogin !== false) {
        logFirestoreAudit({
          action: 'LOGIN',
          category: 'AUTH',
          outcome: 'GRANTED',
          target: 'Admin Console',
          detail: options.authDetail || 'Chief Curator signed in via Firebase Google Sign-In.'
        });
      }
    }

    await refreshAllData();
  }

  function buildWorkspaceShell(mount) {
    mount.innerHTML = `
      <div class="admin-shell">
        <aside class="admin-sidebar" aria-label="Atelier Admin Navigation">
          <div class="sidebar-brand">
            <a href="/" class="sidebar-brand__mark">Vastra</a>
          </div>

          <nav class="sidebar-nav" id="adminSidebarNav">
            <button type="button" class="sidebar-nav__btn is-active" data-section="orders">
              <span>Overview & Orders</span>
              <span class="sidebar-nav__count" id="navCountOrders">0</span>
            </button>
            <button type="button" class="sidebar-nav__btn" data-section="patrons">
              <span>Patrons & Sizing Vault</span>
              <span class="sidebar-nav__count" id="navCountPatrons">0</span>
            </button>
            <button type="button" class="sidebar-nav__btn" data-section="inventory">
              <span>Catalog & Inventory</span>
              <span class="sidebar-nav__count" id="navCountInventory">0</span>
            </button>
            <button type="button" class="sidebar-nav__btn" data-section="inquiries">
              <span>Bespoke Inquiries</span>
              <span class="sidebar-nav__count" id="navCountInquiries">0</span>
            </button>
            <button type="button" class="sidebar-nav__btn" data-section="audit">
              <span>Security Audit Log</span>
              <span class="sidebar-nav__count" id="navCountAudit">0</span>
            </button>
          </nav>

          <div class="sidebar-footer">
            <div class="sidebar-curator">
              <div class="sidebar-curator__name">${escapeHtml(adminProfile?.name || 'Chief Curator')}</div>
              <div class="sidebar-curator__meta">${escapeHtml(adminProfile?.email || '')}</div>
              <div class="sidebar-curator__meta">${escapeHtml(adminProfile?.authMethod || 'Verified')}</div>
            </div>
            <div class="sidebar-store-links">
              <a href="/">View Storefront</a>
              <a href="/clothing-catalog">View Clothing Catalog</a>
              <a href="/profile">View Patron Profile</a>
            </div>
          </div>
        </aside>

        <div class="admin-main-col">
          <header class="admin-topbar">
            <div class="topbar-breadcrumb">
              <span class="topbar-breadcrumb__root">Atelier Console</span>
              <span class="topbar-breadcrumb__sep" aria-hidden="true">/</span>
              <h1 class="topbar-breadcrumb__current" id="topbarViewTitle">Overview & Orders</h1>
            </div>

            <div class="topbar-controls">
              <span class="session-timer" title="Auto-locks after 15 minutes of inactivity">
                Idle Lock <strong id="adminIdleCountdown">15:00</strong>
              </span>
              <button type="button" class="btn-danger" id="btnLockSignOut">Lock / Sign Out</button>
            </div>
          </header>

          <main class="admin-workspace" id="adminWorkspaceBody">
            <div class="state-panel">
              <h2 class="state-panel__title">Loading Atelier Telemetry</h2>
              <p>Synchronizing orders, patron sizing vault, and inventory ledgers...</p>
            </div>
          </main>
        </div>
      </div>

      <!-- Ensemble Add/Edit Dialog -->
      <dialog id="inventoryDialog" class="admin-dialog" aria-labelledby="invDialogTitle">
        <div class="dialog-head">
          <h2 id="invDialogTitle">Add New Ensemble</h2>
          <button type="button" class="btn-quiet" id="closeInvDialog">Close</button>
        </div>
        <form id="inventoryForm">
          <div class="dialog-body">
            <input type="hidden" id="invMode" value="create">
            <input type="hidden" id="invOriginalId" value="">
            <div class="dialog-grid-2">
              <div class="gate-field">
                <label for="invCollection">Collection</label>
                <select id="invCollection" class="inline-select" style="width:100%;">
                  <option value="catalog">Clothing Catalog</option>
                  <option value="festive">Festive Collection (VAS-FST)</option>
                </select>
              </div>
              <div class="gate-field">
                <label for="invCode">Product Code *</label>
                <input type="text" id="invCode" required placeholder="e.g. VAS-CAT-001">
              </div>
            </div>

            <div class="gate-field">
              <label for="invName">Ensemble Title *</label>
              <input type="text" id="invName" required placeholder="e.g. Obsidian Zardozi Sherwani Ensemble">
            </div>

            <div class="dialog-grid-2">
              <div class="gate-field">
                <label for="invCategory">Category *</label>
                <input type="text" id="invCategory" required placeholder="Royal Sherwanis / Groom Couture">
              </div>
              <div class="gate-field">
                <label for="invOccasion">Occasion (Catalog)</label>
                <input type="text" id="invOccasion" placeholder="Wedding, Sangeeth, Haldi...">
              </div>
            </div>

            <div class="dialog-grid-2">
              <div class="gate-field">
                <label for="invPrice">Price (₹)</label>
                <input type="text" id="invPrice" placeholder="28500 or Price on Request (Bespoke)">
              </div>
              <div class="gate-field">
                <label for="invStock">Stock Quantity (Festive)</label>
                <input type="number" id="invStock" min="0" value="10">
              </div>
            </div>

            <div class="gate-field">
              <label for="invImage">Image URL (/catalog-images/... or https://...)</label>
              <input type="text" id="invImage" placeholder="/catalog-images/vas-wed-001.jpg">
            </div>

            <div class="gate-field">
              <label for="invFabric">Fabric & Craftsmanship</label>
              <input type="text" id="invFabric" placeholder="Pure Raw Silk with Hand-laid Zardozi">
            </div>

            <div class="gate-field">
              <label for="invDesc">Description</label>
              <textarea id="invDesc" rows="3" style="width:100%; background:var(--ink); border:1px solid var(--line); padding:10px 12px;"></textarea>
            </div>
          </div>

          <div class="dialog-foot">
            <button type="button" class="btn-quiet" id="cancelInvDialog">Cancel</button>
            <button type="submit" class="btn-gold" id="saveInvBtn">Save Ensemble</button>
          </div>
        </form>
      </dialog>

      <!-- Printable Tailoring Slip Dialog -->
      <dialog id="tailoringSlipDialog" class="admin-dialog" aria-labelledby="slipDialogTitle">
        <div class="dialog-head">
          <h2 id="slipDialogTitle">Bespoke Tailoring Slip</h2>
          <button type="button" class="btn-quiet" id="closeSlipDialog">Close</button>
        </div>
        <div class="dialog-body" id="slipPreviewBody"></div>
        <div class="dialog-foot">
          <button type="button" class="btn-quiet" id="cancelSlipDialog">Close</button>
          <button type="button" class="btn-gold" id="printSlipBtn">Print / Export PDF</button>
        </div>
      </dialog>
    `;

    // Bind navigation
    mount.querySelectorAll('#adminSidebarNav .sidebar-nav__btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const section = btn.dataset.section;
        if (!section) return;
        state.activeSection = section;
        mount.querySelectorAll('#adminSidebarNav .sidebar-nav__btn').forEach(b => b.classList.remove('is-active'));
        btn.classList.add('is-active');
        updateTopbarTitle();
        renderActiveSection();
      });
    });

    // Lock / Sign Out
    const lockBtn = document.getElementById('btnLockSignOut');
    if (lockBtn) {
      lockBtn.addEventListener('click', () => lockSession('manual'));
    }

    // Inventory Dialog handlers
    const invDialog = document.getElementById('inventoryDialog');
    const closeInv = () => invDialog?.close();
    document.getElementById('closeInvDialog')?.addEventListener('click', closeInv);
    document.getElementById('cancelInvDialog')?.addEventListener('click', closeInv);
    document.getElementById('inventoryForm')?.addEventListener('submit', handleInventoryFormSubmit);

    // Slip Dialog handlers
    const slipDialog = document.getElementById('tailoringSlipDialog');
    const closeSlip = () => slipDialog?.close();
    document.getElementById('closeSlipDialog')?.addEventListener('click', closeSlip);
    document.getElementById('cancelSlipDialog')?.addEventListener('click', closeSlip);
    document.getElementById('printSlipBtn')?.addEventListener('click', () => {
      window.print();
    });
  }

  function updateTopbarTitle() {
    const titleEl = document.getElementById('topbarViewTitle');
    if (!titleEl) return;
    const titles = {
      orders: 'Overview & Orders',
      patrons: 'Patrons & Bespoke Sizing Vault',
      inventory: 'Catalog & Inventory Manager',
      inquiries: 'Bespoke Customer Inquiries',
      audit: 'Security Audit Log'
    };
    titleEl.textContent = titles[state.activeSection] || 'Atelier Console';
  }

  async function refreshAllData() {
    try {
      const [ov, ord, pat, inv, inq, aud] = await Promise.all([
        adminFetch('/api/admin/overview'),
        adminFetch('/api/admin/orders'),
        adminFetch('/api/admin/patrons'),
        adminFetch('/api/admin/inventory'),
        adminFetch('/api/admin/inquiries'),
        adminFetch('/api/admin/audit-log')
      ]);

      state.metrics = ov.metrics;
      state.orders = ord.orders || [];
      state.patrons = pat.patrons || [];
      state.festiveInventory = inv.festive || [];
      state.catalogInventory = inv.catalog || [];
      state.inquiries = inq.inquiries || [];
      state.auditLogs = aud.logs || [];

      updateSidebarCounts();
      renderActiveSection();
    } catch (err) {
      if (adminToken) {
        showToast(err.message || 'Unable to load dashboard data.', true);
      }
    }
  }

  function updateSidebarCounts() {
    const set = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.textContent = String(val);
    };
    set('navCountOrders', state.orders.length);
    set('navCountPatrons', state.patrons.length);
    set('navCountInventory', state.festiveInventory.length + state.catalogInventory.length);
    set('navCountInquiries', state.inquiries.length);
    set('navCountAudit', getActiveAuditEntries().length);
  }

  function renderActiveSection() {
    const body = document.getElementById('adminWorkspaceBody');
    if (!body) return;

    if (state.activeSection === 'orders') {
      renderOrdersView(body);
    } else if (state.activeSection === 'patrons') {
      renderPatronsView(body);
    } else if (state.activeSection === 'inventory') {
      renderInventoryView(body);
    } else if (state.activeSection === 'inquiries') {
      renderInquiriesView(body);
    } else if (state.activeSection === 'audit') {
      renderAuditView(body);
    }
  }

  // ================= 1. OVERVIEW KPIs + ORDER MANAGEMENT =================
  function renderOrdersView(container) {
    const m = state.metrics || {
      totalRevenue: 0,
      activeTailoring: 0,
      pendingDispatches: 0,
      totalPatrons: 0,
      totalOrders: 0,
      deliveredCount: 0
    };

    const filteredOrders = state.orders.filter(order => {
      if (state.orderStageFilter !== 'all' && order.trackingStage !== state.orderStageFilter) {
        return false;
      }
      if (state.orderSearch.trim()) {
        const q = state.orderSearch.toLowerCase().trim();
        const hit =
          (order.orderId || '').toLowerCase().includes(q) ||
          (order.customerDetails?.name || '').toLowerCase().includes(q) ||
          (order.patronEmail || '').toLowerCase().includes(q) ||
          (order.customerDetails?.address || '').toLowerCase().includes(q) ||
          (order.items || []).some(it =>
            (it.name || '').toLowerCase().includes(q) || (it.code || '').toLowerCase().includes(q)
          );
        if (!hit) return false;
      }
      return true;
    });

    const stageColorClass = (stage) => {
      if (stage === 'Delivered') return 'status-text--ok';
      if (stage === 'Atelier Tailoring') return 'status-text--warn';
      if (stage === 'Dispatched') return 'status-text--gold';
      return '';
    };

    const rowsHtml = filteredOrders.map(order => {
      const itemsSummary = (order.items || []).map(it =>
        `<div>${escapeHtml(it.name)} <span style="color:var(--beige);">(${escapeHtml(it.code || 'VAS')} · Size ${escapeHtml(it.selectedSize || '40')} × ${escapeHtml(it.quantity || 1)})</span></div>`
      ).join('') || '<span style="color:var(--beige);">No ensembles listed</span>';

      const meas = order.patronMeasurements;
      const measHtml = meas
        ? `<div class="measurements-compact">
            C: ${escapeHtml(meas.chest || '—')} · W: ${escapeHtml(meas.waist || '—')}<br>
            KL: ${escapeHtml(meas.kurtaLength || '—')} · S: ${escapeHtml(meas.shoulder || '—')}<br>
            SL: ${escapeHtml(meas.sleeveLength || '—')}
           </div>`
        : '<span style="color:var(--beige); font-size:0.78rem;">Standard Sizing</span>';

      const latestHist = Array.isArray(order.stageHistory) && order.stageHistory.length
        ? order.stageHistory[order.stageHistory.length - 1]
        : null;

      const stageOptions = TRACKING_STAGES.map(st =>
        `<option value="${escapeHtml(st)}" ${order.trackingStage === st ? 'selected' : ''}>${escapeHtml(st)}</option>`
      ).join('');

      return `
        <tr data-order-row="${escapeHtml(order.orderId)}">
          <td>
            <div class="tabular" style="color:var(--champagne); font-weight:500;">${escapeHtml(order.orderId)}</div>
            <div class="meta-line">
              <span class="status-text ${stageColorClass(order.trackingStage)}">${escapeHtml(order.trackingStage)}</span>
              <span aria-hidden="true">·</span>
              <span>${escapeHtml(formatTimestamp(order.createdAt).split(' · ')[0])}</span>
            </div>
            <div style="margin-top:6px; color:var(--ivory); font-weight:500;">${escapeHtml(order.customerDetails?.name || 'Patron')}</div>
            <div style="font-size:0.76rem; color:var(--beige);">${escapeHtml(order.patronEmail || order.customerDetails?.email || '')}</div>
          </td>
          <td>
            ${itemsSummary}
            <div class="meta-line" style="margin-top:6px;">
              <span>${escapeHtml(order.paymentMethod || 'Instant UPI')}</span>
              <span aria-hidden="true">·</span>
              <span>Est. ${escapeHtml(order.estimatedDelivery || '4-6 Business Days')}</span>
            </div>
          </td>
          <td>${measHtml}</td>
          <td style="max-width:220px; color:var(--beige); font-size:0.8rem;">
            ${escapeHtml(order.customerDetails?.address || 'Address pending')}
            ${order.customerDetails?.phone ? `<div class="tabular" style="margin-top:4px; color:var(--ivory); font-size:0.74rem;">${escapeHtml(order.customerDetails.phone)}</div>` : ''}
          </td>
          <td class="num" style="color:var(--champagne); font-weight:500; white-space:nowrap;">
            ${formatINR(order.amount)}
          </td>
          <td>
            <div class="stage-controller">
              <div class="stage-controller__row">
                <select class="stage-select" data-stage-select="${escapeHtml(order.orderId)}" aria-label="Stage for ${escapeHtml(order.orderId)}">
                  ${stageOptions}
                </select>
                <button type="button" class="btn-gold" style="min-height:36px; padding:6px 12px; font-size:0.72rem;" data-save-order="${escapeHtml(order.orderId)}">Save</button>
              </div>
              <input
                type="text"
                class="stage-note-input"
                data-note-input="${escapeHtml(order.orderId)}"
                placeholder="Atelier production note for patron..."
                value="${escapeHtml(latestHist?.note || '')}"
              >
            </div>
          </td>
        </tr>
      `;
    }).join('');

    container.innerHTML = `
      <section class="kpi-strip" aria-label="Atelier Overview Metrics">
        <div class="kpi-tile">
          <div class="kpi-tile__label">Total Revenue (INR)</div>
          <div class="kpi-tile__value kpi-tile__value--gold">${formatINR(m.totalRevenue)}</div>
          <div class="kpi-tile__sub">${escapeHtml(m.totalOrders)} orders settled · ${escapeHtml(m.deliveredCount)} delivered</div>
        </div>
        <div class="kpi-tile">
          <div class="kpi-tile__label">Active Orders in Tailoring</div>
          <div class="kpi-tile__value">${escapeHtml(m.activeTailoring)}</div>
          <div class="kpi-tile__sub">Currently at master craftsperson benches</div>
        </div>
        <div class="kpi-tile">
          <div class="kpi-tile__label">Pending Dispatches</div>
          <div class="kpi-tile__value">${escapeHtml(m.pendingDispatches)}</div>
          <div class="kpi-tile__sub">Placed & tailoring awaiting courier handoff</div>
        </div>
        <div class="kpi-tile">
          <div class="kpi-tile__label">Total Registered Patrons</div>
          <div class="kpi-tile__value">${escapeHtml(m.totalPatrons)}</div>
          <div class="kpi-tile__sub">${escapeHtml(m.openInquiries || 0)} open bespoke inquiries</div>
        </div>
      </section>

      <div class="section-head">
        <div>
          <h2 class="section-head__title">Order Management & Live Stage Controller</h2>
          <p class="section-head__desc">Update stages and atelier production notes in real time; changes appear immediately on each patron's /profile tracker.</p>
        </div>
        <button type="button" class="btn-outline" id="btnRefreshOrders">Refresh Ledger</button>
      </div>

      <div class="toolbar-row">
        <div class="search-input-wrap">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
          <input type="search" id="orderSearchInput" placeholder="Search VAS-ORD, patron name, email, ensemble..." value="${escapeHtml(state.orderSearch)}">
        </div>

        <div class="segmented-bar" role="group" aria-label="Filter orders by stage">
          ${['all', ...TRACKING_STAGES].map(st => `
            <button type="button" class="segmented-btn ${state.orderStageFilter === st ? 'is-active' : ''}" data-order-stage-filter="${escapeHtml(st)}">
              ${escapeHtml(st === 'all' ? 'All Stages' : st)}
            </button>
          `).join('')}
        </div>
      </div>

      ${filteredOrders.length ? `
        <div class="table-frame">
          <table class="data-table">
            <thead>
              <tr>
                <th>Order & Patron</th>
                <th>Ensembles & Payment</th>
                <th>Custom Measurements</th>
                <th>Delivery Address</th>
                <th class="num">Total Paid</th>
                <th>Stage & Atelier Note</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      ` : `
        <div class="state-panel">
          <h3 class="state-panel__title">No Matching Orders</h3>
          <p>Adjust your search query or stage filter to inspect other atelier orders.</p>
        </div>
      `}
    `;

    // Bind controls
    const searchEl = document.getElementById('orderSearchInput');
    if (searchEl) {
      searchEl.addEventListener('input', (e) => {
        state.orderSearch = e.target.value;
        renderOrdersView(container);
        const refocused = document.getElementById('orderSearchInput');
        if (refocused) {
          refocused.focus();
          refocused.setSelectionRange(refocused.value.length, refocused.value.length);
        }
      });
    }

    container.querySelectorAll('[data-order-stage-filter]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.orderStageFilter = btn.dataset.orderStageFilter;
        renderOrdersView(container);
      });
    });

    document.getElementById('btnRefreshOrders')?.addEventListener('click', refreshAllData);

    container.querySelectorAll('[data-save-order]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const orderId = btn.dataset.saveOrder;
        const selectEl = container.querySelector(`[data-stage-select="${CSS.escape(orderId)}"]`);
        const noteEl = container.querySelector(`[data-note-input="${CSS.escape(orderId)}"]`);
        const trackingStage = selectEl?.value || 'Placed';
        const note = noteEl?.value?.trim() || '';
        const existingOrder = state.orders.find(o => o.orderId === orderId);
        const prevStage = existingOrder?.trackingStage || 'Placed';

        btn.disabled = true;
        btn.textContent = 'Saving...';
        try {
          await adminFetch(`/api/admin/orders/${encodeURIComponent(orderId)}`, {
            method: 'PATCH',
            body: JSON.stringify({ trackingStage, note })
          });
          await logFirestoreAudit({
            action: 'ORDER_STAGE_UPDATED',
            category: 'ORDER',
            outcome: 'SUCCESS',
            target: orderId,
            detail: `${prevStage} -> ${trackingStage}${note ? ' · ' + note : ''}`
          });
          showToast(`Order ${orderId} updated to ${trackingStage} and synced to Patron Profile.`);
          await refreshAllData();
        } catch (err) {
          showToast(err.message || 'Failed to update order stage.', true);
          btn.disabled = false;
          btn.textContent = 'Save';
        }
      });
    });
  }

  // ================= 2. PATRON DIRECTORY & BESPOKE SIZING VAULT =================
  function renderPatronsView(container) {
    const filtered = state.patrons.filter(p => {
      if (!state.patronSearch.trim()) return true;
      const q = state.patronSearch.toLowerCase().trim();
      return (
        (p.name || '').toLowerCase().includes(q) ||
        (p.email || '').toLowerCase().includes(q) ||
        (p.phone || '').toLowerCase().includes(q) ||
        (p.address?.city || '').toLowerCase().includes(q)
      );
    });

    const rowsHtml = filtered.map(p => {
      const addr = p.address || {};
      const fullAddr = [addr.house, addr.street, addr.city, addr.state, addr.pincode].filter(Boolean).join(', ');
      const m = p.measurements || {};
      return `
        <tr>
          <td>
            <div style="color:var(--ivory); font-weight:500;">${escapeHtml(p.name || 'Patron')}</div>
            <div class="meta-line">
              <span>${escapeHtml(p.email || '')}</span>
              <span aria-hidden="true">·</span>
              <span class="tabular">${escapeHtml(p.phone || '—')}</span>
            </div>
            <div class="meta-line">
              <span style="color:var(--champagne);">${escapeHtml(p.tier || 'Patron Club')}</span>
              <span aria-hidden="true">·</span>
              <span>Since ${escapeHtml(p.memberSince || '2026')}</span>
            </div>
          </td>
          <td style="max-width:260px; color:var(--beige);">
            ${escapeHtml(fullAddr || 'No address saved yet')}
            ${addr.landmark ? `<div style="font-size:0.75rem; color:var(--umber); margin-top:3px;">Landmark: ${escapeHtml(addr.landmark)}</div>` : ''}
          </td>
          <td>
            <div class="measurements-compact">
              Chest: ${escapeHtml(m.chest || '—')} · Waist: ${escapeHtml(m.waist || '—')}<br>
              Kurta Length: ${escapeHtml(m.kurtaLength || '—')} · Shoulder: ${escapeHtml(m.shoulder || '—')}<br>
              Sleeve Length: ${escapeHtml(m.sleeveLength || '—')}
            </div>
          </td>
          <td class="num">
            <div style="color:var(--champagne);">${formatINR(p.totalSpent || 0)}</div>
            <div style="font-size:0.74rem; color:var(--beige);">${escapeHtml(p.orderCount || 0)} orders</div>
          </td>
          <td>
            <button type="button" class="btn-outline" style="min-height:36px; padding:6px 12px; font-size:0.72rem;" data-print-slip="${escapeHtml(p.email || '')}">
              Print Tailoring Slip
            </button>
          </td>
        </tr>
      `;
    }).join('');

    container.innerHTML = `
      <div class="section-head">
        <div>
          <h2 class="section-head__title">Patron Directory & Bespoke Sizing Vault</h2>
          <p class="section-head__desc">Inspect registered patrons, verified delivery coordinates, and generate print-ready bespoke tailoring slips.</p>
        </div>
      </div>

      <div class="toolbar-row">
        <div class="search-input-wrap">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
          <input type="search" id="patronSearchInput" placeholder="Search patron name, email, phone, or city..." value="${escapeHtml(state.patronSearch)}">
        </div>
      </div>

      ${filtered.length ? `
        <div class="table-frame">
          <table class="data-table">
            <thead>
              <tr>
                <th>Patron Identity</th>
                <th>Delivery Coordinates</th>
                <th>Bespoke Measurements</th>
                <th class="num">Patronage</th>
                <th>Tailoring Slip</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      ` : `
        <div class="state-panel">
          <h3 class="state-panel__title">No Patrons Found</h3>
          <p>No registered patrons matched your search query.</p>
        </div>
      `}
    `;

    const searchEl = document.getElementById('patronSearchInput');
    if (searchEl) {
      searchEl.addEventListener('input', (e) => {
        state.patronSearch = e.target.value;
        renderPatronsView(container);
        const refocused = document.getElementById('patronSearchInput');
        if (refocused) {
          refocused.focus();
          refocused.setSelectionRange(refocused.value.length, refocused.value.length);
        }
      });
    }

    container.querySelectorAll('[data-print-slip]').forEach(btn => {
      btn.addEventListener('click', () => {
        const email = btn.dataset.printSlip;
        const patron = state.patrons.find(p => p.email === email);
        if (patron) openTailoringSlip(patron);
      });
    });
  }

  function openTailoringSlip(patron) {
    const addr = patron.address || {};
    const fullAddr = [addr.house, addr.street, addr.city, addr.state, addr.pincode].filter(Boolean).join(', ') || 'Not specified';
    const m = patron.measurements || {};
    const printedAt = formatTimestamp(new Date().toISOString());

    const slipHtml = `
      <div class="tailoring-slip">
        <div class="tailoring-slip__header">
          <div>
            <div class="tailoring-slip__brand">Vastra</div>
            <div style="font-size:0.75rem; letter-spacing:0.16em; text-transform:uppercase; margin-top:4px;">Bespoke Atelier Tailoring Specification Slip</div>
          </div>
          <div style="text-align:right; font-family:var(--mono); font-size:0.74rem;">
            <div>Slip Ref: VAS-SLIP-${escapeHtml(String(patron.uid || 'PAT').slice(-6).toUpperCase())}</div>
            <div>Issued: ${escapeHtml(printedAt)}</div>
          </div>
        </div>

        <div class="tailoring-slip__grid">
          <div>
            <div style="font-size:0.7rem; text-transform:uppercase; letter-spacing:0.12em; color:#665D4F;">Patron</div>
            <div style="font-weight:600; font-size:1rem; margin-top:2px;">${escapeHtml(patron.name || 'Patron')}</div>
            <div>${escapeHtml(patron.email || '')}</div>
            <div>${escapeHtml(patron.phone || '')}</div>
          </div>
          <div>
            <div style="font-size:0.7rem; text-transform:uppercase; letter-spacing:0.12em; color:#665D4F;">Delivery Destination</div>
            <div style="margin-top:2px;">${escapeHtml(fullAddr)}</div>
            ${addr.landmark ? `<div style="font-size:0.78rem; color:#555;">Landmark: ${escapeHtml(addr.landmark)}</div>` : ''}
          </div>
        </div>

        <div style="font-size:0.72rem; text-transform:uppercase; letter-spacing:0.14em; color:#665D4F; font-weight:600;">Recorded Bespoke Measurements</div>
        <table class="tailoring-slip__meas-table">
          <thead>
            <tr>
              <th>Chest</th>
              <th>Waist</th>
              <th>Kurta Length</th>
              <th>Shoulder Width</th>
              <th>Sleeve Length</th>
            </tr>
          </thead>
          <tbody>
            <tr class="tabular">
              <td>${escapeHtml(m.chest || '—')}</td>
              <td>${escapeHtml(m.waist || '—')}</td>
              <td>${escapeHtml(m.kurtaLength || '—')}</td>
              <td>${escapeHtml(m.shoulder || '—')}</td>
              <td>${escapeHtml(m.sleeveLength || '—')}</td>
            </tr>
          </tbody>
        </table>

        <div style="margin-top:22px; padding-top:12px; border-top:1px dashed rgba(22,20,17,0.3); display:flex; justify-content:space-between; font-size:0.76rem;">
          <span>Master Tailor Sign-off: _______________________</span>
          <span>Chief Curator Verification: ${escapeHtml(adminProfile?.email || ALLOWED_ADMIN_EMAIL)}</span>
        </div>
      </div>
    `;

    const previewEl = document.getElementById('slipPreviewBody');
    const printRoot = document.getElementById('tailoringSlipPrintRoot');
    if (previewEl) previewEl.innerHTML = slipHtml;
    if (printRoot) printRoot.innerHTML = slipHtml;

    const dialog = document.getElementById('tailoringSlipDialog');
    if (dialog) dialog.showModal();
  }

  // ================= 3. CATALOG & INVENTORY MANAGER (FESTIVE + CATALOG) =================
  function renderInventoryView(container) {
    const activeList = state.inventoryCollection === 'festive'
      ? state.festiveInventory
      : state.catalogInventory;

    const filtered = activeList.filter(item => {
      if (!state.inventorySearch.trim()) return true;
      const q = state.inventorySearch.toLowerCase().trim();
      return (
        (item.code || '').toLowerCase().includes(q) ||
        (item.name || '').toLowerCase().includes(q) ||
        (item.category || '').toLowerCase().includes(q) ||
        (item.occasion || '').toLowerCase().includes(q)
      );
    });

    const rowsHtml = filtered.map(item => {
      const safeImg = sanitizeImageUrl(item.image);
      const available = item.published !== false && item.inStock !== false && (typeof item.stock !== 'number' || item.stock > 0);
      const stockText = state.inventoryCollection === 'festive'
        ? (available ? `In Stock · ${escapeHtml(item.stock ?? 10)} units` : 'Out of Stock · Hidden')
        : (available ? 'Published · Available' : 'Hidden · Unavailable');

      return `
        <tr>
          <td style="width:68px;">
            ${safeImg
              ? `<img src="${escapeHtml(safeImg)}" alt="${escapeHtml(item.name)}" class="inv-thumb" referrerpolicy="no-referrer" onerror="this.style.display='none'; this.nextElementSibling.style.display='flex';"><div class="inv-thumb-fallback" style="display:none;">V</div>`
              : `<div class="inv-thumb-fallback">V</div>`
            }
          </td>
          <td>
            <div class="tabular" style="color:var(--champagne); font-size:0.78rem;">${escapeHtml(item.code || item.id)}</div>
            <div style="color:var(--ivory); font-weight:500; margin-top:2px;">${escapeHtml(item.name)}</div>
            <div class="meta-line">
              <span>${escapeHtml(item.category || 'Couture')}</span>
              ${item.occasion ? `<span aria-hidden="true">·</span><span>${escapeHtml(item.occasion)}</span>` : ''}
            </div>
          </td>
          <td class="num" style="color:var(--ivory); white-space:nowrap;">
            ${formatINR(item.price)}
          </td>
          <td>
            <span class="status-text ${available ? 'status-text--ok' : 'status-text--danger'}">${stockText}</span>
          </td>
          <td>
            <div style="display:flex; gap:8px; justify-content:flex-end;">
              <button type="button" class="btn-quiet" data-toggle-stock="${escapeHtml(item.id)}" data-col="${escapeHtml(state.inventoryCollection)}">
                ${available ? 'Mark Out of Stock' : 'Restore In Stock'}
              </button>
              <button type="button" class="btn-outline" style="min-height:36px; padding:6px 12px; font-size:0.72rem;" data-edit-item="${escapeHtml(item.id)}" data-col="${escapeHtml(state.inventoryCollection)}">
                Edit
              </button>
            </div>
          </td>
        </tr>
      `;
    }).join('');

    container.innerHTML = `
      <div class="section-head">
        <div>
          <h2 class="section-head__title">Catalog & Inventory Manager</h2>
          <p class="section-head__desc">Add, edit, or toggle availability for new garments. Published items appear live on /clothing-catalog.</p>
        </div>
        <button type="button" class="btn-gold" id="btnAddEnsemble">Add New Garment</button>
      </div>

      <div class="toolbar-row">
        <div class="segmented-bar" role="group" aria-label="Select collection">
          <button type="button" class="segmented-btn ${state.inventoryCollection === 'catalog' ? 'is-active' : ''}" data-inv-col="catalog">
            Clothing Catalog (${state.catalogInventory.length})
          </button>
          <button type="button" class="segmented-btn ${state.inventoryCollection === 'festive' ? 'is-active' : ''}" data-inv-col="festive">
            Festive Collection (${state.festiveInventory.length})
          </button>
        </div>

        <div class="search-input-wrap">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
          <input type="search" id="invSearchInput" placeholder="Search code, title, or category..." value="${escapeHtml(state.inventorySearch)}">
        </div>
      </div>

      ${filtered.length ? `
        <div class="table-frame">
          <table class="data-table">
            <thead>
              <tr>
                <th>Preview</th>
                <th>Code & Ensemble</th>
                <th class="num">Price (₹)</th>
                <th>Availability</th>
                <th style="text-align:right;">Actions</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      ` : `
        <div class="state-panel">
          <h3 class="state-panel__title">${activeList.length === 0 ? 'Collection Ready for New Garments' : 'No Garments Matched'}</h3>
          <p>${activeList.length === 0 ? 'All legacy items have been cleared. Click "Add New Garment" above to publish your first piece to /clothing-catalog.' : 'No items in this collection matched your search query.'}</p>
        </div>
      `}
    `;

    document.getElementById('btnAddEnsemble')?.addEventListener('click', () => {
      openInventoryModal('create', null, state.inventoryCollection);
    });

    container.querySelectorAll('[data-inv-col]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.inventoryCollection = btn.dataset.invCol;
        renderInventoryView(container);
      });
    });

    const searchEl = document.getElementById('invSearchInput');
    if (searchEl) {
      searchEl.addEventListener('input', (e) => {
        state.inventorySearch = e.target.value;
        renderInventoryView(container);
        const refocused = document.getElementById('invSearchInput');
        if (refocused) {
          refocused.focus();
          refocused.setSelectionRange(refocused.value.length, refocused.value.length);
        }
      });
    }

    container.querySelectorAll('[data-toggle-stock]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.toggleStock;
        const col = btn.dataset.col;
        btn.disabled = true;
        try {
          const data = await adminFetch(`/api/admin/inventory/${encodeURIComponent(col)}/${encodeURIComponent(id)}/availability`, {
            method: 'PATCH',
            body: JSON.stringify({})
          });
          const statusLabel = data.item?.inStock ? 'In Stock' : 'Out of Stock';
          await logFirestoreAudit({
            action: 'INVENTORY_TOGGLED',
            category: 'INVENTORY',
            outcome: 'SUCCESS',
            target: data.item?.code || id,
            detail: `Availability set to ${statusLabel} (${col === 'festive' ? 'Festive Collection' : 'Clothing Catalog'}).`
          });
          showToast(`${data.item?.code || id} marked ${statusLabel}.`);
          await refreshAllData();
        } catch (err) {
          showToast(err.message || 'Failed to toggle availability.', true);
          btn.disabled = false;
        }
      });
    });

    container.querySelectorAll('[data-edit-item]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.editItem;
        const col = btn.dataset.col;
        const sourceList = col === 'festive' ? state.festiveInventory : state.catalogInventory;
        const item = sourceList.find(it => it.id === id);
        if (item) openInventoryModal('edit', item, col);
      });
    });
  }

  function openInventoryModal(mode, item, collection) {
    const dialog = document.getElementById('inventoryDialog');
    if (!dialog) return;

    document.getElementById('invDialogTitle').textContent = mode === 'edit' ? `Edit Ensemble · ${item.code}` : 'Add New Ensemble';
    document.getElementById('invMode').value = mode;
    document.getElementById('invOriginalId').value = item?.id || '';

    const colSelect = document.getElementById('invCollection');
    colSelect.value = collection || 'festive';
    colSelect.disabled = mode === 'edit';

    document.getElementById('invCode').value = item?.code || (collection === 'festive' ? 'VAS-FST-' : 'VAS-WED-');
    document.getElementById('invName').value = item?.name || '';
    document.getElementById('invCategory').value = item?.category || (collection === 'festive' ? 'Royal Sherwanis' : 'Groom Couture');
    document.getElementById('invOccasion').value = item?.occasion || 'Wedding';
    document.getElementById('invPrice').value = item?.price ?? '';
    document.getElementById('invStock').value = item?.stock ?? 10;
    document.getElementById('invImage').value = item?.image || '/catalog-images/vas-wed-001.jpg';
    document.getElementById('invFabric').value = item?.fabric || '';
    document.getElementById('invDesc').value = item?.description || '';

    dialog.showModal();
  }

  async function handleInventoryFormSubmit(e) {
    e.preventDefault();
    const mode = document.getElementById('invMode').value;
    const originalId = document.getElementById('invOriginalId').value;
    const collectionType = document.getElementById('invCollection').value;
    const saveBtn = document.getElementById('saveInvBtn');

    const payload = {
      collectionType,
      code: document.getElementById('invCode').value.trim(),
      name: document.getElementById('invName').value.trim(),
      category: document.getElementById('invCategory').value.trim(),
      occasion: document.getElementById('invOccasion').value.trim(),
      price: document.getElementById('invPrice').value.trim(),
      stock: Number(document.getElementById('invStock').value),
      image: document.getElementById('invImage').value.trim(),
      fabric: document.getElementById('invFabric').value.trim(),
      description: document.getElementById('invDesc').value.trim()
    };

    if (payload.image && !sanitizeImageUrl(payload.image)) {
      showToast('Image URL must be a valid relative /path or https:// URL.', true);
      return;
    }

    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving...';

    try {
      if (mode === 'edit') {
        await adminFetch(`/api/admin/inventory/${encodeURIComponent(collectionType)}/${encodeURIComponent(originalId)}`, {
          method: 'PUT',
          body: JSON.stringify(payload)
        });
        await logFirestoreAudit({
          action: 'INVENTORY_UPDATED',
          category: 'INVENTORY',
          outcome: 'SUCCESS',
          target: payload.code,
          detail: `Updated ${payload.name} (${collectionType}) · ${payload.category} · ${payload.price || 'Bespoke'}`
        });
        showToast(`Updated ${payload.code} in ${collectionType === 'festive' ? 'Festive Collection' : 'Clothing Catalog'}.`);
      } else {
        await adminFetch('/api/admin/inventory', {
          method: 'POST',
          body: JSON.stringify(payload)
        });
        await logFirestoreAudit({
          action: 'INVENTORY_CREATED',
          category: 'INVENTORY',
          outcome: 'SUCCESS',
          target: payload.code,
          detail: `Created ${payload.name} (${collectionType}) · ${payload.category} · ${payload.price || 'Bespoke'}`
        });
        showToast(`Added ${payload.code} to ${collectionType === 'festive' ? 'Festive Collection' : 'Clothing Catalog'}.`);
      }

      document.getElementById('inventoryDialog')?.close();
      state.inventoryCollection = collectionType;
      await refreshAllData();
    } catch (err) {
      showToast(err.message || 'Unable to save ensemble.', true);
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = 'Save Ensemble';
    }
  }

  // ================= 4. BESPOKE CUSTOMER INQUIRIES =================
  function renderInquiriesView(container) {
    const rowsHtml = state.inquiries.map(inq => {
      const opts = INQUIRY_STATUSES.map(st =>
        `<option value="${escapeHtml(st)}" ${inq.status === st ? 'selected' : ''}>${escapeHtml(st)}</option>`
      ).join('');

      return `
        <tr>
          <td class="tabular" style="color:var(--champagne);">${escapeHtml(inq.id)}</td>
          <td>
            <div style="color:var(--ivory); font-weight:500;">${escapeHtml(inq.customerName)}</div>
            <div class="meta-line">
              <span class="tabular">${escapeHtml(inq.contactNumber || '—')}</span>
              ${inq.email ? `<span aria-hidden="true">·</span><span>${escapeHtml(inq.email)}</span>` : ''}
            </div>
          </td>
          <td>
            <div>${escapeHtml(inq.productName || 'General Inquiry')}</div>
            <div class="meta-line">
              <span class="tabular">${escapeHtml(inq.productCode || 'VAS-GEN')}</span>
              <span aria-hidden="true">·</span>
              <span>${escapeHtml(inq.requestedSize || 'Made-to-Measure')} / ${escapeHtml(inq.requestedColor || 'As Shown')}</span>
            </div>
          </td>
          <td style="max-width:260px; color:var(--beige);">${escapeHtml(inq.message || '—')}</td>
          <td class="tabular" style="color:var(--beige); white-space:nowrap;">${escapeHtml(formatTimestamp(inq.createdAt).split(' · ')[0])}</td>
          <td>
            <select class="inline-select" data-inquiry-status="${escapeHtml(inq.id)}" aria-label="Status for inquiry ${escapeHtml(inq.id)}">
              ${opts}
            </select>
          </td>
        </tr>
      `;
    }).join('');

    container.innerHTML = `
      <div class="section-head">
        <div>
          <h2 class="section-head__title">Bespoke Customer Inquiries</h2>
          <p class="section-head__desc">Private atelier requests submitted from the Clothing Catalog, restricted exclusively to Chief Curator review.</p>
        </div>
      </div>

      ${state.inquiries.length ? `
        <div class="table-frame">
          <table class="data-table">
            <thead>
              <tr>
                <th>Reference</th>
                <th>Client</th>
                <th>Requested Ensemble</th>
                <th>Notes</th>
                <th>Date</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      ` : `
        <div class="state-panel">
          <h3 class="state-panel__title">No Customer Inquiries Yet</h3>
          <p>New bespoke inquiries submitted from the catalog will appear here.</p>
        </div>
      `}
    `;

    container.querySelectorAll('[data-inquiry-status]').forEach(sel => {
      sel.addEventListener('change', async () => {
        const id = sel.dataset.inquiryStatus;
        const status = sel.value;
        try {
          await adminFetch(`/api/admin/inquiries/${encodeURIComponent(id)}`, {
            method: 'PATCH',
            body: JSON.stringify({ status })
          });
          await logFirestoreAudit({
            action: 'INQUIRY_UPDATED',
            category: 'INQUIRY',
            outcome: 'SUCCESS',
            target: id,
            detail: `Inquiry status updated to ${status}.`
          });
          showToast(`Inquiry ${id} marked ${status}.`);
          await refreshAllData();
        } catch (err) {
          showToast(err.message || 'Failed to update inquiry status.', true);
        }
      });
    });
  }

  // ================= 5. PERSISTENT FIRESTORE SECURITY AUDIT LOG =================
  function sanitizeCsvCell(raw) {
    let str = String(raw ?? '').replace(/\r\n|\r|\n/g, ' ');
    if (/^[=+\-@\t\r]/.test(str)) {
      str = "'" + str;
    }
    if (/[",]/.test(str)) {
      return '"' + str.replace(/"/g, '""') + '"';
    }
    return str;
  }

  function exportAuditLogsToCsv(entries) {
    const header = ['Timestamp', 'Action', 'Category', 'Outcome', 'User Email', 'Target', 'Detail', 'Source'];
    const lines = [header.map(sanitizeCsvCell).join(',')];
    for (const log of entries) {
      lines.push([
        log.timestamp || '',
        log.action || log.eventType || '',
        log.category || inferAuditCategory(log.action || log.eventType),
        log.outcome || '',
        log.userEmail || log.actorEmail || '',
        log.target || '',
        log.detail || '',
        log.storage === 'firestore' ? 'Firestore' : 'Local Fallback'
      ].map(sanitizeCsvCell).join(','));
    }

    const blob = new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const dateSlug = new Date().toISOString().slice(0, 10);
    link.href = url;
    link.download = `vastra-audit-log-${dateSlug}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(`Exported ${entries.length} audit ${entries.length === 1 ? 'record' : 'records'} to CSV.`);
  }

  async function connectGoogleForFirestoreSync(container) {
    const bridge = window.VastraAdminFirebase;
    if (!bridge) {
      showToast('Firebase module is not ready yet.', true);
      return;
    }

    try {
      const { idToken } = await bridge.signInWithGooglePopup();
      const res = await fetch('/api/admin/auth/firebase', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken })
      });
      const data = await res.json().catch(() => ({ success: false }));

      if (!res.ok || !data.success) {
        await bridge.signOutFirebase().catch(() => {});
        showToast(data.error || 'Unauthorized Atelier Access — Restricted to Chief Curator.', true);
        return;
      }

      adminToken = data.token;
      adminProfile = data.admin;
      startFirestoreAuditSubscription();
      await logFirestoreAudit({
        action: 'LOGIN',
        category: 'AUTH',
        outcome: 'GRANTED',
        target: 'Admin Console',
        detail: 'Connected Firebase Google Sign-In for persistent Firestore audit sync.'
      });
      showToast('Connected to Cloud Firestore. Audit log is now streaming live.');
      renderAuditView(container);
    } catch (err) {
      const code = err?.code || '';
      if (code === 'auth/popup-blocked' || code === 'auth/unauthorized-domain') {
        showToast('Google popup was blocked in this preview frame. Local audit fallback remains active.', true);
      } else if (code !== 'auth/popup-closed-by-user') {
        showToast(err?.message || 'Unable to connect Firebase Google Sign-In.', true);
      }
    }
  }

  function renderAuditView(container) {
    const isFirestoreActive = state.firestoreLive || Boolean(window.VastraAdminFirebase?.isChiefCuratorSignedIn?.());
    const allEntries = getActiveAuditEntries();

    const filtered = allEntries.filter(entry => {
      const cat = entry.category || inferAuditCategory(entry.action || entry.eventType);
      if (state.auditFilter !== 'all' && cat !== state.auditFilter) {
        return false;
      }
      if (state.auditSearch.trim()) {
        const q = state.auditSearch.toLowerCase().trim();
        const hay = [
          entry.action || entry.eventType || '',
          cat,
          entry.outcome || '',
          entry.userEmail || entry.actorEmail || '',
          entry.target || '',
          entry.detail || ''
        ].join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const outcomeClass = (outcome) => {
      if (outcome === 'GRANTED' || outcome === 'SUCCESS') return 'status-text--ok';
      if (outcome === 'DENIED' || outcome === 'ERROR') return 'status-text--danger';
      return 'status-text--warn';
    };

    const rowsHtml = filtered.map(log => {
      const actionLabel = log.action || log.eventType || 'EVENT';
      const catLabel = log.category || inferAuditCategory(actionLabel);
      const emailLabel = log.userEmail || log.actorEmail || '—';
      const canDelete = isFirestoreActive && log.storage === 'firestore' && Boolean(log.id);
      const isPendingDelete = canDelete && state.pendingDeleteLogId === log.id;

      let manageCellHtml = '<span style="color:var(--umber); font-size:0.74rem;">Local</span>';
      if (canDelete) {
        manageCellHtml = isPendingDelete
          ? `<div class="audit-row-actions">
               <button type="button" class="btn-danger btn-danger--sm" data-confirm-delete-log="${escapeHtml(log.id)}">Confirm</button>
               <button type="button" class="btn-quiet btn-quiet--sm" data-cancel-delete-log="${escapeHtml(log.id)}">Cancel</button>
             </div>`
          : `<div class="audit-row-actions">
               <button type="button" class="btn-quiet btn-quiet--sm" data-request-delete-log="${escapeHtml(log.id)}">Delete</button>
             </div>`;
      }

      return `
        <tr>
          <td class="tabular" style="white-space:nowrap; color:var(--beige); font-size:0.78rem;">
            ${escapeHtml(formatTimestamp(log.timestamp))}
          </td>
          <td>
            <div class="tabular" style="color:var(--ivory); font-size:0.78rem;">${escapeHtml(actionLabel)}</div>
            <div style="font-size:0.72rem; color:var(--umber); margin-top:2px;">${escapeHtml(catLabel)}</div>
          </td>
          <td><span class="status-text ${outcomeClass(log.outcome)}">${escapeHtml(log.outcome || 'SUCCESS')}</span></td>
          <td style="color:var(--champagne); font-size:0.8rem;">${escapeHtml(emailLabel)}</td>
          <td class="tabular" style="color:var(--beige); font-size:0.78rem;">${escapeHtml(log.target || '—')}</td>
          <td style="color:var(--beige);">${escapeHtml(log.detail || '')}</td>
          <td style="text-align:right; white-space:nowrap;">${manageCellHtml}</td>
        </tr>
      `;
    }).join('');

    const syncLineHtml = isFirestoreActive
      ? `<span class="status-text status-text--ok">Cloud Firestore Live</span><span aria-hidden="true">·</span><span>Real-time onSnapshot stream active on audit_logs</span>`
      : `<span class="status-text status-text--warn">Local Fallback Mirror</span><span aria-hidden="true">·</span><span>Sign in with Firebase Google to persist and stream from Cloud Firestore</span>`;

    const pruneControlHtml = isFirestoreActive
      ? (state.pendingPruneConfirm
          ? `<button type="button" class="btn-danger" id="btnConfirmPrune" style="min-height:40px;">Confirm Prune &gt;30d</button>
             <button type="button" class="btn-quiet" id="btnCancelPrune" style="min-height:40px;">Cancel</button>`
          : `<button type="button" class="btn-quiet" id="btnPruneAuditLogs" style="min-height:40px;">Prune &gt;30 Days</button>`)
      : '';

    container.innerHTML = `
      <div class="section-head">
        <div>
          <h2 class="section-head__title">Security Audit Log</h2>
          <p class="section-head__desc">Persistent audit ledger capturing every Chief Curator login, order stage update, inventory change, and inquiry action.</p>
          <div class="audit-sync-meta">${syncLineHtml}</div>
          ${state.firestoreError ? `<div style="margin-top:6px; font-size:0.78rem; color:var(--danger);">${escapeHtml(state.firestoreError)}</div>` : ''}
        </div>
        <div class="audit-head-actions">
          ${!isFirestoreActive ? `<button type="button" class="btn-gold" id="btnConnectFirestore">Connect Google for Firestore Sync</button>` : ''}
          <button type="button" class="btn-outline" id="btnExportAuditCsv">Export CSV</button>
          ${pruneControlHtml}
          <button type="button" class="btn-quiet" id="btnRefreshAudit" style="min-height:40px;">Refresh</button>
        </div>
      </div>

      <div class="toolbar-row">
        <div class="search-input-wrap">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
          <input type="search" id="auditSearchInput" placeholder="Search action, curator email, target, or detail..." value="${escapeHtml(state.auditSearch)}">
        </div>

        <div class="segmented-bar" role="group" aria-label="Filter audit log by category">
          <button type="button" class="segmented-btn ${state.auditFilter === 'all' ? 'is-active' : ''}" data-audit-filter="all">All Events (${allEntries.length})</button>
          <button type="button" class="segmented-btn ${state.auditFilter === 'AUTH' ? 'is-active' : ''}" data-audit-filter="AUTH">Access & Auth</button>
          <button type="button" class="segmented-btn ${state.auditFilter === 'ORDER' ? 'is-active' : ''}" data-audit-filter="ORDER">Orders</button>
          <button type="button" class="segmented-btn ${state.auditFilter === 'INVENTORY' ? 'is-active' : ''}" data-audit-filter="INVENTORY">Inventory</button>
          <button type="button" class="segmented-btn ${state.auditFilter === 'INQUIRY' ? 'is-active' : ''}" data-audit-filter="INQUIRY">Inquiries</button>
        </div>
      </div>

      ${filtered.length ? `
        <div class="table-frame">
          <table class="data-table">
            <thead>
              <tr>
                <th>Timestamp</th>
                <th>Action</th>
                <th>Outcome</th>
                <th>User Email</th>
                <th>Target</th>
                <th>Detail</th>
                <th style="text-align:right;">Retention</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      ` : `
        <div class="state-panel">
          <h3 class="state-panel__title">${allEntries.length ? 'No Matching Audit Records' : 'No Audit Entries Yet'}</h3>
          <p>${allEntries.length ? 'Try adjusting your category filter or search query.' : 'Chief Curator logins, order updates, and inventory mutations will appear chronologically in real time.'}</p>
        </div>
      `}
    `;

    // Bind controls
    document.getElementById('btnConnectFirestore')?.addEventListener('click', () => {
      connectGoogleForFirestoreSync(container);
    });

    document.getElementById('btnExportAuditCsv')?.addEventListener('click', () => {
      exportAuditLogsToCsv(filtered);
    });

    document.getElementById('btnRefreshAudit')?.addEventListener('click', async () => {
      if (isFirestoreActive) {
        startFirestoreAuditSubscription();
      }
      await refreshAllData();
    });

    document.getElementById('btnPruneAuditLogs')?.addEventListener('click', () => {
      state.pendingPruneConfirm = true;
      renderAuditView(container);
    });

    document.getElementById('btnCancelPrune')?.addEventListener('click', () => {
      state.pendingPruneConfirm = false;
      renderAuditView(container);
    });

    document.getElementById('btnConfirmPrune')?.addEventListener('click', async () => {
      const btn = document.getElementById('btnConfirmPrune');
      if (btn) {
        btn.disabled = true;
        btn.textContent = 'Pruning...';
      }
      try {
        const removed = await window.VastraAdminFirebase.pruneOldAuditLogs(state.firestoreAuditLogs, 30);
        state.pendingPruneConfirm = false;
        if (removed > 0) {
          showToast(`Pruned ${removed} audit ${removed === 1 ? 'entry' : 'entries'} older than 30 days from Firestore.`);
        } else {
          showToast('No Firestore audit entries are older than 30 days.');
        }
        renderAuditView(container);
      } catch (err) {
        state.pendingPruneConfirm = false;
        showToast(err?.message || 'Unable to prune old audit entries.', true);
        renderAuditView(container);
      }
    });

    const searchEl = document.getElementById('auditSearchInput');
    if (searchEl) {
      searchEl.addEventListener('input', (e) => {
        state.auditSearch = e.target.value;
        renderAuditView(container);
        const refocused = document.getElementById('auditSearchInput');
        if (refocused) {
          refocused.focus();
          refocused.setSelectionRange(refocused.value.length, refocused.value.length);
        }
      });
    }

    container.querySelectorAll('[data-audit-filter]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.auditFilter = btn.dataset.auditFilter;
        renderAuditView(container);
      });
    });

    container.querySelectorAll('[data-request-delete-log]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.pendingDeleteLogId = btn.dataset.requestDeleteLog;
        renderAuditView(container);
      });
    });

    container.querySelectorAll('[data-cancel-delete-log]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.pendingDeleteLogId = '';
        renderAuditView(container);
      });
    });

    container.querySelectorAll('[data-confirm-delete-log]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const logId = btn.dataset.confirmDeleteLog;
        btn.disabled = true;
        btn.textContent = 'Deleting...';
        try {
          await window.VastraAdminFirebase.deleteAuditLog(logId);
          state.pendingDeleteLogId = '';
          showToast(`Removed audit entry ${logId} from Firestore.`);
        } catch (err) {
          state.pendingDeleteLogId = '';
          showToast(err?.message || 'Failed to delete Firestore audit entry.', true);
          renderAuditView(container);
        }
      });
    });
  }

  // ================= BOOTSTRAP =================
  async function boot() {
    try {
      const res = await fetch('/api/admin/auth/status');
      const status = await res.json();
      if (status.googleClientId) googleClientId = status.googleClientId;
      needsFirstRunClaim = Boolean(status.needsFirstRunClaim);
      if (status.idleTimeoutMs) idleTimeoutMs = Number(status.idleTimeoutMs);
    } catch {
      // Fallback to gate with default status
    }

    renderGate();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
