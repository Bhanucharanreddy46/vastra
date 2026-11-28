/**
 * VASTRA ATELIER ADMIN — FIREBASE AUTH & PERSISTENT FIRESTORE AUDIT LOG ENGINE
 * Uses Firebase v11 modular SDK targeting the provisioned database from firebase-applet-config.json.
 * Enforces startup testConnection(), structured handleFirestoreError(), blueprint payload bounds,
 * real-time onSnapshot streaming, and Chief Curator entry cleanup.
 */

import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  onAuthStateChanged
} from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js';
import {
  getFirestore,
  collection,
  doc,
  setDoc,
  deleteDoc,
  getDocFromServer,
  query,
  where,
  limit,
  onSnapshot,
  serverTimestamp
} from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js';

const CHIEF_CURATOR_EMAIL = 'kmbhanucharanreddy@gmail.com';
const AUDIT_COLLECTION = 'audit_logs';

const OperationType = Object.freeze({
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write'
});

const ORDERS_COLLECTION = 'orders';
const MATERIALS_COLLECTION = 'raw_materials';

const VALID_ACTIONS = new Set([
  'LOGIN',
  'LOGOUT',
  'SESSION_TIMEOUT',
  'ORDER_STAGE_UPDATED',
  'ORDER_ARTISAN_ASSIGNED',
  'ORDER_DISPATCH_OVERRIDE',
  'INVOICE_GENERATED',
  'INVENTORY_CREATED',
  'INVENTORY_UPDATED',
  'INVENTORY_TOGGLED',
  'MATERIAL_CREATED',
  'MATERIAL_UPDATED',
  'INQUIRY_UPDATED',
  'AUDIT_LOG_PRUNED'
]);

const VALID_TAILORING_SUBSTAGES = new Set([
  'Fabric Sourcing',
  'Pattern Cutting',
  'Hand Embroidery / Zardozi',
  'First Fitting',
  'Final Finishing & QC'
]);
const VALID_FITTING_STATUSES = new Set(['Not Required', 'Scheduled', 'Completed']);
const VALID_PAYMENT_STATUSES = new Set(['Paid in Full', '50% Advance Paid', 'Balance Due']);
const VALID_TRACKING_STAGES = new Set(['Placed', 'Atelier Tailoring', 'Dispatched', 'Delivered']);
const VALID_MATERIAL_UNITS = new Set(['meters', 'spools', 'pieces', 'grams', 'rolls']);

const VALID_CATEGORIES = new Set(['AUTH', 'ORDER', 'INVENTORY', 'INQUIRY', 'SYSTEM']);
const VALID_OUTCOMES = new Set(['SUCCESS', 'GRANTED', 'DENIED', 'ERROR']);

let app = null;
let auth = null;
let db = null;
let initPromise = null;
let currentAuthUser = null;
let activeUnsubscribe = null;
let connectionStatus = 'initializing';

function handleFirestoreError(error, operationType, path) {
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth?.currentUser?.uid ?? null,
      email: auth?.currentUser?.email ?? null,
      emailVerified: auth?.currentUser?.emailVerified ?? null,
      isAnonymous: auth?.currentUser?.isAnonymous ?? null,
      tenantId: auth?.currentUser?.tenantId ?? null,
      providerInfo: auth?.currentUser?.providerData?.map(provider => ({
        providerId: provider.providerId,
        email: provider.email
      })) || []
    },
    operationType,
    path
  };
  const serialized = JSON.stringify(errInfo);
  console.error('Firestore Error: ', serialized);
  throw new Error(serialized);
}

async function testConnection() {
  if (!db) return;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    connectionStatus = 'online';
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      connectionStatus = 'offline';
      console.error('Please check your Firebase configuration.');
    } else {
      // Expected permission-denied or not-found confirms live server connectivity
      connectionStatus = 'online';
    }
  }
}

function generateValidDocId(prefix = 'AUD') {
  const ts = Date.now().toString(36).toUpperCase();
  let rand = '';
  if (window.crypto && typeof window.crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(4);
    window.crypto.getRandomValues(bytes);
    rand = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  } else {
    rand = Math.random().toString(36).slice(2, 10).toUpperCase();
  }
  return `${prefix}-${ts}-${rand}`.replace(/[^a-zA-Z0-9_\-]/g, '').slice(0, 128);
}

function clampString(val, maxLen) {
  return String(val ?? '').trim().slice(0, maxLen);
}

async function init() {
  if (initPromise) return initPromise;

  initPromise = (async () => {
    try {
      const res = await fetch('/api/admin/firebase-config');
      const data = await res.json();
      if (!res.ok || !data.success || !data.config) {
        connectionStatus = 'unavailable';
        return { ready: false, error: 'Firebase configuration unavailable.' };
      }

      const firebaseConfig = data.config;
      app = initializeApp(firebaseConfig);
      // CRITICAL: Target the provisioned named Firestore database
      db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
      auth = getAuth(app);

      await new Promise((resolve) => {
        let settled = false;
        onAuthStateChanged(auth, (user) => {
          currentAuthUser = user || null;
          window.dispatchEvent(new CustomEvent('vastra-firebase-auth-changed', {
            detail: { user: currentAuthUser }
          }));
          if (!settled) {
            settled = true;
            resolve();
          }
        });
        setTimeout(() => {
          if (!settled) {
            settled = true;
            resolve();
          }
        }, 2500);
      });

      await testConnection();
      return { ready: true, status: connectionStatus };
    } catch (err) {
      connectionStatus = 'unavailable';
      console.error('Firebase initialization error:', err);
      return { ready: false, error: err instanceof Error ? err.message : String(err) };
    }
  })();

  return initPromise;
}

function isChiefCuratorSignedIn() {
  const user = auth?.currentUser || currentAuthUser;
  return Boolean(
    user &&
    user.emailVerified === true &&
    String(user.email || '').trim().toLowerCase() === CHIEF_CURATOR_EMAIL
  );
}

async function signInWithGooglePopup() {
  await init();
  if (!auth) {
    throw new Error('Firebase Authentication is unavailable right now.');
  }

  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({
    prompt: 'select_account',
    login_hint: CHIEF_CURATOR_EMAIL
  });

  const credential = await signInWithPopup(auth, provider);
  const user = credential.user;
  const email = String(user?.email || '').trim().toLowerCase();

  if (!user || !user.emailVerified || email !== CHIEF_CURATOR_EMAIL) {
    await signOut(auth).catch(() => {});
    currentAuthUser = null;
    const err = new Error('Unauthorized Atelier Access — Restricted to Chief Curator.');
    err.code = 'UNAUTHORIZED_CURATOR';
    err.attemptedEmail = email || 'unknown';
    throw err;
  }

  currentAuthUser = user;
  const idToken = await user.getIdToken(true);
  return {
    idToken,
    user: {
      uid: user.uid,
      email,
      displayName: user.displayName || 'Bhanu Charan Reddy',
      photoURL: user.photoURL || ''
    }
  };
}

async function recordAuditEvent({ action, category, outcome = 'SUCCESS', target = 'Admin Console', detail = '' }) {
  await init();
  if (!db || !auth || !isChiefCuratorSignedIn()) {
    return { persistedToFirestore: false, reason: 'FIREBASE_AUTH_NOT_ACTIVE' };
  }

  const user = auth.currentUser;
  const normalizedAction = VALID_ACTIONS.has(action) ? action : 'INVENTORY_UPDATED';
  const normalizedCategory = VALID_CATEGORIES.has(category) ? category : 'SYSTEM';
  const normalizedOutcome = VALID_OUTCOMES.has(outcome) ? outcome : 'SUCCESS';
  const docId = generateValidDocId('AUD');
  const docPath = `${AUDIT_COLLECTION}/${docId}`;

  // Payload strictly matches firebase-blueprint.json & firestore.rules hasOnly + size bounds
  const payload = {
    id: docId,
    userEmail: clampString(user.email, 254).toLowerCase(),
    actorUid: clampString(user.uid, 128),
    action: clampString(normalizedAction, 64),
    category: clampString(normalizedCategory, 32),
    outcome: clampString(normalizedOutcome, 32),
    target: clampString(target || 'Admin Console', 160),
    detail: clampString(detail || `${normalizedAction} recorded`, 1000),
    source: 'admin-console',
    timestamp: serverTimestamp()
  };

  try {
    await setDoc(doc(db, AUDIT_COLLECTION, docId), payload);
    return { persistedToFirestore: true, id: docId };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, docPath);
  }
}

function unsubscribeAuditLogs() {
  if (typeof activeUnsubscribe === 'function') {
    try {
      activeUnsubscribe();
    } catch {
      // ignore cleanup errors
    }
    activeUnsubscribe = null;
  }
}

function normalizeSnapshotDoc(snapDoc) {
  const data = snapDoc.data() || {};
  let isoTs = new Date().toISOString();
  if (data.timestamp && typeof data.timestamp.toDate === 'function') {
    isoTs = data.timestamp.toDate().toISOString();
  } else if (typeof data.timestamp === 'string') {
    isoTs = data.timestamp;
  }

  return {
    id: data.id || snapDoc.id,
    userEmail: data.userEmail || '',
    actorEmail: data.userEmail || '',
    actorUid: data.actorUid || '',
    action: data.action || '',
    eventType: data.action || '',
    category: data.category || 'SYSTEM',
    outcome: data.outcome || 'SUCCESS',
    target: data.target || '—',
    detail: data.detail || '',
    source: data.source || 'admin-console',
    timestamp: isoTs,
    storage: 'firestore',
    pendingWrite: snapDoc.metadata?.hasPendingWrites === true
  };
}

function subscribeAuditLogs(onData, onError) {
  unsubscribeAuditLogs();

  if (!db || !auth || !isChiefCuratorSignedIn()) {
    return false;
  }

  // Single-field equality filter matches firestore.rules allow list without requiring a manual composite index
  const auditQuery = query(
    collection(db, AUDIT_COLLECTION),
    where('userEmail', '==', CHIEF_CURATOR_EMAIL),
    limit(250)
  );

  activeUnsubscribe = onSnapshot(
    auditQuery,
    (snapshot) => {
      const entries = snapshot.docs
        .map(normalizeSnapshotDoc)
        .sort((a, b) => {
          const ta = new Date(a.timestamp).getTime() || 0;
          const tb = new Date(b.timestamp).getTime() || 0;
          return tb - ta;
        });
      if (typeof onData === 'function') onData(entries);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, AUDIT_COLLECTION);
      } catch (structuredErr) {
        if (typeof onError === 'function') onError(structuredErr);
      }
    }
  );

  return true;
}

async function deleteAuditLog(logId) {
  await init();
  if (!db || !auth || !isChiefCuratorSignedIn()) {
    throw new Error('Connect Firebase Google Sign-In as Chief Curator to delete Firestore audit records.');
  }
  const cleanId = clampString(logId, 128);
  if (!/^[a-zA-Z0-9_\-]+$/.test(cleanId)) {
    throw new Error('Invalid audit log identifier.');
  }
  const docPath = `${AUDIT_COLLECTION}/${cleanId}`;
  try {
    await deleteDoc(doc(db, AUDIT_COLLECTION, cleanId));
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, docPath);
  }
}

async function pruneOldAuditLogs(currentEntries, days = 30) {
  await init();
  if (!db || !auth || !isChiefCuratorSignedIn()) {
    throw new Error('Connect Firebase Google Sign-In as Chief Curator to prune Firestore audit records.');
  }

  const cutoffMs = Date.now() - days * 24 * 60 * 60 * 1000;
  const targets = (currentEntries || []).filter(entry => {
    if (entry.storage !== 'firestore') return false;
    const t = new Date(entry.timestamp).getTime();
    return !Number.isNaN(t) && t < cutoffMs;
  });

  let deletedCount = 0;
  for (const item of targets) {
    await deleteAuditLog(item.id);
    deletedCount++;
  }

  if (deletedCount > 0) {
    await recordAuditEvent({
      action: 'AUDIT_LOG_PRUNED',
      category: 'SYSTEM',
      outcome: 'SUCCESS',
      target: AUDIT_COLLECTION,
      detail: `Pruned ${deletedCount} audit log ${deletedCount === 1 ? 'entry' : 'entries'} older than ${days} days.`
    });
  }

  return deletedCount;
}

async function signOutFirebase() {
  unsubscribeAuditLogs();
  currentAuthUser = null;
  if (auth) {
    try {
      await signOut(auth);
    } catch {
      // ignore sign-out errors
    }
  }
}

async function getVerifiedIdToken() {
  await init();
  if (!auth || !isChiefCuratorSignedIn()) return null;
  const user = auth.currentUser || currentAuthUser;
  if (!user || typeof user.getIdToken !== 'function') return null;
  try {
    return await user.getIdToken(true);
  } catch {
    return null;
  }
}

async function syncOrderToFirestore(order) {
  await init();
  if (!db || !auth || !isChiefCuratorSignedIn() || !order?.orderId) {
    return { persistedToFirestore: false, reason: 'FIREBASE_AUTH_NOT_ACTIVE' };
  }

  const user = auth.currentUser;
  const cleanId = String(order.orderId).trim().replace(/[^a-zA-Z0-9_\-]/g, '').slice(0, 128);
  if (!cleanId) return { persistedToFirestore: false, reason: 'INVALID_ID' };

  const amount = Math.min(50000000, Math.max(0, Number(order.amount) || 0));
  const advanceAmount = Math.min(amount, Math.max(0, Number(order.advanceAmount ?? amount) || 0));
  const balanceDue = Math.min(amount, Math.max(0, Number(order.balanceDue ?? (amount - advanceAmount)) || 0));
  const latestNote = Array.isArray(order.stageHistory) && order.stageHistory.length
    ? order.stageHistory[order.stageHistory.length - 1]?.note || ''
    : (order.latestNote || '');

  const payload = {
    id: cleanId,
    orderId: cleanId.slice(0, 64),
    patronEmail: clampString(order.patronEmail || order.customerDetails?.email || 'patron@myvastra.in', 254).toLowerCase(),
    trackingStage: VALID_TRACKING_STAGES.has(order.trackingStage) ? order.trackingStage : 'Placed',
    status: clampString(order.status || (order.trackingStage === 'Delivered' ? 'Completed' : 'In Progress'), 40) || 'In Progress',
    assignedArtisan: clampString(order.assignedArtisan || 'Unassigned', 120) || 'Unassigned',
    tailoringSubStage: VALID_TAILORING_SUBSTAGES.has(order.tailoringSubStage) ? order.tailoringSubStage : 'Fabric Sourcing',
    fittingDate: clampString(order.fittingDate || '', 32),
    fittingStatus: VALID_FITTING_STATUSES.has(order.fittingStatus) ? order.fittingStatus : 'Not Required',
    estimatedDelivery: clampString(order.estimatedDelivery || '', 100),
    paymentStatus: VALID_PAYMENT_STATUSES.has(order.paymentStatus) ? order.paymentStatus : 'Paid in Full',
    amount,
    advanceAmount,
    balanceDue,
    courierPartner: clampString(order.courierPartner || '', 64),
    awbNumber: clampString(order.awbNumber || '', 100),
    dispatchBalanceOverride: Boolean(order.dispatchBalanceOverride),
    invoiceNumber: clampString(order.invoiceNumber || '', 64),
    latestNote: clampString(latestNote, 600),
    updatedBy: clampString(user.email, 254).toLowerCase(),
    updatedAt: serverTimestamp()
  };

  const docPath = `${ORDERS_COLLECTION}/${cleanId}`;
  try {
    await setDoc(doc(db, ORDERS_COLLECTION, cleanId), payload);
    return { persistedToFirestore: true, id: cleanId };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, docPath);
  }
}

async function syncRawMaterialToFirestore(material) {
  await init();
  if (!db || !auth || !isChiefCuratorSignedIn() || !material?.id) {
    return { persistedToFirestore: false, reason: 'FIREBASE_AUTH_NOT_ACTIVE' };
  }

  const user = auth.currentUser;
  const cleanId = String(material.id).trim().replace(/[^a-zA-Z0-9_\-]/g, '').slice(0, 128);
  const cleanSku = String(material.sku || 'MAT-001').trim().toUpperCase().replace(/[^A-Z0-9\-]/g, '').slice(0, 64) || 'MAT-001';
  if (!cleanId) return { persistedToFirestore: false, reason: 'INVALID_ID' };

  const payload = {
    id: cleanId,
    sku: cleanSku,
    name: clampString(material.name || 'Atelier Textile', 160) || 'Atelier Textile',
    category: clampString(material.category || 'Silk Fabrics', 80) || 'Silk Fabrics',
    quantity: Math.min(1000000, Math.max(0, Number(material.quantity) || 0)),
    unit: VALID_MATERIAL_UNITS.has(material.unit) ? material.unit : 'meters',
    lowStockThreshold: Math.min(1000000, Math.max(0, Number(material.lowStockThreshold) || 0)),
    supplier: clampString(material.supplier || '', 160),
    updatedBy: clampString(user.email, 254).toLowerCase(),
    updatedAt: serverTimestamp()
  };

  const docPath = `${MATERIALS_COLLECTION}/${cleanId}`;
  try {
    await setDoc(doc(db, MATERIALS_COLLECTION, cleanId), payload);
    return { persistedToFirestore: true, id: cleanId };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, docPath);
  }
}

window.VastraAdminFirebase = {
  init,
  signInWithGooglePopup,
  getVerifiedIdToken,
  isChiefCuratorSignedIn,
  getCurrentUser: () => auth?.currentUser || currentAuthUser,
  getConnectionStatus: () => connectionStatus,
  recordAuditEvent,
  syncOrderToFirestore,
  syncRawMaterialToFirestore,
  subscribeAuditLogs,
  unsubscribeAuditLogs,
  deleteAuditLog,
  pruneOldAuditLogs,
  signOutFirebase
};

// Boot connection check immediately on module load
init();
