/**
 * VASTRA WISHLIST STATE STORE
 * LocalStorage-backed wishlist manager synced across storefront pages & browser tabs.
 */
(function () {
  'use strict';

  const STORAGE_KEY = 'vastra_wishlist_items';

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

  function writeItems(items) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
    } catch (err) {
      console.error('Failed to save Vastra wishlist:', err);
    }
    notify(items);
  }

  function notify(items) {
    syncHeaderBadges(items);
    window.dispatchEvent(new CustomEvent('vastra-wishlist-updated', { detail: { items } }));
  }

  function syncHeaderBadges(items) {
    const list = Array.isArray(items) ? items : readItems();
    const count = list.length;

    document.querySelectorAll('.wishlist-count-badge, #wishlistCountBadge').forEach((el) => {
      el.textContent = String(count);
    });

    document.querySelectorAll('[data-wishlist-trigger], #openWishlistBtn').forEach((el) => {
      el.classList.toggle('has-items', count > 0);
      el.setAttribute('aria-label', count > 0 ? `Open Wishlist (${count} saved)` : 'Open Wishlist');
    });
  }

  function normalizeItem(product, size) {
    const salePrice = Number(product.salePrice ?? product.price) || 0;
    const regularPrice = Number(product.regularPrice) || salePrice;
    const discountPercent = Number(product.discountPercent) || 0;
    return {
      id: String(product.id || product.code || ''),
      code: product.code || 'VAS-GEN',
      name: product.name || 'Vastra Ensemble',
      salePrice,
      regularPrice,
      discountPercent,
      image: product.image || '/src/assets/images/vastra_hero_festive_1795856807350.jpg',
      silhouette: product.silhouette || product.category || 'Suit Sets',
      fabric: product.fabric || 'Chanderi',
      craft: product.craft || 'Embroidered',
      selectedSize: size || product.selectedSize || 'M',
      savedAt: Date.now()
    };
  }

  const WishlistStore = {
    get() {
      return readItems();
    },
    save(items) {
      writeItems(Array.isArray(items) ? items : []);
    },
    has(productId) {
      const target = String(productId || '');
      if (!target) return false;
      return readItems().some((it) => String(it.id) === target);
    },
    add(product, size) {
      if (!product || !product.id) return readItems();
      const items = readItems();
      const id = String(product.id);
      if (!items.some((it) => String(it.id) === id)) {
        items.unshift(normalizeItem(product, size));
        writeItems(items);
      }
      return items;
    },
    remove(productId) {
      const target = String(productId || '');
      const items = readItems().filter((it) => String(it.id) !== target);
      writeItems(items);
      return items;
    },
    updateSize(productId, size) {
      const target = String(productId || '');
      const items = readItems().map((it) =>
        String(it.id) === target ? { ...it, selectedSize: size } : it
      );
      writeItems(items);
      return items;
    },
    toggle(product, size) {
      if (!product || !product.id) return { saved: false, items: readItems() };
      const id = String(product.id);
      const items = readItems();
      const exists = items.some((it) => String(it.id) === id);
      if (exists) {
        const next = items.filter((it) => String(it.id) !== id);
        writeItems(next);
        return { saved: false, items: next };
      }
      items.unshift(normalizeItem(product, size));
      writeItems(items);
      return { saved: true, items };
    },
    clear() {
      writeItems([]);
    },
    count() {
      return readItems().length;
    },
    syncBadges() {
      syncHeaderBadges();
    }
  };

  window.VastraWishlist = WishlistStore;

  // Cross-tab synchronization
  window.addEventListener('storage', (e) => {
    if (e.key === STORAGE_KEY) {
      notify(readItems());
    }
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => syncHeaderBadges());
  } else {
    syncHeaderBadges();
  }
})();
