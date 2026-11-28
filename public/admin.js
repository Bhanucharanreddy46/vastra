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
  const TAILORING_SUBSTAGES = [
    'Fabric Sourcing',
    'Pattern Cutting',
    'Hand Embroidery / Zardozi',
    'First Fitting',
    'Final Finishing & QC'
  ];
  const MASTER_ARTISANS = [
    'Unassigned',
    'Master Shafiq (Zardozi)',
    'Master Kabir (Structured Suits)',
    'Master Farhan (Handloom & Sherwanis)',
    'Master Meera (Bespoke Draping)'
  ];
  const FITTING_STATUSES = ['Not Required', 'Scheduled', 'Completed'];
  const PAYMENT_STATUSES = ['Paid in Full', '50% Advance Paid', 'Balance Due'];
  const COURIER_PARTNERS = ['Blue Dart', 'Delhivery', 'DHL Express', 'Hand Delivery'];
  const MATERIAL_UNITS = ['meters', 'spools', 'pieces', 'grams', 'rolls'];
  const INQUIRY_STATUSES = ['New', 'Contacted', 'In Fitting', 'Completed', 'Archived'];
  const DEFAULT_IDLE_TIMEOUT_MS = 15 * 60 * 1000;

  // Vastra flagship atelier jurisdiction: Andhra Pradesh (GST State Code 37)
  const VASTRA_GST_HOME_STATE = 'Andhra Pradesh';
  const VASTRA_GST_HOME_CODE = '37';
  const VASTRA_GSTIN = '37AABCV8942K1Z5';
  const INDIAN_STATES = [
    'Andhra Pradesh',
    'Telangana',
    'Karnataka',
    'Tamil Nadu',
    'Maharashtra',
    'Delhi',
    'Gujarat',
    'Rajasthan',
    'Kerala',
    'West Bengal',
    'Uttar Pradesh',
    'Madhya Pradesh',
    'Punjab',
    'Haryana',
    'Odisha',
    'Goa',
    'Other State / UT'
  ];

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
    rawMaterials: [],
    inquiries: [],
    auditLogs: [],
    firestoreAuditLogs: [],
    firestoreLive: false,
    firestoreError: '',
    orderDatePreset: 'all',
    orderDateFrom: '',
    orderDateTo: '',
    orderStageFilter: 'all',
    orderArtisanFilter: 'all',
    orderSearch: '',
    patronSearch: '',
    inventoryCollection: 'catalog',
    inventorySearch: '',
    auditFilter: 'all',
    auditSearch: '',
    pendingDeleteLogId: '',
    pendingPruneConfirm: false,
    activeInvoiceOrderId: '',
    activeInvoiceState: ''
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
    state.rawMaterials = [];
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
    if (type.startsWith('ORDER_') || type === 'INVOICE_GENERATED') return 'ORDER';
    if (type.startsWith('INVENTORY_') || type.startsWith('MATERIAL_')) return 'INVENTORY';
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

      <!-- Printable Atelier Job Card Dialog (Tailoring Floor: No Pricing / No Patron PII) -->
      <dialog id="jobCardDialog" class="admin-dialog admin-dialog--wide" aria-labelledby="jobCardDialogTitle">
        <div class="dialog-head">
          <h2 id="jobCardDialogTitle">Atelier Floor Job Card</h2>
          <button type="button" class="btn-quiet" id="closeJobCardDialog">Close</button>
        </div>
        <div class="dialog-body" id="jobCardPreviewBody"></div>
        <div class="dialog-foot">
          <button type="button" class="btn-quiet" id="cancelJobCardDialog">Close</button>
          <button type="button" class="btn-gold" id="printJobCardBtn">Print Job Card</button>
        </div>
      </dialog>

      <!-- Branded GST Tax Invoice Dialog (Andhra Pradesh Home State 37) -->
      <dialog id="gstInvoiceDialog" class="admin-dialog admin-dialog--wide" aria-labelledby="gstInvoiceDialogTitle">
        <div class="dialog-head">
          <h2 id="gstInvoiceDialogTitle">Vastra GST Tax Invoice</h2>
          <button type="button" class="btn-quiet" id="closeGstInvoiceDialog">Close</button>
        </div>
        <div class="dialog-body">
          <div class="invoice-toolbar">
            <div>
              <strong style="color:var(--champagne);">Supplier State:</strong> Andhra Pradesh (Code 37)
            </div>
            <div class="invoice-toolbar__field">
              <label for="invoicePlaceOfSupply" style="color:var(--beige);">Place of Supply:</label>
              <select id="invoicePlaceOfSupply">
                ${INDIAN_STATES.map(st => `<option value="${escapeHtml(st)}">${escapeHtml(st)}${st === VASTRA_GST_HOME_STATE ? ' (Intra-State · CGST+SGST)' : ' (Inter-State · IGST)'}</option>`).join('')}
              </select>
            </div>
          </div>
          <div id="gstInvoicePreviewBody"></div>
        </div>
        <div class="dialog-foot">
          <button type="button" class="btn-quiet" id="cancelGstInvoiceDialog">Close</button>
          <button type="button" class="btn-gold" id="printGstInvoiceBtn">Print / Save PDF Invoice</button>
        </div>
      </dialog>

      <!-- Raw Material Add/Edit Dialog -->
      <dialog id="materialDialog" class="admin-dialog" aria-labelledby="matDialogTitle">
        <div class="dialog-head">
          <h2 id="matDialogTitle">Add Raw Material</h2>
          <button type="button" class="btn-quiet" id="closeMatDialog">Close</button>
        </div>
        <form id="materialForm">
          <div class="dialog-body">
            <input type="hidden" id="matMode" value="create">
            <input type="hidden" id="matOriginalId" value="">
            <div class="dialog-grid-2">
              <div class="gate-field">
                <label for="matSku">Material SKU *</label>
                <input type="text" id="matSku" required placeholder="e.g. MAT-SLK-007">
              </div>
              <div class="gate-field">
                <label for="matCategory">Category *</label>
                <input type="text" id="matCategory" required placeholder="Silk Fabrics / Zari & Trims">
              </div>
            </div>
            <div class="gate-field">
              <label for="matName">Material Name *</label>
              <input type="text" id="matName" required placeholder="e.g. Raw Mulberry Silk (Ivory)">
            </div>
            <div class="dialog-grid-2">
              <div class="gate-field">
                <label for="matQuantity">Current Stock *</label>
                <input type="number" id="matQuantity" required min="0" step="0.5" value="20">
              </div>
              <div class="gate-field">
                <label for="matUnit">Unit *</label>
                <select id="matUnit" class="inline-select" style="width:100%;">
                  ${MATERIAL_UNITS.map(u => `<option value="${escapeHtml(u)}">${escapeHtml(u)}</option>`).join('')}
                </select>
              </div>
            </div>
            <div class="dialog-grid-2">
              <div class="gate-field">
                <label for="matThreshold">Low-Stock Alert Threshold *</label>
                <input type="number" id="matThreshold" required min="0" step="0.5" value="10">
              </div>
              <div class="gate-field">
                <label for="matSupplier">Mill / Supplier</label>
                <input type="text" id="matSupplier" placeholder="e.g. Dharmavaram Loom Collective, AP">
              </div>
            </div>
          </div>
          <div class="dialog-foot">
            <button type="button" class="btn-quiet" id="cancelMatDialog">Cancel</button>
            <button type="submit" class="btn-gold" id="saveMatBtn">Save Material</button>
          </div>
        </form>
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

    // Job Card Dialog handlers
    const jobCardDialog = document.getElementById('jobCardDialog');
    const closeJobCard = () => jobCardDialog?.close();
    document.getElementById('closeJobCardDialog')?.addEventListener('click', closeJobCard);
    document.getElementById('cancelJobCardDialog')?.addEventListener('click', closeJobCard);
    document.getElementById('printJobCardBtn')?.addEventListener('click', () => {
      window.print();
    });

    // GST Invoice Dialog handlers
    const gstDialog = document.getElementById('gstInvoiceDialog');
    const closeGst = () => gstDialog?.close();
    document.getElementById('closeGstInvoiceDialog')?.addEventListener('click', closeGst);
    document.getElementById('cancelGstInvoiceDialog')?.addEventListener('click', closeGst);
    document.getElementById('invoicePlaceOfSupply')?.addEventListener('change', (e) => {
      state.activeInvoiceState = e.target.value;
      const ord = state.orders.find(o => o.orderId === state.activeInvoiceOrderId);
      if (ord) renderGstInvoiceMarkup(ord, state.activeInvoiceState);
    });
    document.getElementById('printGstInvoiceBtn')?.addEventListener('click', () => {
      window.print();
    });

    // Raw Material Dialog handlers
    const matDialog = document.getElementById('materialDialog');
    const closeMat = () => matDialog?.close();
    document.getElementById('closeMatDialog')?.addEventListener('click', closeMat);
    document.getElementById('cancelMatDialog')?.addEventListener('click', closeMat);
    document.getElementById('materialForm')?.addEventListener('submit', handleMaterialFormSubmit);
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
      const [ov, ord, pat, inv, mat, inq, aud] = await Promise.all([
        adminFetch('/api/admin/overview'),
        adminFetch('/api/admin/orders'),
        adminFetch('/api/admin/patrons'),
        adminFetch('/api/admin/inventory'),
        adminFetch('/api/admin/materials'),
        adminFetch('/api/admin/inquiries'),
        adminFetch('/api/admin/audit-log')
      ]);

      state.metrics = ov.metrics;
      state.orders = (ord.orders || []).map(normalizeClientOrder);
      state.patrons = pat.patrons || [];
      state.festiveInventory = inv.festive || [];
      state.catalogInventory = inv.catalog || [];
      state.rawMaterials = mat.materials || [];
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

  function normalizeClientOrder(raw) {
    const amount = Math.max(0, Number(raw?.amount) || 0);
    const paymentStatus = PAYMENT_STATUSES.includes(raw?.paymentStatus) ? raw.paymentStatus : 'Paid in Full';
    let advanceAmount = typeof raw?.advanceAmount === 'number' && Number.isFinite(raw.advanceAmount)
      ? Math.min(amount, Math.max(0, Math.round(raw.advanceAmount)))
      : (paymentStatus === 'Paid in Full' ? amount : paymentStatus === '50% Advance Paid' ? Math.round(amount * 0.5) : 0);
    let balanceDue = typeof raw?.balanceDue === 'number' && Number.isFinite(raw.balanceDue)
      ? Math.min(amount, Math.max(0, Math.round(raw.balanceDue)))
      : Math.max(0, amount - advanceAmount);
    if (paymentStatus === 'Paid in Full') {
      advanceAmount = amount;
      balanceDue = 0;
    }
    return {
      ...raw,
      amount,
      trackingStage: TRACKING_STAGES.includes(raw?.trackingStage) ? raw.trackingStage : 'Placed',
      assignedArtisan: (raw?.assignedArtisan && String(raw.assignedArtisan).trim()) || 'Unassigned',
      tailoringSubStage: TAILORING_SUBSTAGES.includes(raw?.tailoringSubStage) ? raw.tailoringSubStage : 'Fabric Sourcing',
      fittingDate: raw?.fittingDate || '',
      fittingStatus: FITTING_STATUSES.includes(raw?.fittingStatus) ? raw.fittingStatus : 'Not Required',
      paymentStatus,
      advanceAmount,
      balanceDue,
      courierPartner: raw?.courierPartner || '',
      awbNumber: raw?.awbNumber || '',
      dispatchBalanceOverride: Boolean(raw?.dispatchBalanceOverride),
      invoiceNumber: raw?.invoiceNumber || ''
    };
  }

  function updateSidebarCounts() {
    const set = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.textContent = String(val);
    };
    const lowStockCount = state.rawMaterials.filter(m => Number(m.quantity) < Number(m.lowStockThreshold)).length;
    set('navCountOrders', state.orders.length);
    set('navCountPatrons', state.patrons.length);
    set(
      'navCountInventory',
      lowStockCount > 0
        ? `${state.festiveInventory.length + state.catalogInventory.length} · ${lowStockCount}!`
        : state.festiveInventory.length + state.catalogInventory.length
    );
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

  // ================= DATE FILTER & CSV EXPORT HELPERS =================
  function getDateFilteredOrders() {
    const now = new Date();
    const preset = state.orderDatePreset || 'all';
    if (preset === 'all') return state.orders;

    return state.orders.filter(order => {
      const dt = new Date(order.createdAt);
      if (Number.isNaN(dt.getTime())) return true;

      if (preset === 'this_month') {
        return dt.getFullYear() === now.getFullYear() && dt.getMonth() === now.getMonth();
      }
      if (preset === 'last_30') {
        const cutoff = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
        return dt >= cutoff && dt <= now;
      }
      if (preset === 'custom') {
        if (state.orderDateFrom) {
          const from = new Date(`${state.orderDateFrom}T00:00:00`);
          if (!Number.isNaN(from.getTime()) && dt < from) return false;
        }
        if (state.orderDateTo) {
          const to = new Date(`${state.orderDateTo}T23:59:59.999`);
          if (!Number.isNaN(to.getTime()) && dt > to) return false;
        }
        return true;
      }
      return true;
    });
  }

  function sanitizeCsvCell(value) {
    let str = String(value ?? '').replace(/\r?\n/g, ' ');
    if (/^[=+\-@\t\r]/.test(str)) {
      str = "'" + str;
    }
    if (str.includes('"') || str.includes(',')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  }

  function exportFilteredOrdersCsv(orders) {
    if (!orders.length) {
      showToast('No orders match the current filter to export.', true);
      return;
    }

    const headers = [
      'Order ID',
      'Order Date',
      'Patron Name',
      'Patron Email',
      'Stage',
      'Tailoring Sub-Stage',
      'Assigned Artisan',
      'Fitting Date',
      'Fitting Status',
      'Ensembles',
      'Order Total (INR)',
      'Payment Status',
      'Advance Paid (INR)',
      'Balance Due (INR)',
      'Courier Partner',
      'AWB Number',
      'Estimated Delivery',
      'Invoice Number'
    ];

    const rows = orders.map(o => [
      o.orderId,
      formatTimestamp(o.createdAt).split(' · ')[0],
      o.customerDetails?.name || 'Patron',
      o.patronEmail || o.customerDetails?.email || '',
      o.trackingStage,
      o.trackingStage === 'Atelier Tailoring' ? o.tailoringSubStage : '—',
      o.assignedArtisan || 'Unassigned',
      o.fittingDate || '—',
      o.fittingStatus || 'Not Required',
      (o.items || []).map(it => `${it.code || 'VAS'} ${it.name} (Sz ${it.selectedSize || '40'} x${it.quantity || 1})`).join(' | '),
      o.amount,
      o.paymentStatus,
      o.advanceAmount,
      o.balanceDue,
      o.courierPartner || '—',
      o.awbNumber || '—',
      o.estimatedDelivery || '—',
      o.invoiceNumber || '—'
    ]);

    const csv = [headers, ...rows].map(r => r.map(sanitizeCsvCell).join(',')).join('\r\n');
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const stamp = new Date().toISOString().slice(0, 10);
    link.href = url;
    link.download = `vastra-orders-${state.orderDatePreset}-${stamp}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(`Exported ${orders.length} filtered ${orders.length === 1 ? 'order' : 'orders'} to CSV.`);
  }

  // ================= PRINTABLE JOB CARD (NO PRICING / NO PATRON PII) =================
  function openJobCardModal(order) {
    const meas = order.patronMeasurements || {};
    const latestHist = Array.isArray(order.stageHistory) && order.stageHistory.length
      ? order.stageHistory[order.stageHistory.length - 1]
      : null;
    const printedAt = formatTimestamp(new Date().toISOString());

    const itemsRows = (order.items || []).map((it, idx) => `
      <tr>
        <td class="tabular">${idx + 1}</td>
        <td class="tabular">${escapeHtml(it.code || 'VAS')}</td>
        <td><strong>${escapeHtml(it.name || 'Bespoke Ensemble')}</strong></td>
        <td class="tabular">${escapeHtml(it.selectedSize || 'Custom')}</td>
        <td class="num">${escapeHtml(it.quantity || 1)}</td>
      </tr>
    `).join('') || '<tr><td colspan="5">No ensembles recorded</td></tr>';

    const html = `
      <div class="doc-sheet">
        <div class="doc-sheet__head">
          <div>
            <div class="doc-sheet__brand">Vastra</div>
            <div class="doc-sheet__kicker">Atelier Floor Production Job Card · Internal Work Order</div>
          </div>
          <div class="doc-sheet__meta">
            <div><strong>Order ID:</strong> ${escapeHtml(order.orderId)}</div>
            <div><strong>Issued:</strong> ${escapeHtml(printedAt)}</div>
            <div><strong>Est. Delivery:</strong> ${escapeHtml(order.estimatedDelivery || 'TBD')}</div>
          </div>
        </div>

        <div class="doc-sheet__grid">
          <div>
            <div class="doc-sheet__section-label">Production Assignment</div>
            <div><strong>Assigned Artisan:</strong> ${escapeHtml(order.assignedArtisan || 'Unassigned')}</div>
            <div><strong>Current Stage:</strong> ${escapeHtml(order.trackingStage)}</div>
            ${order.trackingStage === 'Atelier Tailoring' ? `<div><strong>Sub-Stage Milestone:</strong> ${escapeHtml(order.tailoringSubStage)}</div>` : ''}
          </div>
          <div>
            <div class="doc-sheet__section-label">Fitting & Trial Schedule</div>
            <div><strong>Fitting Status:</strong> ${escapeHtml(order.fittingStatus || 'Not Required')}</div>
            <div><strong>Trial Date:</strong> ${escapeHtml(order.fittingDate || 'Not Scheduled')}</div>
            <div style="font-size:0.74rem; color:#665D4F; margin-top:4px;">Pricing &amp; patron contact details intentionally omitted for workshop privacy.</div>
          </div>
        </div>

        <div class="doc-sheet__section-label">Ensembles &amp; Specifications</div>
        <table class="doc-sheet__table">
          <thead>
            <tr>
              <th style="width:42px;">#</th>
              <th style="width:120px;">SKU</th>
              <th>Ensemble Description</th>
              <th style="width:96px;">Size</th>
              <th class="num" style="width:68px;">Qty</th>
            </tr>
          </thead>
          <tbody>${itemsRows}</tbody>
        </table>

        <div class="doc-sheet__section-label">Custom Measurements Vault (C · W · KL · S · SL)</div>
        <table class="doc-sheet__table">
          <thead>
            <tr>
              <th>Chest (C)</th>
              <th>Waist (W)</th>
              <th>Kurta Length (KL)</th>
              <th>Shoulder (S)</th>
              <th>Sleeve Length (SL)</th>
            </tr>
          </thead>
          <tbody>
            <tr class="tabular">
              <td>${escapeHtml(meas.chest || 'Standard')}</td>
              <td>${escapeHtml(meas.waist || 'Standard')}</td>
              <td>${escapeHtml(meas.kurtaLength || 'Standard')}</td>
              <td>${escapeHtml(meas.shoulder || 'Standard')}</td>
              <td>${escapeHtml(meas.sleeveLength || 'Standard')}</td>
            </tr>
          </tbody>
        </table>

        <div class="doc-sheet__section-label">Atelier Notes &amp; Craftsmanship Directives</div>
        <div class="doc-sheet__note-box">
          ${escapeHtml(latestHist?.note || 'Follow master pattern tolerances and complete final steam press & QC inspection prior to garment chamber packing.')}
        </div>

        <div class="doc-sheet__foot">
          <span>Master Karigar Sign-Off: __________________________</span>
          <span>QC Inspection Sign-Off: __________________________</span>
        </div>
      </div>
    `;

    const preview = document.getElementById('jobCardPreviewBody');
    const printRoot = document.getElementById('tailoringSlipPrintRoot');
    if (preview) preview.innerHTML = html;
    if (printRoot) printRoot.innerHTML = html;

    const dialog = document.getElementById('jobCardDialog');
    if (dialog) dialog.showModal();
  }

  // ================= GST TAX INVOICE GENERATOR (ANDHRA PRADESH HOME STATE 37) =================
  function detectDeliveryState(address = '') {
    const addr = String(address || '').toLowerCase();
    if (
      addr.includes('andhra pradesh') ||
      /\b(visakhapatnam|vizag|vijayawada|tirupati|guntur|nellore|kurnool|kakinada|rajahmundry|kadapa|anantapur|ongole|eluru|amaravati|chittoor|srikakulam)\b/.test(addr) ||
      /\b5(1[5-9]|2[0-9]|3[0-5])\d{3}\b/.test(addr)
    ) {
      return 'Andhra Pradesh';
    }
    if (addr.includes('telangana') || addr.includes('hyderabad') || addr.includes('secunderabad') || /\b50\d{4}\b/.test(addr)) return 'Telangana';
    if (addr.includes('karnataka') || addr.includes('bengaluru') || addr.includes('bangalore')) return 'Karnataka';
    if (addr.includes('tamil nadu') || addr.includes('chennai')) return 'Tamil Nadu';
    if (addr.includes('maharashtra') || addr.includes('mumbai') || addr.includes('pune')) return 'Maharashtra';
    if (addr.includes('delhi') || addr.includes('new delhi')) return 'Delhi';
    if (addr.includes('gujarat') || addr.includes('ahmedabad') || addr.includes('surat')) return 'Gujarat';
    if (addr.includes('rajasthan') || addr.includes('jaipur')) return 'Rajasthan';
    if (addr.includes('kerala') || addr.includes('kochi')) return 'Kerala';
    if (addr.includes('west bengal') || addr.includes('kolkata')) return 'West Bengal';
    return 'Andhra Pradesh';
  }

  function formatINRPrecise(num) {
    const val = Number(num) || 0;
    return '₹' + val.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function renderGstInvoiceMarkup(order, placeOfSupply) {
    const isIntraState = placeOfSupply === VASTRA_GST_HOME_STATE;
    const invoiceNumber = order.invoiceNumber || `VAS-AP-2627-${String(order.orderId || '0001').replace(/[^A-Z0-9]/gi, '').slice(-4).toUpperCase()}`;
    const invoiceDate = new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
    const totalAmount = Math.max(0, Number(order.amount) || 0);
    const taxableTotal = Math.round((totalAmount / 1.12) * 100) / 100;
    const totalGst = Math.round((totalAmount - taxableTotal) * 100) / 100;
    const cgst = isIntraState ? Math.round((totalGst / 2) * 100) / 100 : 0;
    const sgst = isIntraState ? Math.round((totalGst - cgst) * 100) / 100 : 0;
    const igst = isIntraState ? 0 : totalGst;

    const items = Array.isArray(order.items) && order.items.length ? order.items : [{
      code: 'VAS-BESPOKE',
      name: 'Bespoke Couture Ensemble',
      selectedSize: 'Custom',
      quantity: 1,
      price: totalAmount
    }];

    const itemRows = items.map((it, idx) => {
      const qty = Math.max(1, Number(it.quantity) || 1);
      const grossLine = (Number(it.price) || 0) * qty;
      const taxableLine = Math.round((grossLine / 1.12) * 100) / 100;
      const gstLine = Math.round((grossLine - taxableLine) * 100) / 100;
      return `
        <tr>
          <td class="tabular">${idx + 1}</td>
          <td>
            <strong>${escapeHtml(it.name || 'Couture Ensemble')}</strong>
            <div style="font-size:0.74rem; color:#5B5346;">SKU: ${escapeHtml(it.code || 'VAS')} · Size ${escapeHtml(it.selectedSize || 'Custom')}</div>
          </td>
          <td class="tabular">6203</td>
          <td class="num">${qty}</td>
          <td class="num">${formatINRPrecise(taxableLine)}</td>
          <td class="num">${formatINRPrecise(gstLine)}</td>
          <td class="num">${formatINRPrecise(grossLine)}</td>
        </tr>
      `;
    }).join('');

    const html = `
      <div class="doc-sheet gst-invoice">
        <div class="doc-sheet__head">
          <div>
            <div class="doc-sheet__brand">Vastra</div>
            <div class="doc-sheet__kicker">Tax Invoice (Original for Recipient)</div>
            <div style="font-size:0.76rem; color:#4A4338; margin-top:6px; line-height:1.45;">
              Vastra Haute Couture &amp; Bespoke Menswear Atelier<br>
              Andhra Pradesh, India · State Code: ${VASTRA_GST_HOME_CODE}<br>
              GSTIN: <span class="tabular"><strong>${VASTRA_GSTIN}</strong></span>
            </div>
          </div>
          <div class="doc-sheet__meta">
            <div><strong>Invoice No:</strong> ${escapeHtml(invoiceNumber)}</div>
            <div><strong>Invoice Date:</strong> ${escapeHtml(invoiceDate)}</div>
            <div><strong>Order Ref:</strong> ${escapeHtml(order.orderId)}</div>
            <div><strong>Place of Supply:</strong> ${escapeHtml(placeOfSupply)}</div>
            <div><strong>Supply Type:</strong> ${isIntraState ? 'Intra-State (CGST + SGST)' : 'Inter-State (IGST)'}</div>
          </div>
        </div>

        <div class="doc-sheet__grid">
          <div>
            <div class="doc-sheet__section-label">Billed To (Patron)</div>
            <div><strong>${escapeHtml(order.customerDetails?.name || 'Valued Patron')}</strong></div>
            <div>${escapeHtml(order.customerDetails?.address || 'Address on file')}</div>
            <div class="tabular" style="font-size:0.78rem; margin-top:3px;">${escapeHtml(order.customerDetails?.phone || '')}${order.patronEmail ? ` · ${escapeHtml(order.patronEmail)}` : ''}</div>
          </div>
          <div>
            <div class="doc-sheet__section-label">Settlement &amp; Dispatch Details</div>
            <div><strong>Payment Status:</strong> ${escapeHtml(order.paymentStatus)}</div>
            <div><strong>Payment Method:</strong> ${escapeHtml(order.paymentMethod || 'Instant UPI')}</div>
            ${order.transactionId ? `<div class="tabular" style="font-size:0.76rem;">Txn Ref: ${escapeHtml(order.transactionId)}</div>` : ''}
            ${order.courierPartner || order.awbNumber ? `<div style="font-size:0.78rem; margin-top:2px;">Dispatch: ${escapeHtml(order.courierPartner || 'Courier')}${order.awbNumber ? ` · AWB ${escapeHtml(order.awbNumber)}` : ''}</div>` : ''}
          </div>
        </div>

        <table class="doc-sheet__table">
          <thead>
            <tr>
              <th style="width:36px;">#</th>
              <th>Description of Goods</th>
              <th style="width:68px;">HSN</th>
              <th class="num" style="width:48px;">Qty</th>
              <th class="num">Taxable Value</th>
              <th class="num">GST (12%)</th>
              <th class="num">Line Total</th>
            </tr>
          </thead>
          <tbody>${itemRows}</tbody>
        </table>

        <div class="gst-totals-wrap">
          <table class="gst-totals-table">
            <tbody>
              <tr>
                <td>Taxable Value (Excl. GST)</td>
                <td class="num">${formatINRPrecise(taxableTotal)}</td>
              </tr>
              ${isIntraState ? `
                <tr>
                  <td>CGST @ 6% (Andhra Pradesh)</td>
                  <td class="num">${formatINRPrecise(cgst)}</td>
                </tr>
                <tr>
                  <td>SGST @ 6% (Andhra Pradesh)</td>
                  <td class="num">${formatINRPrecise(sgst)}</td>
                </tr>
              ` : `
                <tr>
                  <td>IGST @ 12% (${escapeHtml(placeOfSupply)})</td>
                  <td class="num">${formatINRPrecise(igst)}</td>
                </tr>
              `}
              <tr class="grand-total">
                <td>Grand Total (INR · Incl. 12% GST)</td>
                <td class="num">${formatINRPrecise(totalAmount)}</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div class="doc-sheet__foot">
          <span>E. &amp; O.E. · Prices inclusive of 12% Apparel GST (HSN 6203).</span>
          <span>Authorized Signatory · Vastra Atelier (${escapeHtml(adminProfile?.email || ALLOWED_ADMIN_EMAIL)})</span>
        </div>
      </div>
    `;

    const preview = document.getElementById('gstInvoicePreviewBody');
    const printRoot = document.getElementById('tailoringSlipPrintRoot');
    if (preview) preview.innerHTML = html;
    if (printRoot) printRoot.innerHTML = html;
    return { invoiceNumber, gstMode: isIntraState ? 'CGST 6% + SGST 6%' : 'IGST 12%' };
  }

  async function openGstInvoiceModal(order) {
    const detectedState = detectDeliveryState(order.customerDetails?.address || '');
    state.activeInvoiceOrderId = order.orderId;
    state.activeInvoiceState = detectedState;

    const stateSelect = document.getElementById('invoicePlaceOfSupply');
    if (stateSelect) stateSelect.value = detectedState;

    const { gstMode } = renderGstInvoiceMarkup(order, detectedState);
    const dialog = document.getElementById('gstInvoiceDialog');
    if (dialog) dialog.showModal();

    try {
      const res = await adminFetch(`/api/admin/orders/${encodeURIComponent(order.orderId)}/invoice-audit`, {
        method: 'POST',
        body: JSON.stringify({ placeOfSupply: detectedState, gstMode })
      });
      if (res.order) {
        const idx = state.orders.findIndex(o => o.orderId === order.orderId);
        if (idx !== -1) state.orders[idx] = normalizeClientOrder(res.order);
        renderGstInvoiceMarkup(state.orders[idx] || order, detectedState);
        window.VastraAdminFirebase?.syncOrderToFirestore?.(res.order).catch(() => {});
      }
      await logFirestoreAudit({
        action: 'INVOICE_GENERATED',
        category: 'ORDER',
        outcome: 'SUCCESS',
        target: order.orderId,
        detail: `Generated GST Tax Invoice ${res.invoiceNumber || ''} · Place of Supply: ${detectedState} · ${gstMode} · Total: ${formatINR(order.amount)}`
      });
      showToast(`GST Tax Invoice ${res.invoiceNumber || ''} ready & logged to Security Audit.`);
    } catch (err) {
      showToast(err.message || 'Invoice generated locally; audit sync warning.', true);
    }
  }

  // ================= 1. OVERVIEW KPIs + ORDER MANAGEMENT =================
  function renderOrdersView(container) {
    const dateScopedOrders = getDateFilteredOrders();

    // Dynamically recalculate KPIs for active date range
    const kpiRevenue = dateScopedOrders.reduce((sum, o) => sum + (Number(o.amount) || 0), 0);
    const kpiCollected = dateScopedOrders.reduce((sum, o) => sum + (Number(o.advanceAmount) || 0), 0);
    const kpiBalanceDue = dateScopedOrders.reduce((sum, o) => sum + (Number(o.balanceDue) || 0), 0);
    const kpiActiveTailoring = dateScopedOrders.filter(o => o.trackingStage === 'Atelier Tailoring').length;
    const kpiPendingDispatches = dateScopedOrders.filter(o =>
      !o.trackingStage || o.trackingStage === 'Placed' || o.trackingStage === 'Atelier Tailoring'
    ).length;
    const kpiDelivered = dateScopedOrders.filter(o => o.trackingStage === 'Delivered').length;
    const totalPatrons = state.metrics?.totalPatrons ?? state.patrons.length;
    const openInquiries = state.metrics?.openInquiries ?? 0;

    // Build dynamic artisan filter options (preserve any custom assigned artisan names)
    const artisanSet = new Set(MASTER_ARTISANS);
    state.orders.forEach(o => {
      if (o.assignedArtisan) artisanSet.add(o.assignedArtisan);
    });
    const artisanOptionsList = Array.from(artisanSet);

    const filteredOrders = dateScopedOrders.filter(order => {
      if (state.orderStageFilter !== 'all' && order.trackingStage !== state.orderStageFilter) {
        return false;
      }
      if (state.orderArtisanFilter !== 'all' && (order.assignedArtisan || 'Unassigned') !== state.orderArtisanFilter) {
        return false;
      }
      if (state.orderSearch.trim()) {
        const q = state.orderSearch.toLowerCase().trim();
        const hit =
          (order.orderId || '').toLowerCase().includes(q) ||
          (order.customerDetails?.name || '').toLowerCase().includes(q) ||
          (order.patronEmail || '').toLowerCase().includes(q) ||
          (order.assignedArtisan || '').toLowerCase().includes(q) ||
          (order.awbNumber || '').toLowerCase().includes(q) ||
          (order.courierPartner || '').toLowerCase().includes(q) ||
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

    const paymentColorClass = (status) => {
      if (status === 'Paid in Full') return 'status-text--ok';
      if (status === '50% Advance Paid') return 'status-text--warn';
      return 'status-text--danger';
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

      const artisanOptions = artisanOptionsList.map(art =>
        `<option value="${escapeHtml(art)}" ${order.assignedArtisan === art ? 'selected' : ''}>${escapeHtml(art)}</option>`
      ).join('');

      const subStageOptions = TAILORING_SUBSTAGES.map(sub =>
        `<option value="${escapeHtml(sub)}" ${order.tailoringSubStage === sub ? 'selected' : ''}>${escapeHtml(sub)}</option>`
      ).join('');

      const fittingStatusOptions = FITTING_STATUSES.map(fs =>
        `<option value="${escapeHtml(fs)}" ${order.fittingStatus === fs ? 'selected' : ''}>${escapeHtml(fs)}</option>`
      ).join('');

      const paymentStatusOptions = PAYMENT_STATUSES.map(ps =>
        `<option value="${escapeHtml(ps)}" ${order.paymentStatus === ps ? 'selected' : ''}>${escapeHtml(ps)}</option>`
      ).join('');

      const courierOptions = [
        '<option value="">Select Courier Partner</option>',
        ...COURIER_PARTNERS.map(cp =>
          `<option value="${escapeHtml(cp)}" ${order.courierPartner === cp ? 'selected' : ''}>${escapeHtml(cp)}</option>`
        )
      ].join('');

      const isTailoring = order.trackingStage === 'Atelier Tailoring';
      const showDispatchPanel = order.trackingStage === 'Dispatched' || Boolean(order.courierPartner || order.awbNumber);
      const isSettled = order.balanceDue <= 0;
      const showBalanceWarn = order.trackingStage === 'Dispatched' && order.balanceDue > 0;

      return `
        <tr data-order-row="${escapeHtml(order.orderId)}" data-order-amount="${escapeHtml(order.amount)}">
          <td>
            <div class="tabular" style="color:var(--champagne); font-weight:500;">${escapeHtml(order.orderId)}</div>
            <div class="meta-line">
              <span class="status-text ${stageColorClass(order.trackingStage)}">${escapeHtml(order.trackingStage)}</span>
              <span aria-hidden="true">·</span>
              <span>${escapeHtml(formatTimestamp(order.createdAt).split(' · ')[0])}</span>
            </div>
            ${isTailoring ? `<div class="meta-line" style="color:var(--champagne);">${escapeHtml(order.tailoringSubStage)}</div>` : ''}
            <div style="margin-top:6px; color:var(--ivory); font-weight:500;">${escapeHtml(order.customerDetails?.name || 'Patron')}</div>
            <div style="font-size:0.75rem; color:var(--beige);">${escapeHtml(order.patronEmail || order.customerDetails?.email || '')}</div>
            <div class="meta-line" style="margin-top:5px;">
              <span>Karigar:</span>
              <span style="color:var(--ivory);">${escapeHtml(order.assignedArtisan)}</span>
            </div>
            <div class="order-row-actions">
              <button type="button" class="btn-micro" data-open-job-card="${escapeHtml(order.orderId)}" title="Print tailoring-floor Job Card (hides pricing & contact)">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg>
                <span>Print Job Card</span>
              </button>
              ${isSettled ? `
                <button type="button" class="btn-micro btn-micro--gold" data-open-gst-invoice="${escapeHtml(order.orderId)}" title="Generate branded Andhra Pradesh 12% GST Tax Invoice">
                  <span>Generate Invoice</span>
                </button>
              ` : ''}
            </div>
          </td>
          <td>
            ${itemsSummary}
            <div class="meta-line" style="margin-top:6px;">
              <span>${escapeHtml(order.paymentMethod || 'Instant UPI')}</span>
              <span aria-hidden="true">·</span>
              <span class="status-text ${paymentColorClass(order.paymentStatus)}">${escapeHtml(order.paymentStatus)}</span>
            </div>
            <div class="meta-line">
              <span>Est. ${escapeHtml(order.estimatedDelivery || '4-6 Business Days')}</span>
              ${order.fittingStatus !== 'Not Required' || order.fittingDate ? `<span aria-hidden="true">·</span><span>Fitting: ${escapeHtml(order.fittingStatus)}${order.fittingDate ? ' (' + escapeHtml(order.fittingDate) + ')' : ''}</span>` : ''}
            </div>
            ${order.courierPartner || order.awbNumber ? `
              <div class="meta-line" style="color:var(--champagne);">
                <span>${escapeHtml(order.courierPartner || 'Courier')}</span>
                ${order.awbNumber ? `<span aria-hidden="true">·</span><span class="tabular">AWB ${escapeHtml(order.awbNumber)}</span>` : ''}
              </div>
            ` : ''}
          </td>
          <td>${measHtml}</td>
          <td style="max-width:205px; color:var(--beige); font-size:0.79rem;">
            ${escapeHtml(order.customerDetails?.address || 'Address pending')}
            ${order.customerDetails?.phone ? `<div class="tabular" style="margin-top:4px; color:var(--ivory); font-size:0.74rem;">${escapeHtml(order.customerDetails.phone)}</div>` : ''}
          </td>
          <td class="num payment-cell">
            <div style="color:var(--champagne); font-weight:500; white-space:nowrap;">${formatINR(order.amount)}</div>
            <div class="payment-status-line ${paymentColorClass(order.paymentStatus)}" data-pay-label="${escapeHtml(order.orderId)}">${escapeHtml(order.paymentStatus)}</div>
            <div class="payment-breakdown" data-pay-breakdown="${escapeHtml(order.orderId)}" ${order.balanceDue > 0 ? '' : 'hidden'}>
              <div>Advance: <span style="color:var(--ivory);" data-pay-adv-text="${escapeHtml(order.orderId)}">${formatINR(order.advanceAmount)}</span></div>
              <div>Due: <span style="color:var(--danger);" data-pay-due-text="${escapeHtml(order.orderId)}">${formatINR(order.balanceDue)}</span></div>
            </div>
            <div class="payment-inline-controls">
              <select data-pay-status="${escapeHtml(order.orderId)}" aria-label="Payment status for ${escapeHtml(order.orderId)}">
                ${paymentStatusOptions}
              </select>
              <input
                type="number"
                min="0"
                max="${escapeHtml(order.amount)}"
                step="500"
                data-pay-advance="${escapeHtml(order.orderId)}"
                value="${escapeHtml(order.advanceAmount)}"
                placeholder="Advance ₹"
                aria-label="Advance paid in INR for ${escapeHtml(order.orderId)}"
                ${order.paymentStatus === 'Paid in Full' ? 'hidden' : ''}
              >
            </div>
          </td>
          <td>
            <div class="stage-controller">
              <div class="stage-controller__row">
                <select class="stage-select" data-stage-select="${escapeHtml(order.orderId)}" aria-label="Stage for ${escapeHtml(order.orderId)}">
                  ${stageOptions}
                </select>
                <button type="button" class="btn-gold" style="min-height:36px; padding:6px 12px; font-size:0.72rem;" data-save-order="${escapeHtml(order.orderId)}">Save</button>
              </div>

              <div class="order-ctrl-field">
                <label class="order-ctrl-label" for="artisan-${escapeHtml(order.orderId)}">Assigned Artisan / Karigar</label>
                <select id="artisan-${escapeHtml(order.orderId)}" class="inline-select" data-artisan-select="${escapeHtml(order.orderId)}">
                  ${artisanOptions}
                </select>
              </div>

              <div class="order-subpanel" data-substage-panel="${escapeHtml(order.orderId)}" ${isTailoring ? '' : 'hidden'}>
                <label class="order-ctrl-label" for="substage-${escapeHtml(order.orderId)}">Tailoring Sub-Stage Milestone</label>
                <select id="substage-${escapeHtml(order.orderId)}" class="inline-select" data-substage-select="${escapeHtml(order.orderId)}">
                  ${subStageOptions}
                </select>
              </div>

              <div class="order-ctrl-grid">
                <div class="order-ctrl-field">
                  <label class="order-ctrl-label" for="fitdate-${escapeHtml(order.orderId)}">Fitting / Trial Date</label>
                  <input type="date" id="fitdate-${escapeHtml(order.orderId)}" class="stage-note-input tabular" data-fitting-date="${escapeHtml(order.orderId)}" value="${escapeHtml(order.fittingDate)}">
                </div>
                <div class="order-ctrl-field">
                  <label class="order-ctrl-label" for="fitstatus-${escapeHtml(order.orderId)}">Fitting Status</label>
                  <select id="fitstatus-${escapeHtml(order.orderId)}" class="inline-select" data-fitting-status="${escapeHtml(order.orderId)}">
                    ${fittingStatusOptions}
                  </select>
                </div>
              </div>

              <div class="order-ctrl-field">
                <label class="order-ctrl-label" for="estdel-${escapeHtml(order.orderId)}">Estimated Delivery</label>
                <input type="text" id="estdel-${escapeHtml(order.orderId)}" class="stage-note-input" data-est-delivery="${escapeHtml(order.orderId)}" value="${escapeHtml(order.estimatedDelivery || '')}" placeholder="e.g. 4 Nov 2026">
              </div>

              <div class="order-subpanel order-subpanel--dispatch" data-dispatch-panel="${escapeHtml(order.orderId)}" ${showDispatchPanel ? '' : 'hidden'}>
                <div class="order-ctrl-field">
                  <label class="order-ctrl-label" for="courier-${escapeHtml(order.orderId)}">Courier Partner</label>
                  <select id="courier-${escapeHtml(order.orderId)}" class="inline-select" data-courier-select="${escapeHtml(order.orderId)}">
                    ${courierOptions}
                  </select>
                </div>
                <div class="order-ctrl-field">
                  <label class="order-ctrl-label" for="awb-${escapeHtml(order.orderId)}">AWB Tracking Number</label>
                  <input type="text" id="awb-${escapeHtml(order.orderId)}" class="stage-note-input tabular" data-awb-input="${escapeHtml(order.orderId)}" value="${escapeHtml(order.awbNumber)}" placeholder="e.g. BD-8492019482">
                </div>
              </div>

              <div class="dispatch-warn-box" data-balance-warn="${escapeHtml(order.orderId)}" ${showBalanceWarn ? '' : 'hidden'}>
                <div><strong>Balance Due Alert:</strong> <span data-balance-warn-amt="${escapeHtml(order.orderId)}">${formatINR(order.balanceDue)}</span> remains unpaid before dispatch.</div>
                <label class="dispatch-override-check">
                  <input type="checkbox" data-dispatch-override="${escapeHtml(order.orderId)}" ${order.dispatchBalanceOverride ? 'checked' : ''}>
                  <span>Chief Curator Override: authorize dispatch with unpaid balance</span>
                </label>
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

    const presetLabels = {
      all: 'All Time',
      this_month: 'This Month',
      last_30: 'Last 30 Days',
      custom: 'Custom'
    };

    container.innerHTML = `
      <div class="kpi-datebar" aria-label="KPI Date Range Filter">
        <div class="kpi-datebar__left">
          <div class="segmented-bar" role="group" aria-label="Filter KPIs and orders by date range">
            ${['all', 'this_month', 'last_30', 'custom'].map(preset => `
              <button type="button" class="segmented-btn ${state.orderDatePreset === preset ? 'is-active' : ''}" data-date-preset="${preset}">
                ${presetLabels[preset]}
              </button>
            `).join('')}
          </div>
          ${state.orderDatePreset === 'custom' ? `
            <div class="kpi-datebar__custom">
              <input type="date" id="kpiDateFrom" value="${escapeHtml(state.orderDateFrom)}" aria-label="From date">
              <span style="color:var(--beige);">to</span>
              <input type="date" id="kpiDateTo" value="${escapeHtml(state.orderDateTo)}" aria-label="To date">
            </div>
          ` : ''}
        </div>
        <div class="kpi-datebar__meta">
          Showing ${dateScopedOrders.length} of ${state.orders.length} orders · ${escapeHtml(presetLabels[state.orderDatePreset])}
        </div>
      </div>

      <section class="kpi-strip" aria-label="Atelier Overview Metrics">
        <div class="kpi-tile">
          <div class="kpi-tile__label">Total Revenue (INR)</div>
          <div class="kpi-tile__value kpi-tile__value--gold">${formatINR(kpiRevenue)}</div>
          <div class="kpi-tile__sub">${escapeHtml(dateScopedOrders.length)} orders · ${kpiBalanceDue > 0 ? `${formatINR(kpiBalanceDue)} balance due` : `${escapeHtml(kpiDelivered)} delivered · ${formatINR(kpiCollected)} collected`}</div>
        </div>
        <div class="kpi-tile">
          <div class="kpi-tile__label">Active Orders in Tailoring</div>
          <div class="kpi-tile__value">${escapeHtml(kpiActiveTailoring)}</div>
          <div class="kpi-tile__sub">Currently at master craftsperson benches</div>
        </div>
        <div class="kpi-tile">
          <div class="kpi-tile__label">Pending Dispatches</div>
          <div class="kpi-tile__value">${escapeHtml(kpiPendingDispatches)}</div>
          <div class="kpi-tile__sub">Placed &amp; tailoring awaiting courier handoff</div>
        </div>
        <div class="kpi-tile">
          <div class="kpi-tile__label">Total Registered Patrons</div>
          <div class="kpi-tile__value">${escapeHtml(totalPatrons)}</div>
          <div class="kpi-tile__sub">${escapeHtml(openInquiries)} open bespoke inquiries</div>
        </div>
      </section>

      <div class="section-head">
        <div>
          <h2 class="section-head__title">Order Management &amp; Live Atelier Workflow</h2>
          <p class="section-head__desc">Assign master karigars, track tailoring sub-stages, manage milestone balances, print Job Cards &amp; GST Invoices, and sync Courier/AWB updates to /profile.</p>
        </div>
        <div class="section-head__actions">
          <button type="button" class="btn-outline" id="btnExportOrdersCsv">Export CSV</button>
          <button type="button" class="btn-outline" id="btnRefreshOrders">Refresh Ledger</button>
        </div>
      </div>

      <div class="toolbar-row">
        <div class="search-input-wrap">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
          <input type="search" id="orderSearchInput" placeholder="Search VAS-ORD, patron, artisan, AWB, ensemble..." value="${escapeHtml(state.orderSearch)}">
        </div>

        <div class="toolbar-filters">
          <select id="orderArtisanFilterSelect" class="filter-select" aria-label="Filter orders by assigned artisan">
            <option value="all" ${state.orderArtisanFilter === 'all' ? 'selected' : ''}>All Artisans / Karigars</option>
            ${artisanOptionsList.map(art => `
              <option value="${escapeHtml(art)}" ${state.orderArtisanFilter === art ? 'selected' : ''}>${escapeHtml(art)}</option>
            `).join('')}
          </select>

          <div class="segmented-bar" role="group" aria-label="Filter orders by stage">
            ${['all', ...TRACKING_STAGES].map(st => `
              <button type="button" class="segmented-btn ${state.orderStageFilter === st ? 'is-active' : ''}" data-order-stage-filter="${escapeHtml(st)}">
                ${escapeHtml(st === 'all' ? 'All Stages' : st)}
              </button>
            `).join('')}
          </div>
        </div>
      </div>

      ${filteredOrders.length ? `
        <div class="table-frame">
          <table class="data-table">
            <thead>
              <tr>
                <th>Order &amp; Patron</th>
                <th>Ensembles &amp; Payment</th>
                <th>Custom Measurements</th>
                <th>Delivery Address</th>
                <th class="num">Total Paid</th>
                <th>Stage, Artisan &amp; Logistics</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      ` : `
        <div class="state-panel">
          <h3 class="state-panel__title">No Matching Orders</h3>
          <p>Adjust your date range, artisan filter, search query, or stage filter to inspect other atelier orders.</p>
        </div>
      `}
    `;

    // Date-range preset handlers
    container.querySelectorAll('[data-date-preset]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.orderDatePreset = btn.dataset.datePreset;
        renderOrdersView(container);
      });
    });

    document.getElementById('kpiDateFrom')?.addEventListener('change', (e) => {
      state.orderDateFrom = e.target.value;
      renderOrdersView(container);
    });
    document.getElementById('kpiDateTo')?.addEventListener('change', (e) => {
      state.orderDateTo = e.target.value;
      renderOrdersView(container);
    });

    // CSV export & refresh
    document.getElementById('btnExportOrdersCsv')?.addEventListener('click', () => {
      exportFilteredOrdersCsv(filteredOrders);
    });
    document.getElementById('btnRefreshOrders')?.addEventListener('click', refreshAllData);

    // Search, stage & artisan filter bindings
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

    document.getElementById('orderArtisanFilterSelect')?.addEventListener('change', (e) => {
      state.orderArtisanFilter = e.target.value;
      renderOrdersView(container);
    });

    container.querySelectorAll('[data-order-stage-filter]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.orderStageFilter = btn.dataset.orderStageFilter;
        renderOrdersView(container);
      });
    });

    // Live progressive UI updates per order row (Sub-stage, Courier/AWB, Payment Split, Balance Due Dispatch Warning)
    const syncRowProgressiveUI = (orderId) => {
      const escId = CSS.escape(orderId);
      const row = container.querySelector(`tr[data-order-row="${escId}"]`);
      if (!row) return;
      const amount = Math.max(0, Number(row.dataset.orderAmount) || 0);
      const stageVal = row.querySelector(`[data-stage-select="${escId}"]`)?.value || 'Placed';
      const payStatusEl = row.querySelector(`[data-pay-status="${escId}"]`);
      const payAdvEl = row.querySelector(`[data-pay-advance="${escId}"]`);
      const payBreakdownEl = row.querySelector(`[data-pay-breakdown="${escId}"]`);
      const payLabelEl = row.querySelector(`[data-pay-label="${escId}"]`);
      const payAdvTextEl = row.querySelector(`[data-pay-adv-text="${escId}"]`);
      const payDueTextEl = row.querySelector(`[data-pay-due-text="${escId}"]`);
      const subStagePanel = row.querySelector(`[data-substage-panel="${escId}"]`);
      const dispatchPanel = row.querySelector(`[data-dispatch-panel="${escId}"]`);
      const balanceWarnEl = row.querySelector(`[data-balance-warn="${escId}"]`);
      const balanceWarnAmtEl = row.querySelector(`[data-balance-warn-amt="${escId}"]`);

      const payStatus = payStatusEl?.value || 'Paid in Full';
      let advVal = Number(payAdvEl?.value);
      if (!Number.isFinite(advVal)) advVal = 0;
      if (payStatus === 'Paid in Full') {
        advVal = amount;
        if (payAdvEl) {
          payAdvEl.value = String(amount);
          payAdvEl.hidden = true;
        }
      } else {
        advVal = Math.min(amount, Math.max(0, Math.round(advVal)));
        if (payAdvEl) payAdvEl.hidden = false;
      }

      const dueVal = Math.max(0, amount - advVal);
      if (payLabelEl) {
        payLabelEl.textContent = payStatus;
        payLabelEl.className = `payment-status-line ${paymentColorClass(payStatus)}`;
      }
      if (payBreakdownEl) payBreakdownEl.hidden = dueVal <= 0;
      if (payAdvTextEl) payAdvTextEl.textContent = formatINR(advVal);
      if (payDueTextEl) payDueTextEl.textContent = formatINR(dueVal);

      if (subStagePanel) subStagePanel.hidden = stageVal !== 'Atelier Tailoring';
      if (dispatchPanel) {
        const hasCourierVal = Boolean(
          row.querySelector(`[data-courier-select="${escId}"]`)?.value ||
          row.querySelector(`[data-awb-input="${escId}"]`)?.value?.trim()
        );
        dispatchPanel.hidden = stageVal !== 'Dispatched' && !hasCourierVal;
      }
      if (balanceWarnEl) {
        balanceWarnEl.hidden = !(stageVal === 'Dispatched' && dueVal > 0);
        if (balanceWarnAmtEl) balanceWarnAmtEl.textContent = formatINR(dueVal);
      }
    };

    container.querySelectorAll('[data-stage-select]').forEach(sel => {
      sel.addEventListener('change', () => syncRowProgressiveUI(sel.dataset.stageSelect));
    });

    container.querySelectorAll('[data-pay-status]').forEach(sel => {
      sel.addEventListener('change', () => {
        const orderId = sel.dataset.payStatus;
        const escId = CSS.escape(orderId);
        const row = container.querySelector(`tr[data-order-row="${escId}"]`);
        const amount = Math.max(0, Number(row?.dataset.orderAmount) || 0);
        const advInput = row?.querySelector(`[data-pay-advance="${escId}"]`);
        if (advInput) {
          if (sel.value === 'Paid in Full') advInput.value = String(amount);
          else if (sel.value === '50% Advance Paid') advInput.value = String(Math.round(amount * 0.5));
          else if (Number(advInput.value) >= amount) advInput.value = '0';
        }
        syncRowProgressiveUI(orderId);
      });
    });

    container.querySelectorAll('[data-pay-advance]').forEach(inp => {
      inp.addEventListener('input', () => syncRowProgressiveUI(inp.dataset.payAdvance));
    });

    // Job Card & GST Invoice buttons
    container.querySelectorAll('[data-open-job-card]').forEach(btn => {
      btn.addEventListener('click', () => {
        const ord = state.orders.find(o => o.orderId === btn.dataset.openJobCard);
        if (ord) openJobCardModal(ord);
      });
    });

    container.querySelectorAll('[data-open-gst-invoice]').forEach(btn => {
      btn.addEventListener('click', () => {
        const ord = state.orders.find(o => o.orderId === btn.dataset.openGstInvoice);
        if (ord) openGstInvoiceModal(ord);
      });
    });

    // Save Order handler
    container.querySelectorAll('[data-save-order]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const orderId = btn.dataset.saveOrder;
        const escId = CSS.escape(orderId);
        const row = container.querySelector(`tr[data-order-row="${escId}"]`);
        const existingOrder = state.orders.find(o => o.orderId === orderId);
        const prevStage = existingOrder?.trackingStage || 'Placed';
        const prevArtisan = existingOrder?.assignedArtisan || 'Unassigned';
        const amount = Math.max(0, Number(existingOrder?.amount) || 0);

        const trackingStage = row?.querySelector(`[data-stage-select="${escId}"]`)?.value || 'Placed';
        const assignedArtisan = row?.querySelector(`[data-artisan-select="${escId}"]`)?.value || 'Unassigned';
        const tailoringSubStage = row?.querySelector(`[data-substage-select="${escId}"]`)?.value || 'Fabric Sourcing';
        const fittingDate = row?.querySelector(`[data-fitting-date="${escId}"]`)?.value || '';
        const fittingStatus = row?.querySelector(`[data-fitting-status="${escId}"]`)?.value || 'Not Required';
        const estimatedDelivery = row?.querySelector(`[data-est-delivery="${escId}"]`)?.value?.trim() || '';
        const paymentStatus = row?.querySelector(`[data-pay-status="${escId}"]`)?.value || 'Paid in Full';
        const advanceInputVal = Number(row?.querySelector(`[data-pay-advance="${escId}"]`)?.value);
        const advanceAmount = paymentStatus === 'Paid in Full'
          ? amount
          : (Number.isFinite(advanceInputVal) ? Math.min(amount, Math.max(0, Math.round(advanceInputVal))) : 0);
        const balanceDue = Math.max(0, amount - advanceAmount);
        const courierPartner = row?.querySelector(`[data-courier-select="${escId}"]`)?.value || '';
        const awbNumber = row?.querySelector(`[data-awb-input="${escId}"]`)?.value?.trim() || '';
        const dispatchBalanceOverride = Boolean(row?.querySelector(`[data-dispatch-override="${escId}"]`)?.checked);
        const note = row?.querySelector(`[data-note-input="${escId}"]`)?.value?.trim() || '';

        if (trackingStage === 'Dispatched' && balanceDue > 0 && !dispatchBalanceOverride) {
          showToast(`Balance Due (${formatINR(balanceDue)}) — confirm Chief Curator Override to dispatch.`, true);
          syncRowProgressiveUI(orderId);
          return;
        }

        btn.disabled = true;
        btn.textContent = 'Saving...';
        try {
          const res = await adminFetch(`/api/admin/orders/${encodeURIComponent(orderId)}`, {
            method: 'PATCH',
            body: JSON.stringify({
              trackingStage,
              assignedArtisan,
              tailoringSubStage,
              fittingDate,
              fittingStatus,
              estimatedDelivery,
              paymentStatus,
              advanceAmount,
              courierPartner,
              awbNumber,
              dispatchBalanceOverride,
              note
            })
          });

          // Mirror order to Firestore when signed in via Firebase Google Sign-In
          if (res.order) {
            window.VastraAdminFirebase?.syncOrderToFirestore?.(res.order).catch(() => {});
          }

          if (assignedArtisan !== prevArtisan) {
            await logFirestoreAudit({
              action: 'ORDER_ARTISAN_ASSIGNED',
              category: 'ORDER',
              outcome: 'SUCCESS',
              target: orderId,
              detail: `Artisan assigned: ${prevArtisan} -> ${assignedArtisan}`
            });
          }

          if (res.dispatchOverrideUsed) {
            await logFirestoreAudit({
              action: 'ORDER_DISPATCH_OVERRIDE',
              category: 'ORDER',
              outcome: 'GRANTED',
              target: orderId,
              detail: `Chief Curator overrode unpaid balance (${formatINR(balanceDue)} due) to dispatch via ${courierPartner || 'Courier TBD'}${awbNumber ? ' · AWB ' + awbNumber : ''}.`
            });
          }

          await logFirestoreAudit({
            action: 'ORDER_STAGE_UPDATED',
            category: 'ORDER',
            outcome: 'SUCCESS',
            target: orderId,
            detail: `${prevStage} -> ${trackingStage}${trackingStage === 'Atelier Tailoring' ? ' (' + tailoringSubStage + ')' : ''}${courierPartner || awbNumber ? ' · ' + (courierPartner || 'Courier') + (awbNumber ? ' ' + awbNumber : '') : ''}${note ? ' · ' + note : ''}`
          });

          showToast(`Order ${orderId} saved & synced to Patron Profile.`);
          await refreshAllData();
        } catch (err) {
          showToast(err.message || 'Failed to update order.', true);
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

  // ================= 3. CATALOG, INVENTORY & RAW MATERIALS MANAGER =================
  function renderInventoryView(container) {
    const isMaterialsTab = state.inventoryCollection === 'materials';
    const lowStockMaterials = state.rawMaterials.filter(m => Number(m.quantity) < Number(m.lowStockThreshold));

    if (isMaterialsTab) {
      const filteredMats = state.rawMaterials.filter(m => {
        if (!state.inventorySearch.trim()) return true;
        const q = state.inventorySearch.toLowerCase().trim();
        return (
          (m.sku || '').toLowerCase().includes(q) ||
          (m.name || '').toLowerCase().includes(q) ||
          (m.category || '').toLowerCase().includes(q) ||
          (m.supplier || '').toLowerCase().includes(q)
        );
      });

      const matRows = filteredMats.map(m => {
        const isLow = Number(m.quantity) < Number(m.lowStockThreshold);
        return `
          <tr>
            <td class="tabular" style="color:var(--champagne);">${escapeHtml(m.sku)}</td>
            <td>
              <div style="color:var(--ivory); font-weight:500;">${escapeHtml(m.name)}</div>
              <div class="meta-line">
                <span>${escapeHtml(m.category)}</span>
                ${m.supplier ? `<span aria-hidden="true">·</span><span>${escapeHtml(m.supplier)}</span>` : ''}
              </div>
            </td>
            <td class="num" style="color:${isLow ? 'var(--danger)' : 'var(--ivory)'}; font-weight:500;">
              ${escapeHtml(m.quantity)} ${escapeHtml(m.unit)}
            </td>
            <td class="num" style="color:var(--beige);">
              &lt; ${escapeHtml(m.lowStockThreshold)} ${escapeHtml(m.unit)}
            </td>
            <td>
              <span class="status-text ${isLow ? 'status-text--danger' : 'status-text--ok'}">
                ${isLow ? 'Low Stock · Reorder Needed' : 'Healthy Stock'}
              </span>
            </td>
            <td>
              <div class="qty-stepper">
                <button type="button" class="qty-btn" data-mat-adjust="${escapeHtml(m.id)}" data-delta="-5" title="Deduct 5">-5</button>
                <button type="button" class="qty-btn" data-mat-adjust="${escapeHtml(m.id)}" data-delta="-1" title="Deduct 1">-1</button>
                <button type="button" class="qty-btn" data-mat-adjust="${escapeHtml(m.id)}" data-delta="1" title="Add 1">+1</button>
                <button type="button" class="qty-btn" data-mat-adjust="${escapeHtml(m.id)}" data-delta="5" title="Add 5">+5</button>
                <button type="button" class="btn-outline" style="min-height:30px; padding:4px 10px; font-size:0.7rem;" data-edit-material="${escapeHtml(m.id)}">Edit</button>
              </div>
            </td>
          </tr>
        `;
      }).join('');

      container.innerHTML = `
        <div class="section-head">
          <div>
            <h2 class="section-head__title">Catalog, Inventory &amp; Raw Materials</h2>
            <p class="section-head__desc">Track meters and spools of core atelier fabrics, velvets, and pure zari with automatic low-stock threshold alerts.</p>
          </div>
          <button type="button" class="btn-gold" id="btnAddRawMaterial">Add Raw Material</button>
        </div>

        <div class="toolbar-row">
          <div class="segmented-bar" role="group" aria-label="Select inventory tab">
            <button type="button" class="segmented-btn" data-inv-col="catalog">
              Clothing Catalog (${state.catalogInventory.length})
            </button>
            <button type="button" class="segmented-btn" data-inv-col="festive">
              Festive Collection (${state.festiveInventory.length})
            </button>
            <button type="button" class="segmented-btn is-active" data-inv-col="materials">
              Raw Materials &amp; Fabrics (${state.rawMaterials.length})${lowStockMaterials.length ? ` · ${lowStockMaterials.length} Low` : ''}
            </button>
          </div>

          <div class="search-input-wrap">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
            <input type="search" id="invSearchInput" placeholder="Search silk, velvet, zari, SKU, or supplier..." value="${escapeHtml(state.inventorySearch)}">
          </div>
        </div>

        ${lowStockMaterials.length ? `
          <div class="materials-alert-banner" role="status">
            <div>
              <strong>Low-Stock Alert (${lowStockMaterials.length}):</strong>
              ${lowStockMaterials.map(m => `${escapeHtml(m.name)} (${escapeHtml(m.quantity)} ${escapeHtml(m.unit)})`).join(' · ')}
            </div>
            <span class="tabular" style="font-size:0.74rem;">Below reorder threshold</span>
          </div>
        ` : ''}

        ${filteredMats.length ? `
          <div class="table-frame">
            <table class="data-table">
              <thead>
                <tr>
                  <th>SKU</th>
                  <th>Material &amp; Supplier</th>
                  <th class="num">On Hand</th>
                  <th class="num">Threshold</th>
                  <th>Stock Status</th>
                  <th style="text-align:right;">Quick Adjust &amp; Edit</th>
                </tr>
              </thead>
              <tbody>${matRows}</tbody>
            </table>
          </div>
        ` : `
          <div class="state-panel">
            <h3 class="state-panel__title">No Raw Materials Matched</h3>
            <p>Adjust your search query or click "Add Raw Material" to log a new fabric or zari stock item.</p>
          </div>
        `}
      `;

      document.getElementById('btnAddRawMaterial')?.addEventListener('click', () => {
        openMaterialModal('create', null);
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

      container.querySelectorAll('[data-mat-adjust]').forEach(btn => {
        btn.addEventListener('click', async () => {
          const id = btn.dataset.matAdjust;
          const delta = Number(btn.dataset.delta);
          btn.disabled = true;
          try {
            const res = await adminFetch(`/api/admin/materials/${encodeURIComponent(id)}/adjust`, {
              method: 'PATCH',
              body: JSON.stringify({ delta })
            });
            if (res.material) {
              window.VastraAdminFirebase?.syncRawMaterialToFirestore?.(res.material).catch(() => {});
              await logFirestoreAudit({
                action: 'MATERIAL_UPDATED',
                category: 'INVENTORY',
                outcome: 'SUCCESS',
                target: res.material.sku || id,
                detail: `Adjusted "${res.material.name}" (${delta >= 0 ? '+' : ''}${delta} ${res.material.unit}) -> ${res.material.quantity} ${res.material.unit}`
              });
              showToast(`${res.material.name}: ${res.material.quantity} ${res.material.unit} on hand.`);
            }
            await refreshAllData();
          } catch (err) {
            showToast(err.message || 'Unable to adjust stock.', true);
            btn.disabled = false;
          }
        });
      });

      container.querySelectorAll('[data-edit-material]').forEach(btn => {
        btn.addEventListener('click', () => {
          const mat = state.rawMaterials.find(m => m.id === btn.dataset.editMaterial);
          if (mat) openMaterialModal('edit', mat);
        });
      });
      return;
    }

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
          <h2 class="section-head__title">Catalog, Inventory &amp; Raw Materials</h2>
          <p class="section-head__desc">Add, edit, or toggle availability for garments, or switch to Raw Materials &amp; Fabrics to track fabric and zari stock alerts.</p>
        </div>
        <button type="button" class="btn-gold" id="btnAddEnsemble">Add New Garment</button>
      </div>

      <div class="toolbar-row">
        <div class="segmented-bar" role="group" aria-label="Select inventory tab">
          <button type="button" class="segmented-btn ${state.inventoryCollection === 'catalog' ? 'is-active' : ''}" data-inv-col="catalog">
            Clothing Catalog (${state.catalogInventory.length})
          </button>
          <button type="button" class="segmented-btn ${state.inventoryCollection === 'festive' ? 'is-active' : ''}" data-inv-col="festive">
            Festive Collection (${state.festiveInventory.length})
          </button>
          <button type="button" class="segmented-btn" data-inv-col="materials">
            Raw Materials &amp; Fabrics (${state.rawMaterials.length})${lowStockMaterials.length ? `<span class="alert-count-dot">· ${lowStockMaterials.length} Low</span>` : ''}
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
                <th>Code &amp; Ensemble</th>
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

  function openMaterialModal(mode, material) {
    const dialog = document.getElementById('materialDialog');
    if (!dialog) return;

    document.getElementById('matDialogTitle').textContent = mode === 'edit' ? `Edit Material · ${material.sku}` : 'Add Raw Material';
    document.getElementById('matMode').value = mode;
    document.getElementById('matOriginalId').value = material?.id || '';
    document.getElementById('matSku').value = material?.sku || 'MAT-SLK-';
    document.getElementById('matCategory').value = material?.category || 'Silk Fabrics';
    document.getElementById('matName').value = material?.name || '';
    document.getElementById('matQuantity').value = material?.quantity ?? 20;
    document.getElementById('matUnit').value = material?.unit || 'meters';
    document.getElementById('matThreshold').value = material?.lowStockThreshold ?? 10;
    document.getElementById('matSupplier').value = material?.supplier || '';

    dialog.showModal();
  }

  async function handleMaterialFormSubmit(e) {
    e.preventDefault();
    const mode = document.getElementById('matMode').value;
    const originalId = document.getElementById('matOriginalId').value;
    const saveBtn = document.getElementById('saveMatBtn');

    const payload = {
      sku: document.getElementById('matSku').value.trim(),
      category: document.getElementById('matCategory').value.trim(),
      name: document.getElementById('matName').value.trim(),
      quantity: Number(document.getElementById('matQuantity').value),
      unit: document.getElementById('matUnit').value,
      lowStockThreshold: Number(document.getElementById('matThreshold').value),
      supplier: document.getElementById('matSupplier').value.trim()
    };

    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving...';

    try {
      let res;
      if (mode === 'edit') {
        res = await adminFetch(`/api/admin/materials/${encodeURIComponent(originalId)}`, {
          method: 'PUT',
          body: JSON.stringify(payload)
        });
        await logFirestoreAudit({
          action: 'MATERIAL_UPDATED',
          category: 'INVENTORY',
          outcome: 'SUCCESS',
          target: res.material?.sku || payload.sku,
          detail: `Updated raw material "${payload.name}" (${payload.quantity} ${payload.unit}, alert < ${payload.lowStockThreshold})`
        });
        showToast(`Updated ${payload.name}.`);
      } else {
        res = await adminFetch('/api/admin/materials', {
          method: 'POST',
          body: JSON.stringify(payload)
        });
        await logFirestoreAudit({
          action: 'MATERIAL_CREATED',
          category: 'INVENTORY',
          outcome: 'SUCCESS',
          target: res.material?.sku || payload.sku,
          detail: `Added raw material "${payload.name}" (${payload.quantity} ${payload.unit}, alert < ${payload.lowStockThreshold})`
        });
        showToast(`Added ${payload.name} to Raw Materials.`);
      }

      if (res?.material) {
        window.VastraAdminFirebase?.syncRawMaterialToFirestore?.(res.material).catch(() => {});
      }

      document.getElementById('materialDialog')?.close();
      state.inventoryCollection = 'materials';
      await refreshAllData();
    } catch (err) {
      showToast(err.message || 'Unable to save raw material.', true);
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = 'Save Material';
    }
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

    // If Chief Curator is already verified via Firebase Google Sign-In, verify live ID token server-side
    try {
      const bridge = window.VastraAdminFirebase;
      if (bridge && typeof bridge.getVerifiedIdToken === 'function') {
        const idToken = await bridge.getVerifiedIdToken();
        if (idToken) {
          const authRes = await fetch('/api/admin/auth/firebase', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ idToken })
          });
          const data = await authRes.json().catch(() => null);
          if (authRes.ok && data?.success && data.token && data.admin) {
            await enterAuthenticatedWorkspace(data.token, data.admin, data.idleTimeoutMs, {
              recordFirestoreLogin: true,
              authDetail: 'Chief Curator verified automatically from active Firebase Google Sign-In session.'
            });
            return;
          }
        }
      }
    } catch {
      // Fall through cleanly to the zero-leakage access gate
    }

    renderGate();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
