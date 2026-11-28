/**
 * VASTRA PATRON FIREBASE ADAPTER (v11 Modular SDK)
 * Handles Firebase Google Sign-In and real-time cross-device Firestore Wishlist sync
 * at /users/{userId}/wishlist/{itemId} targeting the provisioned named Firestore database.
 */

import { initializeApp, getApps, getApp } from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js';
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
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  getDocFromServer,
  query,
  where,
  limit,
  onSnapshot,
  serverTimestamp
} from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js';

const OperationType = Object.freeze({
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write'
});

const VALID_SIZES = new Set(['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL']);
const FALLBACK_IMAGE = '/src/assets/images/vastra_hero_festive_1795856807350.jpg';

let app = null;
let auth = null;
let db = null;
let initPromise = null;
let currentAuthUser = null;
let activeWishlistUnsub = null;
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
      providerInfo: auth?.currentUser?.providerData?.map((provider) => ({
        providerId: provider.providerId,
        displayName: provider.displayName,
        email: provider.email,
        photoUrl: provider.photoURL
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

function clampString(val, maxLen, fallback = '') {
  const str = String(val ?? '').trim();
  return (str || fallback).slice(0, maxLen);
}

function sanitizeDocId(rawId) {
  return String(rawId || '').trim().replace(/[^a-zA-Z0-9_\-]/g, '').slice(0, 128);
}

function sanitizeSize(size) {
  const upper = String(size || 'M').trim().toUpperCase();
  return VALID_SIZES.has(upper) ? upper : 'M';
}

function clampPrice(val, fallback = 0) {
  const num = Number(val);
  if (!Number.isFinite(num) || num < 0) return fallback;
  return Math.min(10000000, Math.round(num));
}

function clampDiscount(val) {
  const num = Number(val);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.min(95, Math.round(num));
}

function buildCreatePayload(uid, item) {
  const itemId = sanitizeDocId(item.id || item.code);
  const salePrice = clampPrice(item.salePrice ?? item.price, 0);
  const regularPrice = Math.max(salePrice, clampPrice(item.regularPrice, salePrice));
  const discountPercent = clampDiscount(item.discountPercent);
  return {
    id: itemId,
    userId: uid,
    code: clampString(item.code, 64, itemId.toUpperCase() || 'VAS-GEN'),
    name: clampString(item.name, 200, 'Vastra Ensemble'),
    salePrice,
    regularPrice,
    discountPercent,
    image: clampString(item.image, 500, FALLBACK_IMAGE),
    silhouette: clampString(item.silhouette || item.category, 100, 'Suit Sets'),
    fabric: clampString(item.fabric, 120, 'Chanderi'),
    craft: clampString(item.craft, 120, 'Embroidered'),
    selectedSize: sanitizeSize(item.selectedSize),
    savedAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  };
}

function buildUpdatePayload(item) {
  const salePrice = clampPrice(item.salePrice ?? item.price, 0);
  const regularPrice = Math.max(salePrice, clampPrice(item.regularPrice, salePrice));
  const discountPercent = clampDiscount(item.discountPercent);
  return {
    selectedSize: sanitizeSize(item.selectedSize),
    salePrice,
    regularPrice,
    discountPercent,
    updatedAt: serverTimestamp()
  };
}

function normalizeSnapshotDoc(docSnap) {
  const data = docSnap.data() || {};
  let savedAtMs = Date.now();
  if (data.savedAt && typeof data.savedAt.toMillis === 'function') {
    savedAtMs = data.savedAt.toMillis();
  } else if (typeof data.savedAt === 'number' && Number.isFinite(data.savedAt)) {
    savedAtMs = data.savedAt;
  }

  return {
    id: String(data.id || docSnap.id),
    code: String(data.code || 'VAS-GEN'),
    name: String(data.name || 'Vastra Ensemble'),
    salePrice: Number(data.salePrice) || 0,
    regularPrice: Number(data.regularPrice) || Number(data.salePrice) || 0,
    discountPercent: Number(data.discountPercent) || 0,
    image: String(data.image || FALLBACK_IMAGE),
    silhouette: String(data.silhouette || 'Suit Sets'),
    fabric: String(data.fabric || 'Chanderi'),
    craft: String(data.craft || 'Embroidered'),
    selectedSize: sanitizeSize(data.selectedSize),
    savedAt: savedAtMs
  };
}

function mapFirebaseUser(user) {
  if (!user) return null;
  return {
    uid: user.uid,
    email: user.email || '',
    emailVerified: Boolean(user.emailVerified),
    displayName: user.displayName || '',
    photoURL: user.photoURL || ''
  };
}

async function init() {
  if (initPromise) return initPromise;

  initPromise = (async () => {
    try {
      const res = await fetch('/api/firebase-config');
      const data = await res.json();
      if (!res.ok || !data.success || !data.config) {
        connectionStatus = 'unavailable';
        return { ready: false, error: 'Firebase configuration unavailable.' };
      }

      const firebaseConfig = data.config;
      app = getApps().length ? getApp() : initializeApp(firebaseConfig);
      // Target the provisioned named Firestore database from firebase-applet-config.json
      db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
      auth = getAuth(app);

      await new Promise((resolve) => {
        let settled = false;
        onAuthStateChanged(auth, (user) => {
          currentAuthUser = user || null;
          window.dispatchEvent(new CustomEvent('vastra-firebase-patron-auth', {
            detail: { user: mapFirebaseUser(currentAuthUser) }
          }));
          if (!settled) {
            settled = true;
            resolve();
          }
        });
      });

      await testConnection();
      return {
        ready: true,
        connectionStatus,
        user: mapFirebaseUser(currentAuthUser)
      };
    } catch (err) {
      connectionStatus = 'error';
      console.warn('VastraFirebase initialization notice:', err);
      return { ready: false, error: err instanceof Error ? err.message : String(err) };
    }
  })();

  return initPromise;
}

async function signInWithGoogle() {
  const state = await init();
  if (!state.ready || !auth) {
    throw new Error('Firebase authentication is not available right now.');
  }
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const result = await signInWithPopup(auth, provider);
  currentAuthUser = result.user;
  return mapFirebaseUser(result.user);
}

async function signOutFirebase() {
  unsubscribeWishlist();
  if (auth && auth.currentUser) {
    try {
      await signOut(auth);
    } catch (err) {
      console.warn('Firebase sign-out notice:', err);
    }
  }
  currentAuthUser = null;
}

function getCurrentUser() {
  return mapFirebaseUser(auth?.currentUser || currentAuthUser);
}

function isSignedIn() {
  const u = auth?.currentUser || currentAuthUser;
  return Boolean(u && u.uid && u.emailVerified);
}

function unsubscribeWishlist() {
  if (typeof activeWishlistUnsub === 'function') {
    try {
      activeWishlistUnsub();
    } catch (err) {
      console.warn('Wishlist unsubscribe notice:', err);
    }
    activeWishlistUnsub = null;
  }
}

async function fetchWishlist(uid) {
  await init();
  if (!db || !uid) return [];
  const colPath = `users/${uid}/wishlist`;
  try {
    const q = query(
      collection(db, 'users', uid, 'wishlist'),
      where('userId', '==', uid),
      limit(100)
    );
    const snap = await getDocs(q);
    const items = snap.docs.map(normalizeSnapshotDoc);
    items.sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
    return items;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, colPath);
  }
}

function subscribeWishlist(uid, onItems, onError) {
  unsubscribeWishlist();
  if (!db || !uid) return () => {};

  const colPath = `users/${uid}/wishlist`;
  const q = query(
    collection(db, 'users', uid, 'wishlist'),
    where('userId', '==', uid),
    limit(100)
  );

  activeWishlistUnsub = onSnapshot(
    q,
    (snap) => {
      const items = snap.docs.map(normalizeSnapshotDoc);
      items.sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
      if (typeof onItems === 'function') onItems(items);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, colPath);
      } catch (wrapped) {
        if (typeof onError === 'function') onError(wrapped);
      }
    }
  );

  return unsubscribeWishlist;
}

async function upsertWishlistItem(uid, item, existsInCloud = false) {
  await init();
  if (!db || !uid || !item) return;
  const itemId = sanitizeDocId(item.id || item.code);
  if (!itemId) return;

  const docPath = `users/${uid}/wishlist/${itemId}`;
  const ref = doc(db, 'users', uid, 'wishlist', itemId);

  try {
    if (existsInCloud) {
      await updateDoc(ref, buildUpdatePayload(item));
    } else {
      await setDoc(ref, buildCreatePayload(uid, item));
    }
  } catch (error) {
    handleFirestoreError(error, existsInCloud ? OperationType.UPDATE : OperationType.CREATE, docPath);
  }
}

async function deleteWishlistItem(uid, itemId) {
  await init();
  if (!db || !uid) return;
  const cleanId = sanitizeDocId(itemId);
  if (!cleanId) return;

  const docPath = `users/${uid}/wishlist/${cleanId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'wishlist', cleanId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, docPath);
  }
}

async function clearWishlist(uid, itemIds) {
  await init();
  if (!db || !uid) return;
  const ids = Array.isArray(itemIds) && itemIds.length
    ? itemIds
    : (await fetchWishlist(uid)).map((it) => it.id);

  await Promise.all(ids.map((id) => deleteWishlistItem(uid, id)));
}

async function mergeGuestItems(uid, guestItems) {
  await init();
  if (!db || !uid || !Array.isArray(guestItems) || !guestItems.length) {
    return { mergedCount: 0 };
  }

  const existing = await fetchWishlist(uid);
  const existingMap = new Map(existing.map((it) => [String(it.id), it]));

  let mergedCount = 0;
  for (const guestItem of guestItems) {
    const cleanId = sanitizeDocId(guestItem.id || guestItem.code);
    if (!cleanId) continue;

    if (!existingMap.has(cleanId)) {
      if (existingMap.size + mergedCount >= 100) break;
      await upsertWishlistItem(uid, { ...guestItem, id: cleanId }, false);
      mergedCount += 1;
    } else {
      const prev = existingMap.get(cleanId);
      const nextSize = sanitizeSize(guestItem.selectedSize);
      if (nextSize !== prev.selectedSize && (guestItem.savedAt || 0) > (prev.savedAt || 0)) {
        await upsertWishlistItem(uid, { ...prev, selectedSize: nextSize }, true);
      }
    }
  }

  return { mergedCount };
}

window.VastraFirebase = {
  init,
  signInWithGoogle,
  signOutFirebase,
  getCurrentUser,
  isSignedIn,
  getConnectionStatus: () => connectionStatus,
  fetchWishlist,
  subscribeWishlist,
  unsubscribeWishlist,
  upsertWishlistItem,
  deleteWishlistItem,
  clearWishlist,
  mergeGuestItems
};

// Auto-initialize in background so existing Firebase Auth sessions restore seamlessly
init();
