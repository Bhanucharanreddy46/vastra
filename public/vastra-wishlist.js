/**
 * VASTRA ACCOUNT-SYNCED WISHLIST ENGINE
 * Dual-tier cross-device persistence:
 * 1. Signed-in Firebase Google patrons -> Real-time Firestore sync (/users/{uid}/wishlist/{itemId})
 * 2. Signed-in Patron Email / VIP sessions -> Patron Server API (/api/patron/wishlist)
 * 3. Guests -> localStorage with automatic deduplicated merge on sign-in
 */
(function () {
  'use strict';

  const STORAGE_KEY = 'vastra_wishlist_items';
  const OWNER_KEY = 'vastra_wishlist_owner';
  const AUTH_STORAGE_KEY = 'vastra_patron_session';
  const VALID_SIZES = new Set(['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL']);
  const FALLBACK_IMAGE = '/src/assets/images/vastra_hero_festive_1795856807350.jpg';

  const syncState = {
    mode: 'local',        // 'firestore' | 'patron-api' | 'local'
    uid: null,
    email: null,
    syncing: false,
    lastSyncedAt: null,
    error: null
  };

  let activeOwnerKey = null;
  let cloudItemIds = new Set();
  let pendingSyncToken = 0;

  function sanitizeId(rawId) {
    return String(rawId || '').trim().replace(/[^a-zA-Z0-9_\-]/g, '').slice(0, 128);
  }

  function sanitizeSize(size) {
    const upper = String(size || 'M').trim().toUpperCase();
    return VALID_SIZES.has(upper) ? upper : 'M';
  }

  function readItems() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch (err) {
      console.error('Failed to read Vastra wishlist:', err);
      return [];
    }
  }

  function writeLocalCache(items, emitUpdate = true) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
    } catch (err) {
      console.error('Failed to cache Vastra wishlist:', err);
    }
    if (emitUpdate) notify(items);
  }

  function readOwnerKey() {
    try {
      return localStorage.getItem(OWNER_KEY) || 'guest';
    } catch (_) {
      return 'guest';
    }
  }

  function writeOwnerKey(owner) {
    try {
      if (owner) localStorage.setItem(OWNER_KEY, owner);
      else localStorage.removeItem(OWNER_KEY);
    } catch (_) {}
  }

  function getStoredPatronSession() {
    if (window.VastraAuth && typeof window.VastraAuth.getUser === 'function') {
      const u = window.VastraAuth.getUser();
      if (u && u.email) return u;
    }
    try {
      const raw = localStorage.getItem(AUTH_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && parsed.email ? parsed : null;
    } catch (_) {
      return null;
    }
  }

  function notify(items) {
    syncHeaderBadges(items);
    window.dispatchEvent(new CustomEvent('vastra-wishlist-updated', { detail: { items } }));
  }

  function emitSyncChanged() {
    window.dispatchEvent(new CustomEvent('vastra-wishlist-sync-changed', {
      detail: { ...syncState }
    }));
  }

  function emitMerged(mergedCount, mode) {
    if (mergedCount > 0) {
      window.dispatchEvent(new CustomEvent('vastra-wishlist-merged', {
        detail: { mergedCount, mode }
      }));
    }
  }

  function syncHeaderBadges(items) {
    const list = Array.isArray(items) ? items : readItems();
    const count = list.length;

    document.querySelectorAll('.wishlist-count-badge, #wishlistCountBadge').forEach((el) => {
      el.textContent = String(count);
      if (el.hasAttribute('data-hide-zero')) {
        el.hidden = count === 0;
      }
    });

    const label = count > 0 ? `Wishlist (${count} saved)` : 'Wishlist';
    document.querySelectorAll('[data-wishlist-trigger], #openWishlistBtn').forEach((el) => {
      el.classList.toggle('has-items', count > 0);
      el.setAttribute('aria-label', label);
      el.setAttribute('title', label);
    });
  }

  function normalizeItem(product, size) {
    const salePrice = Math.max(0, Math.round(Number(product.salePrice ?? product.price) || 0));
    const regularPrice = Math.max(salePrice, Math.round(Number(product.regularPrice) || salePrice));
    const discountPercent = Math.min(95, Math.max(0, Math.round(Number(product.discountPercent) || 0)));
    const id = sanitizeId(product.id || product.code);
    return {
      id,
      code: String(product.code || id.toUpperCase() || 'VAS-GEN').trim().slice(0, 64),
      name: String(product.name || 'Vastra Ensemble').trim().slice(0, 200),
      salePrice,
      regularPrice,
      discountPercent,
      image: String(product.image || FALLBACK_IMAGE).trim().slice(0, 500),
      silhouette: String(product.silhouette || product.category || 'Suit Sets').trim().slice(0, 100),
      fabric: String(product.fabric || 'Chanderi').trim().slice(0, 120),
      craft: String(product.craft || 'Embroidered').trim().slice(0, 120),
      selectedSize: sanitizeSize(size || product.selectedSize),
      savedAt: Number(product.savedAt) || Date.now()
    };
  }

  // ================= CLOUD PERSISTENCE HELPERS =================
  async function persistPatronApiList(email, items) {
    if (!email) return;
    try {
      syncState.syncing = true;
      emitSyncChanged();
      const res = await fetch('/api/patron/wishlist', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, items })
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      syncState.lastSyncedAt = Date.now();
      syncState.error = null;
    } catch (err) {
      syncState.error = 'Unable to sync wishlist right now.';
      console.warn('Patron API wishlist save notice:', err);
    } finally {
      syncState.syncing = false;
      emitSyncChanged();
    }
  }

  async function syncMutation(action, payload) {
    if (syncState.mode === 'firestore' && syncState.uid && window.VastraFirebase) {
      try {
        syncState.syncing = true;
        emitSyncChanged();
        if (action === 'add') {
          await window.VastraFirebase.upsertWishlistItem(syncState.uid, payload.item, false);
          cloudItemIds.add(String(payload.item.id));
        } else if (action === 'updateSize') {
          const exists = cloudItemIds.has(String(payload.item.id));
          await window.VastraFirebase.upsertWishlistItem(syncState.uid, payload.item, exists);
          cloudItemIds.add(String(payload.item.id));
        } else if (action === 'remove') {
          await window.VastraFirebase.deleteWishlistItem(syncState.uid, payload.productId);
          cloudItemIds.delete(String(payload.productId));
        } else if (action === 'clear') {
          await window.VastraFirebase.clearWishlist(syncState.uid, payload.previousIds);
          cloudItemIds.clear();
        }
        syncState.lastSyncedAt = Date.now();
        syncState.error = null;
      } catch (err) {
        syncState.error = 'Could not update cloud wishlist.';
        console.error('Firestore wishlist mutation error:', err);
      } finally {
        syncState.syncing = false;
        emitSyncChanged();
      }
      return;
    }

    if (syncState.mode === 'patron-api' && syncState.email) {
      await persistPatronApiList(syncState.email, payload.allItems || readItems());
    }
  }

  async function activateFirestoreSync(fbUser) {
    const token = ++pendingSyncToken;
    const owner = `fb:${fbUser.uid}`;
    const prevOwner = readOwnerKey();
    const guestItems = prevOwner === 'guest' ? readItems() : [];

    window.VastraFirebase?.unsubscribeWishlist();
    activeOwnerKey = owner;
    syncState.mode = 'firestore';
    syncState.uid = fbUser.uid;
    syncState.email = fbUser.email || '';
    syncState.syncing = true;
    syncState.error = null;
    emitSyncChanged();

    try {
      if (guestItems.length > 0) {
        const { mergedCount } = await window.VastraFirebase.mergeGuestItems(fbUser.uid, guestItems);
        if (token !== pendingSyncToken) return;
        emitMerged(mergedCount, 'firestore');
      }

      if (token !== pendingSyncToken) return;
      writeOwnerKey(owner);

      window.VastraFirebase.subscribeWishlist(
        fbUser.uid,
        (cloudItems) => {
          if (token !== pendingSyncToken) return;
          cloudItemIds = new Set(cloudItems.map((it) => String(it.id)));
          syncState.syncing = false;
          syncState.lastSyncedAt = Date.now();
          syncState.error = null;
          writeLocalCache(cloudItems, true);
          emitSyncChanged();
        },
        (err) => {
          if (token !== pendingSyncToken) return;
          syncState.syncing = false;
          syncState.error = 'Live sync paused — changes saved locally.';
          console.error('Firestore wishlist subscription error:', err);
          emitSyncChanged();
        }
      );
    } catch (err) {
      if (token !== pendingSyncToken) return;
      syncState.syncing = false;
      syncState.error = 'Could not connect to cloud wishlist.';
      console.error('Firestore wishlist activation error:', err);
      emitSyncChanged();
    }
  }

  async function activatePatronApiSync(patronUser) {
    const email = String(patronUser.email || '').toLowerCase().trim();
    if (!email) return;

    const token = ++pendingSyncToken;
    const owner = `email:${email}`;
    const prevOwner = readOwnerKey();
    const guestItems = prevOwner === 'guest' ? readItems() : [];

    window.VastraFirebase?.unsubscribeWishlist();
    activeOwnerKey = owner;
    cloudItemIds.clear();
    syncState.mode = 'patron-api';
    syncState.uid = patronUser.uid || null;
    syncState.email = email;
    syncState.syncing = true;
    syncState.error = null;
    emitSyncChanged();

    try {
      let data;
      if (guestItems.length > 0) {
        const res = await fetch('/api/patron/wishlist/merge', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, guestItems })
        });
        data = await res.json();
        if (token !== pendingSyncToken) return;
        if (data.success && data.mergedCount > 0) {
          emitMerged(data.mergedCount, 'patron-api');
        }
      } else {
        const res = await fetch(`/api/patron/wishlist?email=${encodeURIComponent(email)}`);
        data = await res.json();
        if (token !== pendingSyncToken) return;
      }

      if (data && data.success && Array.isArray(data.items)) {
        writeOwnerKey(owner);
        syncState.lastSyncedAt = Date.now();
        syncState.error = null;
        writeLocalCache(data.items, true);
      }
    } catch (err) {
      if (token !== pendingSyncToken) return;
      syncState.error = 'Unable to sync patron wishlist right now.';
      console.warn('Patron API wishlist sync notice:', err);
    } finally {
      if (token === pendingSyncToken) {
        syncState.syncing = false;
        emitSyncChanged();
      }
    }
  }

  function reconcileSyncBackend() {
    const fbUser = window.VastraFirebase?.getCurrentUser?.();
    if (fbUser && fbUser.uid && fbUser.emailVerified) {
      const targetOwner = `fb:${fbUser.uid}`;
      if (activeOwnerKey !== targetOwner || syncState.mode !== 'firestore') {
        activateFirestoreSync(fbUser);
      }
      return;
    }

    const patron = getStoredPatronSession();
    if (patron && patron.email) {
      const email = String(patron.email).toLowerCase().trim();
      const targetOwner = `email:${email}`;
      if (activeOwnerKey !== targetOwner || syncState.mode !== 'patron-api') {
        activatePatronApiSync(patron);
      }
      return;
    }

    // Guest mode
    if (syncState.mode !== 'local') {
      window.VastraFirebase?.unsubscribeWishlist();
      activeOwnerKey = 'guest';
      cloudItemIds.clear();
      syncState.mode = 'local';
      syncState.uid = null;
      syncState.email = null;
      syncState.syncing = false;
      syncState.error = null;
      emitSyncChanged();
    }
  }

  function handleSignOut() {
    pendingSyncToken += 1;
    window.VastraFirebase?.unsubscribeWishlist();
    activeOwnerKey = 'guest';
    cloudItemIds.clear();
    syncState.mode = 'local';
    syncState.uid = null;
    syncState.email = null;
    syncState.syncing = false;
    syncState.lastSyncedAt = null;
    syncState.error = null;

    // Clear account-scoped cache cleanly so shared devices start fresh
    writeOwnerKey('guest');
    writeLocalCache([], true);
    emitSyncChanged();
  }

  // ================= PUBLIC STORE API =================
  const WishlistStore = {
    get() {
      return readItems();
    },
    save(items) {
      const clean = Array.isArray(items) ? items : [];
      writeLocalCache(clean, true);
      if (syncState.mode === 'patron-api' && syncState.email) {
        persistPatronApiList(syncState.email, clean);
      }
    },
    has(productId) {
      const target = sanitizeId(productId);
      if (!target) return false;
      return readItems().some((it) => sanitizeId(it.id) === target);
    },
    add(product, size) {
      if (!product || (!product.id && !product.code)) return readItems();
      const items = readItems();
      const normalized = normalizeItem(product, size);
      if (!normalized.id) return items;

      if (!items.some((it) => sanitizeId(it.id) === normalized.id)) {
        items.unshift(normalized);
        writeLocalCache(items, true);
        syncMutation('add', { item: normalized, allItems: items });
      }
      return items;
    },
    remove(productId) {
      const target = sanitizeId(productId);
      const items = readItems().filter((it) => sanitizeId(it.id) !== target);
      writeLocalCache(items, true);
      syncMutation('remove', { productId: target, allItems: items });
      return items;
    },
    updateSize(productId, size) {
      const target = sanitizeId(productId);
      const nextSize = sanitizeSize(size);
      let updatedItem = null;
      const items = readItems().map((it) => {
        if (sanitizeId(it.id) === target) {
          updatedItem = { ...it, selectedSize: nextSize };
          return updatedItem;
        }
        return it;
      });
      writeLocalCache(items, true);
      if (updatedItem) {
        syncMutation('updateSize', { item: updatedItem, allItems: items });
      }
      return items;
    },
    toggle(product, size) {
      if (!product || (!product.id && !product.code)) return { saved: false, items: readItems() };
      const normalized = normalizeItem(product, size);
      if (!normalized.id) return { saved: false, items: readItems() };

      const items = readItems();
      const exists = items.some((it) => sanitizeId(it.id) === normalized.id);
      if (exists) {
        const next = items.filter((it) => sanitizeId(it.id) !== normalized.id);
        writeLocalCache(next, true);
        syncMutation('remove', { productId: normalized.id, allItems: next });
        return { saved: false, items: next };
      }
      items.unshift(normalized);
      writeLocalCache(items, true);
      syncMutation('add', { item: normalized, allItems: items });
      return { saved: true, items };
    },
    clear() {
      const previousIds = readItems().map((it) => sanitizeId(it.id)).filter(Boolean);
      writeLocalCache([], true);
      syncMutation('clear', { previousIds, allItems: [] });
    },
    count() {
      return readItems().length;
    },
    syncBadges() {
      syncHeaderBadges();
    },
    getSyncState() {
      return { ...syncState };
    },
    refreshSync() {
      reconcileSyncBackend();
    },
    handleSignOut
  };

  window.VastraWishlist = WishlistStore;

  // Cross-tab synchronization
  window.addEventListener('storage', (e) => {
    if (e.key === STORAGE_KEY) {
      notify(readItems());
    } else if (e.key === AUTH_STORAGE_KEY) {
      reconcileSyncBackend();
    }
  });

  // React to Patron Auth changes (VIP, Email, Google, Sign-out)
  window.addEventListener('vastra-auth-changed', (e) => {
    const user = e.detail?.user;
    if (!user) {
      handleSignOut();
    } else {
      reconcileSyncBackend();
    }
  });

  // React to Firebase Auth state restoration / sign-in
  window.addEventListener('vastra-firebase-patron-auth', (e) => {
    const fbUser = e.detail?.user;
    if (fbUser && fbUser.uid && fbUser.emailVerified) {
      activateFirestoreSync(fbUser);
    } else {
      reconcileSyncBackend();
    }
  });

  function boot() {
    syncHeaderBadges();
    reconcileSyncBackend();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
